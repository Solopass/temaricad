// Titles under views, the marks that point to them and gridlines: draw.viewTitle, draw.mark, draw.grid, the tool, and the agent's mark_views.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { CadDocument, TextEntity } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";
import { useDialogStore } from "../src/state/dialogs";
import { placesOf } from "../src/state/findText";
import { newDocument as openDoc, newId, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { lookTo, sideOf } from "../src/state/viewMarkCommands";
import { gridLabels } from "../src/state/viewMarks";
import { methodDef } from "../src/tools/defs";
import { DrawTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";

const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const load = (text: string): CadDocument => (parseDocument(text) as any).doc;
/** The words of one mark or title: part and text. */
const wordsOf = (doc: CadDocument, group: string) => Object.fromEntries(doc.entities.flatMap((e) => (e.kind === "text" && e.view && e.groups?.includes(group) ? [[e.view.part, e.text]] : [])));

/** Two views side by side, each on a sheet of its own at 1:50. */
function set() {
  const s = new Session(newDocument());
  run(s, "draw.rect", { from: [0, 0], to: [4000, 3000] });
  run(s, "draw.rect", { from: [50000, 0], to: [54000, 3000] });
  const [a, b] = [["PLANS", 2000], ["ELEVATIONS", 52000]].map(([name, x]) => run(s, "layout.add", { name, scale: 50, center: [x, 1500] }));
  return { s, a, b };
}

describe("titles and marks", () => {
  test("a mark says the number of its view and of its sheet, and follows both", () => {
    const { s } = set();
    const plan = run(s, "draw.viewTitle", { name: "FLOOR PLAN", at: [0, -600] });
    const south = run(s, "draw.viewTitle", { name: "SOUTH ELEVATION", at: [50000, -600] });
    expect(plan).toMatchObject({ number: "1", sheet: "1" });
    expect(south).toMatchObject({ number: "1", sheet: "2" });
    const mark = run(s, "draw.mark", { kind: "elevation", view: "south elevation", at: [2000, -1000], look: "up" });
    expect(wordsOf(s.doc, mark.group)).toEqual({ number: "1", sheet: "2" });
    expect(wordsOf(s.doc, south.group).scale).toBe("SCALE: 1:50");
    // Another number for the view.
    run(s, "views.edit", { view: south.group, number: 3 });
    expect(wordsOf(s.doc, mark.group)).toEqual({ number: "3", sheet: "2" });
    // Another number for the sheet; undo takes both back in one step.
    const layout = s.doc.layouts!.find((l) => l.name === "ELEVATIONS")!;
    run(s, "layout.set", { layout: layout.id, number: "A-201" });
    expect(wordsOf(s.doc, mark.group).sheet).toBe("A-201");
    run(s, "undo");
    expect(wordsOf(s.doc, mark.group).sheet).toBe("2");
    expect(run(s, "views.list").views).toMatchObject([{ name: "FLOOR PLAN", marks: 0 }, { name: "SOUTH ELEVATION", number: "3", sheet: "2", marks: 1 }]);
    expect(run(s, "check").problems.filter((p: any) => p.type !== "duplicate")).toEqual([]);
  });

  test("the scale in a title follows the window that shows it", () => {
    const { s } = set();
    const t = run(s, "draw.viewTitle", { name: "FLOOR PLAN", at: [0, -600] });
    const l = s.doc.layouts![0];
    run(s, "viewport.set", { layout: l.id, viewport: l.viewports[0].id, scale: 100 });
    expect(wordsOf(s.doc, t.group).scale).toBe("SCALE: 1:100");
    const own = run(s, "draw.viewTitle", { name: "DIAGRAM", at: [0, -900], scale: "NOT TO SCALE" });
    expect(own.number).toBe("2");
    expect(s.doc.entities.some((e) => e.kind === "text" && e.text === "NOT TO SCALE")).toBe(true);
  });

  test("a mark may come before its view, and check tells while there is none", () => {
    const { s } = set();
    const m = run(s, "draw.mark", { kind: "section", view: "A", from: [2000, -200], to: [2000, 3200], look: "left" });
    expect(m.note).toContain('"A"');
    expect(wordsOf(s.doc, m.group)).toEqual({ number: "A", sheet: "-" });
    const lost = () => run(s, "check").problems.filter((p: any) => p.type === "mark");
    expect(lost()).toHaveLength(1);
    const t = run(s, "draw.viewTitle", { name: "BUILDING SECTION", number: "A", at: [50000, -600] });
    expect(wordsOf(s.doc, m.group)).toEqual({ number: "A", sheet: "2" });
    expect(lost()).toEqual([]);
    run(s, "undo");
    expect(wordsOf(s.doc, m.group).sheet).toBe("-");
    run(s, "redo");
    // From now on it means this view, whatever it is called.
    run(s, "views.edit", { view: "A", name: "CROSS SECTION", number: "B" });
    expect(wordsOf(s.doc, m.group)).toEqual({ number: "B", sheet: "2" });
    // Deleting the view leaves the mark, and check tells.
    run(s, "delete", { ids: s.doc.entities.filter((e) => e.groups?.includes(t.group)).map((e) => e.id) });
    expect(wordsOf(s.doc, m.group).number).toBe("B");
    expect(lost()).toHaveLength(1);
  });

  test("they survive .tcad and DXF, and still follow", () => {
    const { s } = set();
    run(s, "draw.viewTitle", { name: "FLOOR PLAN", at: [0, -600] });
    const t = run(s, "draw.viewTitle", { name: "DETAIL", at: [50000, -600] });
    run(s, "draw.mark", { kind: "detail", view: "DETAIL", at: [5000, 3500], center: [4000, 3000], radius: 300 });
    for (const doc of [load(serializeDocument(s.doc)), importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc]) {
      const back = new Session(doc);
      expect(run(back, "views.list").views).toMatchObject([{ name: "FLOOR PLAN", sheet: "1" }, { name: "DETAIL", number: t.number, sheet: "2", marks: 1 }]);
      run(back, "views.edit", { view: "DETAIL", number: "7" });
      expect(back.doc.entities.filter((e) => e.kind === "text" && e.view?.of !== undefined).map((e) => (e as TextEntity).text)).toEqual(["7", "2"]);
    }
    const broken = JSON.parse(serializeDocument(s.doc));
    (broken.document ?? broken.drawing).entities.find((e: any) => e.view).view = { part: "nonsense" };
    let kept: CadDocument | null = null;
    try {
      kept = load(JSON.stringify(broken));
    } catch {}
    expect(kept?.entities.some((e) => e.kind === "text" && (e.view?.part as string) === "nonsense") ?? false).toBe(false);
  });

  test("says what is wrong with a call", () => {
    const { s } = set();
    const bad = (name: string, args: object) => expect(() => run(s, name, args));
    bad("draw.viewTitle", { name: "X" }).toThrow(/"at" or "under"/);
    bad("draw.mark", { kind: "section", view: "A", from: [0, 0], to: [1000, 0], look: "left" }).toThrow(/can't look that way/);
    bad("draw.mark", { kind: "section", view: "A", from: [0, 0], to: [1000, 0] }).toThrow(/look/);
    bad("draw.mark", { kind: "elevation", view: "A", from: [0, 0] }).toThrow(/takes no "from"/);
    bad("draw.mark", { kind: "detail", view: "A", at: [0, 0], radius: 5 }).toThrow(/go together/);
    bad("views.edit", { view: "A" }).toThrow(/"number", "name" or both/);
    bad("views.edit", { view: "A", name: "B" }).toThrow(/views.list/);
    bad("draw.grid", {}).toThrow(/"x", "y" or both/);
    bad("draw.grid", { x: [0, 0] }).toThrow(/same place/);
    bad("draw.grid", { x: [0, 10], xLabels: ["1"] }).toThrow(/1 labels for 2 lines/);
    for (const x of [0, 50000]) run(s, "draw.viewTitle", { name: `VIEW ${x}`, number: "1", at: [x, -600] });
    bad("draw.mark", { kind: "elevation", view: "1", at: [0, 0], look: "up" }).toThrow(/2 views are called "1"/);
  });

  test("find and replace changes names of views, not what the program fills in", () => {
    const { s } = set();
    run(s, "draw.viewTitle", { name: "FLOOR PLAN", at: [0, -600] });
    run(s, "draw.mark", { kind: "elevation", view: "FLOOR PLAN", at: [0, 0], look: "up" });
    const place = (text: string) => placesOf(s.doc).filter((p) => p.text === text);
    expect(place("FLOOR PLAN")[0].locked).toBeUndefined();
    expect(place("SCALE: 1:50")[0].locked).toBeDefined();
    expect(place("1").filter((p) => p.locked)).not.toHaveLength(0);
  });
});

describe("gridlines", () => {
  test("letters leave out I and O and go on after Z", () => {
    expect(gridLabels(9, "letters").join("")).toBe("ABCDEFGHJ");
    expect(gridLabels(26, "letters").slice(-3)).toEqual(["Z", "AA", "AB"]);
  });
  test("around the walls, sorted, and no part of the plan", () => {
    const s = new Session(newDocument());
    const wall = (from: number[], to: number[]) => run(s, "draw.wall", { from, to, thickness: 200 });
    wall([0, 0], [6000, 0]);
    wall([6000, 0], [6000, 4000]);
    wall([6000, 4000], [0, 4000]);
    wall([0, 4000], [0, 0]);
    run(s, "room.tag", { at: [3000, 2000], name: "HALL" });
    const area = () => s.doc.entities.flatMap((e) => (e.kind === "text" && e.room ? [e.room.area] : []))[0];
    const before = area();
    const g = run(s, "draw.grid", { x: [6000, 0, 3000], y: [0, 4000] });
    expect([g.x, g.y]).toEqual([["1", "2", "3"], ["A", "B"]]);
    expect(area()).toBe(before);
    const circles = s.doc.entities.filter((e) => e.kind === "circle") as { center: Vec2 }[];
    expect(circles.slice(0, 3).map((c) => c.center.x)).toEqual([0, 3000, 6000]);
    expect(circles.slice(0, 3).every((c) => c.center.y > 4100) && circles.slice(3).every((c) => c.center.x < -100)).toBe(true);
    expect(run(s, "check").problems).toEqual([]);
  });
});

describe("in the app", () => {
  const S = () => useDocumentStore.getState();
  beforeEach(() => {
    useDialogStore.setState({ queue: [] });
    S().load(openDoc());
  });
  const ctx: ToolContext = { doc: () => S().doc, index: () => S().index, commit: (p) => S().commit(p), selection: () => S().selection, setSelection: (ids) => S().setSelection(ids), settings: () => useToolStore.getState().settings, tolerance: () => 10, newId: () => newId(), openText: () => {} };
  const click = (method: string, ...pts: [number, number][]) => {
    const t = new DrawTool(methodDef("viewmark", method), ctx);
    for (const [x, y] of pts) {
      const e = { p: { x, y }, raw: { x, y }, screen: { x, y }, shift: false, alt: false, ctrl: false } as PointerInfo;
      t.down(e);
      t.up(e);
    }
    return t;
  };
  const answer = async (words: string | null) => {
    const q = useDialogStore.getState().queue[0] as any;
    useDialogStore.setState({ queue: [] });
    q.resolve(words);
    await Promise.resolve();
    await Promise.resolve();
    return q as { message: string; initial: string };
  };

  test("which way a click points", () => {
    expect([lookTo({ x: 0, y: 0 }, { x: 5, y: 1 }), lookTo({ x: 0, y: 0 }, { x: 1, y: -5 })]).toEqual(["right", "down"]);
    const [o, e, n] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
    expect([sideOf(o, e, { x: 3, y: 1 }), sideOf(e, o, { x: 3, y: 1 }), sideOf(o, e, { x: 3, y: -1 })]).toEqual(["up", "up", "down"]);
    expect([sideOf(o, n, { x: 1, y: 3 }), sideOf(n, o, { x: 1, y: 3 }), sideOf(o, n, { x: -1, y: 3 })]).toEqual(["right", "right", "left"]);
  });

  test("each way of the tool asks for its words and draws in one undo step", async () => {
    click("title", [0, 0]);
    await answer("Floor plan");
    expect(S().undoStack).toHaveLength(1);
    click("section", [0, 1000], [3000, 1000], [1500, 2000]);
    const q = await answer("Floor plan");
    expect(q.initial).toBe("Floor plan");
    expect(q.message).toContain("Floor plan (1)");
    click("elevation", [5000, 0], [5000, 500]);
    await answer("Floor plan");
    click("detail", [4000, 4000], [4200, 4000], [5000, 5000]);
    await answer("Floor plan");
    expect(S().undoStack).toHaveLength(4);
    // Cancelled: nothing is drawn.
    click("title", [0, 0]);
    await answer(null);
    expect(S().undoStack).toHaveLength(4);
    const t = click("gridUp", [0, 0], [3000, 0], [3000, 0]);
    t.key("Enter");
    const tags = new Set(S().doc.entities.flatMap((e) => e.tags ?? []));
    expect([...tags].sort()).toEqual(["detail mark", "elevation mark", "gridline", "section mark", "view title"]);
  });

  test("the agent's mark_views is one undo step", async () => {
    const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
    const agent = (args: object) => runAgentTool("mark_views", args, host) as Promise<any>;
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_shapes", { shapes: [{ kind: "rect", name: "front", from: { x: 0, y: 0 }, to: { x: 4000, y: 3000 } }] }, host);
    const depth = S().undoStack.length;
    const made = await agent({ titles: [{ name: "FRONT", under: ["front"] }], marks: [{ kind: "elevation", view: "FRONT", at: { x: 6000, y: 0 }, look: "left" }, { kind: "detail", view: "9", at: { x: 5000, y: 4000 }, around: ["front"] }], grid: { x: [0, 4000] } });
    expect(made).toMatchObject({ titles: [{ number: "1", name: "FRONT" }], marks: [{ kind: "elevation mark", view: "1" }, { kind: "detail mark" }], grid: { x: ["1", "2"] } });
    expect(JSON.stringify(made)).not.toContain("draw.");
    expect(S().undoStack.length).toBe(depth + 1);
    await expect(agent({})).rejects.toThrow(/titles, marks or grid/);
    await expect(agent({ titles: [{ name: "A", at: { x: 0, y: 0 } }], marks: [{ kind: "section", view: "A", from: { x: 0, y: 0 }, to: { x: 0, y: 5 }, look: "up" }] })).rejects.toThrow(/look that way/);
    expect(S().undoStack.length).toBe(depth + 1);
  });
});
