// Cutting files that the local model got wrong in the night of 2026-12-25 and called right: a notch cut off at a slant,
// slot ends that were half round, a groove left on the layer that is cut through, and dimensions in the machine's file.
import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { fromBase64 } from "../src/agent/fileTools";

const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const store = () => useDocumentStore.getState();
const points = (list: (number | string)[][], unit = "") => list.map(([x, y]) => ({ x: unit ? `${x} ${unit}` : x, y: unit ? `${y} ${unit}` : y }));
const outline = (list: number[][], unit = "") => ({ kind: "polyline", closed: true, points: points(list, unit) });
const rect = (x: number, y: number, w: number, h: number, more = {}) => ({ kind: "rect", from: { x, y }, to: { x: x + w, y: y + h }, ...more });
const dxf = (r: any) => new TextDecoder().decode(fromBase64(r.__file.base64));

beforeEach(async () => {
  store().load(newDocument());
  await run("new_drawing", { type: "part", units: "mm" });
});

describe("a notch without its inner corner", () => {
  const slanted = [[0, 0], [8, 0], [8, 4.5], [6, 6], [0, 6]];
  beforeEach(() => run("new_drawing", { type: "part", units: "inches" }));

  test("no file is made, and the missing point is named", async () => {
    await run("add_shapes", { shapes: [outline(slanted, "in")] });
    const r = await run("check_cutting", { units: "in" });
    expect(r.ready).toBe(false);
    expect(r.notes).toBeUndefined();
    expect(r.problems[0].message).toContain("the point (6 in, 4.5 in) would make a square step, and (8 in, 6 in) a full corner");
    await expect(run("export_cutting", { path: "a.dxf", units: "in" })).rejects.toThrow(/No file was made.*\(6 in, 4\.5 in\).*meant: \["slant"\]/);
  });

  test("a bevel that is meant goes through, and the user hears of it", async () => {
    await run("add_shapes", { shapes: [outline(slanted, "in")] });
    expect(await run("check_cutting", { units: "in", meant: ["slant"] })).toMatchObject({ ready: true, notes: [{ type: "slant" }] });
    const r = await run("export_cutting", { path: "a.dxf", units: "in", meant: ["slant"] });
    expect(r).toMatchObject({ exported: "a.dxf", ready: true });
    expect(r.tellUser).toContain("slant");
    await expect(run("check_cutting", { meant: ["anything"] })).rejects.toThrow(/'meant' must be/);
  });

  test("the points are the right way round for clockwise outlines and holes, too", async () => {
    await run("new_drawing", { type: "part", units: "mm" });
    await run("add_shapes", { shapes: [outline([[0, 60], [60, 60], [80, 45], [80, 0], [0, 0]])] });
    expect((await run("check_cutting")).problems[0].message).toContain("the point (60 mm, 45 mm) would make a square step, and (80 mm, 60 mm) a full corner");
  });
});

describe("slots with round ends", () => {
  const half = (x: number) => ({ kind: "path", closed: true, points: [{ x: x + 5, y: 55 }, { x: x + 55, y: 55 }, { x: x + 60, y: 60, via: { x: x + 58.536, y: 56.464 } }, { x: x + 55, y: 65 }, { x: x + 5, y: 65 }, { x, y: 60, via: { x: x + 1.464, y: 63.536 } }] });

  test("ends that are half round are told as such, with the place the arc goes on through", async () => {
    await run("add_shapes", { shapes: [rect(0, 0, 400, 120), half(70)] });
    const r = await run("check_cutting");
    expect(r.ready).toBe(false);
    expect(r.problems.map((p: any) => p.type)).toEqual(["round"]);
    expect(r.problems[0].message).toMatch(/2 round ends are only partly round\. A straight edge runs from \(130 mm, 60 mm\) to \(125 mm, 65 mm\), where the arc would go on through \(128\.53\d mm, 63\.53\d mm\)/);
    await expect(run("export_cutting", { path: "a.dxf" })).rejects.toThrow(/shape slot/);
  });

  test("a rect with half its height as corner radius, a D-shaped hole and rounded corners pass", async () => {
    await run("add_shapes", { shapes: [
      rect(0, 0, 400, 120, { cornerRadius: 10 }),
      rect(70, 55, 60, 10, { cornerRadius: 5 }),
      { kind: "path", closed: true, points: [{ x: 190, y: 40 }, { x: 190, y: 80, via: { x: 230, y: 60 } }] },
    ] });
    expect(await run("export_cutting", { path: "a.dxf" })).toMatchObject({ ready: true, parts: 1, holes: 2 });
  });
});

describe("sizes to compare with the task", () => {
  test("a slot is drawn by its length over all, and the check says every size", async () => {
    await run("add_shapes", { shapes: [rect(0, 0, 400, 120), { kind: "circle", center: { x: 200, y: 60 }, r: 15 }, ...[100, 300].map((x) => ({ kind: "slot", center: { x, y: 60 }, length: 60, width: 10 }))] });
    expect((await run("check_cutting")).sizes).toEqual([
      "part: 400 mm x 120 mm, middle at (200 mm, 60 mm)",
      "hole: round, 30 mm across, middle at (200 mm, 60 mm)",
      "2 x hole: slot with round ends, 60 mm long over all and 10 mm wide, middle at (100 mm, 60 mm), (300 mm, 60 mm)",
    ]);
    await expect(run("add_shapes", { shapes: [{ kind: "slot", center: { x: 0, y: 0 }, length: 10, width: 10 }] })).rejects.toThrow(/over all/);
  });

  test("a turned slot keeps its real length, and a rounded rectangle is no slot", async () => {
    await run("add_shapes", { shapes: [{ kind: "slot", center: { x: 0, y: 0 }, length: 60, width: 10, rotation: 30 }, rect(100, 0, 60, 10, { cornerRadius: 2 })] });
    const { sizes } = await run("check_cutting");
    expect(sizes[0]).toContain("60 mm long over all and 10 mm wide");
    expect(sizes[1]).toContain("part: 60 mm x 10 mm");
  });
});

describe("the outline of a part on a layer that isn't cut through", () => {
  // The calls that replaced a right file by a wrong one in the test of 2026-12-25.
  const side = async () => {
    await run("set_layer", { name: "GROOVE", work: "pocket", depth: "1/4 in" });
    await run("set_layer", { name: "DRILL", work: "drill" });
    await run("add_shapes", { shapes: [rect(0, 0, 508, 152.4, { name: "outline", layer: "Layer 1" }), rect(25.4, 12.7, 457.2, 6.35, { name: "groove", layer: "GROOVE" }), ...[50.8, 457.2].map((x) => ({ kind: "circle", center: { x, y: 127 }, r: 2.38125, name: "holes", layer: "DRILL" }))] });
  };

  test("stops the file whatever the model says, and says how to repair it", async () => {
    await side();
    expect(await run("export_cutting", { path: "a.dxf", units: "in" })).toMatchObject({ ready: true, parts: 1, holes: 2 });
    const changed = await run("set_layer", { name: "LAYER 1", work: "pocket", depth: "1/4 in" });
    expect(changed.warnings[0]).toMatch(/layer "Layer 1" before: outline\. None of it is cut through now/);
    await run("set_layer", { name: "Layer 1", ids: ["groove"] });
    for (const more of [{}, { ids: ["groove", "holes"] }, { layers: ["DRILL"] }]) {
      const args = { units: "in", meant: ["layer", "slant", "round"], ...more };
      expect((await run("check_cutting", args)).problems[0]).toMatchObject({ type: "outline" });
      await expect(run("export_cutting", { path: "a.dxf", ...args })).rejects.toThrow(/No file was made.*never comes out of the sheet/);
    }
    const outline = store().doc.entities.find((e) => e.tags?.includes("outline"))!;
    await run("set_layer", { name: "CUT", work: "through", ids: [outline.id] });
    expect(await run("export_cutting", { path: "a.dxf", units: "in", meant: ["layer"] })).toMatchObject({ ready: true, parts: 1, width: 20 });
  });

  test("recesses with holes in them, over the edge or as large as the part, and work on a cut blank pass", async () => {
    const types = async () => ((await run("check_cutting", { meant: ["layer"] })).problems as any[]).filter((p) => p.type === "outline");
    await side();
    await run("add_shapes", { shapes: [rect(-10, 60, 530, 30, { layer: "GROOVE" }), rect(100, 65, 10, 10, { layer: "DRILL" }), rect(0, 0, 508, 152.4, { layer: "GROOVE" })] });
    expect(await types()).toEqual([]);
    await run("new_drawing", { type: "part", units: "mm" });
    await run("set_layer", { name: "ART", work: "engrave", depth: 1 });
    await run("add_shapes", { shapes: [rect(0, 0, 100, 50), rect(10, 10, 20, 20)] });
    expect(await types()).toEqual([]);
  });
});

describe("layers for a machine", () => {
  test("a groove left on the layer that is cut through stops the file until it is moved", async () => {
    await run("set_layer", { name: "CUT", work: "through" });
    expect(await run("set_layer", { name: "GROOVE", work: "pocket", depth: "0.25 in" })).toMatchObject({ created: true, work: "pocket", depth: 6.35 });
    await run("add_shapes", { shapes: [rect(0, 0, 508, 152.4, { name: "board" }), rect(25.4, 12.7, 457.2, 6.35, { name: "groove" })], layer: "CUT" });
    await expect(run("export_cutting", { path: "a.dxf", units: "in" })).rejects.toThrow(/Layer "GROOVE" is set to pocket, but nothing is on it.*set_layer/);
    expect(await run("set_layer", { name: "GROOVE", ids: ["groove"] })).toMatchObject({ created: false, moved: 1 });
    expect(await run("export_cutting", { path: "a.dxf", units: "in" })).toMatchObject({ ready: true, parts: 1, holes: 0, layerNames: ["CUT", "GROOVE_pocket_0.25in"] });
    expect((await run("get_drawing_info")).layers.at(-1)).toMatchObject({ name: "GROOVE", work: "pocket", depth: 6.35 });
  });

  test("one add_shapes draws on several layers without set_layer in between", async () => {
    await run("set_layer", { name: "CUT", work: "through" });
    await run("set_layer", { name: "GROOVE", work: "pocket", depth: 6 });
    await run("add_shapes", { shapes: [rect(0, 0, 500, 150, { layer: "cut" }), rect(25, 12, 450, 6)] });
    const names = store().doc.entities.map((e) => store().doc.layers.find((l) => l.id === e.layerId)!.name);
    expect(names).toEqual(["CUT", "GROOVE"]);
    await expect(run("add_shapes", { shapes: [rect(0, 0, 5, 5, { layer: "NOPE" })] })).rejects.toThrow(/No layer named "NOPE"/);
  });

  test("the plain DXF is refused for a machine, and the clean one has no dimensions", async () => {
    await run("set_layer", { name: "CUT", work: "through" });
    await run("add_shapes", { shapes: [rect(0, 0, 250, 150), { kind: "circle", center: { x: 125, y: 75 }, r: 20 }] });
    await run("add_dimensions", { dimensions: [{ type: "horizontal", p1: { x: 0, y: 0 }, p2: { x: 250, y: 0 }, offset: -30 }] });
    await expect(run("export", { path: "plate.dxf", format: "dxf" })).rejects.toThrow(/with 1 text or dimension\. For the machine use export_cutting \{"path": "plate\.dxf"\}/);
    expect(dxf(await run("export", { path: "plate.dxf", format: "dxf", whole: true }))).toContain("DIMENSION");
    expect(dxf(await run("export_cutting", { path: "plate.dxf" }))).not.toContain("DIMENSION");
    await expect(run("export", { path: "plate.svg", format: "svg", whole: true })).rejects.toThrow(/only for dxf/);
  });

  test("without such layers the plain DXF is made and says what is in it", async () => {
    await run("add_shapes", { shapes: [rect(0, 0, 250, 150), { kind: "text", text: "PLATE", position: { x: 10, y: 10 }, size: 5 }] });
    expect((await run("export", { path: "plate.dxf", format: "dxf" })).note).toMatch(/with 1 text or dimension.*export_cutting/);
  });
});

describe("room in inside corners", () => {
  test("is made in the named shapes only, and passes the check without more to say", async () => {
    await run("add_shapes", { shapes: [rect(0, 0, 300, 200, { name: "side" }), rect(50, 50, 60, 18, { name: "slot" }), rect(50, 120, 60, 18, { name: "window" })] });
    const r = await run("relieve_corners", { ids: ["slot"], cutter: "1/4 in" });
    expect(r).toMatchObject({ corners: 4, dogbones: 4 });
    const c = await run("check_cutting");
    expect(c).toMatchObject({ ready: true, parts: 1, holes: 2 });
    expect(c.sizes.join()).toContain("extra room in 4 corners");
    expect(await run("relieve_corners", { ids: ["slot"], remove: true })).toMatchObject({ square: 4 });
    await expect(run("relieve_corners", { cutter: 6 })).rejects.toThrow(/ids/);
    await expect(run("relieve_corners", { ids: ["slot"] })).rejects.toThrow(/cutter/);
  });

  test("export_cut_sheets nests parts onto sheets and returns a zip", async () => {
    await run("add_shapes", { shapes: [rect(0, 0, 300, 200, { name: "p1" }), rect(400, 0, 300, 200, { name: "p2" })] });
    const r = await run("export_cut_sheets", { path: "sheets.zip", width: 1220, height: 2440, copies: 2 });
    expect(r.exported).toBe("sheets.zip");
    expect(r.parts).toBe(4);
    expect(r.sheets.length).toBeGreaterThanOrEqual(1);
    expect(typeof r.__file?.base64).toBe("string");
  });

  test("export_cut_sheets stops where export_cutting stops", async () => {
    const path = "sheets.zip";
    await run("add_shapes", { shapes: [rect(0, 0, 8, 6)] });
    await expect(run("export_cut_sheets", { path, units: "in" })).rejects.toThrow(/No file was made.*25\.4 times too small/);
    await run("new_drawing", { type: "part", units: "mm" });
    await run("set_layer", { name: "CUT", work: "through" });
    await run("set_layer", { name: "GROOVE", work: "pocket", depth: 6 });
    await run("add_shapes", { shapes: [rect(0, 0, 500, 150), rect(25, 12, 450, 6, { name: "groove" })], layer: "CUT" });
    await expect(run("export_cut_sheets", { path })).rejects.toThrow(/No file was made.*"GROOVE" is set to pocket, but nothing is on it/);
    await run("set_layer", { name: "GROOVE", ids: ["groove"] });
    expect((await run("export_cut_sheets", { path })).tellUser).toContain("GROOVE 6 mm");
    await run("new_drawing", { type: "part", units: "mm" });
    await run("add_shapes", { shapes: [outline([[0, 0], [200, 0], [200, 100], [150, 150], [0, 150]])] });
    await expect(run("export_cut_sheets", { path })).rejects.toThrow(/No file was made.*slants/);
    expect((await run("export_cut_sheets", { path, meant: ["slant"] })).tellUser).toContain("slant");
  });
});
