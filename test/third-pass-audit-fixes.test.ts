import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { DimensionEntity, Entity, SymbolDef } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";
import { dimGeometry, STANDARDS } from "../src/kernel/dimensions";
import { moveHandle } from "../src/kernel/handles";
import { bulgeArc } from "../src/kernel/prims";
import { scaling } from "../src/kernel/transform";
import { explodeChild, importLibraryOps } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { SelectTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";

const S = () => useDocumentStore.getState();
const L = "layer-1";
const p = (x: number, y: number): Vec2 => ({ x, y });

const initialSettings = useToolStore.getState().settings;
afterAll(() => useToolStore.setState({ settings: initialSettings }));
beforeEach(() => {
  useToolStore.setState({ settings: { ...initialSettings, selectFilter: "all" } });
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("1. angular dimension extension lines", () => {
  const ang = (linePoint: Vec2): DimensionEntity =>
    ({ id: "d", layerId: L, kind: "dimension", dimType: "angular", points: [p(10, 0), p(20, 0), p(0, 10), p(0, 20)], refs: [null, null, null, null], linePoint }) as unknown as DimensionEntity;
  // Line 1 lies on y = 0 and line 2 on x = 0: every extension line must stay on one of those axes.
  const onAxis = ([a, b]: [Vec2, Vec2]) => (Math.abs(a.y) < 1e-9 && Math.abs(b.y) < 1e-9) || (Math.abs(a.x) < 1e-9 && Math.abs(b.x) < 1e-9);
  for (const lp of [p(-30, 30), p(30, -30), p(30, 30), p(-30, -30)])
    test(`no diagonal extension lines with the arc through (${lp.x}, ${lp.y})`, () => {
      const g = dimGeometry(ang(lp), 1, STANDARDS.ISO, "mm");
      expect(g.value).toBeCloseTo(Math.PI / 2, 9);
      expect(g.lines.length).toBe(2);
      for (const l of g.lines) expect(onAxis(l as [Vec2, Vec2])).toBe(true);
    });
});

describe("2. explodeChild under a non-uniform scale keeps tags and groups", () => {
  const meta = { tags: ["t"], groups: ["g"], style: { color: "#f00" } };
  const cases: Entity[] = [
    { id: "c", layerId: L, kind: "circle", center: p(0, 0), r: 5, ...meta } as Entity,
    { id: "e", layerId: L, kind: "ellipse", center: p(0, 0), rx: 5, ry: 2, rotation: 0.3, ...meta } as Entity,
    { id: "a", layerId: L, kind: "arc", center: p(0, 0), r: 5, start: 0, end: 1, ...meta } as Entity,
    { id: "r", layerId: L, kind: "rect", center: p(0, 0), width: 4, height: 2, rotation: 0, cornerRadius: 0, ...meta } as Entity,
  ];
  for (const child of cases)
    test(child.kind, () => {
      const out = explodeChild(child, scaling(2, 1), 2, 1, 0, () => "n", L, 0, { doc: S().doc });
      expect(out.length).toBeGreaterThan(0);
      for (const e of out) {
        expect(e.tags).toEqual(["t"]);
        expect(e.groups).toEqual(["g"]);
        expect(e.style?.color).toBe("#f00");
      }
    });
});

describe("3. selection filter does not block editing what is already selected", () => {
  const at = (x: number, y: number): PointerInfo => ({ p: p(x, y), raw: p(x, y), screen: { x: x * 10, y: -y * 10 }, shift: false, alt: false, ctrl: false });
  const ctx = (): ToolContext => ({
    doc: () => S().doc,
    index: () => S().index,
    commit: (x) => S().commit(x),
    selection: () => S().selection,
    setSelection: (x) => S().setSelection(x),
    settings: () => useToolStore.getState().settings,
    tolerance: () => 0.5,
    newId: () => `n${Math.random().toString(36).slice(2)}`,
  });
  const circle = () => S().doc.entities.find((e) => e.id === "c") as Extract<Entity, { kind: "circle" }>;
  beforeEach(() => {
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "c", layerId: L, kind: "circle", center: p(0, 0), r: 5 } as Entity, index: 0 }] });
    S().setSelection(["c"]);
    useToolStore.setState({ settings: { ...useToolStore.getState().settings, selectFilter: "line" } });
  });
  test("arrow-key nudge moves a selected circle with the filter on lines", () => {
    new SelectTool(ctx()).key("ArrowRight");
    expect(circle().center.x).toBeCloseTo(useToolStore.getState().settings.gridSpacing, 9);
  });
  test("grip-dragging a selected circle's quadrant resizes it", () => {
    const t = new SelectTool(ctx());
    t.down(at(5, 0));
    t.move(at(8, 0));
    t.up(at(8, 0));
    expect(circle().r).toBeCloseTo(8, 9);
  });
  test("a click still picks only what the filter allows", () => {
    S().setSelection([]);
    const t = new SelectTool(ctx());
    t.down(at(5, 0));
    t.up(at(5, 0));
    expect(S().selection.size).toBe(0);
  });
});

describe("4. importLibraryOps", () => {
  const ln = (x: number): Entity => ({ id: `l${x}`, layerId: L, kind: "line", a: p(0, 0), b: p(x, 0) }) as Entity;
  const inst = (symbolId: string): Entity => ({ id: `i-${symbolId}`, layerId: L, kind: "symbol", symbolId, position: p(0, 0), rotation: 0, scaleX: 1, scaleY: 1 }) as Entity;
  const sym = (id: string, name: string, entities: Entity[]): SymbolDef => ({ id, name, origin: p(0, 0), entities });
  const lib = (symbols: SymbolDef[]) => JSON.stringify({ format: "tcsym", version: 1, symbols });
  const added = (ops: { op: string }[]) => ops.filter((o) => o.op === "symbolDef").map((o) => (o as unknown as { after: SymbolDef }).after);

  test("a cyclic library whose ids collide points at the imported symbols, not the drawing's", () => {
    const doc = { ...newDocument(), symbols: [sym("a", "Existing A", [ln(1)]), sym("b", "Existing B", [ln(2)])] };
    const defs = added(importLibraryOps(doc, lib([sym("a", "A", [inst("b"), ln(3)]), sym("b", "B", [inst("a"), ln(4)])])).ops);
    expect(defs.length).toBe(2);
    const ids = new Set(defs.map((d) => d.id));
    expect(ids.has("a") || ids.has("b")).toBe(false);
    for (const d of defs) {
      const ref = (d.entities.find((e) => e.kind === "symbol") as { symbolId: string }).symbolId;
      expect(ids.has(ref)).toBe(true);
    }
  });
  test("imported names that collide with the drawing's are made unique", () => {
    const doc = { ...newDocument(), symbols: [sym("x", "Chair", [ln(1)])] };
    const defs = added(importLibraryOps(doc, lib([sym("y", "chair", [ln(2)]), sym("z", "Chair (2)", [ln(3)])])).ops);
    expect(defs.map((d) => d.name)).toEqual(["chair (2)", "Chair (2) (2)"]);
  });
  test("an identical symbol is still reused rather than renamed", () => {
    const doc = { ...newDocument(), symbols: [sym("x", "Chair", [ln(1)])] };
    expect(importLibraryOps(doc, lib([sym("y", "Chair", [ln(1)])])).added).toBe(0);
  });
});

describe("5. moveHandle degenerate input", () => {
  const arc = { id: "a", layerId: L, kind: "arc", center: p(0, 0), r: 5, start: 1, end: 2 } as Entity;
  test("arc start/end dropped on the centre leave the arc unchanged", () => {
    expect(moveHandle(arc, "start", p(0, 0))).toBe(arc);
    expect(moveHandle(arc, "end", p(0, 0))).toBe(arc);
  });
  test("malformed corner:/quad: names do nothing", () => {
    const rect = { id: "r", layerId: L, kind: "rect", center: p(0, 0), width: 4, height: 2, rotation: 0, cornerRadius: 0 } as Entity;
    const ell = { id: "e", layerId: L, kind: "ellipse", center: p(0, 0), rx: 5, ry: 2, rotation: 0 } as Entity;
    for (const n of ["corner:foo", "corner:7", "corner:-1", "corner:1.5"]) expect(moveHandle(rect, n, p(9, 9))).toBe(rect);
    for (const n of ["quad:foo", "quad:4", "quad:0.5"]) expect(moveHandle(ell, n, p(9, 9))).toBe(ell);
  });
});

describe("6. bulgeArc", () => {
  for (const b of [1, -1])
    test(`bulge ${b} is an exact semicircle`, () => {
      const a = bulgeArc(p(0, 0), p(10, 0), b);
      expect(a.c.x).toBe(5);
      expect(a.c.y).toBe(0);
      expect(a.r).toBe(5);
      expect(a.sweep).toBeCloseTo(Math.PI, 12);
    });
  test("small and large bulges match the trig form", () => {
    for (const b of [0.25, -0.6, 3, -40]) {
      const a = bulgeArc(p(1, 2), p(7, -3), b);
      const th = 4 * Math.atan(b);
      const c = Math.hypot(6, -5);
      expect(a.r).toBeCloseTo(c / 2 / Math.abs(Math.sin(th / 2)), 9);
      expect(Math.hypot(a.c.x - 1, a.c.y - 2)).toBeCloseTo(a.r, 9);
      expect(Math.hypot(a.c.x - 7, a.c.y + 3)).toBeCloseTo(a.r, 9);
    }
  });
  test("a huge bulge stays finite", () => {
    const a = bulgeArc(p(0, 0), p(10, 0), 1e200);
    expect(Number.isFinite(a.c.y) && Number.isFinite(a.r)).toBe(true);
  });
});
