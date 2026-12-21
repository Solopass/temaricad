// Clockwise HATCH edges store their angles mirrored: 0 to 90 degrees runs from 0 down to -90.
import { describe, expect, test } from "bun:test";
import { importDxf } from "../src/io/dxfCodec";

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
/** A quarter disc below and right of the origin: one curved edge, then two straight ones back to its start. */
const quarter = (curve: (string | number)[], endY: number) =>
  raw(0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
    0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, 92, 1, 93, 3, ...curve,
    72, 1, 10, 0, 20, endY, 11, 0, 21, 0, 72, 1, 10, 0, 20, 0, 11, 10, 21, 0,
    97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0, 0, "ENDSEC", 0, "EOF");
const points = (dxf: string) => importDxf(dxf).doc.entities.flatMap((e) => (e.kind === "polygon" || e.kind === "polyline" ? e.points : []));
const area = (p: { x: number; y: number }[]) => Math.abs(p.reduce((n, a, i) => n + a.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * a.y, 0) / 2);

describe("clockwise HATCH edges", () => {
  for (const [a0, a1] of [[0, 90], [360, 450]]) {
    test(`arc ${a0} to ${a1} sweeps a quarter below the centre`, () => {
      const p = points(quarter([72, 2, 10, 0, 20, 0, 40, 10, 50, a0, 51, a1, 73, 0], -10));
      expect(Math.max(...p.map((q) => q.y))).toBeCloseTo(0, 6);
      expect(Math.min(...p.map((q) => q.x))).toBeCloseTo(0, 6);
      expect(area(p)).toBeGreaterThan(77);
      expect(area(p)).toBeLessThan(79);
    });
  }
  test("ellipse edge is mirrored the same way", () => {
    const p = points(quarter([72, 3, 10, 0, 20, 0, 11, 10, 21, 0, 40, 0.5, 50, 0, 51, 90, 73, 0], -5));
    expect(Math.max(...p.map((q) => q.y))).toBeCloseTo(0, 6);
    expect(Math.min(...p.map((q) => q.x))).toBeCloseTo(0, 6);
    expect(area(p)).toBeGreaterThan(38);
    expect(area(p)).toBeLessThan(40);
  });
});
