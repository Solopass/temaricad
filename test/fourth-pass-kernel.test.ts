// Fourth-pass audit regressions: kernel bbox/intersection/region/dimension fixes, symbol usage, grid loops.
import { describe, expect, test } from "bun:test";
import type { Entity } from "../src/kernel/types";
import { entityBBox, type Prim } from "../src/kernel/prims";
import { intersectPrims } from "../src/kernel/intersections";
import { booleanPolygons } from "../src/kernel/regionOps";
import { relocateLinePoint } from "../src/kernel/dimensions";
import { symbolInUse } from "../src/state/symbols";
import { newDocument } from "../src/state/useDocumentStore";
import { drawGrid, CLASSIC } from "../src/canvas/render";
import { recordingContext } from "./dom/setup";

const dim = (over: Record<string, unknown>) =>
  ({ id: "d", layerId: "L", kind: "dimension", refs: [null, null], ...over }) as unknown as Extract<Entity, { kind: "dimension" }>;

describe("entityBBox dimension", () => {
  test("builds the dimension primitives once", () => {
    let calls = 0;
    const d = dim({ dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 20 } });
    const b = entityBBox(d, { dimPrims: () => (calls++, [{ t: "seg", a: { x: -5, y: 0 }, b: { x: 105, y: 30 } } as Prim]) });
    expect(calls).toBe(1);
    expect(b).toEqual({ minX: -5, minY: 0, maxX: 105, maxY: 30 });
  });
});

describe("curveCurve tangent seeds", () => {
  test("ellipse touching a circle at one point", () => {
    const ell: Prim = { t: "ell", c: { x: 0, y: 0 }, rx: 100, ry: 50, rot: 0, start: 0, sweep: Math.PI * 2 };
    const circ: Prim = { t: "arc", c: { x: 0, y: 60 }, r: 10, start: 0, sweep: Math.PI * 2 };
    const hits = intersectPrims(ell, circ);
    expect(hits.length).toBe(1);
    expect(hits[0].point.x).toBeCloseTo(0, 3);
    expect(hits[0].point.y).toBeCloseTo(50, 3);
  });
});

describe("splitAllSegments far from the origin", () => {
  test("overlapping squares at 1e7 still intersect", () => {
    const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
    const o = 1e7;
    const r = booleanPolygons([sq(o, o, 10)], [sq(o + 5, o + 5, 10)], "intersect");
    expect(r.length).toBe(1);
    const xs = r[0].map((p) => p.x);
    const ys = r[0].map((p) => p.y);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([o + 5, o + 10, o + 5, o + 10]);
  });
});

describe("relocateLinePoint max side", () => {
  test("horizontal dimension above the span follows the upper point", () => {
    const d = dim({ dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 20 } });
    expect(relocateLinePoint(d, [{ x: 0, y: 0 }, { x: 100, y: 10 }]).y).toBe(30);
    const below = dim({ dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: -20 } });
    expect(relocateLinePoint(below, [{ x: 0, y: -10 }, { x: 100, y: 0 }]).y).toBe(-30);
  });
  test("vertical dimension on the right follows the rightmost point", () => {
    const d = dim({ dimType: "vertical", points: [{ x: 0, y: 0 }, { x: 0, y: 100 }], linePoint: { x: 20, y: 50 } });
    expect(relocateLinePoint(d, [{ x: 0, y: 0 }, { x: 10, y: 100 }]).x).toBe(30);
  });
});

describe("symbolInUse", () => {
  const def = (id: string, refs: string[]) => ({
    id,
    name: id,
    origin: { x: 0, y: 0 },
    entities: refs.map((r, i) => ({ id: `${id}${i}`, layerId: "L", kind: "symbol", symbolId: r, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 })) as Entity[],
  });
  test("unreferenced cycles are not in use; reachable ones are", () => {
    const doc = newDocument();
    doc.symbols = [def("self", ["self"]), def("a", ["b"]), def("b", ["a"])];
    expect(symbolInUse(doc, "self")).toBe(false);
    expect(symbolInUse(doc, "a")).toBe(false);
    doc.entities = [{ id: "i", layerId: "L", kind: "symbol", symbolId: "a", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity];
    expect(symbolInUse(doc, "a")).toBe(true);
    expect(symbolInUse(doc, "b")).toBe(true);
    expect(symbolInUse(doc, "self")).toBe(false);
  });
});

describe("drawGrid at extreme offsets", () => {
  test("terminates and draws a bounded number of lines", () => {
    const ctx = recordingContext();
    const cam = { cx: 1e15, cy: 1e15, zoom: 1e-9, width: 800, height: 600 };
    drawGrid(ctx, cam as never, CLASSIC, 1e-6, true);
    expect(ctx.calls.filter(([n]) => n === "moveTo").length).toBeLessThanOrEqual(4 * 5000 + 10);
  });
});
