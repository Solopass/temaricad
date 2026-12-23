// Lining up and spacing boxes: how far each has to move. Pure arithmetic on bounding boxes.
import type { BBox } from "./types";
import type { Vec2 } from "./vec";

export interface ArrangeOptions {
  /** row: left to right. column: top to bottom. Without it, each box is only aligned. */
  direction?: "row" | "column";
  /** Space between neighbours. Without it, the space is shared out evenly. */
  gap?: number;
  /** Stay within this box. */
  inside?: BBox;
  /** Distance kept from the edges of `inside`. */
  margin?: number;
  alignX?: "left" | "center" | "right";
  alignY?: "bottom" | "middle" | "top";
}

/** The move for each box, and the gap that was used. Throws an Error in plain words when they don't fit. */
export function arrangeBoxes(boxes: BBox[], o: ArrangeOptions): { moves: Vec2[]; gap?: number } {
  const moves: Vec2[] = boxes.map(() => ({ x: 0, y: 0 }));
  const frame = o.inside ?? boxes[0];
  const margin = o.margin ?? 0;
  // Along one axis: put a span of this size at the start, middle or end of the frame.
  const seat = (size: number, lo: number, hi: number, where: number) => lo + margin + (hi - lo - 2 * margin - size) * where;
  const xAt = { left: 0, center: 0.5, right: 1 };
  const yAt = { bottom: 0, middle: 0.5, top: 1 };
  if (o.direction !== "row" && o.alignX) boxes.forEach((b, i) => (moves[i].x = seat(b.maxX - b.minX, frame.minX, frame.maxX, xAt[o.alignX!]) - b.minX));
  if (o.direction !== "column" && o.alignY) boxes.forEach((b, i) => (moves[i].y = seat(b.maxY - b.minY, frame.minY, frame.maxY, yAt[o.alignY!]) - b.minY));
  if (!o.direction) return { moves };

  const row = o.direction === "row";
  // Measured along the direction of travel: rightwards for a row, downwards for a column.
  const span = (b: BBox) => (row ? { a: b.minX, b: b.maxX } : { a: -b.maxY, b: -b.minY });
  const spans = boxes.map(span);
  const total = spans.reduce((n, s) => n + s.b - s.a, 0);
  const n = boxes.length;
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const cross = row ? "wide" : "high";
  let gap = o.gap;
  let start: number;
  if (o.inside) {
    const f = span(o.inside);
    const room = f.b - f.a - 2 * margin;
    if (gap === undefined) {
      // No margin given: the space at both ends is the same as between neighbours.
      if (o.margin === undefined) gap = (room - total) / (n + 1);
      else gap = n > 1 ? (room - total) / (n - 1) : 0;
      if (room - total < -1e-6) throw new Error(`They don't fit: together they are ${r(total)} mm ${cross} and there is ${r(room)} mm`);
      start = o.margin === undefined ? f.a + gap : n > 1 ? f.a + margin : f.a + margin + (room - total) / 2;
    } else {
      const size = total + gap * (n - 1);
      if (size > room + 1e-6) throw new Error(`They don't fit: with ${r(gap)} mm gaps they are ${r(size)} mm ${cross} and there is ${r(room)} mm`);
      const where = row ? xAt[o.alignX ?? "center"] : 1 - yAt[o.alignY ?? "middle"];
      start = f.a + margin + (room - size) * where;
    }
  } else {
    start = spans[0].a;
    if (gap === undefined) {
      // The outer two stay where they are.
      start = Math.min(...spans.map((s) => s.a));
      const room = Math.max(...spans.map((s) => s.b)) - start;
      gap = n > 1 ? (room - total) / (n - 1) : 0;
      if (gap < -1e-6) throw new Error(`They overlap: together they are ${r(total)} mm ${cross} but take up only ${r(room)} mm. Give a gap`);
    }
  }
  let at = start;
  spans.forEach((s, i) => {
    const d = at - s.a;
    if (row) moves[i].x = d;
    else moves[i].y = -d;
    at += s.b - s.a + gap!;
  });
  return { moves, gap };
}
