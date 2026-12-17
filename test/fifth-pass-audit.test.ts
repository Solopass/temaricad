// Fifth-pass audit: concave lasso selection, semicircular HATCH bulges, closestOnPrim on curves.
import { describe, expect, test } from "bun:test";
import { newDocument, buildIndex } from "../src/api/session";
import { importDxf } from "../src/io/dxfCodec";
import { closestOnPrim, primPoint, type Prim } from "../src/kernel/prims";
import { dist } from "../src/kernel/vec";
import { entitiesInPolygon } from "../src/tools/runtime";
import type { Entity } from "../src/kernel/types";

describe("lasso / polygon selection with a concave outline", () => {
  // A C shape open to the right: the notch is x 20..100, y 20..80.
  const C = [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 20, y: 20 },
    { x: 20, y: 80 }, { x: 100, y: 80 }, { x: 100, y: 100 }, { x: 0, y: 100 },
  ];
  const doc = newDocument();
  const L = doc.layers[0].id;
  const k = buildIndex(doc).ctx?.layerScale?.(L) ?? 1; // annotation scale applied to text heights
  doc.entities.push(
    // Both ends in the C's arms, middle crosses the notch (outside).
    { id: "cross", layerId: L, kind: "line", a: { x: 50, y: 10 }, b: { x: 50, y: 90 } } as Entity,
    // Fully inside the spine.
    { id: "inside", layerId: L, kind: "line", a: { x: 5, y: 10 }, b: { x: 5, y: 90 } } as Entity,
    // Text whose corners sit in both arms but whose box spans the notch.
    { id: "tall", layerId: L, kind: "text", position: { x: 30, y: 26 }, text: "I", height: 80 / k, rotation: 0, align: "left" } as Entity,
  );
  const index = buildIndex(doc);
  test("a line leaving the polygon between its ends is not selected", () => {
    const ids = entitiesInPolygon(C, index, () => true);
    expect(ids).toContain("inside");
    expect(ids).not.toContain("cross");
  });
  test("a text box crossing the notch is not selected", () => {
    expect(entitiesInPolygon(C, index, () => true)).not.toContain("tall");
  });
  test("a very long freehand lasso does not overflow the stack", () => {
    const n = 300_000;
    const big = Array.from({ length: n }, (_, i) => ({ x: 50 + 200 * Math.cos((2 * Math.PI * i) / n), y: 50 + 200 * Math.sin((2 * Math.PI * i) / n) }));
    expect(() => entitiesInPolygon(big, index, () => true)).not.toThrow();
  });
});

describe("HATCH boundary bulges", () => {
  const raw = (...v: (string | number)[]) => v.map(String).join("\n");
  const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
  const hatch = (bulge: number) =>
    [
      section("HEADER", 9, "$INSUNITS", 70, 4),
      section("ENTITIES", 0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, 92, 3, 72, 1, 73, 1, 93, 2, 10, 0, 20, 0, 42, bulge, 10, 10, 20, 0, 42, 0, 97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0),
      raw(0, "EOF"),
    ].join("\n");
  const ring = (bulge: number) => (importDxf(hatch(bulge)).doc.entities[0] as Extract<Entity, { kind: "polygon" }>).points;
  for (const b of [1, -1]) {
    test(`semicircle with bulge ${b} is centred on the chord`, () => {
      const pts = ring(b);
      expect(pts.length).toBeGreaterThan(8);
      for (const p of pts) expect(Math.hypot(p.x - 5, p.y)).toBeCloseTo(5, 9);
      const side = pts.filter((p) => Math.abs(p.y) > 1e-6).every((p) => Math.sign(p.y) === -b);
      expect(side).toBe(true); // positive bulge = CCW from (0,0) to (10,0) = below the chord
    });
  }
  test("a near-full-circle bulge keeps the right radius", () => {
    const b = 50; // theta close to 2π
    const r = (10 * (1 + b * b)) / (4 * b);
    for (const p of ring(b)) expect(Math.hypot(p.x - 5, p.y - (10 * (1 - b * b)) / (4 * b))).toBeCloseTo(r, 6);
  });
});

describe("closestOnPrim on curves", () => {
  const brute = (p: Prim, q: { x: number; y: number }, lo: number, hi: number) => {
    let best = Infinity;
    for (let i = 0; i <= 200_000; i++) best = Math.min(best, dist(primPoint(p, lo + ((hi - lo) * i) / 200_000), q));
    return best;
  };
  test("an inside point on the chord side gets the refined foot, not the coarse vertex", () => {
    const e: Prim = { t: "ell", c: { x: 0, y: 0 }, rx: 1000, ry: 400, rot: 0, start: 0, sweep: 2 * Math.PI };
    for (let k = 1; k < 40; k++) {
      const a = (2 * Math.PI * k) / 40 + 0.0137;
      const q = { x: 990 * Math.cos(a), y: 395 * Math.sin(a) };
      const h = closestOnPrim(e, q);
      expect(dist(primPoint(e, h.u), h.point)).toBeLessThan(1e-9);
      expect(h.distance).toBeLessThanOrEqual(brute(e, q, a - 0.2, a + 0.2) + 1e-9);
    }
  });
});
