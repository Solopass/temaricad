// Shapes of a revision mark: the cloud around what changed, and the triangle with the number of the revision.
import type { PolylineEntity } from "./types";
import { textWidth } from "./textMetrics";
import { type Vec2, dist } from "./vec";

/** Bulge of every arc: a little over a quarter of a circle. */
const BULGE = 0.5;
/** Paper mm. */
export const TRIANGLE = { side: 10, height: 10 * Math.sqrt(0.75), text: 3.4 };

/** Width of the arcs for a cloud of this size, paper mm: small ones around a dimension, larger ones around a whole view. */
export const arcFor = (w: number, h: number) => Math.min(10, Math.max(4, Math.min(w, h) / 4));

const area = (ring: Vec2[]) => ring.reduce((s, p, i) => s + p.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * p.y, 0) / 2;

/** No drawing needs a cloud with more arcs than this, and many more would stop the program. */
const MAX_ARCS = 50_000;
const lengthOf = (ring: Vec2[]) => ring.reduce((s, p, i) => s + dist(p, ring[(i + 1) % ring.length]), 0);

/** A ring of equal arcs along an outline, all bulging outwards. Null when the outline has no inside, or is far too large for its arcs. */
export function cloudAlong(outline: Vec2[], arc: number): Pick<PolylineEntity, "points" | "bulges" | "closed"> | null {
  if (!(lengthOf(outline) / arc <= MAX_ARCS)) return null;
  // Corners closer together than part of an arc (a freehand outline) count as one.
  const ring: Vec2[] = [];
  for (const p of outline) if (!ring.length || dist(ring[ring.length - 1], p) > arc * 0.3) ring.push(p);
  while (ring.length > 1 && dist(ring[0], ring[ring.length - 1]) <= arc * 0.3) ring.pop();
  if (ring.length < 3) return null;
  const a = area(ring);
  if (Math.abs(a) < 1e-9 * arc * arc) return null;
  if (a < 0) ring.reverse();
  const points = ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const n = Math.max(1, Math.round(dist(p, q) / arc));
    return Array.from({ length: n }, (_, j) => ({ x: p.x + ((q.x - p.x) * j) / n, y: p.y + ((q.y - p.y) * j) / n }));
  });
  return { points, bulges: points.map(() => BULGE), closed: true };
}

/**
 * An equilateral triangle standing on its base, and where the number goes in it. `at` is the middle of the base;
 * `size` is 1 for the size on drawings, times the scale.
 */
export function triangleAt(at: Vec2, no: string, size: number) {
  const { side, height } = TRIANGLE;
  const text = TRIANGLE.text * Math.min(1, 4.8 / Math.max(1e-6, textWidth(no, TRIANGLE.text)));
  return {
    points: [
      { x: at.x - (side / 2) * size, y: at.y },
      { x: at.x + (side / 2) * size, y: at.y },
      { x: at.x, y: at.y + height * size },
    ],
    /** Baseline, centred. The number sits a little under the middle, where the triangle is wide. */
    text: { x: at.x, y: at.y + (3 - 0.36 * text) * size },
    /** Paper mm. */
    textHeight: text,
  };
}
