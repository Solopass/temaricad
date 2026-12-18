// Pass-7 audit: splitAllSegments keeps each input segment a gap-free chain, and extendToBar
// refuses no-op and zero-length results.
import { describe, expect, test } from "bun:test";
import type { WallEntity } from "../src/kernel";
import { splitAllSegments } from "../src/kernel/regionOps";
import { extendToBar } from "../src/kernel/wallSolver";

type P = { x: number; y: number };
const SNAP = 1e-5;
const onX = (pieces: [P, P][]) => pieces.filter(([p, q]) => Math.abs(p.y) < 1e-9 && Math.abs(q.y) < 1e-9).map(([p, q]) => [Math.min(p.x, q.x), Math.max(p.x, q.x)] as const).sort((a, b) => a[0] - b[0]);

describe("splitAllSegments", () => {
  test("a cluster of cuts closer than SNAP does not open a gap", () => {
    const base: [P, P] = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
    // Ten crossings 0.6 * SNAP apart: each step is too short to emit, but together they span > SNAP.
    const cutters: [P, P][] = Array.from({ length: 10 }, (_, k) => [{ x: 0.5 + k * 0.6 * SNAP, y: -1 }, { x: 0.5 + k * 0.6 * SNAP, y: 1 }]);
    const pieces = onX(splitAllSegments([base, ...cutters]));
    expect(pieces[0][0]).toBe(0);
    expect(pieces[pieces.length - 1][1]).toBe(1);
    for (let i = 1; i < pieces.length; i++) expect(Math.abs(pieces[i][0] - pieces[i - 1][1])).toBeLessThanOrEqual(SNAP);
  });

  test("a cut 0.05 mm from the end of a 100 m segment is kept", () => {
    const base: [P, P] = [{ x: 0, y: 0 }, { x: 100_000, y: 0 }];
    const cutter: [P, P] = [{ x: 99_999.95, y: -10 }, { x: 99_999.95, y: 10 }];
    const pieces = onX(splitAllSegments([base, cutter]));
    expect(pieces.length).toBe(2);
    expect(pieces[0][1]).toBeCloseTo(99_999.95, 6);
    expect(pieces[1][1]).toBe(100_000);
  });

  test("a sub-SNAP tail folds into the last piece so the segment still ends at its endpoint", () => {
    const base: [P, P] = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
    const cutter: [P, P] = [{ x: 1 - 0.5 * SNAP, y: -1 }, { x: 1 - 0.5 * SNAP, y: 1 }];
    const pieces = onX(splitAllSegments([base, cutter]));
    expect(pieces).toEqual([[0, 1]]);
  });
});

const wall = (id: string, a: [number, number], b: [number, number]): WallEntity =>
  ({ id, layerId: "layer-1", kind: "wall", a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, thickness: 200, justify: "center" }) as WallEntity;

describe("extendToBar", () => {
  const bar = wall("bar", [0, 1000], [5000, 1000]);
  test("a stem already ending on the bar centreline is a no-op (null)", () => {
    expect(extendToBar(wall("s", [2000, 1000], [2000, 3000]), bar)).toBeNull();
    expect(extendToBar(wall("s", [2000, 3000], [2000, 1000]), bar)).toBeNull();
  });
  test("a short stem whose far end sits on the bar is not collapsed to zero length", () => {
    // 150 long (< thickness), its b end on the centreline; snapping a there would collapse it.
    expect(extendToBar(wall("s", [2000, 1150], [2000, 1000]), bar)).toBeNull();
  });
  test("a stem short of the bar still extends", () => {
    const out = extendToBar(wall("s", [2000, 1100], [2000, 3000]), bar)!;
    expect(out.a.y).toBeCloseTo(1000, 6);
  });
});
