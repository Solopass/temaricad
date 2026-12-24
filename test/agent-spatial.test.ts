import { describe, expect, test } from "bun:test";
import { dimensionOverlaps, sheetOverlaps, textOverlaps, viewportCoverage } from "../src/agent/spatialReport";
import { newDocument } from "../src/state/useDocumentStore";
import type { DimensionEntity, Entity, Layout } from "../src/kernel/types";

describe("spatialReport", () => {
  test("viewportCoverage respects per-viewport frozen layerOverrides", () => {
    const doc = newDocument();
    const layerA = doc.layers[0].id;
    const layerB = "layer-b";
    doc.layers.push({ id: layerB, name: "Far", color: "#000000", visible: true, locked: false, scale: 1, lineWeight: 0.25, dash: "solid" });
    const near: Entity = { id: "r1", layerId: layerA, kind: "rect", center: { x: 50, y: 25 }, width: 100, height: 50, rotation: 0, cornerRadius: 0 };
    const far: Entity = { id: "r2", layerId: layerB, kind: "rect", center: { x: 5050, y: 25 }, width: 100, height: 50, rotation: 0, cornerRadius: 0 };
    doc.entities.push(near, far);

    const layout: Layout = {
      id: "lay-1",
      name: "Sheet 1",
      viewports: [
        {
          id: "vp-1",
          x: 0,
          y: 0,
          w: 200,
          h: 100,
          cx: 50,
          cy: 25,
          scale: 1,
          layerOverrides: { [layerB]: { frozen: true } },
        },
      ],
    };

    const lines = viewportCoverage(doc, layout);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("50%");
    expect(lines[0]).not.toContain("outside viewport");
  });

  test("textOverlaps flags overlapping visible text and ignores hidden layers", () => {
    const doc = newDocument();
    const layerA = doc.layers[0].id;
    const hiddenLayer = "layer-hidden";
    doc.layers.push({ id: hiddenLayer, name: "Hidden", color: "#000000", visible: false, locked: false, scale: 1, lineWeight: 0.25, dash: "solid" });
    doc.entities.push(
      { id: "t1", layerId: layerA, kind: "text", position: { x: 0, y: 0 }, text: "Alpha", height: 10, align: "left", rotation: 0 },
      { id: "t2", layerId: layerA, kind: "text", position: { x: 5, y: 2 }, text: "Beta", height: 10, align: "left", rotation: 0 },
      { id: "t3", layerId: hiddenLayer, kind: "text", position: { x: 0, y: 0 }, text: "Ghost", height: 10, align: "left", rotation: 0 },
    );

    const hits = textOverlaps(doc);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("Alpha");
    expect(hits[0]).toContain("Beta");
  });

  test("viewportCoverage scopes panel layout, sections and fastening sheets to their own content", async () => {
    const { runAgentTool } = await import("../src/agent/tools");
    const { useDocumentStore } = await import("../src/state/useDocumentStore");
    const host = { confirm: async () => true, zoomFit: () => {} };
    useDocumentStore.getState().load(newDocument());
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      (await runAgentTool(name, args, host)) as Record<string, unknown>;

    await call("draw_panels", {
      name: "north",
      width: 6000,
      height: 3000,
      panelWidth: 1200,
      panelHeight: 1500,
      openings: [{ x: 1000, y: 800, width: 1200, height: 1200, name: "W1", kind: "window" }],
    });
    await call("draw_panel_sections", { panels: "north" });
    await call("draw_panel_fixings", { panels: "north" });

    const { doc, index } = useDocumentStore.getState();
    const layouts = doc.layouts ?? [];
    expect(layouts.length).toBeGreaterThanOrEqual(2);
    for (const layout of layouts) {
      const lines = viewportCoverage(doc, layout, index.ctx);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).not.toContain("outside viewport");
        const m = /covers (\d+)%/.exec(line);
        expect(m).not.toBeNull();
        expect(Number(m![1])).toBeLessThanOrEqual(100);
      }
    }
  });

  test("sheetOverlaps flags paper-space text hitting viewport, title block, or off sheet", () => {
    const doc = newDocument();
    doc.layers[0].scale = 50;
    const layerA = doc.layers[0].id;
    const layout: Layout = {
      id: "lay-sheet",
      name: "A3 Sheet",
      paper: { w: 420, h: 297 },
      viewports: [{ id: "vp-main", x: 20, y: 50, w: 200, h: 150, cx: 0, cy: 0, scale: 1 }],
      notes: [
        { id: "n-ok", layerId: layerA, kind: "text", position: { x: 20, y: 240 }, text: "CLEAR NOTE", height: 4, align: "left", rotation: 0 },
        { id: "n-vp", layerId: layerA, kind: "text", position: { x: 50, y: 100 }, text: "ON VIEWPORT", height: 4, align: "left", rotation: 0 },
        { id: "n-tb", layerId: layerA, kind: "text", position: { x: 300, y: 15 }, text: "ON TITLE", height: 4, align: "left", rotation: 0 },
        { id: "n-off", layerId: layerA, kind: "text", position: { x: 415, y: 250 }, text: "OFF PAPER EDGE", height: 4, align: "left", rotation: 0 },
      ],
    };

    const hits = sheetOverlaps(doc, layout, { layerScale: () => 50 });
    expect(hits.some((h) => h.includes("ON VIEWPORT") && h.includes("vp-main"))).toBe(true);
    expect(hits.some((h) => h.includes("ON TITLE") && h.includes("title block"))).toBe(true);
    expect(hits.some((h) => h.includes("OFF PAPER EDGE") && h.includes("runs off sheet"))).toBe(true);
    expect(hits.some((h) => h.includes("CLEAR NOTE"))).toBe(false);
  });

  test("dimensionOverlaps flags dimension text hitting a label or another dimension", () => {
    const doc = newDocument();
    doc.layers[0].scale = 1;
    const layerA = doc.layers[0].id;
    const d1: DimensionEntity = { id: "d1", layerId: layerA, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 20 }, refs: [] };
    const d2: DimensionEntity = { id: "d2", layerId: layerA, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 20 }, refs: [] };
    const dClear: DimensionEntity = { id: "d3", layerId: layerA, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 80 }, refs: [] };
    doc.entities.push(
      d1,
      d2,
      dClear,
      { id: "t-hit", layerId: layerA, kind: "text", position: { x: 50, y: 21 }, text: "HIT", height: 5, align: "center", rotation: 0 },
    );

    const hits = dimensionOverlaps(doc);
    expect(hits.some((h) => h.includes("d1") && h.includes("d2"))).toBe(true);
    expect(hits.some((h) => h.includes("d1") && h.includes("HIT"))).toBe(true);
    expect(hits.some((h) => h.includes("d3"))).toBe(false);
  });
});
