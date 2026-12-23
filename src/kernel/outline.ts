// Outlines given as corners, where a side can be an arc: `via` on a point is any point the
// curve passes through on its way there from the point before. Exact arcs (bulges), not many short lines.
import { type Vec2, cross, dist, sub } from "./vec";
import { bulgeArc, flattenPrim } from "./prims";

export interface PathPoint extends Vec2 {
  via?: Vec2;
}

const NEAR = 1e-6;

/** DXF bulge of the arc from a through v to b: 0 when they are in line, null when no arc does that. */
export function bulgeThrough(a: Vec2, v: Vec2, b: Vec2): number | null {
  if (dist(a, v) < NEAR || dist(b, v) < NEAR || dist(a, b) < NEAR) return null;
  const p = sub(a, v);
  const q = sub(b, v);
  // The angle at v on the arc: half a turn when v is on the straight line.
  const turn = Math.abs(Math.atan2(cross(p, q), p.x * q.x + p.y * q.y));
  if (turn < 1e-6) return null;
  const k = Math.tan((Math.PI - turn) / 2);
  return k < 1e-9 ? 0 : Math.sign(cross(sub(v, a), sub(b, v))) * k;
}

/**
 * Corners and bulges of a path. To close it with a curve, end on the first point: that last point only
 * carries the curve. Throws an Error whose message names the point.
 */
export function pathOutline(pts: PathPoint[], closed: boolean): { points: Vec2[]; bulges?: number[] } {
  if (pts[0]?.via) throw new Error("points[0] is where the path starts, so it takes no 'via'. To close with a curve, repeat the first point at the end and give that one the 'via'");
  const points = pts.map((p) => ({ x: p.x, y: p.y }));
  const bulges = pts.map(() => 0);
  for (let i = 1; i < pts.length; i++) {
    if (dist(points[i - 1], points[i]) < NEAR) throw new Error(`points[${i}] is the same as the point before it (a full circle needs two halves)`);
    const via = pts[i].via;
    if (!via) continue;
    const b = bulgeThrough(points[i - 1], via, points[i]);
    if (b === null) throw new Error(`points[${i}]: no curve goes through that 'via'. It must lie off the ends, on the side the curve bends to`);
    bulges[i - 1] = b;
  }
  if (closed && points.length > 2 && dist(points[0], points[points.length - 1]) < NEAR) {
    points.pop();
    bulges.pop();
  }
  return { points, ...(bulges.some((b) => b !== 0) ? { bulges } : {}) };
}

/** The closed outline as straight pieces, curves in steps small enough to look round. */
export function flattenOutline(o: { points: Vec2[]; bulges?: number[] }): Vec2[] {
  return o.points.flatMap((a, i) => {
    const k = o.bulges?.[i] ?? 0;
    if (!k) return [a];
    const b = o.points[(i + 1) % o.points.length];
    const arc = bulgeArc(a, b, k);
    const pts = flattenPrim(arc, arc.r * 0.0006).pts;
    if (dist(pts[0], a) > dist(pts[pts.length - 1], a)) pts.reverse();
    return [a, ...pts.slice(1, -1)];
  });
}
