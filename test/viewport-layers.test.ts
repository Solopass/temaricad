// Per-viewport layer overrides (freeze and colour).
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { layoutDisplayList } from "../src/io/layoutPlot";
import { layersForViewport } from "../src/kernel/viewportLayers";

function setup() {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  execute(s, "layer.add", { name: "Furniture" });
  execute(s, "draw.line", { id: "a", from: [0, 0], to: [1000, 0], layer: "Furniture" });
  execute(s, "layer.add", { name: "Walls" });
  execute(s, "draw.line", { id: "b", from: [0, 500], to: [1000, 500], layer: "Walls" });
  const lay = execute(s, "layout.add", { name: "A101" }) as unknown as { data: { layout: string; viewport: { id: string } } };
  return { s, layout: lay.data.layout, vp: lay.data.viewport.id };
}
const strokes = (s: Session, layout: string) => layoutDisplayList(s.doc, s.index.ctx ?? {}, s.doc.layouts!.find((l) => l.id === layout)!).marks.filter((m) => m.t === "stroke");

describe("viewport layer overrides", () => {
  test("freezing a layer in a viewport drops its marks from plot output only there", () => {
    const { s, layout, vp } = setup();
    const before = strokes(s, layout).length;
    const r = execute(s, "viewport.layer", { layout, viewport: vp, layer: "Furniture", frozen: true });
    expect(r.ok).toBe(true);
    expect(strokes(s, layout).length).toBeLessThan(before);
    // The model itself is untouched.
    expect(s.doc.layers.find((l) => l.name === "Furniture")!.frozen).toBeFalsy();
  });

  test("colour override recolours the layer's marks", () => {
    const { s, layout, vp } = setup();
    execute(s, "viewport.layer", { layout, viewport: vp, layer: "Walls", color: "#cc0000" });
    const cols = strokes(s, layout).map((m) => (m.t === "stroke" ? m.color : ""));
    expect(cols).toContain("#cc0000");
  });

  test("two viewports can differ, one undo step, reset removes it", () => {
    const { s, layout, vp } = setup();
    const v2 = execute(s, "viewport.add", { layout, x: 130, y: 10, w: 60, h: 60, center: [0, 0], scale: 10 }) as unknown as { data: { viewport: { id: string } } };
    const n = s.state.undoStack.length;
    execute(s, "viewport.layer", { layout, viewport: vp, layer: "Furniture", frozen: true });
    expect(s.state.undoStack.length).toBe(n + 1);
    const l = s.doc.layouts![0];
    expect(l.viewports.find((v) => v.id === vp)!.layerOverrides).toBeTruthy();
    expect(l.viewports.find((v) => v.id === v2.data.viewport.id)!.layerOverrides).toBeUndefined();
    execute(s, "viewport.layer", { layout, viewport: vp, layer: "Furniture", reset: true });
    expect(s.doc.layouts![0].viewports.find((v) => v.id === vp)!.layerOverrides).toBeUndefined();
    expect(execute(s, "viewport.layer", { layout, viewport: vp, layer: "Nope", frozen: true }).ok).toBe(false);
  });

  test("overrides survive .tcad and bad entries are dropped; exports respect them", () => {
    const { s, layout, vp } = setup();
    execute(s, "viewport.layer", { layout, viewport: vp, layer: "Furniture", frozen: true });
    const back = parseDocument(serializeDocument(s.doc)).doc;
    const fid = s.doc.layers.find((l) => l.name === "Furniture")!.id;
    expect(back.layouts![0].viewports[0].layerOverrides).toEqual({ [fid]: { frozen: true } });
    const raw = JSON.parse(serializeDocument(s.doc));
    raw.document.layouts[0].viewports[0].layerOverrides = { x: "junk", y: { color: 5 } };
    expect(parseDocument(JSON.stringify(raw)).doc.layouts![0].viewports[0].layerOverrides).toBeUndefined();
    const withOv = execute(s, "export.svg", { layout }) as unknown as { data: { content: string } };
    execute(s, "viewport.layer", { layout, viewport: vp, layer: "Furniture", reset: true });
    const without = execute(s, "export.svg", { layout }) as unknown as { data: { content: string } };
    expect(withOv.data.content).not.toBe(without.data.content);
  });

  test("layersForViewport returns the same array without overrides", () => {
    const { s } = setup();
    expect(layersForViewport(s.doc.layers, {})).toBe(s.doc.layers);
  });
});
