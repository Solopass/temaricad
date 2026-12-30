// Shared helpers for the Agent Bridge tools: argument checks, lookups, summaries.
import { fillProblem } from "../kernel/materials";
import type { CadDocument, Entity, Id, Layer, Layout, PaperViewport } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { entityBBox, unionBox } from "../kernel/prims";
import type { DocProps } from "../state/ops";
import { canSelect } from "../state/selection";
import { PAPER_SIZES } from "../io/plot";
import { normalizeSheet, paperMm } from "../state/sheetModel";
import { doorProblems, labelProblems } from "../state/doorSwing";
import { roomProblems } from "../state/roomCheck";
import { editingSymbol } from "../state/symbolEditOps";
import { useDocumentStore } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { dimStyleOf } from "../kernel/dimensions";
import { pathOutline } from "../kernel/outline";
import { crossedLabels } from "./guards";
import { AGENT_LABEL, DASHES, FILLS } from "./toolDefs";

export interface AgentHost {
  /** PNG of the drawing, longest side at most maxPx (needs a canvas: the app provides it). */
  /** With `layout`, the picture is that paper sheet and there is no model bbox. */
  renderPng?(maxPx: number, layout?: Layout): Promise<{ png: Uint8Array; bbox: { minX: number; minY: number; maxX: number; maxY: number } | null }>;
  /** Ask the user to allow a destructive action. */
  confirm(message: string): Promise<boolean>;
  /**
   * The user ticked "Allow save & delete": never ask. What the agent is working on is allowed;
   * anything that could lose something else is refused, with advice, instead of asked.
   */
  unattended?: boolean;
  /** The local model is writing instructions: only tools that change nothing. */
  readOnly?: boolean;
  /** Shows instructions from an outside AI to the user. Absent for the agent the panel started. Throws when refused. */
  offerInstructions?(task: unknown, instructions: unknown): unknown;
  zoomFit(): void;
}

/** A refusal or bad argument: the message goes back to the model as the tool's error. */
export class AgentToolError extends Error {}

export const fail = (msg: string): never => {
  throw new AgentToolError(msg);
};
export const store = () => useDocumentStore.getState();
export const DEG = Math.PI / 180;
export const MAX_COORD = 1e7;
export const round = (v: number) => Math.round(v * 1000) / 1000;
export const rp = (p: Vec2) => ({ x: round(p.x), y: round(p.y) });

// ---------------------------------------------------------------- argument checks

export type Args = Record<string, unknown>;

export function obj(v: unknown, what: string): Args {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(`${what} must be an object`);
  return v as Args;
}
export function numArg(a: Args, k: string, opts: { req?: boolean; min?: number; pos?: boolean; def?: number } = {}): number {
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
export function pointArg(a: Args, k: string, req = true): Vec2 | undefined {
  const v = a[k];
  if (v === undefined) return req ? fail(`missing point '${k}' {x, y}`) : undefined;
  const p = obj(v, `'${k}'`);
  return { x: numArg(p, "x", { req: true }), y: numArg(p, "y", { req: true }) };
}
export function pointsArg(a: Args, k: string, min: number): Vec2[] {
  const v = a[k];
  if (!Array.isArray(v) || v.length < min || v.length > 10000) fail(`'${k}' must be an array of at least ${min} points {x, y}`);
  return (v as unknown[]).map((p, i) => {
    const o = obj(p, `${k}[${i}]`);
    return { x: numArg(o, "x", { req: true }), y: numArg(o, "y", { req: true }) };
  });
}
export function idsArg(a: Args): Id[] {
  const v = a.ids;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string") || v.length > 5000) fail("'ids' must be an array of entity id strings");
  return [...new Set(v as string[])];
}
export function onlyKeys(a: Args, allowed: string[], what: string) {
  for (const k of Object.keys(a)) if (!allowed.includes(k)) fail(`${what}: unknown field '${k}'`);
}

export type Handler = (a: Args, host: AgentHost) => unknown | Promise<unknown>;

// ---------------------------------------------------------------- helpers

export function guardEditable(doc: CadDocument) {
  if (editingSymbol(doc)) fail("The user is editing a symbol right now; try again after they close it.");
}

export const layerScaleOf = (doc: CadDocument, id: Id) => doc.layers.find((l) => l.id === id)?.scale || 1;
export const defaultTextPaperMm = () => useToolStore.getState().settings.textHeight || 3;

export function findLayer(doc: CadDocument, ref: string): Layer | undefined {
  return doc.layers.find((l) => l.id === ref) ?? doc.layers.find((l) => l.name.toLowerCase() === ref.toLowerCase());
}

export function layoutArg(doc: CadDocument, ref: unknown): Layout {
  const all = doc.layouts ?? [];
  const l = all.find((x) => x.id === ref) ?? all.find((x) => x.name === ref);
  return l ?? fail(`${ref === undefined ? "Give 'layout', the name of a sheet" : `No layout ${JSON.stringify(ref)}`}. ${all.length ? `The layouts are: ${all.map((x) => x.name).join(", ")}.` : "There are no layouts; make one with add_layout."}`);
}

export function sheetInfo(doc: CadDocument, layout?: Layout) {
  const sheet = normalizeSheet(doc.sheet);
  if (layout?.paper) return { paper: "custom", landscape: layout.paper.w >= layout.paper.h, width: round(layout.paper.w), height: round(layout.paper.h) };
  const { w, h } = paperMm(sheet);
  return { paper: PAPER_SIZES.find((p) => p.id === sheet.paperId)!.id, landscape: sheet.landscape, width: round(w), height: round(h) };
}

export function viewportInfo(doc: CadDocument, v: PaperViewport) {
  const layers = Object.entries(v.layerOverrides ?? {}).map(([id, o]) => ({ layer: doc.layers.find((l) => l.id === id)?.name ?? id, ...(o.frozen ? { hidden: true } : {}), ...(o.color ? { color: o.color } : {}) }));
  return { id: v.id, x: round(v.x), y: round(v.y), w: round(v.w), h: round(v.h), center: { x: round(v.cx), y: round(v.cy) }, scale: +v.scale.toFixed(6), ...(v.locked ? { locked: true } : {}), ...(layers.length ? { layers } : {}) };
}

/** Refuse to draw on a layer the user closed. */
export function drawable(layer: Layer) {
  if (layer.locked || layer.frozen || !layer.visible) fail(`Layer '${layer.name}' is ${layer.locked ? "locked" : layer.frozen ? "frozen" : "hidden"}`);
}

/** Entities the agent may change: by id, existing, and selectable (not locked, layer visible, unlocked and not frozen). */
export function editable(doc: CadDocument, ids: Id[]): Entity[] {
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
  if (missing.length) {
    const names = [...new Set(doc.entities.flatMap((e) => e.tags ?? []))];
    fail(`No entity with id ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? " ..." : ""}${names.length ? `. Names in the drawing: ${names.slice(0, 30).join(", ")}${names.length > 30 ? " ..." : ""}` : ""}`);
  }
  if (locked.length) fail(`Locked or on a hidden, locked or frozen layer, so not editable: ${locked.slice(0, 10).join(", ")}`);
  return out;
}

/** What trim and extend meet when no cutters are named: what the user can see, like the Trim tool. */
export function visibleOthers(doc: CadDocument, id: Id): Entity[] {
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  return doc.entities.filter((e) => e.id !== id && e.kind !== "dimension" && !e.bufferOf && shown.has(e.layerId));
}

const usable = (v: unknown): boolean => (typeof v === "number" ? Math.abs(v) <= 1e12 : v && typeof v === "object" ? Object.values(v).every(usable) : true);

/** Refuse a result with runaway numbers (scale 100, 200 times over): past the float range they save as null and the drawing is spoiled. */
export function inRange(ents: Entity[]): Entity[] {
  if (!ents.every(usable)) fail("That would make objects too big or too far away to draw. Nothing was changed.");
  return ents;
}

export function bboxOf(ents: Entity[]) {
  const ctx = store().index.ctx;
  let box = null;
  for (const e of ents) {
    const b = entityBBox(e, ctx);
    if (b && Number.isFinite(b.minX)) box = box ? unionBox(box, b) : b;
  }
  return box;
}

/** `name` of a new object, kept as a tag. */
export function nameTag(a: Args): { tags?: string[] } {
  if (a.name === undefined) return {};
  const n = typeof a.name === "string" ? a.name.trim() : "";
  if (!n || n.length > 80 || /[,\r\n]/.test(n)) fail("'name' must be 1 to 80 characters without commas or line breaks");
  if (store().doc.entities.some((e) => e.id === n)) fail(`'${n}' is the id of an object, so it can't be a name`);
  return { tags: [n] };
}

/** The ids an id or name stands for. A word that is neither comes back as it is, for the tool to refuse. */
export function idsFor(ref: string): Id[] {
  const { entities } = store().doc;
  if (entities.some((e) => e.id === ref)) return [ref];
  const exact = entities.filter((e) => !e.bufferOf && e.tags?.includes(ref));
  const low = ref.trim().toLowerCase();
  const hits = exact.length ? exact : entities.filter((e) => !e.bufferOf && e.tags?.some((t) => t.toLowerCase() === low));
  return hits.length ? hits.map((e) => e.id) : [ref];
}

const MANY = new Set(["ids", "cutters", "boundaries"]);
const ONE = new Set(["id", "id1", "id2", "wallId", "inside"]);

/** The arguments with every name replaced by the ids it stands for. */
export function withIds(v: unknown, key = ""): unknown {
  if (typeof v === "string" && ONE.has(key)) {
    const hits = idsFor(v);
    return hits.length === 1 ? hits[0] : fail(`${hits.length} objects are called '${v}', and '${key}' takes one. Use an id: ${hits.slice(0, 10).join(", ")}${hits.length > 10 ? " ..." : ""}`);
  }
  if (Array.isArray(v)) return MANY.has(key) ? v.flatMap((x) => (typeof x === "string" ? idsFor(x) : [x])) : v.map((x) => withIds(x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withIds(x, k)]));
  return v;
}

// ---------------------------------------------------------------- style

const FILL_OPTIONS = ["fillColor", "fillTo", "fillAngle"] as const;
export const STYLE_KEYS = ["color", "penWeight", "dash", "fill", ...FILL_OPTIONS];
export interface StyleChange {
  pen?: number;
  color?: string;
  dash?: string;
  fill?: string;
  /** fillColor, fillTo and fillAngle, when given. */
  fillOptions: Partial<Pick<NonNullable<Entity["style"]>, (typeof FILL_OPTIONS)[number]>>;
}

export function styleArgs(a: Args): StyleChange {
  const pen = a.penWeight === undefined ? undefined : numArg(a, "penWeight", { min: 0.13 });
  if (pen !== undefined && pen > 2) fail("'penWeight' must be 0.13 to 2");
  if (a.color !== undefined && (typeof a.color !== "string" || (a.color && !/^#[0-9a-fA-F]{6}$/.test(a.color)))) fail("'color' must be #rrggbb or empty");
  if (a.dash !== undefined && !DASHES.includes(a.dash as string)) fail(`'dash' must be one of ${DASHES.join(", ")}`);
  if (a.fill !== undefined && !FILLS.includes(a.fill as string)) fail(`'fill' must be one of ${FILLS.join(", ")}`);
  const wrong = fillProblem(a);
  if (wrong) fail(`'${wrong.key}' must be ${wrong.want}`);
  const fillOptions = Object.fromEntries(FILL_OPTIONS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
  return { pen, fillOptions, color: a.color as string | undefined, dash: a.dash as string | undefined, fill: a.fill as string | undefined };
}

const FILLABLE = new Set(["rect", "circle", "ellipse", "polygon", "wall"]);

/** The entity with the style applied. A fill on an open shape is left out and its id reported in `skipped`. */
export function withStyle(e: Entity, c: StyleChange, skipped: Id[]): Entity {
  const st = { ...(e.style ?? {}) };
  if (c.pen !== undefined) st.penWeight = c.pen;
  if (c.color) st.color = c.color;
  else if (c.color === "") delete st.color;
  if (c.dash === "solid") delete st.dash;
  else if (c.dash !== undefined) st.dash = c.dash;
  if (c.fill !== undefined) {
    if (!FILLABLE.has(e.kind) && !((e.kind === "polyline" || e.kind === "spline") && e.closed)) skipped.push(e.id);
    else if (c.fill === "none") delete st.fill;
    else {
      // Another material starts in its own colours.
      if (c.fill !== st.fill) {
        delete st.fillColor;
        delete st.fillTo;
      }
      st.fill = c.fill;
    }
  }
  if (st.fill) Object.assign(st, c.fillOptions);
  return { ...e, style: st } as Entity;
}

// ---------------------------------------------------------------- size check

/** The usual scales for a drawing `size` model mm across, smallest first. */
export function scaleList(size: number, imperial: boolean): number[] {
  return imperial && size > 3000 ? [12, 24, 48, 96, 192, 384] : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
}

export const isImperial = (doc: CadDocument) => ["architectural", "engineering", "feet", "inches"].includes(doc.units);

/** A usual scale that puts `size` model mm on a sheet. */
function usualScale(size: number, imperial: boolean): number {
  const list = scaleList(size, imperial);
  return list.find((s) => size / s <= 250) ?? list[list.length - 1];
}

/** Larger than this nobody draws at full size: the words would be too small to read beside it, mm. */
const FULL_SIZE = 2400;
/**
 * Draws something, and when it is the first thing in a drawing at 1:1 and as large as a wall or a room, draws it again at
 * a scale where its words can be read. Afterwards it is too late: panel layouts can't be rescaled. The model sees no
 * picture, so it doesn't notice. `again` is true the second time.
 */
export function readable<T extends object>(draw: (again: boolean) => T): T & { scaleChanged?: string } {
  const { doc, undoStack } = store();
  const top = undoStack.at(-1);
  const wanted = !doc.entities.length && !doc.layouts?.length && doc.layers.every((l) => l.scale === 1 && !l.locked && !l.frozen);
  const first = draw(false);
  if (!wanted) return first;
  const box = bboxOf(store().doc.entities.filter((e) => !["text", "dimension", "symbol", "guide"].includes(e.kind)));
  const size = box ? Math.max(box.maxX - box.minX, box.maxY - box.minY) : 0;
  if (size <= FULL_SIZE || layerScaleOf(store().doc, store().doc.activeLayerId) !== 1) return first;
  while (store().undoStack.length && store().undoStack.at(-1) !== top) store().undo();
  const scale = usualScale(size, isImperial(doc));
  store().commit({ label: `${AGENT_LABEL}scale`, ops: doc.layers.map((l, index) => ({ op: "layer" as const, before: l, after: { ...l, scale }, index })) });
  return { ...draw(true), scaleChanged: `The drawing was at 1:1 (full size), where nobody could read the words on something this large. Its scale is 1:${scale} now. Keep it.` };
}

/**
 * What the size of the drawing is judged by, set by set. Details, flat patterns and sections of a panel layout have a
 * sheet and a scale of their own, so they are left out. Every layout counts by itself, because walls can stand side by side.
 */
function sizedSets(ents: Entity[]): Entity[][] {
  const own = new Set<string>();
  /** The groups of layouts and their lists of panels, by layout. */
  const walls = new Map<string, string>();
  for (const e of ents) {
    const group = e.groups?.at(-1);
    if (!group) continue;
    if (e.kind === "text" && e.table?.panels) walls.set(group, e.table.panels);
    if (e.kind !== "polyline") continue;
    if (e.panelDetails || e.panelFlats || e.panelView) own.add(group);
    else if (e.panels) walls.set(group, group);
  }
  const sets = new Map<string, Entity[]>([["", []]]);
  for (const e of ents) {
    const group = e.groups?.at(-1) ?? "";
    if (own.has(group)) continue;
    const key = walls.get(group) ?? "";
    const set = sets.get(key);
    if (set) set.push(e);
    else sets.set(key, [e]);
  }
  return [...sets.values()];
}

/**
 * Text and dimensions that are far too big or small for what is drawn, which happens when the
 * layer scale doesn't suit the drawing. Returned with tool results so the model can fix it.
 */
export function sizeWarnings(): { warnings?: string[] } {
  const { doc } = store();
  const sets = sizedSets(doc.entities.filter((e) => !e.bufferOf));
  const ents = sets.flat();
  const size = Math.max(...sets.map((set) => {
    const box = bboxOf(set.filter((e) => !["text", "dimension", "symbol", "guide"].includes(e.kind)));
    return box ? Math.max(box.maxX - box.minX, box.maxY - box.minY) : 0;
  }));
  if (!(size > 0)) return {};
  const out: string[] = [];
  const want = usualScale(size, isImperial(doc));
  const dimH = dimStyleOf(doc).textHeight;
  // Locked layers can't be fixed by the agent. Layers at different scales are the user's choice:
  // one scale for all would spoil that, so there is nothing to suggest.
  const open = new Set(doc.layers.filter((l) => !l.locked && !l.frozen).map((l) => l.id));
  const mixed = new Set(doc.layers.filter((l) => open.has(l.id)).map((l) => l.scale)).size > 1;
  for (const id of mixed ? [] : new Set(ents.filter((e) => e.kind === "dimension" && !e.look && open.has(e.layerId)).map((e) => e.layerId))) {
    const k = layerScaleOf(doc, id);
    const big = dimH * k > size * 0.2 && want < k;
    if (big || (dimH * k < size / 300 && want > k))
      out.push(`Dimension text is ${round(dimH * k)} mm tall, far too ${big ? "big" : "small"} for a drawing ${round(size)} mm across. Fix it with set_document {"scale": ${want}} (text already drawn changes size with it).`);
  }
  for (const [word, test] of [["big", (h: number) => h > size * 0.25], ["small", (h: number) => h < size / 400]] as const) {
    const bad = ents.filter((e) => e.kind === "text" && open.has(e.layerId) && test(e.height * layerScaleOf(doc, e.layerId)));
    if (bad.length) out.push(`Text too ${word} for a drawing ${round(size)} mm across: ${bad.slice(0, 10).map((e) => e.id).join(", ")}${bad.length > 10 ? " ..." : ""}. Resize it with move_rotate_scale {"ids", "scale"}.`);
  }
  return out.length ? { warnings: [...new Set(out)] } : {};
}

/** Rooms without a door or without a good way to them and spaces with two names, in words that say how to fix them. `doors: false` leaves doors out, for before they are placed. */
export function roomWarnings(doors = true): string[] {
  const { doc, index } = store();
  const problems = roomProblems(doc, index.ctx);
  // While rooms still wait for their door, rooms that aren't joined yet are nothing to report.
  const placing = problems.some((p) => p.problem === "no_door");
  return problems.flatMap((p) => {
    const all = [...new Set(p.names)];
    const names = all.map((n) => `"${n}"`).join(" and ");
    if (p.problem === "shared_space" && all.length === 1) return [`${names} is labelled ${p.ids.length} times in one space. Delete ${p.ids.slice(1).join(", ")}.`];
    if (p.problem === "shared_space")
      return [`${names} are in one space: there is no wall between them. Add the missing wall with add_walls. If it is meant to be one open space, keep one label: rename ${p.ids[0]} with tag_rooms, e.g. "${all.join(" / ")}", and delete ${p.ids.slice(1).join(", ")}.`];
    if (p.problem === "small_step") {
      const { by, axis, at, out } = p.step!;
      const short = p.names[1 - out];
      return [`The outside walls of ${names} are ${round(by)} mm out of line: the inner faces are at ${axis} = ${round(at[0])} and ${round(at[1])}, so the outside of the building has a small step. If the user didn't ask for that step, the sizes don't add up: the walls between rooms take space too. Make "${short}" ${round(by)} mm larger in ${axis}, up to ${axis} = ${round(at[out])}: undo, and call add_rooms again with all rooms and the new size.`];
    }
    if (!doors) return [];
    if (p.problem === "window_inside" || p.problem === "no_window") {
      const w = p.windowSpot;
      const put = (more = "") => `insert_symbols {"symbols": [{"symbol": "window", "position": ${JSON.stringify(rp(w!.position))}, "wallId": "${w!.wall}"${more}}]}.`;
      if (p.problem === "no_window") return [`${names} has no window to the outside, which a bedroom needs for light and as a way out in a fire. ${w ? `This place is free: ${put()}` : "None of its walls is an outside wall with room for one, so the rooms have to be placed differently."}`];
      return [`The window at ${JSON.stringify(rp(p.window!.position))} in wall ${p.window!.wall} is in an inside wall, between ${names}${p.names.length < 2 ? " and the room next to it" : ""}. Windows belong in outside walls, unless the user asked for one between two rooms. ${w ? `An outside wall of "${w.room}": ${put()} Take the inside one away with undo, or put a door in its place with replace.` : ""}`.trim()];
    }
    const s = p.doorSpot;
    const add = s && `insert_symbols {"symbols": [{"symbol": "door-single", "position": ${JSON.stringify(rp(s.position))}, "wallId": "${s.wall}"}]}.`;
    const way = s ? `For a door from "${s.from ?? p.names[0]}" to "${s.to}": ${add}` : "No living room or hall lies next to it where a door fits, so the rooms have to be placed differently: put it against the living room or a hall.";
    if (p.problem === "cut_off") return placing ? [] : [`${names} can't be reached from the other rooms: no door leads there. ${way}`];
    if (p.problem === "through_bathroom") return [`${names} can only be reached through ${p.through!.map((n) => `"${n}"`).join(" and ")}. Nobody should have to walk through a bathroom to get to another room. ${way}`];
    if (p.problem === "only_outdoors") return [`${names} can only be reached from outdoors: there is a door to outside, but none to the other rooms. ${way}`];
    if (p.problem === "through_bedroom") return [`${names} can only be reached through ${p.through!.map((n) => `"${n}"`).join(" and ") || "a bedroom"}. Nobody should have to walk through a bedroom to get there, unless the user asked for it that way. ${way}`];
    if (p.problem === "bath_outdoors") return [`The door at ${JSON.stringify(rp(p.door!.position))} in wall ${p.door!.wall} leads from ${names} straight to the outside. A bathroom has its door to a hall or a bedroom, unless the user asked for this one. Take it away with undo, or put a window in its place: insert_symbols {"symbols": [{"symbol": "window", "position": ${JSON.stringify(rp(p.door!.position))}, "wallId": "${p.door!.wall}", "replace": ${JSON.stringify(rp(p.door!.position))}}]}.`];
    if (p.problem === "no_front_door") return [`No door leads outside, so nobody can get in, unless this is an upper floor. ${s ? `For a front door into "${p.names[0]}": ${add}` : "Put a front door in an outside wall of the hall or the living room."}`];
    const how = s
      ? `For a door to "${s.to}": ${add}`
      : "Put one in a wall of the room with insert_symbols, with the wallId of that wall.";
    return [`${names} ${all.length > 1 ? "have" : "has"} no door yet. ${how}`];
  });
}

/** Doors that run into a wall or into each other, with the call that puts them right. */
export function doorWarnings(): string[] {
  const { doc, index } = store();
  return doorProblems(doc, index.ctx).map((p) => {
    const symbolId = doc.entities.flatMap((e) => (e.kind === "wall" && e.id === p.wall ? (e.openings ?? []) : [])).find((o) => o.id === p.opening)?.symbolId ?? "";
    const at = JSON.stringify(rp(p.position));
    const how = p.fix
      ? `This place is free: insert_symbols {"symbols": [{"symbol": ${JSON.stringify(symbolId.replace(/^builtin:/, ""))}, "position": ${JSON.stringify(rp(p.fix.position))}, "wallId": "${p.wall}", "replace": ${at}}]}.`
      : "There is no free place for it in this wall. Put a door in another wall of the room, or make the room larger.";
    if (p.problem === "door_hits_door") return `The door at ${at} in wall ${p.wall} and the door at ${JSON.stringify(rp(p.other!))} in wall ${p.hits[0]} get in each other's way when they open. ${how}`;
    return `The door at ${at} in wall ${p.wall} can't open: it runs into wall ${p.hits.join(" and ")}. ${how}`;
  });
}

/** Room names that a door swings over, with a free place for them. */
export function labelWarnings(): string[] {
  const { doc, index } = store();
  return labelProblems(doc, index.ctx).map((p) => `A door swings over the name of the room ${JSON.stringify(p.name)}. ${p.labelSpot ? `This place is free: tag_rooms {"rooms": [{"id": "${p.id}", "at": ${JSON.stringify(rp(p.labelSpot))}}]}.` : "There is no free place in the room for the name, so hang the door on its other side."}`);
}

/** Everything worth telling the model about the drawing: wrong text sizes, room problems and doors that can't open. */
export function drawingWarnings(doors = true, more: string[] = []): { warnings?: string[] } {
  const all = [...more, ...(sizeWarnings().warnings ?? []), ...crossedLabels(), ...roomWarnings(doors), ...doorWarnings(), ...labelWarnings()];
  return all.length ? { warnings: all } : {};
}

/** Short, model-friendly description of an entity. */
export function summarize(e: Entity, doc: CadDocument): Record<string, unknown> {
  const layer = doc.layers.find((l) => l.id === e.layerId)?.name ?? e.layerId;
  const base: Record<string, unknown> = { id: e.id, ...(e.tags?.length ? { name: e.tags.join(", ") } : {}), kind: e.kind, layer };
  if (e.locked) base.locked = true;
  switch (e.kind) {
    case "line":
      return { ...base, a: rp(e.a), b: rp(e.b) };
    case "polyline":
      return { ...base, closed: e.closed, points: e.points.slice(0, 50).map(rp), ...(e.points.length > 50 ? { morePoints: e.points.length - 50 } : {}), ...(e.holes?.length ? { holes: e.holes.length } : {}) };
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
    case "wall":
      return { ...base, a: rp(e.a), b: rp(e.b), thickness: round(e.thickness), ...(e.justify && e.justify !== "center" ? { justify: e.justify } : {}), ...(e.assembly ? { style: e.assembly.name } : {}), ...(e.openings?.length ? { openings: openingsOf(e, doc) } : {}) };
    case "text":
      if (e.room) return { ...base, room: e.room.name, at: rp(e.room.seed), position: rp(e.position), ...(e.room.area === undefined ? {} : { areaMm2: round(e.room.area) }), text: e.text.slice(0, 200), height: round(e.height * layerScaleOf(doc, e.layerId)) };
      return { ...base, ...(e.callout ? { callout: { tip: rp(e.callout.points[0]), ...(e.callout.on ? { pointsAt: e.callout.on.part } : {}) } } : {}), position: rp(e.position), text: e.text.slice(0, 200), height: round(e.height * layerScaleOf(doc, e.layerId)) };
    default: {
      const b = entityBBox(e, store().index.ctx);
      return b ? { ...base, bbox: { minX: round(b.minX), minY: round(b.minY), maxX: round(b.maxX), maxY: round(b.maxY) } } : base;
    }
  }
}

/** Doors, windows and plain openings of a wall: they are part of it, not objects of their own. */
function openingsOf(w: Extract<Entity, { kind: "wall" }>, doc: CadDocument) {
  const l = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  return (w.openings ?? []).map((o) => {
    const id = o.symbolId?.replace(/^builtin:/, "");
    const type = !id ? "opening" : (doc.symbols.find((s) => s.id === o.symbolId)?.name ?? id);
    return { type, position: rp({ x: w.a.x + ((w.b.x - w.a.x) * o.at) / l, y: w.a.y + ((w.b.y - w.a.y) * o.at) / l }), width: round(o.width), ...(o.mark ? { mark: o.mark } : {}), ...(o.height ? { height: round(o.height) } : {}) };
  });
}

export const SHAPE_FIELDS: Record<string, string[]> = {
  line: ["a", "b"],
  polyline: ["points", "closed"],
  path: ["points", "closed"],
  curve: ["points", "closed"],
  rect: ["center", "width", "height", "rotation", "cornerRadius", "from", "to"],
  slot: ["center", "length", "width", "rotation"],
  circle: ["center", "r"],
  arc: ["center", "r", "startDeg", "endDeg"],
  ellipse: ["center", "rx", "ry", "rotation"],
  polygon: ["points"],
  text: ["position", "text", "size", "height", "rotation", "align", "width"],
};

/** Geometry of one add_shapes item (no id, layer or style yet). */
export function buildShape(raw: unknown, i: number, layerScale: number): Record<string, unknown> {
  const s = obj(raw, `shapes[${i}]`);
  const kind = s.kind;
  if (typeof kind !== "string" || !SHAPE_FIELDS[kind]) fail(`shapes[${i}].kind must be one of ${Object.keys(SHAPE_FIELDS).join(", ")}`);
  const k = kind as string;
  onlyKeys(s, ["kind", "name", "layer", ...SHAPE_FIELDS[k], ...STYLE_KEYS], `shapes[${i}] (${k})`);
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
      case "path": {
        if (s.closed !== undefined && typeof s.closed !== "boolean") fail("'closed' must be true or false");
        const pts = pointsArg(s, "points", 2).map((p, n) => {
          const via = pointArg((s.points as Args[])[n], "via", false);
          return via ? { ...p, via } : p;
        });
        try {
          return { kind: "polyline", ...pathOutline(pts, s.closed === true), closed: s.closed === true };
        } catch (e) {
          return fail((e as Error).message);
        }
      }
      case "curve":
        if (s.closed !== undefined && typeof s.closed !== "boolean") fail("'closed' must be true or false");
        return { kind: "spline", points: pointsArg(s, "points", 3), mode: "interpolated", closed: s.closed === true };
      case "rect":
        if (s.from !== undefined || s.to !== undefined) {
          for (const f of ["center", "width", "height", "rotation"]) if (s[f] !== undefined) fail(`give either from and to, or center, width and height, not '${f}' as well`);
          const p = pointArg(s, "from")!;
          const q = pointArg(s, "to")!;
          if (p.x === q.x || p.y === q.y) fail("'from' and 'to' must be opposite corners");
          return { kind: "rect", center: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, width: Math.abs(q.x - p.x), height: Math.abs(q.y - p.y), rotation: 0, cornerRadius: numArg(s, "cornerRadius", { min: 0 }) };
        }
        return {
          kind: "rect",
          center: pointArg(s, "center"),
          width: numArg(s, "width", { req: true, pos: true }),
          height: numArg(s, "height", { req: true, pos: true }),
          rotation: numArg(s, "rotation") * DEG,
          cornerRadius: numArg(s, "cornerRadius", { min: 0 }),
        };
      case "slot": {
        const [length, width] = [numArg(s, "length", { req: true, pos: true }), numArg(s, "width", { req: true, pos: true })];
        if (length <= width) fail("'length' is the size over all, with the round ends, so it must be more than 'width'");
        return { kind: "rect", center: pointArg(s, "center"), width: length, height: width, rotation: numArg(s, "rotation") * DEG, cornerRadius: width / 2 };
      }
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
        const wrap = s.width !== undefined ? numArg(s, "width", { pos: true }) / layerScale : undefined;
        return {
          kind: "text",
          position: pointArg(s, "position"),
          // Models write a line break as backslash and n.
          text: (s.text as string).replace(/\\n/g, "\n"),
          // Entities store paper mm (× layer scale in the model); the agent works in model mm.
          // `height` is accepted as another name for `size`. No silent default: at an architectural
          // layer scale the app's usual text is ~144 mm, far too big for a small part.
          height: numArg(s, s.size === undefined && s.height !== undefined ? "height" : "size", { req: true, pos: true }) / layerScale,
          rotation: numArg(s, "rotation") * DEG,
          align,
          ...(wrap ? { wrap, hang: true as const } : {}),
        };
      }
    }
  } catch (e) {
    if (e instanceof AgentToolError) fail(`shapes[${i}] (${k}): ${e.message}`);
    throw e;
  }
  return fail("unreachable");
}

/** Did the agent put this in the drawing's properties (a revision, a text on a sheet), with nobody else changing it since? Read from the undo steps, as ownObjects does. */
export function ownProp(pick: (p: DocProps) => unknown): boolean {
  let own = false;
  for (const { label, ops } of store().undoStack)
    for (const o of ops) {
      if (o.op !== "docProps") continue;
      const [was, now] = [pick(o.before), pick(o.after)];
      if (JSON.stringify(was) === JSON.stringify(now)) continue;
      const agent = label.startsWith(AGENT_LABEL);
      own = agent && (was === undefined || own);
    }
  return own;
}

/**
 * Objects the agent drew itself and nobody else touched since, read from the undo steps. A piece cut from
 * the user's object is the user's, and so is anything the user edited. Steps too old to be undone don't count.
 */
export function ownObjects(): Set<string> {
  const own = new Set<string>();
  for (const { label, ops: all } of store().undoStack) {
    // Dimensions, room tags and callouts of 3D views follow the shapes they belong to within the same step: that is not an edit of them.
    const follows = (e: Entity) => e.kind === "dimension" || (e.kind === "text" && (!!e.room || !!e.callout?.on));
    const ops = all.filter((o) => !(o.op === "replace" && follows(o.before) && all.some((x) => x !== o && (x.op === "add" || x.op === "remove" || (x.op === "replace" && !follows(x.before))))));
    const touched = ops.flatMap((o) => (o.op === "remove" ? [o.entity.id] : o.op === "replace" ? [o.before.id] : []));
    const added = ops.flatMap((o) => (o.op === "add" ? [o.entity.id] : []));
    const agent = label.startsWith(AGENT_LABEL);
    const allOwn = touched.every((id) => own.has(id) || added.includes(id));
    for (const o of ops) {
      if (o.op === "remove" || (o.op === "replace" && !agent)) own.delete(o.op === "remove" ? o.entity.id : o.before.id);
    }
    if (agent && allOwn) for (const id of added) own.add(id);
  }
  return own;
}
