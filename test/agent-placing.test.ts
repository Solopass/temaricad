// Where a local model puts things: parts of one scene that it draws in several calls, and doors and windows placed by
// their middle or spread evenly instead of by their left edge.
import { beforeEach, describe, expect, test } from "bun:test";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { entityBBox } from "../src/kernel/prims";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const store = () => useDocumentStore.getState();
const views = () => store().doc.entities.flatMap((e) => (e.kind === "polyline" && e.view3d ? [e.view3d] : []));
const box = (x: number, y: number, z: number, w: number, d: number, h: number) => ({ kind: "box", x, y, z, w, d, h });
const at = { x: 0, y: 0 };
const said = (r: any) => (r.warnings ?? []).join("\n");
const corner = () => {
  const all = store().doc.entities.filter((e) => e.groups?.length).map((e) => entityBBox(e, store().index.ctx)!);
  return { x: Math.min(...all.map((b) => b.minX)), y: Math.min(...all.map((b) => b.minY)) };
};

beforeEach(async () => {
  store().load(newDocument());
  await run("new_drawing", { type: "building", units: "mm" });
});

describe("a scene drawn in several calls", () => {
  const cabin = { at, name: "Cabin", solids: [box(0, 0, 0, 3000, 3000, 2500)] };
  const trees = { at, name: "Trees", solids: [box(-2000, 4000, 0, 300, 300, 3000), box(5000, 4000, 0, 300, 300, 3000)] };

  test("is one picture, the same as when it is drawn in one call, with its corner where it was asked for", async () => {
    await run("draw_solids", cabin);
    const r = await run("draw_solids", trees);
    expect(r).toMatchObject({ name: "Cabin", part: "Trees", parts: ["Cabin", "Trees"], pieces: 3 });
    expect(views()).toHaveLength(1);
    expect(corner().x).toBeCloseTo(0, 3);
    expect(corner().y).toBeCloseTo(0, 3);
    const joined = r.bbox;
    store().load(newDocument());
    expect((await run("draw_solids", { at, name: "All", solids: [...cabin.solids, ...trees.solids] })).bbox).toEqual(joined);
  });

  test("a third call and a second try still find it; one undo takes back one call", async () => {
    await run("draw_solids", cabin);
    await run("draw_solids", trees);
    await run("draw_solids", { at, name: "Path", solids: [box(1000, -4000, 0, 800, 4000, 50)] });
    const again = await run("draw_solids", { at, name: "Trees", solids: [box(6000, 6000, 0, 300, 300, 3000)] });
    expect(again.note).toContain('Took the place of the "Trees"');
    expect(views()[0].solids.map((s) => s.part)).toEqual([undefined, "Path", "Trees"]);
    await run("undo");
    expect(views()[0].solids).toHaveLength(4);
    // The name of the scene itself stands for what it began with.
    await run("draw_solids", { at, name: "Cabin", solids: [box(0, 0, 0, 100, 100, 100)] });
    expect(views()[0].solids.map((s) => s.part)).toEqual(["Trees", "Trees", "Path", undefined]);
  });

  test("a view that is drawn again alone may change its view and scale", async () => {
    await run("draw_solids", cabin);
    const { bbox } = await run("draw_solids", { ...cabin, scale: 0.5 });
    expect(bbox.maxX).toBeCloseTo((3000 * 2 * Math.cos(Math.PI / 6)) / 2, 0);
    await run("draw_solids", { ...cabin, view: "iso-left" });
    expect(views()).toHaveLength(1);
    expect(views()[0].view).toBe("iso-left");
  });

  test("another view or scale at the same place is refused, with a place that is free", async () => {
    await run("draw_solids", cabin);
    const shapes = store().doc.entities.length;
    await expect(run("draw_solids", { ...trees, view: "iso-left" })).rejects.toThrow(/with another view, so nothing was drawn.*leave out view/);
    await expect(run("draw_solids", { ...trees, scale: 2 })).rejects.toThrow(/another scale/);
    expect(store().doc.entities).toHaveLength(shapes);
    expect((await run("draw_solids", { ...trees, view: "iso-right" })).part).toBe("Trees");
  });

  test("separate pictures stay separate; one that lies over another is told", async () => {
    await run("draw_solids", cabin);
    expect(said(await run("draw_solids", { ...cabin, name: "Left", at: { x: 9000, y: 0 }, view: "iso-left" }))).toBe("");
    expect(said(await run("draw_solids", { ...trees, at: { x: 500, y: 500 } }))).toContain('lies over the 3D view "Cabin"');
    expect(views()).toHaveLength(3);
  });

  test("a picture the user changed or drew is not touched", async () => {
    await run("draw_solids", cabin);
    store().load(parseDocument(serializeDocument(store().doc)).doc);
    await run("draw_solids", trees);
    expect(views()).toHaveLength(2);
  });

  test("a part can be taken out and added to by its name, not moved or deleted as flat shapes, and is saved", async () => {
    await run("draw_solids", cabin);
    await run("draw_solids", trees);
    await expect(run("move_rotate_scale", { ids: ["Trees"], dx: 500 })).rejects.toThrow(/only a part of the 3D view "Cabin"/);
    await expect(run("delete_entities", { ids: ["Trees"] })).rejects.toThrow(/edit_solids \{"name": "Cabin", "remove": \["Trees"\]\}/);
    await run("edit_solids", { name: "Trees", add: [box(8000, 4000, 0, 300, 300, 3000)] });
    expect(views()[0].solids.filter((s) => s.part === "Trees")).toHaveLength(3);
    const file = parseDocument(serializeDocument(store().doc)).doc;
    expect(file.entities.some((e) => e.kind === "polyline" && e.view3d?.solids.some((s) => s.part === "Trees"))).toBe(true);
    await run("edit_solids", { name: "Cabin", remove: ["Trees"] });
    expect(views()[0].solids).toHaveLength(1);
    await run("draw_solids", trees);
    expect((await run("delete_entities", { ids: ["Cabin"] })).note).toContain('"Trees"');
  });

  test("parts go on the layer that is active when they are drawn", async () => {
    await run("draw_solids", cabin);
    await run("set_layer", { name: "Green" });
    await run("draw_solids", trees);
    const green = store().doc.layers.find((l) => l.name === "Green")!.id;
    expect(new Set(store().doc.entities.filter((e) => e.tags?.includes("Trees")).map((e) => e.layerId))).toEqual(new Set([green]));
    expect(store().doc.entities.some((e) => e.groups?.length && e.layerId !== green)).toBe(true);
  });
});

describe("openings placed by words", () => {
  const FT = 304.8;
  const shop = { name: "shop", width: "40 ft", height: "14 ft", panelWidth: "4 ft", panelHeight: "7 ft" };
  const door = { x: "middle", y: 0, width: "6 ft", height: "8 ft", name: "D1", kind: "door" };
  const win = (name: string, x: unknown = "evenly") => ({ x, y: "3 ft", width: "8 ft", height: "5 ft", name });
  const xs = () => Object.fromEntries(store().doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels ? (e.panels.openings ?? []).map((o) => [o.name, +(o.x / FT).toFixed(3)]) : [])));
  const ys = () => store().doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels ? (e.panels.openings ?? []).map((o) => +(o.y / FT).toFixed(3)) : []));

  test("a door in the middle and a window evenly on each side of it", async () => {
    const r = await run("draw_panels", { ...shop, openings: [door, win("L"), win("R")] });
    expect(xs()).toEqual({ D1: 17, L: 4.5, R: 27.5 });
    expect(said(r)).toContain("D1 at x 5181.6 mm, y 0 mm");
  });

  test("the middle at a size, also as a sum and in other words", async () => {
    for (const x of ["middle at 20 ft", "centered at 20 ft", "center 20'", "Middle at (30 ft + 10 ft)/2", "in the middle", "center of the wall", "(40 ft - 6 ft)/2"]) {
      store().load(newDocument());
      await run("draw_panels", { ...shop, openings: [{ ...door, x }] });
      expect(xs()).toEqual({ D1: 17 });
    }
  });

  test("lights in an underside, and rows of windows each by themselves", async () => {
    const light = { x: "evenly", y: "middle", width: "1 ft", height: "1 ft" };
    await run("draw_panels", { name: "canopy", face: "soffit", width: "20 ft", height: "9 ft", panelWidth: "4 ft", panelHeight: "3 ft", openings: [{ ...light, name: "A" }, { ...light, name: "B" }] });
    expect(xs()).toEqual({ A: 6, B: 13 });
    expect(ys()).toEqual([4, 4]);
    store().load(newDocument());
    const up = (name: string) => ({ ...win(name), y: "9 ft", height: "4 ft" });
    await run("draw_panels", { ...shop, openings: [win("A"), up("C"), win("B"), up("D"), up("E")] });
    expect(xs()).toEqual({ A: 8, B: 24, C: 4, D: 16, E: 28 });
  });

  test("edit_panels takes the size of the wall that stands there, and a gable the one of its outline", async () => {
    await run("draw_panels", { ...shop, openings: [{ ...door, x: "3 ft" }] });
    await run("edit_panels", { name: "shop", openings: [{ ...door, name: undefined }] });
    expect(Object.values(xs())).toEqual([17]);
    store().load(newDocument());
    const outline = [[0, 0], [30, 0], [30, 10], [15, 18], [0, 10]].map(([x, y]) => ({ x: `${x} ft`, y: `${y} ft` }));
    await run("draw_panels", { name: "gable", outline, panelWidth: "3 ft", panelHeight: "10 ft", openings: [door] });
    expect(xs()).toEqual({ D1: 12 });
  });

  test("what can't be placed is refused in words that help, and nothing is drawn", async () => {
    const bad = (openings: unknown[]) => expect(run("draw_panels", { ...shop, openings })).rejects;
    await bad([{ ...door, x: "middle at 20" }]).toThrow(/"D1": with its middle at 20 mm it reaches past the end of the wall/);
    await bad([{ ...door, y: "evenly" }]).toThrow(/"evenly" works for x only/);
    await bad([{ ...door, x: "somewhere" }]).toThrow(/is not a size.*"middle at 20 ft"/);
    await bad(["A", "B", "C", "D", "E", "F"].map((n) => win(n))).toThrow(/don't fit beside each other/);
    expect(store().doc.entities).toHaveLength(0);
  });

  test("a left edge where the middle belongs is told; a door that stands well to one side is not", async () => {
    expect(said(await run("draw_panels", { ...shop, openings: [{ ...door, x: "18 ft" }, win("L", "6 ft"), win("R", "26 ft")] }))).toMatch(/^D1: 5486\.40 mm to the left end of the wall and 4876\.80 mm to the right end, so 304\.80 mm beside the middle/m);
    store().load(newDocument());
    expect(said(await run("draw_panels", { ...shop, openings: [{ ...door, x: "3 ft" }] }))).not.toContain("beside the middle");
    // Its left edge is at the middle of the wall, but the only other opening is at one end: it was put there on purpose.
    store().load(newDocument());
    expect(said(await run("draw_panels", { ...shop, openings: [{ ...door, x: "3 ft" }, win("W", "20 ft")] }))).not.toContain("beside the middle");
  });
});
