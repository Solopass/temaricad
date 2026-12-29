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
