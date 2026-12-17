// Regression tests: angular dimension quadrants, enclosing tangent circles, NURBS weights / tiny bulges,
// DXF dimension XDATA validation, wall opening ids, stale inline-text commits and door placement on a locked active layer.
import { beforeEach, describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { entityOk } from "../src/io/nativeJson";
import { tangentTangentRadius } from "../src/kernel/construct";
import { STANDARDS, dimGeometry } from "../src/kernel/dimensions";
import { primsOf, splinePrim } from "../src/kernel/prims";
import type { Entity } from "../src/kernel/types";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { methodDef } from "../src/tools/defs";
import { EDIT_TOOLS } from "../src/tools/editTools";
import { DrawTool, type ToolContext } from "../src/tools/runtime";
import { dist } from "../src/kernel/vec";

const S = () => useDocumentStore.getState();
const L = "layer-1";
const deg = (d: number) => (d * Math.PI) / 180;

describe("angular dimension quadrants", () => {
  const dim = (a: number) =>
    ({
      id: "d", layerId: L, kind: "dimension", dimType: "angular",
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 100 * Math.cos(deg(120)), y: 100 * Math.sin(deg(120)) }],
      refs: [null, null, null, null],
      linePoint: { x: 50 * Math.cos(deg(a)), y: 50 * Math.sin(deg(a)) },
    }) as Extract<Entity, { kind: "dimension" }>;
  for (const [a, expected] of [[60, 120], [150, 60], [240, 120], [330, 60]] as const)
    test(`linePoint at ${a}° measures ${expected}°`, () => {
      const g = dimGeometry(dim(a), 1, STANDARDS.ANSI, "mm");
      expect(g.arcs.length).toBe(1);
      expect((g.value * 180) / Math.PI).toBeCloseTo(expected, 6);
    });
});

describe("tangentTangentRadius enclosing circles", () => {
  const p1 = { t: "arc", c: { x: 0, y: 0 }, r: 5, start: 0, sweep: 2 * Math.PI } as const;
  const p2 = { t: "arc", c: { x: 30, y: 0 }, r: 5, start: 0, sweep: 2 * Math.PI } as const;
  for (const r of [10, 12, 25])
    test(`radius ${r}: every tangent point lies on both circles`, () => {
      const cs = tangentTangentRadius(p1, p2, r);
      expect(cs.length).toBeGreaterThan(0);
      for (const c of cs) {
        expect(Math.abs(dist(c.t1, c.center) - r)).toBeLessThan(1e-9);
        expect(Math.abs(dist(c.t1, p1.c) - p1.r)).toBeLessThan(1e-9);
        expect(Math.abs(dist(c.t2, c.center) - r)).toBeLessThan(1e-9);
        expect(Math.abs(dist(c.t2, p2.c) - p2.r)).toBeLessThan(1e-9);
      }
    });
});

describe("tangentTangentRadius circle + line", () => {
  test("enclosing radius 12 around a radius-5 circle", () => {
    const p1 = { t: "arc", c: { x: 0, y: 0 }, r: 5, start: 0, sweep: 2 * Math.PI } as const;
    const cs = tangentTangentRadius(p1, { t: "seg", a: { x: -50, y: -5 }, b: { x: 50, y: -5 } }, 12);
    expect(cs.length).toBeGreaterThan(0);
    for (const c of cs) {
      expect(Math.abs(dist(c.t1, c.center) - 12)).toBeLessThan(1e-9);
      expect(Math.abs(dist(c.t1, p1.c) - 5)).toBeLessThan(1e-9);
    }
  });
});

describe("spline weights and tiny bulges", () => {
  test("a zero weight falls back to unit weights and stays finite", () => {
    const c = splinePrim({ mode: "bspline", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: -10 }, { x: 30, y: 0 }], weights: [1, 0, 1, 1] } as never)!;
    expect(c.pts.length).toBeGreaterThan(2);
    for (const p of c.pts) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });
  const poly = (b: number) => ({ id: "p", layerId: L, kind: "polyline", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], bulges: [b, 0] }) as Entity;
  test("bulge 1e-15 is a straight segment", () => {
    expect(primsOf(poly(1e-15)).map((p) => p.t)).toEqual(["seg"]);
  });
  test("bulge 1 stays an arc", () => {
    expect(primsOf(poly(1)).map((p) => p.t)).toEqual(["arc"]);
  });
});

describe("DXF dimension XDATA validation", () => {
  const base = () => {
    const doc = newDocument();
    doc.entities.push({
      id: "d", layerId: doc.layers[0].id, kind: "dimension", dimType: "angular",
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }],
      refs: [null, null, null, null], linePoint: { x: 50, y: 50 },
    } as Entity);
    return exportDxf(doc, {});
  };
  const dims = (t: string) => importDxf(t).doc.entities.filter((e) => e.kind === "dimension") as Extract<Entity, { kind: "dimension" }>[];
  test("valid export round-trips", () => {
    const d = dims(base());
    expect(d.length).toBe(1);
    expect(d[0].dimType).toBe("angular");
    expect(d[0].points.length).toBe(4);
  });
  const finite = (t: string) => dims(t).every((d) => [...d.points, d.linePoint].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  test("non-numeric pts are not imported as NaN", () => {
    expect(finite(base().replace(/pts=[^\r\n]*/, "pts=bad,nan"))).toBe(true);
  });
  test("non-numeric lp is not imported as NaN", () => {
    expect(finite(base().replace(/lp=[^\r\n]*/, "lp=x,y"))).toBe(true);
  });
  test("angular with only 2 points is not imported as a TemariCad dimension", () => {
    const t = base().replace(/pts=[^\r\n]*/, "pts=0,0;100,0");
    expect(dims(t).filter((d) => d.dimType === "angular" && d.points.length < 4).length).toBe(0);
  });
});

describe("wall openings in native JSON", () => {
  const wall = (o: object) => ({ id: "w", layerId: L, kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: 10, openings: [o] });
  const load = (o: object) => {
    const e = wall(o) as unknown as Entity;
    return entityOk(e) ? (e as { openings?: unknown[] }).openings : "rejected";
  };
  test("a valid opening survives", () => expect(load({ id: "o1", at: 40, width: 20, symbolId: "builtin:door-single" })?.length).toBe(1));
  test("missing id is dropped", () => expect(load({ at: 40, width: 20 })).toBeUndefined());
  test("id containing a colon is dropped", () => expect(load({ id: "a:b", at: 40, width: 20 })).toBeUndefined());
  test("non-string symbolId is dropped", () => expect(load({ id: "o1", at: 40, width: 20, symbolId: 5 })).toBeUndefined());
});

function toolCtx(): ToolContext {
  return {
    doc: () => S().doc, index: () => S().index, commit: (p) => S().commit(p), selection: () => S().selection,
    setSelection: (x) => S().setSelection(x), settings: () => useToolStore.getState().settings, tolerance: () => 0.5,
    newId: () => `n${Math.random().toString(36).slice(2)}`,
  };
}
const method = (tool: string, m: string) => EDIT_TOOLS.find((t) => t.id === tool)!.methods.find((x) => x.id === m)!;

describe("text tools ignore a stale inline editor after a reload", () => {
  const room = { id: "r", layerId: L, kind: "polyline", closed: true, points: [{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 50 }, { x: -50, y: 50 }] } as Entity;
  beforeEach(() => {
    const doc = newDocument();
    doc.entities.push(room);
    S().load(doc);
  });
  for (const [m, pts] of [["place", 1], ["room", 1], ["leader", 2]] as const)
    test(`${m}`, () => {
      const bctx = new DrawTool(methodDef("line", "single"), toolCtx()).buildCtx();
      let cb: ((t: string) => void) | undefined;
      const ctx = { ...bctx, openText: (_p: unknown, _i: string, done: (t: string) => void) => void (cb = done) };
      const points = [{ x: 0, y: 0 }, { x: 5, y: 5 }].slice(0, pts);
      method("text", m).edit!(points, ctx as never);
      expect(cb).toBeDefined();
      const fresh = newDocument();
      S().load(fresh);
      cb!("stale");
      expect(S().doc.entities.length).toBe(0);
    });
});

describe("door into a wall while the active layer is locked", () => {
  test("opening is added, but a plain symbol is still refused", () => {
    const doc = newDocument();
    doc.layers.push({ id: "walls", name: "walls", visible: true, locked: false, scale: 1 } as never);
    doc.entities.push({ id: "w", layerId: "walls", kind: "wall", a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 100, justify: "center" } as Entity);
    doc.layers[0].locked = true;
    S().load(doc);
    useToolStore.setState({ settings: { ...useToolStore.getState().settings, symbolId: "builtin:door-single" } });
    const bctx = new DrawTool(methodDef("line", "single"), toolCtx()).buildCtx();
    const p = { x: 1500, y: 0 };
    const patch = method("symbol", "place").edit!([p], bctx);
    expect(patch).not.toBeNull();
    expect(patch!.ops.some((o) => o.op === "replace")).toBe(true);
    expect(method("symbol", "place").edit!([{ x: 500, y: 5000 }], bctx)).toBeNull();
  });
});
