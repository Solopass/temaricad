// Which pieces of a 3D view hang in the air: neither they nor what they touch stands on the floor. Someone who draws
// from numbers alone doesn't see a shelf that ends before its side. A hollow piece is measured with its hole, so a
// board inside a box that reaches none of its sides counts as hanging too.
import { pointInRings } from "./regionOps";
import { type SolidItem, repeated } from "./solidItems";
import { type Sweep, solidsBox } from "./solids";
import type { Box3, Vec3 } from "./camera3d";
import type { Vec2 } from "./vec";

/** A gap up to this, mm, is a rounded size and not a gap. Less in small things. */
const GAP = 2;

type Span = [number, number];
const AXES = ["x", "y", "z"] as const;
/** The two directions an outline is drawn in, by the axis it is swept along. */
const FLAT = { x: ["y", "z"], y: ["x", "z"], z: ["x", "y"] } as const;
const rings = (s: Sweep): Vec2[][] => [s.outline, ...(s.holes ?? [])];
const along = (s: Sweep): Span => [s.from, s.from + s.length];
const meet = (a: Span, b: Span, gap: number) => a[0] <= b[1] + gap && b[0] <= a[1] + gap;

function segmentGap(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  const side = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
  const off = (p: Vec2, q: Vec2, r: Vec2) => {
    const [dx, dy] = [r.x - q.x, r.y - q.y];
    const t = Math.max(0, Math.min(1, ((p.x - q.x) * dx + (p.y - q.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - q.x - t * dx, p.y - q.y - t * dy);
  };
  return Math.min(off(a, c, d), off(b, c, d), off(c, a, b), off(d, a, b));
}

/** Two shapes in one plane: does one lie in the other, or their edges as close as `gap`? */
function flatTouch(a: Vec2[][], b: Vec2[][], gap: number): boolean {
  if (pointInRings(a[0][0], b) || pointInRings(b[0][0], a)) return true;
  return a.some((r) => r.some((p, i) => b.some((s) => s.some((q, j) => segmentGap(p, r[(i + 1) % r.length], q, s[(j + 1) % s.length]) <= gap))));
}

/** Where along `u` the shape has something between `lo` and `hi` of the other direction. */
function shadow(shape: Vec2[][], u: "x" | "y", lo: number, hi: number): Span[] {
  const v = u === "x" ? "y" : "x";
  const edges = shape.flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]] as const));
  const stops = edges.flatMap(([p, q]) => [p[u], ...[lo, hi].flatMap((l) => ((p[v] - l) * (q[v] - l) < 0 ? [p[u] + ((q[u] - p[u]) * (l - p[v])) / (q[v] - p[v])] : []))]).sort((a, b) => a - b);
  return stops.slice(1).flatMap((b, i): Span[] => {
    const a = stops[i];
    if (b - a < 1e-9) return [];
    const m = (a + b) / 2;
    const at = edges.flatMap(([p, q]) => ((p[u] - m) * (q[u] - m) < 0 ? [p[v] + ((q[v] - p[v]) * (m - p[u])) / (q[u] - p[u])] : [])).sort((x, y) => x - y);
    return at.some((y, n) => n % 2 === 1 && at[n - 1] < hi && y > lo) ? [[a, b]] : [];
  });
}

function touch(a: Sweep, b: Sweep, gap: number): boolean {
  if (a.axis === b.axis) return meet(along(a), along(b), gap) && flatTouch(rings(a), rings(b), gap);
  // Swept different ways, they share the direction that neither is swept along: they meet where both have something there.
  const shared = AXES.find((k) => k !== a.axis && k !== b.axis)!;
  const seen = (s: Sweep, other: Sweep) => {
    const [from, to] = along(other);
    return shadow(rings(s), FLAT[s.axis][0] === shared ? "x" : "y", from - gap, to + gap);
  };
  const there = seen(b, a);
  return seen(a, b).some((p) => there.some((q) => meet(p, q, gap)));
}

export interface Hanging {
  /** Its place in the list. */
  piece: number;
  /** How many of its repeats hang, and how many it has. */
  copies: number;
  of: number;
  /** The height of its lowest point. */
  bottom: number;
}

/** The pieces that hang in the air. The floor is at 0, where views have it, or at the lowest point of a view that starts higher. */
export function hangingPieces(solids: SolidItem[]): Hanging[] {
  const parts = solids.flatMap((s, piece) => {
    const all = repeated(s);
    const of = s.repeat?.count ?? 1;
    const each = all.length / of;
    return Array.from({ length: of }, (_, i) => {
      const sweeps = all.slice(i * each, (i + 1) * each);
      return { piece, of, sweeps, box: solidsBox(sweeps) };
    });
  });
  const whole = solidsBox(parts.flatMap((p) => p.sweeps));
  const gap = Math.min(GAP, 0.01 * Math.max(...AXES.map((k) => whole.max[k] - whole.min[k])));
  const near = (a: Box3, b: Box3) => AXES.every((k: keyof Vec3) => meet([a.min[k], a.max[k]], [b.min[k], b.max[k]], gap));
  const held = parts.map((p) => p.box.min.z <= Math.max(0, whole.min.z) + gap);
  // From the floor up: whatever touches something that is held is held too.
  const next = parts.flatMap((_, i) => (held[i] ? [i] : []));
  for (let i = next.pop(); i !== undefined; i = next.pop())
    for (const [j, p] of parts.entries()) {
      if (held[j] || !near(p.box, parts[i].box) || !p.sweeps.some((a) => parts[i!].sweeps.some((b) => touch(a, b, gap)))) continue;
      held[j] = true;
      next.push(j);
    }
  return solids.flatMap((_, piece): Hanging[] => {
    const loose = parts.filter((p, i) => p.piece === piece && !held[i]);
    return loose.length ? [{ piece, copies: loose.length, of: loose[0].of, bottom: Math.min(...loose.map((p) => p.box.min.z)) }] : [];
  });
}
