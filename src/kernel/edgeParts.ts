// What goes along the edges of panels: feet of edge, places where a clip, screw or rivet sits, and how many lengths of a
// profile to buy. Only arithmetic: which edges get something, and how far apart, comes from whoever gave the job.
import { type Side, SIDES } from "./cutFixes";
import { ringArea } from "./regionOps";
import type { Vec2 } from "./vec";

/** One straight edge of a face, mm. */
export interface PanelEdge {
  side: Side;
  length: number;
  /** Along a notch, or slanted: nobody means it for sure who says "all sides". */
  odd: boolean;
}
export const plainEdges = (width: number, height: number): PanelEdge[] => SIDES.map((side) => ({ side, length: side === "left" || side === "right" ? height : width, odd: false }));

/** Corners without those that only lie on a straight edge, or a hair beside it. */
function corners(ring: Vec2[]): Vec2[] {
  const out = [...ring];
  for (let i = 0; out.length > 3 && i < out.length; ) {
    const [a, p, b] = [out[(i + out.length - 1) % out.length], out[i], out[(i + 1) % out.length]];
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    const along = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y);
    if (long > 0 && along > -1 && along < long * long + 1 && Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / long < 1.5) {
      out.splice(i, 1);
      i = Math.max(0, i - 1);
    } else i++;
  }
  return out;
}

/** The edges of a shape, each with the side it faces. An edge in a notch belongs to the side it looks to. */
export function edgesOf(shape: Vec2[]): PanelEdge[] {
  const ring = corners(shape);
  const turn = ringArea(ring) < 0 ? -1 : 1;
  const [xs, ys] = [ring.map((p) => p.x), ring.map((p) => p.y)];
  const at = { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
  return ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const [ox, oy] = [turn * (b.y - a.y), -turn * (b.x - a.x)];
    const side: Side = Math.abs(ox) > Math.abs(oy) ? (ox < 0 ? "left" : "right") : oy < 0 ? "bottom" : "top";
    const on = side === "left" || side === "right" ? [a.x, b.x] : [a.y, b.y];
    return { side, length: Math.hypot(ox, oy), odd: on.some((v) => Math.abs(v - at[side]) > 3) };
  });
}

/** How many places an edge needs so that none are further apart than `spacing`, with the first and last `end` from its corners. */
export function placesOn(length: number, spacing: number, end: number): number {
  const between = length - 2 * end;
  return between < 1 ? 1 : Math.ceil(between / spacing - 1e-6) + 1;
}

/**
 * How many lengths of `stick` the pieces take, longest first, each into the first one with room. `cut` is what the saw takes
 * between two pieces. A piece longer than a stick is made of whole ones and a rest: `joined` counts those pieces.
 */
export function sticksFor(pieces: { length: number; count: number }[], stick: number, cut: number): { sticks: number; joined: number } {
  let [sticks, joined] = [0, 0];
  const rest: { length: number; count: number }[] = [];
  for (const { length, count } of pieces) {
    const whole = length > stick + 0.01 ? Math.floor(length / stick + 1e-6) : 0;
    if (whole) joined += count;
    sticks += whole * count;
    if (length - whole * stick > 0.5) rest.push({ length: length - whole * stick, count });
  }
  // Those with the same room left are one group, so thousands of pieces are quick.
  const open: { room: number; count: number }[] = [];
  for (const { length, count } of rest.sort((a, b) => b.length - a.length)) {
    let left = count;
    for (let i = 0; i < open.length && left; i++) {
      const o = open[i];
      const each = Math.floor((o.room + cut + 0.01) / (length + cut));
      if (!each) continue;
      const full = Math.min(o.count, Math.floor(left / each));
      const over = full < o.count ? left - full * each : 0;
      const next = [...(full ? [{ room: o.room - each * (length + cut), count: full }] : []), ...(over ? [{ room: o.room - over * (length + cut), count: 1 }] : []), ...(o.count - full - (over ? 1 : 0) ? [{ room: o.room, count: o.count - full - (over ? 1 : 0) }] : [])];
      open.splice(i, 1, ...next);
      i += next.length - 1;
      left -= full * each + over;
    }
    if (!left) continue;
    const each = Math.floor((stick + cut + 0.01) / (length + cut));
    const full = Math.floor(left / each);
    if (full) open.push({ room: stick - each * (length + cut), count: full });
    if (left % each) open.push({ room: stick - (left % each) * (length + cut), count: 1 });
    sticks += full + (left % each ? 1 : 0);
  }
  return { sticks, joined };
}

/** A placed panel box on a PDF page, for finding shared joints between neighbors. */
export interface PlacedBox {
  page: number;
  box: { minX: number; minY: number; maxX: number; maxY: number };
  width: number;
  height: number;
  out?: boolean;
}

/**
 * Total overlap length (mm) of shared joints between adjacent panels on the same page.
 * Subtracting this once from the sum of all panel perimeters counts each shared joint once.
 * `seams` names each one with the second panel of the pair, as its place in `pieces`.
 */
export function sharedSeams(pieces: PlacedBox[], maxGapMm = 50): { sharedMm: number; joints: number; seams: { of: number; upright: boolean; length: number }[] } {
  const active = pieces.filter((p) => !p.out && p.box.maxX > p.box.minX && p.box.maxY > p.box.minY && p.width > 0 && p.height > 0);
  let sharedMm = 0;
  let joints = 0;
  const seams: { of: number; upright: boolean; length: number }[] = [];
  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    const [axScale, ayScale] = [a.width / (a.box.maxX - a.box.minX), a.height / (a.box.maxY - a.box.minY)];
    for (let j = i + 1; j < active.length; j++) {
      const b = active[j];
      if (b.page !== a.page) continue;
      const [bxScale, byScale] = [b.width / (b.box.maxX - b.box.minX), b.height / (b.box.maxY - b.box.minY)];
      const [xScale, yScale] = [(axScale + bxScale) / 2, (ayScale + byScale) / 2];
      // Vertical joint: horizontally adjacent with overlapping Y interval.
      const xGapPt = Math.max(b.box.minX - a.box.maxX, a.box.minX - b.box.maxX);
      const yOverlapPt = Math.min(a.box.maxY, b.box.maxY) - Math.max(a.box.minY, b.box.minY);
      if (xGapPt >= -2 / xScale && xGapPt * xScale <= maxGapMm && yOverlapPt * yScale > 10) {
        sharedMm += yOverlapPt * yScale;
        joints++;
        seams.push({ of: pieces.indexOf(b), upright: true, length: yOverlapPt * yScale });
        continue;
      }
      // Horizontal joint: vertically adjacent with overlapping X interval.
      const yGapPt = Math.max(b.box.minY - a.box.maxY, a.box.minY - b.box.maxY);
      const xOverlapPt = Math.min(a.box.maxX, b.box.maxX) - Math.max(a.box.minX, b.box.minX);
      if (yGapPt >= -2 / yScale && yGapPt * yScale <= maxGapMm && xOverlapPt * xScale > 10) {
        sharedMm += xOverlapPt * xScale;
        joints++;
        seams.push({ of: pieces.indexOf(b), upright: false, length: xOverlapPt * xScale });
      }
    }
  }
  return { sharedMm, joints, seams };
}

/**
 * Counts convex (outside) and reflex (inside / notch) corners on a closed panel polygon.
 * Winding-independent: works for both clockwise and counter-clockwise rings.
 */
export function cornerPieces(shape: Vec2[]): { outside: number; inside: number } {
  const ring = corners(shape);
  if (ring.length < 3) return { outside: 0, inside: 0 };
  const sign = ringArea(ring) < 0 ? -1 : 1;
  let outside = 0;
  let inside = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[(i + ring.length - 1) % ring.length];
    const b = ring[i];
    const c = ring[(i + 1) % ring.length];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross * sign < -1e-6) inside++;
    else outside++;
  }
  return { outside, inside };
}
