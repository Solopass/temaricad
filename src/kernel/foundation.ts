// The foundation below a house, from the outside of its walls and its porches: footings, foundation walls, slabs, piers and
// the joints that keep the slab from cracking just anywhere. Seen from above, at real size, in the coordinates of the floor plan.
import { box, corners } from "./elevation";
import { booleanPolygons, ringArea } from "./regionOps";
import type { Rect } from "./roof";
import { spansAt } from "./section";
import type { Vec2 } from "./vec";

export interface FoundationSpec {
  /** Outside of the walls of every building, with square corners. */
  outers: Vec2[][];
  porches: { rect: Rect; name: string; posts: Vec2[] }[];
  /** Foundation wall, and how far its footing goes past it on both sides. */
  stem: number;
  past: number;
  /** Round piers under posts, and their square footings. */
  pier: number;
  pad: number;
  /** Largest distance between joints. */
  joint: number;
}
export interface FoundationPlan {
  walls: Vec2[][];
  /** Inside of the foundation walls. */
  inside: Vec2[][];
  footings: Vec2[][];
  slabs: { name: string; rings: Vec2[][] }[];
  piers: Vec2[];
  joints: [Vec2, Vec2][];
  /** The largest pieces of slab between joints, the largest first. */
  panels: Rect[];
}

/** A band on both sides of every side of an outline, with square ends. */
const bands = (ring: Vec2[], by: number): Vec2[][] =>
  ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length];
    return Math.hypot(a.x - b.x, a.y - b.y) < 0.5 ? [] : [box(Math.min(a.x, b.x) - by, Math.min(a.y, b.y) - by, Math.max(a.x, b.x) + by, Math.max(a.y, b.y) + by)];
  });
/** Outlines with square corners made larger, or smaller when `by` is below zero. */
export function grownRings(rings: Vec2[][], by: number): Vec2[][] {
  let out = rings;
  for (const b of rings.flatMap((r) => bands(r, Math.abs(by)))) out = booleanPolygons(out, [b], by < 0 ? "subtract" : "union");
  return out.filter((r) => Math.abs(ringArea(r)) > 100).map(corners);
}

const flip = (r: Vec2[]) => r.map((p) => ({ x: p.y, y: p.x }));
/** Where a level line runs through shapes with something of them on both sides of it. */
function through(rings: Vec2[][], y: number): [number, number][] {
  const [up, down] = [y + 1, y - 1].map((v) => rings.flatMap((r) => spansAt(r, v)));
  return up.flatMap(([a, b]) => down.flatMap(([c, d]): [number, number][] => (Math.min(b, d) - Math.max(a, c) > 1 ? [[Math.max(a, c), Math.min(b, d)]] : [])));
}

/** Corners that point into a shape: where slabs crack first. */
function inner(ring: Vec2[]): Vec2[] {
  const turn = Math.sign(ringArea(ring));
  return ring.filter((p, i) => {
    const [a, b] = [ring[(i + ring.length - 1) % ring.length], ring[(i + 1) % ring.length]];
    return ((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) * turn < -1;
  });
}

/** Closer than this to another joint or to the edge, one is of no use. */
const NARROW = 600;
/** Joints from every corner that points inwards, and between them so that no piece is too large or much longer than wide. */
function jointsIn(ring: Vec2[], most: number): Pick<FoundationPlan, "joints" | "panels"> {
  const fixed = (v: number[], at: number[]) => {
    const [lo, hi] = [Math.min(...v), Math.max(...v)];
    const out = [lo];
    for (const x of [...at].sort((a, b) => a - b)) if (x - out.at(-1)! >= NARROW && hi - x >= NARROW) out.push(x);
    return [...out, hi];
  };
  const split = (at: number[], limit: number) => at.flatMap((x, i) => {
    if (!i) return [x];
    const n = Math.ceil((x - at[i - 1]) / limit - 1e-6);
    return Array.from({ length: n }, (_, j) => at[i - 1] + ((x - at[i - 1]) * (j + 1)) / n);
  });
  const widest = (v: number[]) => Math.max(...v.slice(1).map((x, i) => x - v[i]));
  const cracks = inner(ring);
  let xs = fixed(ring.map((p) => p.x), cracks.map((p) => p.x));
  let ys = split(fixed(ring.map((p) => p.y), cracks.map((p) => p.y)), most);
  xs = split(xs, Math.min(most, widest(ys) * 1.5));
  ys = split(ys, Math.min(most, widest(xs) * 1.5));
  const joints = [
    ...xs.slice(1, -1).flatMap((x) => through([flip(ring)], x).map(([a, b]): [Vec2, Vec2] => [{ x, y: a }, { x, y: b }])),
    ...ys.slice(1, -1).flatMap((y) => through([ring], y).map(([a, b]): [Vec2, Vec2] => [{ x: a, y }, { x: b, y }])),
  ];
  const panels = xs.slice(1).flatMap((x1, i) =>
    ys.slice(1).flatMap((y1, j): Rect[] => {
      const r = { minX: xs[i], minY: ys[j], maxX: x1, maxY: y1 };
      const whole = [0.02, 0.5, 0.98].every((t) => spansAt(ring, r.minY + t * (r.maxY - r.minY)).some(([a, b]) => a < r.minX + 1 && b > r.maxX - 1));
      return whole ? [r] : [];
    }),
  );
  const size = (r: Rect) => (r.maxX - r.minX) * (r.maxY - r.minY);
  return { joints, panels: panels.sort((a, b) => size(b) - size(a)) };
}

export function foundationPlan(s: FoundationSpec): FoundationPlan {
  const inside = s.outers.map((r) => grownRings([r], -s.stem));
  const parts = inside.flat().map((r) => jointsIn(r, s.joint));
  const size = (r: Rect) => (r.maxX - r.minX) * (r.maxY - r.minY);
  return {
    walls: s.outers,
    inside: inside.flat(),
    footings: s.outers.flatMap((r) => [...grownRings([r], s.past), ...grownRings([r], -(s.stem + s.past))]),
    slabs: s.porches.flatMap((p) => {
      const { minX, minY, maxX, maxY } = p.rect;
      const rings = s.outers.reduce((r, o) => (r.length ? booleanPolygons(r, [o], "subtract") : r), [box(minX, minY, maxX, maxY)]);
      return rings.length ? [{ name: p.name, rings }] : [];
    }),
    piers: s.porches.flatMap((p) => p.posts),
    joints: parts.flatMap((p) => p.joints),
    panels: parts.flatMap((p) => p.panels).sort((a, b) => size(b) - size(a)),
  };
}
