// A panel unfolded from what each side adds to the sheet: the blank, the notches in the corners, and where nothing folds.
import { expect, test } from "bun:test";
import { foldedPattern } from "../src/kernel/flatPattern";
import type { Vec2 } from "../src/kernel/vec";

const ring = (...p: [number, number][]): Vec2[] => p.map(([x, y]) => ({ x, y }));
const area = (r: Vec2[]) => r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * p.y, 0) / 2;
const has = (r: Vec2[], x: number, y: number) => r.some((p) => Math.hypot(p.x - x, p.y - y) < 1e-6);
const rect = ring([0, 0], [1000, 0], [1000, 500], [0, 500]);

test("a rectangle with the same fold on every side", () => {
  const f = foldedPattern([rect], { left: 25, right: 25, top: 25, bottom: 25 });
  expect(f.box).toEqual({ x0: -25, y0: -25, x1: 1025, y1: 525 });
  // The edges at the top and bottom stop 4 mm short, so that those at the sides fit behind them.
  expect(area(f.outer)).toBeCloseTo(500_000 + 2 * 25 * 992 + 2 * 25 * 500, 6);
  expect(f.folds).toHaveLength(4);
  expect(f.clash).toBeUndefined();
  // What a fold takes off moves the grooves into the face, not the blank.
  const g = foldedPattern([rect], { left: 25, right: 25, top: 25, bottom: 25 }, 2);
  expect(g.box).toEqual(f.box);
  expect(g.folds.map((q) => q.a.y)).toContain(1);
});

test("sides without a fold stay as they are, and the edges beside them run to the end", () => {
  const f = foldedPattern([rect], { left: 0, right: 0, top: 30, bottom: 0 });
  expect(f.outer).toHaveLength(4);
  expect(f.box).toEqual({ x0: 0, y0: 0, x1: 1000, y1: 530 });
  expect(area(f.outer)).toBe(530_000);
  expect(f.folds).toHaveLength(1);
  const g = foldedPattern([rect], { left: 20, right: 0, top: 30, bottom: 0 }, 2);
  expect(g.box).toEqual({ x0: -20, y0: 0, x1: 1000, y1: 530 });
  expect(area(g.outer)).toBeLessThan(500_000 + 30 * 1000 + 20 * 500);
  expect(area(g.outer)).toBeGreaterThan(500_000 + 30 * 990 + 20 * 495);
});

test("in a notch both edges fold apart along a cut from the drilled hole", () => {
  // The upper right corner is cut out: its edges face right and up.
  const notched = ring([0, 0], [1000, 0], [1000, 300], [700, 300], [700, 500], [0, 500]);
  const f = foldedPattern([notched], { left: 25, right: 40, top: 10, bottom: 25 });
  expect(f.clash).toBeUndefined();
  expect(f.slits).toEqual([[{ x: 700, y: 300 }, { x: 740, y: 310 }]]);
  expect(f.reliefs).toEqual([{ x: 700, y: 300 }]);
  expect(has(f.outer, 740, 310)).toBe(true);
  const one = foldedPattern([notched], { left: 0, right: 40, top: 0, bottom: 0 });
  // Cut loose from the edge that doesn't fold.
  expect(one.slits).toEqual([[{ x: 700, y: 300 }, { x: 740, y: 300 }]]);
  expect(area(one.outer)).toBeCloseTo(area(notched) + 40 * 300 + 40 * 200, 6);
  expect(foldedPattern([notched], { left: 0, right: 0, top: 0, bottom: 0 }).outer).toEqual(notched);
  // The same amounts all around give what a single amount gives.
  const even = foldedPattern([notched], { left: 25, right: 25, top: 25, bottom: 25 });
  expect(even.slits[0][1]).toEqual({ x: 725, y: 325 });
});

test("a window folds inwards, and what doesn't fit is said", () => {
  const window = ring([400, 200], [400, 300], [600, 300], [600, 200]);
  const f = foldedPattern([rect, window], { left: 25, right: 25, top: 25, bottom: 25 });
  expect(Math.abs(area(f.holes[0]))).toBeCloseTo(150 * 50, 6);
  expect(f.slits).toHaveLength(4);
  expect(foldedPattern([rect, window], { left: 60, right: 60, top: 60, bottom: 60 }).clash).toBe(true);
  // A slanted inside corner between edges that fold differently is not worked out.
  const slope = ring([0, 0], [1000, 0], [1000, 200], [600, 300], [600, 500], [0, 500]);
  expect(foldedPattern([slope], { left: 25, right: 25, top: 10, bottom: 25 }).clash).toBe(true);
});
