import { describe, expect, test } from "bun:test";
import { lengthenArc, lengthenLine, lengthenPolyline, lengthenSpline } from "../src/kernel/lengthen";
import { splinePrim } from "../src/kernel/prims";
import { effectivePen } from "../src/kernel/linetype";
import { importDxf, exportDxf } from "../src/io/dxfCodec";
import { buildDisplayList } from "../src/io/plot";
import { newDocument } from "../src/state/useDocumentStore";
import type { Entity } from "../src/kernel/types";
import { STANDARDS, dimGeometry } from "../src/kernel/dimensions";

const dxfOf = (entities: string) => `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;

describe("lengthen", () => {
  const line = { id: "l", layerId: "L", kind: "line" as const, a: { x: 0, y: 0 }, b: { x: 100, y: 0 } };
  test("delta, percent, and total move the chosen end", () => {
    expect(lengthenLine(line, "b", "delta", 25)!.b.x).toBeCloseTo(125, 6);
    expect(lengthenLine(line, "b", "percent", 50)!.b.x).toBeCloseTo(50, 6);
    expect(lengthenLine(line, "a", "total", 40)!.a.x).toBeCloseTo(60, 6);
  });
  test("dynamic lengthens along the line toward the cursor", () => {
    const next = lengthenLine(line, "b", "dynamic", 0, { x: 80, y: 30 })!;
    expect(next.b.x).toBeCloseTo(80, 6);
    expect(next.b.y).toBeCloseTo(0, 6);
    expect(next.a).toEqual(line.a);
  });
  test("an arc grows from the end that was picked", () => {
    const arc = { id: "a", layerId: "L", kind: "arc" as const, center: { x: 0, y: 0 }, r: 10, start: 0, end: Math.PI / 2 };
    const next = lengthenArc(arc, "end", "percent", 200)!;
    expect(next.end).toBeCloseTo(Math.PI, 6);
    expect(next.r).toBe(10);
  });
  test("an open polyline lengthens its end segment, including a bulge", () => {
    const poly = {
      id: "p",
      layerId: "L",
      kind: "polyline" as const,
      closed: false,
      points: [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 40, y: 30 },
      ],
    };
    const straight = lengthenPolyline(poly, "end", "delta", 10)!;
    expect(straight.points[2]).toEqual({ x: 40, y: 40 });
    expect(straight.points[0]).toEqual(poly.points[0]);
    const bulged = {
      ...poly,
      points: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
      ],
      bulges: [0.4],
    };
    const grown = lengthenPolyline(bulged, "end", "percent", 150)!;
    expect(grown.bulges?.[0]).toBeGreaterThan(0.4);
    expect(grown.points[0]).toEqual(bulged.points[0]);
    expect(grown.points[1].x).not.toBeCloseTo(20, 3);
    expect(lengthenPolyline({ ...poly, closed: true }, "end", "delta", 10)).toBeNull();
  });
  test("an open spline grows along its end tangent to the requested length", () => {
    const spline = {
      id: "s",
      layerId: "L",
      kind: "spline" as const,
      mode: "bspline" as const,
      closed: false,
      points: [
        { x: 0, y: 0 },
        { x: 30, y: 40 },
        { x: 70, y: 10 },
        { x: 100, y: 0 },
      ],
    };
    const before = splinePrim(spline)!.pts;
    const len = (pts: { x: number; y: number }[]) => pts.reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);
    const current = len(before);
    const next = lengthenSpline(spline, "end", "delta", 25)!;
    const after = len(splinePrim(next)!.pts);
    expect(after).toBeCloseTo(current + 25, 0);
    expect(next.points[0]).toEqual(spline.points[0]);
    expect(lengthenSpline({ ...spline, closed: true }, "end", "delta", 10)).toBeNull();
  });
});

describe("foreign dimensions and layer plot settings", () => {
  test("a standard horizontal DIMENSION becomes an editable dimension", () => {
    const r = importDxf(
      dxfOf("0\nDIMENSION\n8\n0\n10\n50\n20\n20\n30\n0\n13\n0\n23\n0\n33\n0\n14\n100\n24\n0\n34\n0\n70\n0\n50\n0\n1\nWIDTH\n"),
    );
    const d = r.doc.entities.find((e) => e.kind === "dimension");
    expect(d?.kind).toBe("dimension");
    if (d?.kind === "dimension") {
      expect(d.dimType).toBe("horizontal");
      expect(d.textOverride).toBe("WIDTH");
      expect(dimGeometry(d, 1, STANDARDS.ANSI, "mm").value).toBeCloseTo(100, 3);
    }
  });

  test("freeze, plot off, and lineweight round-trip and affect the plot", () => {
    const doc = newDocument();
    doc.units = "mm";
    doc.layers[0].frozen = true;
    doc.layers[0].plot = false;
    doc.layers[0].lineWeight = 0.7;
    const line: Entity = { id: "l", layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
    doc.entities = [line];
    const back = importDxf(exportDxf(doc, {}));
    const layer = back.doc.layers.find((l) => /layer/i.test(l.name));
    expect(layer?.frozen).toBe(true);
    expect(layer?.plot).toBe(false);
    expect(layer?.lineWeight).toBeCloseTo(0.7, 2);
    expect(effectivePen(undefined, 0.7)).toBe(0.7);
    const shown = buildDisplayList({ ...doc, layers: [{ ...doc.layers[0], frozen: false, plot: true }] }, {}, 1);
    expect(shown.marks.some((m) => m.t === "stroke" && m.pen === 0.7)).toBe(true);
    const hidden = buildDisplayList(doc, {}, 1);
    expect(hidden.marks.filter((m) => m.t === "stroke")).toHaveLength(0);
  });
});
