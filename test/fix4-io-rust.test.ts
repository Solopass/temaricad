import { describe, expect, test } from "bun:test";
import { FileFormatError, parseDocument, serializeDocument } from "../src/io/nativeJson";
import { newDocument } from "../src/api/session";
import { viewportMarks } from "../src/io/layoutPlot";
import { plotPdf, sheetLayout } from "../src/io/pdfPlotter";
import { pdfString } from "../src/io/pdfWriter";
import { exportSvg } from "../src/io/svgExporter";

const wrap = (document: unknown) => JSON.stringify({ format: "tcad", app: "x", savedAt: "", document });

describe("parseDocument hardening", () => {
  test("non-object JSON throws FileFormatError", () => {
    for (const t of ["null", "5", "[]", '"s"', wrap(null), wrap(5), wrap([])]) expect(() => parseDocument(t)).toThrow(FileFormatError);
  });
  test("bad style/layer colors are dropped", () => {
    const d = newDocument();
    const layer = { ...d.layers[0], color: 5, dash: 7 };
    const line = { id: "e1", layerId: layer.id, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, style: { color: 3, dash: {}, penWeight: "x", fill: 1, fillScale: -1 } };
    const r = parseDocument(wrap({ ...d, layers: [layer], entities: [line] }));
    expect(r.doc.entities[0].style).toEqual({});
    expect(r.doc.layers[0].color).toBeUndefined();
    expect(r.doc.layers[0].dash).toBeUndefined();
  });
  test("dimension refs match points length", () => {
    const d = newDocument();
    const dim = { id: "d1", layerId: d.layers[0].id, kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], linePoint: { x: 0, y: 1 }, refs: [null, null, null, null] };
    const r = parseDocument(wrap({ ...d, entities: [dim] }));
    expect((r.doc.entities[0] as unknown as { refs: unknown[] }).refs.length).toBe(2);
    const d2 = { ...dim, refs: undefined };
    expect((parseDocument(wrap({ ...d, entities: [d2] })).doc.entities[0] as unknown as { refs: unknown[] }).refs.length).toBe(2);
  });
  test("round trip still works", () => {
    expect(parseDocument(serializeDocument(newDocument())).warnings).toEqual([]);
  });
});

describe("viewport clipping of closed marks", () => {
  const vp = { id: "v", x: 0, y: 0, w: 10, h: 10, cx: 5, cy: 5, scale: 1 };
  const ring = (pts: [number, number][]) => ({ t: "stroke" as const, pts: pts.map(([x, y]) => ({ x, y })), closed: true, pen: 0.2, color: "#000" });
  test("a ring inside stays one closed mark", () => {
    const out = viewportMarks([ring([[2, 2], [8, 2], [8, 8], [2, 8]])], vp);
    expect(out.length).toBe(1);
    expect((out[0] as { closed: boolean; pts: unknown[] }).closed).toBe(true);
    expect((out[0] as { pts: unknown[] }).pts.length).toBe(4);
  });
  test("a ring cut by the viewport gets its closing edge clipped and is open", () => {
    // Closing edge (8,8)->(2,8)... ring extends beyond the right side; closing edge lies outside.
    const out = viewportMarks([ring([[5, 2], [20, 2], [20, 8], [5, 8]])], vp);
    expect(out.length).toBeGreaterThan(0);
    for (const m of out) {
      const s = m as { closed: boolean; pts: { x: number }[] };
      expect(s.closed).toBe(false);
      for (const p of s.pts) expect(p.x).toBeLessThanOrEqual(10 + 1e-9);
    }
    // The closing edge (5,8)->(5,2) is inside and must appear.
    const all = out.flatMap((m) => (m as { pts: { x: number; y: number }[] }).pts);
    expect(all.some((p) => p.x === 5 && p.y === 8)).toBe(true);
  });
});

describe("pdf plot validation", () => {
  const o = { paper: { w: 210, h: 297 }, landscape: false, scale: 1 } as never;
  const b = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  test("bad scale or margin throws", () => {
    expect(() => sheetLayout(b, { ...(o as object), scale: NaN } as never)).toThrow();
    expect(() => sheetLayout(b, { ...(o as object), scale: 0 } as never)).toThrow();
    expect(() => sheetLayout(b, { ...(o as object), scale: -2 } as never)).toThrow();
    expect(() => sheetLayout(b, { ...(o as object), margin: 500 } as never)).toThrow();
    expect(() => sheetLayout(b, { ...(o as object), margin: NaN } as never)).toThrow();
    expect(sheetLayout(b, o).cols).toBe(1);
  });
  test("non-string color does not crash plotPdf", () => {
    const dl = { marks: [{ t: "stroke", pts: [{ x: 0, y: 0 }, { x: 5, y: 5 }], closed: false, pen: 0.2, color: 5 }], bbox: b } as never;
    expect(() => plotPdf(dl, o)).not.toThrow();
  });
});

describe("string escaping", () => {
  test("pdfString avoids raw C1 bytes", () => {
    expect(pdfString("a\u0085b")).toBe("(a?b)");
    expect(pdfString("a→b")).toBe("(a?b)");
  });
  test("svg text drops XML-illegal control chars", () => {
    const svg = exportSvg({ marks: [{ t: "text", pos: { x: 0, y: 0 }, str: "a\x0bb", height: 3, angle: 0, align: "left", color: "#000" }], bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 } } as never, { paper: { w: 100, h: 100 }, landscape: false } as never);
    expect(svg.includes("\x0b")).toBe(false);
    expect(svg).toContain("ab");
  });
});
