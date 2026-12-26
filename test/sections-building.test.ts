// A building cut through (kernel/section), draw.section and the agent's draw_section.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { ElevationOpening, PieceRole } from "../src/kernel/elevation";
import { ringArea } from "../src/kernel/regionOps";
import type { RoofSpec } from "../src/kernel/roof";
import { type Look, type SectionSpec, bestCut, cutsThrough, sectionOf } from "../src/kernel/section";
import type { CadDocument, DimensionEntity } from "../src/kernel/types";
import { sectionsOf, readSection } from "../src/state/sections";
import { viewTitles } from "../src/state/viewMarks";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

const ring = (...p: [number, number][]) => p.map(([x, y]) => ({ x, y }));
const rect = (x0: number, y0: number, x1: number, y1: number) => ring([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
// 12 x 8 m with walls of 200 and an inner wall across it at x = 7 m.
const roof: RoofSpec = { form: "gable", slope: 0.5, plate: 2500, heel: 200, eave: 400, rake: 300, fascia: 150, walls: true, rings: [rect(0, 0, 12000, 8000)] };
const building = {
  outer: rect(0, 0, 12000, 8000),
  holes: [rect(200, 200, 6950, 7800), rect(7050, 200, 11800, 7800)],
  bands: [rect(0, 0, 12000, 200), rect(0, 7800, 12000, 8000), rect(0, 0, 200, 8000), rect(11800, 0, 12000, 8000), rect(6950, 200, 7050, 7800)],
};
const hole = (x: number, y: number, more: Partial<ElevationOpening> = {}): ElevationOpening => ({ kind: "window", type: "", mid: { x, y }, along: { x: 1, y: 0 }, width: 1000, height: 1200, sill: 900, deep: 200, hinge: -1, ...more });
const upright = { along: { x: 0, y: 1 } };
const spec = (more: Partial<SectionSpec> = {}): SectionSpec => ({ roof, buildings: [building], openings: [], ground: 200, trim: 0, post: 140, beam: 290, deep: 150, footing: 900, ceiling: "flat", insulation: 300, ...more });
const area = (s: SectionSpec, look: Look, cut: number, role: PieceRole) => sectionOf(s, look, cut).pieces.filter((p) => p.role === role).reduce((t, p) => t + p.rings.reduce((u, r, i) => u + (i ? -1 : 1) * Math.abs(ringArea(r)), 0), 0) / 1e6;

describe("a building cut through", () => {
  test("across the ridge it shows both slopes, one room and the whole foundation", () => {
    const v = sectionOf(spec(), "right", 3000);
    expect(v.walls).toEqual([-8000, 0]);
    expect(v.top).toBeCloseTo(4700, 0);
    expect(v.slopes.map((s) => s.slope)).toEqual([expect.closeTo(0.5, 3), expect.closeTo(0.5, 3)]);
    expect(v.rooms.map((r) => Math.round(r.u1 - r.u0))).toEqual([7600]);
    expect(v.rooms[0].at.x).toBeCloseTo(3000, 0);
    expect(v.footing).toBe(-1100);
    expect(v.attic).toBeDefined();
  });

  test("along the ridge it goes through the inner wall, and the gables go up to the roof", () => {
    const v = sectionOf(spec(), "up", 4100);
    expect(v.rooms.map((r) => [Math.round(r.u0), Math.round(r.u1)])).toEqual([[200, 6950], [7050, 11800]]);
    expect(v.slopes).toEqual([]);
    const high = v.pieces.filter((p) => p.role === "cut").flatMap((p) => p.rings[0]).filter((p) => p.x > -1 && p.x < 201);
    expect(Math.max(...high.map((p) => p.y))).toBeGreaterThan(4000);
  });

  test("looking the other way turns the picture around", () => {
    const u = (look: Look) => sectionOf(spec(), look, 4100).rooms.map((r) => Math.round(r.u1 - r.u0));
    expect(u("up")).toEqual([6750, 4750]);
    expect(u("down")).toEqual([4750, 6750]);
  });

  test("only what lies behind the cut shows", () => {
    const s = spec({ openings: [hole(3000, 100), hole(9000, 7900)] });
    // One window in the front wall, one in the back wall; the cut is between them.
    const glass = (look: Look) => sectionOf(s, look, 4100).pieces.filter((p) => p.role === "glass").map((p) => Math.round(Math.min(...p.rings[0].map((q) => q.x))));
    expect(glass("up")).toEqual([8550]);
    expect(glass("down")).toEqual([-3450]);
  });

  test("a window in the cut opens the wall", () => {
    const s = spec({ openings: [hole(100, 4000, upright)] });
    expect(area(spec(), "up", 4100, "cut") - area(s, "up", 4100, "cut")).toBeCloseTo(0.2 * 1.2, 2);
    // Above the head and beside the window the wall is whole.
    expect(area(spec(), "up", 6000, "cut")).toBeCloseTo(area(s, "up", 6000, "cut"), 6);
  });

  test("no footing, no ceiling, no insulation when it is told so", () => {
    expect(area(spec({ footing: 0 }), "right", 3000, "concrete")).toBeCloseTo(8 * 0.1, 3);
    expect(area(spec(), "right", 3000, "concrete")).toBeGreaterThan(1.2);
    expect(area(spec(), "right", 3000, "insulation")).toBeGreaterThan(1.5);
    const open = sectionOf(spec({ ceiling: "open" }), "right", 3000);
    expect(open.pieces.some((p) => p.role === "insulation")).toBe(false);
    expect(open.attic).toBeUndefined();
  });

  test("the usual place is through a window and not along a wall", () => {
    const s = { buildings: [building], openings: [hole(3000, 100), hole(3000, 7900)] };
    const at = bestCut(s, "right");
    expect(at).toBeGreaterThan(2500);
    expect(at).toBeLessThan(3500);
    // Nothing to cut through: near the middle, but beside the inner wall at 7 m.
    const wall = { ...building, bands: [...building.bands.slice(0, 4), rect(5950, 200, 6050, 7800)] };
    expect(Math.abs(bestCut({ buildings: [wall], openings: [] }, "right") - 6000)).toBeGreaterThan(100);
    expect(cutsThrough(s, "right", 13000)).toBe(false);
    expect(cutsThrough(s, "left", 11000)).toBe(true);
  });
});

const ops = (s: Session, list: [string, Record<string, unknown>][]) => {
  for (const [name, args] of list) {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
  }
};
const house = () => {
  const s = new Session({ ...newDocument(), units: "mm" } as CadDocument);
  ops(s, [
    ["draw.wall", { id: "S", from: [0, 0], to: [9000, 0], thickness: 200 }],
    ["draw.wall", { id: "E", from: [9000, 0], to: [9000, 6000], thickness: 200 }],
    ["draw.wall", { id: "N", from: [9000, 6000], to: [0, 6000], thickness: 200 }],
    ["draw.wall", { id: "W", from: [0, 6000], to: [0, 0], thickness: 200 }],
    ["opening.add", { wall: "S", at: 3000, symbol: "builtin:window" }],
    ["opening.add", { wall: "S", at: 6000, symbol: "builtin:door-single" }],
  ]);
  return s;
};
const draw = (s: Session, args: Record<string, unknown> = {}) => {
  const r = execute(s, "draw.section", args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as { views: { group: string; look: Look; cut: string; number?: string; replaced?: true; bbox: { minX: number; minY: number; maxX: number; maxY: number } }[]; notes?: string[] };
};
const problems = (s: Session) => (execute(s, "check", {}) as { data: { problems: { type: string }[] } }).data.problems.map((p) => p.type);
const marks = (s: Session) => s.doc.entities.filter((e) => e.kind === "text" && e.tags?.includes("section mark") && e.view?.of);

describe("draw.section", () => {
  test("wants the roof first, then draws a titled section with its mark and its width", () => {
    const s = house();
    expect(execute(s, "draw.section", {})).toMatchObject({ ok: false, error: { code: "no_result", message: expect.stringContaining("draw.roof") } });
    ops(s, [["draw.roof", {}]]);
    const { views, notes } = draw(s);
    expect(views).toMatchObject([{ look: "right", number: "1" }]);
    expect(notes?.join(" ")).toContain("assumed");
    expect(viewTitles(s.doc).map((t) => t.name)).toEqual(["BUILDING SECTION"]);
    expect(marks(s).length).toBeGreaterThan(1);
    const [made] = sectionsOf(s.doc);
    const wide = made.members.find((e) => e.kind === "dimension") as DimensionEntity;
    expect(Math.abs(wide.points[1].x - wide.points[0].x)).toBeCloseTo(6200, 0);
    const words = made.members.flatMap((e) => (e.kind === "text" ? [e.text] : [])).join(" ");
    for (const w of ["TOP OF ROOF", "TOP OF WALL", "FLOOR", "GROUND", "BOTTOM OF FOOTING"]) expect(words).toContain(w);
    expect(problems(s)).toEqual([]);
  });

  test("check notices a changed wall, also an inner one, and drawing again keeps place and settings", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    const first = draw(s, { cut: 2500, ceiling: "open", footing: 1200, ground: 300 });
    ops(s, [
      ["move", { ids: sectionsOf(s.doc)[0].members.map((e) => e.id), by: [777, 0] }],
      ["draw.wall", { id: "I", from: [0, 3000], to: [9000, 3000], thickness: 100 }],
    ]);
    expect(problems(s)).toContain("section");
    const again = draw(s);
    expect(again.views).toHaveLength(1);
    expect(again.views[0].replaced).toBe(true);
    expect(again.views[0].bbox.minX).toBeCloseTo(first.views[0].bbox.minX + 777, 3);
    expect(sectionsOf(s.doc).map((x) => x.recipe)).toMatchObject([{ cut: 2500, ceiling: "open", footing: 1200, ground: 300 }]);
    expect(viewTitles(s.doc)).toHaveLength(1);
    expect(problems(s)).not.toContain("section");
  });

  test("another cut is another section, and a moved one takes its mark along", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    const [a] = draw(s, { cut: 2500 }).views;
    draw(s, { look: "up" });
    expect(viewTitles(s.doc).map((t) => t.number)).toEqual(["1", "2"]);
    const before = marks(s).length;
    const xs = () => sectionsOf(s.doc).map((x) => x.recipe.cut);
    draw(s, { section: a.group, cut: 7000 });
    expect(sectionsOf(s.doc)).toHaveLength(2);
    expect(xs()).toContain(7000);
    expect(marks(s)).toHaveLength(before);
    const title = sectionsOf(s.doc).find((x) => x.recipe.cut === 7000)!.recipe.title;
    const mine = marks(s).filter((e) => e.kind === "text" && e.view?.of === title);
    expect(mine.every((e) => e.kind === "text" && Math.abs(e.position.x - 7000) < 1)).toBe(true);
    // Undo takes all of it back at once.
    execute(s, "undo", {});
    expect(xs()).toContain(2500);
  });

  test("a cut beside the house and wrong sizes are refused in words", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    expect(execute(s, "draw.section", { look: "left", cut: 20000 })).toMatchObject({ ok: false, error: { code: "bad_args", message: expect.stringContaining("misses the building") } });
    expect(execute(s, "draw.section", { footing: -5 })).toMatchObject({ ok: false });
    expect(execute(s, "draw.section", { roofDepth: 0 })).toMatchObject({ ok: false });
    expect(execute(s, "draw.section", { section: "nope" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    draw(s, { titles: false });
    expect([viewTitles(s.doc).length, marks(s).length]).toEqual([0, 0]);
    expect(execute(s, "draw.section", { at: [0, 0] })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("what it was made with survives saving and a DXF, and damage is dropped", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    draw(s, { cut: 2500 });
    const kept = (d: Pick<CadDocument, "entities">) => sectionsOf(d).map((e) => [e.recipe.look, e.recipe.cut]);
    expect(kept((parseDocument(serializeDocument(s.doc)) as any).doc)).toEqual([["right", 2500]]);
    expect(kept(importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc)).toEqual([["right", 2500]]);
    const good = sectionsOf(s.doc)[0].recipe;
    expect(readSection(good)).toEqual(good);
    for (const bad of [null, {}, { ...good, look: "in" }, { ...good, cut: "x" }, { ...good, ceiling: "none" }, { ...good, footing: -1 }, { ...good, origin: null }]) expect(readSection(bad)).toBeNull();
  });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws one in one step, with the name of the room", async () => {
    const run = (name: string, args: object) => runAgentTool(name, args, host);
    await run("new_drawing", { type: "building", units: "mm" });
    await run("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 });
    await run("draw_roof", {});
    const depth = S().undoStack.length;
    const r = JSON.stringify(await run("draw_section", {}));
    expect(r).toContain("assumed");
    expect(S().undoStack.length).toBe(depth + 1);
    const [made] = sectionsOf(S().doc);
    expect(made.members.some((e) => e.kind === "text" && e.text === "CABIN")).toBe(true);
  });
});
