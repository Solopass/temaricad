import { describe, expect, test } from "bun:test";
import { textOverlaps, viewportCoverage } from "../src/agent/spatialReport";
import { newDocument } from "../src/state/useDocumentStore";
import type { Entity, Layout } from "../src/kernel/types";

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
});
