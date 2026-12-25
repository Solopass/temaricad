// Sliding, pocket, bifold and garage doors, plain openings, and windows that keep their depth when they get wider.
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { primBBox, primsOf } from "../src/kernel/prims";
import { solveWalls } from "../src/kernel/wallSolver";
import type { WallEntity } from "../src/kernel/types";
import { schedulesOf } from "../src/state/openingSchedule";

const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const room = () => {
  const s = new Session({ ...newDocument(), units: "mm" } as any);
  run(s, "draw.wall", { id: "w", from: [0, 0], to: [8000, 0], thickness: 150 });
  return s;
};
const wall = (s: { doc: any }) => s.doc.entities.find((e: any) => e.kind === "wall") as WallEntity;
/** How far the symbol of the only opening reaches across the wall, both ways from its middle. */
function reach(s: Session) {
  const w = wall(s);
  const solved = solveWalls([w]).get(w.id)!;
  const symbols = new Map(s.doc.symbols.map((d) => [d.id, d]));
  const all = primsOf(w, { symbols, wallPrims: new Map([[w.id, { entity: w, ...solved }]]) } as any).slice(solved.prims.length);
  const boxes = all.map((p) => primBBox(p)!);
  return { from: Math.min(...boxes.map((b) => b.minY)), to: Math.max(...boxes.map((b) => b.maxY)), left: Math.min(...boxes.map((b) => b.minX)), right: Math.max(...boxes.map((b) => b.maxX)) };
}

describe("openings of all kinds", () => {
  test("a wide window is as thick as a narrow one", () => {
    for (const width of [600, 1800]) {
      const s = room();
      run(s, "opening.add", { wall: "w", symbol: "builtin:window", at: 4000, width });
      const r = reach(s);
      expect(r.to - r.from).toBeCloseTo(76, 3);
      expect(r.right - r.left).toBeCloseTo(width, 3);
    }
  });
  test("a swing door still sweeps as wide as it is", () => {
    const s = room();
    run(s, "opening.add", { wall: "w", symbol: "builtin:door-single", at: 4000, width: 800 });
    expect(reach(s).to).toBeCloseTo(800, 3);
  });
  test("the pocket of a pocket door is as long as the door", () => {
    const s = room();
    run(s, "opening.add", { wall: "w", symbol: "builtin:door-pocket", at: 4000, width: 800, hingeFlip: false });
    const r = reach(s);
    expect([r.left, r.right].map(Math.round)).toEqual([2800, 4400]);
    expect(r.to - r.from).toBeLessThan(150);
  });
  test("a sliding door stays in its wall", () => {
    const s = room();
    run(s, "opening.add", { wall: "w", symbol: "Door (sliding)", at: 4000, width: 3600 });
    const r = reach(s);
    expect(r.to - r.from).toBeCloseTo(76, 3);
  });
  test("an opening without a symbol needs a width", () => {
    const s = room();
    run(s, "opening.add", { wall: "w", at: 4000, width: "1.2 m" });
    expect(wall(s).openings).toMatchObject([{ at: 4000, width: 1200 }]);
    expect(wall(s).openings![0].symbolId).toBeUndefined();
    expect(execute(s, "opening.add", { wall: "w", at: 1000 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "opening.add", { wall: "w", at: 4100, width: 900 })).toMatchObject({ ok: false, error: { code: "no_result" } });
    expect(execute(s, "opening.add", { wall: "w", symbol: "Window", at: 1000, width: 900, scale: 1 }).ok).toBe(false);
  });
  test("the schedule names them, and they come back from the file and from DXF", () => {
    const s = room();
    run(s, "draw.wall", { id: "n", from: [8000, 5000], to: [0, 5000], thickness: 150 });
    run(s, "draw.wall", { id: "e", from: [8000, 0], to: [8000, 5000], thickness: 150 });
    run(s, "draw.wall", { id: "o", from: [0, 5000], to: [0, 0], thickness: 150 });
    run(s, "opening.add", { wall: "w", symbol: "builtin:door-sliding", at: 1500, width: 1800 });
    run(s, "opening.add", { wall: "w", symbol: "builtin:door-pocket", at: 5000, width: 800 });
    run(s, "opening.add", { wall: "n", symbol: "builtin:door-bifold", at: 1500, width: 1200 });
    run(s, "opening.add", { wall: "n", symbol: "builtin:door-garage", at: 5000, width: 2700 });
    run(s, "draw.schedule", { doorHeight: 2100 });
    const cells = schedulesOf(s.doc)[0].spec.rows.flat();
    for (const t of ["SLIDING", "POCKET", "BIFOLD", "OVERHEAD"]) expect(cells).toContain(t);
    const again = parseDocument(serializeDocument(s.doc)).doc;
    expect(again.symbols.find((d) => d.id === "builtin:door-sliding")?.opening).toEqual({ width: 1828.8, depth: "fixed" });
    const back = importDxf(exportDxf(s.doc, {}), {} as any);
    const doc = (back as any).doc ?? back;
    expect(doc.entities.filter((e: any) => e.kind === "wall").flatMap((w: WallEntity) => (w.openings ?? []).map((o) => o.symbolId)).sort()).toEqual(["builtin:door-bifold", "builtin:door-garage", "builtin:door-pocket", "builtin:door-sliding"]);
  });
});
