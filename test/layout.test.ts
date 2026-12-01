import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { addLayout, modelToPaper, paperToModel, updateLayout, useLayoutStore } from "../src/state/layouts";
import { layoutDisplayList } from "../src/io/layoutPlot";
import { plotPaper } from "../src/io/pdfPlotter";
import { PAPER_SIZES } from "../src/io/plot";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { titleBlockLocal } from "../src/state/titleBlock";
import { paperMm, normalizeSheet } from "../src/state/sheetModel";
import type { Entity, PaperViewport } from "../src/kernel/types";

beforeEach(() => {
  useDocumentStore.getState().load(newDocument());
  useLayoutStore.getState().setActive(null);
});

const vp = (over: Partial<PaperViewport> = {}): PaperViewport => ({
  id: "v",
  x: 10,
  y: 10,
  w: 100,
  h: 80,
  cx: 0,
  cy: 0,
  scale: 2,
  ...over,
});

describe("paper space", () => {
  test("a point converts both ways", () => {
    const v = vp();
    const model = { x: 40, y: -10 };
    const paper = modelToPaper(v, model);
    expect(paper.x).toBeCloseTo(10 + 50 + 40 / 2, 6);
    expect(paper.y).toBeCloseTo(10 + 40 + -10 / 2, 6);
    const back = paperToModel(v, paper);
    expect(back.x).toBeCloseTo(model.x, 6);
    expect(back.y).toBeCloseTo(model.y, 6);
  });

  test("two viewports show the same model point at different paper sizes", () => {
    const general = vp({ scale: 10, w: 200 });
    const detail = vp({ id: "d", x: 220, scale: 2, w: 80 });
    const model = { x: 100, y: 0 };
    const a = modelToPaper(general, model);
    const b = modelToPaper(detail, model);
    expect(a.x - (general.x + general.w / 2)).toBeCloseTo(10, 6);
    expect(b.x - (detail.x + detail.w / 2)).toBeCloseTo(50, 6);
  });

  test("a new layout has two viewports, and undo removes it", () => {
    const layout = addLayout();
    expect(useDocumentStore.getState().doc.layouts).toHaveLength(1);
    expect(layout.viewports).toHaveLength(2);
    expect(layout.viewports[1].scale).toBeCloseTo(layout.viewports[0].scale / 4, 6);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().doc.layouts).toBeUndefined();
  });

  test("a line is clipped to the viewport and shortened by the scale", () => {
    const doc = newDocument();
    const line: Entity = { id: "l", layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } };
    doc.entities = [line];
    const view = vp({ cx: 50, cy: 0, scale: 2, x: 0, y: 0, w: 30, h: 40 });
    const dl = layoutDisplayList(doc, {}, { id: "L", name: "Layout 1", viewports: [view] });
    const strokes = dl.marks.filter((m) => m.t === "stroke");
    expect(strokes.length).toBe(1);
    const pts = strokes[0].t === "stroke" ? strokes[0].pts : [];
    const xs = pts.map((p) => p.x);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.max(...xs)).toBeLessThanOrEqual(30 + 1e-6);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(30, 4);
  });

  test("plotting a layout is one page with the title block", () => {
    const doc = newDocument();
    doc.titleBlock = { title: "PLAN", drawnBy: "", date: "", scale: "", sheetNo: "1" };
    const line: Entity = { id: "l", layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
    doc.entities = [line];
    const paper = paperMm(normalizeSheet(doc.sheet));
    const dl = layoutDisplayList(doc, {}, { id: "L", name: "Layout 1", viewports: [vp({ cx: 5, scale: 1, x: 20, y: 20, w: 100, h: 80 })] });
    const paperSize = PAPER_SIZES[0];
    const pdf = plotPaper(dl, paper, { paper: paperSize, landscape: true, scale: 1, titleBlock: titleBlockLocal(doc) });
    expect(pdf.pages).toBe(1);
    expect(pdf.pdf).toContain("PLAN");
    expect(pdf.pdf).toContain("/MediaBox");
  });

  test("layouts survive a save and load", () => {
    const layout = addLayout();
    updateLayout({ ...layout, name: "Sheet A", viewports: layout.viewports.map((v, i) => ({ ...v, scale: i === 0 ? 48 : 12 })) });
    const back = parseDocument(serializeDocument(useDocumentStore.getState().doc)).doc;
    expect(back.layouts?.[0].name).toBe("Sheet A");
    expect(back.layouts?.[0].viewports.map((v) => v.scale)).toEqual([48, 12]);
  });
});
