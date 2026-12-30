// Agent tools that run the `tcad` commands (src/api/commands) on the open drawing.
// The adapter adds what those commands leave out: the agent's undo label, its stricter
// limits (checked by each tool first), and one undo step for a whole call, or no change.
import type { AiNote } from "../kernel/aiNotes";
import { notesOf, placedNotes } from "../state/aiNotes";
import type { Patch } from "../state/ops";
import { tableOf } from "../state/tables";
import { detailsOf } from "../state/panelDetails";
import { VIEW_CHANGED, viewOfPanels } from "../state/panelViews";
import { panelsOf } from "../state/panels";
import { fixings } from "../kernel/fixings";
import { wallSection } from "../kernel/wallSection";
import { execute } from "../api/commands";
import { NEVER_SAVED, UNDO_LIMIT, type SessionLike } from "../api/session";
import { snapshotStore, storeSession } from "../state/storeSession";
import { useToolStore } from "../state/useToolStore";
import { useDocumentStore } from "../state/useDocumentStore";
import { sheetRoom, titleBlockOf } from "../state/titleBlock";
import { normalizeSheet, paperMm, setOnSheet } from "../state/sheetModel";
import { bestScale, fillingWindows, fuller, mainExtent, onOneThing, refilled, share, smallWarning, uncut, untitled, windowAround } from "./sheetFill";
import { viewOf } from "../state/solidViews";
import { tagsAt } from "../state/roomTags";
import { hidingCuts, orderOf, placedLayers, readyLayers, refuseTurned } from "./wallLayers";
import { byWords, offJoints, underside } from "./lights";
import { sayLength } from "./lengths";
import { clearTargets, problemsInShort } from "./panelLists";
import { cutOff, refuseRoomInRoom, refuseStacked, watchRooms } from "./guards";
import { namesFor } from "./madeSets";
import { besideMiddle, placeOpenings } from "./openingPlaces";
import { besideOf, overScene, partOf, partsOf, refusePart, type Scene, sceneAt, scaleOf } from "./scenes";
import { lookOfFinish } from "./finishColor";
import { placesNamed } from "./openingNames";
import { keepUnsaved } from "./fileTools";
import { outlineAround, revisionRows } from "../state/revisions";
import { type FindOptions, findText, finder, replaceWords } from "../state/findText";
import { layoutPaper, onSheet } from "../state/sheetModel";
import { isPartCallout, notesOn } from "../state/viewNotes";
import { readView } from "../kernel/solidItems";
import { transformEntity } from "../kernel/edit";
import { removePatch, replacePatch } from "../state/ops";
import { type WallBuild, layerName } from "../kernel/wallBuild";
import type { ViewSpec } from "../kernel/solidViews";
import { PAPER_SIZES } from "../io/plot";
import type { CadDocument, Entity, PaperViewport } from "../kernel/types";
import { bboxOf, nameTag, idsFor, ownObjects, ownProp, type AgentHost, type Args, type Handler, drawable, editable, fail, findLayer, readable, guardEditable, idsArg, layerScaleOf, numArg, obj, onlyKeys, pointArg, round, drawingWarnings, rp, store, isImperial, layoutArg, styleArgs, scaleList, sheetInfo, viewportInfo } from "./common";
import { AGENT_LABEL, DETAILS, PANELS, WALL_STYLE_IDS } from "./toolDefs";

/** The open drawing, with every step named as the agent's: its undo and ownObjects go by that name. */
const agentSession: SessionLike = Object.create(storeSession, {
  commit: { value: (p: Parameters<SessionLike["commit"]>[0]) => storeSession.commit({ ...p, label: AGENT_LABEL + p.label }) },
});

type RunCommand = (command: string, args: Args) => unknown;

/** Ask before removing something the agent didn't make. Working unattended nobody is asked, and a copy of unsaved work is kept instead. */
export async function okToRemove(host: AgentHost, what: string): Promise<{ __keep?: { name: string; base64: string } }> {
  const s = store();
  guardEditable(s.doc);
  if (host.unattended) return s.isDirty() ? keepUnsaved() : {};
  if (!(await host.confirm(`The agent wants to ${what}. You can undo it afterwards.`))) fail("The user did not allow that. Leave it as it is.");
  // The answer was about the drawing as it was when the question came up.
  if (store().version !== s.version || store().loadSeq !== s.loadSeq) fail("The drawing changed while the user was being asked, so nothing was removed. Look at it again first.");
  return {};
}

type Box = { x: number; y: number; width: number; height: number; name?: string };

/**
 * A model that moves a window often sends the openings without their names. Each one keeps the name it had: the one
 * in the same place, or else the one of the same size. An opening that gives a name, also an empty one, is left alone.
 */
function keepNames(next: unknown[], old: Box[]): unknown[] {
  const near = (a: unknown, b: number) => typeof a === "number" && Math.abs(a - b) < 1;
  const out = [...next];
  const open = (o: unknown): o is Box => !!o && typeof o === "object" && (o as Box).name === undefined;
  const given = new Set(next.map((o) => (o as Box | null)?.name));
  let left = old.filter((o) => !o.name || !given.has(o.name));
  const take = (i: number, from: Box) => {
    left = left.filter((o) => o !== from);
    // Without a name in the old list there is nothing to keep, but its place is taken.
    out[i] = { ...(out[i] as Box), name: from.name ?? "" };
  };
  out.forEach((o, i) => {
    const same = open(o) && left.find((w) => near(o.x, w.x) && near(o.y, w.y));
    if (same) take(i, same);
  });
  const sizes = left.map((w) => [w.width, w.height] as const);
  for (const [w, h] of sizes) {
    const fits = (o: Box) => near(o.width, w) && near(o.height, h);
    const byPlace = (a: Box, b: Box) => a.x - b.x || a.y - b.y;
    const from = left.filter(fits).sort(byPlace);
    const to = out.flatMap((o, i) => (open(o) && fits(o) ? [{ i, o }] : [])).sort((a, b) => byPlace(a.o, b.o));
    // As many as before: they keep their order along the wall. Otherwise it is a guess which one went, so no name is made up.
    if (from.length === to.length) to.forEach(({ i }, n) => take(i, from[n]));
  }
  return out.map((o) => {
    if (!o || typeof o !== "object" || (o as Box).name !== "") return o;
    const { name: _n, ...rest } = o as Box;
    return rest;
  });
}

/** What the commands are called for the agent. A message that names one it doesn't have sends it in circles. */
const TOOL_OF: Record<string, string> = {
  "solids.edit": "edit_solids", "solids.info": "edit_solids", "draw.solids": "draw_solids", "wall3d.edit": "edit_wall_view", "wall3d.info": "edit_wall_view", "draw.wall3d": "draw_wall_view",
  "panels.edit": "edit_panels", "panels.info": "edit_panels", "draw.panels": "draw_panels", "details.edit": "edit_panel_details", "draw.details": "draw_panel_details", "draw.flats": "draw_panel_flats", "draw.foldedPanel": "draw_folded_panel", "draw.sections": "draw_panel_sections", "draw.fixings": "draw_panel_fixings",
  "sections.edit": "edit_panel_sections", "fixings.edit": "edit_panel_fixings", "revisions.list": "list_revisions", "revisions.add": "add_revision", "revisions.edit": "edit_revision", "revisions.remove": "edit_revision", "draw.revision": "draw_revision",
  "sheet.text": "add_sheet_text", "sheet.texts": "edit_sheet_text", "sheet.text.edit": "edit_sheet_text", "sheet.text.delete": "edit_sheet_text", "text.find": "find_replace_text", "text.replace": "find_replace_text", "underlay.info": "edit_underlay", "underlay.set": "edit_underlay", "underlay.remove": "edit_underlay",
  "cutlist.set": "correct_cut_list", "cutlist.omit": "correct_cut_list", "cutlist.keep": "correct_cut_list", "cutlist.add": "correct_cut_list", "cutlist.clear": "undo", "cutlist.extra": "set_cut_extras", "cutlist.fixes": "read_cut_list", "cutlist.draw": "place_cut_list", "panels.number": "export_panel_cuts",
  "note.list": "list_notes", "note.done": "answer_note", "note.ask": "answer_note",
  "table.edit": "edit_table", "draw.table": "add_table", "draw.callout": "add_callouts", "draw.planDims": "dimension_plan", "draw.roomDims": "dimension_plan", "draw.schedule": "schedule_openings", "draw.roomSchedule": "schedule_rooms", "draw.openingTypes": "draw_window_types", "draw.interiors": "draw_interiors", "draw.roof": "draw_roof", "draw.elevations": "draw_elevations", "draw.section": "draw_section", "draw.wallSection": "draw_wall_section", "draw.foundation": "draw_foundation", "draw.framing": "draw_framing", "views.list": "mark_views", "views.edit": "mark_views", "draw.viewTitle": "mark_views", "draw.mark": "mark_views", "draw.grid": "mark_views", "opening.add": "insert_symbols", "draw.dim3d": "add_view_dimensions", "layout.add": "add_layout", "viewport.set": "edit_viewports", "viewport.add": "edit_viewports",
  "panels.read": "read_panels", "holes.copy": "copy_holes", "holes.check": "check_holes", "draw.holeDims": "dimension_holes", "cut.check": "check_cutting", "corners.relieve": "relieve_corners", "export.cut": "export_cutting", "export.cutsheets": "export_cutting", "panels.cut": "export_panel_cuts",
};
export const toolWords = (message: string) => message.replace(/\b[a-z0-9]+(?:\.[a-zA-Z0-9]+)+\b/g, (w) => (Object.hasOwn(TOOL_OF, w) ? TOOL_OF[w] : w));

/** Run `fn`'s commands as one undo step called `label`. If it fails, nothing is done. */
export function oneStep<T>(label: string, fn: (run: RunCommand) => T): T {
  guardEditable(store().doc);
  const { undoStack: before, savedTop } = store();
  const restore = snapshotStore();
  const run: RunCommand = (command, args) => {
    const r = execute(agentSession, command, args);
    return r.ok ? r.data : fail(toolWords(r.error.message));
  };
  let out: T;
  try {
    out = fn(run);
  } catch (e) {
    if (store().undoStack !== before) restore();
    throw e;
  }
  const had = new Set(before);
  const added = store().undoStack.filter((p) => !had.has(p));
  if (added.length) {
    const undoStack = [...before, { label: AGENT_LABEL + label, ops: added.flatMap((p) => p.ops) }].slice(-UNDO_LIMIT);
    // As in commitPatch: a saved state that fell off the full stack can't be reached by undo any more.
    const lost = undoStack.length <= before.length && (savedTop === null || (savedTop !== NEVER_SAVED && !undoStack.includes(savedTop)));
    useDocumentStore.setState({ undoStack, savedTop: lost ? NEVER_SAVED : savedTop });
  }
  return out;
}

/** The last step before the agent began with the note it is at. */
let noteFrom: Patch | null = null;

/** Changes made after the notes were read and before the first answer, when that were more steps than answers so far: a model may do all notes first and answer them afterwards. */
let ahead: { steps: Patch[]; left: number } | null = null;

const NOTE_STEP = `${AGENT_LABEL}note`;

/** Whether the agent did anything after a step, and what it added or changed, as far as that is still there. */
function changedSince(from: Patch | null): { any: boolean; ids: string[]; steps: Patch[] } {
  const { undoStack, doc } = store();
  let last = from ? undoStack.lastIndexOf(from) : -1;
  if (last < 0) {
    // Undone, or nothing was read yet: what the agent did last counts, back to a note or a step of the user.
    last = undoStack.length - 1;
    while (last >= 0 && undoStack[last].label.startsWith(AGENT_LABEL) && undoStack[last].label !== NOTE_STEP) last--;
  }
  const steps = undoStack.slice(last + 1).filter((p) => p.label.startsWith(AGENT_LABEL));
  const ops = steps.flatMap((p) => p.ops);
  const ids = new Set(ops.flatMap((o) => (o.op === "add" ? [o.entity.id] : o.op === "replace" ? [o.after.id] : [])));
  return { any: ops.length > 0, ids: doc.entities.flatMap((e) => (ids.has(e.id) ? [e.id] : [])), steps };
}

/** What of these steps lies at the mark of a note, and is still there. Null when none of them was there. */
function changedAt(note: AiNote, steps: Patch[]): string[] | null {
  const { doc, index } = store();
  const box = placedNotes(doc, index.ctx).find((p) => p.note.no === note.no)?.box ?? note.box;
  const here = steps.flatMap((p) => p.ops).flatMap((o) => {
    const both = o.op === "add" || o.op === "remove" ? [o.entity] : o.op === "replace" ? [o.before, o.after] : [];
    const hit = both.some((e) => { const b = bboxOf([e]); return note.on?.includes(e.id) || (b && b.minX <= box.maxX && b.maxX >= box.minX && b.minY <= box.maxY && b.maxY >= box.minY); });
    return hit ? [both[0].id] : [];
  });
  const ids = new Set(here);
  return here.length ? doc.entities.flatMap((e) => (ids.has(e.id) ? [e.id] : [])) : null;
}

/** Run `fn` for each item of a[key] as one undo step called `label`. If one fails, nothing in the call is done. */
function asOneStep<T>(a: Args, key: string, max: number, label: string, fn: (item: Args, run: RunCommand) => T): T[] {
  guardEditable(store().doc);
  const items = a[key];
  if (!Array.isArray(items) || !items.length || items.length > max) return fail(`'${key}' must be an array of 1 to ${max} items`);
  return oneStep(label, (run) =>
    items.map((raw, i) => {
      try {
        return fn(obj(raw, "item"), run);
      } catch (e) {
        return fail(`${key}[${i}]: ${(e as Error).message} (nothing in this call was done)`);
      }
    }),
  );
}

/** The number of a revision, as the commands read it: a model also sends 1 for "1", or a space with it. */
const revisionNo = (a: Args): Args => (typeof a.no === "string" || typeof a.no === "number" ? { ...a, no: String(a.no).trim() } : a);

/** Marks of a revision that the user locked are not the agent's to change. A layer that is only hidden is where earlier clouds are kept. */
function refuseLockedMarks(marks: Entity[]) {
  const { layers } = store().doc;
  const locked = marks.filter((e) => e.locked || layers.find((l) => l.id === e.layerId)?.locked);
  if (locked.length) fail(`Marks of this revision are locked, so it can't be changed: ${locked.slice(0, 5).map((e) => e.id).join(", ")}. Only the user can unlock them.`);
}

/** Did the agent put this text on the sheet itself? */
const ownNote = (sheet: string, id: string) => ownProp((p) => p.layouts?.find((l) => l.id === sheet)?.notes?.find((e) => e.id === id));

/** Letters taller than this on paper are a size of the building or part, sent by mistake. */
const MAX_LETTER = 100;
/** Places and sizes on a sheet are paper mm. A model that sends those of the drawing gets the size of the sheet back. */
function refuseOffPaper(a: Args, layout: ReturnType<typeof layoutArg>) {
  if (typeof a.height === "number" && a.height > MAX_LETTER) fail(`'height' ${round(a.height)} is too tall: on a sheet it is in paper mm, usually 2.5 to 10.`);
  if (a.at === undefined) return;
  const at = pointArg(a, "at")!;
  const { w, h } = layoutPaper(store().doc, layout);
  if (at.x < 0 || at.y < 0 || at.x > w || at.y > h) fail(`'at' (${round(at.x)}, ${round(at.y)}) is not on the sheet, which is ${round(w)} x ${round(h)} mm. Give paper mm from its lower left corner, not a place in the drawing.`);
}

/** The arguments of the sheet text tools as the commands take them. */
function sheetWords({ color, bold, rotation, ...rest }: Args): Args {
  // The commands take any text as a color. An empty one takes the color off.
  styleArgs({ color });
  const style = { ...(color === undefined ? {} : { color: color || undefined }), ...(bold === undefined ? {} : { bold }) };
  return { ...rest, ...(rotation === undefined ? {} : { rotationDeg: rotation }), ...(Object.keys(style).length ? { style } : {}) };
}

const TITLE_KEYS = ["title", "drawnBy", "date", "scale", "sheetNo"];
const VP_KEYS = ["x", "y", "w", "h", "center", "scale"];
/** Rounding allowed at the paper's edge, mm. */
const EDGE = 0.001;

const offSheet = (v: PaperViewport, paper: { width: number; height: number }) => v.x < -EDGE || v.y < -EDGE || v.x + v.w > paper.width + EDGE || v.y + v.h > paper.height + EDGE;

/** Viewports the current paper no longer holds, one warning per layout. */
function offSheetWarnings(doc: CadDocument): string[] {
  return (doc.layouts ?? []).flatMap((l) => {
    const paper = sheetInfo(doc, l);
    const out = l.viewports.filter((v) => offSheet(v, paper));
    if (!out.length) return [];
    const ids = out.map((v) => (v.locked ? `${v.id} (locked: only the user can move it)` : v.id)).join(", ");
    return [`Layout "${l.name}" has viewports off the ${paper.paper} sheet (${paper.width} x ${paper.height} mm): ${ids}. Move or shrink them with edit_viewports.`];
  });
}

/** A warning when the drawing is larger than the viewport shows, naming the smallest usual scale that fits. */
function fitWarning(layout: string, v: PaperViewport): string[] {
  const box = mainExtent();
  if (!box) return [];
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  const fits = (k: number) => w / k <= v.w + EDGE && h / k <= v.h + EDGE;
  if (fits(v.scale)) return [];
  const better = scaleList(Math.max(w, h), isImperial(store().doc)).find(fits);
  const advice = better
    ? `1:${better} is the smallest usual scale that shows all of it: edit_viewports {"layout": ${JSON.stringify(layout)}, "viewports": [{"id": ${JSON.stringify(v.id)}, "scale": ${better}}]}.`
    : "No usual scale shows all of it in this viewport: use larger paper.";
  return [`The drawing is ${round(w)} x ${round(h)} mm, but the viewport shows only ${round(v.w * v.scale)} x ${round(v.h * v.scale)} mm at 1:${+v.scale.toFixed(4)}. ${advice}`];
}

/** The groups that names or ids stand for, for a sheet that shows them. */
function showGroups(raw: unknown): string[] {
  const names = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(names) || !names.length || names.some((n) => typeof n !== "string")) return fail("'show' must be a list of names or ids");
  const ents = editable(store().doc, (names as string[]).flatMap(idsFor));
  return [...new Set(ents.map((e) => e.groups?.at(-1) ?? e.id))];
}

/** One `layers` entry of a viewport, as viewport.layer arguments. */
function layerOverrideArgs(raw: unknown): Args {
  const o = obj(raw, "layer entry");
  onlyKeys(o, ["layer", "hidden", "color", "reset"], "layer entry");
  const layer = (typeof o.layer === "string" ? findLayer(store().doc, o.layer) : undefined) ?? fail(`No layer named ${JSON.stringify(o.layer)}`);
  for (const k of ["hidden", "reset"]) if (o[k] !== undefined && typeof o[k] !== "boolean") fail(`'${k}' must be true or false`);
  if (o.reset === true && (o.hidden !== undefined || o.color !== undefined)) fail("Give either reset, or hidden and color, not both");
  if (o.reset !== true && o.hidden === undefined && o.color === undefined) fail("Give hidden, color or reset");
  return { layer: layer.id, ...(o.hidden === undefined ? {} : { frozen: o.hidden }), ...(o.color === undefined ? {} : { color: o.color }), ...(o.reset === true ? { reset: true } : {}) };
}

interface RoomResult {
  id: string;
  name: string;
  area: number | null;
  areaText: string | null;
  inside?: [number, number];
  overall?: [number, number];
}

/** A room as the model sees it: its size between the walls and its area. */
const roomInfo = (r: RoomResult) => {
  const size = r.inside ?? r.overall;
  return {
    id: r.id,
    name: r.name,
    ...(size ? { [r.inside ? "insideMm" : "overallMm"]: { width: round(size[0]), height: round(size[1]) } } : {}),
    ...(r.area === null ? {} : { areaMm2: round(r.area), area: r.areaText }),
  };
};

function listRooms(): RoomResult[] {
  const r = execute(agentSession, "room.list");
  return r.ok ? (r.data as { rooms: RoomResult[] }).rooms : [];
}

interface AddedRooms {
  rooms: { id?: string; walls: Record<string, string[]> }[];
  walls: { id: string; a: [number, number]; b: [number, number]; thickness: number; outside: boolean }[];
}

export const COMMAND_HANDLERS: Record<string, Handler> = {
  add_rooms(a) {
    onlyKeys(a, ["rooms", "thickness", "style"], "add_rooms");
    if (!Array.isArray(a.rooms) || !a.rooms.length || a.rooms.length > 50) return fail("'rooms' must be an array of 1 to 50 rooms");
    if (a.style !== undefined && !WALL_STYLE_IDS.includes(a.style as string)) fail(`'style' must be one of ${WALL_STYLE_IDS.join(", ")}`);
    drawable(findLayer(store().doc, store().doc.activeLayerId) ?? fail("There is no layer to draw on."));
    const rooms = a.rooms.map((raw, i) => {
      const r = obj(raw, `rooms[${i}]`);
      onlyKeys(r, ["name", "x", "y", "width", "height"], `rooms[${i}]`);
      if (r.name !== undefined && typeof r.name !== "string") fail(`rooms[${i}]: 'name' must be text`);
      const box = { x: numArg(r, "x", { req: true }), y: numArg(r, "y", { req: true }), width: numArg(r, "width", { req: true, pos: true }), height: numArg(r, "height", { req: true, pos: true }) };
      const name = ((r.name as string | undefined) ?? "").trim();
      return { ...box, ...(name ? { name } : {}) };
    });
    const thickness = a.thickness === undefined ? useToolStore.getState().settings.wallThickness : numArg(a, "thickness", { pos: true });
    refuseRoomInRoom(rooms);
    const { done: made, warnings, scaleChanged } = readable(() => watchRooms(() => oneStep(rooms.length === 1 ? "room" : `${rooms.length} rooms`, (run) => run("room.add", { rooms, thickness, ...(a.style === undefined ? {} : { style: a.style }) }) as AddedRooms)));
    const info = new Map(listRooms().map((r) => [r.id, roomInfo(r)]));
    return {
      ...(scaleChanged ? { scaleChanged } : {}),
      rooms: made.rooms.map((r, i) => ({
        ...(r.id ? info.get(r.id) : { insideMm: { width: rooms[i].width, height: rooms[i].height } }),
        // One wall on a side is the usual case, and can go straight into wallId.
        walls: Object.fromEntries(Object.entries(r.walls).map(([side, ids]) => [side, ids.length === 1 ? ids[0] : ids])),
      })),
      walls: made.walls.map((w) => ({ id: w.id, a: rp({ x: w.a[0], y: w.a[1] }), b: rp({ x: w.b[0], y: w.b[1] }), thickness: round(w.thickness), outside: w.outside })),
      ...drawingWarnings(false, warnings),
    };
  },

  dimension_plan(a) {
    onlyKeys(a, ["ids", "openings", "inside"], "dimension_plan");
    if (a.inside !== undefined && typeof a.inside !== "boolean") fail("'inside' must be true or false");
    if (a.openings !== undefined && a.openings !== "center" && a.openings !== "edges") fail("'openings' must be center or edges");
    const ids = a.ids === undefined ? undefined : editable(store().doc, idsArg(a)).map((e) => e.id);
    if (ids && !ids.length) fail("'ids' is empty. Leave it out to dimension the whole plan.");
    type Made = { created: string[]; notes?: string[] };
    const [{ created, notes, ...made }, rooms] = oneStep("plan dimensions", (run) => {
      const outside = run("draw.planDims", { ...(ids ? { ids } : {}), ...(a.openings === undefined ? {} : { openings: a.openings }) }) as Made;
      if (!a.inside) return [outside, null] as const;
      // A room that can't be measured, or is measured already, is no reason to lose the outside.
      try {
        return [outside, run("draw.roomDims", ids ? { ids } : {}) as Made] as const;
      } catch (e) {
        return [outside, { created: [], notes: [(e as Error).message] } as Made] as const;
      }
    });
    return { added: created.length + (rooms?.created.length ?? 0), ...made, ...(rooms ? { insideRooms: rooms.created.length } : {}), ...drawingWarnings(true, rooms?.notes ? [...(notes ?? []), ...rooms.notes] : notes) };
  },

  schedule_openings(a) {
    onlyKeys(a, ["doorHeight", "windowHeight", "windowSill", "set", "doors"], "schedule_openings");
    const set = Array.isArray(a.set) ? a.set.map((c, i) => { const o = obj(c, `set[${i}]`); return o.at === undefined ? o : { ...o, at: pointArg(o, "at") }; }) : undefined;
    const { usual, notes, ...made } = oneStep("door and window schedule", (run) => run("draw.schedule", { ...a, ...(set ? { set } : {}) })) as { usual?: Record<string, string>; notes?: string[] };
    return {
      ...made,
      ...(usual ? { tellUser: `Heights are missing. If the task or the user gives none, ask, or call schedule_openings again with the usual ones, ${JSON.stringify(usual)}, and tell the user that you assumed them.` } : {}),
      ...drawingWarnings(true, notes),
    };
  },

  draw_window_types(a) {
    onlyKeys(a, ["doors", "notes"], "draw_window_types");
    const { created, notes, group: _group, ...made } = oneStep("window types", (run) => run("draw.openingTypes", a)) as { created: string[]; notes?: string[]; group: string };
    return { added: created.length, ...made, ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  draw_interiors(a) {
    onlyKeys(a, ["rooms", "look", "cabinets"], "draw_interiors");
    const { created, notes, views, ...made } = oneStep("inside walls", (run) => run("draw.interiors", a)) as { created: string[]; notes?: string[]; views: { group: string }[] };
    return { added: created.length, ...made, views: views.map(({ group: _group, ...v }) => v), ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  schedule_rooms(a) {
    onlyKeys(a, ["set", "usual", "ceilingHeight", "numbers"], "schedule_rooms");
    const set = Array.isArray(a.set) ? a.set.map((c, i) => { const o = obj(c, `set[${i}]`); return o.at === undefined ? o : { ...o, at: pointArg(o, "at") }; }) : undefined;
    const { notes, ...made } = oneStep("room finish schedule", (run) => run("draw.roomSchedule", { ...a, ...(set ? { set } : {}) })) as { notes?: string[] };
    return { ...made, ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  draw_roof(a) {
    onlyKeys(a, ["form", "rise", "degrees", "ridge", "high", "plate", "heel", "eave", "rake", "extras", "walls", "at"], "draw_roof");
    const walls = a.walls === undefined ? {} : { walls: idsArg({ ids: a.walls }).flatMap(idsFor) };
    const { created, group: _group, notes, ...made } = oneStep("roof plan", (run) => run("draw.roof", { ...a, ...walls })) as { created: string[]; group: string; notes?: string[] };
    return { added: created.length, ...made, ...(notes ? { tellUser: notes.join(" ") } : {}), ...drawingWarnings(true) };
  },

  draw_elevations(a) {
    onlyKeys(a, ["sides", "siding", "roofing", "ground"], "draw_elevations");
    const { created, notes, views, ...made } = oneStep("outside views", (run) => run("draw.elevations", a)) as { created: string[]; notes?: string[]; views: { side: string; title: string; bbox: unknown }[] };
    return { added: created.length, ...made, views: views.map(({ side, title, bbox }) => ({ side, title, bbox })), ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  draw_section(a) {
    onlyKeys(a, ["look", "cut", "ceiling", "footing", "insulation"], "draw_section");
    const { created, notes, views, ...made } = oneStep("building section", (run) => run("draw.section", a)) as { created: string[]; notes?: string[]; views: { group: string }[] };
    return { added: created.length, ...made, views: views.map(({ group: _group, ...v }) => v), ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  draw_wall_section(a) {
    onlyKeys(a, ["side", "cut", "details", "siding", "roofing", "ceiling", "footing"], "draw_wall_section");
    const { created, notes, views, ...made } = oneStep("wall section", (run) => run("draw.wallSection", a)) as { created: string[]; notes?: string[]; views: { group: string }[] };
    return { added: created.length, ...made, views: views.map(({ group: _group, ...v }) => v), ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  draw_foundation(a) {
    onlyKeys(a, ["footing", "notes"], "draw_foundation");
    const { created, notes, group: _group, ...made } = oneStep("foundation plan", (run) => run("draw.foundation", a)) as { created: string[]; notes?: string[]; group: string };
    return { added: created.length, ...made, ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  draw_framing(a) {
    onlyKeys(a, ["frame", "spacing", "notes"], "draw_framing");
    const { created, notes, group: _group, ...made } = oneStep("roof framing plan", (run) => run("draw.framing", a)) as { created: string[]; notes?: string[]; group: string };
    return { added: created.length, ...made, ...(notes ? { tellUser: notes.map(toolWords).join(" ") } : {}), ...drawingWarnings(true) };
  },

  mark_views(a) {
    onlyKeys(a, ["titles", "marks", "grid", "layer"], "mark_views");
    const list = (key: string) => (a[key] === undefined ? [] : Array.isArray(a[key]) ? a[key].map((v, i) => obj(v, `${key}[${i}]`)) : fail(`'${key}' must be a list`));
    const [titles, marks] = [list("titles"), list("marks")];
    if (!titles.length && !marks.length && a.grid === undefined) fail("Give titles, marks or grid.");
    const on = a.layer === undefined ? {} : { layer: a.layer };
    const named = (v: unknown, key: string) => (v === undefined ? {} : { [key]: idsArg({ ids: v }).flatMap(idsFor) });
    return oneStep("titles and marks", (run) => {
      // Titles first, so that the marks find them.
      const made = titles.map(({ under, ...t }) => run("draw.viewTitle", { ...t, ...named(under, "under"), ...on }) as { number: string; name: string; sheet: string | null });
      const drawn = marks.map(({ around, ...m }) => run("draw.mark", { ...m, ...named(around, "around"), ...on }) as { name: string; view?: { number: string; sheet: string | null }; note?: string });
      const grid = a.grid === undefined ? undefined : (run("draw.grid", { ...obj(a.grid, "grid"), ...on }) as { x: string[]; y: string[] });
      const notes = [...new Set(drawn.flatMap((m) => m.note ?? []))].map(toolWords);
      return {
        ...(made.length ? { titles: made.map(({ number, name, sheet }) => ({ number, name, sheet })) } : {}),
        ...(drawn.length ? { marks: drawn.map((m) => ({ kind: m.name, ...(m.view ? { view: m.view.number, sheet: m.view.sheet } : {}) })) } : {}),
        ...(grid ? { grid: { x: grid.x, y: grid.y } } : {}),
        ...([...made, ...drawn.flatMap((m) => m.view ?? [])].some((v) => v.sheet === null) ? { sheets: "Views without a sheet show - for it until add_layout or edit_viewports shows them on one. The numbers then follow by themselves." } : {}),
        ...drawingWarnings(true, notes.length ? notes : undefined),
      };
    });
  },

  relieve_corners(a) {
    onlyKeys(a, ["ids", "cutter", "style", "at", "remove"], "relieve_corners");
    if (a.ids === undefined) fail("'ids' is missing: name the slots, notches or parts that another part goes into");
    const { changed, ...r } = oneStep("room in corners", (run) => run("corners.relieve", a)) as { changed?: string[]; left?: unknown[]; thin?: string[] };
    return { ...r, ...(changed ? { changed } : {}), ...(r.left || r.thin ? { tellUser: "Tell the user which corners were left as they are and why, and where little material is left." } : {}) };
  },

  async copy_holes(a, host) {
    onlyKeys(a, ["from", "to", "edges", "spacing", "fixed", "replace"], "copy_holes");
    const { to, leftOut } = clearTargets(a.to);
    a = { ...a, to };
    let kept = {};
    if (a.replace === true) {
      // Tried first, so that nobody is asked about a call that can't work anyway.
      const restore = snapshotStore();
      const had = store().doc;
      const r = execute(agentSession, "holes.copy", a);
      const now = new Set(store().doc.entities.map((e) => e.id));
      if (r.ok) restore();
      else fail(toolWords(r.error.message));
      const own = ownObjects();
      const others = had.entities.filter((e) => !now.has(e.id) && !own.has(e.id)).length;
      if (others) kept = await okToRemove(host, `replace ${others === 1 ? "a hole" : `${others} holes`} it didn't draw`);
    }
    const r = oneStep("copy holes", (run) => run("holes.copy", a)) as { doubts: unknown[] };
    const tell = [...(r.doubts.length ? ["every doubt, with its panel numbers, before anyone drills"] : []), ...(leftOut.length ? ["which panels got no holes and why (leftOut)"] : [])];
    return { ...r, ...(leftOut.length ? { leftOut } : {}), ...(tell.length ? { tellUser: `Tell the user ${tell.join(", and ")}.` } : {}), ...kept };
  },

  check_holes(a) {
    onlyKeys(a, ["panels", "edge", "thickness", "fixed"], "check_holes");
    const r = execute(storeSession, "holes.check", a);
    if (!r.ok) return fail(toolWords(r.error.message));
    const d = r.data as { problems: Parameters<typeof problemsInShort>[0]; notes: { message: string; ids?: string[] }[] };
    return { ...d, ...(d.problems.length ? { count: d.problems.length } : {}), problems: problemsInShort(d.problems), notes: d.notes.slice(0, 15).map(({ message }) => ({ message })), ...(d.notes.length > 15 ? { moreNotes: d.notes.length - 15 } : {}) };
  },

  dimension_holes(a) {
    onlyKeys(a, ["panels", "each"], "dimension_holes");
    const { created, notes, crowded, ...made } = oneStep("hole dimensions", (run) => run("draw.holeDims", a)) as { created: string[]; notes: string[]; crowded?: { panel: string }[]; layer: string };
    return { added: created.length, ...made, ...(crowded ? { crowded: crowded.map((c) => c.panel) } : {}), ...drawingWarnings(true, notes) };
  },

  tag_rooms(a) {
    onlyKeys(a, ["rooms"], "tag_rooms");
    const there = new Set<string>();
    const rooms = asOneStep(a, "rooms", 100, "room tags", (r, run) => {
      const changing = r.id !== undefined;
      onlyKeys(r, changing ? ["id", "name", "at", "showArea"] : ["name", "at", "labelAt", "size", "showArea"], "room");
      const { doc } = store();
      const at = pointArg(r, "at", !changing);
      const args: Args = { ...(r.name === undefined ? {} : { name: r.name }), ...(at ? { at } : {}), ...(r.showArea === undefined ? {} : { showArea: r.showArea }) };
      let done: RoomResult;
      if (changing) {
        if (!Object.keys(args).length) fail("Give name, at or showArea to change");
        const [e] = editable(doc, idsArg({ ids: [r.id] }));
        done = run("room.update", { id: e.id, ...args, ...(at ? { labelAt: at } : {}) }) as RoomResult;
        // The command would keep the name and drop the area.
        if (at && done.area === null) fail("'at' is not inside a closed room. Close the gaps in the walls or pick another point.");
      } else {
        const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
        drawable(layer);
        const labelAt = pointArg(r, "labelAt", false);
        // add_rooms has labelled its rooms already: a second label with the same name would lie over the first.
        const same = typeof r.name === "string" && tagsAt(at!, doc, store().index.ctx).find((e) => plainName(e.room.name) === plainName(r.name as string));
        if (same) {
          if (labelAt || (r.showArea !== undefined && r.showArea !== (same.room.showArea !== false))) {
            editable(doc, [same.id]);
            run("room.update", { id: same.id, ...(labelAt ? { labelAt } : {}), ...(r.showArea === undefined ? {} : { showArea: r.showArea }) });
          }
          there.add(same.room.name);
          return same.id;
        }
        // The command takes paper mm; the agent works in model mm.
        const height = r.size === undefined ? {} : { height: numArg(r, "size", { pos: true }) / layerScaleOf(doc, layer.id) };
        done = run("room.tag", { ...args, ...(labelAt ? { labelAt } : {}), ...height }) as RoomResult;
      }
      return done.id;
    });
    // Read at the end: a later item may have changed an earlier one.
    const ids = new Set(rooms);
    return {
      rooms: listRooms().filter((r) => ids.has(r.id)).map(roomInfo),
      ...(there.size ? { note: `Labelled already, so no second label was made: ${[...there].map((n) => JSON.stringify(n)).join(", ")}.` } : {}),
      ...drawingWarnings(),
    };
  },

  set_wall_style(a) {
    onlyKeys(a, ["walls"], "set_wall_style");
    const changed = asOneStep(a, "walls", 100, "wall style", (w, run) => {
      onlyKeys(w, ["ids", "style"], "wall");
      if (typeof w.style !== "string" || ![...WALL_STYLE_IDS, "none"].includes(w.style)) fail(`'style' must be one of ${[...WALL_STYLE_IDS, "none"].join(", ")}`);
      // Stricter than the command, which also takes walls on a hidden layer.
      const ids = editable(store().doc, idsArg(w)).map((e) => e.id);
      if (!ids.length) fail("'ids' is empty");
      return (run("wall.style", { ids, ...(w.style === "none" ? { clear: true } : { style: w.style }) }) as { changed: string[] }).changed;
    });
    const ids = new Set(changed.flat());
    return { changed: store().doc.entities.flatMap((e) => (e.kind === "wall" && ids.has(e.id) ? [{ id: e.id, thickness: round(e.thickness) }] : [])) };
  },

  arrange(a) {
    onlyKeys(a, ["items", "direction", "gap", "inside", "margin", "alignX", "alignY"], "arrange");
    const raw = a.items;
    if (!Array.isArray(raw) || !raw.length || raw.length > 200) return fail("'items' must be an array of 1 to 200 ids or names");
    const pieces = raw.map((it, i) => {
      const refs = Array.isArray(it) ? it : [it];
      if (!refs.length || refs.some((x) => typeof x !== "string")) fail(`items[${i}] must be an id or name, or a list of them`);
      return { label: refs.join(" + "), ids: refs.flatMap((x) => idsFor(x as string)) };
    });
    // One name for several things ("slats") means those things, side by side. A 3D view is one thing.
    const only = raw.length === 1 && typeof raw[0] === "string" ? editable(store().doc, pieces[0].ids) : [];
    const group = only[0]?.groups?.[0];
    const apart = only.length > 1 && !(group && only.every((e) => e.groups?.[0] === group));
    const items = apart ? pieces[0].ids.map((id, i) => ({ label: `${pieces[0].label} ${i + 1}`, ids: [id] })) : pieces;
    for (const it of items) refusePart(editable(store().doc, it.ids));
    for (const k of ["gap", "margin"]) if (a[k] !== undefined) numArg(a, k, { ...(k === "margin" ? { min: 0 } : {}) });
    const done = oneStep("arrange", (run) => run("arrange", { ...a, items: items.map((it) => it.ids) })) as { changed: number; gap?: number; items: [number, number, number, number][] };
    return { moved: done.changed, ...(done.gap === undefined ? {} : { gap: round(done.gap) }), items: done.items.map(([minX, minY, maxX, maxY], i) => ({ item: items[i].label, minX: round(minX), minY: round(minY), maxX: round(maxX), maxY: round(maxY) })) };
  },

  draw_solids(a) {
    onlyKeys(a, ["solids", "at", "name", "view", "scale"], "draw_solids");
    const solids = plainSolids(a.solids);
    const scene = sceneAt(pointArg(a, "at")!);
    return scene && Array.isArray(solids) ? joinScene(scene, solids, a) : drawnView("draw.solids", "3D view", a, { solids });
  },

  edit_solids(a) {
    onlyKeys(a, ["name", "change", "remove", "add", "view"], "edit_solids");
    // What is added to a part by its name goes on belonging to that part.
    const view = Array.isArray(a.add) && typeof a.name === "string" ? viewOf(store().doc, store().doc.entities.find((e) => e.id === viewId(a.name))) : null;
    const part = view && view !== "changed" && view.recipe.solids.some((s) => s.part === a.name) ? { part: a.name } : {};
    return editedView(a.add === undefined ? a : { ...a, add: (plainSolids(a.add) as unknown[]).map((s) => ({ ...(s as Args), ...part })) }, "solids", (d) => ({ view: d.view, solids: d.solids }));
  },

  draw_wall_view(a) {
    onlyKeys(a, ["at", "name", "from", "layers", "width", "height", "view", "scale", "notes"], "draw_wall_view");
    const notes: string[] = [];
    if (a.notes === true && typeof a.scale === "number" && a.scale < 1) {
      notes.push(`scale ${a.scale} was left out: the wall would be tiny beside its labels. The app chose one that can be read.`);
      const { scale: _s, ...rest } = a;
      a = rest;
    }
    const { at: _a, name: _n, scale: _s, view: _v, ...wall } = a;
    // The same wall drawn again takes the place of the first try.
    const old = typeof a.name === "string" && a.name.trim() ? wallsNamed(a.name.trim()) : [];
    const own = ownObjects();
    if (old.some((e) => !own.has(e.id))) fail(`The drawing has a wall ${JSON.stringify(a.name)} already. Change it with edit_wall_view, or give this one another name.`);
    const layers = Array.isArray(a.layers) ? namedLayers(readyLayers(a.layers, true, notes), []) : undefined;
    const told = readable(() => drawnView("draw.wall3d", "3D wall", a, { ...wall, ...(layers ? { layers } : {}) }, (run, id) => {
      showLayers(run, id, notes);
      if (old.length) store().commit(removePatch(store().doc, `${AGENT_LABEL}delete`, old.map((e) => e.id)));
    }));
    if (old.length) notes.push(`It took the place of the wall ${JSON.stringify(told.name)} drawn before. To change a wall use edit_wall_view.`);
    return { ...told, ...wallTold(told.name, notes), ...(a.notes === true ? { labels: labelsOf(told.name) } : {}) };
  },

  edit_wall_view(a) {
    onlyKeys(a, ["name", "change", "remove", "add", "width", "height", "view"], "edit_wall_view");
    a = whichLayers(a);
    const id = viewId(a.name);
    const info = execute(agentSession, "wall3d.info", { id });
    if (!info.ok || Object.keys(a).length < 2) return editedView(a, "wall3d", ({ group: _g, ...d }) => d);
    const { group, layers } = info.data as { group: string; layers: { name?: string; kind: string; within?: boolean }[] };
    const notes: string[] = [];
    refuseTurned(a.change, layers);
    const gone = new Set(Array.isArray(a.remove) ? a.remove.map((x) => (typeof x === "number" ? layers[x]?.name : x)) : []);
    // A layer taken out in the same call may come back somewhere else.
    if (Array.isArray(a.add)) a = { ...a, add: namedLayers(placedLayers(readyLayers(a.add, false, notes), layers.map((l) => (gone.has(l.name) ? { ...l, name: undefined } : l)), notes), layers) };
    const labelled = store().doc.entities.some((e) => isPartCallout(e) && e.callout.on.view === group);
    const told = editedView(a, "wall3d", (d) => d, (run) => {
      showLayers(run, group, notes);
      // The new layers get a label too when the others have one.
      if (labelled) run("wall3d.notes", { id: group });
    });
    return { ...told, ...wallTold(String(a.name), notes), ...(labelled ? { labels: labelsOf(String(a.name)) } : {}) };
  },

  draw_panels(given) {
    onlyKeys(given, ["at", "name", ...Object.keys(PANELS)], "draw_panels");
    const { args: placed, told: places } = withPlaces(given);
    const notes: string[] = [];
    const a = underside(placed, undefined, notes);
    const { doc } = store();
    const at = a.at === undefined ? undefined : pointArg(a, "at")!;
    const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
    drawable(layer);
    let n = 1;
    while (idsFor(`panels-${n}`)[0] !== `panels-${n}`) n++;
    const name = nameTag(a).tags?.[0] ?? `panels-${n}`;
    if (idsFor(name)[0] !== name) fail(`Something in the drawing is called '${name}' already. To change it use edit_panels {"name": ${JSON.stringify(name)}, ...what changes}; for a second wall give another name.`);
    noZeroJoint(a, (a.system as string | undefined) ?? "composite");
    const { name: _n, at: _at, title, ...rest } = a;
    const look = lookFor(a, undefined);
    // At another scale the app finds the place, with room for the table and the notes.
    const r = readable((again) => oneStep("panel layout", (run) => {
      const made = run("draw.panels", { ...rest, ...look, ...(title === undefined ? {} : { name: title }), ...(at && !again ? { at } : {}), layer: layer.id, tags: [name] }) as PanelsResult & { group: string; at: [number, number]; sheet?: string };
      refuseStacked(made.group);
      return { ...made, ...clearLights(run, made.group, given, notes) };
    }));
    return { name, ...(r.scaleChanged ? { scaleChanged: r.scaleChanged } : {}), ...(look ? { look: { ...look, note: "taken from the finish" } } : {}), at: { x: round(r.at[0]), y: round(r.at[1]) }, ...(r.sheet ? { sheet: r.sheet } : {}), ...withWarnings(panelsTold(r), notes.some(isMoved) ? [] : places), ...(notes.length ? { changed: notes } : {}), note: "The table of panels stands beside or below the wall and goes by the same name." };
  },

  edit_panels(given) {
    let a = given;
    onlyKeys(a, ["name", ...Object.keys(PANELS)], "edit_panels");
    if (typeof a.name !== "string" || !a.name) return fail("'name' must be the name of a panel layout");
    const id = panelsId(a.name);
    const now = store().doc.entities.find((e) => e.id === id);
    const old = now ? panelsOf(store().doc, now) : null;
    const was = old && old !== "changed" ? old.layout : undefined;
    const { args, told: places } = withPlaces(a, was);
    const notes: string[] = [];
    a = underside(args, was, notes);
    if (was) a = { ...a, ...(Array.isArray(a.openings) ? { openings: keepNames(a.openings, was.openings) } : {}) };
    const { name, title, ...change } = a;
    noZeroJoint(a, (a.system as string | undefined) ?? was?.system ?? "plain");
    const look = lookFor(a, was);
    if (Object.keys(a).length > 1) return { name, ...(look ? { look: { ...look, note: "taken from the finish" } } : {}), ...withWarnings(panelsTold(oneStep("panel layout", (run) => {
      const group = store().doc.entities.find((e) => e.id === id)?.groups?.at(-1);
      const done = run("panels.edit", { id, ...change, ...look, ...(title === undefined ? {} : { name: title }) });
      return { ...(done as PanelsResult), ...(group ? clearLights(run, group, given, notes) : {}) };
    })), notes.some(isMoved) ? [] : places), ...(notes.length ? { changed: notes } : {}) };
    const r = execute(agentSession, "panels.info", { id });
    if (!r.ok) return fail(toolWords(r.error.message));
    const info = r.data as PanelsResult & { layout: object };
    const { name: wall, ...layout } = info.layout as { name?: string };
    return { name, ...(wall ? { title: wall } : {}), ...layout, ...panelsTold(info) };
  },

  draw_panel_details(a) {
    onlyKeys(a, ["panels", "name", ...Object.keys(DETAILS)], "draw_panel_details");
    const { doc } = store();
    const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
    drawable(layer);
    if (a.panels !== undefined && typeof a.panels !== "string") return fail("'panels' must be the name of a panel layout");
    let n = 1;
    while (idsFor(`panel-details-${n}`)[0] !== `panel-details-${n}`) n++;
    const name = nameTag(a).tags?.[0] ?? `panel-details-${n}`;
    const { name: _n, panels, ...rest } = a;
    const r = oneStep("panel details", (run) => run("draw.details", { ...rest, ...(panels ? { layout: panelsId(panels as string) } : {}), layer: layer.id, tags: [name] })) as DetailsResult;
    return { name, at: { x: round(r.at[0]), y: round(r.at[1]) }, ...(r.sheet ? { sheet: r.sheet } : {}), details: r.details };
  },

  draw_panel_flats(a) {
    onlyKeys(a, ["panels", "name"], "draw_panel_flats");
    const { doc } = store();
    const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
    drawable(layer);
    if (typeof a.panels !== "string" || !a.panels) return fail("'panels' must be the name of a panel layout");
    let n = 1;
    while (idsFor(`panel-flats-${n}`)[0] !== `panel-flats-${n}`) n++;
    const name = nameTag(a).tags?.[0] ?? `panel-flats-${n}`;
    const r = oneStep("flat patterns", (run) => run("draw.flats", { layout: panelsId(a.panels as string), layer: layer.id, tags: [name] })) as { at: [number, number]; sheet?: string; patterns: { panel: string; count: number; width: number; height: number }[]; warnings?: string[] };
    return { name, at: { x: round(r.at[0]), y: round(r.at[1]) }, ...(r.sheet ? { sheet: r.sheet } : {}), patterns: r.patterns.map((p) => ({ panel: p.panel, count: p.count, flatWidth: p.width, flatHeight: p.height })), ...(r.warnings ? { warnings: r.warnings } : {}) };
  },

  draw_panel_sections(a) {
    onlyKeys(a, ["panels", "cuts", "scale", "insulation", "sheathing", "cavity", "panel", "framing", "studs", "ground", "spacing", "columns", "name"], "draw_panel_sections");
    const { doc } = store();
    const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
    drawable(layer);
    if (typeof a.panels !== "string" || !a.panels) return fail("'panels' must be the name of a panel layout");
    let n = 1;
    while (idsFor(`panel-sections-${n}`)[0] !== `panel-sections-${n}`) n++;
    const name = nameTag(a).tags?.[0] ?? `panel-sections-${n}`;
    const { name: _n, panels, ...rest } = a;
    const r = oneStep("panel sections", (run) => run("draw.sections", { ...rest, layout: panelsId(panels as string), layer: layer.id, tags: [name] })) as {
      at: [number, number];
      sheet?: string;
      sections: { name: string; x: number; details: string[] }[];
    };
    return { name, at: { x: round(r.at[0]), y: round(r.at[1]) }, ...(r.sheet ? { sheet: r.sheet } : {}), sections: r.sections, ...(a.cuts === undefined && r.sections.length > 1 ? { note: `Without cuts it drew ${r.sections.length} sections: ${r.sections.map((s) => `${s.name} at x ${sayLength(s.x)}`).join(", ")}. If the user asked for one, or for a certain place, undo and give cuts, such as [{"x": "${sayLength(r.sections[0].x)}"}].` } : {}) };
  },

  draw_panel_fixings(a) {
    onlyKeys(a, ["panels", "spacing", "name"], "draw_panel_fixings");
    const { doc } = store();
    const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
    drawable(layer);
    if (typeof a.panels !== "string" || !a.panels) return fail("'panels' must be the name of a panel layout");
    let n = 1;
    while (idsFor(`panel-fixings-${n}`)[0] !== `panel-fixings-${n}`) n++;
    const name = nameTag(a).tags?.[0] ?? `panel-fixings-${n}`;
    const { name: _n, panels, ...rest } = a;
    const r = oneStep("fastening layout", (run) => run("draw.fixings", { ...rest, layout: panelsId(panels as string), layer: layer.id, tags: [name] })) as {
      at: [number, number];
      sheet?: string;
      fasteners: number;
      kind: "clips" | "rivets";
      length: number;
      panels: { number: string; fasteners: number }[];
      warnings?: string[];
    };
    const word = r.kind;
    return {
      name,
      at: { x: round(r.at[0]), y: round(r.at[1]) },
      ...(r.sheet ? { sheet: r.sheet } : {}),
      [word]: r.fasteners,
      length: r.length,
      lengthUnit: "mm",
      panels: r.panels.map((p) => ({ number: p.number, [word]: p.fasteners })),
      ...(r.warnings ? { warnings: r.warnings } : {}),
    };
  },

  edit_panel_details(a) {
    onlyKeys(a, ["name", ...Object.keys(DETAILS)], "edit_panel_details");
    if (typeof a.name !== "string" || !a.name) return fail("'name' must be the name of a set of panel details");
    const { doc } = store();
    const hits = new Set(idsFor(a.name));
    const id = doc.entities.find((e) => hits.has(e.id) && detailsOf(doc, e))?.id;
    if (!id) return fail(`There are no panel details called '${a.name}'.`);
    const { name, ...change } = a;
    if (Object.keys(change).length) return { name, details: (oneStep("panel details", (run) => run("details.edit", { id, ...change })) as DetailsResult).details };
    const r = execute(agentSession, "details.info", { id });
    if (!r.ok) return fail(toolWords(r.error.message));
    const { layout: _l, name: wall, details: _d, ...settings } = (r.data as { settings: Record<string, unknown> }).settings;
    return { name, ...(wall ? { title: wall } : {}), ...settings, details: (r.data as DetailsResult).details };
  },

  edit_panel_sections(a) {
    onlyKeys(a, ["name", "scale", "insulation", "sheathing", "cavity", "panel", "framing", "studs", "ground", "spacing", "columns"], "edit_panel_sections");
    if (typeof a.name !== "string" || !a.name) return fail("'name' must be the name of a set of panel sections");
    const { doc } = store();
    const hits = new Set(idsFor(a.name));
    let sawChanged = false;
    let found: Exclude<ReturnType<typeof viewOfPanels>, null | "changed"> | null = null;
    for (const e of doc.entities) {
      if (!hits.has(e.id)) continue;
      const v = viewOfPanels(doc, e);
      if (v === "changed") { sawChanged = true; continue; }
      if (v && v.set.kind === "sections") { found = v; break; }
    }
    if (!found) return fail(sawChanged ? VIEW_CHANGED : `There are no panel sections called '${a.name}'.${namesFor(doc, "edit_panel_sections")}`);
    const { name, ...change } = a;
    if (!Object.keys(change).length) {
      const { section, columns, of } = found.set;
      const sections = (of.cuts ?? []).map((c) => ({ name: c.name, x: c.x, details: wallSection(of, section!, c.x, doc.units).marks.map((m) => m.letter) }));
      return { name, ...section, ...(columns ? { columns } : {}), sections };
    }
    const r = oneStep("panel sections", (run) => run("sections.edit", { id: found.carrier.id, ...change })) as { sections: { name: string; x: number; details: string[] }[] };
    return { name, sections: r.sections };
  },

  edit_panel_fixings(a) {
    onlyKeys(a, ["name", "spacing"], "edit_panel_fixings");
    if (typeof a.name !== "string" || !a.name) return fail("'name' must be the name of a fastening layout");
    const { doc } = store();
    const hits = new Set(idsFor(a.name));
    let sawChanged = false;
    let found: Exclude<ReturnType<typeof viewOfPanels>, null | "changed"> | null = null;
    for (const e of doc.entities) {
      if (!hits.has(e.id)) continue;
      const v = viewOfPanels(doc, e);
      if (v === "changed") { sawChanged = true; continue; }
      if (v && v.set.kind === "fixings") { found = v; break; }
    }
    if (!found) return fail(sawChanged ? VIEW_CHANGED : `There is no fastening layout called '${a.name}'.${namesFor(doc, "edit_panel_fixings")}`);
    const { name, ...change } = a;
    if (!Object.keys(change).length) {
      const f = fixings(found.set.of, found.set.fixing!, doc.units);
      const word = found.set.of.system === "phenolic" ? "rivets" : "clips";
      return {
        name,
        ...found.set.fixing,
        [word]: f.holds,
        length: Math.round(f.length),
        lengthUnit: "mm",
        panels: f.panels.map((q) => ({ number: q.panel.mark, [word]: q.holds.length })),
        ...(f.warnings.length ? { warnings: f.warnings } : {}),
      };
    }
    const r = oneStep("fastening layout", (run) => run("fixings.edit", { id: found.carrier.id, ...change })) as {
      fasteners: number;
      kind: "clips" | "rivets";
      length: number;
      panels: { number: string; fasteners: number }[];
      warnings?: string[];
    };
    const word = r.kind;
    return {
      name,
      [word]: r.fasteners,
      length: r.length,
      lengthUnit: "mm",
      panels: r.panels.map((p) => ({ number: p.number, [word]: p.fasteners })),
      ...(r.warnings ? { warnings: r.warnings } : {}),
    };
  },

  list_notes(a) {
    onlyKeys(a, [], "list_notes");
    const r = execute(agentSession, "note.list", {});
    if (!r.ok) return fail(toolWords(r.error.message));
    noteFrom = store().undoStack.at(-1) ?? null;
    ahead = null;
    const { open, notes } = r.data as { open: number; notes: { note: number; state: string; said: unknown; marks: { objects: unknown[]; moreObjects?: number } }[] };
    // A small model gets the notes it can do something about, and only the first objects of a large area.
    return {
      units: "mm",
      open,
      notes: notes.filter((n) => n.state === "open").map(({ note, said, marks }) => {
        const more = (marks.moreObjects ?? 0) + Math.max(0, marks.objects.length - 15);
        return { note, said, marks: { ...marks, objects: marks.objects.slice(0, 15), ...(more ? { moreObjects: more } : {}) } };
      }),
      ...(open ? {} : { hint: "There is nothing to do: no note is open." }),
    };
  },

  answer_note(a) {
    onlyKeys(a, ["note", "did", "question"], "answer_note");
    if ((a.did === undefined) === (a.question === undefined)) return fail("Give either did (what you changed) or question (what you need to know), not both.");
    const note = notesOf(store().doc).find((n) => n.no === a.note);
    if (note && note.state !== "open") return fail(`Note ${note.no} isn't open: ${note.state === "done" ? "it is done already" : "it waits for the user's answer"}. Go on with the others.`);
    const changed = changedSince(noteFrom);
    if (changed.any) ahead = { steps: changed.steps, left: changed.steps.length };
    // Nothing since the last answer, but more was done before the first one than has been answered.
    const early = a.did !== undefined && !changed.any && note && ahead && ahead.left > 0 ? { ids: changedAt(note, ahead.steps) } : null;
    if (ahead && a.did !== undefined) ahead.left--;
    const ids = early ? early.ids : changed.any ? changed.ids : null;
    const r = oneStep("note", (run) => {
      if (a.question !== undefined) return run("note.ask", { no: a.note, text: a.question });
      // A model may say it did something that it didn't. What the drawing says counts.
      const did = ids ? a.did : `${String(a.did).trim()} (${early ? "Several notes were done together, and none of the changes is at this note's mark." : "Nothing in the drawing changed for this note."})`;
      return run("note.done", { no: a.note, did, ...(ids ? (ids.length ? { changed: ids } : {}) : { check: true }) });
    }) as { note: number; state: string };
    noteFrom = store().undoStack.at(-1) ?? null;
    const left = notesOf(store().doc).filter((n) => n.state === "open").map((n) => n.no);
    const warning = early ? "None of the changes made before is at the mark of this note, so the user is told to check this one." : "Nothing in the drawing changed since the last note, so the user is told to check this one. If you left something out, tell the user.";
    return { note: r.note, state: r.state, stillOpen: left, ...(a.did !== undefined && !ids ? { warnings: [warning] } : {}) };
  },

  list_revisions(a) {
    onlyKeys(a, [], "list_revisions");
    const r = execute(agentSession, "revisions.list", {});
    if (!r.ok) return fail(toolWords(r.error.message));
    return r.data;
  },

  add_revision(a) {
    onlyKeys(a, ["text", "no", "date"], "add_revision");
    return oneStep("revision", (run) => run("revisions.add", revisionNo(a)));
  },

  async edit_revision(given, host) {
    const a = revisionNo(given);
    onlyKeys(a, ["no", "to", "date", "text", "show", "remove"], "edit_revision");
    if (typeof a.no !== "string" || !a.no) return fail("'no' must be the number or letter of a revision");
    const no = a.no;
    if ([a.remove, a.to, a.show].some((v) => v !== undefined)) refuseLockedMarks(store().doc.entities.filter((e) => e.revision === no));
    if (a.remove === true) {
      if (Object.keys(a).length > 2) return fail("'remove' can't be used with other changes");
      const s = store();
      const row = revisionRows(s.doc).find((r) => r.no === no);
      const own = ownObjects();
      const marks = s.doc.entities.filter((e) => e.revision === no);
      const mine = marks.every((e) => own.has(e.id)) && (!row || ownProp((p) => p.titleBlock?.revisions?.find((r) => r.no === no)));
      // Marks can be left without a line in the list, and are the user's all the same.
      const kept = (row || marks.length) && !mine ? await okToRemove(host, `remove revision ${no}${row ? ` ("${row.text}")` : ""} with all its marks`) : {};
      const r = oneStep("remove revision", (run) => run("revisions.remove", { no }));
      return { ...(r as object), ...kept };
    }
    const { remove: _r, ...change } = a;
    return oneStep("revision", (run) => run("revisions.edit", change));
  },

  draw_revision(given) {
    const a = revisionNo(given);
    onlyKeys(a, ["around", "box", "points", "at", "no", "arc"], "draw_revision");
    if (a.around === undefined) return oneStep("revision mark", (run) => run("draw.revision", a));
    const { around, ...rest } = a;
    if (a.box !== undefined || a.points !== undefined) fail("Give one of around, box and points.");
    const what = placesNamed(idsArg({ ids: around }));
    if ("ids" in what) return oneStep("revision mark", (run) => run("draw.revision", { ...rest, around: what.ids }));
    const done = oneStep("revision mark", (run) => run("draw.revision", { ...rest, points: outlineAround(store().doc, what.box) }));
    return { around: what.openings, ...(done as object) };
  },

  add_sheet_text(a) {
    onlyKeys(a, ["layout", "text", "at", "height", "width", "align", "rotation", "layer", "color", "bold"], "add_sheet_text");
    const sheet = layoutArg(store().doc, a.layout);
    refuseOffPaper(a, sheet);
    return oneStep("sheet text", (run) => run("sheet.text", sheetWords({ ...a, layout: sheet.id })));
  },

  async edit_sheet_text(a, host) {
    onlyKeys(a, ["layout", "id", "text", "at", "height", "width", "align", "rotation", "layer", "color", "bold", "remove"], "edit_sheet_text");
    const sheet = layoutArg(store().doc, a.layout);
    if (a.id === undefined) {
      if (Object.keys(a).length > 1) return fail("Give 'id' to edit or remove a sheet text, or only 'layout' to list them.");
      const r = execute(agentSession, "sheet.texts", { layout: sheet.id });
      if (!r.ok) return fail(toolWords(r.error.message));
      return r.data;
    }
    if (a.remove === true) {
      if (Object.keys(a).length > 3) return fail("'remove' can't be used with other changes");
      const { id } = a;
      // Also words that came with another program's sheet.
      const note = onSheet(sheet).find((e) => e.id === id);
      const mine = ownNote(sheet.id, String(id));
      const words = note?.kind === "text" ? note.text.replace(/\s+/g, " ").trim().slice(0, 60) : "";
      const kept = note && !mine ? await okToRemove(host, `delete the text "${words}" from sheet "${sheet.name}"`) : {};
      const r = oneStep("delete sheet text", (run) => run("sheet.text.delete", { layout: sheet.id, id }));
      return { ...(r as object), ...kept };
    }
    refuseOffPaper(a, sheet);
    const { remove: _r, ...change } = a;
    return oneStep("sheet text", (run) => run("sheet.text.edit", sheetWords({ ...change, layout: sheet.id })));
  },

  async find_replace_text(a, host) {
    onlyKeys(a, ["find", "replace", "matchCase", "wholeWords"], "find_replace_text");
    if (a.replace === undefined) {
      const r = execute(agentSession, "text.find", a);
      if (!r.ok) return fail(toolWords(r.error.message));
      return r.data;
    }
    const gone = emptied(a);
    const kept = gone.length ? await okToRemove(host, `take out ${gone.length === 1 ? "a text" : `${gone.length} texts`} it didn't write ("${gone[0].slice(0, 60)}"${gone.length > 1 ? ", ..." : ""}), because nothing is left of ${gone.length === 1 ? "it" : "them"}`) : {};
    return { ...(oneStep("replace text", (run) => run("text.replace", a)) as object), ...kept };
  },

  async edit_underlay(a, host) {
    onlyKeys(a, ["image", "at", "width", "scale", "printed", "fade", "snap", "hidden", "remove"], "edit_underlay");
    if (!Object.keys(a).length) {
      const r = execute(agentSession, "underlay.info", {});
      if (!r.ok) return fail(toolWords(r.error.message));
      return r.data;
    }
    if (a.remove === true) {
      if (Object.keys(a).length > 1) return fail("'remove' can't be used with other changes");
      // Whoever put it there, the user may be tracing over it.
      const kept = store().doc.underlay ? await okToRemove(host, "remove the picture behind the drawing") : {};
      const r = oneStep("remove underlay", (run) => run("underlay.remove", {}));
      return { ...(r as object), ...kept };
    }
    const { remove: _r, ...change } = a;
    // Another picture takes the place of the one there, which is as good as removing it.
    const kept = change.image !== undefined && store().doc.underlay ? await okToRemove(host, "replace the picture behind the drawing") : {};
    const done = oneStep("underlay", (run) => {
      const r = run("underlay.set", change) as { width: number; height: number };
      if (Math.max(r.width, r.height) > MAX_PICTURE) fail(`The picture would be ${round(r.width / 1e6)} km wide. Sizes are mm of the drawing: check 'width' or 'scale'.`);
      return r;
    });
    return { ...(done as object), ...kept };
  },

  add_table(a) {
    onlyKeys(a, ["rows", "at", "name", "widths", "size", "lines", "title", "header"], "add_table");
    const { doc } = store();
    const at = pointArg(a, "at")!;
    const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
    drawable(layer);
    const k = layer.scale || 1;
    let n = 1;
    while (idsFor(`table-${n}`)[0] !== `table-${n}`) n++;
    const name = nameTag(a).tags?.[0] ?? `table-${n}`;
    const { name: _n, at: _at, size, widths, ...rest } = a;
    // The model works in the drawing's own mm; tables are kept in paper mm.
    const r = oneStep("table", (run) => run("draw.table", { ...rest, at, layer: layer.id, tags: [name], ...paperSizes(size, widths, k) })) as { width: number; height: number };
    return { name, width: round(r.width), height: round(r.height), bbox: { minX: round(at.x), minY: round(at.y - r.height), maxX: round(at.x + r.width), maxY: round(at.y) } };
  },

  edit_table(a) {
    onlyKeys(a, ["name", "set", "add", "remove", "rows", "widths", "size", "lines", "title", "header"], "edit_table");
    if (typeof a.name !== "string" || !a.name) return fail("'name' must be the name of a table");
    const { doc } = store();
    const hit = doc.entities.find((e) => idsFor(a.name as string).includes(e.id) && tableOf(doc, e));
    if (!hit) return fail(`There is no table called '${a.name}'.`);
    const k = doc.layers.find((l) => l.id === hit.layerId)?.scale || 1;
    const { name, size, widths, ...rest } = a;
    if (Object.keys(a).length > 1) {
      const r = oneStep("table", (run) => run("table.edit", { ...rest, id: hit.id, ...paperSizes(size, widths, k) })) as { rows: number; width: number; height: number };
      return { name, rows: r.rows, width: round(r.width), height: round(r.height) };
    }
    const r = execute(agentSession, "table.info", { id: hit.id });
    if (!r.ok) return fail(toolWords(r.error.message));
    const { group: _g, at: _at, height, widths: w, ...info } = r.data as { group: string; at: number[]; height: number; widths?: number[] };
    return { name, ...info, size: round(height * k), ...(w ? { widths: w.map((v) => round(v * k)) } : {}) };
  },

  add_callouts(a) {
    onlyKeys(a, ["callouts"], "add_callouts");
    const made = asOneStep(a, "callouts", 30, "callouts", (c, run) => {
      onlyKeys(c, ["text", "view", "part", "tip", "at"], "callout");
      const r = run("draw.callout", { ...c, ...(c.view === undefined ? {} : { view: viewId(c.view) }) }) as { id: string; pointsAt?: string; at: number[] };
      return { id: r.id, ...(r.pointsAt ? { pointsAt: r.pointsAt } : {}), textAt: { x: round(r.at[0]), y: round(r.at[1]) } };
    });
    return { callouts: made };
  },

  add_view_dimensions(a) {
    onlyKeys(a, ["view", "dimensions"], "add_view_dimensions");
    const view = viewId(a.view);
    const made = asOneStep({ dimensions: a.dimensions }, "dimensions", 30, "3D dimensions", (d, run) => {
      onlyKeys(d, ["measure", "part", "to", "side"], "dimension");
      const r = run("draw.dim3d", { ...d, view }) as { id: string; size: number };
      return { id: r.id, size: round(r.size) };
    });
    return { dimensions: made };
  },

  set_sheet(a) {
    onlyKeys(a, ["paper", "landscape", "titleBlock"], "set_sheet");
    const resized = a.paper !== undefined || a.landscape !== undefined;
    if (!resized && a.titleBlock === undefined) fail("Give paper, landscape or titleBlock");
    if (a.paper !== undefined && !PAPER_SIZES.some((p) => p.id === a.paper)) fail(`'paper' must be one of ${PAPER_SIZES.map((p) => p.id).join(", ")}`);
    let title: Args | undefined;
    if (a.titleBlock !== undefined) {
      title = obj(a.titleBlock, "'titleBlock'");
      onlyKeys(title, TITLE_KEYS, "titleBlock");
      if (!Object.keys(title).length) fail(`'titleBlock' needs at least one of ${TITLE_KEYS.join(", ")}`);
      for (const [k, v] of Object.entries(title)) if (typeof v !== "string" || v.length > 200) fail(`'${k}' must be text (max 200 characters)`);
    }
    oneStep("sheet", (run) => {
      const windows = resized ? fillingWindows(store().doc) : [];
      if (resized) run("doc.sheet", { ...(a.paper === undefined ? {} : { paper: a.paper }), ...(a.landscape === undefined ? {} : { landscape: a.landscape }) });
      if (title) run("doc.titleBlock", title);
      for (const { layout, v } of windows) {
        const { x, y, w, h } = sheetRoom(store().doc, paperMm(normalizeSheet(store().doc.sheet)));
        run("viewport.set", { layout, viewport: v.id, x, y, w, h, ...refilled(v, { w, h }) });
      }
    });
    const { doc } = store();
    const warnings = resized ? offSheetWarnings(doc) : [];
    return { sheet: sheetInfo(doc), titleBlock: titleBlockOf(doc), ...(warnings.length ? { warnings } : {}) };
  },

  add_layout(a) {
    onlyKeys(a, ["name", "show", "scale", "center"], "add_layout");
    if (a.name !== undefined && (typeof a.name !== "string" || !a.name.trim() || a.name.length > 80)) fail("'name' must be a layout name (1-80 characters)");
    const scale = a.scale === undefined ? undefined : numArg(a, "scale", { pos: true });
    const center = pointArg(a, "center", false);
    const show = a.show === undefined ? null : showGroups(a.show);
    if (show && center) fail("Give show or center, not both: show finds the middle itself");
    // Details, flat patterns and sections get a sheet of their own when the first one is full.
    const own = show?.length === 1 ? (store().doc.layouts ?? []).find((l) => setOnSheet(store().doc, l)?.groups?.at(-1) === show[0]) : undefined;
    if (own) fail(`${JSON.stringify(Array.isArray(a.show) ? a.show[0] : a.show)} has a sheet of its own already, ${JSON.stringify(own.name)}: a second one would show the same twice. Use that one.`);
    const args: Args = { ...(a.name === undefined ? {} : { name: a.name }), ...(show ? { show } : {}), ...(scale === undefined ? {} : { scale }), ...(center ? { center } : {}) };
    let was = { cut: false, moved: false };
    const made = oneStep("new layout", (run) => {
      type Made = { layout: string; name: string; viewport: PaperViewport };
      const first = run("layout.add", args) as Made;
      let v = first.viewport;
      const set = (change: Args | null | undefined) => { if (change) v = (run("viewport.set", { layout: first.layout, viewport: v.id, ...change }) as { viewport: PaperViewport }).viewport; };
      const ids = new Set(show ?? []);
      const box = show ? bboxOf(store().doc.entities.filter((e) => ids.has(e.id) || e.groups?.some((g) => ids.has(g)))) : mainExtent();
      if (!box) return first;
      const middle = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
      // A scale nobody gave: the largest usual one that shows all of it. A given one stays, unless it leaves the whole drawing small.
      const best = scale === undefined && !center && (show || share(v, box, v.scale) > 1) ? bestScale(v, box) : undefined;
      if (best !== undefined) set({ scale: best, center: middle });
      else {
        if (!center && Math.hypot(v.cx - middle.x, v.cy - middle.y) > 0.01 * v.scale) set({ center: middle });
        // A guess that cuts the drawing off is put right too; a sheet for a part of it is not.
        const whole = center && onOneThing(v) ? null : uncut(v, box, !!center);
        if (whole) was = { cut: true, moved: !!center || (!("scale" in whole) && Math.hypot(v.cx - whole.center.x, v.cy - whole.center.y) > 0.01 * v.scale) };
        set(whole);
        set(fuller(v, box));
      }
      const aimed = center && (Math.abs(v.cx - middle.x) > v.scale || Math.abs(v.cy - middle.y) > v.scale);
      if (!aimed) set(windowAround(v, box));
      return { ...first, viewport: v };
    });
    const cut = cutOff({ name: made.name, viewports: [made.viewport] });
    const changed = scale !== undefined && made.viewport.scale !== scale;
    const layout = store().doc.layouts!.find((l) => l.id === made.layout)!;
    const warnings = [...(show || cut.length ? cut : fitWarning(made.name, made.viewport)), ...untitled(layout)];
    const note = changed
      ? `At 1:${scale} ${was.cut ? "this sheet would cut the drawing off" : "the drawing would be small on this sheet"}, so the sheet shows it at 1:${made.viewport.scale}. Only if the user asked for 1:${scale}, set that scale with edit_viewports.`
      : was.moved ? "The sheet would have cut the drawing off there, so it shows the middle of the drawing." : "";
    return { layout: made.layout, name: made.name, sheet: sheetInfo(store().doc), viewport: viewportInfo(store().doc, made.viewport), ...(note ? { note } : {}), ...(warnings.length ? { warnings } : {}) };
  },

  edit_viewports(a) {
    onlyKeys(a, ["layout", "viewports"], "edit_viewports");
    const old = layoutArg(store().doc, a.layout);
    const layout = old.id;
    let note = "";
    /** The one window of a sheet, put right when the change leaves the drawing cut off. A scale given here stays: the user may have asked for it. */
    const wholeAgain = (given: Args, id: string, run: RunCommand) => {
      const l = layoutArg(store().doc, layout);
      const [v] = l.viewports;
      if (l.viewports.length !== 1 || v.id !== id || v.locked || setOnSheet(store().doc, l) || !VP_KEYS.some((k) => given[k] !== undefined)) return;
      const before = old.viewports.find((x) => x.id === id);
      const same = (...keys: ("w" | "h" | "cx" | "cy" | "scale")[]) => !!before && keys.every((k) => Math.abs(before[k] - v[k]) < (k === "scale" ? 1e-6 : 0.01));
      const sameView = same("cx", "cy", "scale");
      // Only moved on the paper: it shows what it showed before.
      if (sameView && same("w", "h")) return;
      // Another size of window: one that showed the whole drawing goes on doing so. It keeps its scale while that is enough.
      const better = sameView ? (uncut(v, mainExtent(), false) ? refilled(before!, v) : null) : onOneThing(v) ? null : uncut(v, mainExtent(), true);
      if (!better || (!sameView && "scale" in better && given.scale !== undefined)) return;
      run("viewport.set", { layout, viewport: id, ...better });
      const { scale } = layoutArg(store().doc, layout).viewports[0];
      note = `The sheet would have cut the drawing off, so it now shows the middle of the drawing${scale === v.scale ? "" : ` at 1:${scale}`}.`;
    };
    const touched = asOneStep(a, "viewports", 20, "viewports", (v, run) => {
      const changing = v.id !== undefined;
      onlyKeys(v, [...(changing ? ["id"] : []), ...VP_KEYS, "layers"], "viewport");
      let id = "";
      if (changing) {
        const all = layoutArg(store().doc, layout).viewports;
        const vp = all.find((x) => x.id === v.id) ?? fail(`No viewport ${JSON.stringify(v.id)} in this layout. Its viewports are: ${all.map((x) => x.id).join(", ")}.`);
        if (vp.locked) fail(`Viewport "${vp.id}" is locked, so it can't be changed; only the user can unlock it.`);
        id = vp.id;
      }
      const fields: Args = {};
      for (const k of ["x", "y"]) if (!changing || v[k] !== undefined) fields[k] = numArg(v, k, { req: true });
      for (const k of ["w", "h", "scale"]) if (!changing || v[k] !== undefined) fields[k] = numArg(v, k, { req: true, pos: true });
      const center = pointArg(v, "center", !changing);
      if (center) fields.center = center;
      if (v.layers !== undefined && (!Array.isArray(v.layers) || !v.layers.length || v.layers.length > 100)) fail("'layers' must be an array of 1 to 100 entries");
      if (changing && !Object.keys(fields).length && v.layers === undefined) fail(`Give ${VP_KEYS.join(", ")} or layers to change`);

      if (Object.keys(fields).length) {
        const done = run(changing ? "viewport.set" : "viewport.add", { layout, ...(changing ? { viewport: id } : {}), ...fields }) as { viewport: PaperViewport };
        id = done.viewport.id;
        // The commands take any position; a new or moved window must stay on the paper.
        const paper = sheetInfo(store().doc);
        if ((!changing || ["x", "y", "w", "h"].some((k) => k in fields)) && offSheet(done.viewport, paper))
          fail(`The viewport would cross the edge of the sheet, which is ${paper.width} x ${paper.height} mm (x and y are its lower left corner).`);
      }
      for (const [i, raw] of ((v.layers ?? []) as unknown[]).entries()) {
        try {
          run("viewport.layer", { layout, viewport: id, ...layerOverrideArgs(raw) });
        } catch (e) {
          fail(`layers[${i}]: ${(e as Error).message}`);
        }
      }
      wholeAgain(v, id, run);
      return id;
    });
    const { doc } = store();
    const l = layoutArg(doc, layout);
    const ids = new Set(touched);
    const cut = [...cutOff(l), ...smallWarning(l)];
    return { layout: l.id, name: l.name, viewports: l.viewports.filter((v) => ids.has(v.id)).map((v) => viewportInfo(doc, v)), ...(note ? { note } : {}), ...(cut.length ? { warnings: cut } : {}) };
  },
};

/** 10 km, mm. */
const MAX_PICTURE = 1e7;

/** Texts the agent didn't write that a replacement would leave without any words, which removes them. */
function emptied(a: Args): string[] {
  const { doc } = store();
  if (typeof a.find !== "string" || typeof a.replace !== "string" || a.replace.trim()) return [];
  const by = a.replace;
  const o: FindOptions = { matchCase: a.matchCase === true, wholeWords: a.wholeWords === true };
  const re = finder(a.find, o);
  if (!re) return [];
  const own = ownObjects();
  const texts = new Set(doc.entities.flatMap((e) => (e.kind === "text" && !e.room && !e.table ? [e.id] : [])));
  return findText(doc, a.find, o).flatMap((h) => {
    if (h.locked || !h.entity || replaceWords(h.text, re, by).trim()) return [];
    const note = h.sheet && onSheet(doc.layouts!.find((l) => l.id === h.sheet)!).some((e) => e.id === h.entity);
    if (note ? ownNote(h.sheet!, h.entity) : !texts.has(h.entity) || own.has(h.entity)) return [];
    return [h.text.replace(/\s+/g, " ").trim()];
  });
}

/** Grain without a material has nothing to run in: leave it out rather than refuse the whole view. */
const plainSolids = (raw: unknown) => (Array.isArray(raw) ? raw.map((x) => { if (!x || typeof x !== "object" || !("grain" in x) || "material" in x) return x; const { grain: _g, ...rest } = x as Args; return rest; }) : raw);

/** "4" for layer 4, and names without minding capitals. */
function whichLayers(a: Args): Args {
  const info = execute(agentSession, "wall3d.info", { id: viewId(a.name) });
  if (!info.ok) return a;
  const { layers } = info.data as { layers: { name?: string; kind: string }[] };
  const list = () => `The layers are ${layers.map((l, i) => `${i}: ${l.name ?? l.kind}`).join(", ")}.`;
  const same = (v: string) => layers.flatMap((l, i) => (l.name === v ? [i] : []));
  /** Layers with one name between them, when each of them is named once in a list: the first is meant first. */
  const inTurn = (all: unknown[]) => {
    const seen = new Map<string, number>();
    return all.map((v) => {
      const hits = typeof v === "string" ? same(v) : [];
      if (hits.length < 2) return ref(v);
      if (all.filter((x) => x === v).length !== hits.length) fail(`${hits.length} layers are called ${JSON.stringify(v)}, so nothing was changed. Say which one by its number. ${list()}`);
      const k = seen.get(v as string) ?? 0;
      seen.set(v as string, k + 1);
      return hits[k];
    });
  };
  const ref = (v: unknown) => {
    if (typeof v === "string" && same(v).length > 1) return fail(`${same(v).length} layers are called ${JSON.stringify(v)}, so nothing was changed. Say which one by its number. ${list()}`);
    if (typeof v !== "string" || layers.some((l) => l.name === v)) return v;
    if (/^\d+$/.test(v)) return Number(v);
    // By its kind, or without minding capitals, when only one layer fits.
    const low = v.trim().toLowerCase();
    const hits = layers.flatMap((l, i) => (l.name?.toLowerCase() === low || l.kind === low ? [i] : []));
    return hits.length === 1 ? hits[0] : v;
  };
  const each = (k: string, fn: (x: Args) => Args) => (Array.isArray(a[k]) ? { [k]: (a[k] as unknown[]).map((x) => (x && typeof x === "object" && !Array.isArray(x) ? fn(x as Args) : x)) } : {});
  const named = Array.isArray(a.change) ? a.change.filter((c) => c && typeof c === "object" && !Array.isArray(c)) as Args[] : [];
  const meant = inTurn(named.map((c) => c.layer));
  const place = (v: unknown) => (typeof v === "string" ? layers.findIndex((l) => l.name === v) : v);
  // Two different values for one thing of one layer: it was meant for another layer, and the last one would win without a word.
  named.forEach((c, i) => named.slice(0, i).forEach((d, j) => {
    const twice = place(meant[i]) === place(meant[j]) ? Object.keys(c).find((k) => k !== "layer" && d[k] !== undefined && JSON.stringify(d[k]) !== JSON.stringify(c[k])) : undefined;
    if (twice) fail(`'change' gives the layer ${JSON.stringify(c.layer)} two different values for ${twice}, so nothing was changed. If you mean several layers, say each by its number. ${list()}`);
  }));
  return {
    ...a,
    ...each("change", (c) => ({ ...c, layer: meant[named.indexOf(c)] })),
    ...each("add", ({ before, after, ...l }) => ({ ...l, ...(before === undefined || before === null ? {} : { before: ref(before) }), ...(after === undefined || after === null ? {} : { after: ref(after) }) })),
    ...(Array.isArray(a.remove) ? { remove: inTurn(a.remove) } : {}),
  };
}

/** Callouts name only layers that have a name, so give every new one a name. */
function namedLayers(raw: unknown[], old: { name?: string }[]): unknown[] {
  const taken = new Set([...old, ...raw].flatMap((l) => (l && typeof l === "object" && "name" in l && typeof l.name === "string" ? [l.name] : [])));
  return raw.map((l) => {
    if (!l || typeof l !== "object" || Array.isArray(l) || (l as Args).name !== undefined) return l;
    const name = layerName(l, taken);
    taken.add(name);
    return { ...l, name };
  });
}

/** What the callouts on a 3D view say. */
function labelsOf(name: string): string[] {
  const { doc } = store();
  const hits = new Set(idsFor(name));
  const groups = new Set(doc.entities.filter((e) => hits.has(e.id)).map((e) => e.groups?.at(-1)));
  return doc.entities.flatMap((e) => (isPartCallout(e) && groups.has(e.callout.on.view) ? [e.text] : []));
}

/** The 3D walls that go by this name, with their callouts and dimensions. */
function wallsNamed(name: string): Entity[] {
  const { doc } = store();
  const groups = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" && e.view3d?.wall && e.tags?.includes(name) ? [e.groups!.at(-1)!] : [])));
  return groups.size ? doc.entities.filter((e) => groups.has(e.groups?.at(-1) ?? "") || (notesOn(e) !== undefined && groups.has(notesOn(e)!))) : [];
}

/** Takes out cuts that hide a layer. */
function showLayers(run: RunCommand, id: string, notes: string[]) {
  const { layers, width, height, step, view } = run("wall3d.info", { id }) as WallBuild & { view: ViewSpec };
  const cuts = hidingCuts({ width, height, layers, ...(step === undefined ? {} : { step }) }, view);
  if (!cuts.length) return;
  run("wall3d.edit", { id, change: cuts.map((layer) => ({ layer, cut: null })) });
  notes.push(`The cuts of ${cuts.map((i) => JSON.stringify(layers[i].name ?? layers[i].kind)).join(", ")} were left out, because they hid the layers behind. The layers step back by themselves.`);
}

/** The layers of a wall in their order, and what was changed on the way. */
function wallTold(name: string, notes: string[]) {
  const info = execute(agentSession, "wall3d.info", { id: viewId(name) });
  const order = info.ok ? orderOf((info.data as { layers: { name?: string }[] }).layers) : "";
  return { order, ...(notes.length ? { changed: notes } : {}) };
}

/** Draws a view and names all of it. */
function drawnView(command: string, label: string, a: Args, what: Record<string, unknown>, after?: (run: RunCommand, group: string) => void) {
  const { doc } = store();
  const at = pointArg(a, "at")!;
  const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
  drawable(layer);
  let n = 1;
  while (idsFor(`3d-view-${n}`)[0] !== `3d-view-${n}`) n++;
  const name = nameTag(a).tags?.[0] ?? `3d-view-${n}`;
  const scale = a.scale === undefined ? {} : { scale: numArg(a, "scale", { pos: true }) };
  const r = oneStep(label, (run) => {
    const made = run(command, { ...what, at, ...(a.view === undefined ? {} : { view: a.view }), ...scale, layer: layer.id, tags: [name] }) as { group: string; created: string[]; bbox: number[]; origin?: number[]; wall?: object; scale?: number; warnings?: string[] };
    after?.(run, made.group);
    return made;
  });
  const [minX, minY, maxX, maxY] = r.bbox.map(round);
  const over = overScene(r.group);
  return {
    name,
    shapes: r.created.length,
    ...(r.wall ? { wall: r.wall, scale: r.scale } : {}),
    bbox: { minX, minY, maxX, maxY },
    ...(r.origin ? { frontLeftFloorCorner: { x: round(r.origin[0]), y: round(r.origin[1]) } } : {}),
    ...(over.length || r.warnings ? { warnings: [...(r.warnings ?? []).map(toolWords), ...over] } : {}),
    note: `Use the name for all of it, e.g. move_rotate_scale {"ids": [${JSON.stringify(name)}]}.`,
  };
}

/** Draws the solids into a scene that stands there already. A name used before replaces that part, so a second try doesn't lie inside the first. */
function joinScene(scene: Scene, raw: unknown[], a: Args) {
  const { doc } = store();
  const layer = findLayer(doc, doc.activeLayerId) ?? fail("There is no layer to draw on.");
  drawable(layer);
  const { view } = scene;
  let n = 2;
  while (idsFor(`${scene.name} part ${n}`)[0] !== `${scene.name} part ${n}`) n++;
  const part = nameTag(a).tags?.[0] ?? `${scene.name} part ${n}`;
  const kept = view.recipe.solids.filter((s) => partOf(scene, s) !== part);
  const scale = a.scale === undefined ? undefined : numArg(a, "scale", { pos: true });
  const same = (v: unknown) => JSON.stringify(typeof v === "string" ? v : Object.entries(v as object).filter(([, x]) => x).sort());
  const otherView = a.view !== undefined && same(readView(a.view)) !== same(view.recipe.view);
  if (kept.length && (otherView || (scale !== undefined && Math.abs(scale / scaleOf(scene) - 1) > 0.01))) {
    fail(
      `The 3D view ${JSON.stringify(scene.name)} already stands at this "at", with another ${otherView ? "view" : "scale"}, so nothing was drawn. If this belongs to the same scene leave out ${otherView ? "view" : "scale"}: it then joins that picture. ` +
        `For a separate picture give another place, such as "at": ${JSON.stringify(besideOf(scene))}.`,
    );
  }
  const layers = new Set(doc.layers.map((l) => l.id));
  const old = kept.map(({ layer: l, ...s }) => ({ ...s, ...(l && layers.has(l) ? { layer: l } : {}) }));
  const own = { ...(part === scene.name ? {} : { part }), ...(layer.id === view.carrier.layerId ? {} : { layer: layer.id }) };
  const fresh = raw.map((s) => (s && typeof s === "object" && !Array.isArray(s) ? { ...own, ...s } : s));
  const r = oneStep("3D view", (run) => {
    const done = run("solids.edit", { id: view.carrier.id, solids: [...old, ...fresh], ...(otherView ? { view: a.view } : {}) }) as { created: string[]; solids: number; warnings?: string[] };
    // The picture may have grown to the left or down: its corner stays where it was asked for.
    const ids = new Set(done.created);
    const shapes = store().doc.entities.filter((e) => ids.has(e.id));
    const k = scale === undefined || kept.length ? 1 : scale / scaleOf(scene);
    const box = bboxOf(shapes)!;
    const T = { a: k, b: 0, c: 0, d: k, e: scene.box.minX - k * box.minX, f: scene.box.minY - k * box.minY };
    if (k !== 1 || Math.hypot(T.e, T.f) > 1e-6) store().commit(replacePatch(`${AGENT_LABEL}transform`, shapes.map((e) => [e, transformEntity(e, T)]), { transform: T }));
    return done;
  });
  const now = sceneAt({ x: scene.box.minX, y: scene.box.minY });
  const b = now?.box ?? scene.box;
  const parts = now ? partsOf(now) : [part];
  return {
    name: scene.name,
    ...(part === scene.name ? {} : { part }),
    parts,
    pieces: r.solids,
    bbox: { minX: round(b.minX), minY: round(b.minY), maxX: round(b.maxX), maxY: round(b.maxY) },
    ...(r.warnings ? { warnings: r.warnings.map(toolWords) } : {}),
    note:
      (kept.length === view.recipe.solids.length ? `Joined the picture ${JSON.stringify(scene.name)}, which stands at this "at": all of it is one scene now.` : `Took the place of the ${JSON.stringify(part)} that was there.`) +
      ` To change a part draw it again with the same name and "at"; to take one out: edit_solids {"name": ${JSON.stringify(scene.name)}, "remove": [${JSON.stringify(parts.at(-1))}]}. A separate picture needs an "at" clear of this one.`,
  };
}

const isMoved = (note: string) => note.startsWith("A joint ran");
/** Lights in an underside stand clear of the joints: moved when their place was left to the app, else a warning with the places that work. */
function clearLights(run: RunCommand, group: string, given: Args, notes: string[]): Partial<PanelsResult> {
  const { doc } = store();
  const e = doc.entities.find((x) => x.kind === "polyline" && !!x.panels && x.groups?.at(-1) === group);
  const found = panelsOf(doc, e);
  if (!e || !found || found === "changed") return {};
  const better = offJoints(found.layout, doc.units);
  if (!better) return {};
  const where = better.moved.join("; ");
  if (byWords(given.openings)) {
    notes.push(`A joint ran through these, so each was moved to the middle of the nearest panel: ${where} (lower left corners). Tell the user. If the user gave their exact place, set it with edit_panels.`);
    return run("panels.edit", { id: e.id, openings: better.openings }) as PanelsResult;
  }
  const info = run("panels.info", { id: e.id }) as PanelsResult;
  return { warnings: [...(info.warnings ?? []), `A joint runs through ${better.moved.length > 1 ? "holes" : "a hole"} in the underside, which a light can't have. Unless the user gave that exact place, put each in the middle of a panel: ${where} (lower left corners).`] };
}

/** Works out openings that were placed by words, and says when one stands a little beside the middle. */
function withPlaces(a: Args, was?: { width: number; height: number }): { args: Args; told: string[] } {
  if (!Array.isArray(a.openings)) return { args: a, told: [] };
  const wall = () => {
    const corners = Array.isArray(a.outline) ? (a.outline as Args[]) : null;
    const size = (k: "x" | "y", own: unknown, old?: number) => (corners ? Math.max(...corners.map((p) => Number(p?.[k]))) : typeof own === "number" ? own : old);
    const [width, height] = [size("x", a.width, was?.width), size("y", a.height, was?.height)];
    return width && height ? { width, height } : fail("Give the width and height of the wall, so that the openings can be placed on it.");
  };
  const { openings, placed } = placeOpenings(a.openings, wall);
  const list = openings as Box[];
  const told = placed ? [`Placed by their lower left corner: ${list.map((o, i) => `${o.name || `opening ${i + 1}`} at x ${sayLength(o.x)}, y ${sayLength(o.y)}`).join("; ")}.`] : [];
  const sized = !!a.outline || a.width !== undefined || !!was;
  return { args: { ...a, openings }, told: placed ? told : sized ? besideMiddle(openings, wall().width, store().doc.units) : [] };
}
const withWarnings = <T extends { warnings?: string[] }>(r: T, more: string[]): T => (more.length ? { ...r, warnings: [...(r.warnings ?? []), ...more] } : r);

interface DetailsResult {
  at: [number, number];
  sheet?: string;
  details: { letter: string; kind: string; title: string }[];
}
const plainName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
/** The panel layout that goes by this name. */
export function panelsId(name: string): string {
  const { doc } = store();
  const hits = new Set(idsFor(name));
  const groups = new Set<string>();
  const hit = doc.entities.filter((e) => hits.has(e.id) && e.kind === "polyline" && e.panels);
  for (const e of hit) groups.add(e.groups!.at(-1)!);
  const id = hit[0]?.id ?? doc.entities.find((e) => hits.has(e.id) && panelsOf(doc, e))?.id;
  if (!id) return fail(`There is no panel layout called '${name}'.`);
  if (groups.size > 1) fail(`${groups.size} panel layouts are called '${name}'. Give one of these ids instead: ${hit.map((e) => e.id).join(", ")}`);
  return id;
}

/** Panels without joints can't be put up: a model takes the joint off to get panels of exactly 3 feet. */
function noZeroJoint(a: Args, system: string) {
  if (a.joint === 0 && system !== "plain")
    fail(`A joint of 0 can't be built: ${system} panels grow in the heat and need room between them. Leave joint out and the usual one is used. panelWidth and panelHeight are the largest size a panel may get; a wall of "3 ft panels" has 3 ft from joint to joint or a little less.`);
}
/** The colour or wood named in the finish, when nothing else says how the panels look. */
function lookFor(a: Args, was: { color?: string; material?: string } | undefined) {
  if (typeof a.finish !== "string" || a.color !== undefined || a.material !== undefined || was?.color || was?.material) return null;
  return lookOfFinish(a.finish);
}

interface PanelsResult {
  count: number;
  panels: { number: string; count: number; width: number; height: number; flat: [number, number]; cutOuts?: { x: number; y: number; width: number; height: number }[]; shape?: string }[];
  warnings?: string[];
  order?: { sheets: number; sheet: [number, number] };
}
/** The list of panels for a model: short, in rounded mm. */
function panelsTold(r: PanelsResult) {
  const some = r.panels.slice(0, 60);
  return {
    count: r.count,
    ...(r.order ? { sheetsToOrder: r.order.sheets, sheet: r.order.sheet.map(round) } : {}),
    panels: some.map((p) => ({ number: p.number, count: p.count, width: round(p.width), height: round(p.height), ...(p.flat[0] === p.width ? {} : { flat: p.flat.map(round) }), ...(p.cutOuts ? { cutOuts: p.cutOuts.length } : {}), ...(p.shape ? { shape: p.shape } : {}) })),
    ...(r.panels.length > some.length ? { more: r.panels.length - some.length } : {}),
    ...(r.warnings ? { warnings: r.warnings } : {}),
  };
}

/** Sizes of a table from drawing mm to paper mm. */
function paperSizes(size: unknown, widths: unknown, k: number) {
  if (size !== undefined && !(typeof size === "number" && size > 0)) fail("'size' must be a letter height in mm");
  return { ...(size === undefined ? {} : { height: (size as number) / k }), ...(widths === undefined ? {} : { widths: Array.isArray(widths) ? widths.map((w) => (typeof w === "number" ? w / k : w)) : widths }) };
}

/** A shape of the 3D view that goes by this name. */
function viewId(name: unknown): string {
  if (typeof name !== "string" || !name) return fail("Give the name of a 3D view");
  const hits = idsFor(name);
  const { doc } = store();
  const views = new Map(doc.entities.filter((e) => hits.includes(e.id) && viewOf(doc, e)).map((e) => [e.groups!.at(-1), e.id]));
  if (views.size > 1) fail(`${views.size} 3D views are called '${name}'. Give one of these ids instead: ${[...views.values()].join(", ")}`);
  return [...views.values()][0] ?? hits[0];
}

/** Changes a view that goes by a name; with only the name, tells what it is made from. */
function editedView(a: Args, commands: "solids" | "wall3d", tell: (info: Record<string, unknown>) => Record<string, unknown>, after?: (run: RunCommand) => unknown) {
  const id = viewId(a.name);
  const { name: _n, ...change } = a;
  if (Object.keys(change).length) {
    const r = oneStep("3D view", (run) => {
      const done = run(`${commands}.edit`, { id, ...change });
      after?.(run);
      return done;
    }) as { created: string[]; bbox: number[]; solids: number; wall?: object; warnings?: string[] };
    const [minX, minY, maxX, maxY] = r.bbox.map(round);
    return { name: a.name, ...(r.wall ? { wall: r.wall } : { solids: r.solids }), shapes: r.created.length, bbox: { minX, minY, maxX, maxY }, ...(r.warnings ? { warnings: r.warnings.map(toolWords) } : {}) };
  }
  const r = execute(agentSession, `${commands}.info`, { id });
  if (!r.ok) return fail(toolWords(r.error.message));
  return { name: a.name, ...tell(r.data as Record<string, unknown>) };
}
