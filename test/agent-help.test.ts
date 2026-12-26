// What the program works out for a local model instead of leaving it to guess: windows by their names, sheets that show
// all of the drawing, section cuts beside a joint, and pieces of a 3D view that hang in the air.
import { beforeEach, describe, expect, test } from "bun:test";
import { hangingPieces } from "../src/kernel/floating";
import type { SolidItem } from "../src/kernel/solidItems";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { mainExtent } from "../src/agent/sheetFill";
import { parseLength } from "../src/kernel/units";
import { entityBBox } from "../src/kernel/prims";

const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const store = () => useDocumentStore.getState();
const said = (r: any) => (r.warnings ?? []).join("\n");
const W1 = { x: 1000, y: 900, width: 1200, height: 1500, name: "W1" };
const wall = { panelWidth: 1200, panelHeight: 2400, width: 6000, height: 4800, openings: [W1, { x: 4000, y: 0, width: 1000, height: 2100, name: "D1" }] };

beforeEach(async () => {
  store().load(newDocument());
  await run("new_drawing", { type: "building", units: "mm" });
});

describe("a revision cloud around a door or window", () => {
  const cloud = () => entityBBox(store().doc.entities.filter((e) => e.revision !== undefined && e.kind === "polyline").at(-1)!)!;
  /** The cloud goes round the box, and stays near it. */
  const goesRound = (x0: number, y0: number, x1: number, y1: number) => {
    const b = cloud();
    expect(b.minX < x0 && b.minY < y0 && b.maxX > x1 && b.maxY > y1).toBe(true);
    expect(Math.max(x0 - b.minX, y0 - b.minY, b.maxX - x1, b.maxY - y1)).toBeLessThan(1000);
  };

  test("by its name, wherever the wall stands and however it is turned", async () => {
    await run("draw_panels", { ...wall, name: "north", at: { x: 500, y: 300 } });
    await run("add_revision", { text: "WINDOW MOVED" });
    const r = await run("draw_revision", { around: ["W1"] });
    expect(r.around).toEqual(["window north/W1"]);
    goesRound(1500, 1200, 2700, 2700);
    await run("draw_revision", { around: ["w1"] });
    goesRound(1500, 1200, 2700, 2700);
    await run("draw_revision", { around: ["W1", "D1"] });
    goesRound(1500, 300, 5500, 2700);
    await run("move_rotate_scale", { ids: ["north"], angleDeg: 90, about: { x: 500, y: 300 } });
    await run("draw_revision", { around: ["north/W1"] });
    goesRound(500 - 2400, 1300, 500 - 900, 2500);
  });

  test("a name on two walls is not guessed; the wall in front of it says which", async () => {
    await run("draw_panels", { ...wall, name: "north" });
    await run("draw_panels", { ...wall, name: "south", at: { x: 40000, y: 0 } });
    await run("add_revision", { text: "WINDOW MOVED" });
    const shapes = store().doc.entities.length;
    await expect(run("draw_revision", { around: ["W1"] })).rejects.toThrow(/more than one thing: "north\/W1" \(window\), "south\/W1" \(window\)/);
    expect(store().doc.entities).toHaveLength(shapes);
    await run("draw_revision", { around: ["south/W1"] });
    goesRound(41000, 900, 42200, 2400);
  });

  test("a shape with the same name, two of one name on a wall, and a wrong name get an answer that helps", async () => {
    await run("draw_panels", { ...wall, name: "north", at: { x: 0, y: 0 }, openings: [W1, { ...W1, x: 4000 }, { ...W1, x: 2500, name: "W2" }] });
    await run("add_revision", { text: "x" });
    await expect(run("draw_revision", { around: ["W1"] })).rejects.toThrow(/window at \{"box": \[\{"x": 1000, "y": 900\}, \{"x": 2200, "y": 2400\}\]\}.*"x": 4000/);
    await expect(run("draw_revision", { around: ["W9"] })).rejects.toThrow(/called "W9".*"north\/W2"/);
    await run("add_shapes", { shapes: [{ kind: "rect", from: { x: 0, y: -3000 }, to: { x: 500, y: -2000 }, name: "W2" }] });
    await expect(run("draw_revision", { around: ["W2"] })).rejects.toThrow(/"north\/W2" \(window\), the shape with the id/);
    await run("draw_revision", { around: ["north/W2"] });
    goesRound(2500, 900, 3700, 2400);
  });

  test("a layout changed by hand has no known places", async () => {
    await run("draw_panels", { ...wall, name: "north", at: { x: 0, y: 0 } });
    await run("add_revision", { text: "x" });
    const e = store().doc.entities.find((x) => x.kind === "polyline" && x.panels)! as any;
    const after = { ...e, points: e.points.map((p: any) => ({ x: p.x * 2, y: p.y })) };
    store().commit({ label: "stretch", ops: [{ op: "replace", before: e, after }] });
    await expect(run("draw_revision", { around: ["W1"] })).rejects.toThrow(/changed by hand.*box/);
  });
});

describe("sheets that would cut the drawing off", () => {
  const shows = (v: any) => {
    const b = mainExtent()!;
    const [w, h] = [(v.w * v.scale) / 2 + 1, (v.h * v.scale) / 2 + 1];
    return b.minX >= v.center.x - w && b.maxX <= v.center.x + w && b.minY >= v.center.y - h && b.maxY <= v.center.y + h;
  };
  beforeEach(async () => { await run("draw_panels", { ...wall, width: 20000, name: "north", title: "North", at: { x: 0, y: 0 } }); });

  test("a guessed scale, a guessed middle, and a middle that is a little off are put right", async () => {
    const steps = store().undoStack.length;
    const a = await run("add_layout", { name: "A", scale: 20 });
    expect(shows(a.viewport)).toBe(true);
    expect(a.note).toMatch(/At 1:20 this sheet would cut the drawing off.*Only if the user asked/);
    expect(a.warnings).toBeUndefined();
    expect(store().undoStack).toHaveLength(steps + 1);
    const b = await run("add_layout", { name: "B", scale: 200, center: { x: 0, y: 0 } });
    expect(shows(b.viewport)).toBe(true);
    const box = mainExtent()!;
    const near = { x: (box.minX + box.maxX) / 2 + 300, y: (box.minY + box.maxY) / 2 };
    const c = await run("add_layout", { name: "C", scale: 0.7 * a.viewport.scale, center: near });
    expect(shows(c.viewport)).toBe(true);
  });

  test("one for a part stays as it is", async () => {
    const v = { scale: 10, center: { x: 1000, y: 1000 } };
    const a = await run("add_layout", { name: "A", ...v });
    expect(a.viewport).toMatchObject(v);
    expect(a.note).toBeUndefined();
    const b = mainExtent()!;
    const middle = { x: Math.round((b.minX + b.maxX) / 2), y: Math.round((b.minY + b.maxY) / 2) };
    expect((await run("add_layout", { name: "B", scale: 10, center: middle })).viewport).toMatchObject({ scale: 10, center: middle });
  });

  test("edit_viewports: a scale that is asked for stays, a lost place and a smaller window are put right", async () => {
    const { viewport: v } = await run("add_layout", { name: "A" });
    const edit = (change: object) => run("edit_viewports", { layout: "A", viewports: [{ id: v.id, ...change }] });
    const moved = await edit({ center: { x: v.center.x + 9000, y: v.center.y } });
    expect(shows(moved.viewports[0])).toBe(true);
    expect(moved.note).toMatch(/cut the drawing off/);
    const smaller = await edit({ w: v.w / 2 });
    expect(smaller.viewports[0].w).toBeCloseTo(v.w / 2, 1);
    expect(shows(smaller.viewports[0])).toBe(true);
    const asked = await edit({ scale: 20 });
    expect(asked.viewports[0].scale).toBe(20);
    expect(asked.note).toBeUndefined();
    expect(said(asked)).toMatch(/cuts off/);
  });
});

describe("moving and resizing the window of a sheet", () => {
  test("a move changes nothing else; another size keeps the scale while the drawing still fits", async () => {
    await run("draw_panels", { ...wall, width: 20000, name: "north", at: { x: 0, y: 0 } });
    await run("set_sheet", { paper: "a1" });
    const { viewport } = await run("add_layout", { name: "A" });
    const edit = (change: object) => run("edit_viewports", { layout: "A", viewports: [{ id: viewport.id, ...change }] });
    const view = ({ scale, center }: any) => ({ scale, center });
    // Off the middle and small on purpose, so that every correction would have something to do.
    for (const scale of [viewport.scale, 4 * viewport.scale]) {
      const { viewports: [v] } = await edit({ w: 500, h: 300, x: 20, y: 60, scale, center: { x: viewport.center.x + 200, y: viewport.center.y } });
      for (const move of [{ x: 60 }, { x: 30, y: 90 }, { x: 40, y: 70, w: v.w, h: v.h }, { x: 50, w: v.w, h: v.h, scale: v.scale, center: v.center }]) {
        const r = await edit(move);
        expect(view(r.viewports[0])).toEqual(view(v));
        expect(r.viewports[0]).toMatchObject(move);
        expect(r.note).toBeUndefined();
      }
      const wider = await edit({ w: 540 });
      expect(view(wider.viewports[0])).toEqual(view(v));
      expect(wider.note).toBeUndefined();
    }
  });
});

describe("clip layouts and wall sections by name", () => {
  test("get_drawing_info lists them with their wall, a wrong name is answered with the right ones, and they aren't taken apart", async () => {
    await run("draw_panels", { ...wall, name: "north" });
    await run("draw_panel_fixings", { panels: "north", name: "clips" });
    await run("draw_panel_sections", { panels: "north", name: "cuts" });
    const { sets } = await run("get_drawing_info");
    expect(sets).toContainEqual({ name: "clips", changeWith: "edit_panel_fixings", what: "fastening layout", panels: "north" });
    const cuts = sets.find((s: any) => s.name === "cuts");
    expect(cuts).toMatchObject({ changeWith: "edit_panel_sections", what: "wall sections", panels: "north" });
    expect(cuts.cuts.length).toBeGreaterThan(0);
    for (const s of [sets.find((x: any) => x.name === "clips"), cuts]) expect((await run(s.changeWith, { name: s.name })).name).toBe(s.name);
    await expect(run("edit_panel_fixings", { name: "north clips" })).rejects.toThrow(/The drawing has "clips"/);
    await expect(run("edit_panel_sections", { name: "sections" })).rejects.toThrow(/The drawing has "cuts"/);
    const one = store().doc.entities.find((e) => e.tags?.[0] === "clips")!;
    await expect(run("delete_entities", { ids: [one.id] })).rejects.toThrow(/part of "clips"/);
  });
});

describe("section cuts on a joint", () => {
  test("the message names the nearest place for every cut, and those work", async () => {
    await run("new_drawing", { type: "building", units: "architectural" });
    await run("draw_panels", { name: "north", width: "24 ft", height: "12 ft", panelWidth: "4 ft", panelHeight: "4 ft" });
    const cut = (...x: string[]) => run("draw_panel_sections", { panels: "north", cuts: x.map((v) => ({ x: v })) });
    const steps = store().undoStack.length;
    const e: Error = await cut("4 ft", "6 ft", "12 ft").catch((x) => x);
    const places = [...e.message.matchAll(/nearest place that works is ([^.]+)\./g)].map((m) => m[1]);
    expect(e.message).toMatch(/runs along a joint/);
    expect(places).toHaveLength(2);
    expect(store().undoStack).toHaveLength(steps);
    const r = await cut(places[0], "6 ft", places[1]);
    expect(r.sections.map((s: any) => parseLength(s.x, "mm", true)).map((x: number) => Math.abs(x - Math.round(x / 1219.2) * 1219.2) < 90)).toEqual([true, false, true]);
  });

  test("a place beside the wall gets its nearest one too", async () => {
    await run("draw_panels", { ...wall, name: "north" });
    await expect(run("draw_panel_sections", { panels: "north", cuts: [{ x: 9000 }] })).rejects.toThrow(/not on the wall, which goes from 0 to 6000\. The nearest place that works is 59\d0\./);
  });
});

describe("pieces that hang in the air", () => {
  const box = (name: string, x: number, y: number, z: number, w: number, d: number, h: number, more = {}): SolidItem => ({ kind: "box", name, x, y, z, w, d, h, ...more });
  const loose = (...solids: SolidItem[]) => hangingPieces(solids).map((h) => [solids[h.piece].name, h.copies]);
  const frame = box("frame", 0, 0, 0, 800, 300, 1800, { board: 20 });

  test("a shelf inside a hollow box must reach its sides", () => {
    expect(loose(frame, box("shelf", 20, 0, 600, 760, 280, 20))).toEqual([]);
    expect(loose(frame, box("shelf", 21, 0, 600, 758, 280, 20))).toEqual([]);
    expect(loose(frame, box("shelf", 60, 0, 600, 680, 280, 20))).toEqual([["shelf", 1]]);
    expect(loose({ ...frame, back: "#ffffff" }, box("shelf", 60, 0, 600, 680, 300, 20))).toEqual([]);
  });

  test("what stands on something that hangs, hangs too; repeats are counted one by one", () => {
    const legs = box("legs", 0, 0, 0, 40, 40, 700, { repeat: { count: 2, dx: 760 } });
    expect(loose(legs, box("top", 0, 0, 700, 800, 600, 30), box("vase", 300, 200, 730, 80, 80, 200))).toEqual([]);
    expect(loose(legs, box("top", 0, 0, 720, 800, 600, 30), box("vase", 300, 200, 750, 80, 80, 200))).toEqual([["top", 1], ["vase", 1]]);
    // Beside a base that goes into the ground, 0 is still the floor.
    expect(loose(box("base", 0, 0, -200, 500, 500, 200), box("tree", 900, 0, 0, 100, 100, 2000))).toEqual([]);
    expect(loose(frame, box("shelves", 20, 0, 400, 760, 280, 20, { repeat: { count: 3, dx: 400, dz: 400 } }))).toEqual([["shelves", 1]]);
  });

  test("round and slanted pieces go by their real shape, not the box around them", () => {
    const post: SolidItem = { kind: "cylinder", name: "post", x: 0, y: 0, z: 0, r: 100, length: 1000 };
    // In the corner of the box around the post, but beside the post.
    expect(loose(post, box("tag", 90, 90, 500, 50, 50, 50))).toEqual([["tag", 1]]);
    expect(loose(post, box("tag", 60, 60, 500, 50, 50, 50))).toEqual([]);
    const rod: SolidItem = { kind: "cylinder", name: "rod", x: 100, y: 0, z: 800, r: 10, length: 500, axis: "x" };
    expect(loose(post, rod)).toEqual([]);
    expect(loose(post, { ...rod, x: 110 })).toEqual([["rod", 1]]);
    const gable: SolidItem = { kind: "profile", name: "gable", y: 0, d: 100, points: [{ x: 0, z: 0 }, { x: 1000, z: 0 }, { x: 500, z: 1000 }] };
    const slab = (z: number): SolidItem => ({ kind: "slab", name: "slab", z, h: 20, points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }] });
    expect(loose(gable, slab(300))).toEqual([]);
    expect(loose(gable, slab(500))).toEqual([["slab", 1]]);
  });

  test("the tools say so, only when pieces were drawn or changed", async () => {
    const solids = [frame, box("shelf", 60, 0, 600, 680, 280, 20)];
    const r = await run("draw_solids", { name: "S", at: { x: 0, y: 0 }, solids });
    expect(said(r)).toMatch(/Hanging in the air.*"shelf" \(solid 1\), lowest at z 600.*edit_solids/);
    expect((await run("edit_solids", { name: "S", view: "iso-left" })).warnings).toBeUndefined();
    expect((await run("edit_solids", { name: "S", change: [{ solid: "shelf", x: 20, w: 760 }] })).warnings).toBeUndefined();
  });
});
