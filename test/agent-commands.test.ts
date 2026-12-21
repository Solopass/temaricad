import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { AGENT_TOOLS, WALL_STYLE_IDS } from "../src/agent/toolDefs";
import { ownObjects } from "../src/agent/common";
import { WALL_STYLES } from "../src/kernel/wallStyles";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { UNDO_LIMIT } from "../src/api/session";

const store = () => useDocumentStore.getState();
const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const ent = (id: string) => store().doc.entities.find((e) => e.id === id) as any;
const steps = () => store().undoStack.length;
let walls: string[] = [];

/** Two 4 x 3 m rooms side by side, walls 100 mm: ids are bottom, right, top, left, middle. */
beforeEach(async () => {
  store().load(newDocument());
  const p = (x: number, y: number) => ({ x, y });
  const w = [[p(0, 0), p(8000, 0)], [p(8000, 0), p(8000, 3000)], [p(8000, 3000), p(0, 3000)], [p(0, 3000), p(0, 0)], [p(4000, 0), p(4000, 3000)]];
  walls = (await run("add_walls", { walls: w.map(([a, b]) => ({ a, b, thickness: 100 })) })).added.map((x: any) => x.id);
});
const layerWith = (change: object) => {
  const l = store().doc.layers[0];
  store().commit({ label: "layer", ops: [{ op: "layer", before: l, after: { ...l, ...change }, index: 0 }] });
};
const editSymbol = async () => {
  const [{ id }] = (await run("insert_symbols", { symbols: [{ symbol: "north", position: { x: 0, y: 9000 } }] })).placed;
  store().setSelection([id]);
  expect(enterSymbolEdit()).toBe(true);
};

describe("tag_rooms", () => {
  const two = [{ name: "KITCHEN", at: { x: 2000, y: 1500 } }, { name: "BED", at: { x: 6000, y: 1500 }, size: 200, labelAt: { x: 6000, y: 1000 } }];

  test("tags several rooms with their net area in one undo step", async () => {
    const before = steps();
    const r = await run("tag_rooms", { rooms: two });
    expect(r.rooms.map((x: any) => [x.name, x.areaMm2])).toEqual([["KITCHEN", 3900 * 2900], ["BED", 3900 * 2900]]);
    expect(steps()).toBe(before + 1);
    const bed = (await run("list_entities", { kind: "text" })).entities[1];
    expect(bed).toMatchObject({ room: "BED", at: { x: 6000, y: 1500 }, position: { x: 6000, y: 1000 }, height: 200, areaMm2: 3900 * 2900 });
    for (const x of r.rooms) expect(ownObjects().has(x.id)).toBe(true); // so it may delete them without asking
    await run("undo");
    expect(store().doc.entities.length).toBe(5);
    store().redo();
    expect(store().doc.entities.length).toBe(7);
  });

  test("renames and hides the area; two changes to one tag report the final state", async () => {
    const [{ id }] = (await run("tag_rooms", { rooms: two })).rooms;
    const r = await run("tag_rooms", { rooms: [{ id, name: "COOK" }, { id, showArea: false }] });
    expect(r.rooms).toEqual([expect.objectContaining({ id, name: "COOK" })]);
    expect(ent(id).text).toBe("COOK");
    await run("undo");
    expect(ent(id).text).toStartWith("KITCHEN\n");
  });

  test("one bad item leaves everything as it was, redo and the saved mark included", async () => {
    await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 9000 }, r: 5 }] });
    store().undo();
    store().markSaved({ name: "a.tcad" });
    const { doc, undoStack, redoStack } = store();
    await expect(run("tag_rooms", { rooms: [two[0], { name: "OUT", at: { x: 99999, y: 0 } }] })).rejects.toThrow(/rooms\[1\]: .*closed room.*nothing in this call was done/);
    expect(store().doc).toBe(doc);
    expect([store().undoStack, store().redoStack]).toEqual([undoStack, redoStack]);
    expect(store().isDirty()).toBe(false);
    expect(store().index.get(walls[0])).toBeDefined();
  });

  test("moving a tag's point outside every room is refused", async () => {
    const [{ id }] = (await run("tag_rooms", { rooms: two })).rooms;
    await expect(run("tag_rooms", { rooms: [{ id, at: { x: 99999, y: 0 } }] })).rejects.toThrow(/not inside a closed room/);
    expect(ent(id).room.area).toBe(3900 * 2900);
  });

  test("refuses a hidden or locked layer, a non-tag id and a symbol being edited", async () => {
    await expect(run("tag_rooms", { rooms: [{ id: walls[0], name: "X" }] })).rejects.toThrow(/not a room tag/);
    layerWith({ locked: true });
    await expect(run("tag_rooms", { rooms: two })).rejects.toThrow(/locked/);
    layerWith({ locked: false, visible: false });
    await expect(run("tag_rooms", { rooms: two })).rejects.toThrow(/hidden/);
    layerWith({ visible: true });
    await editSymbol();
    await expect(run("tag_rooms", { rooms: two })).rejects.toThrow(/editing a symbol/);
  });
});

describe("set_wall_style", () => {
  test("styles walls in one step, updates room areas with them, and clears again", async () => {
    const [{ id }] = (await run("tag_rooms", { rooms: [{ name: "K", at: { x: 2000, y: 1500 } }] })).rooms;
    const before = steps();
    const r = await run("set_wall_style", { walls: [{ ids: walls.slice(0, 4), style: "insulated" }, { ids: [walls[4]], style: "stud" }] });
    expect(r.changed.map((w: any) => w.thickness)).toEqual([182, 182, 182, 182, 115]);
    expect(steps()).toBe(before + 1);
    expect(ent(id).room.area).toBeCloseTo((4000 - 91 - 57.5) * (3000 - 182), 3);
    expect((await run("list_entities", { kind: "wall", limit: 1 })).entities[0]).toMatchObject({ a: { x: 0, y: 0 }, b: { x: 8000, y: 0 }, thickness: 182, style: "Insulated exterior wall" });
    await run("set_wall_style", { walls: [{ ids: [walls[4]], style: "none" }] });
    expect([ent(walls[4]).assembly, ent(walls[4]).thickness]).toEqual([undefined, 115]);
    await run("undo", { steps: 2 });
    expect(ent(walls[0]).thickness).toBe(100);
    expect(ent(id).room.area).toBe(3900 * 2900);
  });

  test("doing it twice adds no empty undo step", async () => {
    const call = { walls: [{ ids: [walls[0]], style: "stud" }] };
    await run("set_wall_style", call);
    const n = steps();
    expect((await run("set_wall_style", call)).changed).toEqual([]);
    expect(steps()).toBe(n);
  });

  test("refuses hidden and locked walls, other objects and unknown styles; the first item is taken back", async () => {
    const [c] = (await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 9000 }, r: 5 }] })).added;
    await expect(run("set_wall_style", { walls: [{ ids: [walls[0]], style: "stud" }, { ids: [c.id], style: "stud" }] })).rejects.toThrow(/walls\[1\]: .*not a wall/);
    expect(ent(walls[0]).thickness).toBe(100);
    await expect(run("set_wall_style", { walls: [{ ids: [walls[0]], style: "straw" }] })).rejects.toThrow(/must be one of/);
    for (const change of [{ visible: false }, { visible: true, locked: true }, { locked: false, frozen: true }]) {
      layerWith(change);
      await expect(run("set_wall_style", { walls: [{ ids: [walls[0]], style: "stud" }] })).rejects.toThrow(/not editable/);
    }
    layerWith({ frozen: false });
    await editSymbol();
    await expect(run("set_wall_style", { walls: [{ ids: [walls[0]], style: "stud" }] })).rejects.toThrow(/editing a symbol/);
  });

  test("a full undo stack keeps its older steps and drops only one", async () => {
    const step = store().undoStack[0];
    const full = Array.from({ length: UNDO_LIMIT }, () => ({ ...step }));
    useDocumentStore.setState({ undoStack: full, savedTop: full[0] });
    await run("set_wall_style", { walls: walls.slice(0, 3).map((id) => ({ ids: [id], style: "stud" })) });
    expect(steps()).toBe(UNDO_LIMIT);
    expect(store().undoStack[0]).toBe(full[1]);
    useDocumentStore.setState({ savedTop: full[1] });
    expect(store().isDirty()).toBe(true);
  });

  test("the tool offers exactly the built-in styles, with their true thicknesses", () => {
    expect(WALL_STYLE_IDS).toEqual(WALL_STYLES.map((s) => s.id));
    const text = AGENT_TOOLS.find((t) => t.name === "set_wall_style")!.description;
    for (const s of WALL_STYLES) expect(text).toContain(`${s.id} ${s.layers.reduce((t, l) => t + l.thickness, 0)}`);
  });
});
