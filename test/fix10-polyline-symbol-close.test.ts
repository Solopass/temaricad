import { beforeEach, describe, expect, test } from "bun:test";
import { type Entity, EntityIndex, type Prim, splinePrim } from "../src/kernel";
import { entityBBox, primsOf } from "../src/kernel/prims";
import { toPath } from "../src/kernel/path";
import { intersectPrims } from "../src/kernel/intersections";
import { methodDef } from "../src/tools/defs";
import { DrawTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";

const S = () => useDocumentStore.getState();
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("2-vertex closed bulged polyline", () => {
  const pl = (bulges?: number[]) => ({ id: "p", layerId: "layer-1", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], closed: true, bulges }) as Entity;
  test("bulges [1,1] give two semicircles (primsOf and toPath)", () => {
    const prims = primsOf(pl([1, 1]));
    expect(prims.length).toBe(2);
    expect(prims.every((p) => p.t === "arc" && Math.abs(p.sweep - Math.PI) < 1e-9)).toBe(true);
    const path = toPath(pl([1, 1]));
    expect(path?.segs.length).toBe(2);
    expect(path?.closed).toBe(true);
  });
  test("zero bulges keep a single segment", () => {
    expect(primsOf(pl()).length).toBe(1);
    expect(toPath(pl())?.segs.length).toBe(1);
  });
});

describe("symbol text in bbox and distance", () => {
  test("text-only symbol has a bbox and is hit-testable", () => {
    S().commit({
      label: "sym",
      ops: [{ op: "symbolDef", before: null, after: { id: "tx", name: "Tx", origin: { x: 0, y: 0 }, entities: [{ id: "t", layerId: "", kind: "text", position: { x: 0, y: 0 }, text: "Hello", height: 10, rotation: 0, align: "left" } as Entity] }, index: 0 }],
    });
    add({ id: "i", layerId: "layer-1", kind: "symbol", symbolId: "tx", position: { x: 100, y: 100 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    const e = S().doc.entities.find((x) => x.id === "i")!;
    const ctx = S().index.ctx!;
    const b = entityBBox(e, ctx);
    expect(b).not.toBeNull();
    expect(b!.maxX).toBeGreaterThan(100);
    const idx = new EntityIndex(S().doc.entities, ctx);
    expect(idx.distanceTo(e, { x: 102, y: 103 })).toBe(0);
    expect(idx.distanceTo(e, { x: 100, y: 1000 })).toBeGreaterThan(100);
  });
  test("builtin:switch bbox covers its S label", () => {
    add({ id: "sw", layerId: "layer-1", kind: "symbol", symbolId: "builtin:switch", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    const e = S().doc.entities.find((x) => x.id === "sw")!;
    const ctx = S().index.ctx!;
    const b = entityBBox(e, ctx)!;
    expect(b.maxY).toBeGreaterThan(130);
    const idx = new EntityIndex(S().doc.entities, ctx);
    expect(idx.distanceTo(e, { x: 0, y: 135 })).toBe(0);
  });
});

describe("lineCurve zero-length", () => {
  test("zero-length segment against a spline yields no hits", () => {
    const spline = splinePrim([{ x: 0, y: 0 }, { x: 2, y: 3 }, { x: 4, y: -1 }, { x: 6, y: 2 }], "interpolated", false)!;
    const seg: Prim = { t: "seg", a: { x: 3, y: 0 }, b: { x: 3, y: 0 } };
    expect(intersectPrims(seg, spline)).toEqual([]);
    expect(intersectPrims(spline, seg)).toEqual([]);
  });
});

describe("tool settings persistence", () => {
  test("matchPen defaults on and survives a reload", async () => {
    expect(useToolStore.getState().settings.matchPen).toBe(true);
    const store: Record<string, string> = {};
    (globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => (store[k] = v) };
    useToolStore.getState().setSetting("matchPen", false);
    expect(JSON.parse(store["temaricad.tools.v1"]).settings.matchPen).toBe(false);
    const mod = await import(`../src/state/useToolStore?reload=${Math.random()}`);
    expect(mod.useToolStore.getState().settings.matchPen).toBe(false);
    delete (globalThis as any).localStorage;
  });
});

describe("C key gating", () => {
  const ctx = (): ToolContext => ({
    doc: () => S().doc,
    index: () => S().index,
    commit: (p) => S().commit(p),
    selection: () => S().selection,
    setSelection: (x) => S().setSelection(x),
    settings: () => useToolStore.getState().settings,
    tolerance: () => 0.5,
    newId: () => `n${Math.random().toString(36).slice(2)}`,
  });
  const at = (x: number, y: number): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x, y }, shift: false, alt: false, ctrl: false });
  const three = (tool: string, m: string) => {
    const t = new DrawTool(methodDef(tool as never, m as never), ctx());
    for (const [x, y] of [[0, 0], [50, 0], [50, 50]]) {
      t.down(at(x, y));
      t.up(at(x, y));
    }
    return t;
  };
  test("Chain and Baseline dimensions cannot be closed", () => {
    expect(three("dimension", "chain").key("c")).toBe(false);
    expect(three("dimension", "baseline").key("C")).toBe(false);
  });
  test("continuous line and wall still close", () => {
    expect(three("line", "continuous").key("c")).toBe(true);
    expect(three("wall", "continuous").key("C")).toBe(true);
  });
});
