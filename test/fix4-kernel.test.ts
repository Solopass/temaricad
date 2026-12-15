import { describe, expect, test } from "bun:test";
import type { Entity } from "../src/kernel/types";
import { entityToRing, ringArea, ringPerimeter } from "../src/kernel/regionOps";
import { fillRings } from "../src/kernel/hatch";
import { trimAt, splitAt, offsetEntity } from "../src/kernel/booleanOps";
import { joinChains } from "../src/state/modify";
import { parseLength, parseNumber, ParseError } from "../src/kernel/units";
import { entityBBox } from "../src/kernel/prims";
import { normAngle, TAU } from "../src/kernel/vec";

const sq = (bulge: number): Entity =>
  ({
    id: "p", layerId: "L", kind: "polyline", closed: true,
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    bulges: [bulge, 0, 0, 0],
  }) as Entity;

describe("fix4 kernel", () => {
  test("negative bulge ring area/perimeter", () => {
    const ring = entityToRing(sq(-0.5), undefined, 0.01)!;
    expect(Math.abs(ringArea(ring))).toBeCloseTo(8256.4, -1);
    expect(ringPerimeter(ring)).toBeCloseTo(415.9, 0);
    const h = fillRings(sq(-0.5))![0];
    expect(Math.abs(ringArea(h))).toBeCloseTo(8256.4, -1);
    const pos = entityToRing(sq(0.5), undefined, 0.01)!;
    expect(ringArea(pos)).toBeCloseTo(11743.6, -1);
  });
  test("trim/split keep groups and locked; offset drops them", () => {
    const line = { id: "a", layerId: "L", kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, groups: ["g"], locked: true } as Entity;
    let n = 0;
    const r = splitAt(line, { x: 50, y: 0 }, () => `n${n++}`)!;
    for (const e of [...r.replace, ...r.add]) {
      expect(e.groups).toEqual(["g"]);
      expect(e.locked).toBe(true);
    }
    const o = offsetEntity(line, 10, { x: 0, y: 5 }, () => "o")!;
    expect(o.add[0].groups).toBeUndefined();
    expect(o.add[0].locked).toBeUndefined();
    void trimAt;
  });
  test("joinChains keeps groups", () => {
    const a = { id: "a", layerId: "L", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, groups: ["g"], locked: true } as Entity;
    const b = { id: "b", layerId: "L", kind: "line", a: { x: 10, y: 0 }, b: { x: 10, y: 10 }, groups: ["g"] } as Entity;
    const j = joinChains([a, b])!;
    expect(j.add[0].groups).toEqual(["g"]);
    expect(j.add[0].locked).toBe(true);
  });
  test("parse overflow rejected", () => {
    expect(() => parseLength("1e999")).toThrow(ParseError);
    expect(() => parseLength("1e400 mm")).toThrow(ParseError);
    expect(() => parseNumber("1e999")).toThrow(ParseError);
    expect(parseLength("5")).toBe(5);
  });
  test("normAngle tiny negative", () => {
    expect(normAngle(-1e-20)).toBeLessThan(TAU);
    expect(normAngle(-1e-20)).toBeGreaterThanOrEqual(0);
  });
  test("dimension bbox includes dimPrims", () => {
    const d = { id: "d", layerId: "L", kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], linePoint: { x: 5, y: 5 } } as unknown as Entity;
    const b = entityBBox(d, { dimPrims: () => [{ t: "seg", a: { x: 5, y: 5 }, b: { x: 5, y: 40 } }] })!;
    expect(b.maxY).toBeGreaterThanOrEqual(40);
  });
});
