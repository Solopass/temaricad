// Wall sections of houses (kernel/framedWall), draw.wallSection and the agent's draw_wall_section.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { type FramedWallSpec, type WallLook, clipPieces, framedWall, wallLayers } from "../src/kernel/framedWall";
import { ringArea } from "../src/kernel/regionOps";
import type { CadDocument } from "../src/kernel/types";
import { readWallCut, wallCutsOf } from "../src/state/framedWalls";
import { viewTitles } from "../src/state/viewMarks";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

const IN = 25.4;
const spec = (more: Partial<FramedWallSpec> = {}): FramedWallSpec => ({
  units: "architectural", imperial: true, thick: 6.5 * IN, plate: 2470, slope: 0.5, heel: 6 * IN, eave: 16 * IN, fascia: 5.5 * IN, siding: "lap-siding", roofing: "shingles",
  ground: 8 * IN, footing: 36 * IN, ceiling: "flat", insulation: 14 * IN, roofDepth: 11.5 * IN, ...more,
});
const window = { kind: "window", sill: 900, height: 1200 } as const;
const words = (s: FramedWallSpec) => framedWall(s).notes.map((n) => n.text).join("\n");
const boxes = (s: FramedWallSpec, look: WallLook) => framedWall(s).pieces.filter((p) => p.look === look).map((p) => ({ x0: Math.min(...p.pts.map((q) => q.x)), x1: Math.max(...p.pts.map((q) => q.x)), y0: Math.min(...p.pts.map((q) => q.y)), y1: Math.max(...p.pts.map((q) => q.y)) }));

describe("what a wall is made of", () => {
  test("the thickness on the plan gives the studs", () => {
    expect(wallLayers(6.5 * IN, true)).toMatchObject({ name: "2x6", bare: false });
    expect(wallLayers(4.5 * IN, true)).toMatchObject({ name: "2x4", bare: false });
    // Only the studs were drawn.
    expect(wallLayers(3.5 * IN, true)).toMatchObject({ name: "2x4", bare: true, studs: 3.5 * IN });
    expect(wallLayers(300, true).name).toBeUndefined();
    expect(words(spec())).toContain("2x6 STUDS");
    expect(words(spec({ units: "mm", imperial: false, thick: 170 }))).toContain("STUDS 145.5 MM DEEP");
  });

  test("the footing is as deep as it was told, and wide enough for brick", () => {
    const foot = (s: FramedWallSpec) => boxes(s, "concrete").sort((a, b) => a.y0 - b.y0)[0];
    expect(foot(spec()).y0).toBeCloseTo(-44 * IN, 6);
    expect(foot(spec()).x1 - foot(spec()).x0).toBeCloseTo(20 * IN, 6);
    expect(foot(spec({ siding: "brick-veneer" })).x0).toBeLessThan(foot(spec()).x0 - 100);
    expect(words(spec({ siding: "brick-veneer", opening: window }))).toContain("STEEL ANGLE CARRIES THE BRICK");
  });

  test("a window opens the wall between its sill and head, and gets a header", () => {
    const s = spec({ opening: window });
    const inside = framedWall(s).pieces.filter((p) => p.look === "batt" && p.pts.every((q) => q.x < 160));
    for (const p of inside) expect(p.pts.every((q) => q.y <= 900.1 || q.y >= 2099.9)).toBe(true);
    expect(words(s)).toContain("HEADER");
    expect(Object.keys(framedWall(s).box).sort()).toEqual(["base", "eave", "head", "sill", "wall"]);
    expect(Object.keys(framedWall(spec()).box).sort()).toEqual(["base", "eave", "wall"]);
    expect(framedWall(s).heights[0].map(Math.round)).toEqual([-1118, -203, 0, 900, 2100, 2470]);
  });

  test("every word points at something inside each picture it belongs to", () => {
    for (const s of [spec(), spec({ opening: window }), spec({ opening: { kind: "door", sill: 0, height: 2040 } }), spec({ ceiling: "open", siding: "brick-veneer", opening: window }), spec({ slope: 0 }), spec({ slope: 1.2, heel: 0 }), spec({ footing: 300, insulation: 0 }), spec({ eave: 0 })]) {
      const w = framedWall(s);
      for (const n of w.notes)
        for (const v of n.in) {
          const b = w.box[v];
          if (!b) continue;
          expect([n.text, v, n.tip.x > b.u0 && n.tip.x < b.u1 && n.tip.y > b.z0 && n.tip.y < b.z1]).toEqual([n.text, v, true]);
        }
      for (const p of w.pieces) expect(p.pts.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))).toBe(true);
    }
  });

  test("a close-up is cut to its frame", () => {
    const b = { u0: 0, u1: 100, z0: 0, z1: 50 };
    const [box] = clipPieces([{ look: "wood", closed: true, pts: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 25 }, { x: -50, y: 25 }] }], b);
    expect(Math.abs(ringArea(box.pts))).toBeCloseTo(50 * 25, 6);
    const lines = clipPieces([{ look: "thin", closed: false, pts: [{ x: -10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 90 }] }, { look: "thin", closed: false, pts: [{ x: 200, y: 0 }, { x: 200, y: 50 }] }], b);
    expect(lines.map((l) => l.pts)).toEqual([[{ x: 0, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 50 }]]);
  });
});

const ops = (s: Session, list: [string, Record<string, unknown>][]) => {
  for (const [name, args] of list) {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
  }
};
const house = (roof = true) => {
  const s = new Session({ ...newDocument(), units: "mm" } as CadDocument);
  ops(s, [
    ["draw.wall", { id: "S", from: [0, 0], to: [9000, 0], thickness: 170 }],
    ["draw.wall", { id: "E", from: [9000, 0], to: [9000, 6000], thickness: 170 }],
    ["draw.wall", { id: "N", from: [9000, 6000], to: [0, 6000], thickness: 170 }],
    ["draw.wall", { id: "W", from: [0, 6000], to: [0, 0], thickness: 170 }],
    ["opening.add", { wall: "S", at: 3000, symbol: "builtin:window" }],
    ["opening.add", { wall: "S", at: 6000, symbol: "builtin:door-single" }],
    ...(roof ? [["draw.roof", {}] as [string, Record<string, unknown>]] : []),
  ]);
  return s;
};
type Told = { side: string; through: string; views: { view: string; group: string; number?: string; replaced?: true; bbox: { minX: number; minY: number; maxX: number; maxY: number } }[]; notes?: string[] };
const draw = (s: Session, args: Record<string, unknown> = {}) => {
  const r = execute(s, "draw.wallSection", args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as Told;
};
const problems = (s: Session) => (execute(s, "check", {}) as { data: { problems: { type: string }[] } }).data.problems.map((p) => p.type);
const detailMarks = (s: Session) => new Set(s.doc.entities.flatMap((e) => (e.kind === "text" && e.view?.of && e.tags?.includes("detail mark") ? [e.view.of] : [])));

describe("draw.wallSection", () => {
  test("wants the roof first, then draws the wall and its details on layers with their own scale", () => {
    expect(execute(house(false), "draw.wallSection", {})).toMatchObject({ ok: false, error: { code: "no_result", message: expect.stringContaining("draw.roof") } });
    const s = house();
    const active = s.doc.activeLayerId;
    const r = draw(s);
    expect(r).toMatchObject({ side: "bottom", through: "window" });
    expect(r.views.map((v) => [v.view, v.number])).toEqual([["wall", "1"], ["base", "1"], ["eave", "2"], ["sill", "3"], ["head", "4"]]);
    expect(viewTitles(s.doc).map((t) => t.name).sort()).toEqual(["EAVE", "SLAB EDGE", "WALL SECTION", "WINDOW HEAD", "WINDOW SILL"]);
    expect(s.doc.layers.slice(-2).map((l) => [l.name, l.scale])).toEqual([["Wall sections", 20], ["Details", 10]]);
    expect(s.doc.activeLayerId).toBe(active);
    expect(detailMarks(s).size).toBe(4);
    r.views.forEach((a, i) => r.views.slice(i + 1).forEach((b) => expect(a.bbox.maxX < b.bbox.minX || b.bbox.maxX < a.bbox.minX || a.bbox.maxY < b.bbox.minY || b.bbox.maxY < a.bbox.minY).toBe(true)));
    expect(r.notes?.join(" ")).toContain("engineer");
    expect(problems(s)).toEqual([]);
    execute(s, "undo", {});
    expect(wallCutsOf(s.doc)).toEqual([]);
    expect(s.doc.layers.some((l) => l.name === "Details")).toBe(false);
  });

  test("check notices a changed window, and drawing again keeps places and settings", () => {
    const s = house();
    const first = draw(s, { footing: 1200, siding: "brick-veneer" });
    ops(s, [["draw.schedule", { doorHeight: 2100, windowHeight: 1000, windowSill: 1000 }]]);
    expect(problems(s)).toContain("wall-section");
    const count = viewTitles(s.doc).length;
    const again = draw(s);
    expect(again.views.every((v) => v.replaced)).toBe(true);
    expect(again.views[0].bbox.minX).toBeCloseTo(first.views[0].bbox.minX, 3);
    expect(new Set(wallCutsOf(s.doc).map((v) => `${v.recipe.footing} ${v.recipe.siding}`))).toEqual(new Set(["1200 brick-veneer"]));
    expect(viewTitles(s.doc)).toHaveLength(count);
    expect(detailMarks(s).size).toBe(4);
    expect(problems(s)).not.toContain("wall-section");
  });

  test("when the window is taken out its details go too", () => {
    const before = house();
    draw(before);
    const s = new Session({ ...before.doc, entities: before.doc.entities.map((e) => (e.id === "S" && e.kind === "wall" ? { ...e, openings: e.openings!.slice(1) } : e)) });
    expect(draw(s)).toMatchObject({ through: "wall" });
    expect(wallCutsOf(s.doc).map((v) => v.recipe.view).sort()).toEqual(["base", "eave", "wall"]);
    expect(viewTitles(s.doc).map((t) => t.name).sort()).toEqual(["EAVE", "SLAB EDGE", "WALL SECTION"]);
    expect(detailMarks(s).size).toBe(2);
  });

  test("a second wall gets its own set, and gables and gaps are refused in words", () => {
    const s = house();
    draw(s, { details: false });
    expect(draw(s, { side: "top", cut: 4000, details: false })).toMatchObject({ through: "wall", views: [{ view: "wall", number: "2" }] });
    expect(wallCutsOf(s.doc)).toHaveLength(2);
    expect(execute(s, "draw.wallSection", { side: "left" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("gable") } });
    expect(execute(s, "draw.wallSection", { side: "bottom", cut: 20000 })).toMatchObject({ ok: false, error: { message: expect.stringContaining("misses the building") } });
    expect(execute(s, "draw.wallSection", { cut: 3000 })).toMatchObject({ ok: false, error: { message: expect.stringContaining('"side"') } });
    expect(execute(s, "draw.wallSection", { footing: 100 })).toMatchObject({ ok: false });
    expect(draw(s, { side: "bottom", cut: 6000, details: false }).through).toBe("door");
  });

  test("it takes siding, ground and footing from the other views of the house", () => {
    const s = house();
    ops(s, [["draw.elevations", { siding: "board-batten", ground: 350 }], ["draw.section", { footing: 1500 }]]);
    draw(s);
    expect(wallCutsOf(s.doc)[0].recipe).toMatchObject({ siding: "board-batten", ground: 350, footing: 1500 });
  });

  test("what it was made with survives saving and a DXF, and damage is dropped", () => {
    const s = house();
    draw(s);
    const kept = (d: Pick<CadDocument, "entities">) => wallCutsOf(d).map((e) => e.recipe.view);
    const all = ["wall", "base", "eave", "sill", "head"];
    expect(kept((parseDocument(serializeDocument(s.doc)) as any).doc)).toEqual(all as any);
    expect(kept(importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc)).toEqual(all as any);
    const good = wallCutsOf(s.doc)[0].recipe;
    expect(readWallCut(good)).toEqual(good);
    for (const bad of [null, {}, { ...good, side: "in" }, { ...good, view: "jamb" }, { ...good, cut: "x" }, { ...good, ceiling: "none" }, { ...good, footing: -1 }, { ...good, origin: null }]) expect(readWallCut(bad)).toBeNull();
  });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws it in one step and hears what has to be confirmed", async () => {
    const run = (name: string, args: object) => runAgentTool(name, args, host);
    await run("new_drawing", { type: "building", units: "mm" });
    await run("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 });
    await run("draw_roof", {});
    const depth = S().undoStack.length;
    const r = JSON.stringify(await run("draw_wall_section", {}));
    expect(r).toContain("building department");
    expect(S().undoStack.length).toBe(depth + 1);
    expect(wallCutsOf(S().doc).length).toBeGreaterThan(2);
  });
});
