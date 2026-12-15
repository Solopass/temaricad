// Regions with holes: Subtract leaves one shape with a hole, and hatch skips the hole.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Entity } from "../src/kernel/types";
import { booleanSelection } from "../src/state/arrange";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { fillRings } from "../src/kernel/hatch";
import { entityAreaAndPerimeter, findEnclosedRegionWithHoles, groupLoops, ringArea } from "../src/kernel/regionOps";
import { rotateAbout, translateEntity, transformEntity } from "../src/kernel/edit";
import { entityHatch } from "../src/kernel/hatch";
import { toPrims } from "../src/kernel/prims";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";

const S = () => useDocumentStore.getState();
const sq = (id: string, x: number, y: number, w: number, h: number): Entity => ({
  id,
  layerId: "layer-1",
  kind: "polyline",
  closed: true,
  points: [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ],
});
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("Subtract with an island", () => {
  test("gives one polyline with a hole, not two closed polylines", () => {
    add(sq("big", 0, 0, 20, 20), sq("small", 5, 5, 5, 5));
    S().setSelection(["big", "small"]);
    expect(booleanSelection("subtract")).toBe(true);
    const out = S().doc.entities;
    expect(out.length).toBe(1);
    const p = out[0] as Extract<Entity, { kind: "polyline" }>;
    expect(p.holes?.length).toBe(1);
    const m = entityAreaAndPerimeter(p)!;
    expect(m.area).toBeCloseTo(400 - 25, 3);
    expect(m.perimeter).toBeCloseTo(80 + 20, 3);
  });

  test("fill rings are outline then hole, so hatch is even-odd", () => {
    add(sq("big", 0, 0, 20, 20), sq("small", 5, 5, 5, 5));
    S().setSelection(["big", "small"]);
    booleanSelection("subtract");
    const rings = fillRings(S().doc.entities[0])!;
    expect(rings.length).toBe(2);
    const hatch = entityHatch({ ...S().doc.entities[0], style: { fill: "ansi31" } } as Entity, "ansi31", 1)!;
    // No hatch segment has an end point inside the hole.
    for (const [a, b] of hatch.result!.segs)
      for (const q of [a, b]) expect(q.x > 5 + 1e-6 && q.x < 10 - 1e-6 && q.y > 5 + 1e-6 && q.y < 10 - 1e-6).toBe(false);
  });

  test("the hole is drawn, moves and turns with the shape, and can be subtracted again", () => {
    add(sq("big", 0, 0, 20, 20), sq("small", 5, 5, 5, 5));
    S().setSelection(["big", "small"]);
    booleanSelection("subtract");
    const e = S().doc.entities[0] as Extract<Entity, { kind: "polyline" }>;
    expect(toPrims(e).length).toBe(8);
    const moved = translateEntity(e, { x: 100, y: 0 }) as typeof e;
    expect(Math.min(...moved.holes![0].map((q) => q.x))).toBeCloseTo(105);
    const turned = transformEntity(e, rotateAbout({ x: 0, y: 0 }, Math.PI / 2)) as typeof e;
    expect(Math.max(...turned.holes![0].map((q) => q.x))).toBeCloseTo(-5);
    // Cutting a corner out of the holed shape keeps the hole.
    add(sq("cut", 15, 15, 10, 10));
    S().setSelection([e.id, "cut"]);
    expect(booleanSelection("subtract")).toBe(true);
    const r = S().doc.entities[0] as typeof e;
    expect(r.holes?.length).toBe(1);
    expect(entityAreaAndPerimeter(r)!.area).toBeCloseTo(400 - 25 - 25, 3);
  });

  test("a hole survives a save and load round trip", () => {
    add(sq("big", 0, 0, 20, 20), sq("small", 5, 5, 5, 5));
    S().setSelection(["big", "small"]);
    booleanSelection("subtract");
    const back = parseDocument(serializeDocument(S().doc));
    const doc = (back as unknown as { doc: typeof S extends () => infer R ? R extends { doc: infer D } ? D : never : never }).doc;
    expect((doc.entities[0] as { holes?: unknown[] }).holes?.length).toBe(1);
  });
});

describe("groupLoops", () => {
  const ccw = (x: number, y: number, s: number) => [
    { x, y },
    { x: x + s, y },
    { x: x + s, y: y + s },
    { x, y: y + s },
  ];
  test("an island inside a hole is a separate shape", () => {
    const out = groupLoops([ccw(0, 0, 30), [...ccw(5, 5, 20)].reverse(), ccw(10, 10, 5)]);
    expect(out.length).toBe(2);
    expect(out.find((g) => g.holes.length)?.holes.length).toBe(1);
    expect(ringArea(out[0].outer)).toBeGreaterThan(0);
  });
});

describe("Boundary hatch with an island", () => {
  test("the island is cut out of the picked region", () => {
    const es = [sq("big", 0, 0, 20, 20), sq("island", 5, 5, 5, 5)];
    const r = findEnclosedRegionWithHoles({ x: 15, y: 15 }, es)!;
    expect(r.length).toBe(2);
    expect(Math.abs(ringArea(r[0]))).toBeCloseTo(400);
    // Clicking inside the island picks the island itself.
    const inner = findEnclosedRegionWithHoles({ x: 7, y: 7 }, es)!;
    expect(inner.length).toBe(1);
    expect(Math.abs(ringArea(inner[0]))).toBeCloseTo(25);
  });
  test("without an island there is just the outline", () => {
    expect(findEnclosedRegionWithHoles({ x: 5, y: 5 }, [sq("a", 0, 0, 10, 10)])!.length).toBe(1);
  });
});
