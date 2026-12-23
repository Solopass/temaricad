// Walls for rooms given by their inside size. The space left between two rooms becomes the wall
// between them; every other side gets an outside wall whose inside face is the edge of the room.
//
// Each side of a room is cut into stretches: closed by a wall that is already there, shared with
// another room, or outside. Stretches run on over the thickness of a wall they meet at a corner, so
// they reach the walls of the next room, and stretches in one line are joined into one wall.
import { bandPrims } from "../kernel/prims";
import { booleanPolygons, ringArea } from "../kernel/regionOps";
import type { Id, WallEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";

/** A room between its wall faces: lower left corner, width and height, in mm. */
export interface RoomBox {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Side = "bottom" | "right" | "top" | "left";
export const SIDES: Side[] = ["bottom", "right", "top", "left"];

export interface PlannedWall {
  a: Vec2;
  b: Vec2;
  thickness: number;
  /** Outside walls lie on their line, so a new thickness leaves the inside of the room as it is. */
  justify: "center" | "right";
  outside: boolean;
}
/** A wall of a room: a new one (index into `walls`) or one that was there already. */
export type WallRef = { index: number } | { id: Id };

export interface RoomPlan {
  walls: PlannedWall[];
  /** The walls on each side of every room, in the order of the rooms. */
  sides: Record<Side, WallRef[]>[];
}

/** The rooms can't be built as given. The message says what to change. */
export class RoomPlanError extends Error {}

/** Two rooms closer than this share one wall. */
export const MAX_SHARED_WALL = 600;
const TOL = 1;
const r1 = (n: number) => Math.round(n * 10) / 10;

type Span = [number, number];
interface Edge {
  /** The coordinate of the room's face on this side, and the way out of the room (1 or -1). */
  at: number;
  out: 1 | -1;
  span: Span;
}
interface Stretch {
  span: Span;
  /** Thickness of what closes it. */
  gap: number;
  existing?: Id;
}
interface Piece {
  span: Span;
  line: number;
  thickness: number;
  side: Side;
  outside: boolean;
  owners: [room: number, side: Side][];
}

const flat = (s: Side) => s === "bottom" || s === "top";
const OPPOSITE: Record<Side, Side> = { bottom: "top", top: "bottom", left: "right", right: "left" };

function edge(r: RoomBox, side: Side): Edge {
  const x: Span = [r.x, r.x + r.width];
  const y: Span = [r.y, r.y + r.height];
  if (side === "bottom") return { at: y[0], out: -1, span: x };
  if (side === "top") return { at: y[1], out: 1, span: x };
  if (side === "left") return { at: x[0], out: -1, span: y };
  return { at: x[1], out: 1, span: y };
}
const overlap = (a: Span, b: Span): Span | null => {
  const s: Span = [Math.max(a[0], b[0]), Math.min(a[1], b[1])];
  return s[1] - s[0] > TOL ? s : null;
};
function without(from: Span, cuts: Span[]): Span[] {
  let left = [from];
  for (const c of cuts) left = left.flatMap(([a, b]): Span[] => [[a, Math.min(b, c[0])], [Math.max(a, c[1]), b]]);
  return left.filter(([a, b]) => b - a > TOL);
}

/** An upright or level wall as a strip: across it (its faces) and along it. */
interface Strip {
  id: Id;
  level: boolean;
  faces: Span;
  span: Span;
}
const outlineOf = (w: WallEntity): Vec2[] => {
  const [p, q] = bandPrims(w.a, w.b, w.thickness, w.justify, false, false);
  return [p.a, p.b, q.b, q.a];
};
function stripOf(w: WallEntity): Strip | null {
  const level = Math.abs(w.a.y - w.b.y) < 0.01;
  if (level === Math.abs(w.a.x - w.b.x) < 0.01) return null;
  const pts = outlineOf(w);
  const range = (k: "x" | "y"): Span => [Math.min(...pts.map((p) => p[k])), Math.max(...pts.map((p) => p[k]))];
  return { id: w.id, level, faces: range(level ? "y" : "x"), span: range(level ? "x" : "y") };
}

function checkPlace(rooms: RoomBox[], existing: WallEntity[]) {
  rooms.forEach((r, i) => {
    for (const o of rooms.slice(0, i)) {
      const gx = Math.max(r.x - (o.x + o.width), o.x - (r.x + r.width));
      const gy = Math.max(r.y - (o.y + o.height), o.y - (r.y + r.height));
      if (gx < -TOL && gy < -TOL) throw new RoomPlanError(`${r.name} overlaps ${o.name}. x, y, width and height are the inside of a room: move or shrink one of them.`);
      const gap = Math.max(gx, gy);
      if (gap < TOL && Math.min(gx, gy) < -TOL)
        throw new RoomPlanError(`There is no space for a wall between ${o.name} and ${r.name}. x, y, width and height are the inside of a room, so leave the wall's thickness between two rooms: for a 100 mm wall, move ${r.name} 100 mm away from ${o.name}.`);
    }
    const inside = [{ x: r.x + TOL, y: r.y + TOL }, { x: r.x + r.width - TOL, y: r.y + TOL }, { x: r.x + r.width - TOL, y: r.y + r.height - TOL }, { x: r.x + TOL, y: r.y + r.height - TOL }];
    for (const w of existing) {
      const ring = outlineOf(w);
      const hit = booleanPolygons([inside], [ringArea(ring) < 0 ? ring.reverse() : ring], "intersect");
      if (!hit.length) continue;
      const s = stripOf(w);
      const where = s ? `, whose faces are at ${s.level ? "y" : "x"} = ${r1(s.faces[0])} and ${r1(s.faces[1])}` : "";
      throw new RoomPlanError(`Wall ${w.id}${where}, runs through the inside of ${r.name}. Start or end the room at the wall's face to use that wall.`);
    }
  });
}

/** What closes each side of a room: walls already there and walls shared with the other new rooms. */
function closed(rooms: RoomBox[], i: number, side: Side, strips: Strip[], thickness: number): Stretch[] {
  const e = edge(rooms[i], side);
  const out: Stretch[] = [];
  for (const s of strips) {
    if (s.level !== flat(side)) continue;
    const [near, far] = e.out > 0 ? s.faces : [s.faces[1], s.faces[0]];
    const span = overlap(e.span, s.span);
    const gap = (near - e.at) * e.out;
    if (!span || gap < -TOL) continue;
    if (gap <= TOL) out.push({ span, gap: Math.abs(far - e.at), existing: s.id });
    else if (gap < thickness)
      throw new RoomPlanError(`The ${side} side of ${rooms[i].name} is only ${r1(gap)} mm from wall ${s.id}. To share that wall, put this side at ${flat(side) ? "y" : "x"} = ${r1(near)}.`);
  }
  rooms.forEach((o, k) => {
    if (k === i) return;
    const f = edge(o, OPPOSITE[side]);
    const span = overlap(e.span, f.span);
    const gap = (f.at - e.at) * e.out;
    if (!span || gap <= 0 || gap > MAX_SHARED_WALL) return;
    for (const part of without(span, out.filter((s) => s.existing).map((s) => s.span))) out.push({ span: part, gap });
  });
  return out;
}

export function planRoomWalls(rooms: RoomBox[], thickness: number, existing: WallEntity[] = []): RoomPlan {
  checkPlace(rooms, existing);
  const strips = existing.flatMap((w) => stripOf(w) ?? []);
  const sides = rooms.map((_, i) => Object.fromEntries(SIDES.map((s) => [s, closed(rooms, i, s, strips, thickness)])) as Record<Side, Stretch[]>);
  const refs = rooms.map(() => ({ bottom: [], right: [], top: [], left: [] }) as Record<Side, WallRef[]>);

  const pieces: Piece[] = [];
  rooms.forEach((r, i) => {
    for (const side of SIDES) {
      const e = edge(r, side);
      const [before, after]: [Side, Side] = flat(side) ? ["left", "right"] : ["bottom", "top"];
      // Where the side round the corner is closed, run on over that wall to the next room's walls.
      const past = (s: Side) => Math.max(0, ...sides[i][s].filter((c) => Math.abs(c.span[e.out > 0 ? 1 : 0] - e.at) <= TOL).map((c) => c.gap));
      const add = (span: Span, line: number, t: number, outside: boolean) => {
        const from = span[0] - e.span[0] <= TOL ? span[0] - past(before) : span[0];
        const to = e.span[1] - span[1] <= TOL ? span[1] + past(after) : span[1];
        pieces.push({ span: [from, to], line, thickness: t, side, outside, owners: [[i, side]] });
      };
      for (const c of sides[i][side]) {
        if (c.existing) refs[i][side].push({ id: c.existing });
        else add(c.span, e.at + (e.out * c.gap) / 2, c.gap, false);
      }
      for (const span of without(e.span, sides[i][side].map((c) => c.span))) {
        // The end of a wall between two rooms on the other side: the shared wall runs on past it.
        const next = span[1] - span[0] > MAX_SHARED_WALL ? [] : [0, 1].map((k) => sides[i][side].find((c) => Math.abs(c.span[1 - k] - span[k]) <= TOL));
        const shared = next.length && next[0] && next[1] ? next.find((c) => !c!.existing) : undefined;
        if (shared) add(span, e.at + (e.out * shared.gap) / 2, shared.gap, false);
        else add(span, e.at, thickness, true);
      }
    }
  });

  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  const joined: Piece[] = [];
  for (const p of pieces.sort((a, b) => a.span[0] - b.span[0])) {
    const same = joined.find((q) => flat(q.side) === flat(p.side) && q.outside === p.outside && (!p.outside || q.side === p.side) && near(q.line, p.line) && near(q.thickness, p.thickness) && p.span[0] <= q.span[1] + 0.01);
    if (same) {
      same.span[1] = Math.max(same.span[1], p.span[1]);
      same.owners.push(...p.owners);
    } else joined.push(p);
  }

  const walls = joined.map((p, index): PlannedWall => {
    for (const [i, side] of p.owners) refs[i][side].push({ index });
    // Counter-clockwise round the room, so the outside is on the right and layered walls face the right way.
    const [from, to] = p.side === "bottom" || p.side === "right" ? p.span : [p.span[1], p.span[0]];
    const at = (u: number): Vec2 => (flat(p.side) ? { x: u, y: p.line } : { x: p.line, y: u });
    return { a: at(from), b: at(to), thickness: p.thickness, justify: p.outside ? "right" : "center", outside: p.outside };
  });
  return { walls, sides: refs };
}
