// Runs Agent Bridge tools against the open drawing. No DOM: the host passes in
// the two things that need the UI (asking the user, zooming the view).
// Every change is one commit labelled "Agent: <tool>", so it is one undo step.
import type { CadDocument, Entity, Id, Layer } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { type Transform2D, multiply, translation } from "../kernel/transform";
import { rotateAbout, scaleAbout, transformEntity } from "../kernel/edit";
import { entityBBox, unionBox } from "../kernel/prims";
import { addPatch, removePatch, replacePatch } from "../state/ops";
import { canSelect } from "../state/selection";
import { editingSymbol } from "../state/symbolEditOps";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { newStyle } from "../tools/runtime";
import { AGENT_LABEL, AGENT_TOOLS } from "./toolDefs";

export interface AgentHost {
  /** Ask the user to allow a destructive action. */
  confirm(message: string): Promise<boolean>;
  zoomFit(): void;
}

/** A refusal or bad argument: the message goes back to the model as the tool's error. */
export class AgentToolError extends Error {}

const fail = (msg: string): never => {
  throw new AgentToolError(msg);
};
const store = () => useDocumentStore.getState();
const DEG = Math.PI / 180;
const MAX_COORD = 1e7;
const round = (v: number) => Math.round(v * 1000) / 1000;
const rp = (p: Vec2) => ({ x: round(p.x), y: round(p.y) });

// ---------------------------------------------------------------- argument checks

type Args = Record<string, unknown>;

function obj(v: unknown, what: string): Args {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(`${what} must be an object`);
  return v as Args;
}
function numArg(a: Args, k: string, opts: { req?: boolean; min?: number; pos?: boolean; def?: number } = {}): number {
  const v = a[k];
  if (v === undefined || v === null) {
    if (opts.req) fail(`missing number '${k}'`);
    return opts.def ?? 0;
  }
  if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > MAX_COORD) fail(`'${k}' must be a finite number (got ${JSON.stringify(v)})`);
  const n = v as number;
  if (opts.pos && n <= 0) fail(`'${k}' must be greater than 0`);
  if (opts.min !== undefined && n < opts.min) fail(`'${k}' must be at least ${opts.min}`);
  return n;
}
function pointArg(a: Args, k: string, req = true): Vec2 | undefined {
  const v = a[k];
  if (v === undefined) return req ? fail(`missing point '${k}' {x, y}`) : undefined;
  const p = obj(v, `'${k}'`);
  return { x: numArg(p, "x", { req: true }), y: numArg(p, "y", { req: true }) };
}
function pointsArg(a: Args, k: string, min: number): Vec2[] {
  const v = a[k];
  if (!Array.isArray(v) || v.length < min || v.length > 10000) fail(`'${k}' must be an array of at least ${min} points {x, y}`);
  return (v as unknown[]).map((p, i) => {
    const o = obj(p, `${k}[${i}]`);
    return { x: numArg(o, "x", { req: true }), y: numArg(o, "y", { req: true }) };
  });
}
function idsArg(a: Args): Id[] {
  const v = a.ids;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string") || v.length > 5000) fail("'ids' must be an array of entity id strings");
  return [...new Set(v as string[])];
}
function onlyKeys(a: Args, allowed: string[], what: string) {
  for (const k of Object.keys(a)) if (!allowed.includes(k)) fail(`${what}: unknown field '${k}'`);
}

// ---------------------------------------------------------------- helpers

function guardEditable(doc: CadDocument) {
  if (editingSymbol(doc)) fail("The user is editing a symbol right now; try again after they close it.");
}

const layerScaleOf = (doc: CadDocument, id: Id) => doc.layers.find((l) => l.id === id)?.scale || 1;
const defaultTextPaperMm = () => useToolStore.getState().settings.textHeight || 3;

function findLayer(doc: CadDocument, ref: string): Layer | undefined {
  return doc.layers.find((l) => l.id === ref) ?? doc.layers.find((l) => l.name.toLowerCase() === ref.toLowerCase());
}

/** Entities the agent may change: by id, existing, and selectable (not locked, layer visible and unlocked). */
function editable(doc: CadDocument, ids: Id[]): Entity[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const out: Entity[] = [];
  const missing: Id[] = [];
  const locked: Id[] = [];
  for (const id of ids) {
    const e = byId.get(id);
    if (!e) missing.push(id);
    else if (!canSelect(doc, e) || e.bufferOf) locked.push(id);
    else out.push(e);
  }
  if (missing.length) fail(`No entity with id ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? " ..." : ""}`);
  if (locked.length) fail(`Locked or on a hidden/locked layer, so not editable: ${locked.slice(0, 10).join(", ")}`);
  return out;
}

function bboxOf(ents: Entity[]) {
  const ctx = store().index.ctx;
  let box = null;
  for (const e of ents) {
    const b = entityBBox(e, ctx);
    if (b && Number.isFinite(b.minX)) box = box ? unionBox(box, b) : b;
  }
  return box;
}

/** Short, model-friendly description of an entity. */
function summarize(e: Entity, doc: CadDocument): Record<string, unknown> {
  const layer = doc.layers.find((l) => l.id === e.layerId)?.name ?? e.layerId;
  const base: Record<string, unknown> = { id: e.id, kind: e.kind, layer };
  if (e.locked) base.locked = true;
  switch (e.kind) {
    case "line":
      return { ...base, a: rp(e.a), b: rp(e.b) };
    case "polyline":
      return { ...base, closed: e.closed, points: e.points.slice(0, 50).map(rp), ...(e.points.length > 50 ? { morePoints: e.points.length - 50 } : {}) };
    case "polygon":
      return { ...base, points: e.points.slice(0, 50).map(rp) };
    case "rect":
      return { ...base, center: rp(e.center), width: round(e.width), height: round(e.height), rotation: round(e.rotation / DEG) };
    case "circle":
      return { ...base, center: rp(e.center), r: round(e.r) };
    case "arc":
      return { ...base, center: rp(e.center), r: round(e.r), startDeg: round(e.start / DEG), endDeg: round(e.end / DEG) };
    case "ellipse":
      return { ...base, center: rp(e.center), rx: round(e.rx), ry: round(e.ry), rotation: round(e.rotation / DEG) };
    case "text":
      return { ...base, position: rp(e.position), text: e.text.slice(0, 200), height: round(e.height * layerScaleOf(doc, e.layerId)) };
    default: {
      const b = entityBBox(e, store().index.ctx);
      return b ? { ...base, bbox: { minX: round(b.minX), minY: round(b.minY), maxX: round(b.maxX), maxY: round(b.maxY) } } : base;
    }
  }
}

const SHAPE_FIELDS: Record<string, string[]> = {
  line: ["a", "b"],
  polyline: ["points", "closed"],
  rect: ["center", "width", "height", "rotation", "cornerRadius"],
  circle: ["center", "r"],
  arc: ["center", "r", "startDeg", "endDeg"],
  ellipse: ["center", "rx", "ry", "rotation"],
  polygon: ["points"],
  text: ["position", "text", "size", "height", "rotation", "align"],
};

/** Geometry of one add_shapes item (no id, layer or style yet). */
function buildShape(raw: unknown, i: number, layerScale: number): Record<string, unknown> {
  const s = obj(raw, `shapes[${i}]`);
  const kind = s.kind;
  if (typeof kind !== "string" || !SHAPE_FIELDS[kind]) fail(`shapes[${i}].kind must be one of ${Object.keys(SHAPE_FIELDS).join(", ")}`);
  const k = kind as string;
  onlyKeys(s, ["kind", ...SHAPE_FIELDS[k]], `shapes[${i}] (${k})`);
  try {
    switch (k) {
      case "line": {
        const a = pointArg(s, "a")!;
        const b = pointArg(s, "b")!;
        if (a.x === b.x && a.y === b.y) fail("a and b are the same point");
        return { kind: "line", a, b };
      }
      case "polyline":
        if (s.closed !== undefined && typeof s.closed !== "boolean") fail("'closed' must be true or false");
        return { kind: "polyline", points: pointsArg(s, "points", 2), closed: s.closed === true };
      case "polygon":
        return { kind: "polygon", points: pointsArg(s, "points", 3) };
      case "rect":
        return {
          kind: "rect",
          center: pointArg(s, "center"),
          width: numArg(s, "width", { req: true, pos: true }),
          height: numArg(s, "height", { req: true, pos: true }),
          rotation: numArg(s, "rotation") * DEG,
          cornerRadius: numArg(s, "cornerRadius", { min: 0 }),
        };
      case "circle":
        return { kind: "circle", center: pointArg(s, "center"), r: numArg(s, "r", { req: true, pos: true }) };
      case "arc":
        return {
          kind: "arc",
          center: pointArg(s, "center"),
          r: numArg(s, "r", { req: true, pos: true }),
          start: numArg(s, "startDeg", { req: true }) * DEG,
          end: numArg(s, "endDeg", { req: true }) * DEG,
        };
      case "ellipse":
        return {
          kind: "ellipse",
          center: pointArg(s, "center"),
          rx: numArg(s, "rx", { req: true, pos: true }),
          ry: numArg(s, "ry", { req: true, pos: true }),
          rotation: numArg(s, "rotation") * DEG,
        };
      default: {
        if (s.size === undefined && s.height === undefined)
          fail(`missing 'size' (letter height in mm; the app's usual size on this layer is ${round(defaultTextPaperMm() * layerScale)} mm)`);
        if (typeof s.text !== "string" || !s.text.trim() || s.text.length > 2000) fail("'text' must be a non-empty string (max 2000 characters)");
        const align = s.align ?? "left";
        if (align !== "left" && align !== "center" && align !== "right") fail("'align' must be left, center or right");
        return {
          kind: "text",
          position: pointArg(s, "position"),
          text: s.text,
          // Entities store paper mm (× layer scale in the model); the agent works in model mm.
          // `height` is accepted as another name for `size`. No silent default: at an architectural
          // layer scale the app's usual text is ~144 mm, far too big for a small part.
          height: numArg(s, s.size === undefined && s.height !== undefined ? "height" : "size", { req: true, pos: true }) / layerScale,
          rotation: numArg(s, "rotation") * DEG,
          align,
        };
      }
    }
  } catch (e) {
    if (e instanceof AgentToolError) fail(`shapes[${i}] (${k}): ${e.message}`);
    throw e;
  }
  return fail("unreachable");
}

// ---------------------------------------------------------------- tools

type Handler = (a: Args, host: AgentHost) => unknown | Promise<unknown>;

const handlers: Record<string, Handler> = {
  get_drawing_info() {
    const { doc, selection } = store();
    const byKind: Record<string, number> = {};
    for (const e of doc.entities) if (!e.bufferOf) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    const box = bboxOf(doc.entities.filter((e) => e.kind !== "guide"));
    return {
      units: "mm (display units: " + doc.units + ")",
      layers: doc.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, locked: l.locked, scale: `1:${+l.scale.toFixed(4)}` })),
      activeLayer: findLayer(doc, doc.activeLayerId)?.name,
      defaultTextHeightMm: round(defaultTextPaperMm() * layerScaleOf(doc, doc.activeLayerId)),
      entityCount: doc.entities.length,
      byKind,
      bbox: box ? { minX: round(box.minX), minY: round(box.minY), maxX: round(box.maxX), maxY: round(box.maxY) } : null,
      selection: [...selection],
      editingSymbol: !!editingSymbol(doc),
    };
  },

  list_entities(a) {
    onlyKeys(a, ["kind", "layer", "bbox", "limit"], "list_entities");
    const { doc, index } = store();
    const limit = Math.min(200, Math.max(1, Math.floor(numArg(a, "limit", { def: 50 }))));
    let ents = doc.entities.filter((e) => !e.bufferOf);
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
    return { total: ents.length, entities: ents.slice(0, limit).map((e) => summarize(e, doc)) };
  },

  add_shapes(a) {
    onlyKeys(a, ["shapes", "layer"], "add_shapes");
    const { doc } = store();
    guardEditable(doc);
    if (!Array.isArray(a.shapes) || !a.shapes.length || a.shapes.length > 100) fail("'shapes' must be an array of 1 to 100 shapes");
    let layer = findLayer(doc, doc.activeLayerId);
    if (a.layer !== undefined) {
      layer = typeof a.layer === "string" ? findLayer(doc, a.layer) : undefined;
      if (!layer) fail(`No layer named ${JSON.stringify(a.layer)} (use set_layer to create it)`);
    }
    if (!layer) return fail("There is no layer to draw on.");
    if (layer.locked || !layer.visible) fail(`Layer '${layer.name}' is locked or hidden`);
    const scale = layer.scale || 1;
    const shapes = (a.shapes as unknown[]).map((sh, i) => buildShape(sh, i, scale));
    const settings = useToolStore.getState().settings;
    const entities = shapes.map((s) => ({ ...s, id: newId(), layerId: layer.id, style: newStyle(settings, s.kind as string) }) as Entity);
    store().commit(addPatch(doc, `${AGENT_LABEL}add ${entities.length === 1 ? entities[0].kind : entities.length + " shapes"}`, entities));
    return { added: entities.map((e) => ({ id: e.id, kind: e.kind })) };
  },

  move_rotate_scale(a) {
    onlyKeys(a, ["ids", "dx", "dy", "angleDeg", "scale", "about"], "move_rotate_scale");
    const { doc } = store();
    guardEditable(doc);
    const ents = editable(doc, idsArg(a));
    if (!ents.length) fail("'ids' is empty");
    const dx = numArg(a, "dx");
    const dy = numArg(a, "dy");
    const ang = numArg(a, "angleDeg");
    const k = a.scale === undefined ? 1 : numArg(a, "scale", { pos: true });
    if (!dx && !dy && !ang && k === 1) fail("Nothing to do: give dx/dy, angleDeg or scale");
    let about = pointArg(a, "about", false);
    if (!about) {
      const b = bboxOf(ents);
      about = b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 };
    }
    let T: Transform2D = scaleAbout(about, k);
    if (ang) T = multiply(rotateAbout(about, ang * DEG), T);
    if (dx || dy) T = multiply(translation(dx, dy), T);
    store().commit(replacePatch(`${AGENT_LABEL}transform`, ents.map((e) => [e, transformEntity(e, T)]), { transform: T }));
    return { changed: ents.length };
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
    const ents = editable(doc, idsArg(a));
    if (!ents.length) fail("'ids' is empty");
    const kinds = [...new Set(ents.map((e) => e.kind))].join(", ");
    const ok = await host.confirm(`The agent wants to delete ${ents.length} object${ents.length === 1 ? "" : "s"} (${kinds}). You can undo it afterwards.`);
    if (!ok) fail("The user did not allow the delete.");
    // The drawing may have changed while the dialog was open.
    const now = store().doc;
    const still = editable(now, ents.map((e) => e.id));
    store().commit(removePatch(now, `${AGENT_LABEL}delete`, still.map((e) => e.id)));
    return { deleted: still.length };
  },

  set_layer(a) {
    onlyKeys(a, ["name"], "set_layer");
    const { doc } = store();
    guardEditable(doc);
    if (typeof a.name !== "string" || !a.name.trim() || a.name.length > 80) fail("'name' must be a layer name (1-80 characters)");
    const name = (a.name as string).trim();
    const existing = findLayer(doc, name);
    if (existing) {
      if (existing.id !== doc.activeLayerId) store().commit({ label: `${AGENT_LABEL}set layer`, ops: [{ op: "activeLayer", before: doc.activeLayerId, after: existing.id }] });
      return { layer: existing.name, created: false };
    }
    const active = findLayer(doc, doc.activeLayerId);
    const layer: Layer = { id: newId("layer"), name, visible: true, locked: false, scale: active?.scale ?? 48 };
    store().commit({
      label: `${AGENT_LABEL}new layer`,
      ops: [
        { op: "layer", before: null, after: layer, index: doc.layers.length },
        { op: "activeLayer", before: doc.activeLayerId, after: layer.id },
      ],
    });
    return { layer: name, created: true };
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

  zoom_fit(_a, host) {
    host.zoomFit();
    return { ok: true };
  },
};

const KNOWN = new Set(AGENT_TOOLS.map((t) => t.name));

/** Run one tool. Resolves with a JSON-serializable result; rejects with AgentToolError for refusals and bad args. */
export async function runAgentTool(name: string, args: unknown, host: AgentHost): Promise<unknown> {
  if (!KNOWN.has(name) || !handlers[name]) fail(`Unknown tool '${name}'`);
  const a = args === undefined || args === null ? {} : obj(args, "arguments");
  return handlers[name](a, host);
}
