// Runs Agent Bridge tools against the open drawing. No DOM: the host passes in
// the things that need the UI (asking the user, zooming the view, rendering).
// Every change is one commit labelled "Agent: <tool>", so it is one undo step.
import { LAYER_WORK, type CadDocument, type Entity, type Layer, type LayerCut } from "../kernel/types";
import { transformEntity } from "../kernel/edit";
import { entityBBox } from "../kernel/prims";
import { addPatch, removePatch, replacePatch } from "../state/ops";
import { editingSymbol } from "../state/symbolEditOps";
import { isWindow } from "../state/doorSwing";
import { notesOn } from "../state/viewNotes";
import { titleBlockOf } from "../state/titleBlock";
import { newId } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import type { Shape } from "../tools/defs";
import { newStyle } from "../tools/runtime";
import { AGENT_LABEL, AGENT_TOOLS, ENTITY_KINDS, READ_ONLY_TOOLS } from "./toolDefs";
import {
  type AgentHost,
  type Args,
  type Handler,
  bboxOf,
  buildShape,
  defaultTextPaperMm,
  drawable,
  editable,
  fail,
  findLayer,
  guardEditable,
  idsArg,
  inRange,
  layerScaleOf,
  numArg,
  obj,
  onlyKeys,
  pointArg,
  round,
  store,
  summarize,
  sizeWarnings,
  styleArgs,
  nameTag, withIds, withStyle, ownObjects, sheetInfo, viewportInfo } from "./common";
import { CAD_HANDLERS, buildTransform } from "./cadTools";
import { COMMAND_HANDLERS, oneStep } from "./commands";
import { CUT_HANDLERS } from "./cutTools";
import { JOB_HANDLERS } from "./jobTools";
import { TRIM_HANDLERS } from "./trimTool";
import { FILE_HANDLERS, keepUnsaved } from "./fileTools";
import { lengthsAsDrawn, lengthsInMm } from "./lengths";
import { READ_TAG } from "../state/panelsFromPdf";
import { listPanels } from "./panelLists";
import { drawnOnPanels, refusePartial, roomsAsText } from "./guards";
import { partsAmong, refusePart } from "./scenes";
import { madeSets, setsAmong } from "./madeSets";

export { AgentToolError, type AgentHost } from "./common";

// ---------------------------------------------------------------- tools

const told = (warnings: string[]) => (warnings.length ? { warnings } : {});

/** Deeper than this no line is engraved, mm: 1/4". Our own choice. */
const DEEPEST = 6.35;

/** What a CNC machine does with a layer, from the arguments of set_layer. */
function layerWork(a: Args): LayerCut | undefined {
  const { work, depth } = a as { work?: LayerCut["kind"]; depth?: number };
  if (work === undefined) return depth === undefined ? undefined : fail("Give work with depth: pocket, engrave or drill.");
  if (!LAYER_WORK.includes(work)) fail(`'work' must be one of ${LAYER_WORK.join(", ")}`);
  if (depth === undefined || depth === 0) return { kind: work };
  if (typeof depth !== "number" || !(depth > 0 && depth <= 1000)) fail("'depth' must be a depth in mm, or text with its unit");
  if (depth < 0.5) fail(`A depth of ${depth} mm is hardly a scratch. For inches write text, such as "3/8 in".`);
  if (work === "engrave" && depth > DEEPEST) fail(`${round(depth)} mm (${round(depth / 25.4)} in) is too deep for engrave: panel sheet is 3 to 6 mm thick and would be cut through. For lines to fold along leave depth out when the user gave none. A recess that deep in thick material is work pocket.`);
  if (work === "through") fail("What is cut through needs no depth. For a groove or a recess use work pocket.");
  return { kind: work, depth };
}

/** Panel layouts and 3D walls are what a model looks for as "panel", "window" or "table". */
function setsHint(doc: CadDocument): string {
  const sets = madeSets(doc);
  return sets.length ? ` This drawing holds ${sets.slice(0, 12).map((s) => `the ${s.what} "${s.name}" (change it with ${s.changeWith})`).join(", ")}: windows, doors, panels and layers in these are changed with that tool.` : "";
}

/** Characters of list_entities at the most: about 2,500 tokens. */
const LONGEST = 5_000;

/** A panel read from a PDF or a cut list: its place and size, without the names that say where it came from and without every corner. */
function readInShort(e: Entity, doc: CadDocument): Record<string, unknown> {
  const { name: _n, points: _p, closed: _c, ...rest } = summarize(e, doc);
  if (e.kind !== "polyline") return rest;
  const [xs, ys] = [e.points.map((p) => p.x), e.points.map((p) => p.y)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { ...rest, lowerLeft: { x: round(x), y: round(y) }, width: round(Math.max(...xs) - x), height: round(Math.max(...ys) - y), ...(e.points.length === 4 ? {} : { corners: e.points.length }) };
}

const handlers: Record<string, Handler> = {
  ...CAD_HANDLERS,
  ...COMMAND_HANDLERS,
  ...FILE_HANDLERS,
  ...CUT_HANDLERS,
  ...JOB_HANDLERS, ...TRIM_HANDLERS,
  get_drawing_info() {
    const { doc, selection } = store();
    const byKind: Record<string, number> = {};
    for (const e of doc.entities) if (!e.bufferOf) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    const box = bboxOf(doc.entities.filter((e) => e.kind !== "guide"));
    const sets = madeSets(doc);
    return {
      units: "mm (display units: " + doc.units + ")",
      layers: doc.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, locked: l.locked, ...(l.frozen ? { frozen: true } : {}), scale: `1:${+l.scale.toFixed(4)}`, ...(l.cut ? { work: l.cut.kind, ...(l.cut.depth ? { depth: round(l.cut.depth) } : {}) } : {}) })),
      activeLayer: findLayer(doc, doc.activeLayerId)?.name,
      defaultTextHeightMm: round(defaultTextPaperMm() * layerScaleOf(doc, doc.activeLayerId)),
      entityCount: doc.entities.length,
      byKind,
      ...(sets.length ? { sets: sets.slice(0, 40), ...(sets.length > 40 ? { moreSets: sets.length - 40 } : {}), setsNote: "To change one of these, call its changeWith tool with its name. With only the name that tool returns all its settings. Don't change or draw its shapes one by one." } : {}),
      sheet: sheetInfo(doc),
      titleBlock: titleBlockOf(doc),
      layouts: (doc.layouts ?? []).map((l) => ({ id: l.id, name: l.name, viewports: l.viewports.map((v) => viewportInfo(doc, v)) })),
      bbox: box ? { minX: round(box.minX), minY: round(box.minY), maxX: round(box.maxX), maxY: round(box.maxY) } : null,
      selection: [...selection],
      editingSymbol: !!editingSymbol(doc),
    };
  },

  list_entities(a) {
    onlyKeys(a, ["kind", "layer", "bbox", "limit", "panels"], "list_entities");
    const { doc, index } = store();
    if (a.panels !== undefined) {
      if (Object.keys(a).length > 1) fail("'panels' goes alone: leave out kind, layer, bbox and limit.");
      return listPanels(a.panels);
    }
    const limit = Math.min(200, Math.max(1, Math.floor(numArg(a, "limit", { def: 50 }))));
    let ents = doc.entities.filter((e) => !e.bufferOf);
    // Rooms are labels, and doors and windows are part of a wall: the list then has the objects that hold them.
    const part = typeof a.kind === "string" ? /^(room|door|window|opening)s?$/i.exec(a.kind)?.[1].toLowerCase() : undefined;
    if (part) {
      const windows = (e: Entity, want: boolean) => e.kind === "wall" && !!e.openings?.some((o) => isWindow(doc, o.symbolId) === want);
      const held = ents.filter((e) => (part === "room" ? e.kind === "text" && !!e.room : part === "opening" ? e.kind === "wall" && !!e.openings?.length : windows(e, part === "window")));
      // The windows of a panel layout are somewhere else.
      if (held.length || !setsHint(doc)) [ents, a] = [held, { ...a, kind: undefined }];
    }
    if (a.kind !== undefined && !ENTITY_KINDS.includes(a.kind as string)) fail(`There is no kind ${JSON.stringify(a.kind)}. The kinds are ${ENTITY_KINDS.join(", ")}. Doors and windows are part of a wall: list kind wall and look at its openings.${setsHint(doc)}`);
    if (a.kind !== undefined) ents = ents.filter((e) => e.kind === a.kind);
    if (a.layer !== undefined) {
      const l = typeof a.layer === "string" ? findLayer(doc, a.layer) : undefined;
      if (!l) fail(`No layer named ${JSON.stringify(a.layer)}`);
      ents = ents.filter((e) => e.layerId === l!.id);
    }
    if (a.bbox !== undefined) {
      const b = obj(a.bbox, "'bbox'");
      const q = { minX: numArg(b, "minX", { req: true }), minY: numArg(b, "minY", { req: true }), maxX: numArg(b, "maxX", { req: true }), maxY: numArg(b, "maxY", { req: true }) };
      ents = ents.filter((e) => {
        const eb = entityBBox(e, index.ctx);
        return !!eb && eb.minX <= q.maxX && eb.maxX >= q.minX && eb.minY <= q.maxY && eb.maxY >= q.minY;
      });
    }
    const shown = ents.slice(0, limit);
    // A few of these answers in a row would fill all the room that a local model has.
    const entities: Record<string, unknown>[] = [];
    let long = 0;
    for (const e of shown) {
      const s = e.tags?.includes(READ_TAG) ? readInShort(e, doc) : summarize(e, doc);
      long += JSON.stringify(s).length;
      if (entities.length && long > LONGEST) break;
      entities.push(s);
    }
    const more = ents.length - entities.length;
    const read = more > 0 && doc.entities.some((e) => e.tags?.includes(READ_TAG));
    const hint = more > 0 ? { more, hint: `${read ? 'For panels ask by number instead: list_entities {"panels": ["M-12", "M-14"]}. For the panels of one material or color use read_cut_list with that color, which this list does not know. ' : ""}To see others give kind, layer or a bbox.` } : {};
    const sets = setsAmong(doc, shown).slice(0, 20).map(({ name, changeWith }) => ({ name, changeWith }));
    return { total: ents.length, units: "mm", ...(sets.length ? { sets, setsNote: "Shapes with one of these names belong together: change them with its changeWith tool, not one by one." } : {}), ...hint, entities };
  },

  add_shapes(a) {
    onlyKeys(a, ["shapes", "layer"], "add_shapes");
    const { doc } = store();
    guardEditable(doc);
    if (!Array.isArray(a.shapes) || !a.shapes.length || a.shapes.length > 100) fail("'shapes' must be an array of 1 to 100 shapes");
    const layerOf = (ref: unknown): Layer => {
      const layer = ref === undefined ? findLayer(doc, doc.activeLayerId) : typeof ref === "string" ? findLayer(doc, ref) : undefined;
      if (!layer) return fail(ref === undefined ? "There is no layer to draw on." : `No layer named ${JSON.stringify(ref)} (use set_layer to create it)`);
      drawable(layer);
      return layer;
    };
    const layers = (a.shapes as unknown[]).map((sh, i) => layerOf(obj(sh, `shapes[${i}]`).layer ?? a.layer));
    const shapes = (a.shapes as unknown[]).map((sh, i) => buildShape(sh, i, layers[i].scale || 1));
    const settings = useToolStore.getState().settings;
    const skipped: string[] = [];
    const entities = shapes.map((s, i) => {
      const e = { ...s, id: newId(), layerId: layers[i].id, style: newStyle(settings, s as unknown as Shape), ...nameTag((a.shapes as Args[])[i]) } as Entity;
      return withStyle(e, styleArgs((a.shapes as Args[])[i]), skipped);
    });
    store().commit(addPatch(doc, `${AGENT_LABEL}add ${entities.length === 1 ? entities[0].kind : entities.length + " shapes"}`, entities));
    return {
      added: entities.map((e, i) => ({ id: e.id, kind: String((a.shapes as Args[])[i].kind), ...(e.tags ? { name: e.tags[0] } : {}) })),
      ...(skipped.length ? { fillSkippedOpenShapes: skipped } : {}),
      ...told([...(entities.some((e) => e.kind === "text") ? (sizeWarnings().warnings ?? []) : []), ...drawnOnPanels(entities), ...roomsAsText(entities)]),
    };
  },

  move_rotate_scale(a) {
    onlyKeys(a, ["ids", "mirrorX", "mirrorY", "dx", "dy", "angleDeg", "scale", "about"], "move_rotate_scale");
    const { doc } = store();
    guardEditable(doc);
    const ents = editable(doc, idsArg(a));
    if (!ents.length) fail("'ids' is empty");
    refusePart(ents);
    let about = pointArg(a, "about", false);
    if (!about) {
      const b = bboxOf(ents);
      about = b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 };
    }
    const T = buildTransform(a, about) ?? fail("Nothing to do: give dx/dy, angleDeg, scale, mirrorX or mirrorY");
    const moved = inRange(ents.map((e) => transformEntity(e, T)));
    store().commit(replacePatch(`${AGENT_LABEL}transform`, ents.map((e, i) => [e, moved[i]]), { transform: T }));
    const nextBox = bboxOf(moved);
    return {
      changed: ents.length,
      units: "mm",
      ...(nextBox ? { bbox: { minX: round(nextBox.minX), minY: round(nextBox.minY), maxX: round(nextBox.maxX), maxY: round(nextBox.maxY) } } : {}),
    };
  },

  select(a) {
    onlyKeys(a, ["ids"], "select");
    const { doc } = store();
    const ents = editable(doc, idsArg(a));
    store().setSelection(ents.map((e) => e.id));
    return { selected: ents.length };
  },

  async delete_entities(a, host) {
    onlyKeys(a, ["ids"], "delete_entities");
    const { doc } = store();
    guardEditable(doc);
    const asked = editable(doc, idsArg(a));
    if (!asked.length) fail("'ids' is empty");
    refusePartial(doc, asked);
    // The callouts and dimensions of a 3D view go with it: left behind they would point at nothing.
    const going = new Set(asked.map((e) => e.id));
    const groups = new Set(asked.flatMap((e) => (e.kind === "polyline" && e.view3d ? e.groups!.slice(-1) : [])));
    const notes = doc.entities.filter((e) => !going.has(e.id) && !e.locked && groups.has(notesOn(e) ?? ""));
    const ents = [...asked, ...notes];
    const parts = partsAmong(ents);
    const own = ownObjects();
    const others = host.unattended ? [] : ents.filter((e) => !own.has(e.id));
    if (others.length) {
      const kinds = [...new Set(others.map((e) => e.kind))].join(", ");
      const what = `${others.length} object${others.length === 1 ? "" : "s"} it didn't draw itself (${kinds})`;
      if (!(await host.confirm(`The agent wants to delete ${what}. You can undo it afterwards.`))) fail("The user did not allow the delete.");
    }
    // The drawing may have changed while the dialog was open.
    const now = store().doc;
    // Nobody is asked, and undo ends when another drawing is opened: keep a copy of work that is not on disk.
    const copy =
      host.unattended && store().isDirty() && ents.some((e) => !own.has(e.id))
        ? keepUnsaved()
        : {};
    const still = editable(now, ents.map((e) => e.id));
    store().commit(removePatch(now, `${AGENT_LABEL}delete`, still.map((e) => e.id)));
    return { deleted: still.length, ...(notes.length ? { withNotes: notes.length } : {}), ...(parts.length ? { note: `The whole scene is gone, also its parts ${parts.map((p) => JSON.stringify(p)).join(", ")}.` } : {}), ...copy };
  },

  set_layer(a) {
    onlyKeys(a, ["name", "work", "depth", "ids"], "set_layer");
    const cut = layerWork(a);
    const { doc } = store();
    guardEditable(doc);
    if (typeof a.name !== "string" || !a.name.trim() || a.name.length > 80) fail("'name' must be a layer name (1-80 characters)");
    const name = (a.name as string).trim();
    const existing = findLayer(doc, name);
    const ents = a.ids === undefined ? [] : editable(doc, idsArg(a));
    refusePart(ents);
    if (existing && ents.length) drawable(existing);
    return oneStep(existing ? "set layer" : "new layer", () => {
      /** Puts the shapes on the layer. Letters keep the size they have in the drawing. */
      const move = (to: Layer) => {
        const pairs = ents.filter((e) => e.layerId !== to.id).map((e): [Entity, Entity] => [e, (e.kind === "text" ? { ...e, layerId: to.id, height: (e.height * layerScaleOf(doc, e.layerId)) / (to.scale || 1) } : { ...e, layerId: to.id }) as Entity]);
        if (pairs.length) store().commit(replacePatch(`${AGENT_LABEL}move to layer`, pairs));
        return a.ids === undefined ? {} : { moved: pairs.length };
      };
      if (existing) {
        if (cut && JSON.stringify(cut) !== JSON.stringify(existing.cut)) store().commit({ label: `${AGENT_LABEL}layer work`, ops: [{ op: "layer", before: existing, after: { ...existing, cut }, index: doc.layers.indexOf(existing) }] });
        if (existing.id !== doc.activeLayerId) store().commit({ label: `${AGENT_LABEL}set layer`, ops: [{ op: "activeLayer", before: doc.activeLayerId, after: existing.id }] });
        const on = store().doc.entities.filter((e) => e.layerId === existing.id && !ents.includes(e) && e.kind !== "text" && e.kind !== "dimension");
        const now = cut && cut.kind !== "through" && JSON.stringify(cut) !== JSON.stringify(existing.cut) && on.length ? { warnings: [`This also changes the work of what was on layer "${existing.name}" before: ${on.slice(0, 8).map((e) => e.tags?.[0] ?? `${e.kind} ${e.id}`).join(", ")}${on.length > 8 ? " and more" : ""}. None of it is cut through now. If the outline of a part is among it, give the grooves a layer of their own and set this one back with work through.`] } : {};
        return { layer: existing.name, created: false, ...(cut ?? existing.cut ? { work: (cut ?? existing.cut)!.kind, depth: (cut ?? existing.cut)!.depth } : {}), ...move(existing), ...now, scale: `1:${+existing.scale.toFixed(4)}` };
      }
      const active = findLayer(doc, doc.activeLayerId);
      const layer: Layer = { id: newId("layer"), name, visible: true, locked: false, scale: active?.scale ?? 48, ...(cut ? { cut } : {}) };
      store().commit({
        label: `${AGENT_LABEL}new layer`,
        ops: [
          { op: "layer", before: null, after: layer, index: doc.layers.length },
          { op: "activeLayer", before: doc.activeLayerId, after: layer.id },
        ],
      });
      return { layer: name, created: true, ...(cut ? { work: cut.kind, ...(cut.depth ? { depth: round(cut.depth) } : {}) } : {}), ...move(layer), scale: `1:${+layer.scale.toFixed(4)}` };
    });
  },

  undo(a) {
    onlyKeys(a, ["steps"], "undo");
    const steps = Math.floor(numArg(a, "steps", { def: 1 }));
    if (steps < 1 || steps > 10) fail("'steps' must be 1 to 10");
    let done = 0;
    while (done < steps && store().undoStack.at(-1)?.label.startsWith(AGENT_LABEL)) {
      store().undo();
      done++;
    }
    if (!done) fail("The last step was not the agent's, so there is nothing of the agent's to undo.");
    return { undone: done };
  },

  send_instructions(a, host) {
    onlyKeys(a, ["task", "instructions"], "send_instructions");
    if (!host.offerInstructions) return fail("You are the agent that draws: follow the instructions you have.");
    try {
      return host.offerInstructions(a.task, a.instructions);
    } catch (e) {
      return fail((e as Error).message);
    }
  },

  zoom_fit(_a, host) {
    host.zoomFit();
    return { ok: true };
  },
};

// _mark_done is the bridge confirming that a file is written or moved. The model never sees it: MCP
// lists only AGENT_TOOLS and route.ts refuses any other name.
const KNOWN = new Set([...AGENT_TOOLS.map((t) => t.name), "_mark_done"]);

/** Run one tool. Resolves with a JSON-serializable result; rejects with AgentToolError for refusals and bad args. */
export async function runAgentTool(name: string, args: unknown, host: AgentHost): Promise<unknown> {
  if (!KNOWN.has(name) || !handlers[name]) fail(`Unknown tool '${name}'`);
  if (host.readOnly && !READ_ONLY_TOOLS.has(name)) fail("Nothing may be drawn or changed now. Only write the instructions, as your answer.");
  const a = lengthsInMm(name, args === undefined || args === null ? {} : obj(args, "arguments"));
  // A viewport or file is not an object of the drawing, so its id is left alone.
  return lengthsAsDrawn(name, await handlers[name](name === "edit_viewports" ? a : (withIds(a) as Args), host));
}
