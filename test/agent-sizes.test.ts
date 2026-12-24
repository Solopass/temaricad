// What the overnight run of the local model on 2026-12-24 got wrong: fields it could not write, inches sent as mm,
// drawings it could not read, and labels that did not appear.
import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { AGENT_TOOLS } from "../src/agent/toolDefs";
import { PART_FIELDS } from "../src/kernel/wallBuild";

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
