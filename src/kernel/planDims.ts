// What to dimension on the outside of a floor plan. Up to three strings run along a side, as architects set them out:
// next to the building the openings, then the inner walls and the corners where the outside steps, and
// farthest out the whole length. Nothing is measured twice: a string that a side shares with the opposite one is left out.
// Everything is measured to the faces of the walls as they are drawn.
//
// A side is what can be seen of the building from there, so a wall that stands back (an L or U shape) counts too.
// `u` runs along a side and `d` into the building, so that one description fits all four.
import type { Id, WallEntity } from "./types";
import type { Vec2 } from "./vec";
import { booleanPolygons, groupLoops, ringArea } from "./regionOps";
import { solveWalls } from "./wallSolver";

export type PlanSide = "bottom" | "left" | "top" | "right";
export const PLAN_SIDES: PlanSide[] = ["bottom", "left", "top", "right"];
/** Openings by their middle (framed walls, where a schedule or the frame gives the width) or by both edges. */
export type OpeningPoints = "center" | "edges";

export interface PlanString {
  side: PlanSide;
  kind: "openings" | "walls" | "overall";
  /** Points on the outside faces, in order along the side. */
  points: Vec2[];
}
export interface Building {
  walls: WallEntity[];
  strings: PlanString[];
  /** Openings that no string measures: in inner walls, in slanted walls, or facing a courtyard. */
  leftOut: number;
  measured: number;
  /** Outside walls that are neither level nor upright. */
  slanted: Id[];
}

/** Closer than this, two points are the same, mm. */
const SAME = 1;
/** A step in the outside smaller than this comes from walls of different thickness, not from the plan, mm. */
const STEP = 50;
/** Walls that enclose less than this each way are not a building, mm. */
const SMALLEST = 1000;

const flat = (s: PlanSide) => s === "bottom" || s === "top";
const uOf = (s: PlanSide, p: Vec2) => (flat(s) ? p.x : p.y);
const dOf = (s: PlanSide, p: Vec2) => (s === "bottom" ? p.y : s === "top" ? -p.y : s === "left" ? p.x : -p.x);
const pointAt = (s: PlanSide, u: number, d: number): Vec2 => (s === "bottom" ? { x: u, y: d } : s === "top" ? { x: u, y: -d } : s === "left" ? { x: d, y: u } : { x: -d, y: u });

interface Band {
  wall: WallEntity;
  pts: Vec2[];
  box: Box;
  dir: "level" | "upright" | "slanted";
}
interface Seen {
  u0: number;
  u1: number;
  d0: number;
  d1: number;
  band: Band;
}

const range = (v: number[]): [number, number] => [Math.min(...v), Math.max(...v)];
const boxOf = (pts: Vec2[]) => {
  const [minX, maxX] = range(pts.map((p) => p.x));
  const [minY, maxY] = range(pts.map((p) => p.y));
  return { minX, minY, maxX, maxY };
};
type Box = ReturnType<typeof boxOf>;
/** A box along a side and across it. */
const alongOf = (s: PlanSide, b: Box): [number, number] => (flat(s) ? [b.minX, b.maxX] : [b.minY, b.maxY]);
const depthOf = (s: PlanSide, b: Box): [number, number] => (s === "bottom" ? [b.minY, b.maxY] : s === "top" ? [-b.maxY, -b.minY] : s === "left" ? [b.minX, b.maxX] : [-b.maxX, -b.minX]);
const touch = (a: Box, b: Box) => a.minX <= b.maxX + SAME && a.maxX >= b.minX - SAME && a.minY <= b.maxY + SAME && a.maxY >= b.minY - SAME;
const holds = (a: Box, b: Box) => a.minX <= b.minX + SAME && a.maxX >= b.maxX - SAME && a.minY <= b.minY + SAME && a.maxY >= b.maxY - SAME;

/** Walls as solid bands, joined at their corners, without their openings. */
function bandsOf(walls: WallEntity[]): Band[] {
  const solved = solveWalls(walls.map((w) => ({ ...w, openings: [] })));
  return walls.flatMap((wall): Band[] => {
    const pts = solved.get(wall.id)?.fill.flat() ?? [];
    if (pts.length < 3) return [];
    const [dx, dy] = [Math.abs(wall.a.x - wall.b.x), Math.abs(wall.a.y - wall.b.y)];
    const off = Math.hypot(dx, dy) * 1e-4;
    return [{ wall, pts, box: boxOf(pts), dir: dy <= off ? "level" : dx <= off ? "upright" : "slanted" }];
  });
}

/** Walls that touch each other, one list per building. Loose walls and very small groups are none. */
function groupsOf(bands: Band[]): Band[][] {
  const boxes = bands.map((b) => b.box);
  const group = bands.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  const order = bands.map((_, i) => i).sort((a, b) => boxes[a].minX - boxes[b].minX);
  order.forEach((i, n) => {
    for (let m = n + 1; m < order.length && boxes[order[m]].minX <= boxes[i].maxX + SAME; m++) if (touch(boxes[i], boxes[order[m]])) group[root(order[m])] = root(i);
  });
  const found = new Map<number, Band[]>();
  bands.forEach((b, i) => found.set(root(i), [...(found.get(root(i)) ?? []), b]));
  const all = [...found.values()].map((list) => ({ list, box: boxOf(list.flatMap((b) => b.pts)) }));
  return all
    .filter(({ list, box }) => list.length >= 3 && box.maxX - box.minX >= SMALLEST && box.maxY - box.minY >= SMALLEST)
    .filter((g) => !all.some((o) => o !== g && o.list.length >= 3 && holds(o.box, g.box)))
    .map((g) => g.list);
}

/** How deep the front of a band lies at u, or null where it isn't. */
function frontAt(side: PlanSide, b: Band, u: number): number | null {
  const [u0, u1] = alongOf(side, b.box);
  if (u < u0 || u > u1) return null;
  if (b.dir !== "slanted") return depthOf(side, b.box)[0];
  let best = Infinity;
  b.pts.forEach((p, i) => {
    const q = b.pts[(i + 1) % b.pts.length];
    const [pu, qu] = [uOf(side, p), uOf(side, q)];
    if (Math.min(pu, qu) > u || Math.max(pu, qu) < u) return;
    const t = Math.abs(qu - pu) < 1e-9 ? 0 : (u - pu) / (qu - pu);
    best = Math.min(best, dOf(side, p) + t * (dOf(side, q) - dOf(side, p)));
  });
  return Number.isFinite(best) ? best : null;
}

/** The walls seen from a side, from one end to the other. */
function seenFrom(side: PlanSide, bands: Band[]): Seen[] {
  const across = flat(side) ? "level" : "upright";
  const cuts = [...new Set(bands.flatMap((b) => b.pts.map((p) => uOf(side, p))))].sort((a, b) => a - b);
  const out: Seen[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [u0, u1] = [cuts[i - 1], cuts[i]];
    if (u1 - u0 < 1e-3) continue;
    let front: { d: number; band: Band } | null = null;
    for (const band of bands) {
      const d = frontAt(side, band, (u0 + u1) / 2);
      if (d === null) continue;
      // At a corner the wall that runs along the side comes before the one seen end on.
      if (!front || d < front.d - SAME || (d < front.d + SAME && band.dir === across && front.band.dir !== across)) front = { d, band };
    }
    if (!front) continue;
    const e = (u1 - u0) * 1e-6;
    out.push({ u0, u1, band: front.band, d0: frontAt(side, front.band, u0 + e) ?? front.d, d1: frontAt(side, front.band, u1 - e) ?? front.d });
  }
  return out;
}

interface Mark {
  u: number;
  d: number;
}
/** In order, without points on top of each other. The first of two stays. */
function inOrder(marks: Mark[]): Mark[] {
  const kept: Mark[] = [];
  for (const m of marks) if (!kept.some((k) => Math.abs(k.u - m.u) < SAME)) kept.push(m);
  return kept.sort((a, b) => a.u - b.u);
}

function sideOf(side: PlanSide, bands: Band[], openings: OpeningPoints, done: Set<string>) {
  const across = flat(side) ? "level" : "upright";
  const seen = seenFrom(side, bands);
  const back = seenFrom(({ bottom: "top", top: "bottom", left: "right", right: "left" } as const)[side], bands);
  const front = Math.min(...bands.map((b) => depthOf(side, b.box)[0]));
  const rear = Math.max(...bands.map((b) => depthOf(side, b.box)[1]));
  const at = (list: Seen[], u: number) => list.find((s) => u >= s.u0 && u <= s.u1);

  const corners: Mark[] = [];
  seen.forEach((s, i) => {
    const prev = seen[i - 1];
    if (!prev || s.u0 - prev.u1 > SAME) {
      if (prev) corners.push({ u: prev.u1, d: prev.d1 });
      corners.push({ u: s.u0, d: s.d0 });
    } else if (Math.abs(prev.d1 - s.d0) > STEP || (prev.band.dir === "slanted") !== (s.band.dir === "slanted")) corners.push({ u: s.u0, d: Math.min(prev.d1, s.d0) });
    if (i === seen.length - 1) corners.push({ u: s.u1, d: s.d1 });
  });

  const holes: Mark[] = [];
  for (const b of bands) {
    if (b.dir !== across) continue;
    const d = depthOf(side, b.box)[0];
    const from = uOf(side, b.wall.a);
    const way = Math.sign(uOf(side, b.wall.b) - from);
    for (const o of b.wall.openings ?? []) {
      const u = from + way * o.at;
      const s = at(seen, u);
      if (!s || s.band !== b || done.has(o.id)) continue;
      // Seen from both sides, as where the opposite wall is missing: it belongs to the side it is nearer to.
      if (at(back, u)?.band === b && d - front > rear - d) continue;
      done.add(o.id);
      holes.push(...(openings === "center" ? [{ u, d }] : [{ u: u - o.width / 2, d }, { u: u + o.width / 2, d }]));
    }
  }

  const inner: Mark[] = [];
  for (const b of bands) {
    if (b.dir === across || b.dir === "slanted") continue;
    const [u0, u1] = alongOf(side, b.box);
    const [near, far] = depthOf(side, b.box);
    const u = (u0 + u1) / 2;
    const s = at(seen, u);
    if (!s || s.band === b || s.band.dir !== across) continue;
    const behind = depthOf(side, s.band.box)[1];
    // It has to start at the outside wall and go on into the building.
    if (near > behind + SAME || far < behind + STEP) continue;
    if (corners.some((c) => Math.abs(c.u - u) <= u1 - u0 + SAME)) continue;
    inner.push({ u, d: s.d0 });
  }
  const points = (marks: Mark[]) => inOrder(marks).map((m) => pointAt(side, m.u, m.d));
  return {
    openings: holes.length ? points([...corners, ...holes]) : [],
    walls: points([...corners, ...inner]),
    ends: corners.length ? points([corners[0], corners[corners.length - 1]]) : [],
    slanted: seen.filter((s) => s.band.dir === "slanted").map((s) => s.band.wall.id),
  };
}

/** The outside of every building that these walls make, along the outer faces of its walls. */
export const buildingOutlines = (walls: WallEntity[]): Vec2[][] => buildingSolids(walls).map((b) => b.outer);

export interface BuildingSolid {
  outer: Vec2[];
  /** The rooms between its walls. */
  holes: Vec2[][];
  /** Every wall as one shape, without its openings. */
  bands: { wall: WallEntity; pts: Vec2[] }[];
}
export function buildingSolids(walls: WallEntity[]): BuildingSolid[] {
  return groupsOf(bandsOf(walls)).flatMap((bands) => {
    let rings: Vec2[][] = [];
    for (const b of bands) rings = rings.length ? booleanPolygons(rings, [b.pts], "union") : [b.pts];
    const all = groupLoops(rings).sort((a, b) => Math.abs(ringArea(b.outer)) - Math.abs(ringArea(a.outer)))[0];
    return all ? [{ ...all, bands: bands.map(({ wall, pts }) => ({ wall, pts })) }] : [];
  });
}

/** The buildings that these walls make, and the strings of dimensions each one gets. */
export function planStrings(walls: WallEntity[], openings: OpeningPoints): Building[] {
  return groupsOf(bandsOf(walls)).map((bands): Building => {
    const done = new Set<string>();
    const strings: PlanString[] = [];
    const slanted = new Set<Id>();
    for (const side of PLAN_SIDES) {
      const s = sideOf(side, bands, openings, done);
      for (const id of s.slanted) slanted.add(id);
      const first = side === "bottom" || side === "left";
      const opposite = strings.find((o) => o.kind === "walls" && o.side !== side && flat(o.side) === flat(side));
      const told = opposite && s.walls.every((p) => opposite.points.some((q) => Math.abs(uOf(side, p) - uOf(side, q)) < SAME));
      if (s.openings.length > 1) strings.push({ side, kind: "openings", points: s.openings });
      if (s.walls.length > 2 && !told) strings.push({ side, kind: "walls", points: s.walls });
      if (first && s.ends.length === 2) strings.push({ side, kind: "overall", points: s.ends });
    }
    const all = bands.reduce((n, b) => n + (b.wall.openings?.length ?? 0), 0);
    return { walls: bands.map((b) => b.wall), strings, measured: done.size, leftOut: all - done.size, slanted: [...slanted] };
  });
}
