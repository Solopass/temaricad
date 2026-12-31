// Door and window numbers on a floor plan, and the schedules that list them. The usual way of house plans: every door
// has a number of its own in a circle, and windows of one kind share a letter in a hexagon, without I and O, which read
// as 1 and 0. The numbers are kept in the walls, so they stay the same when the plan changes and this runs again.
import { DOOR_NUMBERS, WINDOW_NUMBERS } from "../kernel/openingTags";
import { dimGeometry, dimStyleOf, textBox } from "../kernel/dimensions";
import { isImperial } from "../kernel/panels";
import { type PrimContext, bandOffsets, entityBBox, flattenPrim, primsOf, symbolInOpening, textCorners, toPrims, transformPrim } from "../kernel/prims";
import { pointInRings } from "../kernel/regionOps";
import { layoutTable } from "../kernel/table";
import { textWidth } from "../kernel/textMetrics";
import { multiply } from "../kernel/transform";
import type { BBox, CadDocument, Entity, Id, Layer, TableSpec, WallEntity, WallOpening } from "../kernel/types";
import { formatLength } from "../kernel/units";
import { type Vec2, add, dist, dot, normalize, perp, scale, sub } from "../kernel/vec";
import { solveWalls } from "../kernel/wallSolver";
import { isWindow } from "./doorSwing";
import { around, onSheet, over, seat, takenBy } from "./fitSheet";
import type { Op } from "./ops";
import { planWalls } from "./planDims";
import { isRoomTag, roomRings, walledRings } from "./roomTags";
import { after } from "./sheetIndex";
import { normalizeSheet } from "./sheetModel";
import { findSymbol } from "./symbolParts";
import { type FoundTable, redrawTable, tableOf, tableShapes } from "./tables";

/** Paper mm: height of the numbers, radius of the circle (1/4" across) and of the hexagon, and the room around them. */
const LETTERS = 2.4;
const ROUND = 3.2;
const HEXAGON = 3.6;
const CLEAR = 0.5;
/** From a wall to a number beside it, paper mm. */
const OFF = 1.2;
/** The free strip where the first dimensions of a floor plan start, paper mm (see planDims). */
const DIM_LINE = 12;
/** What the dimensions around a floor plan take, paper mm. */
const DIMS = 35;
/** Between the drawing and a schedule, and between two schedules, paper mm. */
const APART = 10;
/** How far past a wall's face to look for the room there, mm. */
const PROBE = 5;
/** Arcs smaller than this are knobs, mm. */
const LEAF = 300;
/** Without I and O. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";

export type OpeningKind = "door" | "window";
export type DoorNumbers = "each" | "type" | "room";

/** The usual heights, offered but never assumed: 6'-8" or 2100 mm doors, 4'-0" or 1200 mm windows with their top level with the doors. */
export const usualHeights = (units: CadDocument["units"]) => (isImperial(units) ? { door: 2032, window: 1219.2, sill: 812.8 } : { door: 2100, window: 1200, sill: 900 });

export const openSchedule = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "schedule.open" }));

export interface ScheduledOpening {
  wall: WallEntity;
  o: WallOpening;
  kind: OpeningKind;
  /** The middle of the opening, and unit vectors along the wall and across it. */
  mid: Vec2;
  along: Vec2;
  across: Vec2;
  /** Which side of the wall is outdoors, along `across`. 0: neither, or both. */
  outside: 1 | -1 | 0;
  /** The rooms on both sides. Empty when no room has a name. */
  location: string;
  /** The room it counts with when doors are numbered by room. Two rooms of one name have two keys. */
  room: { key: string; name: string };
  hand: string;
  type: string;
  /** Where a single door hangs, and to which side of the wall it opens. */
  leaf?: { hinge: Vec2; to: Vec2 };
}
export interface ScheduleRow {
  mark: string;
  count: number;
  width: number;
  height?: number;
  sill?: number;
  type: string;
  hand: string;
  location: string;
  roughOpening: string;
  hardware: string;
  remarks: string;
}

/** Change to what the schedule says. One of `mark` (all openings with it) and `at` (the nearest one to this point). */
export interface ScheduleChange {
  mark?: string;
  at?: Vec2;
  newMark?: string;
  height?: number | null;
  sill?: number | null;
  type?: string | null;
  roughOpening?: string | null;
  hardware?: string | null;
  remarks?: string | null;
}
export interface ScheduleOptions {
  doors?: DoorNumbers;
  /** For those that have none yet. */
  doorHeight?: number;
  windowHeight?: number;
  windowSill?: number;
  renumber?: boolean;
  set?: ScheduleChange[];
}

const fail = (message: string): never => {
  throw new Error(message);
};

/** What the type column says of the program's own doors and windows. */
const BUILTIN_TYPES: Record<Id, string> = {
  "builtin:door-single": "SWING",
  "builtin:door-double": "DOUBLE SWING",
  "builtin:door-sliding": "SLIDING",
  "builtin:door-pocket": "POCKET",
  "builtin:door-bifold": "BIFOLD",
  "builtin:door-garage": "OVERHEAD",
  "builtin:window": "",
};

/** The doors and windows of all walls that show. Openings without a symbol are plain gaps, and not listed. */
export function openingsIn(doc: CadDocument, ctx?: PrimContext): { list: ScheduledOpening[]; plain: number; roomNames: string[] } {
  const walls = planWalls(doc);
  const known = new Map<Id, Id | undefined>();
  const symbol = (id: Id | undefined) => {
    if (id === undefined) return undefined;
    if (!known.has(id)) known.set(id, findSymbol(doc, id)?.id);
    return known.get(id);
  };
  const all = walls.flatMap((wall) => (wall.openings ?? []).map((o) => ({ wall, o })));
  const shown = all.filter(({ o }) => symbol(o.symbolId));
  if (!shown.length) return { list: [], plain: all.length, roomNames: [] };
  const rooms = doc.entities.flatMap((e) => {
    const rings = isRoomTag(e) && !e.bufferOf ? roomRings(e.room.seed, doc, ctx) : null;
    return rings && isRoomTag(e) ? [{ name: e.room.name.replace(/\s+/g, " ").toUpperCase(), seed: e.room.seed, rings }] : [];
  });
  /** The names of the room there, "" for one without a name, null for outdoors, and which room that is. */
  const roomAt = (p: Vec2): { name: string; key: string } | null => {
    const there = rooms.flatMap((r, i) => (pointInRings(p, r.rings) ? [{ name: r.name, i }] : []));
    if (there.length) return { name: [...new Set(there.map((r) => r.name))].join(" / "), key: there.map((r) => r.i).join("+") };
    // So is a porch without a name: only walls make a room.
    const rings = walledRings(p, doc, ctx);
    // A frame drawn round the whole plan doesn't make a room of the garden.
    return !rings || rooms.some((r) => pointInRings(r.seed, [rings[0]])) ? null : { name: "", key: `walls ${Math.round(Math.min(...rings[0].map((q) => q.x)))} ${Math.round(Math.min(...rings[0].map((q) => q.y)))}` };
  };
  const symbols = new Map(doc.symbols.map((s) => [s.id, s]));
  const list = shown.map(({ wall, o }): ScheduledOpening => {
    const along = normalize(sub(wall.b, wall.a));
    const across = perp(along);
    const [lo, hi] = bandOffsets(wall.thickness, wall.justify);
    const at = (off: number) => add(add(wall.a, scale(along, o.at)), scale(across, off));
    const [right, left] = [roomAt(at(lo - PROBE)), roomAt(at(hi + PROBE))];
    // A porch or a patio with a name is a place to list, but it is outdoors all the same.
    const open = (off: number, there: unknown) => there === null || !walledRings(at(off), doc, ctx);
    const [outRight, outLeft] = [open(lo - PROBE, right), open(hi + PROBE, left)];
    const outside = outRight === outLeft ? 0 : outLeft ? 1 : -1;
    const kind = isWindow(doc, o.symbolId) ? "window" : "door";
    const def = findSymbol(doc, o.symbolId!)!;
    const mid = at((lo + hi) / 2);
    let leaf: ScheduledOpening["leaf"];
    let leaves = 0;
    const frame = kind === "door" ? solveWalls([{ ...wall, openings: [o] }]).get(wall.id)?.frames[0] : undefined;
    let hand = "";
    if (frame) {
      const M = multiply(frame.T, symbolInOpening(def, o.width));
      const prims = def.entities.flatMap((e) => toPrims(e, { symbols }, 1)).map((p) => transformPrim(p, M));
      const arcs = prims.flatMap((p) => (p.t === "arc" && p.r >= LEAF && p.sweep <= Math.PI + 1e-6 ? [p] : []));
      leaves = arcs.length;
      if (leaves === 1) {
        const pts = flattenPrim(arcs[0], 2).pts;
        const to = dot(sub(pts[Math.floor(pts.length / 2)], mid), across) < 0 ? scale(across, -1) : across;
        leaf = { hinge: arcs[0].c, to };
      } else if (leaves === 2) {
        const pts = flattenPrim(arcs[0], 2).pts;
        const to = dot(sub(pts[Math.floor(pts.length / 2)], mid), across) < 0 ? scale(across, -1) : across;
        const reverse = outside !== 0 && dot(to, across) * outside > 0;
        hand = reverse ? "LHR/RHR" : "LH/RH";
      } else if (def.id === "builtin:door-pocket") {
        // Compute which side the pocket extends toward when viewed from outside (or from the +across side for interior doors).
        const xs = prims.flatMap((p) => (p.t === "seg" ? [dot(sub(p.a, mid), along), dot(sub(p.b, mid), along)] : []));
        if (xs.length) {
          const pocketDir = (Math.min(...xs) + Math.max(...xs)) / 2;
          const look = outside > 0 ? scale(across, -1) : across;
          const rightSide = { x: look.y, y: -look.x };
          const sideSign = pocketDir * dot(along, rightSide);
          hand = sideSign > 0 ? "PKT R" : "PKT L";
        }
      }
    }
    // Seen from outside, or from the side an inside door is pushed: hinges at the left make a left hand door. One that
    // opens towards somebody outside is a "reverse".
    if (leaf) {
      const reverse = outside !== 0 && dot(leaf.to, across) * outside > 0;
      const look = reverse ? scale(leaf.to, -1) : leaf.to;
      hand = `${dot(sub(leaf.hinge, mid), { x: look.y, y: -look.x }) > 0 ? "RH" : "LH"}${reverse ? "R" : ""}`;
    }
    const builtin = BUILTIN_TYPES[def.id] ?? def.name.toUpperCase();
    const both = outside > 0 ? [right, left] : [left, right];
    const own = both.find((r) => r?.name) ?? both.find((r) => r);
    const room = own ? { key: own.key, name: own.name.split(" / ")[0] } : { key: "", name: "" };
    const sides = both.map((r) => r?.name ?? null);
    const location = !rooms.length ? "" : (kind === "window" && outside ? sides.filter((n) => n !== null) : sides).map((n) => (n === null ? "EXTERIOR" : n || "UNNAMED")).join(" / ");
    return { wall, o, kind, mid, along, across, outside, location, room, hand, type: o.type ?? builtin, ...(leaf ? { leaf } : {}) };
  });
  return { list, plain: all.length - shown.length, roomNames: rooms.map((r) => r.name) };
}

const letters = (n: number): string => (n < ALPHABET.length ? ALPHABET[n] : letters(Math.floor(n / ALPHABET.length) - 1) + ALPHABET[n % ALPHABET.length]);
/** Counts letters as `letters` does; -1 for a mark of another kind. */
const letterNumber = (mark: string) => ([...mark].every((c) => ALPHABET.includes(c)) && mark.length < 3 ? [...mark].reduce((n, c) => (n + 1) * ALPHABET.length + ALPHABET.indexOf(c), -1) : -1);

type Marks = Map<ScheduledOpening, WallOpening>;
const near = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? a === b : Math.abs(a - b) < 0.5);
/** Two openings that can share a row. */
const alike = (a: ScheduledOpening, p: WallOpening, b: ScheduledOpening, q: WallOpening) =>
  near(p.width, q.width) && near(p.height, q.height) && near(p.sill, q.sill) && (p.type ?? a.type) === (q.type ?? b.type) && (p.roughOpening ?? "") === (q.roughOpening ?? "") && (p.hardware ?? "") === (q.hardware ?? "") && (p.remarks ?? "") === (q.remarks ?? "") && (a.kind === "window" || a.hand === b.hand);

/** The order that new numbers go in: outside doors first, from the front (the foot of the plan), then from the top, left to right. */
function inOrder(list: ScheduledOpening[]): ScheduledOpening[] {
  const outer = (s: ScheduledOpening) => s.kind === "door" && s.outside !== 0;
  const row = (s: ScheduledOpening) => Math.round(s.mid.y / 1500);
  return [...list].sort((a, b) => Number(outer(b)) - Number(outer(a)) || (outer(a) ? row(a) - row(b) : row(b) - row(a)) || a.mid.x - b.mid.x);
}

function numberByRoom(list: ScheduledOpening[], now: Marks, roomNames: string[]) {
  const used = new Set<string>();
  const roomNum = new Map<string, string>();
  const roomCount = new Map<string, number>();
  const numberIn = (name: string) => /\b(\d{2,4})\b/.exec(name)?.[1];
  // A number that is part of a room's name is that room's, also when it has no door yet.
  const named = new Set(roomNames.flatMap((r) => numberIn(r) ?? []));
  let nextRoom = 101;
  // Pre-seed room numbers from existing marks so newly added doors join their room (e.g. 101B).
  const ordered = inOrder(list);
  const waiting: ScheduledOpening[] = [];
  for (const s of ordered) {
    const mark = now.get(s)!.mark;
    if (mark && !used.has(mark)) {
      used.add(mark);
      const m = /^(\d{2,4})[A-Z]+$/i.exec(mark);
      if (m) {
        if (!roomNum.has(s.room.key)) roomNum.set(s.room.key, m[1]);
        const n = Number(m[1]);
        if (n >= nextRoom) nextRoom = n + 1;
      }
    } else waiting.push(s);
  }
  const numOf = ({ key, name }: ScheduledOpening["room"]) => {
    const had = roomNum.get(key);
    if (had) return had;
    let num = numberIn(name);
    if (!num) {
      while (named.has(String(nextRoom))) nextRoom++;
      num = String(nextRoom++);
    }
    roomNum.set(key, num);
    return num;
  };
  for (const s of waiting) {
    const base = numOf(s.room);
    let k = roomCount.get(base) ?? 0;
    while (used.has(`${base}${letters(k)}`)) k++;
    const nextMark = `${base}${letters(k)}`;
    roomCount.set(base, k + 1);
    used.add(nextMark);
    now.set(s, { ...now.get(s)!, mark: nextMark });
  }
}

function numberEach(list: ScheduledOpening[], now: Marks) {
  const used = new Set<string>();
  const waiting = list.filter((s) => {
    const mark = now.get(s)!.mark;
    // A copied wall brings its numbers along: the first one keeps them.
    if (!mark || used.has(mark)) return true;
    used.add(mark);
    return false;
  });
  let next = Math.max(0, ...[...used].map((m) => (/^\d+$/.test(m) ? Number(m) : 0)));
  for (const s of inOrder(waiting)) now.set(s, { ...now.get(s)!, mark: String(++next) });
}

function numberKinds(list: ScheduledOpening[], now: Marks, name: (n: number) => string, numberOf: (mark: string) => number) {
  /** What stands for each mark. */
  const kinds = new Map<string, ScheduledOpening>();
  const waiting: ScheduledOpening[] = [];
  const marked = new Map<string, ScheduledOpening[]>();
  for (const s of list) {
    const mark = now.get(s)!.mark;
    if (mark) marked.set(mark, [...(marked.get(mark) ?? []), s]);
    else waiting.push(s);
  }
  for (const [mark, same] of marked) {
    // One of them was changed: most keep the mark, the others get another.
    const groups: ScheduledOpening[][] = [];
    for (const s of same) {
      const g = groups.find((x) => alike(x[0], now.get(x[0])!, s, now.get(s)!));
      if (g) g.push(s);
      else groups.push([s]);
    }
    const most = groups.reduce((a, b) => (b.length > a.length ? b : a));
    kinds.set(mark, most[0]);
    waiting.push(...same.filter((s) => !most.includes(s)));
  }
  let next = Math.max(-1, ...[...kinds.keys()].map(numberOf));
  for (const s of inOrder(waiting)) {
    const o = now.get(s)!;
    const [mark, kind] = [...kinds].find(([, x]) => {
      const q = now.get(x)!;
      // A new one that doesn't say more than its width takes the rest from its kind.
      const like = o.mark ? o : { ...o, height: o.height ?? q.height, sill: o.sill ?? q.sill, type: o.type ?? q.type, roughOpening: o.roughOpening ?? q.roughOpening, hardware: o.hardware ?? q.hardware, remarks: o.remarks ?? q.remarks };
      return alike(x, q, s, like);
    }) ?? [name(++next), s];
    const q = now.get(kind)!;
    const { height, sill, type, roughOpening, hardware, remarks } = q;
    now.set(s, { ...o, ...Object.fromEntries(Object.entries({ height, sill, type, roughOpening, hardware, remarks }).filter(([, v]) => v !== undefined)), mark });
    if (!kinds.has(mark)) kinds.set(mark, s);
  }
}

function change(o: WallOpening, c: ScheduleChange): WallOpening {
  const next = { ...o } as Record<string, unknown>;
  for (const k of ["height", "sill", "type", "roughOpening", "hardware", "remarks"] as const) {
    if (c[k] === undefined) continue;
    if (c[k] === null || c[k] === "") delete next[k];
    else next[k] = c[k];
  }
  return next as unknown as WallOpening;
}

export interface OpeningPlan {
  list: ScheduledOpening[];
  /** The openings as they will be. */
  now: Marks;
  doors: ScheduleRow[];
  windows: ScheduleRow[];
  doorNumbers: DoorNumbers;
  plain: number;
}

/** Numbers every door and window and fills the rows, without changing the drawing. Throws in words when a change can't be made. */
export function planOpenings(doc: CadDocument, ctx: PrimContext | undefined, opts: ScheduleOptions = {}): OpeningPlan {
  const { list, plain, roomNames } = openingsIn(doc, ctx);
  const before: DoorNumbers = schedulesOf(doc).some((t) => t.spec.openings === "door-types")
    ? "type"
    : schedulesOf(doc).some((t) => t.spec.openings === "door-rooms")
      ? "room"
      : "each";
  const doorNumbers = opts.doors ?? before;
  const now: Marks = new Map(list.map((s) => [s, s.o]));
  // Numbers of the other way of counting doors would mean something else now.
  for (const [s, { mark: _old, ...o }] of [...now]) if (opts.renumber || (s.kind === "door" && doorNumbers !== before)) now.set(s, o);
  for (const c of opts.set ?? []) {
    if (!c.at) continue;
    const at = c.at;
    const s = [...list].sort((a, b) => dist(a.mid, at) - dist(b.mid, at))[0];
    if (!s || dist(s.mid, at) > s.o.width / 2 + s.wall.thickness + 300) fail(`There is no door or window at (${Math.round(at.x)}, ${Math.round(at.y)}).`);
    now.set(s, change(now.get(s)!, c));
  }
  const [doors, windows] = (["door", "window"] as const).map((k) => list.filter((s) => s.kind === k));
  if (doorNumbers === "each") numberEach(doors, now);
  else if (doorNumbers === "room") numberByRoom(doors, now, roomNames);
  else numberKinds(doors, now, (n) => String(n + 1), (m) => (/^\d+$/.test(m) ? Number(m) - 1 : -1));
  numberKinds(windows, now, letters, letterNumber);
  // After the numbers, so that a new window first takes the height of its kind.
  for (const [s, o] of [...now]) {
    const [height, sill] = s.kind === "door" ? [opts.doorHeight] : [opts.windowHeight, opts.windowSill];
    now.set(s, { ...o, ...(o.height === undefined && height ? { height } : {}), ...(o.sill === undefined && sill !== undefined ? { sill } : {}) });
  }

  const same = (a: string, b: string | undefined) => a.trim().toUpperCase() === b?.toUpperCase();
  const holders = (mark: string) => list.filter((s) => same(mark, now.get(s)!.mark));
  // Found first, so that two marks can change places.
  const found = (opts.set ?? []).filter((c) => c.at ? c.newMark !== undefined : true).map((c) => {
    const at = c.at;
    const who = at ? [[...list].sort((a, b) => dist(a.mid, at) - dist(b.mid, at))[0]] : holders(c.mark ?? "");
    if (!who.length) fail(`No door or window has the number ${JSON.stringify(c.mark)}. There are ${[...new Set(list.map((s) => now.get(s)!.mark!))].sort(byMark).slice(0, 60).join(", ") || "none"}.`);
    if (new Set(who.map((s) => s.kind)).size > 1) fail(`${JSON.stringify(c.mark)} is a door and a window. Give "at", a point on the one that is meant.`);
    return { c, who };
  });
  for (const { c, who } of found) for (const s of who) now.set(s, { ...(c.at ? now.get(s)! : change(now.get(s)!, c)), ...(c.newMark === undefined ? {} : { mark: c.newMark.trim() }) });
  for (const { c } of found) {
    if (c.newMark === undefined) continue;
    const all = holders(c.newMark);
    const [first] = all;
    if (new Set(all.map((s) => s.kind)).size > 1 || (first.kind === "door" && doorNumbers !== "type" && all.length > 1)) fail(`The number ${JSON.stringify(c.newMark.trim())} is taken. Every door needs one of its own.`);
    if (all.some((s) => !alike(first, now.get(first)!, s, now.get(s)!))) fail(`${JSON.stringify(c.newMark.trim())} is another kind: its size, type or remarks differ. Give it a number that is free.`);
  }
  return { list, now, doors: rowsOf(doors, now), windows: rowsOf(windows, now), doorNumbers, plain };
}

const byMark = (a: string, b: string) => a.length - b.length && /^[A-Z]+$/.test(a + b) ? a.length - b.length : a.localeCompare(b, "en", { numeric: true });

function rowsOf(list: ScheduledOpening[], now: Marks): ScheduleRow[] {
  const rows = new Map<string, ScheduledOpening[]>();
  for (const s of list) rows.set(now.get(s)!.mark!, [...(rows.get(now.get(s)!.mark!) ?? []), s]);
  return [...rows].sort(([a], [b]) => byMark(a, b)).map(([mark, all]) => {
    const [s] = all;
    const o = now.get(s)!;
    return { mark, count: all.length, width: o.width, height: o.height, sill: o.sill, type: o.type ?? s.type, hand: s.hand, location: [...new Set(all.map((x) => x.location))].join(", "), roughOpening: o.roughOpening ?? "", hardware: o.hardware ?? "", remarks: o.remarks ?? "" };
  });
}

/** Feet and inches, or whole millimetres, whatever smaller unit the drawing counts in. */
export const openingSize = (mm: number | undefined, units: CadDocument["units"]) => (mm === undefined ? "" : isImperial(units) ? formatLength(mm, "architectural") : String(Math.round(mm)));

export interface ScheduleColumn<R> {
  head: string;
  cell(r: R): string;
  align: "left" | "center" | "right";
  /** Also when there is nothing in it. */
  always?: boolean;
  /** Longest line, in thirds of a mm of letters 3 mm high; longer words wrap. */
  width?: number;
}
/** A schedule from its columns, in the look of the one that is there. */
export function columnTable<R>(rows: R[], columns: ScheduleColumn<R>[], made: Pick<TableSpec, "title" | "openings" | "rooms">, look?: TableSpec): TableSpec {
  const used = columns.filter((c) => c.always || rows.some((r) => c.cell(r)));
  const table = [used.map((c) => c.head), ...rows.map((r) => used.map((c) => c.cell(r)))];
  const height = look?.height ?? 3;
  // Long words wrap instead of making the table as wide as they are.
  const widths = used.map((c, i) => (c.width && Math.max(...table.map((r) => textWidth(r[i], height))) > (c.width * height) / 3 - 1.2 * height ? (c.width * height) / 3 : 0));
  const auto = { align: used.map((c) => c.align), ...(widths.some((w) => w) ? { widths } : {}) };
  if (!look) return { rows: table, height, lines: "grid", header: true, ...made, ...auto };
  // A look given by hand stays as long as the columns are the same ones.
  const { widths: _w, align: _a, ...rest } = look;
  const { title: _title, ...kind } = made;
  const fits = look.rows[0].join() === table[0].join();
  return { ...rest, rows: table, ...kind, ...(fits ? { ...(look.widths ? { widths: look.widths } : {}), ...(look.align ? { align: look.align } : {}) } : auto) };
}

/** The table: heights always have a column, to be filled in, the others only when there is something to say. */
export function scheduleTable(rows: ScheduleRow[], kind: NonNullable<TableSpec["openings"]>, units: CadDocument["units"], look?: TableSpec): TableSpec {
  const unit = isImperial(units) ? "" : " (MM)";
  const size = (v: number | undefined) => openingSize(v, units);
  const each = kind === "door" || kind === "door-rooms";
  const columns: ScheduleColumn<ScheduleRow>[] = [
    { head: "MARK", cell: (r) => r.mark, align: "center", always: true },
    ...(each ? [{ head: "LOCATION", cell: (r: ScheduleRow) => r.location, align: "left" as const, width: 55 }] : [{ head: "QTY", cell: (r: ScheduleRow) => String(r.count), align: "center" as const, always: true }]),
    { head: `WIDTH${unit}`, cell: (r) => size(r.width), align: "right", always: true },
    { head: `HEIGHT${unit}`, cell: (r) => size(r.height), align: "right", always: true },
    ...(kind === "window" ? [{ head: `SILL HEIGHT${unit}`, cell: (r: ScheduleRow) => size(r.sill), align: "right" as const }] : [{ head: "HAND", cell: (r: ScheduleRow) => r.hand, align: "center" as const }]),
    { head: "TYPE", cell: (r) => r.type, align: "left", width: 40 },
    { head: "ROUGH OPENING", cell: (r) => r.roughOpening, align: "left", width: 40 },
    { head: "HARDWARE", cell: (r) => r.hardware, align: "left", width: 45 },
    { head: "REMARKS", cell: (r) => r.remarks, align: "left", width: 60 },
  ];
  return columnTable(rows, columns, { title: kind === "window" ? "WINDOW SCHEDULE" : "DOOR SCHEDULE", openings: kind }, look);
}

/** The schedules in the drawing. Ones changed by hand are left out. */
export function schedulesOf(doc: CadDocument): FoundTable[] {
  return doc.entities.flatMap((e) => {
    const t = e.kind === "text" && e.table?.openings && !e.bufferOf ? tableOf(doc, e) : null;
    return t && t !== "changed" ? [t] : [];
  });
}

interface Tag {
  group: Id;
  kind: OpeningKind;
  mark: string;
  at: Vec2;
  /** Radius of its outline, mm. */
  r: number;
  members: Entity[];
}
/** The numbers on the plan. What is left of one that was taken apart counts as a number without a mark. */
function tagsOf(doc: CadDocument): Tag[] {
  const groups = new Map<Id, Entity[]>();
  for (const e of doc.entities) if (!e.bufferOf && e.tags?.some((t) => t === DOOR_NUMBERS || t === WINDOW_NUMBERS)) groups.set(e.groups?.at(-1) ?? e.id, [...(groups.get(e.groups?.at(-1) ?? e.id) ?? []), e]);
  return [...groups].map(([group, members]): Tag => {
    const found = members.find((e) => e.kind === "circle" || e.kind === "polygon" || e.kind === "polyline");
    // A hexagon comes back from a DXF as a closed polyline.
    const outline = found?.kind === "polyline" ? { kind: "polygon" as const, points: found.points } : found;
    const text = members.find((e) => e.kind === "text");
    const c = outline?.kind === "circle" ? { at: outline.center, r: outline.r } : outline?.kind === "polygon" ? { at: scale(outline.points.reduce(add), 1 / outline.points.length), r: dist(outline.points[0], scale(outline.points.reduce(add), 1 / outline.points.length)) } : { at: { x: 0, y: 0 }, r: 0 };
    return { group, members, kind: members[0].tags!.includes(DOOR_NUMBERS) ? "door" : "window", mark: members.length === 2 && outline && text?.kind === "text" ? text.text : "", ...c };
  });
}

/** Paper mm. A long mark gets a larger outline. */
const radiusOf = (mark: string, kind: OpeningKind) => Math.max(kind === "door" ? ROUND : HEXAGON, textWidth(mark, LETTERS) / 2 + (kind === "door" ? 1 : 1.6));

function tagShapes(kind: OpeningKind, mark: string, at: Vec2, look: { newId(): Id; layerId: Id; k: number }): Entity[] {
  const r = radiusOf(mark, kind) * look.k;
  const base = () => ({ id: look.newId(), layerId: look.layerId, groups: [group], tags: [kind === "door" ? DOOR_NUMBERS : WINDOW_NUMBERS] });
  const group = look.newId();
  const outline: Entity = kind === "door" ? { ...base(), kind: "circle", center: at, r } : { ...base(), kind: "polygon", points: Array.from({ length: 6 }, (_, i) => ({ x: at.x + r * Math.cos((i * Math.PI) / 3), y: at.y + r * Math.sin((i * Math.PI) / 3) })) };
  // Capitals are 0.72 of the letter height.
  return [outline, { ...base(), kind: "text", position: { x: at.x, y: at.y - 0.36 * LETTERS * look.k }, text: mark, height: LETTERS, rotation: 0, align: "center" }];
}

export interface Segment {
  a: Vec2;
  b: Vec2;
  box: BBox;
  wall: boolean;
}
const toSegment = (a: Vec2, b: Vec2, wall = false): Segment => ({ a, b, wall, box: { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) } });
const ringOf = (pts: Vec2[]) => pts.map((p, i) => toSegment(p, pts[(i + 1) % pts.length]));
function away(p: Vec2, s: Segment): number {
  const d = sub(s.b, s.a);
  const t = Math.max(0, Math.min(1, dot(sub(p, s.a), d) / (dot(d, d) || 1)));
  return dist(p, add(s.a, scale(d, t)));
}
const side = (a: Vec2, b: Vec2, p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
const cuts = (p: Vec2, q: Vec2, s: Segment) => side(p, q, s.a) * side(p, q, s.b) < 0 && side(s.a, s.b, p) * side(s.a, s.b, q) < 0;

/** Lines and words that a number has to stay clear of. `wall`: a face of a wall, not its doors and windows. */
export function linesOf(doc: CadDocument, ctx: PrimContext | undefined, without: Set<Id>): Segment[] {
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  return doc.entities.flatMap((e): Segment[] => {
    const layer = layers.get(e.layerId);
    if (without.has(e.id) || e.bufferOf || e.kind === "guide" || !layer?.visible || layer.frozen) return [];
    if (e.kind === "text") return e.text.trim() ? ringOf(textCorners(e, ctx)) : [];
    const words = e.kind === "dimension" ? dimGeometry(e, layer.scale || 1, dimStyleOf(doc), doc.units).text : undefined;
    // The doors and windows of a wall come after its faces, and are no wall.
    const faces = e.kind === "wall" ? (ctx?.wallPrims?.get(e.id)?.prims.length ?? Infinity) : 0;
    return [
      ...primsOf(e, ctx).flatMap((p, n) => { const { pts } = flattenPrim(p, 5); return pts.slice(1).map((q, i) => toSegment(pts[i], q, n < faces)); }),
      ...(words ? ringOf(textBox(words)) : []),
    ];
  });
}

/** The clear place nearest to where one looks for the number: in the swing of a door, outside beside a window. */
function placeFor(s: ScheduledOpening, r: number, k: number, lines: Segment[], imperial: boolean): { at: Vec2; hits: number; cost(at: Vec2): number } {
  const half = s.wall.thickness / 2;
  const first = half + OFF * k + r;
  const put = (u: number, v: number) => add(s.mid, add(scale(s.along, u), scale(s.across, v)));
  const out = s.outside || 1;
  // The first dimension line runs out from the middle of an opening in feet and inches, and from its edges in metric.
  const later = s.outside === 0 ? [] : (imperial ? [0] : [-s.o.width / 2, s.o.width / 2]).map((u) => toSegment(put(u, out * half), put(u, out * (half + DIM_LINE * k))));
  const beside = imperial ? r + (CLEAR + 0.3) * k : 0;
  let best: Vec2;
  if (s.leaf) {
    const into = normalize(sub(s.mid, s.leaf.hinge));
    best = add(s.leaf.hinge, add(scale(into, dot(into, into) ? s.o.width * 0.42 : 0), scale(s.leaf.to, Math.max(s.o.width * 0.42, first))));
  } else best = put(s.kind === "window" ? beside : 0, (s.kind === "window" ? out : -out) * first);
  const reach = s.o.width / 2 + first + 8 * r;
  const close = [...lines, ...later].filter((l) => l.box.minX < s.mid.x + reach && l.box.maxX > s.mid.x - reach && l.box.minY < s.mid.y + reach && l.box.maxY > s.mid.y - reach);
  const cost = (at: Vec2) => {
    let hits = 0;
    const from = add(s.mid, scale(s.across, (dot(sub(at, s.mid), s.across) < 0 ? -1 : 1) * (half + 1)));
    for (const l of close) {
      if (away(at, l) < r + CLEAR * k) hits++;
      // Behind another wall it would belong to the next room.
      if (l.wall && cuts(from, at, l)) hits += 5;
    }
    return hits;
  };
  let found = { at: best, hits: cost(best), far: 0 };
  if (found.hits) {
    const wide = s.o.width / 2 + r;
    const steps = Math.ceil(Math.max(s.o.width * 0.6, 5 * r) / (r / 2));
    for (const way of [1, -1])
      for (let i = 0; i <= steps; i++)
        for (let u = 0; u <= wide; u += r / 2)
          for (const at of u ? [put(u, way * (first + (i * r) / 2)), put(-u, way * (first + (i * r) / 2))] : [put(0, way * (first + (i * r) / 2))]) {
            const far = dist(at, best);
            if (found.hits === 0 && far >= found.far) continue;
            const hits = cost(at);
            if (hits < found.hits || (hits === found.hits && far < found.far)) found = { at, hits, far };
          }
  }
  return { at: found.at, hits: found.hits, cost };
}

export interface SchedulePatch {
  ops: Op[];
  plan: OpeningPlan;
  tables: { kind: OpeningKind; group: Id; box: BBox }[];
  numbers: number;
  /** Numbers that lie on something, by their mark. */
  crowded: string[];
  /** The schedules had no room on the sheet. */
  offSheet: boolean;
  /** Schedules that were changed by hand, and stay as they are. */
  byHand: number;
}
export interface ScheduleLook {
  /** For what is new; what is there keeps its layer. */
  layer: Layer;
  newId(): Id;
  /** Top left corner of the first new schedule. */
  at?: Vec2;
  /** Without the tables, only the numbers on the plan. */
  tables?: boolean;
}

/** Numbers the doors and windows on the plan and draws the schedules, or brings both up to date. */
export function drawSchedule(doc: CadDocument, ctx: PrimContext | undefined, opts: ScheduleOptions, look: ScheduleLook): SchedulePatch {
  const plan = planOpenings(doc, ctx, opts);
  const imperial = isImperial(doc.units);
  const ops: Op[] = [];
  let now = doc;
  const step = (more: Op[]) => {
    ops.push(...more);
    now = after(now, { label: "", ops: more });
  };
  // The marks go into the walls.
  const byWall = new Map<WallEntity, Map<Id, WallOpening>>();
  for (const [s, o] of plan.now) if (JSON.stringify(o) !== JSON.stringify(s.o)) byWall.set(s.wall, (byWall.get(s.wall) ?? new Map()).set(o.id, o));
  const shut = new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
  if ([...byWall.keys()].some((w) => w.locked || shut.has(w.layerId))) fail("The numbers are kept in the walls, and some of these walls are locked. Unlock them, or their layer, first.");
  step([...byWall].map(([wall, changed]): Op => ({ op: "replace", before: wall, after: { ...wall, openings: wall.openings!.map((o) => changed.get(o.id) ?? o) } })));

  // Numbers that stand where they should stay, also where somebody moved them to.
  const layerOf = (id: Id) => doc.layers.find((l) => l.id === id)!;
  const old = tagsOf(doc).filter((t) => t.members.every((e) => !e.locked && !layerOf(e.layerId).locked && !layerOf(e.layerId).frozen));
  const lines = linesOf(doc, ctx, new Set(old.flatMap((t) => t.members.map((e) => e.id))));
  const kept = new Set<Tag>();
  const places = new Map<ScheduledOpening, { at: Vec2; r: number; k: number; layerId: Id }>();
  const crowded: string[] = [];
  const own = old[0] ? layerOf(old[0].members[0].layerId) : look.layer;
  const occupy = (at: Vec2, r: number) => lines.push(...ringOf(Array.from({ length: 12 }, (_, i) => ({ x: at.x + r * Math.cos((i * Math.PI) / 6), y: at.y + r * Math.sin((i * Math.PI) / 6) }))));
  const waiting: ScheduledOpening[] = [];
  for (const s of plan.list) {
    const mark = plan.now.get(s)!.mark!;
    const tag = old.find((t) => !kept.has(t) && belongs(t, s, mark, layerOf(t.members[0].layerId).scale || 1));
    const k = tag ? layerOf(tag.members[0].layerId).scale || 1 : 1;
    if (tag && placeFor(s, tag.r, k, lines, imperial).cost(tag.at) === 0) {
      kept.add(tag);
      occupy(tag.at, tag.r);
    } else waiting.push(s);
  }
  for (const s of waiting) {
    const k = own.scale || 1;
    const mark = plan.now.get(s)!.mark!;
    const r = radiusOf(mark, s.kind) * k;
    const { at, hits } = placeFor(s, r, k, lines, imperial);
    if (hits) crowded.push(mark);
    occupy(at, r);
    places.set(s, { at, r, k, layerId: own.id });
  }
  const gone = new Set(old.filter((t) => !kept.has(t)).flatMap((t) => t.members.map((e) => e.id)));
  // Taken out from the back, so that every index still holds when it is used.
  step(now.entities.flatMap((entity, index) => (gone.has(entity.id) ? [{ op: "remove" as const, entity, index }] : [])).reverse());
  const base = now.entities.length;
  step([...places].flatMap(([s, p]) => tagShapes(s.kind, plan.now.get(s)!.mark!, p.at, { newId: look.newId, layerId: p.layerId, k: p.k })).map((entity, i): Op => ({ op: "add", entity, index: base + i })));

  // The schedules.
  const wanted = ([["door", plan.doors], ["window", plan.windows]] as const).flatMap(([kind, rows]) =>
    rows.length ? [{ kind, rows, as: kind === "door" ? (plan.doorNumbers === "type" ? ("door-types" as const) : plan.doorNumbers === "room" ? ("door-rooms" as const) : ("door" as const)) : ("window" as const) }] : [],
  );
  const kindOf = (t: FoundTable): OpeningKind => (t.spec.openings === "window" ? "window" : "door");
  const there = schedulesOf(doc);
  const byHand = doc.entities.filter((e) => e.kind === "text" && !!e.table?.openings && !e.bufferOf && tableOf(doc, e) === "changed").length;
  const tables: SchedulePatch["tables"] = [];
  const free = (t: FoundTable) => t.members.every((e) => !e.locked && !layerOf(e.layerId).locked && !layerOf(e.layerId).frozen);
  let locked = 0;
  for (const t of there) {
    const w = wanted.find((x) => x.kind === kindOf(t));
    if (!free(t)) {
      locked++;
      continue;
    }
    const k = layerOf(t.carrier.layerId).scale || 1;
    if (!w) {
      // No door left: an empty schedule says nothing.
      const ids = new Set(t.members.map((e) => e.id));
      step(now.entities.flatMap((entity, index) => (ids.has(entity.id) ? [{ op: "remove" as const, entity, index }] : [])).reverse());
      continue;
    }
    const spec = scheduleTable(w.rows, w.as, doc.units, t.spec);
    // One that has grown pushes the one below it down.
    const box = boxAt(spec, t.at, k);
    const above = tables.find((o) => over(o.box, box, (APART / 2) * k) && o.box.maxY > box.maxY);
    const at = above ? { x: t.at.x, y: above.box.minY - APART * k } : t.at;
    const place = boxAt(spec, at, k);
    if (above || JSON.stringify(spec) !== JSON.stringify(t.spec)) step(redrawTable(now, { ...t, at }, spec, look.newId).patch.ops);
    tables.push({ kind: w.kind, group: t.carrier.groups!.at(-1)!, box: place });
  }
  if (locked) fail("A schedule is locked, or on a locked layer. Unlock it first.");
  const missing = look.tables === false ? [] : wanted.filter((w) => !there.some((t) => kindOf(t) === w.kind));
  let offSheet = false;
  if (missing.length) {
    const k = look.layer.scale || 1;
    const { placed, offSheet: off } = placeSchedules(now, ctx, missing.map((w) => ({ ...w, spec: scheduleTable(w.rows, w.as, doc.units) })), k, look.at);
    offSheet = off;
    for (const m of placed) {
      const group = look.newId();
      const shapes = tableShapes(m.spec, m.at, { newId: look.newId, layerId: look.layer.id, k, groups: [group], tags: [m.kind === "door" ? "door schedule" : "window schedule"] });
      const from = now.entities.length;
      step(shapes.map((entity, i): Op => ({ op: "add", entity, index: from + i })));
      tables.push({ kind: m.kind, group, box: m.box });
    }
  }
  return { ops, plan, tables, numbers: places.size + kept.size, crowded, offSheet, byHand };
}

/** What a table takes with its top left corner there. */
export const boxAt = (spec: TableSpec, at: Vec2, k: number): BBox => { const p = layoutTable(spec); return { minX: at.x, maxX: at.x + p.width * k, maxY: at.y, minY: at.y - p.height * k }; };

/** Places for new schedules: at the point given, on the sheet where there is room, or at the right of the drawing. */
export function placeSchedules<T extends { spec: TableSpec }>(doc: CadDocument, ctx: PrimContext | undefined, made: T[], k: number, at?: Vec2): { placed: (T & { at: Vec2; box: BBox })[]; offSheet: boolean } {
  const stack = (from: Vec2) => { let y = from.y; return made.map((m) => { const p = { x: from.x, y }; const box = boxAt(m.spec, p, k); y = box.minY - APART * k; return { ...m, at: p, box }; }); };
  const row = (from: Vec2) => { let x = from.x; return made.map((m) => { const p = { x, y: from.y }; const box = boxAt(m.spec, p, k); x = box.maxX + APART * k; return { ...m, at: p, box }; }); };
  if (at) return { placed: stack(at), offSheet: false };
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const taken = takenBy(doc.entities.filter((e) => !e.bufferOf && shown.has(e.layerId)), ctx);
  // The dimensions may still have to come: they go around the building.
  const wait = (doc.entities.some((e) => e.kind === "dimension") ? 0 : DIMS) * k;
  // The inside of the building is no room for a table.
  const boxes = planWalls(doc).flatMap((w) => entityBBox(w, ctx) ?? []);
  const inner = around(boxes.length ? boxes : taken);
  const walls = { minX: inner.minX - wait, minY: inner.minY - wait, maxX: inner.maxX + wait, maxY: inner.maxY + wait };
  const all = around([...taken, walls]);
  const sheet = normalizeSheet(doc.sheet);
  const fit = onSheet(doc, [inner], k, sheet) ? [stack, row].flatMap((way) => { const zero = way({ x: 0, y: 0 }); const p = seat(doc, sheet, k, [around(zero.map((z) => z.box))], [...taken, walls]); return p ? [way(p)] : []; })[0] : undefined;
  return { placed: fit ?? stack({ x: all.maxX + APART * k, y: all.maxY }), offSheet: !fit };
}

/** Does this number stand at this opening? */
function belongs(t: Tag, s: ScheduledOpening, mark: string, k: number): boolean {
  if (t.kind !== s.kind || t.mark !== mark || Math.abs(t.r / k - radiusOf(mark, s.kind)) > 0.05) return false;
  const d = sub(t.at, s.mid);
  return Math.abs(dot(d, s.along)) <= s.o.width / 2 + t.r * 1.5 && Math.abs(dot(d, s.across)) <= s.wall.thickness / 2 + Math.max(s.o.width, 8 * t.r);
}

/** What no longer agrees with the plan, in words. Nothing for a drawing without numbers and schedules. */
export function scheduleProblems(doc: CadDocument, ctx?: PrimContext): { ids: Id[]; message: string }[] {
  const tables = schedulesOf(doc);
  const tags = tagsOf(doc);
  if (!tables.length && !tags.length) return [];
  const plan = planOpenings(doc, ctx);
  const out: { ids: Id[]; message: string }[] = [];
  const scale = (e: Entity) => doc.layers.find((l) => l.id === e.layerId)?.scale || 1;
  const lost = plan.list.filter((s) => plan.now.get(s)!.mark !== s.o.mark || !tags.some((t) => belongs(t, s, s.o.mark!, scale(t.members[0]))));
  const stray = tags.filter((t) => !plan.list.some((s) => belongs(t, s, s.o.mark ?? "", scale(t.members[0]))));
  if (tags.length && lost.length + stray.length) {
    const words = [...(lost.length ? [`${lost.length} ${lost.length === 1 ? "door or window has" : "doors and windows have"} no number beside ${lost.length === 1 ? "it" : "them"}`] : []), ...(stray.length ? [`${stray.length} ${stray.length === 1 ? "number stands" : "numbers stand"} where no such door or window is`] : [])];
    out.push({ ids: [...new Set([...lost.map((s) => s.wall.id), ...stray.flatMap((t) => t.members.map((e) => e.id))])], message: `${words.join(", and ")}. Run draw.schedule again.` });
  }
  for (const t of tables) {
    const window = t.spec.openings === "window";
    const spec = scheduleTable(window ? plan.windows : plan.doors, t.spec.openings!, doc.units, t.spec);
    if (JSON.stringify(spec.rows) !== JSON.stringify(t.spec.rows)) out.push({ ids: t.members.map((e) => e.id), message: `The ${window ? "window" : "door"} schedule no longer agrees with the plan. Run draw.schedule again.` });
  }
  return out;
}

/** What the person should know or look at, in words. */
export function scheduleNotes(r: SchedulePatch): string[] {
  const missing = (rows: ScheduleRow[]) => rows.filter((x) => x.height === undefined).map((x) => x.mark);
  const [doors, windows] = [missing(r.plan.doors), missing(r.plan.windows)];
  const some = (list: string[]) => (list.length > 12 ? `${list.slice(0, 12).join(", ")} and ${list.length - 12} more` : list.join(", "));
  return [
    ...(doors.length + windows.length ? [`No height is known for ${[doors.length ? `door${doors.length === 1 ? "" : "s"} ${some(doors)}` : "", windows.length ? `window${windows.length === 1 ? "" : "s"} ${some(windows)}` : ""].filter(Boolean).join(" and ")}, since a floor plan doesn't show it. ${doors.length + windows.length === 1 ? "Its place" : "Their places"} in the schedule ${doors.length + windows.length === 1 ? "is" : "are"} empty.`] : []),
    ...(r.crowded.length ? [`There was no free place for the number${r.crowded.length === 1 ? "" : "s"} ${some(r.crowded)}. Move ${r.crowded.length === 1 ? "it" : "them"} by hand.`] : []),
    ...(r.offSheet ? ["The schedule had no room on the sheet, so it stands beside the drawing. Use larger paper, or show it in a layout of its own."] : []),
    ...(r.byHand ? [`${r.byHand === 1 ? "A schedule was" : `${r.byHand} schedules were`} changed by hand (things added to or removed from the group), so ${r.byHand === 1 ? "it was" : "they were"} left as ${r.byHand === 1 ? "it is" : "they are"}. Delete ${r.byHand === 1 ? "it" : "them"} to get a new one.`] : []),
    ...(r.plan.plain ? [`${r.plan.plain} plain opening${r.plan.plain === 1 ? "" : "s"} without a door or window ${r.plan.plain === 1 ? "is" : "are"} not listed.`] : []),
  ];
}

/**
 * What brings the numbers and schedules along after a wall or its openings changed, as draw.schedule would. Only for a
 * drawing that has a schedule. Where that can't be done, as with locked walls, nothing changes and check says so.
 */
export function refreshSchedulesOps(doc: CadDocument, ctx: PrimContext | undefined, newId: () => Id): Op[] {
  const [first] = schedulesOf(doc);
  const layer = first && doc.layers.find((l) => l.id === first.carrier.layerId);
  if (!layer) return [];
  try {
    return drawSchedule(doc, ctx, {}, { layer, newId, tables: false }).ops;
  } catch {
    return [];
  }
}
