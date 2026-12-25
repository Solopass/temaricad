// Tools that take layout, curves and names off the model's hands, and tell it in words what looks wrong.
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENTITY_KINDS } from "../src/agent/toolDefs";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { fileTarget, handleMessage, toContent } from "../src/cli/mcp";
import { entityBBox } from "../src/kernel/prims";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const store = () => useDocumentStore.getState();
const host: AgentHost = { confirm: async () => true, zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array([1]), bbox: null }) };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const add = (...shapes: unknown[]) => run("add_shapes", { shapes });
const p = (x: number, y: number) => ({ x, y });
const named = (n: string) => store().doc.entities.filter((e) => e.tags?.includes(n)) as any[];
const problems = async () => ((await run("view_drawing")).warnings ?? []) as string[];

beforeEach(() => store().load(newDocument()));

describe("names", () => {
  test("a name works wherever an id does, and may stand for several shapes", async () => {
    const r = await add({ kind: "rect", name: "frame", from: p(0, 0), to: p(100, 50) }, { kind: "circle", name: "hole", center: p(20, 25), r: 5 }, { kind: "circle", name: "hole", center: p(80, 25), r: 5 });
    expect(r.added[0]).toMatchObject({ kind: "rect", name: "frame" });
    expect((await run("move_rotate_scale", { ids: ["Frame", "hole"], dx: 10 })).changed).toBe(3);
    expect((await run("list_entities", { kind: "circle" })).entities.map((e: any) => e.name)).toEqual(["hole", "hole"]);
    await expect(run("offset", { id: "hole", distance: 1, side: p(0, 0) })).rejects.toThrow(/2 objects are called 'hole'.*Use an id/);
    await expect(run("measure", { ids: ["nope"] })).rejects.toThrow(/No entity with id nope/);
    await expect(run("move_rotate_scale", { ids: ["nope"], dx: 1 })).rejects.toThrow(/Names in the drawing: frame, hole/);
    await run("boolean", { op: "subtract", ids: ["frame", "hole"] });
    // What was cut away is gone, name and all: "hole" must not come to mean the plate.
    expect([named("frame").length, named("hole").length]).toEqual([1, 0]);
    await expect(add({ kind: "circle", name: "a,b", center: p(0, 0), r: 1 })).rejects.toThrow(/without commas/);
  });

  test("a door goes in a wall by name, and the wall lists it", async () => {
    await run("new_drawing", { type: "building", units: "mm" });
    await run("add_walls", { walls: [{ a: p(0, 0), b: p(4000, 0), name: "south", thickness: 200 }] });
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: p(1500, 0), wallId: "south" }] });
    const [w] = (await run("list_entities", { kind: "wall" })).entities;
    expect(w.openings.length).toBe(1);
    expect(w.openings[0].type).toMatch(/door/i);
    expect(w.openings[0].position).toEqual(p(1500, 0));
    expect((await run("list_entities", { kind: "door" })).entities).toMatchObject([{ id: w.id }]);
    expect((await run("list_entities", { kind: "windows" })).entities).toEqual([]);
    await expect(run("list_entities", { kind: "doorway" })).rejects.toThrow(/no kind "doorway".*list kind wall/);
  });

  test("the kinds on offer are the kinds there are", async () => {
    const src = await Bun.file(join(import.meta.dir, "../src/kernel/types.ts")).text();
    const real = [...src.matchAll(/^ {2}kind: "(\w+)";/gm)].map((m) => m[1]);
    expect([...ENTITY_KINDS].sort()).toEqual([...new Set(real)].sort());
  });
});

describe("curved and mirrored shapes", () => {
  test("path: arcs are exact, and a shape can close with a curve", async () => {
    await add({ kind: "path", name: "half", points: [p(0, 0), p(100, 0), { ...p(0, 0), via: p(50, 50) }], closed: true, fill: "solid" });
    const [e] = named("half");
    expect(e.points.length).toBe(2);
    expect((await run("measure", { ids: ["half"] })).items[0].area / ((Math.PI * 50 * 50) / 2)).toBeCloseTo(1, 2);
    // The same arc walked the other way bends to the same side.
    await add({ kind: "path", name: "back", points: [p(100, 0), { ...p(0, 0), via: p(50, 50) }] });
    expect(entityBBox(named("back")[0])!.maxY).toBeCloseTo(50, 6);
    await expect(add({ kind: "path", points: [p(0, 0), { ...p(10, 0), via: p(20, 0) }] })).rejects.toThrow(/no curve goes through/);
    await expect(add({ kind: "path", points: [{ ...p(0, 0), via: p(1, 1) }, p(10, 0)] })).rejects.toThrow(/repeat the first point/);
  });

  test("curve is a smooth closed form that takes a fill; rect takes two corners in any order", async () => {
    const r = await add({ kind: "curve", points: [p(0, 0), p(50, 20), p(100, 0), p(50, -40)], closed: true, fill: "solid" }, { kind: "rect", from: p(30, 40), to: p(10, 0) });
    expect(r.fillSkippedOpenShapes).toBeUndefined();
    expect(store().doc.entities[1]).toMatchObject({ kind: "rect", center: p(20, 20), width: 20, height: 40 });
    await expect(add({ kind: "rect", from: p(0, 0), to: p(1, 1), width: 3 })).rejects.toThrow(/either from and to, or center/);
  });

  test("mirrorX makes the other half, mirrorY flips in place", async () => {
    await add({ kind: "circle", name: "eye", center: p(-30, 10), r: 5 });
    await run("copy_entities", { ids: ["eye"], mirrorX: 0, name: "right eye" });
    expect(named("right eye")[0].center.x).toBeCloseTo(30, 9);
    await run("move_rotate_scale", { ids: ["eye"], mirrorY: 0 });
    expect(named("eye")[0].center.y).toBeCloseTo(-10, 9);
    await expect(run("copy_entities", { ids: ["eye"], mirrorX: 0, count: 2 })).rejects.toThrow(/made once/);
  });
});

describe("arrange", () => {
  const slats = () => add({ kind: "rect", name: "frame", from: p(0, 0), to: p(100, 40) }, ...[0, 1, 2].map((i) => ({ kind: "rect", name: "slat", from: p(i, i), to: p(i + 10, i + 20) })));
  const lefts = () => named("slat").map((e) => +(e.center.x - e.width / 2).toFixed(6));

  test("spreads one name's shapes evenly inside a frame, in one undo step", async () => {
    await slats();
    const steps = store().undoStack.length;
    const r = await run("arrange", { items: ["slat"], direction: "row", inside: "frame", alignY: "middle" });
    expect(r.gap).toBe(17.5);
    expect(lefts()).toEqual([17.5, 45, 72.5]);
    expect(named("slat").every((e) => e.center.y === 20)).toBe(true);
    expect(store().undoStack.length).toBe(steps + 1);
    expect(store().undoStack.at(-1)!.label).toBe("Agent: arrange");
    await run("arrange", { items: ["slat"], direction: "row", inside: "frame", margin: 0 });
    expect(lefts()).toEqual([0, 45, 90]);
    await run("arrange", { items: ["slat"], direction: "row", inside: "frame", gap: 5 });
    expect(lefts()).toEqual([30, 45, 60]);
    await expect(run("arrange", { items: ["slat"], direction: "row", inside: "frame", gap: 50 })).rejects.toThrow(/don't fit: with 50 mm gaps they are 130 mm wide and there is 100 mm/);
  });

  test("without a frame the first one stays; a column goes down; pieces move as one", async () => {
    await add({ kind: "rect", name: "a", from: p(0, 0), to: p(10, 10) }, { kind: "rect", name: "b", from: p(50, 50), to: p(60, 70) }, { kind: "circle", name: "dot", center: p(55, 60), r: 1 });
    await run("arrange", { items: ["a", ["b", "dot"]], direction: "column", gap: 5, alignX: "left" });
    expect(named("a")[0].center).toEqual(p(5, 5));
    expect(named("b")[0].center).toEqual(p(5, -15));
    expect(named("dot")[0].center).toEqual(p(5, -15));
    await expect(run("arrange", { items: ["a"], alignX: "left" })).rejects.toThrow(/needs "inside"/);
    await expect(run("arrange", { items: ["a", "a"], alignX: "left" })).rejects.toThrow(/twice/);
  });
});

test("draw_solids: the whole view goes by one name", async () => {
  const r = await run("draw_solids", { at: p(0, 0), solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 100, d: 50, h: 40 }] });
  expect(r).toMatchObject({ name: "3d-view-1", shapes: 6 });
  await add({ kind: "rect", name: "page", from: p(0, 0), to: p(1000, 1000) });
  expect((await run("arrange", { items: ["3d-view-1"], inside: "page", alignX: "right" })).items[0].maxX).toBe(1000);
  expect(store().undoStack.every((s) => s.label.startsWith("Agent: "))).toBe(true);
  expect(await problems()).toEqual([]);
  await expect(run("draw_solids", { at: p(0, 0), solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 100, d: 50 }] })).rejects.toThrow(/solids\[0\]: missing "h"/);
});

describe("view_drawing says what looks wrong", () => {
  beforeEach(() => run("new_drawing", { type: "part", units: "mm" }));
  const cases: [string, unknown[], RegExp][] = [
    ["text on text", [{ kind: "text", text: "ONE", position: p(0, 0), size: 10 }, { kind: "text", text: "TWO", position: p(5, 3), size: 10 }], /"ONE".*"TWO".*overlap/],
    ["text wider than its box", [{ kind: "rect", from: p(0, 0), to: p(40, 20) }, { kind: "text", text: "FAR TOO WIDE", position: p(20, 5), size: 10, align: "center" }], /sticks out.*Make it/],
    ["covered by a later fill", [{ kind: "circle", center: p(20, 20), r: 5 }, { kind: "rect", from: p(0, 0), to: p(40, 40), fill: "solid" }], /can't be seen/],
    ["drawn twice", [{ kind: "circle", center: p(0, 0), r: 5 }, { kind: "circle", center: p(0, 0), r: 5 }], /exactly on top/],
    ["a corner that doesn't close", [{ kind: "line", a: p(0, 0), b: p(100, 0) }, { kind: "line", a: p(100.1, 0), b: p(100, 80) }], /0.1 mm apart/],
    ["uneven spacing", [0, 40, 83, 123].map((x) => ({ kind: "circle", center: p(x, 0), r: 10 })), /40, 43, 40 mm.*arrange/],
    ["a stray object", [...[0, 30, 60].map((x) => ({ kind: "rect", from: p(x, 0), to: p(x + 20, 20 + x) })), { kind: "circle", center: p(6000, 0), r: 10 }], /away from everything else/],
  ];
  for (const [what, shapes, says] of cases)
    test(what, async () => {
      await add(...shapes);
      const found = await problems();
      expect(found).toBeArrayOfSize(1);
      expect(found[0]).toMatch(says);
    });

  test("and says nothing about a tidy drawing", async () => {
    await add(
      { kind: "rect", from: p(0, 0), to: p(200, 100), fill: "solid", color: "#eeeeee" },
      ...[40, 80, 120, 160].map((x) => ({ kind: "circle", center: p(x, 30), r: 10, fill: "solid", color: "#336699" })),
      { kind: "text", text: "LABEL", position: p(100, 70), size: 12, align: "center" },
      { kind: "line", a: p(0, 150), b: p(200, 150) }, { kind: "line", a: p(200, 150), b: p(200, 180) },
    );
    await run("add_dimensions", { dimensions: [{ type: "horizontal", p1: p(0, 0), p2: p(200, 0), offset: -15 }] });
    expect(await problems()).toEqual([]);
  });
});

test("rooms with doors pass the whole check; room and text problems arrive in one list", async () => {
  await run("new_drawing", { type: "building", units: "mm" });
  const r = await run("add_rooms", { rooms: [{ name: "Living", x: 0, y: 0, width: 5000, height: 4000 }, { name: "Bath", x: 5100, y: 0, width: 2000, height: 4000 }], thickness: 200 });
  await run("insert_symbols", { symbols: [{ symbol: "door-single", position: p(1500, -100), wallId: r.rooms[0].walls.bottom }] });
  await add({ kind: "text", text: "ONE", position: p(0, 6000), size: 250 }, { kind: "text", text: "TWO", position: p(100, 6050), size: 250 });
  const found = await problems();
  expect(found).toBeArrayOfSize(2);
  expect(found[0]).toMatch(/Bath.*no door/);
  expect(found[1]).toMatch(/overlap/);
  await run("undo", {});
  await run("insert_symbols", { symbols: [{ symbol: "door-single", position: p(5050, 2000), wallId: r.rooms[0].walls.right }] });
  expect(await problems()).toEqual([]);
});

test("tcad has the same: arrange and check by id", () => {
  const s = new Session();
  for (const [id, x] of [["a", 0], ["b", 12], ["c", 90]] as const) execute(s, "draw.rect", { id, from: [x, 0], to: [x + 10, 10] });
  expect(execute(s, "arrange", { items: ["a", "b", "c"], direction: "row" })).toMatchObject({ ok: true, data: { gap: 35, changed: 1 } });
  expect(execute(s, "check")).toMatchObject({ ok: true, data: { total: 0 } });
  expect(execute(s, "arrange", { items: ["a", "zz"], alignX: "left" })).toMatchObject({ ok: false, error: { code: "not_found" } });
});

test("tcad mcp answers export_png with a picture, alone and in a batch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tcad-mcp-"));
  try {
    const target = fileTarget(join(dir, "a.tcad"));
    const { run: cli } = await import("../src/cli/run");
    cli(["new", join(dir, "a.tcad")]);
    const call = async (name: string, args: object) => ((await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, target)) as any).result;
    await call("draw_circle", { center: [0, 0], r: 50 });
    for (const r of [await call("export_png", { width: 200 }), await call("batch", { steps: [{ command: "draw.line", args: { from: [0, 0], to: [50, 0] } }, { command: "export.png", args: { width: 200 } }] })]) {
      expect(r.isError).toBe(false);
      expect(r.content.map((c: any) => c.type)).toEqual(["text", "image"]);
      expect(Buffer.from(r.content[1].data, "base64").subarray(1, 4).toString()).toBe("PNG");
      expect(r.content[0].text).not.toContain("base64");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(toContent('{"format":"pdf","base64":"x"}')).toEqual([{ type: "text", text: '{"format":"pdf","base64":"x"}' }]);
});

test("edit_solids: changes a 3D view by its name, and tells what it is made from", async () => {
  await run("draw_solids", { name: "wall", at: p(0, 0), view: "perspective-right", solids: [{ kind: "box", name: "panel", x: 0, y: 0, z: 0, w: 100, d: 50, h: 40 }] });
  const steps = store().undoStack.length;
  const r = await run("edit_solids", { name: "wall", change: [{ solid: "panel", h: 80 }], add: [{ kind: "box", name: "stud", x: 0, y: 50, z: 0, w: 40, d: 90, h: 90 }] });
  expect(r.solids).toBe(2);
  expect(store().undoStack.length).toBe(steps + 1);
  const info = await run("edit_solids", { name: "wall" });
  expect(info.solids[0]).toMatchObject({ name: "panel", h: 80 });
  expect(info.view.turn).toBe(35);
  await expect(run("edit_solids", { name: "wall", change: [{ solid: "door", h: 1 }] })).rejects.toThrow(/no solid "door"/);
});

test("draw_wall_view and edit_wall_view: a wall from a short list of layers", async () => {
  const r = await run("draw_wall_view", { name: "M1", at: p(0, 0), width: 1000, height: 1200, layers: [{ kind: "panels", name: "metal panels", thickness: 20 }, { kind: "sheet", name: "insulation", thickness: 150, material: "rockwool" }, { kind: "bars", name: "studs", thickness: 150 }] });
  expect(r.wall.layers.map((l: { front: number }) => l.front)).toEqual([0, 20, 170]);
  const steps = store().undoStack.length;
  const e = await run("edit_wall_view", { name: "M1", change: [{ layer: "insulation", thickness: 100 }] });
  expect(e.wall.thickness).toBe(270);
  expect(store().undoStack.length).toBe(steps + 1);
  expect((await run("edit_wall_view", { name: "M1" })).layers[1]).toMatchObject({ name: "insulation", thickness: 100 });
  await expect(run("edit_wall_view", { name: "M1", change: [{ layer: "brick", thickness: 1 }] })).rejects.toThrow(/no layer "brick"/);
});

test("add_callouts and add_view_dimensions point at the layers of a wall by name", async () => {
  await run("draw_wall_view", { name: "M1", at: p(0, 0), width: 1000, height: 1200, layers: [{ kind: "panels", name: "metal panels", thickness: 20 }, { kind: "sheet", name: "insulation", thickness: 150, material: "rockwool", note: "{thickness} WOOL" }] });
  const steps = store().undoStack.length;
  const c = await run("add_callouts", { callouts: [{ text: "ACM\\nM1", view: "M1", part: "metal panels" }, { text: "note", tip: p(0, 0), at: p(-500, 0) }] });
  expect(c.callouts[0].pointsAt).toBe("metal panels");
  const d = await run("add_view_dimensions", { view: "M1", dimensions: [{ measure: "thickness", part: "insulation" }, { measure: "width" }] });
  expect(d.dimensions.map((x: { size: number }) => x.size)).toEqual([150, 1000]);
  expect(store().undoStack.length).toBe(steps + 2);
  await run("edit_wall_view", { name: "M1", change: [{ layer: "insulation", thickness: 100 }] });
  expect(store().doc.entities.find((e) => e.id === d.dimensions[0].id)).toMatchObject({ real: 100 });
  await expect(run("add_callouts", { callouts: [{ text: "x", view: "M1", part: "brick" }] })).rejects.toThrow(/metal panels, insulation/);
});

test("draw_panels: a gable by its outline, and a soffit", async () => {
  const outline = [p(0, 0), p(6000, 0), p(6000, 3000), p(3000, 4500), p(0, 3000)];
  const r = await run("draw_panels", { name: "gable", outline, panelWidth: 1200, panelHeight: 2400 });
  expect(r.panels.some((q: { shape?: string }) => q.shape?.includes("slopes"))).toBe(true);
  await expect(run("draw_panels", { name: "none", panelWidth: 1200, panelHeight: 2400 })).rejects.toThrow(/width/);
  await run("draw_panels", { name: "canopy", face: "soffit", width: 6000, height: 2000, panelWidth: 1200, panelHeight: 1000 });
  await expect(run("draw_panel_details", { panels: "canopy" })).rejects.toThrow(/soffit/);
});

test("draw_panel_details and edit_panel_details: the close-ups of a layout, by its name", async () => {
  await run("draw_panels", { name: "north", width: 5000, height: 4000, panelWidth: 1200, panelHeight: 2000, title: "North wall" });
  const r = await run("draw_panel_details", { panels: "north" });
  expect(r.details.map((d: any) => d.letter)).toEqual(["A", "B", "C", "D", "E"]);
  expect(r).toMatchObject({ name: "panel-details-1", sheet: expect.stringContaining("Panel Details") });
  await expect(run("draw_panel_details", { panels: "north" })).rejects.toThrow(/details already/);
  expect((await run("edit_panel_details", { name: r.name, insulation: 80, details: ["base", "top"] })).details).toHaveLength(2);
  expect(await run("edit_panel_details", { name: r.name })).toMatchObject({ insulation: 80, system: "composite", title: "North wall", details: [{ kind: "base" }, { kind: "top" }] });
  await expect(run("draw_panel_details", { panels: "south" })).rejects.toThrow(/no panel layout called/);
  await expect(run("edit_panel_details", { name: "north" })).rejects.toThrow(/no panel details called/);
});

test("draw_panel_flats: the flat pieces of a layout, by its name", async () => {
  await run("draw_panels", { name: "north", width: 5000, height: 4000, panelWidth: 1200, panelHeight: 2000, corners: { left: { kind: "wraps", size: 150 } } });
  const steps = store().undoStack.length;
  const r = await run("draw_panel_flats", { panels: "north" });
  expect(r).toMatchObject({ name: "panel-flats-1", sheet: expect.stringContaining("Flat Patterns") });
  // One that wraps the corner for each row, and a plain one.
  expect(r.patterns).toHaveLength(2);
  expect(r.patterns[0].flatWidth - r.patterns[1].flatWidth).toBeCloseTo(150 - 2.03, 1);
  expect(store().undoStack.length).toBe(steps + 1);
  await expect(run("draw_panel_flats", { panels: "south" })).rejects.toThrow(/no panel layout called/);
});

test("draw_panels and edit_panels: the app does the arithmetic and makes the table", async () => {
  store().load({ ...newDocument(), units: "mm" });
  const r = await run("draw_panels", { name: "north", at: p(0, 0), width: 5000, height: 2400, panelWidth: 1200, panelHeight: 2400, joint: 10, system: "plain", around: "notch", across: "left", up: "bottom", numbers: "same", openings: [{ x: 1300, y: 800, width: 600, height: 600, name: "W1" }] });
  expect(r).toMatchObject({ name: "north", count: 5, panels: [{ number: "1", count: 3, width: 1200 }, { number: "2", count: 1, cutOuts: 1 }, { number: "3", width: 160 }] });
  const e = await run("edit_panels", { name: "north", across: "even", openings: [] });
  expect(e.panels).toEqual([expect.objectContaining({ number: "1", count: 5, width: 992, height: 2400 })]);
  expect(await run("edit_panels", { name: "north" })).toMatchObject({ width: 5000, joint: 10, across: "even", count: 5 });
  const c = await run("edit_panels", { name: "north", system: "composite", title: "North wall", finish: "Jade" });
  expect(c.panels[0]).toMatchObject({ number: "1", count: 5, height: 2400, flat: [expect.any(Number), expect.any(Number)] });
  expect(await run("edit_panels", { name: "north" })).toMatchObject({ joint: 16, returns: [25], title: "North wall", finish: "Jade" });
  await expect(run("edit_panels", { name: "south" })).rejects.toThrow(/no panel layout called/);
  await expect(run("edit_panels", { name: "north", joint: 5000 })).rejects.toThrow(/joint/);
});

test("add_table and edit_table: a spec block in the drawing's own mm", async () => {
  const d = newDocument();
  store().load({ ...d, layers: [{ ...d.layers[0], scale: 10 }] });
  const t = await run("add_table", { rows: [["TYPE:", "ACM"], ["FINISH:", "A LONG TEXT THAT HAS TO WRAP"]], at: p(0, 1000), widths: [300, 400], size: 40 });
  expect(t).toMatchObject({ name: "table-1", width: 700, bbox: { minX: 0, maxY: 1000 } });
  expect(named("table-1").map((e) => e.height * 10)).toEqual([40, 40, 40, 40]);
  const e = await run("edit_table", { name: "table-1", set: [{ row: 0, column: 1, text: "STEEL" }], lines: "grid" });
  expect(e.rows).toBe(2);
  expect(await run("edit_table", { name: "table-1" })).toMatchObject({ rows: [["TYPE:", "STEEL"], ["FINISH:", expect.any(String)]], size: 40, widths: [300, 400], lines: "grid" });
  await expect(run("edit_table", { name: "nope" })).rejects.toThrow(/no table called/);
});
