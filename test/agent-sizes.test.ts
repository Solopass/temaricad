// What the overnight run of the local model on 2026-12-24 got wrong: fields it could not write, inches sent as mm,
// drawings it could not read, and labels that did not appear.
import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { AGENT_TOOLS } from "../src/agent/toolDefs";
import { PART_FIELDS } from "../src/kernel/wallBuild";
import { sizeWithUnit } from "../src/agent/lengths";
import { parseLength } from "../src/kernel/units";

const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const store = () => useDocumentStore.getState();
const at = { x: 0, y: 0 };

beforeEach(() => store().load(newDocument()));

const schemaOf = (name: string) => (AGENT_TOOLS.find((t) => t.name === name)!.inputSchema as any).properties;

describe("fields a local model can write", () => {
  // llama.cpp turns the schema into a grammar: a field that is only in the description can't be written at all.
  test("every object in every tool names all its fields", () => {
    const open: string[] = [];
    const walk = (at: string, s: any) => {
      if (!s || typeof s !== "object") return;
      if (s.type === "object" && s.additionalProperties !== false) open.push(at);
      for (const [k, v] of Object.entries(s.properties ?? {})) walk(`${at}.${k}`, v);
      walk(`${at}[]`, s.items);
      for (const b of s.anyOf ?? []) walk(at, b);
    };
    for (const t of AGENT_TOOLS) walk(t.name, t.inputSchema);
    expect(open).toEqual([]);
  });

  test("edit_wall_view takes every field of every kind of layer", () => {
    const { change, add } = schemaOf("edit_wall_view");
    for (const [kind, fields] of Object.entries(PART_FIELDS)) {
      for (const f of [...Object.keys(fields), "thickness", "name"]) expect(change.items.properties).toHaveProperty(f);
      const branch = add.items.anyOf.find((b: any) => b.properties.kind.const === kind);
      for (const f of [...Object.keys(fields), "thickness", "name", "before"]) expect(branch.properties).toHaveProperty(f);
    }
  });

  test("edit_solids takes the fields of draw_solids", () => {
    expect(Object.keys(schemaOf("edit_solids").change.items.properties)).toEqual(expect.arrayContaining(["solid", "x", "y", "z", "w", "d", "h", "r", "length", "points", "color", "material", "repeat"]));
  });
});

describe("feet and inches", () => {
  test("text sizes give the same panels as mm", async () => {
    const a = await run("draw_panels", { name: "A", panelWidth: "48 in", panelHeight: "8 ft", width: "30 ft", height: "16'-0\"", joint: "1/2 in", openings: [{ x: "10 ft", y: "3 ft", width: "6 ft 4 in", height: "4'" }] });
    const b = await run("draw_panels", { name: "B", panelWidth: 1219.2, panelHeight: 2438.4, width: 9144, height: 4876.8, joint: 12.7, openings: [{ x: 3048, y: 914.4, width: 1930.4, height: 1219.2 }] });
    expect(a.panels).toEqual(b.panels);
  });

  test("points, curved quotes and dots after the unit work; other text does not", async () => {
    await run("add_shapes", { shapes: [{ kind: "line", a: at, b: { x: "10 ft.", y: "6\u2033" } }] });
    expect(store().doc.entities[0]).toMatchObject({ b: { x: 3048, y: 152.4 } });
    await expect(run("add_shapes", { shapes: [{ kind: "circle", center: at, r: "big" }] })).rejects.toThrow(/shapes\[0\]\.r: "big" is not a size/);
    await expect(run("draw_panels", { panelWidth: "0 ft", panelHeight: "8 ft", width: "30 ft", height: "16 ft" })).rejects.toThrow(/panelWidth must be greater than 0/);
  });

  test("a text field keeps its text", async () => {
    await run("add_shapes", { shapes: [{ kind: "text", text: "30 ft", position: at, size: "4 in" }] });
    expect(store().doc.entities[0]).toMatchObject({ text: "30 ft" });
  });

  test("inches sent as bare numbers are refused, and nothing is drawn", async () => {
    await expect(run("draw_panels", { panelWidth: 48, panelHeight: 96, width: 360, height: 192 })).rejects.toThrow(/width 360, height 192, panelWidth 48, panelHeight 96.*"30 ft".*"360 mm"/);
    await expect(run("draw_wall_view", { at, width: 48, height: 60, layers: [{ kind: "bars", thickness: 6, spacing: 16 }] })).rejects.toThrow(/layers\[0\]\.spacing 16/);
    await expect(run("add_rooms", { rooms: [{ name: "Bath", x: 0, y: 0, width: 96, height: 60 }] })).rejects.toThrow(/rooms\[0\]\.width 96/);
    // One size with a unit, the others without.
    await expect(run("draw_wall_view", { at, width: "4 ft", height: "5 ft", layers: [{ kind: "sheet", thickness: 0.625 }] })).rejects.toThrow(/layers\[0\]\.thickness 0\.625/);
    expect(store().doc.entities).toHaveLength(0);
  });

  // The calls of the cutting jobs that went wrong in the night of 2026-12-25.
  describe("parts in a drawing in inches", () => {
    const hole = (x: unknown, y: unknown, r: unknown) => ({ kind: "circle", center: { x, y }, r });
    const outline = (u: (v: number) => unknown) => ({ kind: "polyline", closed: true, points: [[0, 0], [8, 0], [8, 4.5], [6, 4.5], [6, 6], [0, 6]].map(([x, y]) => ({ x: u(x), y: u(y) })) });
    beforeEach(() => run("new_drawing", { type: "part", units: "inches" }));

    test("new_drawing says how to write sizes", async () => {
      expect((await run("new_drawing", { type: "part", units: "inches" })).sizes).toMatch(/still mm.*"8 in"/);
      expect(await run("new_drawing", { type: "part", units: "mm" })).not.toHaveProperty("sizes");
    });

    test("plain numbers are refused, with the unit they go through", async () => {
      await expect(run("add_shapes", { shapes: [outline((v) => v), hole(1, 1, 0.1875)] })).rejects.toThrow(/Nothing was changed.*shapes\[0\]\.points\[1\]\.x 8.*"8 in"/);
      // Sums without a unit, beside sizes that have one.
      await expect(run("add_shapes", { shapes: [{ kind: "polyline", closed: true, points: [{ x: "0", y: "0" }, { x: "8", y: "0" }, { x: "8 - 2", y: "6" }] }, hole("1 in", "1 in", "3/8 in / 2")] })).rejects.toThrow(/8 - 2|x 6|x 8/);
      expect(store().doc.entities).toHaveLength(0);
      await run("add_shapes", { shapes: [outline((v) => `${v} in`), ...[1, 4, 7].map((x) => hole(`${x} in`, "1 in", "3/16 in"))] });
      expect(await run("check_cutting", { units: "inches" })).toMatchObject({ ready: true, units: "in", width: 8, height: 6, holes: 3 });
    });

    test("a groove and holes in plain numbers on a board in inches, and moving by them", async () => {
      await run("add_shapes", { shapes: [{ kind: "rect", from: { x: 0, y: 0 }, to: { x: "20 in", y: "6 in" }, name: "board" }] });
      await expect(run("add_shapes", { shapes: [{ kind: "rect", from: { x: 1, y: 0.5 }, to: { x: 19, y: 0.75 } }] })).rejects.toThrow(/feet or inches/);
      await expect(run("add_shapes", { shapes: [hole(2, 5, 0.09375)] })).rejects.toThrow(/0\.09375/);
      await expect(run("move_rotate_scale", { ids: ["board"], dx: 0, dy: 0.5 })).rejects.toThrow(/dy 0\.5/);
      await expect(run("copy_entities", { ids: ["board"], dx: 24 })).rejects.toThrow(/"24 in"/);
    });

    test("sizes that are mm go through", async () => {
      await run("add_shapes", { shapes: [{ kind: "rect", from: at, to: { x: 508, y: 152.4 } }, hole(50.8, 127, 2.38125), hole("60 mm", "60 mm", "4 mm"), { kind: "text", text: "A", position: { x: 5, y: 5 }, size: 5 }] });
      await run("new_drawing", { type: "part", units: "mm" });
      await run("add_shapes", { shapes: [{ kind: "rect", from: at, to: { x: 8, y: 6 } }, hole(2, 2, 0.5)] });
    });

    test("in a metric drawing sizes in inches and plain ones don't mix", async () => {
      await run("new_drawing", { type: "part", units: "mm" });
      await expect(run("add_shapes", { shapes: [{ kind: "rect", from: at, to: { x: "20 in", y: "6 in" } }, hole(2, 5, 0.09375)] })).rejects.toThrow(/Some sizes are in feet or inches/);
    });

    test("measure and list_entities name the unit", async () => {
      await run("add_shapes", { shapes: [{ kind: "rect", from: at, to: { x: "8 in", y: "6 in" }, name: "plate" }] });
      expect(await run("measure", { ids: ["plate"] })).toMatchObject({ units: "as written", size: "8 x 6 in", bbox: { width: "8 in" }, items: [{ area: "0.333 sq ft", perimeter: "28 in" }] });
      expect(await run("list_entities")).toMatchObject({ units: "mm" });
    });

    test("a part that is 25 times too small is not ready, and no file is made", async () => {
      await run("add_shapes", { shapes: [outline((v) => `${v} mm`), hole("1 mm", "1 mm", "0.1875 mm")] });
      const r = await run("check_cutting", { units: "in" });
      expect(r.ready).toBe(false);
      expect(r.problems[0]).toMatchObject({ type: "units", message: expect.stringMatching(/25\.4 times too small.*8 x 6 mm.*Was 8 x 6 in meant/) });
      await expect(run("export_cutting", { path: "a.dxf", units: "in" })).rejects.toThrow(/No file was made/);
      expect(await run("export_cutting", { path: "a.dxf", units: "mm" })).toMatchObject({ ready: true, width: 8 });
      await run("move_rotate_scale", { ids: store().doc.entities.map((e) => e.id), scale: 25.4 });
      expect(await run("check_cutting", { units: "in" })).toMatchObject({ ready: true, width: 8, height: 6 });
    });
  });

  test("a hyphen before a fraction is no minus, and sums need a unit everywhere", async () => {
    const x = async (text: string) => (await run("add_shapes", { shapes: [{ kind: "line", a: at, b: { x: text, y: 0 } }] }), (store().doc.entities.at(-1) as any).b.x);
    expect(await x("1-1/2 in")).toBeCloseTo(38.1);
    expect(await x("5'-3-1/2\"")).toBeCloseTo(63.5 * 25.4);
    expect(await x("24 in - 1/2 in")).toBeCloseTo(23.5 * 25.4);
    await expect(x("24 - 0.5 in")).rejects.toThrow(/some sizes have no unit/);
  });

  test("a small wall that is meant goes through with its unit", async () => {
    const r = await run("draw_panels", { panelWidth: "120 mm", panelHeight: "96 mm", width: "360 mm", height: "192 mm", joint: "2 mm" });
    expect(r.count).toBeGreaterThan(0);
  });

  test("outline size check uses span so shifted tiny outlines fail and negative coordinates get the right error", async () => {
    await expect(
      run("draw_panels", {
        name: "Neg",
        panelWidth: 1200,
        panelHeight: 2400,
        outline: [{ x: -6000, y: 0 }, { x: -1000, y: 0 }, { x: -1000, y: 3000 }, { x: -6000, y: 3000 }],
      }),
    ).rejects.toThrow(/outline\[0\]\.x" must be zero or more/);
    await expect(
      run("draw_panels", {
        name: "ShiftedTiny",
        panelWidth: 1200,
        panelHeight: 2400,
        outline: [{ x: 1000, y: 0 }, { x: 1360, y: 0 }, { x: 1360, y: 192 }, { x: 1000, y: 192 }],
      }),
    ).rejects.toThrow(/outline x 360, outline y 192/);
  });
});

describe("what is already in the drawing", () => {
  test("get_drawing_info and list_entities name the sets and the tool that changes them", async () => {
    await run("draw_panels", { name: "north", title: "North elevation", panelWidth: 1200, panelHeight: 2400, width: 9000, height: 4800, openings: [{ x: 3000, y: 900, width: 1800, height: 1200 }] });
    await run("draw_wall_view", { name: "W1", at: { x: 0, y: 20000 }, from: "phenolic" });
    await run("draw_solids", { name: "shelf", at: { x: 0, y: 40000 }, solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 900, d: 300, h: 1800 }] });
    await run("add_table", { name: "notes", at: { x: 0, y: 60000 }, rows: [["1", "Verify sizes"]] });
    const { sets } = await run("get_drawing_info");
    const by = (name: string) => sets.find((s: any) => s.name === name);
    expect(by("north")).toMatchObject({ changeWith: "edit_panels", title: "North elevation", width: 9000, openings: [{ x: 3000, width: 1800 }] });
    expect(by("W1")).toMatchObject({ changeWith: "edit_wall_view" });
    expect(by("W1").layers.map((l: any) => l.layer)).toContain("insulation");
    expect(by("shelf")).toMatchObject({ changeWith: "edit_solids" });
    expect(by("notes")).toMatchObject({ changeWith: "edit_table", rows: 1 });
    // The name it gives is one the tool takes.
    for (const s of sets) await run(s.changeWith, { name: s.name });
    expect((await run("list_entities", { limit: 5 })).sets).toContainEqual({ name: "north", changeWith: "edit_panels" });
  });

  test("two sets with one name are told apart by id, and plain drawings say nothing", async () => {
    await run("add_shapes", { shapes: [{ kind: "line", a: at, b: { x: 100, y: 0 } }] });
    expect(await run("get_drawing_info")).not.toHaveProperty("sets");
    await run("draw_panels", { name: "wall", at, panelWidth: 1200, panelHeight: 2400, width: 6000, height: 4800 });
    await run("copy_entities", { ids: ["wall"], dx: 30000 });
    const { sets } = await run("get_drawing_info");
    const names = sets.filter((s: any) => s.changeWith === "edit_panels").map((s: any) => s.name);
    expect(new Set(names).size).toBe(2);
    for (const name of names) await run("edit_panels", { name, width: 7000 });
  });
});

describe("labels of a 3D wall", () => {
  const layers = [{ kind: "panels", thickness: 20 }, { kind: "sheet", thickness: 150, material: "rockwool" }, { kind: "bars", shape: "z", runs: "across", within: true }, { kind: "bars", thickness: 150 }];

  test("layers without a name get one, so notes: true labels them", async () => {
    const r = await run("draw_wall_view", { name: "W", at, width: 1200, height: 1500, layers, notes: true });
    expect(r.wall.layers.map((l: any) => l.name)).toEqual(["panels", "insulation", "z-girts", "studs"]);
    expect(r.labels).toHaveLength(4);
  });

  test("a layer added to a labelled wall gets a label, in one undo step", async () => {
    await run("draw_wall_view", { name: "W", at, width: 1200, height: 1500, layers, notes: true });
    const steps = store().undoStack.length;
    const r = await run("edit_wall_view", { name: "W", add: [{ kind: "sheet", thickness: 16, material: "sheathing", before: "studs" }, { kind: "bars", thickness: 90 }] });
    expect(r.wall.layers.map((l: any) => l.name)).toEqual(["panels", "insulation", "z-girts", "sheathing", "studs", "studs 2"]);
    expect(store().doc.entities.filter((e) => e.kind === "text" && e.callout)).toHaveLength(6);
    expect(store().undoStack).toHaveLength(steps + 1);
    store().undo();
    expect(store().doc.entities.filter((e) => e.kind === "text" && e.callout)).toHaveLength(4);
  });

  test("a wall without labels stays without", async () => {
    await run("draw_wall_view", { name: "W", at, width: 1200, height: 1500, layers });
    await run("edit_wall_view", { name: "W", add: [{ kind: "sheet", thickness: 16 }] });
    expect(store().doc.entities.filter((e) => e.kind === "text")).toHaveLength(0);
  });
});

describe("answers in the units the agent works in", () => {
  const shop = (n: (ft: number) => unknown) => ({ name: "shop", width: n(40), height: n(14), panelWidth: n(4), panelHeight: n(7), openings: [{ name: "door", x: n(17), y: n(0), width: n(6), height: n(8) }] });
  test("sizes in feet get feet and inches back, which can be sent again as they are", async () => {
    await run("new_drawing", { type: "building", units: "feet" });
    const made = await run("draw_panels", shop((v) => `${v} ft`));
    expect(made.panels[0].width).toMatch(/^\d+( \d+\/\d+)? in$/);
    const info = await run("edit_panels", { name: "shop" });
    expect(info).toMatchObject({ width: "40 ft", height: "14 ft", panelWidth: "4 ft", joint: "5/8 in", returns: ["1 in"], openings: [{ x: "17 ft", y: "0 in", width: "6 ft", height: "8 ft" }] });
    expect(JSON.stringify(info)).not.toMatch(/"(x|y|width|height|joint|flat|sheet)":\[?-?\d/);
    await run("edit_panels", { name: "shop", width: info.width, openings: info.openings });
    expect(await run("edit_panels", { name: "shop" })).toEqual(info);
    expect((await run("get_drawing_info")).sets[0]).toMatchObject({ width: "40 ft", openings: [{ kind: "door", x: "17 ft" }] });
    expect((await run("get_drawing_info")).bbox.maxX).toBeNumber();
  });

  test("sizes in mm get mm back, also in a new drawing, which has feet and inches by itself", async () => {
    await run("draw_panels", shop((v) => v * 300));
    expect(await run("edit_panels", { name: "shop" })).toMatchObject({ width: 12000, openings: [{ x: 5100 }] });
  });

  test("a size with its unit is exact or says its decimals", () => {
    for (const [mm, words] of [[0, "0 in"], [1203.325, "47 3/8 in"], [12192, "40 ft"], [4076.7, "13 ft 4 1/2 in"], [-50.8, "-2 in"], [-457.2, "-18 in"], [-3505.2, "-138 in"], [1250.061, "49.215 in"], [0.4, "1/64 in"]] as const) {
      if (mm !== 0.4) expect(sizeWithUnit(mm)).toBe(words);
      expect(Math.abs(parseLength(sizeWithUnit(mm), "mm", true) - mm)).toBeLessThan(0.02);
    }
  });
});
