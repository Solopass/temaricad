import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { AGENT_TOOLS, WALL_STYLE_IDS } from "../src/agent/toolDefs";
import { ownObjects } from "../src/agent/common";
import { WALL_STYLES } from "../src/kernel/wallStyles";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { useLayoutStore } from "../src/state/layouts";
import { UNDO_LIMIT } from "../src/api/session";
import { formatRoomArea } from "../src/kernel/units";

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

  test("a room that has its label already gets no second one, only what is new about it", async () => {
    const [{ id }] = (await run("tag_rooms", { rooms: two })).rooms;
    const before = steps();
    const r = await run("tag_rooms", { rooms: [{ name: "kitchen ", at: { x: 1000, y: 800 } }] });
    expect(r.rooms.map((x: any) => x.id)).toEqual([id]);
    expect(r.note).toContain('no second label was made: "KITCHEN"');
    expect([steps(), store().doc.entities.length]).toEqual([before, 7]);
    await run("tag_rooms", { rooms: [{ name: "KITCHEN", at: { x: 1000, y: 800 }, labelAt: { x: 1200, y: 900 }, showArea: false }] });
    expect(ent(id)).toMatchObject({ text: "KITCHEN", position: { x: 1200, y: 900 } });
    // Another name in the same space is a wall that is missing, so that is still told.
    expect((await run("tag_rooms", { rooms: [{ name: "PANTRY", at: { x: 1000, y: 800 } }] })).warnings.join()).toContain('"KITCHEN" and "PANTRY" are in one space');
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

const layouts = () => store().doc.layouts ?? [];
const sheetA = async (name = "A", scale = 50) => run("add_layout", { name, scale });

describe("set_sheet", () => {
  test("sets paper and title block in one step, keeps other fields, and one undo takes it back", async () => {
    await run("set_sheet", { titleBlock: { drawnBy: "JC" } });
    const before = steps();
    const r = await run("set_sheet", { paper: "a3", landscape: true, titleBlock: { title: "Flat" } });
    expect(r).toEqual({ sheet: { paper: "a3", landscape: true, width: 420, height: 297 }, titleBlock: { title: "Flat", drawnBy: "JC", date: "", scale: "", sheetNo: "1" } });
    expect(steps()).toBe(before + 1);
    expect((await run("get_drawing_info")).sheet.paper).toBe("a3");
    await run("undo");
    expect(store().doc.titleBlock?.title).toBe("");
    expect((await run("get_drawing_info")).sheet.paper).toBe("letter");
  });

  test("warns about viewports that no longer fit, locked ones included, and only then", async () => {
    const { viewport } = await sheetA();
    expect((await run("set_sheet", { paper: "a3" })).warnings).toBeUndefined();
    await run("edit_viewports", { layout: "A", viewports: [{ id: viewport.id, x: 10, y: 40, w: 390, h: 240 }] });
    const r = await run("set_sheet", { paper: "a4" });
    expect(r.warnings).toEqual([expect.stringMatching(/Layout "A" .*a4 sheet \(297 x 210 mm\)/)]);
    expect((await run("set_sheet", { titleBlock: { title: "x" } })).warnings).toBeUndefined();
    const [l] = layouts();
    store().commit({ label: "lock", ops: [{ op: "docProps", before: { layouts: layouts() }, after: { layouts: [{ ...l, viewports: [{ ...l.viewports[0], locked: true }] }] } }] });
    expect((await run("set_sheet", { paper: "letter" })).warnings[0]).toContain("locked");
  });

  test("refuses nothing to do, bad values and a symbol being edited", async () => {
    await expect(run("set_sheet", {})).rejects.toThrow(/Give paper/);
    await expect(run("set_sheet", { titleBlock: {} })).rejects.toThrow(/at least one/);
    await expect(run("set_sheet", { paper: "a9" })).rejects.toThrow(/must be one of/);
    await expect(run("set_sheet", { paper: "a3", landscape: "yes" })).rejects.toThrow(/landscape/);
    expect(store().doc.sheet?.paperId ?? "letter").toBe("letter");
    await editSymbol();
    await expect(run("set_sheet", { paper: "a3" })).rejects.toThrow(/editing a symbol/);
  });
});

describe("add_layout", () => {
  test("adds one undo step without switching tabs, and undo removes it", async () => {
    const before = steps();
    const r = await run("add_layout", { name: "Plan", scale: 50, center: { x: 4000, y: 1500 } });
    expect(r).toMatchObject({ name: "Plan", viewport: { x: 10, y: 36, center: { x: 4000, y: 1500 }, scale: 50 } });
    expect(r.warnings).toBeUndefined();
    expect(steps()).toBe(before + 1);
    expect(useLayoutStore.getState().activeId).toBeNull();
    expect((await run("get_drawing_info")).layouts).toEqual([{ id: r.layout, name: "Plan", viewports: [r.viewport] }]);
    await run("undo");
    expect(layouts()).toEqual([]);
  });

  test("a scale that would cut the drawing off gives way to the largest usual one that shows all of it", async () => {
    await run("set_sheet", { titleBlock: { title: "Flat" } });
    const r = await run("add_layout", { scale: 20 });
    // 8.1 x 3.1 m on a letter viewport 259.4 x 169.9 mm, in feet and inches: 1:32 is the first usual scale that fits.
    expect(r.viewport.scale).toBe(32);
    expect(r.note).toMatch(/At 1:20 this sheet would cut the drawing off/);
    expect(r.warnings).toBeUndefined();
    expect((await run("add_layout", { scale: 48 })).viewport.scale).toBe(48);
    store().setUnits("mm");
    expect((await run("add_layout", { scale: 20 })).viewport.scale).toBe(50);
  });

  test("refuses a used name and a symbol being edited", async () => {
    await sheetA();
    await expect(sheetA()).rejects.toThrow(/already exists/);
    await editSymbol();
    await expect(sheetA("B")).rejects.toThrow(/editing a symbol/);
    expect(layouts().length).toBe(1);
  });
});

describe("edit_viewports", () => {
  let first = "";
  beforeEach(async () => {
    first = (await sheetA()).viewport.id;
  });
  const detail = { x: 200, y: 40, w: 60, h: 50, center: { x: 1000, y: 1000 }, scale: 20 };
  const edit = (viewports: unknown[], layout = "A") => run("edit_viewports", { layout, viewports });

  test("adds and changes in one undo step", async () => {
    const before = steps();
    const r = await edit([{ id: first, w: 180 }, detail]);
    expect(r.viewports.map((v: any) => [v.w, v.scale])).toEqual([[180, 50], [60, 20]]);
    expect(steps()).toBe(before + 1);
    await run("undo");
    expect(layouts()[0].viewports.map((v) => Math.round(v.w * 10) / 10)).toEqual([259.4]);
  });

  test("hides a layer in one viewport only", async () => {
    const layer = store().doc.layers[0];
    const r = await edit([{ ...detail, layers: [{ layer: layer.name, hidden: true, color: "#cc0000" }] }]);
    expect(r.viewports[0].layers).toEqual([{ layer: layer.name, hidden: true, color: "#cc0000" }]);
    expect(layouts()[0].viewports[0].layerOverrides).toBeUndefined();
    expect(store().doc.layers[0]).toBe(layer);
    await edit([{ id: r.viewports[0].id, layers: [{ layer: layer.id, reset: true }] }]);
    expect(layouts()[0].viewports[1].layerOverrides).toBeUndefined();
  });

  test("a failing second item changes nothing", async () => {
    const { doc, undoStack } = store();
    await expect(edit([detail, { ...detail, x: 5000 }])).rejects.toThrow(/viewports\[1\]: .*edge of the sheet, which is 279.4 x 215.9 mm.*nothing in this call was done/);
    await expect(edit([detail, { ...detail, layers: [{ layer: "nope", hidden: true }] }])).rejects.toThrow(/viewports\[1\]: layers\[0\]: No layer named "nope"/);
    expect(store().doc).toBe(doc);
    expect(store().undoStack).toEqual(undoStack);
  });

  test("allows the paper edge with rounding, and refuses past it", async () => {
    await edit([{ id: first, x: 0, y: 0, w: 279.4, h: 215.9 }]);
    await expect(edit([{ id: first, x: 0.01 }])).rejects.toThrow(/edge of the sheet/);
    await expect(edit([{ id: first, x: -1 }])).rejects.toThrow(/edge of the sheet/);
  });

  test("refuses a locked viewport, unknown names and a symbol being edited", async () => {
    await expect(edit([detail], "Z")).rejects.toThrow(/No layout "Z". The layouts are: A\./);
    await expect(edit([{ id: "nope", scale: 10 }])).rejects.toThrow(/No viewport "nope"/);
    await expect(edit([{ id: first }])).rejects.toThrow(/to change/);
    const [l] = layouts();
    store().commit({ label: "lock", ops: [{ op: "docProps", before: { layouts: layouts() }, after: { layouts: [{ ...l, viewports: [{ ...l.viewports[0], locked: true }] }] } }] });
    for (const change of [{ scale: 10 }, { center: { x: 0, y: 0 } }, { layers: [{ layer: store().doc.layers[0].name, hidden: true }] }])
      await expect(edit([{ id: first, ...change }])).rejects.toThrow(/is locked/);
    await editSymbol();
    await expect(edit([detail])).rejects.toThrow(/editing a symbol/);
  });
});

describe("room areas in a mm drawing", () => {
  test("read in m² on the label and in the result", async () => {
    store().setUnits("mm");
    const [room] = (await run("tag_rooms", { rooms: [{ name: "K", at: { x: 2000, y: 1500 } }] })).rooms;
    expect(room).toMatchObject({ areaMm2: 3900 * 2900, area: "11.31 m²" });
    expect(ent(room.id).text).toBe("K\n11.31 m²");
  });

  test("a sliver too small for two decimals of a m² stays in mm²", () => {
    expect([formatRoomArea(99999, "mm"), formatRoomArea(100000, "mm")]).toEqual(["99999.0 mm²", "0.10 m²"]);
  });
});
