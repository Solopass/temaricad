// Outside views of a building (kernel/elevation), draw.elevations and the agent's draw_elevations.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { type ElevationOpening, type ElevationSpec, type PieceRole, elevationOf } from "../src/kernel/elevation";
import { ringArea } from "../src/kernel/regionOps";
import type { RoofSide, RoofSpec } from "../src/kernel/roof";
import type { CadDocument } from "../src/kernel/types";
import { elevationsOf, readElevation, sideName } from "../src/state/elevations";
import { viewTitles } from "../src/state/viewMarks";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

const roof: RoofSpec = { form: "gable", slope: 0.5, plate: 2500, heel: 200, eave: 400, rake: 300, fascia: 150, walls: true, rings: [[[0, 0], [12000, 0], [12000, 8000], [0, 8000]].map(([x, y]) => ({ x, y }))] };
const hole = (x: number, y: number, more: Partial<ElevationOpening> = {}): ElevationOpening => ({ kind: "window", type: "", mid: { x, y }, along: { x: 1, y: 0 }, width: 1000, height: 1200, sill: 900, deep: 200, hinge: -1, ...more });
const spec = (more: Partial<ElevationSpec> = {}): ElevationSpec => ({ roof, openings: [], ground: 200, trim: 0, post: 140, beam: 290, ...more });
const area = (s: ElevationSpec, side: RoofSide, role: PieceRole) => elevationOf(s, side).pieces.filter((p) => p.role === role).reduce((t, p) => t + p.rings.reduce((u, r, i) => u + (i ? -1 : 1) * Math.abs(ringArea(r)), 0), 0) / 1e6;
const left = (s: ElevationSpec, side: RoofSide, role: PieceRole) => elevationOf(s, side).pieces.filter((p) => p.role === role).map((p) => Math.round(Math.min(...p.rings[0].map((q) => q.x))));

describe("one side of a building", () => {
  test("a gable end goes up to the roof, less the boards along it", () => {
    const v = elevationOf(spec(), "right");
    expect(v.top).toBeCloseTo(4700, 6);
    expect(v.walls).toEqual([0, 8000]);
    // 8 m wide, 2.7 high at the sides and 4.7 in the middle; 0.15 m of board over it.
    expect(area(spec(), "right", "wall")).toBeCloseTo(8 * 3.7 - 8 * 0.15, 1);
    expect(area(spec(), "right", "base")).toBeCloseTo(8 * 0.2, 3);
    // The roof slopes away to both sides, so none of it shows.
    expect(area(spec(), "right", "roof")).toBe(0);
    expect(v.slopes.map((s) => s.slope)).toEqual([0.5, 0.5]);
  });

  test("the long side shows the roof from eave to ridge, and the wall up to the eave", () => {
    expect(area(spec(), "bottom", "roof")).toBeCloseTo(12.6 * (4.7 - 2.5), 3);
    expect(area(spec(), "bottom", "wall")).toBeCloseTo(12 * (2.5 - 0.15), 3);
    expect(elevationOf(spec(), "bottom").slopes).toEqual([]);
  });

  test("points along a straight wall are no corners", () => {
    const s = spec({ roof: { ...roof, rings: [[[0, 0], [150, 0], [11850, 0], [12000, 0], [12000, 8000], [0, 8000]].map(([x, y]) => ({ x, y }))] } });
    expect(left(s, "bottom", "wall")).toEqual([0]);
  });

  test("windows show on their own side only, and seen from the back they change sides", () => {
    const s = spec({ openings: [hole(3000, 100), hole(2000, 7900)] });
    expect(left(s, "bottom", "glass")).toEqual([2550]);
    // Two metres from the left end on the plan is ten from the left when you stand behind the house.
    expect(left(s, "top", "glass")).toEqual([-2450]);
    expect([left(s, "left", "glass"), left(s, "right", "glass")]).toEqual([[], []]);
    expect(area(s, "bottom", "wall")).toBeCloseTo(12 * 2.35 - 1.2, 3);
  });

  test("the hinges of a casement are at the end the plan says, mirrored from behind", () => {
    const tip = (o: ElevationOpening, side: RoofSide) => {
      const xs = elevationOf(spec({ openings: [o] }), side).pieces.filter((p) => p.role === "dash").flatMap((p) => p.rings[0]);
      const at = xs.filter((p) => Math.abs(p.y - 1500) < 1).map((p) => p.x)[0];
      return at < (Math.min(...xs.map((p) => p.x)) + Math.max(...xs.map((p) => p.x))) / 2 ? "left" : "right";
    };
    expect(tip(hole(3000, 100, { type: "CASEMENT" }), "bottom")).toBe("left");
    expect(tip(hole(3000, 100, { type: "CASEMENT", hinge: 1 }), "bottom")).toBe("right");
    expect(tip(hole(3000, 7900, { type: "CASEMENT" }), "top")).toBe("right");
  });

  test("a wing hides what is behind it, and the wall behind it shows beside it", () => {
    const ell = { ...roof, rings: [[[0, 0], [12000, 0], [12000, 6000], [5000, 6000], [5000, 10000], [0, 10000]].map(([x, y]) => ({ x, y }))] };
    const s = spec({ roof: ell, openings: [hole(4900, 8000, { along: { x: 0, y: 1 } }), hole(8000, 5900)] });
    expect(left(s, "right", "glass")).toHaveLength(1);
    expect(left(s, "left", "glass")).toHaveLength(0);
    // From behind: the wing in front, seven metres of the main wall beside it.
    expect(area(s, "top", "base")).toBeCloseTo(12 * 0.2, 3);
    expect(left(s, "top", "base").sort((a, b) => a - b)).toEqual([-12000, -5000]);
  });

  test("a porch has posts, and they stand in front of the window behind them", () => {
    const s = spec({ roof: { ...roof, extras: [{ minX: 2000, maxX: 5000, minY: -2000, maxY: 0, form: "gable" }] }, openings: [hole(2070, 100)] });
    expect(left(s, "bottom", "post").sort((a, b) => a - b)).toEqual([2000, 2000, 4860]);
    // 900 mm of glass, less the 140 of the post.
    expect(left(s, "bottom", "glass").sort((a, b) => a - b)).toEqual([1620, 2140]);
    // From the side only the outer post; the house has the other end.
    expect(left(s, "right", "post").sort((a, b) => a - b)).toEqual([-2000, -2000]);
    expect(area(s, "top", "post")).toBe(0);
  });
});

const ops = (s: Session, list: [string, Record<string, unknown>][]) => {
  for (const [name, args] of list) {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
  }
};
const walls: [string, Record<string, unknown>][] = [
  ["draw.wall", { id: "S", from: [0, 0], to: [9000, 0], thickness: 200 }],
  ["draw.wall", { id: "E", from: [9000, 0], to: [9000, 6000], thickness: 200 }],
  ["draw.wall", { id: "N", from: [9000, 6000], to: [0, 6000], thickness: 200 }],
  ["draw.wall", { id: "W", from: [0, 6000], to: [0, 0], thickness: 200 }],
  ["opening.add", { wall: "S", at: 3000, symbol: "builtin:window" }],
  ["opening.add", { wall: "S", at: 6000, symbol: "builtin:door-single" }],
];
const house = () => {
  const s = new Session({ ...newDocument(), units: "mm" } as CadDocument);
  ops(s, walls);
  return s;
};
const draw = (s: Session, args: Record<string, unknown> = {}) => {
  const r = execute(s, "draw.elevations", args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as { views: { side: RoofSide; title: string; group: string; replaced?: true; bbox: { minX: number; minY: number; maxX: number; maxY: number } }[]; notes?: string[] };
};
const problems = (s: Session) => (execute(s, "check", {}) as { data: { problems: { type: string }[] } }).data.problems.map((p) => p.type);

describe("draw.elevations", () => {
  test("wants the roof first, then draws four titled sides that don't lie on each other", () => {
    const s = house();
    expect(execute(s, "draw.elevations", {})).toMatchObject({ ok: false, error: { code: "no_result", message: expect.stringContaining("draw.roof") } });
    ops(s, [["draw.roof", {}]]);
    const { views, notes } = draw(s);
    expect(views.map((v) => v.title)).toEqual(["SOUTH ELEVATION", "EAST ELEVATION", "NORTH ELEVATION", "WEST ELEVATION"]);
    expect(viewTitles(s.doc).map((t) => [t.number, t.name])).toEqual(views.map((v, i) => [String(i + 1), v.title]));
    expect(notes?.join(" ")).toContain("2 doors and windows have no height");
    views.forEach((a, i) => views.slice(i + 1).forEach((b) => expect(a.bbox.maxX < b.bbox.minX || b.bbox.maxX < a.bbox.minX || a.bbox.maxY < b.bbox.minY || b.bbox.maxY < a.bbox.minY).toBe(true)));
    expect(problems(s)).toEqual([]);
  });

  test("check notices a changed window, and drawing again keeps places, look and titles", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    const first = draw(s, { siding: "brick-veneer", ground: 500 });
    ops(s, [["move", { ids: elevationsOf(s.doc)[1].members.map((e) => e.id), by: [777, 0] }], ["draw.schedule", { doorHeight: 2100, windowHeight: 1500, windowSill: 700 }]]);
    expect(problems(s)).toContain("elevation");
    const again = draw(s);
    expect(again.views.every((v) => v.replaced)).toBe(true);
    expect(again.notes).toBeUndefined();
    expect(again.views[1].bbox.minX).toBeCloseTo(first.views[1].bbox.minX + 777, 3);
    expect(again.views[0].bbox).toEqual(first.views[0].bbox);
    expect(elevationsOf(s.doc).map((e) => [e.recipe.siding, e.recipe.ground])).toEqual(Array(4).fill(["brick-veneer", 500]));
    expect(viewTitles(s.doc)).toHaveLength(4);
    expect(problems(s)).not.toContain("elevation");
  });

  test("an inner wall with a door changes nothing outside", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    draw(s);
    ops(s, [["draw.wall", { id: "I", from: [4500, 0], to: [4500, 6000], thickness: 100 }], ["opening.add", { wall: "I", at: 3000, symbol: "builtin:door-single" }]]);
    expect(problems(s)).not.toContain("elevation");
  });

  test("one side at a time, and a turned north arrow changes the names", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    draw(s, { sides: ["left"], titles: false });
    expect(viewTitles(s.doc)).toEqual([]);
    expect(draw(s, { sides: ["bottom"] }).views).toHaveLength(1);
    expect(elevationsOf(s.doc).map((e) => e.recipe.side)).toEqual(["left", "bottom"]);
    expect(execute(s, "draw.elevations", { at: [0, 0] })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    const arrow = (rotation: number) => ({ ...s.doc, entities: [{ id: "n", kind: "symbol", symbolId: "builtin:north", layerId: s.doc.activeLayerId, position: { x: 0, y: 0 }, rotation, scale: 1 }] }) as unknown as CadDocument;
    // A quarter turn to the left: north lies at the left of the page.
    expect(sideName(arrow(Math.PI / 2), "left")).toBe("NORTH");
    expect(sideName(arrow(-Math.PI / 2), "right")).toBe("NORTH");
    expect(sideName(arrow(0), "bottom")).toBe("SOUTH");
  });

  test("what a view was made with survives saving and a DXF, and damage is dropped", () => {
    const s = house();
    ops(s, [["draw.roof", {}]]);
    draw(s);
    const kept = (d: Pick<CadDocument, "entities">) => elevationsOf(d).map((e) => e.recipe.side);
    expect(kept((parseDocument(serializeDocument(s.doc)) as any).doc)).toEqual(["bottom", "right", "top", "left"]);
    expect(kept(importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc)).toEqual(["bottom", "right", "top", "left"]);
    const good = elevationsOf(s.doc)[0].recipe;
    expect(readElevation(good)).toEqual(good);
    for (const bad of [null, {}, { ...good, side: "front" }, { ...good, siding: "gold" }, { ...good, ground: -1 }, { ...good, origin: null }]) expect(readElevation(bad)).toBeNull();
  });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws them in one step and hears what was assumed", async () => {
    const run = (name: string, args: object) => runAgentTool(name, args, host);
    await run("new_drawing", { type: "building", units: "mm" });
    await run("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 });
    await run("draw_roof", {});
    const depth = S().undoStack.length;
    const r = JSON.stringify(await run("draw_elevations", { siding: "board-batten" }));
    expect(r).toContain("SOUTH ELEVATION");
    expect(r).toContain("assumed");
    expect(S().undoStack.length).toBe(depth + 1);
    expect(elevationsOf(S().doc)).toHaveLength(4);
  });
});
