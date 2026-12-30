// What the Agent Bridge asks before it removes something, names that stay, and overlaps told once.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { AGENT_TOOLS } from "../src/agent/toolDefs";
import { execute } from "../src/api/commands";
import { storeSession } from "../src/state/storeSession";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const st = () => useDocumentStore.getState();
let asked: string[] = [];
let yes = true;
const host = { confirm: async (m: string) => (asked.push(m), yes), zoomFit() {}, renderPng: async () => ({ png: new Uint8Array(1), bbox: null }) };
const go = async (name: string, args: Record<string, unknown> = {}, more = {}) => (await runAgentTool(name, args, { ...host, ...more })) as any;
const user = (name: string, args: Record<string, unknown>) => {
  const r = execute(storeSession, name, args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};

beforeEach(() => {
  asked = [];
  yes = true;
  st().load(newDocument());
});

describe("edit_panels keeps the names of openings", () => {
  const door = { name: "D1", x: 1200, y: 0, width: 1200, height: 2400 };
  const w1 = { name: "W1", x: 4000, y: 900, width: 1800, height: 1200 };
  const w2 = { name: "W2", x: 7000, y: 900, width: 1800, height: 1200 };
  const bare = ({ name: _n, ...o }: typeof door) => o;
  const draw = (openings: object[]) => go("draw_panels", { name: "front", width: 11000, height: 3600, panelWidth: 1200, panelHeight: 1800, openings });
  const edit = async (openings: object[]) => {
    await go("edit_panels", { name: "front", openings });
    return st().doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels ? [e.panels.openings!.map((o) => [o.name, o.x])] : []))[0];
  };

  test("a window that moves, and a door that stays", async () => {
    await draw([door, w1]);
    expect(await edit([bare(door), { ...bare(w1), x: 4900 }])).toEqual([["D1", 1200], ["W1", 4900]]);
  });

  test("two windows of one size that both move keep their order", async () => {
    await draw([w1, w2]);
    expect(await edit([{ ...bare(w1), x: 5000 }, { ...bare(w2), x: 8000 }])).toEqual([["W1", 5000], ["W2", 8000]]);
  });

  test("one of two is gone: the other keeps its own name, and a moved one gets none", async () => {
    await draw([w1, w2]);
    expect(await edit([bare(w2)])).toEqual([["W2", 7000]]);
    await go("edit_panels", { name: "front", openings: [w1, w2] });
    expect(await edit([{ ...bare(w1), x: 5500 }])).toEqual([[undefined, 5500]]);
  });

  test("a new opening gets no name, and given names win", async () => {
    await draw([w1]);
    expect(await edit([bare(w1), { x: 8000, y: 0, width: 900, height: 2100 }])).toEqual([["W1", 4000], [undefined, 8000]]);
    expect(await edit([{ ...w1, name: "A" }])).toEqual([["A", 4000]]);
    expect(await edit([{ ...bare(w1), name: "" }])).toEqual([[undefined, 4000]]);
  });
});

describe("removing the user's work asks first", () => {
  test("a revision of the user", async () => {
    user("revisions.add", { no: "1", text: "WINDOW MOVED" });
    yes = false;
    await expect(go("edit_revision", { no: "1", remove: true })).rejects.toThrow(/did not allow/);
    expect(asked[0]).toContain('revision 1 ("WINDOW MOVED")');
    expect(st().doc.titleBlock?.revisions).toHaveLength(1);
    yes = true;
    await go("edit_revision", { no: "1", remove: true });
    expect(st().doc.titleBlock?.revisions ?? []).toHaveLength(0);
  });

  test("not for a revision the agent made, unless the user changed it or marked something with it", async () => {
    await go("add_revision", { text: "A" });
    await go("draw_revision", { box: [{ x: 0, y: 0 }, { x: 900, y: 900 }] });
    await go("edit_revision", { no: "1", remove: true });
    expect(asked).toHaveLength(0);
    await go("add_revision", { text: "B" });
    user("revisions.edit", { no: "1", text: "MINE NOW" });
    await go("edit_revision", { no: "1", remove: true });
    expect(asked).toHaveLength(1);
    await go("add_revision", { text: "C" });
    user("draw.revision", { box: [[0, 0], [900, 900]] });
    await go("edit_revision", { no: "1", remove: true });
    expect(asked).toHaveLength(2);
  });

  test("a text on a sheet", async () => {
    await go("add_layout", { name: "S1" });
    const layout = st().doc.layouts![0].name;
    const note = () => st().doc.layouts![0].notes?.length ?? 0;
    const add = () => ({ layout, text: "SEE NOTE 4", at: { x: 40, y: 40 } });
    await go("add_sheet_text", add());
    await go("edit_sheet_text", { layout, id: st().doc.layouts![0].notes![0].id, remove: true });
    expect([asked.length, note()]).toEqual([0, 0]);
    user("sheet.text", { layout, text: "SEE NOTE 4", at: [40, 40] });
    yes = false;
    await expect(go("edit_sheet_text", { layout, id: st().doc.layouts![0].notes![0].id, remove: true })).rejects.toThrow(/did not allow/);
    expect(asked[0]).toContain("SEE NOTE 4");
    expect(note()).toBe(1);
  });

  test("unattended nobody is asked, and unsaved work is copied", async () => {
    user("revisions.add", { no: "1", text: "WINDOW MOVED" });
    const r = await go("edit_revision", { no: "1", remove: true }, { unattended: true });
    expect(asked).toHaveLength(0);
    expect(atob(r.__keep.base64)).toContain("WINDOW MOVED");
  });

  test("the picture behind the drawing, and a drawing that changed while asking", async () => {
    const { doc } = st();
    st().load({ ...doc, underlay: { at: { x: 0, y: 0 }, width: 100, height: 100 } as never, underlayImage: "data:image/png;base64,AA==" });
    const busy = { confirm: async () => (user("revisions.add", { text: "X" }), true) };
    await expect(go("edit_underlay", { remove: true }, busy)).rejects.toThrow(/changed while/);
    yes = false;
    await expect(go("edit_underlay", { remove: true })).rejects.toThrow(/did not allow/);
    // Another picture takes its place, which is asked about too.
    await expect(go("edit_underlay", { image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" })).rejects.toThrow(/did not allow/);
    expect(st().doc.underlayImage).toBe("data:image/png;base64,AA==");
    yes = true;
    await go("edit_underlay", { remove: true });
    expect(st().doc.underlay).toBeUndefined();
  });
});

test("view_drawing tells an overlap once", async () => {
  await go("add_shapes", { shapes: ["ALPHA", "BRAVO"].map((text, i) => ({ kind: "text", position: { x: i * 10, y: 0 }, text, height: 100 })) });
  const r = await go("view_drawing");
  const lines = [...(r.warnings ?? []), ...(r.spatial?.textOverlaps ?? [])].filter((l: string) => l.includes("ALPHA") && l.includes("BRAVO"));
  expect(lines).toHaveLength(1);
});

test("view_drawing of a sheet tells when words typed on it hit the drawing or the title block", async () => {
  await go("add_layout", { name: "S1" });
  await go("add_sheet_text", { layout: "S1", text: "ON THE DRAWING", at: { x: 60, y: 120 } });
  expect((await go("view_drawing", { layout: "S1" })).spatial.sheetOverlaps.join()).toContain("ON THE DRAWING");
  // A sheet from another program has its own title block, and ours is not drawn on it.
  const { doc } = st();
  const words = { ...doc.layouts![0].notes![0], position: { x: doc.layouts![0].viewports[0].w - 60, y: 12 }, text: "LOW" };
  const line = { id: "x1", layerId: words.layerId, kind: "line" as const, a: { x: 0, y: 0 }, b: { x: 9, y: 0 } };
  const sheet = (entities?: (typeof line)[]) => st().load({ ...doc, layouts: [{ ...doc.layouts![0], notes: [words], ...(entities ? { entities } : {}) }] });
  sheet();
  expect((await go("view_drawing", { layout: "S1" })).spatial.sheetOverlaps.join()).toContain("title block");
  sheet([line]);
  expect((await go("view_drawing", { layout: "S1" })).spatial?.sheetOverlaps?.join() ?? "").not.toContain("title block");
});

describe("removals that slipped past the question", () => {
  test("a revision number with a space, as a number, and marks that lost their line in the list", async () => {
    yes = false;
    user("revisions.add", { no: "1", text: "WINDOW MOVED" });
    user("draw.revision", { box: [[0, 0], [900, 900]] });
    for (const no of [" 1 ", 1]) await expect(go("edit_revision", { no, remove: true })).rejects.toThrow(/did not allow/);
    const { titleBlock: _t, ...doc } = st().doc;
    st().load(doc);
    await expect(go("edit_revision", { no: "1", remove: true })).rejects.toThrow(/did not allow/);
    expect(st().doc.entities).toHaveLength(3);
  });

  test("locked marks stay", async () => {
    await go("add_revision", { text: "A" });
    await go("draw_revision", { box: [{ x: 0, y: 0 }, { x: 900, y: 900 }] });
    const { doc } = st();
    st().load({ ...doc, entities: doc.entities.map((e) => ({ ...e, locked: true })) });
    for (const change of [{ remove: true }, { to: "B" }, { show: "none" }]) await expect(go("edit_revision", { no: "1", ...change }, { unattended: true })).rejects.toThrow(/locked/);
    await go("edit_revision", { no: "1", text: "OTHER" });
  });

  test("words that came with another program's sheet", async () => {
    await go("add_layout", { name: "S1" });
    const { doc } = st();
    const l = doc.layouts![0];
    const words = { id: "dxf1", layerId: doc.layers[0].id, kind: "text" as const, position: { x: 40, y: 40 }, text: "THEIR NOTE", height: 3, rotation: 0, align: "left" as const };
    st().load({ ...doc, layouts: [{ ...l, entities: [words] }] });
    yes = false;
    await expect(go("edit_sheet_text", { layout: "S1", id: "dxf1", remove: true })).rejects.toThrow(/did not allow/);
    expect(asked[0]).toContain("THEIR NOTE");
  });

  test("replacing all the words of a text with nothing", async () => {
    await go("add_shapes", { shapes: [{ kind: "text", position: { x: 0, y: 0 }, text: "MINE", height: 100 }] });
    user("draw.text", { text: "KEEP ME", at: [0, 500] });
    yes = false;
    await go("find_replace_text", { find: "MINE", replace: "" });
    await go("find_replace_text", { find: "KEEP", replace: "HOLD" });
    expect(asked).toHaveLength(0);
    await expect(go("find_replace_text", { find: "hold me", replace: " " })).rejects.toThrow(/did not allow/);
    expect(asked[0]).toContain("HOLD ME");
    expect(st().doc.entities).toHaveLength(1);
    const r = await go("find_replace_text", { find: "hold me", replace: "" }, { unattended: true });
    expect(atob(r.__keep.base64)).toContain("HOLD ME");
    expect(st().doc.entities).toHaveLength(0);
  });

  test("tools that may ask wait for the answer", () => {
    for (const n of ["edit_revision", "edit_sheet_text", "edit_underlay", "find_replace_text"]) expect(AGENT_TOOLS.find((t) => t.name === n)?.destructive).toBe(true);
  });
});

describe("odd calls", () => {
  test("text on a sheet turns, and places of the drawing are refused", async () => {
    await go("add_layout", { name: "S1" });
    const { id } = await go("add_sheet_text", { layout: "S1", text: "UP", at: { x: 20, y: 40 }, rotation: 90 });
    const note = () => st().doc.layouts![0].notes!.find((e) => e.id === id)!;
    expect(note().rotation).toBeCloseTo(Math.PI / 2);
    await expect(go("edit_sheet_text", { layout: "S1", id, color: "reddish" })).rejects.toThrow(/#rrggbb/);
    await go("edit_sheet_text", { layout: "S1", id, color: "#ff0000" });
    expect(note().style?.color).toBe("#ff0000");
    await go("edit_sheet_text", { layout: "S1", id, color: "" });
    expect(note().style?.color).toBeUndefined();
    await go("edit_sheet_text", { layout: "S1", id, rotation: 0 });
    expect(note().rotation).toBe(0);
    await expect(go("add_sheet_text", { layout: "S1", text: "x", at: { x: 5000, y: 40 } })).rejects.toThrow(/not on the sheet, which is/);
    await expect(go("edit_sheet_text", { layout: "S1", id, height: 250 })).rejects.toThrow(/paper mm/);
    await expect(go("edit_viewports", { viewports: [] })).rejects.toThrow(/Give 'layout'/);
  });

  test("a far too large column, cloud or picture is refused at once", async () => {
    await go("add_table", { name: "tab", at: { x: 0, y: 0 }, rows: [["A", "B"]] });
    await expect(go("edit_table", { name: "tab", set: [{ row: 0, column: 1e9, text: "9" }] })).rejects.toThrow(/at most 40/);
    await expect(go("edit_table", { name: "tab", set: [{ row: 0, column: -1, text: "9" }] })).rejects.toThrow(/no column -1/);
    await expect(go("add_revision", { text: "  " })).rejects.toThrow(/what changed/);
    await go("add_revision", { text: "A" });
    await expect(go("draw_revision", { box: [{ x: -1e9, y: -1e9 }, { x: 1e9, y: 1e9 }] })).rejects.toThrow(/far too large/);
  });
});

test("callouts whose arrows pass other words are not overlaps", async () => {
  await go("draw_panels", { name: "north", width: 6000, height: 3000, panelWidth: 1200, panelHeight: 1500, system: "phenolic" });
  await go("draw_panel_details", { panels: "north" });
  const { spatial } = await go("view_drawing");
  expect(spatial?.textOverlaps).toBeUndefined();
  expect(spatial?.labels).toBeUndefined();
});
