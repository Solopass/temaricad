// Room for a square corner where a round cutter would leave a round one: a dogbone (a round bite across the corner) or
// a T-bone (a half round bite into one side of it). Here is only the shape of one outline; which corners are inside
// corners, and whether there is room for them, is in state/cornerRelief.
//
// A dogbone just reaches the corner, with its middle on the line that halves it, which takes the least material
// (hubs.com, fablab.ruc.dk). The bite is a little wider than the cutter, because programs for machines may leave out an
// arc that is exactly as wide (fablab.ruc.dk: 3.2 mm for a cutter of 3 mm).
import { bulgeArc, type ArcPrim } from "./prims";
import type { RoundRing as Ring } from "./roundBack";
import { type Vec2, add, cross, dist, dot, normalize, scale, sub } from "./vec";

export type ReliefStyle = "dogbone" | "tbone";
/** Which side of the corner a T-bone goes into: the one before the corner, as the points run, or the one after it. */
export type Bite = "dogbone" | "before" | "after";

const NEAR = 0.01;
/** Corners narrower than this are left alone: the bite would get far wider than the cutter. */
export const NARROWEST = Math.PI / 4;
/** A T-bone is for square corners, give or take this. */
const SQUARE = Math.PI / 18;

/** How wide the bite is made for a cutter, as a radius, mm. */
export const biteRadius = (cutter: number) => cutter / 2 + Math.max(0.1, cutter * 0.025);

const angleBetween = (a: Vec2, b: Vec2) => Math.atan2(cross(a, b), dot(a, b));
const at = <T>(list: T[], i: number) => list[(i + list.length) % list.length];

/** What a corner becomes: where the bite starts and ends on its sides, and its arcs. The corner stays a point of the outline. */
export interface Relief {
  /** On the side before the corner; missing when that side stays whole. */
  from?: Vec2;
  to?: Vec2;
  /** Of the arc to the corner, and of the one from it. */
  bulgeIn: number;
  bulgeOut: number;
  arcs: ArcPrim[];
  center: Vec2;
  r: number;
}

/** The bite at corner `c` between the points before and after it, or null when that kind doesn't suit its angle. */
export function reliefAt(before: Vec2, c: Vec2, after: Vec2, cutter: number, bite: Bite): Relief | null {
  const u = normalize(sub(before, c));
  const v = normalize(sub(after, c));
  const angle = Math.abs(angleBetween(u, v));
  if (angle < NARROWEST - 1e-6 || angle > Math.PI - 1e-3) return null;
  if (bite === "dogbone") {
    // In a narrow corner the way in between the two ends of the bite has to stay as wide as the cutter.
    const r = biteRadius(cutter) / (angle < Math.PI / 2 ? Math.sin(angle) : 1);
    const center = add(c, scale(normalize(add(u, v)), r));
    const d = 2 * r * Math.cos(angle / 2);
    const [from, to] = [add(c, scale(u, d)), add(c, scale(v, d))];
    const bulge = Math.tan(angleBetween(sub(from, center), sub(c, center)) / 4);
    return { from, to, bulgeIn: bulge, bulgeOut: bulge, arcs: [bulgeArc(from, c, bulge), bulgeArc(c, to, bulge)], center, r };
  }
  if (Math.abs(angle - Math.PI / 2) > SQUARE) return null;
  const r = biteRadius(cutter);
  // The side that stays whole touches the circle at the corner; the other one is cut from the corner on.
  const [whole, cut] = bite === "after" ? [u, v] : [v, u];
  const n = normalize(sub(cut, scale(whole, dot(cut, whole))));
  const center = add(c, scale(n, r));
  const end = add(c, scale(cut, 2 * r * dot(cut, n)));
  const turn = Math.sign(cross(sub(c, center), scale(whole, -1)));
  const bulge = turn * Math.tan((Math.PI - angle) / 2);
  return bite === "after" ? { to: end, bulgeIn: 0, bulgeOut: bulge, arcs: [bulgeArc(c, end, bulge)], center, r } : { from: end, bulgeIn: -bulge, bulgeOut: 0, arcs: [bulgeArc(end, c, -bulge)], center, r };
}

/** The outline with these corners, by the number of their point, bitten out. */
export function withRelief(ring: Ring, reliefs: ReadonlyMap<number, Relief>): Ring {
  const points: Vec2[] = [];
  const bulges: number[] = [];
  const put = (p: Vec2, b: number) => (points.push(p), bulges.push(b));
  ring.points.forEach((p, i) => {
    const own = ring.bulges?.[i] ?? 0;
    const x = reliefs.get(i);
    if (!x) return put(p, own);
    if (x.from) put(x.from, x.bulgeIn);
    put(p, x.to ? x.bulgeOut : own);
    if (x.to) put(x.to, own);
  });
  return bulges.some((b) => b) ? { points, bulges } : { points };
}

/** The corners of an outline that have such a bite, with the number of their point and of the points the bite added. */
export function reliefsIn(ring: Ring): { i: number; extra: number[]; r: number }[] {
  const { points } = ring;
  const n = points.length;
  if (n < 5 || !ring.bulges) return [];
  const bulge = (i: number) => at(ring.bulges!, i) ?? 0;
  const arc = (i: number) => bulgeArc(at(points, i), at(points, i + 1), bulge(i));
  /** Does the straight edge that starts at point i, made longer, go through p on the side of its point `end`? */
  const meets = (i: number, end: number, p: Vec2) => {
    if (bulge(i)) return false;
    const [a, b] = end === i ? [at(points, i + 1), at(points, i)] : [at(points, i), at(points, i + 1)];
    const d = normalize(sub(b, a));
    return Math.abs(cross(d, sub(p, a))) <= NEAR && dot(d, sub(p, b)) > -NEAR;
  };
  /** A line that ends at p touches the circle there. */
  const touches = (i: number, p: Vec2, c: Vec2) => !bulge(i) && Math.abs(dot(normalize(sub(at(points, i + 1), at(points, i))), normalize(sub(p, c)))) < 1e-3;
  const wrap = (i: number) => (i + n) % n;
  return points.flatMap((p, i) => {
    const [before, after] = [bulge(i - 1), bulge(i)];
    if (before && after) {
      const [x, y] = [arc(i - 1), arc(i)];
      const one = before * after > 0 && dist(x.c, y.c) <= NEAR && Math.abs(x.r - y.r) <= NEAR && Math.abs(x.sweep - y.sweep) < 1e-3;
      return one && meets(i - 2, i - 1, p) && meets(i + 1, i + 1, p) ? [{ i, extra: [wrap(i - 1), wrap(i + 1)], r: x.r }] : [];
    }
    const half = (a: ArcPrim) => Math.abs(a.sweep - Math.PI) <= SQUARE * 2 + 1e-6;
    if (after) return half(arc(i)) && touches(i - 1, p, arc(i).c) && meets(i + 1, i + 1, p) ? [{ i, extra: [wrap(i + 1)], r: arc(i).r }] : [];
    if (before) return half(arc(i - 1)) && touches(i, p, arc(i - 1).c) && meets(i - 2, i - 1, p) ? [{ i, extra: [wrap(i - 1)], r: arc(i - 1).r }] : [];
    return [];
  });
}

/** The outline with square corners again. `which` leaves the others as they are. */
export function withoutRelief(ring: Ring, which: (p: Vec2) => boolean = () => true): Ring & { count: number } {
  const found = reliefsIn(ring).filter((x) => which(ring.points[x.i]));
  if (!found.length) return { ...ring, count: 0 };
  const gone = new Set(found.flatMap((x) => x.extra));
  const straight = new Set(found.flatMap((x) => [x.i, ...x.extra]));
  const kept = ring.points.map((p, i) => ({ p, i })).filter(({ i }) => !gone.has(i));
  // The edge that leaves a point runs on to the next one that is kept; those beside a bite are straight.
  const bulges = kept.map(({ i }) => (straight.has(i) || gone.has((i + 1) % ring.points.length) ? 0 : (ring.bulges?.[i] ?? 0)));
  return { points: kept.map(({ p }) => p), ...(bulges.some((b) => b) ? { bulges } : {}), count: found.length };
}
