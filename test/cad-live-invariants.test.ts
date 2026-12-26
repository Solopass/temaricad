// CAD invariants that catch bugs commonly seen only in live testing:
// scale parity (paper vs model), case-insensitive opening names, viewport resize/recenter,
// strict table index types, unique deferred IDs on thin-panel retries, and full shop-drawing round-trips.
import { describe, expect, test } from "bun:test";
import "../src/api/commands";
import { parseLength } from "../src/kernel/units";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { runAgentTool } from "../src/agent/tools";
import { dimensionOverlaps, sheetOverlaps, textOverlaps, viewportCoverage } from "../src/agent/spatialReport";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { layoutPanels, newLayoutSettings, readPanels } from "../src/kernel/panels";
import type { DimensionEntity, Layout } from "../src/kernel/types";
import { panelShapes } from "../src/state/panels";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const host = { confirm: async () => true, zoomFit: () => {} };
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await runAgentTool(name, args, host)) as Record<string, unknown>;

describe("CAD live invariants", () => {
  test("textOverlaps and dimensionOverlaps match with and without ctx on scaled layers", () => {
    const doc = newDocument();
    doc.layers[0].scale = 50;
    const layerId = doc.layers[0].id;
    const d1: DimensionEntity = { id: "d1", layerId, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }], linePoint: { x: 2500, y: 500 }, refs: [] };
    const d2: DimensionEntity = { id: "d2", layerId, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }], linePoint: { x: 2500, y: 520 }, refs: [] };
    doc.entities.push(
      d1,
      d2,
      { id: "t1", layerId, kind: "text", position: { x: 2500, y: 600 }, text: "OVERLAP A", height: 5, align: "center", rotation: 0 },
      { id: "t2", layerId, kind: "text", position: { x: 2520, y: 610 }, text: "OVERLAP B", height: 5, align: "center", rotation: 0 },
    );

    const ctx = { layerScale: (id: string) => doc.layers.find((l) => l.id === id)?.scale ?? 1 };
    expect(textOverlaps(doc)).toEqual(textOverlaps(doc, ctx));
    expect(dimensionOverlaps(doc)).toEqual(dimensionOverlaps(doc, ctx));
    expect(textOverlaps(doc).length).toBeGreaterThan(0);
    expect(dimensionOverlaps(doc).length).toBeGreaterThan(0);
  });

  test("sheetOverlaps treats paper-space notes at 1:1 even when their layer has scale 50", () => {
    const doc = newDocument();
    doc.layers[0].scale = 50;
    const layerId = doc.layers[0].id;
    const layout: Layout = {
      id: "lay-1",
      name: "A3",
      paper: { w: 420, h: 297 },
      viewports: [{ id: "vp-1", x: 20, y: 50, w: 200, h: 150, cx: 0, cy: 0, scale: 50 }],
      notes: [
        { id: "n-clear", layerId, kind: "text", position: { x: 20, y: 240 }, text: "GENERAL NOTE", height: 3.5, align: "left", rotation: 0 },
        { id: "n-hit", layerId, kind: "text", position: { x: 60, y: 120 }, text: "OVER VIEWPORT", height: 3.5, align: "left", rotation: 0 },
      ],
    };

    const hits = sheetOverlaps(doc, layout, { layerScale: () => 50 });
    expect(hits.some((h) => h.includes("OVER VIEWPORT"))).toBe(true);
    expect(hits.some((h) => h.includes("GENERAL NOTE"))).toBe(false);
  });

  test("draw_revision disambiguates walls differing only in case and matches case-insensitive opening names", async () => {
    useDocumentStore.getState().load(newDocument());
    await call("draw_panels", {
      name: "North",
      at: { x: 0, y: 0 },
      width: 4000,
      height: 3000,
      panelWidth: 1200,
      panelHeight: 1500,
      openings: [{ x: 1000, y: 800, width: 1000, height: 1200, name: "W1", kind: "window" }],
    });
    await call("draw_panels", {
      name: "wall-b",
      at: { x: 8000, y: 0 },
      width: 4000,
      height: 3000,
      panelWidth: 1200,
      panelHeight: 1500,
      openings: [{ x: 1000, y: 800, width: 1000, height: 1200, name: "W1", kind: "window" }],
    });
    // Simulate a loaded drawing where two walls differ only in case.
    const doc = useDocumentStore.getState().doc;
    const secondId = doc.entities.find((e) => e.kind === "polyline" && e.panels && e.tags?.[0] === "wall-b")!.id;
    useDocumentStore.getState().load({
      ...doc,
      entities: doc.entities.map((e) => (e.id === secondId ? { ...e, tags: ["north"] } : e)),
    });
    await call("add_revision", { text: "CHECK WINDOW" });

    // Bare "W1" must be refused because two walls have a W1.
    await expect(call("draw_revision", { around: ["W1"] })).rejects.toThrow("more than one");

    // Mixed-case unique carrier id/w1 resolves cleanly.
    const carrierId = doc.entities.find((e) => e.kind === "polyline" && e.panels && e.tags?.[0] === "North")!.id;
    const rev = await call("draw_revision", { around: [`${carrierId}/w1`] });
    expect(Array.isArray(rev.created)).toBe(true);
    expect((rev.created as string[]).length).toBeGreaterThan(0);
  });

  test("table.edit rejects string and fractional row/column indexes without mutating", () => {
    const s = new Session(newDocument());
    const created = execute(s, "draw.table", { at: [0, 0], rows: [["A", "B"], ["C", "D"]] });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const id = (created.data as { group: string }).group;
    const depth = s.state.undoStack.length;

    expect(execute(s, "table.edit", { id, set: [{ row: "0", column: 0, text: "X" }] }).ok).toBe(false);
    expect(execute(s, "table.edit", { id, set: [{ row: 0.5, column: 0, text: "X" }] }).ok).toBe(false);
    expect(execute(s, "table.edit", { id, set: [{ row: 0, column: "0", text: "X" }] }).ok).toBe(false);
    expect(execute(s, "table.edit", { id, set: [{ row: 0, column: 0.5, text: "X" }] }).ok).toBe(false);
    expect(s.state.undoStack).toHaveLength(depth);
  });

  test("panelShapes allocates unique IDs with zero wasted calls on thin-panel retries", () => {
    const doc = newDocument();
    const layout = readPanels({
      ...newLayoutSettings({ panelWidth: 1200, panelHeight: 1500 }, "mm", "composite"),
      width: 1400,
      height: 3000,
      panelWidth: 1200,
      panelHeight: 1500,
      openings: [],
      levels: [],
    });
    const pic = layoutPanels(layout, "mm");
    let seq = 0;
    const newId = () => `ent-${++seq}`;
    const shapes = panelShapes(doc, layout, pic, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, { newId, layerId: doc.layers[0].id, k: 20, groups: ["g-thin"] });
    const ids = shapes.map((e) => e.id);
    expect(ids.every((id) => id.startsWith("ent-"))).toBe(true);
    expect(new Set(ids).size).toBe(shapes.length);
    // Deferred ID allocation must produce exactly one newId() call per returned entity.
    expect(seq).toBe(shapes.length);
  });

  test("full shop-drawing pipeline keeps unique IDs, clean coverage, and survives JSON round-trip", async () => {
    for (const [system, word] of [["composite", "clips"], ["phenolic", "rivets"]] as const) {
      useDocumentStore.getState().load(newDocument());
      await call("draw_panels", {
        name: "north",
        width: 6000,
        height: 3000,
        panelWidth: 1200,
        panelHeight: 1500,
        system,
        openings: [{ x: 1200, y: 900, width: 1200, height: 1200, name: "W1", kind: "window" }],
      });
      await call("draw_panel_sections", { panels: "north", name: "sec" });
      const fix = await call("draw_panel_fixings", { panels: "north", name: "fix" });
      await call("draw_panel_details", { panels: "north", name: "det" });

      expect(typeof fix[word]).toBe("number");
      expect(fix.lengthUnit).toBe("mm");

      const { doc, index } = useDocumentStore.getState();
      const entityIds = doc.entities.map((e) => e.id);
      expect(new Set(entityIds).size).toBe(entityIds.length);

      for (const layout of doc.layouts ?? []) {
        const lines = viewportCoverage(doc, layout, index.ctx);
        for (const line of lines) expect(line).not.toContain("outside viewport");
      }

      const back = parseDocument(serializeDocument(doc)).doc;
      expect(back.entities.length).toBe(doc.entities.length);
      expect((back.layouts ?? []).length).toBe((doc.layouts ?? []).length);
    }
  });

  test("hidden and frozen layers never trigger dimensionOverlaps or sheetOverlaps", () => {
    const doc = newDocument();
    const hiddenLayer = "layer-hidden";
    const frozenLayer = "layer-frozen";
    doc.layers.push(
      { id: hiddenLayer, name: "Hidden", color: "#000000", visible: false, locked: false, scale: 1, lineWeight: 0.25, dash: "solid" },
      { id: frozenLayer, name: "Frozen", color: "#000000", visible: true, locked: false, frozen: true, scale: 1, lineWeight: 0.25, dash: "solid" },
    );
    const d1: DimensionEntity = { id: "d-hid", layerId: hiddenLayer, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 20 }, refs: [] };
    const d2: DimensionEntity = { id: "d-vis", layerId: doc.layers[0].id, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 20 }, refs: [] };
    doc.entities.push(d1, d2);
    expect(dimensionOverlaps(doc)).toEqual([]);

    const layout: Layout = {
      id: "lay-hid",
      name: "A3",
      paper: { w: 420, h: 297 },
      viewports: [{ id: "vp-1", x: 20, y: 50, w: 200, h: 150, cx: 0, cy: 0, scale: 1 }],
      notes: [
        { id: "n-hid", layerId: hiddenLayer, kind: "text", position: { x: 50, y: 100 }, text: "HIDDEN", height: 4, align: "left", rotation: 0 },
        { id: "n-frz", layerId: frozenLayer, kind: "text", position: { x: 50, y: 100 }, text: "FROZEN", height: 4, align: "left", rotation: 0 },
      ],
    };
    expect(sheetOverlaps(doc, layout)).toEqual([]);
  });

  test("full shop-drawing pipeline preserves panel views and layouts across DXF round-trip", async () => {
    const { exportDxf, importDxf } = await import("../src/io/dxfCodec");
    const { viewOfPanels } = await import("../src/state/panelViews");

    useDocumentStore.getState().load(newDocument());
    await call("draw_panels", {
      name: "north",
      width: 6000,
      height: 3000,
      panelWidth: 1200,
      panelHeight: 1500,
      system: "composite",
      openings: [{ x: 1200, y: 900, width: 1200, height: 1200, name: "W1", kind: "window" }],
    });
    await call("draw_panel_sections", { panels: "north", name: "sec" });
    await call("draw_panel_fixings", { panels: "north", name: "fix" });

    const { doc, index } = useDocumentStore.getState();
    const back = importDxf(exportDxf(doc, index.ctx ?? {})).doc;
    const views = back.entities
      .filter((e) => e.kind === "polyline" && e.panelView)
      .map((e) => viewOfPanels(back, e));
    expect(views).toHaveLength(2);
    expect(views.every((v) => v && v !== "changed")).toBe(true);
    expect((back.layouts ?? []).length).toBe((doc.layouts ?? []).length);
  });

  test("imperial panel layout parses feet/inches to exact mm geometry and tells lengths in feet and inches", async () => {
    useDocumentStore.getState().load({ ...newDocument(), units: "architectural" });
    await call("draw_panels", {
      name: "west",
      width: "20'",
      height: "10'",
      panelWidth: "4'",
      panelHeight: "5'",
      system: "phenolic",
    });
    const fix = await call("draw_panel_fixings", { panels: "west", name: "fix" });
    expect(typeof fix.rivets).toBe("number");
    expect(fix.lengthUnit).toBeUndefined();
    expect(parseLength(fix.length as string, "architectural")).toBeGreaterThan(0);

    const carrier = useDocumentStore.getState().doc.entities.find((e) => e.kind === "polyline" && e.panels)!;
    expect(carrier.kind === "polyline" && carrier.panels!.width).toBeCloseTo(20 * 304.8, 3);
    expect(carrier.kind === "polyline" && carrier.panels!.height).toBeCloseTo(10 * 304.8, 3);
  });

  test("edit_viewports keeps center adjustment when resizing a viewport frame with unchanged scale", async () => {
    const doc = newDocument();
    doc.sheet = { paperId: "a3", landscape: true, pagesX: 1, pagesY: 1 };
    useDocumentStore.getState().load(doc);
    await call("add_shapes", {
      shapes: [{ kind: "rect", from: { x: 0, y: 0 }, to: { x: 1000, y: 500 } }],
    });
    const lay = await call("add_layout", { name: "Sheet 1" });
    const vp = (lay.viewport as { id: string; w: number; h: number; scale: number });

    // Shift the viewport center off the drawing middle first so the assertion only passes if wholeAgain recenters.
    const current = useDocumentStore.getState().doc;
    useDocumentStore.getState().load({
      ...current,
      layouts: (current.layouts ?? []).map((l) => ({
        ...l,
        viewports: l.viewports.map((v) => (v.id === vp.id ? { ...v, cx: 200, cy: 100 } : v)),
      })),
    });

    // Move the viewport frame inside the sheet while shrinking it slightly without passing scale/center.
    const edited = await call("edit_viewports", {
      layout: "Sheet 1",
      viewports: [{ id: vp.id, x: 40, y: 60, w: Math.max(80, vp.w - 40), h: Math.max(60, vp.h - 40) }],
    });
    const after = (edited.viewports as { center: { x: number; y: number } }[])[0];
    expect(after.center.x).toBeCloseTo(500, 0);
    expect(after.center.y).toBeCloseTo(250, 0);
  });
});
