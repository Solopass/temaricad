// Roofs: ridges, hips and valleys from the walls (kernel/roof), and draw.roof with the agent's draw_roof.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { type RoofEdgeKind, type RoofPart, gableSides, joinTo, partsOver, roofAt, roofEdges, roofFaces } from "../src/kernel/roof";
import { ringArea } from "../src/kernel/regionOps";
import type { CadDocument, PolylineEntity } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";
import { roofsOf } from "../src/state/roof";
import { selectedRects } from "../src/state/roofCommands";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

const ring = (...p: [number, number][]): Vec2[][] => [p.map(([x, y]) => ({ x, y }))];
const box = ring([0, 0], [12000, 0], [12000, 8000], [0, 8000]);
const ell = ring([0, 0], [12000, 0], [12000, 6000], [5000, 6000], [5000, 10000], [0, 10000]);
const look = { slope: 0.5, height: 3000, eave: 400, rake: 300 };
const areaOf = (parts: RoofPart[]) => roofFaces(parts).reduce((s, f) => s + f.rings.reduce((t, r, i) => t + (i ? -1 : 1) * Math.abs(ringArea(r)), 0), 0) / 1e6;
const lines = (parts: RoofPart[], kind: RoofEdgeKind) =>
  roofEdges(parts)
    .filter((e) => e.kind === kind)
    .map((e) => [e.a, e.b].map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).sort().join(" "))
    .sort();

describe("the shape of a roof", () => {
  test("a gable roof has one ridge in the middle, past the gables", () => {
    const p = partsOver(box, "gable", look);
    expect(lines(p, "ridge")).toEqual(["-300,4000 12300,4000"]);
    expect([lines(p, "hip"), lines(p, "valley")]).toEqual([[], []]);
    expect(lines(p, "rake")).toHaveLength(4);
    expect(areaOf(p)).toBeCloseTo(12.6 * 8.8, 6);
    expect(roofAt(p, { x: 6000, y: 4000 })!.z).toBeCloseTo(5000, 6);
    expect(lines(partsOver(box, "gable", look, "y"), "ridge")).toEqual(["6000,-300 6000,8300"]);
  });

  test("a hip roof over an L has its valley in the inside corner", () => {
    const p = partsOver(ell, "hip", look);
    expect(lines(p, "valley")).toEqual(["2500,3500 5400,6400"]);
    expect(lines(p, "ridge")).toEqual(["2500,3500 2500,7500", "3000,3000 9000,3000"]);
    expect(lines(p, "rake")).toEqual([]);
    expect(areaOf(p)).toBeCloseTo((12.8 * 6.8 + 5.8 * 4), 6);
    // As high everywhere as the nearest wall is far, which is what one slope all around means.
    for (const [x, y] of [[1000, 5000], [2400, 8000], [11000, 3100], [4500, 6100]]) {
      const inside = Math.min(x, y, 12000 - x, y < 6000 ? Infinity : 5000 - x, 10000 - y, x > 5000 ? 6000 - y : Infinity, Math.max(5000 - x, 6000 - y));
      expect(roofAt(p, { x, y })!.z).toBeCloseTo(3000 + inside / 2, 6);
    }
  });

  test("the wing of a gable roof stops at the main ridge", () => {
    const p = partsOver(ell, "gable", look);
    expect(p.map((x) => x.sides.left)).toEqual(["gable", "slope", "slope"]);
    // Beside the main gable the eave of the wing comes back to the edge of that gable, 300 and not 400.
    expect(roofAt(p, { x: -350, y: 5000 })).toBeNull();
    expect(roofAt(p, { x: -350, y: 6500 })).not.toBeNull();
    expect(lines(p, "ridge")).toEqual(["-300,3000 12300,3000", "2500,10300 2500,3500"].map((l) => l.split(" ").sort().join(" ")).sort());
    expect(lines(p, "valley")).toHaveLength(2);
  });

  test("a porch roof runs into the slope behind it", () => {
    const main = partsOver(box, "gable", look);
    const porch = joinTo({ minX: 5000, maxX: 7400, minY: -1800, maxY: 0, ...look, sides: gableSides("y") }, main[0]);
    expect(lines([...main, porch], "valley")).toEqual(["4600,-400 6200,1200", "6200,1200 7800,-400"]);
  });

  test("a flat roof is one face without inner lines", () => {
    const p = partsOver(ell, "flat", look);
    expect(roofFaces(p)).toHaveLength(1);
    expect(roofEdges(p).every((e) => e.kind === "eave" && e.outer)).toBe(true);
  });
});

const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const FT = 304.8;
/** 40 x 28 ft over all. */
function house() {
  const s = new Session({ ...newDocument(), units: "architectural" } as CadDocument);
  const c: [number, number][] = [[0.25, 0.25], [39.75, 0.25], [39.75, 27.75], [0.25, 27.75]];
  c.forEach((p, i) => run(s, "draw.wall", { id: `w${i}`, from: p.map((v) => v * FT), to: c[(i + 1) % 4].map((v) => v * FT), thickness: FT / 2 }));
  return s;
}
const roofOf = (s: Session) => s.doc.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.roof)!;

describe("draw.roof", () => {
  test("draws from the walls alone, tells what it assumed, and measures along the slopes", () => {
    const s = house();
    const r = run(s, "draw.roof", { rise: 6, eave: "16 in", rake: "12 in" });
    expect(r).toMatchObject({ form: "gable", slope: "6:12", lengths: { ridge: `42'-0"`, eave: `84'-0"` } });
    // 42 x 30'-8" seen from above; sqrt(1.25) more along a slope of 6:12.
    expect(parseFloat(r.surface.replace(",", ""))).toBeCloseTo(42 * (30 + 2 / 3) * Math.sqrt(1.25), 0);
    expect(r.topAboveFloor).toBe(`15'-7 1/8"`);
    expect(r.notes[0]).toContain("plate");
    expect(r.notes[0]).not.toContain("rise");
    expect(s.doc.entities.filter((e) => e.kind === "text" && e.text === "6:12")).toHaveLength(2);
    // Clear of the plan.
    expect(r.bbox.minX).toBeGreaterThan(40 * FT);
  });

  test("called again it changes the one that is there, in its place and in one undo step", () => {
    const s = house();
    const first = run(s, "draw.roof", { rise: 8, extras: [{ name: "PORCH", from: [16 * FT, -6 * FT], to: [24 * FT, 0] }] });
    run(s, "move", { ids: first.created, by: [1000, 2000] });
    const at = roofOf(s).points[0];
    const again = run(s, "draw.roof", { plate: "9 ft" });
    expect(again).toMatchObject({ replaced: true, slope: "8:12", group: first.group });
    expect(roofsOf(s.doc)).toHaveLength(1);
    expect(roofOf(s).points[0].x).toBeCloseTo(at.x, 6);
    expect(roofsOf(s.doc)[0].spec.extras).toHaveLength(1);
    run(s, "undo");
    expect(roofsOf(s.doc)[0].spec.plate).not.toBeCloseTo(9 * FT, 0);
    expect(run(s, "draw.roof", { extras: [] }).lengths.valley).toBeUndefined();
  });

  test("a shed over a porch ends under the edge of the main roof", () => {
    const s = house();
    run(s, "draw.roof", { extras: [{ from: [10 * FT, -8 * FT], to: [30 * FT, 0], form: "shed", rise: 2 }] });
    const spec = roofsOf(s.doc)[0].spec;
    expect(spec.extras![0].form).toBe("shed");
    expect(s.doc.entities.some((e) => e.kind === "text" && e.text === "2:12")).toBe(true);
  });

  test("check tells when the walls have moved, and only for the building below", () => {
    const s = house();
    run(s, "draw.roof");
    const told = () => run(s, "check").problems.filter((p: any) => p.type === "roof").length;
    expect(told()).toBe(0);
    const far = 100 * FT;
    ([[0, 0], [20, 0], [20, 20], [0, 20]] as const).forEach((p, i, c) => run(s, "draw.wall", { from: [far + p[0] * FT, p[1] * FT], to: [far + c[(i + 1) % 4][0] * FT, c[(i + 1) % 4][1] * FT], thickness: 150 }));
    expect(told()).toBe(0);
    run(s, "move", { ids: ["w1"], by: [2 * FT, 0] });
    run(s, "delete", { ids: ["w0", "w2"] });
    run(s, "draw.wall", { from: [0.25 * FT, 0.25 * FT], to: [41.75 * FT, 0.25 * FT], thickness: FT / 2 });
    run(s, "draw.wall", { from: [41.75 * FT, 27.75 * FT], to: [0.25 * FT, 27.75 * FT], thickness: FT / 2 });
    expect(told()).toBe(1);
  });

  test("survives .tcad and DXF, and damaged settings leave the lines", () => {
    const s = house();
    run(s, "draw.roof", { form: "hip", at: "plan" });
    const spec = roofsOf(s.doc)[0].spec;
    const load = (t: string) => (parseDocument(t) as any).doc as CadDocument;
    expect(roofsOf(load(serializeDocument(s.doc)))[0].spec).toEqual(spec);
    const back = new Session(importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc);
    expect(roofsOf(back.doc)[0]).toMatchObject({ spec: { form: "hip", walls: true }, by: { x: 0, y: 0 } });
    expect(run(back, "draw.roof", { form: "gable" }).replaced).toBe(true);
    const broken = JSON.parse(serializeDocument(s.doc));
    broken.document.entities.find((e: any) => e.roof).roof.rings = "x";
    const doc = load(JSON.stringify(broken));
    expect(roofsOf(doc)).toEqual([]);
    expect(doc.entities).toHaveLength(s.doc.entities.length);
  });

  test("says what it can't do", () => {
    const s = new Session(newDocument());
    const bad = (args: object) => expect(() => run(s, "draw.roof", args));
    bad({}).toThrow(/three walls/);
    bad({ outline: [[0, 0], [5000, 0], [6000, 4000], [0, 4000]] }).toThrow(/slanted/);
    bad({ outline: [[0, 0], [5000, 0], [5000, 4000], [0, 4000]], rise: 6, degrees: 30 }).toThrow(/either/);
    bad({ outline: [[0, 0], [5000, 0], [5000, 4000], [0, 4000]], extras: [{ from: [0, 0], to: [10, 10] }] }).toThrow(/100 mm/);
    run(s, "draw.roof", { outline: [[0, 0], [5000, 0], [5000, 4000], [0, 4000]], degrees: 30 });
    expect(run(s, "draw.roof", { eave: 500 }).replaced).toBe(true);
    expect(run(s, "check").problems).toEqual([]);
  });
});

describe("in the app", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  const agent = (name: string, args: object = {}) => runAgentTool(name, args, host) as Promise<any>;
  beforeEach(() => S().load(openDoc()));

  test("the agent's draw_roof needs no numbers and is one undo step", async () => {
    await agent("new_drawing", { type: "building", units: "mm" });
    await expect(agent("draw_roof")).rejects.toThrow(/no building/);
    await agent("add_rooms", { thickness: 150, rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }] });
    const depth = S().undoStack.length;
    const made = await agent("draw_roof");
    expect(made).toMatchObject({ name: "roof plan", slope: "30°" });
    expect(made.tellUser).toContain("usual sizes");
    expect(S().undoStack.length).toBe(depth + 1);
  });

  test("selected level rectangles are porches", () => {
    const layerId = S().doc.activeLayerId;
    S().commit({ label: "x", ops: [
      { op: "add", index: 0, entity: { id: "r", layerId, kind: "rect", center: { x: 0, y: 0 }, width: 2000, height: 1000, rotation: Math.PI / 2, cornerRadius: 0 } },
      { op: "add", index: 1, entity: { id: "t", layerId, kind: "rect", center: { x: 0, y: 0 }, width: 2000, height: 1000, rotation: 0.3, cornerRadius: 0 } },
    ] });
    expect(selectedRects(S().doc, new Set(["r", "t"]))).toEqual([{ minX: -500, minY: -1000, maxX: 500, maxY: 1000 }]);
  });

  test("shed roof over the main house slopes continuously from its high side and round-trips", () => {
    const pLeft = partsOver(box, "shed", look, undefined, "left");
    expect(roofFaces(pLeft)).toHaveLength(1);
    expect(roofAt(pLeft, { x: 0, y: 4000 })!.z).toBeGreaterThan(roofAt(pLeft, { x: 12000, y: 4000 })!.z);
    const pTop = partsOver(ell, "shed", look, undefined, "top");
    expect(roofFaces(pTop)).toHaveLength(1);
    expect(roofAt(pTop, { x: 2000, y: 9000 })!.z).toBeGreaterThan(roofAt(pTop, { x: 2000, y: 1000 })!.z);

    const s = new Session(newDocument());
    expect(execute(s, "draw.roof", { outline: [[0, 0], [8000, 0], [8000, 5000], [0, 5000]], form: "shed", high: "left", degrees: 15 }).ok).toBe(true);
    const stored = roofsOf(s.doc);
    expect(stored).toHaveLength(1);
    expect(stored[0].spec).toMatchObject({ form: "shed", high: "left" });
    const chk = execute(s, "check");
    expect(chk.ok && (chk.data as { problems: unknown[] }).problems).toEqual([]);
  });
});
