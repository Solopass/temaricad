// Steps a local model took in the overnight run without seeing what they did to the drawing.
import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { lookOfFinish } from "../src/agent/finishColor";
import { mainExtent, share } from "../src/agent/sheetFill";
import { toolWords } from "../src/agent/commands";
import { execute } from "../src/api/commands";
import { storeSession } from "../src/state/storeSession";

const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const store = () => useDocumentStore.getState();
const at = { x: 0, y: 0 };
const wall = { panelWidth: 1200, panelHeight: 2400, width: 6000, height: 4800 };
const said = (r: any) => (r.warnings ?? []).join("\n");

beforeEach(async () => {
  store().load(newDocument());
  await run("new_drawing", { type: "building", units: "mm" });
});

describe("panel layouts", () => {
  test("a second one on top of the first, or with its name, is refused; one without a place finds its own", async () => {
    await run("draw_panels", { ...wall, name: "front", at });
    const steps = store().undoStack.length;
    const shapes = store().doc.entities.length;
    await expect(run("draw_panels", { ...wall, name: "front", at })).rejects.toThrow(/'front' already.*edit_panels/);
    await expect(run("draw_panels", { ...wall, name: "side", at: { x: 1000, y: 0 } })).rejects.toThrow(/"front" already stands there.*edit_panels/);
    expect(store().doc.entities).toHaveLength(shapes);
    expect(store().undoStack).toHaveLength(steps);
    await run("draw_panels", { ...wall, name: "side" });
    await run("draw_panels", { ...wall, name: "back" });
  });

  test("a colour or wood named in the finish is drawn, unless a color is given", async () => {
    const r = await run("draw_panels", { ...wall, name: "a", finish: "RAL 2009 - Traffic Orange (vibrant)" });
    expect(r.look.color).toBe("#e15501");
    const carrier = () => store().doc.entities.filter((e) => e.kind === "polyline" && e.panels).at(-1) as any;
    expect(carrier().panels.color).toBe("#e15501");
    await run("draw_panels", { ...wall, name: "b", finish: "Traffic orange", color: "#112233" });
    expect(carrier().panels.color).toBe("#112233");
    await run("draw_panels", { ...wall, name: "c" });
    expect((await run("edit_panels", { name: "c", finish: "wood-look" })).look.material).toBe("wood-light");
  });

  test("the words of a finish", () => {
    expect(lookOfFinish("Klein Blue, matte")).toEqual({ color: "#1f3aa6" });
    expect(lookOfFinish("Walnut veneer")).toEqual({ material: "wood-dark" });
    expect(lookOfFinish("White with red trim")).toBeNull();
    expect(lookOfFinish("Coated, colored")).toBeNull();
    expect(lookOfFinish("Metal panel, to be specified")).toBeNull();
  });

  test("a joint of 0 is refused, except for plain panels", async () => {
    await expect(run("draw_panels", { ...wall, joint: 0 })).rejects.toThrow(/joint of 0 can't be built/);
    await run("draw_panels", { ...wall, name: "p", system: "plain", joint: 0 });
    await run("edit_panels", { name: "p", width: 7000, joint: 0 });
  });

  test("shapes drawn on a layout bring a warning, and single shapes can't be deleted out of it", async () => {
    await run("draw_panels", { ...wall, name: "front", at });
    expect(said(await run("add_shapes", { shapes: [{ kind: "rect", from: { x: 1000, y: 0 }, to: { x: 2000, y: 2100 } }] }))).toMatch(/lie on the panel layout "front".*edit_panels/);
    const piece = store().doc.entities.find((e) => e.kind === "polyline" && e.groups?.length && !e.panels)!;
    await expect(run("delete_entities", { ids: [piece.id] })).rejects.toThrow(/part of "front".*edit_panels/);
    await run("delete_entities", { ids: ["front"] });
    expect(store().doc.entities).toHaveLength(1);
  });

  test("looking for windows as entities names the tool", async () => {
    await run("draw_panels", { ...wall, name: "front", at });
    await expect(run("list_entities", { kind: "window" })).rejects.toThrow(/panel layout "front" \(change it with edit_panels\)/);
  });

  test("a flat pattern of a sliver is named", async () => {
    await run("draw_panels", { panelWidth: "40 mm", panelHeight: "120 mm", width: "360 mm", height: "240 mm", name: "tiny", at });
    expect(said(await run("draw_panel_flats", { panels: "tiny" }))).toMatch(/Too narrow to fold/);
  });
});

test("the scale can't be changed under a panel layout", async () => {
  await run("set_document", { scale: 50 });
  await run("draw_panels", { ...wall, name: "front", at });
  await expect(run("set_document", { scale: 500 })).rejects.toThrow(/panel layout "front" was laid out for the scale/);
  await run("set_document", { units: "cm" });
});

test("layer.set warns when changing scale under a panel layout", async () => {
  await run("set_document", { scale: 50 });
  const layer = store().doc.activeLayerId;
  await run("draw_panels", { ...wall, name: "front", at });
  const res = execute(storeSession, "layer.set", { layer, scale: 500 });
  expect(res.ok).toBe(true);
  if (res.ok) expect((res.data as { warnings?: string[] }).warnings?.join("\n")).toMatch(/laid out for 1:50.*1:500/);
});

describe("rooms", () => {
  const two = { thickness: 200, rooms: [{ name: "Living", ...at, width: 5000, height: 4000 }, { name: "Bedroom", x: 5100, y: 0, width: 4000, height: 4000 }] };

  test("a room inside another is refused, and the place it names works", async () => {
    await run("add_rooms", two);
    const bath = { name: "Bathroom", width: 2500, height: 2000 };
    const e = await run("add_rooms", { thickness: 200, rooms: [{ ...bath, x: 6600, y: 0 }] }).then(() => null, (x) => x.message as string);
    const [, x, y] = e!.match(/take floor of the room "Bedroom".*at x (-?[\d.]+), y (-?[\d.]+)/)!;
    const r = await run("add_rooms", { thickness: 200, rooms: [{ ...bath, x: +x, y: +y }] });
    expect(said(r)).not.toMatch(/got smaller|label/);
    expect(r.rooms[0].insideMm).toEqual({ width: 2500, height: 2000 });
  });

  test("walls that cut a room say so, and the label moves with tag_rooms", async () => {
    await run("add_rooms", two);
    const r = await run("add_walls", { walls: [{ a: { x: 7100, y: 0 }, b: { x: 7100, y: 2050 }, thickness: 100, fill: "solid", fillColor: "#888888" }, { a: { x: 7100, y: 2050 }, b: { x: 9100, y: 2050 }, thickness: 100 }] });
    expect(said(r)).toMatch(/"Bedroom" got smaller: 16\.00 m² before/);
    expect(said(r)).toMatch(/wall runs through the label of "Bedroom"/);
    const tag = store().doc.entities.find((e) => e.kind === "text" && e.room?.name === "Bedroom")!;
    const moved = await run("tag_rooms", { rooms: [{ id: tag.id, at: { x: 7100, y: 3200 } }] });
    expect(said(moved)).not.toMatch(/label/);
    expect(store().doc.entities.find((e) => e.id === tag.id)).toMatchObject({ position: { x: 7100, y: 3200 } });
  });
});

describe("sheets", () => {
  test("a sheet that cuts the layout off says so; show makes one that doesn't", async () => {
    await run("draw_panels", { ...wall, width: 20000, name: "front", title: "Front", at });
    const { viewport } = await run("add_layout", { name: "A" });
    const bad = await run("edit_viewports", { layout: "A", viewports: [{ id: viewport.id, scale: 20 }] });
    expect(said(bad)).toMatch(/cuts off.*panel layout "front".*"show": \["front"\]/);
    const good = await run("add_layout", { name: "B", show: ["front"] });
    expect(good.warnings).toBeUndefined();
    expect(said(await run("export", { path: "a.pdf", format: "pdf", layout: "A" }))).toMatch(/cuts off/);
    expect(said(await run("export", { path: "b.pdf", format: "pdf", layout: "B" }))).not.toMatch(/cuts off/);
    expect(said(await run("export", { path: "c.pdf", format: "pdf", scale: 20 }))).toMatch(/cut into \d+ pages/);
  });

  test("a drawing that a guessed scale leaves small fills its sheet, also after the paper changes", async () => {
    await run("draw_panels", { ...wall, name: "front", title: "North wall", at });
    await run("set_sheet", { paper: "a1" });
    const r = await run("add_layout", { name: "layout-a1", scale: 200, center: { x: 9000, y: 2000 } });
    expect(r.viewport.scale).toBeLessThan(200);
    expect(r.note).toMatch(/At 1:200 the drawing would be small/);
    // The wall names the sheet, so nothing is untitled.
    expect(r.warnings).toBeUndefined();
    const box = mainExtent()!;
    const fill = () => { const v = store().doc.layouts!.at(-1)!.viewports[0]; return share(v, box, v.scale); };
    const words = store().doc.layers[0].scale / 2;
    expect(fill() > 0.5 || r.viewport.scale <= words * 1.5).toBe(true);
    await run("set_sheet", { paper: "a3" });
    const v = store().doc.layouts!.at(-1)!.viewports[0];
    expect([v.w, v.h]).toEqual([400, 251]);
    expect(fill()).toBeGreaterThan(0.5);
    expect(fill()).toBeLessThanOrEqual(1);
    // Only a warning when the scale is set on purpose.
    const back = await run("edit_viewports", { layout: "layout-a1", viewports: [{ id: v.id, scale: 500 }] });
    expect(back.viewports[0].scale).toBe(500);
    expect(said(back)).toMatch(/small on the sheet "layout-a1"/);
  });

  test("a sheet that looks at a part keeps its scale", async () => {
    await run("draw_panels", { ...wall, width: 20000, name: "front", at });
    const r = await run("add_layout", { name: "Part", scale: 10, center: { x: 1000, y: 1000 } });
    expect(r.viewport).toMatchObject({ scale: 10, center: { x: 1000, y: 1000 } });
    expect(r.note).toBeUndefined();
  });

  test("what stands beside the thing a sheet shows stays out of it", async () => {
    await run("draw_panels", { ...wall, name: "front", at });
    await run("add_shapes", { shapes: [{ kind: "rect", from: { x: -9000, y: 0 }, to: { x: -5000, y: 3000 } }] });
    const { viewport: v } = await run("add_layout", { name: "Front", show: ["front"] });
    expect(v.center.x - (v.w * v.scale) / 2).toBeGreaterThan(-5000);
  });

  test("a pdf goes on the drawing's own sheet, and one without a title says so", async () => {
    await run("draw_panels", { ...wall, name: "front", title: "North wall" });
    const { sheet } = await run("get_drawing_info");
    const r = await run("export", { path: "a.pdf", format: "pdf" });
    expect(r).toMatchObject({ paper: sheet.paper, scale: `1:${store().doc.layers[0].scale}`, pages: 1 });
    expect(r.warnings).toBeUndefined();
    store().load(newDocument());
    await run("add_shapes", { shapes: [{ kind: "rect", from: at, to: { x: 100, y: 80 } }] });
    expect(said(await run("export", { path: "b.pdf", format: "pdf" }))).toMatch(/says "Untitled".*set_sheet/);
  });

  test("the app's own sheets for details and flat patterns pass", async () => {
    await run("draw_panels", { ...wall, name: "front" });
    await run("draw_panel_details", { panels: "front" });
    await run("draw_panel_flats", { panels: "front" });
    for (const l of store().doc.layouts ?? []) expect(said(await run("export", { path: "x.pdf", format: "pdf", layout: l.name }))).not.toMatch(/cuts off/);
  });
});

describe("3D walls and views", () => {
  const layers = [{ kind: "panels", thickness: 20, within: true }, { kind: "sheet", thickness: 100, material: "rockwool" }, { kind: "bars", size: 152.4, spacing: 406.4 }];

  test("studs with their depth in size, and a first layer inside nothing, are understood", async () => {
    const r = await run("draw_wall_view", { name: "W", at, width: 1200, height: 1500, layers });
    expect((await run("edit_wall_view", { name: "W" })).layers[2]).toMatchObject({ thickness: 152.4 });
    expect(r.wall.layers).toHaveLength(3);
    await expect(run("draw_wall_view", { at, width: 1200, height: 1500, layers: [{ kind: "bars", size: 41 }] })).rejects.toThrow(/missing "thickness": how deep/);
  });

  test("layers by their number as text, their kind, and the place after the last one", async () => {
    await run("draw_wall_view", { name: "W", at, width: 1200, height: 1500, layers });
    const r = await run("edit_wall_view", { name: "W", change: [{ layer: "1", thickness: 80 }, { layer: "bars", thickness: 90 }], add: [{ kind: "sheet", thickness: 16, name: "drywall", before: 3 }] });
    expect(r.wall.layers.map((l: any) => l.name)).toEqual(["panels", "insulation", "studs", "drywall"]);
    expect(Math.round(r.wall.thickness)).toBe(20 + 80 + 90 + 16);
  });

  test("messages name the agent's tools", async () => {
    expect(toolWords("change it with wall3d.edit or solids.edit, 0.5 mm")).toBe("change it with edit_wall_view or edit_solids, 0.5 mm");
    await run("draw_wall_view", { name: "W", at, width: 1200, height: 1500, layers });
    await expect(run("edit_solids", { name: "W", change: [{ solid: 0, color: "#ff0000" }] })).rejects.toThrow(/edit_wall_view/);
    await expect(run("add_callouts", { callouts: [{ text: "x", view: "W", part: "brick" }] })).rejects.toThrow(/It has panels, insulation, studs/);
  });

  test("grain without a material and \\n in a text do not stop a drawing", async () => {
    await run("draw_solids", { at, solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 900, d: 300, h: 900, color: "#aa7744", grain: "x" }] });
    await run("add_shapes", { shapes: [{ kind: "text", text: "A\\nB", position: at, size: 100 }] });
    expect(store().doc.entities.at(-1)).toMatchObject({ text: "A\nB" });
  });
});

describe("revisions", () => {
  test("draw_revision accepts a name, an entity id, and a box", async () => {
    await run("add_shapes", { shapes: [{ kind: "rect", from: { x: 0, y: 0 }, to: { x: 1000, y: 800 }, name: "front" }] });
    const id = store().doc.entities.at(-1)!.id;
    await run("add_revision", { text: "SHIFT FRONT" });

    const byName = await run("draw_revision", { around: ["front"] });
    expect(byName.created.length).toBeGreaterThan(0);

    const byId = await run("draw_revision", { around: [id] });
    expect(byId.created.length).toBeGreaterThan(0);

    const byBox = await run("draw_revision", { box: [{ x: 2000, y: 0 }, { x: 2800, y: 600 }] });
    expect(byBox.created.length).toBeGreaterThan(0);
  });
});
