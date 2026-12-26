// The room finish schedule: a table with a row for every named room, saying what covers its floor, walls and ceiling and
// how high the ceiling is. The finishes and numbers are kept in the room tags, so they stay when the plan changes.
import { isImperial } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import { FINISH_WORDS, usualFinish } from "../kernel/roomFinish";
import type { BBox, CadDocument, Id, Layer, RoomFinish, RoomTag, TableSpec, TextEntity } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { wallCutsOf } from "./framedWalls";
import { type ScheduleColumn, boxAt, columnTable, openingSize, placeSchedules } from "./openingSchedule";
import type { Op } from "./ops";
import { planWalls } from "./planDims";
import { roofsOf } from "./roof";
import { isRoomTag, roomLabel, roomRings, walledRings } from "./roomTags";
import { sectionsOf } from "./sections";
import { after } from "./sheetIndex";
import { type FoundTable, redrawTable, tableOf, tableShapes } from "./tables";

type Tag = TextEntity & { room: RoomTag };
export interface RoomRow {
  tag: Tag;
  name: string;
  number: string;
  floor: string;
  base: string;
  walls: string;
  ceiling: string;
  /** Above the floor, mm. */
  height?: number;
  remarks: string;
}
/** Change to what the schedule says. One of `room` (all rooms with this name or number, or a tag's id) and `at` (the room there). */
export interface RoomChange {
  room?: string;
  at?: Vec2;
  newNumber?: string;
  floor?: string | null;
  base?: string | null;
  walls?: string | null;
  ceiling?: string | null;
  remarks?: string | null;
  height?: number | null;
}
export interface RoomScheduleOptions {
  /** Give every room a number, or take them all away. Without it: only when some have one. */
  numbers?: boolean;
  /** Usual finishes where nothing is given. */
  usual?: boolean;
  /** For rooms that have none yet. */
  height?: number;
  set?: RoomChange[];
}
export interface RoomPlan {
  rows: RoomRow[];
  /** The tags as they will be. */
  now: Map<Tag, RoomTag>;
  numbered: boolean;
  /** Ceiling heights were read from the roof plan. */
  fromRoof: boolean;
}

export const openRoomSchedule = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "roomSchedule.open" }));

const fail = (message: string): never => {
  throw new Error(message);
};
const plain = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();

/** The rooms to list. A porch or a garden with a name is outdoors, and no room. */
export function listedRooms(doc: CadDocument, ctx?: PrimContext): Tag[] {
  const walls = planWalls(doc).length > 0;
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  return doc.entities.filter((e): e is Tag => isRoomTag(e) && !e.bufferOf && !!layers.get(e.layerId)?.visible && !layers.get(e.layerId)!.frozen && !!(walls ? walledRings : roomRings)(e.room.seed, doc, ctx));
}

/** Ceilings hang a little below the top of the walls. Unknown where rooms are open up to the roof. */
export function ceilingFromRoof(doc: CadDocument): number | undefined {
  const roofs = roofsOf(doc);
  if (roofs.length !== 1 || [...wallCutsOf(doc), ...sectionsOf(doc)].some((x) => x.recipe.ceiling === "open")) return undefined;
  const { plate } = roofs[0].spec;
  return isImperial(doc.units) ? Math.floor((plate - 0.625 * 25.4) / 25.4 + 1e-6) * 25.4 : Math.floor((plate - 13) / 10 + 1e-6) * 10;
}

/** Fills the rows without changing the drawing. Throws in words when a change can't be made. */
export function planRooms(doc: CadDocument, ctx: PrimContext | undefined, opts: RoomScheduleOptions = {}): RoomPlan {
  // As one reads the plan: from the top, left to right.
  const step = 1500;
  const tags = listedRooms(doc, ctx).sort((a, b) => Math.round(b.room.seed.y / step) - Math.round(a.room.seed.y / step) || a.room.seed.x - b.room.seed.x);
  const now = new Map(tags.map((t) => [t, t.room]));
  const finish = (t: Tag, change: (f: RoomFinish) => RoomFinish) => {
    const { finish: old, ...room } = now.get(t)!;
    const next = Object.fromEntries(Object.entries(change(old ?? {})).filter(([, v]) => v !== undefined && v !== null && v !== "")) as RoomFinish;
    now.set(t, { ...room, ...(Object.keys(next).length ? { finish: next } : {}) });
  };

  // Found first, so that two numbers can change places.
  const found = (opts.set ?? []).map((c) => {
    let who: Tag[];
    if (c.at) {
      const at = c.at;
      const here = roomRings(at, doc, ctx);
      who = here ? tags.filter((t) => { const r = roomRings(t.room.seed, doc, ctx); return !!r && JSON.stringify(r) === JSON.stringify(here); }) : [];
      if (who.length > 1) who = [who.reduce((a, b) => (dist(b.room.seed, at) < dist(a.room.seed, at) ? b : a))];
      if (!who.length) fail(`There is no room with a name at (${Math.round(at.x)}, ${Math.round(at.y)}).`);
    } else {
      const ref = c.room ?? "";
      const by = [(t: Tag) => t.id === ref, (t: Tag) => !!t.room.number && plain(t.room.number) === plain(ref), (t: Tag) => plain(t.room.name) === plain(ref)];
      who = by.map((f) => tags.filter(f)).find((x) => x.length) ?? [];
      if (!who.length) fail(`No room is called ${JSON.stringify(ref)}. There are ${tags.map((t) => plain(t.room.name)).slice(0, 60).join(", ") || "none"}.`);
      if (c.newNumber !== undefined && who.length > 1) fail(`${who.length} rooms are called ${JSON.stringify(ref)}. Give "at", a point in the one that is meant.`);
    }
    return { c, who };
  });
  for (const { c, who } of found)
    for (const t of who) {
      const { room: _r, at: _a, newNumber, ...words } = c;
      finish(t, (f) => ({ ...f, ...Object.fromEntries(Object.entries(words).filter(([, v]) => v !== undefined)) }) as RoomFinish);
      if (newNumber !== undefined) now.set(t, { ...now.get(t)!, number: newNumber });
    }
  if (opts.usual || opts.height !== undefined)
    for (const t of tags) finish(t, (f) => ({ ...(opts.usual ? usualFinish(t.room.name) : {}), ...(opts.height === undefined ? {} : { height: opts.height }), ...f }));

  const numbered = opts.numbers ?? [...now.values()].some((r) => r.number);
  if (!numbered) {
    for (const [t, { number: _n, ...room }] of [...now]) now.set(t, room);
  } else {
    const asked = new Set(found.filter(({ c }) => c.newNumber !== undefined).flatMap(({ who }) => who));
    const used = new Map<string, Tag>();
    // Those named now go first; a copied room brings its number along, and only one can keep it.
    for (const t of [...tags].sort((a, b) => Number(asked.has(b)) - Number(asked.has(a)))) {
      const n = now.get(t)!.number;
      if (!n) continue;
      const other = used.get(plain(n));
      if (other && asked.has(t)) fail(`The number ${JSON.stringify(n)} is given twice.`);
      if (other && asked.has(other) && t.room.number === n) fail(`The number ${JSON.stringify(n)} is taken by ${plain(t.room.name)}.`);
      if (other) { const { number: _n, ...room } = now.get(t)!; now.set(t, room); } else used.set(plain(n), t);
    }
    // 101 is the first room of the first floor.
    let next = Math.max(100, ...[...used.keys()].map((n) => (/^\d{1,6}$/.test(n) ? Number(n) : 0)));
    for (const t of tags) if (!now.get(t)!.number) now.set(t, { ...now.get(t)!, number: String(++next) });
  }

  const roof = ceilingFromRoof(doc);
  const rows = tags.map((tag): RoomRow => {
    const { name, number, finish: f } = now.get(tag)!;
    const height = f?.height ?? roof;
    return { tag, name: plain(name), number: number ?? "", floor: f?.floor ?? "", base: f?.base ?? "", walls: f?.walls ?? "", ceiling: f?.ceiling ?? "", ...(height === undefined ? {} : { height }), remarks: f?.remarks ?? "" };
  });
  if (numbered) rows.sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true }));
  return { rows, now, numbered, fromRoof: roof !== undefined && tags.some((t) => now.get(t)!.finish?.height === undefined) };
}

export function roomTable(rows: RoomRow[], units: CadDocument["units"], look?: TableSpec): TableSpec {
  const text = (head: string, key: "floor" | "base" | "walls" | "ceiling", width: number): ScheduleColumn<RoomRow> => ({ head, cell: (r) => r[key], align: "left", always: true, width });
  const columns: ScheduleColumn<RoomRow>[] = [
    { head: "NO.", cell: (r) => r.number, align: "center" },
    { head: "ROOM", cell: (r) => r.name, align: "left", always: true, width: 45 },
    text("FLOOR", "floor", 45),
    text("BASE", "base", 40),
    text("WALLS", "walls", 50),
    text("CEILING", "ceiling", 50),
    { head: `CEILING HEIGHT${isImperial(units) ? "" : " (MM)"}`, cell: (r) => openingSize(r.height, units), align: "center", always: true, width: 20 },
    { head: "REMARKS", cell: (r) => r.remarks, align: "left", width: 60 },
  ];
  return columnTable(rows, columns, { title: "ROOM FINISH SCHEDULE", rooms: true }, look);
}

/** The room finish schedules in the drawing. Ones changed by hand are left out. */
export function roomSchedulesOf(doc: CadDocument): FoundTable[] {
  return doc.entities.flatMap((e) => {
    const t = e.kind === "text" && e.table?.rooms && !e.bufferOf ? tableOf(doc, e) : null;
    return t && t !== "changed" ? [t] : [];
  });
}

export interface RoomSchedulePatch {
  ops: Op[];
  plan: RoomPlan;
  tables: { group: Id; box: BBox }[];
  offSheet: boolean;
  byHand: number;
}
export function drawRoomSchedule(doc: CadDocument, ctx: PrimContext | undefined, opts: RoomScheduleOptions, look: { layer: Layer; newId(): Id; at?: Vec2 }): RoomSchedulePatch {
  const plan = planRooms(doc, ctx, opts);
  const layerOf = (id: Id) => doc.layers.find((l) => l.id === id)!;
  const shut = (e: { locked?: boolean; layerId: Id }) => !!e.locked || layerOf(e.layerId).locked || layerOf(e.layerId).frozen;
  const ops: Op[] = [];
  let now = doc;
  const step = (more: Op[]) => {
    ops.push(...more);
    now = after(now, { label: "", ops: more });
  };
  const changed = [...plan.now].filter(([t, room]) => JSON.stringify(room) !== JSON.stringify(t.room));
  if (changed.some(([t]) => shut(t))) fail("The finishes are kept in the names of the rooms, and some of these are locked. Unlock them, or their layer, first.");
  step(changed.map(([t, room]): Op => ({ op: "replace", before: t, after: { ...t, room, text: roomLabel(room, room.area, doc.units) } })));

  const there = roomSchedulesOf(doc);
  const byHand = doc.entities.filter((e) => e.kind === "text" && !!e.table?.rooms && !e.bufferOf && tableOf(doc, e) === "changed").length;
  if (there.some((t) => t.members.some(shut))) fail("The schedule is locked, or on a locked layer. Unlock it first.");
  const tables: RoomSchedulePatch["tables"] = [];
  for (const t of there) {
    if (!plan.rows.length) {
      const ids = new Set(t.members.map((e) => e.id));
      step(now.entities.flatMap((entity, index) => (ids.has(entity.id) ? [{ op: "remove" as const, entity, index }] : [])).reverse());
      continue;
    }
    const spec = roomTable(plan.rows, doc.units, t.spec);
    if (JSON.stringify(spec) !== JSON.stringify(t.spec)) step(redrawTable(now, t, spec, look.newId).patch.ops);
    tables.push({ group: t.carrier.groups!.at(-1)!, box: boxAt(spec, t.at, layerOf(t.carrier.layerId).scale || 1) });
  }
  let offSheet = false;
  if (!there.length && plan.rows.length) {
    const k = look.layer.scale || 1;
    const made = placeSchedules(now, ctx, [{ spec: roomTable(plan.rows, doc.units) }], k, look.at);
    offSheet = made.offSheet;
    for (const m of made.placed) {
      const group = look.newId();
      const from = now.entities.length;
      step(tableShapes(m.spec, m.at, { newId: look.newId, layerId: look.layer.id, k, groups: [group], tags: ["room finish schedule"] }).map((entity, i): Op => ({ op: "add", entity, index: from + i })));
      tables.push({ group, box: m.box });
    }
  }
  return { ops, plan, tables, offSheet, byHand };
}

/** What no longer agrees with the plan, in words. */
export function roomScheduleProblems(doc: CadDocument, ctx?: PrimContext): { ids: Id[]; message: string }[] {
  const tables = roomSchedulesOf(doc);
  if (!tables.length) return [];
  const { rows } = planRooms(doc, ctx);
  return tables.flatMap((t) => (JSON.stringify(roomTable(rows, doc.units, t.spec).rows) === JSON.stringify(t.spec.rows) ? [] : [{ ids: t.members.map((e) => e.id), message: "The room finish schedule no longer agrees with the rooms. Run draw.roomSchedule again." }]));
}

/** What the person should know or look at, in words. */
export function roomScheduleNotes(r: RoomSchedulePatch, usual: boolean): string[] {
  const { rows } = r.plan;
  const some = (list: string[]) => (list.length > 12 ? `${list.slice(0, 12).join(", ")} and ${list.length - 12} more` : list.join(", "));
  const call = (x: RoomRow) => (x.number ? `${x.number} ${x.name}` : x.name);
  const empty = rows.filter((x) => FINISH_WORDS.some((k) => k !== "remarks" && !x[k]));
  const low = rows.filter((x) => x.height === undefined);
  const twice = [...new Set(rows.map((x) => x.name))].filter((n) => rows.filter((x) => x.name === n).length > 1);
  return [
    ...(usual ? ["Finishes that were not given are usual ones for a house, a proposal to choose from."] : []),
    ...(empty.length ? [`Not all finishes are known for ${some(empty.map(call))}. A floor plan doesn't show them, so their places are empty.`] : []),
    ...(low.length ? [`No ceiling height is known for ${some(low.map(call))}.`] : []),
    ...(r.plan.fromRoof ? ["Ceiling heights that were not given come from the height of the walls in the roof plan."] : []),
    ...(twice.length && !r.plan.numbered ? [`More than one room is called ${some(twice)}. Number the rooms to tell them apart.`] : []),
    ...(r.offSheet ? ["The schedule had no room on the sheet, so it stands beside the drawing. Use larger paper, or show it in a layout of its own."] : []),
    ...(r.byHand ? ["A room finish schedule was changed by hand (things added to or removed from the group), so it was left as it is. Delete it to get a new one."] : []),
  ];
}
