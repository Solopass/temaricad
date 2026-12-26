// 3D walls, undersides and sheets as the local model asked for them on 2026-12-25, and what has to come out.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { dimGeometry, dimStyleOf, textBox } from "../src/kernel/dimensions";
import { parseLength } from "../src/kernel/units";
import { booleanPolygons } from "../src/kernel/regionOps";
import type { DimensionEntity } from "../src/kernel/types";
import { isPartCallout, isViewNote } from "../src/state/viewNotes";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { host } from "../bench/window";

const doc = () => useDocumentStore.getState().doc;
const run = (tool: string, args: object) => runAgentTool(tool, args, host) as Promise<any>;
const undoSteps = () => useDocumentStore.getState().undoStack.length;
const at = { x: 0, y: 0 };
const cut = { bottom: "8 in", left: "18 in", right: "18 in" };
const panels = { kind: "panels", thickness: "3/8 in", name: "phenolic panels", material: "wood-light" };
const gap = { kind: "gap", thickness: "1 in", name: "air gap" };
const wool = { kind: "sheet", thickness: "4 in", name: "mineral wool", material: "rockwool" };
const board = { kind: "sheet", thickness: "5/8 in", name: "sheathing", material: "sheathing" };
const studs = { kind: "bars", thickness: "6 in", shape: "c", runs: "up", spacing: "16 in", name: "metal studs", material: "brushed-metal" };
const drywall = { kind: "sheet", thickness: "5/8 in", name: "drywall" };
const ALL = ["phenolic panels", "air gap", "mineral wool", "sheathing", "metal studs", "drywall"];
const wall = (layers: object[], more: object = {}) => run("draw_wall_view", { at, name: "wall", width: "12 ft", height: "8 ft", notes: true, layers, ...more });
const layers = async () => (await run("edit_wall_view", { name: "wall" })).layers as { name: string; kind: string; within?: boolean; cut?: object }[];
const names = async () => (await layers()).map((l) => l.name);
/** Pairs of dimension numbers that lie on each other. */
const crossed = () => {
  const boxes = doc().entities.filter((e): e is DimensionEntity => e.kind === "dimension").map((e) => textBox(dimGeometry(e, doc().layers[0].scale, dimStyleOf(doc()), doc().units).text!));
  return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => booleanPolygons([a], [b], "intersect").length)).length;
};

beforeEach(async () => {
  useDocumentStore.getState().load(newDocument());
  await run("new_drawing", { type: "building", units: "architectural" });
});

describe("walls in 3D", () => {
  test("every layer is labelled with its thickness, the air gap too, and no numbers overlap", async () => {
    const r = await wall([panels, gap, wool, board, studs, drywall]);
    expect(r.labels.sort()).toEqual(['1" AIR GAP', '3/8" PHENOLIC PANELS', '4" MINERAL WOOL', '5/8" DRYWALL', '5/8" SHEATHING', '6" METAL STUDS @ 16" O.C.']);
    expect(r.order).toBe(`Outside to inside: ${ALL.join(", ")}.`);
    expect(r.changed).toBeUndefined();
    expect(crossed()).toBe(0);
    const tip = () => doc().entities.find((e) => isPartCallout(e) && e.callout.on.part === "air gap") as any;
    const before = tip().callout.points[0];
    await run("edit_wall_view", { name: "wall", change: [{ layer: "air gap", thickness: "2 in" }, { layer: "mineral wool", thickness: "1 in" }] });
    expect(tip().text).toBe('2" AIR GAP');
    expect(tip().callout.points[0]).not.toEqual(before);
    expect(crossed()).toBe(0);
    expect((await run("add_callouts", { callouts: [{ text: "VENTILATED", view: "wall", part: "air gap" }] })).callouts[0].pointsAt).toBe("air gap");
  });

  test("layers with one name are changed in turn or by number, never the first one three times", async () => {
    await wall([{ ...board, name: "board" }, gap, { ...board, name: "board" }, studs]);
    const sizes = async () => (await run("edit_wall_view", { name: "wall" })).layers.map((l: any) => l.thickness);
    const before = await sizes();
    await run("edit_wall_view", { name: "wall", change: [{ layer: "board", thickness: "1 in" }, { layer: "board", thickness: "2 in" }] });
    expect(await sizes()).toEqual([before[0], before[1], before[2], before[3]].map((v, i) => (i === 0 ? expect.anything() : i === 2 ? expect.anything() : v)));
    expect((await sizes())[0]).not.toEqual((await sizes())[2]);
    await expect(run("edit_wall_view", { name: "wall", change: [{ layer: "board", thickness: "3 in" }] })).rejects.toThrow(/2 layers are called "board".*0: board/);
    await expect(run("edit_wall_view", { name: "wall", change: [{ layer: "metal studs", thickness: "3 in" }, { layer: "metal studs", thickness: "4 in" }] })).rejects.toThrow(/two different values for thickness/);
    await run("edit_wall_view", { name: "wall", change: [{ layer: 2, thickness: "3 in" }] });
    expect(await sizes()).toHaveLength(4);
  });

  test("cuts that hide the layers behind are left out", async () => {
    const r = await wall([panels, gap, wool, board, studs, drywall].map((l) => (l === gap ? l : { ...l, cut: { ...cut, top: 0 } })));
    expect(r.changed.join()).toMatch(/cuts of "phenolic panels", .* were left out/);
    expect((await layers()).some((l) => l.cut)).toBe(false);
    expect(r.labels).toHaveLength(6);
    // A cut that hides nothing stays.
    const fine = await wall([panels, gap, { ...wool, cut: { bottom: "4 in" } }, board, studs, drywall]);
    expect(fine.changed).toHaveLength(1);
    expect((await layers()).filter((l) => l.cut)).toHaveLength(1);
  });

  test("drywall made of bars, sheathing inside another layer, and a list from inside to outside", async () => {
    const r = await wall([panels, gap, wool, { ...board, within: true }, studs, { ...studs, name: "drywall", thickness: "5/8 in", within: true }]);
    expect(r.changed).toHaveLength(2);
    expect((await layers()).map((l) => [l.name, l.kind, !!l.within])).toEqual([["phenolic panels", "panels", false], ["air gap", "gap", false], ["mineral wool", "sheet", false], ["sheathing", "sheet", false], ["metal studs", "bars", false], ["drywall", "sheet", false]]);
    expect((await wall([drywall, studs, board, wool, gap, panels])).changed.join()).toMatch(/turned round/);
    expect(await names()).toEqual(ALL);
    // Insulation between studs, and girts in insulation, are within on purpose.
    await wall([panels, { ...studs, name: "studs" }, { kind: "sheet", name: "batt insulation", thickness: "4 in", within: true, material: "rockwool" }, drywall]);
    expect((await layers())[2].within).toBe(true);
  });

  test("drawn again under its name it takes the place of the first, labels and all, in one step", async () => {
    await wall([panels, gap, wool, board, studs, drywall]);
    const count = doc().entities.length;
    const steps = undoSteps();
    const r = await wall([panels, gap, wool, board, studs, drywall], { at: { x: 5000, y: 0 }, scale: 0.5 });
    expect(r.changed.join()).toMatch(/scale 0.5 was left out.*took the place/);
    expect(doc().entities).toHaveLength(count);
    expect(undoSteps()).toBe(steps + 1);
    await run("delete_entities", { ids: ["wall"] });
    expect(doc().entities).toEqual([]);
    await run("undo", {});
    expect(doc().entities.filter(isViewNote).length).toBeGreaterThan(6);
  });

  test("drywall goes behind the studs, wherever the model puts it", async () => {
    for (const where of [{}, { before: "metal studs" }, { before: 4 }, { before: -1 }, { before: 9 }, { after: "metal studs" }, { after: 4 }, { before: "4", within: true, material: "sheathing" }]) {
      await wall([panels, gap, wool, board, studs]);
      const r = await run("edit_wall_view", { name: "wall", change: [{ layer: "mineral wool", thickness: "3 in" }], add: [{ ...drywall, ...where }] });
      expect(await names()).toEqual(ALL);
      expect(r.labels).toContain('5/8" DRYWALL');
      expect(r.labels).toContain('3" MINERAL WOOL');
      expect(crossed()).toBe(0);
    }
    // Exterior sheathing stays where it was put.
    await run("edit_wall_view", { name: "wall", remove: ["sheathing"], add: [{ ...board, name: "gypsum sheathing", before: "metal studs" }] });
    expect(await names()).toEqual([...ALL.slice(0, 3), "gypsum sheathing", ...ALL.slice(4)]);
  });

  test("a second layer of the same name and studs renamed to drywall are refused, panels go in front of the gap", async () => {
    await wall([panels, gap, wool, board, studs, drywall]);
    await expect(run("edit_wall_view", { name: "wall", add: [drywall] })).rejects.toThrow(/has a layer "drywall" already/);
    await expect(run("edit_wall_view", { name: "wall", change: [{ layer: "metal studs", name: "plaster" }] })).rejects.toThrow(/would turn the layer "metal studs" into "plaster"/);
    await run("edit_wall_view", { name: "wall", remove: ["phenolic panels"] });
    await run("edit_wall_view", { name: "wall", add: [{ ...panels, before: 1 }] });
    expect(await names()).toEqual(ALL);
  });
});

describe("lights in the underside of a canopy", () => {
  const canopy = { width: "20 ft", height: "6 ft", panelWidth: "4 ft", panelHeight: "3 ft", system: "plain" };
  const light = (x: string, y: string) => ({ x, y, width: "1 ft", height: "1 ft" });
  const mm = (size: string) => parseLength(size, "mm", true);
  const openings = async (name: string) => (await run("edit_panels", { name })).openings.map((o: any) => [mm(o.x) + mm(o.width) / 2, mm(o.y) + mm(o.height) / 2].map(Math.round));

  test("whole panels, with each light in the middle of one", async () => {
    const r = await run("draw_panels", { ...canopy, title: "Canopy Underside", name: "c", around: "joints", openings: [light("middle at 6 ft", "middle"), light("middle at 14 ft", "middle")] });
    expect(r.count).toBe(10);
    expect(r.changed).toHaveLength(3);
    expect((await run("edit_panels", { name: "c" })).face).toBe("soffit");
    const [a, b] = await openings("c");
    expect(a[0] + b[0]).toBe(6096);
    expect(a[1]).toBe(b[1]);
    expect(Math.abs(a[1] - 457.2)).toBeLessThan(10);
    const e = await run("edit_panels", { name: "c", openings: [light("evenly", "middle"), light("evenly", "middle")] });
    expect(e.count).toBe(10);
    expect((await openings("c"))[0]).toEqual(a);
  });

  test("a place given in numbers stays, with a warning that has places that work", async () => {
    await run("draw_panels", { ...canopy, face: "soffit", name: "c" });
    const r = await run("edit_panels", { name: "c", openings: [light("7.5 ft", "1 ft"), light("13.5 ft", "1 ft")] });
    expect(r.warnings.join()).toMatch(/A joint runs through a hole.*hole 1 at x 5'-6/);
    expect((await openings("c"))[0][0]).toBe(2438);
    // Windows in a wall go on having the joints in line with them.
    await run("draw_panels", { ...canopy, name: "w", height: "12 ft", openings: [{ x: "8 ft", y: "3 ft", width: "3 ft", height: "2 ft" }] });
    expect(await run("edit_panels", { name: "w" })).toMatchObject({ around: "joints" });
  });
});

test("sections say what they show, and a set with a sheet of its own gets no second one", async () => {
  await run("draw_panels", { name: "north", width: "30 ft", height: "14 ft", panelWidth: "4 ft", panelHeight: "7 ft", system: "composite", openings: [{ name: "W1", x: "5 ft", y: "3 ft", width: "6 ft", height: "5 ft" }, { name: "D1", kind: "door", x: "20 ft", y: 0, width: "3 ft", height: "7 ft" }] });
  const r = await run("draw_panel_sections", { panels: "north", name: "cuts" });
  expect(r.sections.length).toBeGreaterThan(1);
  expect(r.note).toMatch(/Without cuts it drew \d sections/);
  expect(r.sheet).toBeDefined();
  await expect(run("add_layout", { show: ["cuts"] })).rejects.toThrow(/has a sheet of its own already/);
  await run("add_layout", { show: ["north"] });
});
