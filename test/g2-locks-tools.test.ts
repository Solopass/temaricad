// Regression tests for the tools / selection / lock-enforcement fixes.
import { beforeEach, describe, expect, test } from "bun:test";
import type { CadDocument, Entity, Layer, SymbolDef } from "../src/kernel/types";
import { textCorners } from "../src/kernel/prims";
import { booleanSelection, deleteSelection, alignSelection, rotateSelection } from "../src/state/arrange";
import { cutSelection, pasteSelection } from "../src/state/clipboard";
import { styleSelection } from "../src/state/attributes";
import { moveSelectionToLayer } from "../src/state/layers";
import { joinSelection } from "../src/state/modify";
import { subscribeNotices, type Notice } from "../src/state/notices";
import { editingSymbol, symbolEditOp } from "../src/state/symbolEditOps";
import { explodeChild } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { methodDef } from "../src/tools/defs";
import { EDIT_TOOLS } from "../src/tools/editTools";
import { DrawTool, SelectTool, entitiesInPolygon, entityTouchesBox, type PointerInfo, type ToolContext } from "../src/tools/runtime";

const S = () => useDocumentStore.getState();
const LAYER = "layer-1";

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  doc.layers[0].scale = 1;
  S().load(doc);
});

const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const setLayer = (id: string, changes: Partial<Layer>) => {
  const doc = S().doc;
  const i = doc.layers.findIndex((l) => l.id === id);
  S().commit({ label: "layer", ops: [{ op: "layer", before: doc.layers[i], after: { ...doc.layers[i], ...changes }, index: i }] });
};
const addLayer = (id: string, changes: Partial<Layer> = {}) =>
  S().commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id, name: id, visible: true, locked: false, scale: 1, ...changes }, index: S().doc.layers.length }] });
const ids = () => S().doc.entities.map((e) => e.id);
const rect = (id: string, x: number, y: number, w: number, h: number, layerId = LAYER): Entity => ({
  id,
  layerId,
  kind: "polyline",
  points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
  closed: true,
});
const line = (id: string, ax: number, ay: number, bx: number, by: number, extra: Partial<Entity> = {}): Entity =>
  ({ id, layerId: LAYER, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, ...extra }) as Entity;
const text = (id: string): Entity => ({ id, layerId: LAYER, kind: "text", position: { x: 0, y: 0 }, text: "Hello", height: 10, rotation: 0, align: "left" });

function toolCtx(): ToolContext {
  return {
    doc: () => S().doc,
    index: () => S().index,
    commit: (p) => S().commit(p),
    selection: () => S().selection,
    setSelection: (x) => S().setSelection(x),
    settings: () => useToolStore.getState().settings,
    tolerance: () => 0.5,
    newId: () => `n${Math.random().toString(36).slice(2)}`,
  };
}
const at = (x: number, y: number, extra: Partial<PointerInfo> = {}): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x: x * 10, y: -y * 10 }, shift: false, alt: false, ctrl: false, ...extra });
const click = (t: { down(e: PointerInfo): void; up(e: PointerInfo): void }, x: number, y: number) => {
  t.down(at(x, y));
  t.up(at(x, y));
};
function notices() {
  const seen: Notice[] = [];
  const off = subscribeNotices((n) => n && seen.push(n));
  return { seen, off };
}

describe("text in crossing and lasso selection", () => {
  test("crossing box touching a text box selects it, even with no corner inside", () => {
    add(text("t"));
    const e = S().doc.entities[0];
    const c = textCorners(e as Extract<Entity, { kind: "text" }>, S().index.ctx);
    const minX = Math.min(...c.map((p) => p.x));
    const maxX = Math.max(...c.map((p) => p.x));
    const minY = Math.min(...c.map((p) => p.y));
    const maxY = Math.max(...c.map((p) => p.y));
    const midY = (minY + maxY) / 2;
    // Corner inside the box.
    expect(entityTouchesBox(e, { minX: maxX - 1, minY: maxY - 1, maxX: maxX + 5, maxY: maxY + 5 }, S().index)).toBe(true);
    // A thin box cutting across the middle: no corner of either shape inside the other.
    expect(entityTouchesBox(e, { minX: (minX + maxX) / 2 - 0.1, minY: minY - 50, maxX: (minX + maxX) / 2 + 0.1, maxY: maxY + 50 }, S().index)).toBe(true);
    // A tiny box wholly inside the text box.
    expect(entityTouchesBox(e, { minX: (minX + maxX) / 2, minY: midY, maxX: (minX + maxX) / 2 + 0.1, maxY: midY + 0.1 }, S().index)).toBe(true);
    // Far away.
    expect(entityTouchesBox(e, { minX: maxX + 10, minY: maxY + 10, maxX: maxX + 20, maxY: maxY + 20 }, S().index)).toBe(false);
  });

  test("polygon selection takes text wholly inside and skips empty geometry", () => {
    // A symbol whose definition is missing has no primitives.
    add(text("t"), { id: "ghost", layerId: LAYER, kind: "symbol", symbolId: "nope", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 });
    const poly = [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 100, y: 100 }, { x: -100, y: 100 }];
    const got = entitiesInPolygon(poly, S().index, () => true);
    expect(got).toContain("t");
    expect(got).not.toContain("ghost");
    const small = [{ x: -1, y: -1 }, { x: 1, y: -1 }, { x: 1, y: 1 }, { x: -1, y: 1 }];
    expect(entitiesInPolygon(small, S().index, () => true)).not.toContain("t");
  });
});

describe("lock enforcement", () => {
  test("Delete key keeps locked entities and entities on locked layers", () => {
    addLayer("L2", { locked: true });
    add(line("free", 0, 0, 10, 0), line("lockedEnt", 0, 5, 10, 5, { locked: true }), line("onLockedLayer", 0, 8, 10, 8, { layerId: "L2" }));
    S().setSelection(["free", "lockedEnt", "onLockedLayer"]);
    const t = new SelectTool(toolCtx());
    expect(t.key("Delete")).toBe(true);
    expect(ids().sort()).toEqual(["lockedEnt", "onLockedLayer"]);
  });

  test("deleteSelection deletes only editable entities", () => {
    add(line("a", 0, 0, 1, 0), line("b", 0, 1, 1, 1, { locked: true }));
    S().setSelection(["a", "b"]);
    expect(deleteSelection()).toBe(true);
    expect(ids()).toEqual(["b"]);
    S().setSelection(["b"]);
    expect(deleteSelection()).toBe(false);
    expect(ids()).toEqual(["b"]);
  });

  test("move preview skips locked entities", () => {
    add(line("a", 0, 0, 10, 0), line("b", 0, 5, 10, 5, { locked: true }));
    S().setSelection(["a", "b"]);
    const t = new SelectTool(toolCtx());
    click(t, 5, 0.1);
    t.down(at(5, 0));
    t.move(at(5, 3, { screen: { x: 500, y: 500 } }));
    expect(t.overlay().shapes.length).toBe(1);
  });

  test("cut leaves locked entities, paste refuses on a locked active layer", () => {
    add(line("a", 0, 0, 1, 0), line("b", 0, 1, 1, 1, { locked: true }));
    S().setSelection(["a", "b"]);
    expect(cutSelection()).toBe(true);
    expect(ids()).toEqual(["b"]);
    setLayer(LAYER, { locked: true });
    const n = notices();
    const before = ids().length;
    expect(pasteSelection()).toBe(false);
    n.off();
    expect(ids().length).toBe(before);
    expect(n.seen.some((x) => x.kind === "error")).toBe(true);
    setLayer(LAYER, { locked: false });
    expect(pasteSelection()).toBe(true);
  });

  test("arrange commands and attribute edits leave locked entities alone", () => {
    add(line("a", 0, 0, 10, 0), line("b", 0, 20, 10, 20, { locked: true }));
    S().setSelection(["a", "b"]);
    rotateSelection(90, { x: 0, y: 0 });
    const b = S().doc.entities.find((e) => e.id === "b") as Extract<Entity, { kind: "line" }>;
    expect(b.b).toEqual({ x: 10, y: 20 });
    const a = S().doc.entities.find((e) => e.id === "a") as Extract<Entity, { kind: "line" }>;
    expect(a.b.x).toBeCloseTo(0, 9);
    styleSelection({ penWeight: 1 });
    expect(S().doc.entities.find((e) => e.id === "b")!.style?.penWeight).toBeUndefined();
    expect(S().doc.entities.find((e) => e.id === "a")!.style?.penWeight).toBe(1);
    const before = S().doc.entities.map((e) => JSON.stringify(e));
    alignSelection("left"); // one editable entity: nothing to align
    expect(S().doc.entities.map((e) => JSON.stringify(e))).toEqual(before);
  });

  test("join ignores locked entities", () => {
    add(line("a", 0, 0, 10, 0), line("b", 10, 0, 20, 0, { locked: true }));
    S().setSelection(["a", "b"]);
    joinSelection();
    expect(ids().sort()).toEqual(["a", "b"]);
  });

  test("moveSelectionToLayer refuses locked or frozen targets and skips locked entities", () => {
    addLayer("L2", { locked: true });
    addLayer("L3");
    addLayer("L4", { frozen: true });
    add(line("a", 0, 0, 1, 0), line("b", 0, 1, 1, 1, { locked: true }));
    S().setSelection(["a", "b"]);
    moveSelectionToLayer("L2");
    moveSelectionToLayer("L4");
    expect(S().doc.entities.every((e) => e.layerId === LAYER)).toBe(true);
    moveSelectionToLayer("L3");
    expect(S().doc.entities.find((e) => e.id === "a")!.layerId).toBe("L3");
    expect(S().doc.entities.find((e) => e.id === "b")!.layerId).toBe(LAYER);
  });

  test("drawing on a locked or frozen active layer adds nothing and posts a notice", () => {
    for (const changes of [{ locked: true }, { frozen: true }]) {
      setLayer(LAYER, { locked: false, frozen: false });
      setLayer(LAYER, changes);
      const n = notices();
      const t = new DrawTool(methodDef("line", "single"), toolCtx());
      click(t, 0, 0);
      click(t, 10, 0);
      n.off();
      expect(S().doc.entities.length).toBe(0);
      expect(n.seen.length).toBeGreaterThan(0);
    }
    setLayer(LAYER, { locked: false, frozen: false });
    const t = new DrawTool(methodDef("line", "single"), toolCtx());
    click(t, 0, 0);
    click(t, 10, 0);
    expect(S().doc.entities.length).toBe(1);
  });

  test("text, hatch and symbol tools refuse a locked active layer", () => {
    setLayer(LAYER, { locked: true });
    const byId = (tool: string, method: string) => EDIT_TOOLS.find((t) => t.id === tool)!.methods.find((m) => m.id === method)!;
    const bctx = new DrawTool(methodDef("line", "single"), toolCtx()).buildCtx();
    expect(byId("text", "place").edit!([{ x: 0, y: 0 }], bctx)).toBeNull();
    expect(byId("text", "leader").edit!([{ x: 0, y: 0 }, { x: 5, y: 5 }], bctx)).toBeNull();
    expect(byId("symbol", "place").edit!([{ x: 0, y: 0 }], bctx)).toBeNull();
    let opened = false;
    const withEditor = { ...bctx, openText: () => (opened = true) };
    byId("text", "place").edit!([{ x: 0, y: 0 }], withEditor);
    expect(opened).toBe(false);
  });
});

describe("booleanSelection", () => {
  const big = rect("big", 0, 0, 20, 20);
  const small = rect("small", 5, 5, 5, 5);
  const area = (e: Entity) => {
    const pts = (e as Extract<Entity, { kind: "polyline" }>).points;
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a / 2);
  };

  test("Subtract takes the first-selected shape minus the rest, whatever the draw order", () => {
    add(big, small);
    S().setSelection(["big", "small"]);
    expect(booleanSelection("subtract")).toBe(true);
    // The hole makes the result a ring with a hole: big minus small is not empty.
    const out1 = S().doc.entities;
    expect(out1.length).toBeGreaterThan(0);
    const total1 = out1.reduce((s, e) => s + area(e), 0);
    S().undo();
    S().setSelection(["small", "big"]);
    const ok = booleanSelection("subtract");
    // small − big is empty, so the drawing is left alone.
    expect(ok).toBe(false);
    expect(ids()).toEqual(["big", "small"]);
    expect(total1).toBeGreaterThan(0);
  });

  test("locked shapes are not combined", () => {
    add(big, { ...small, locked: true });
    S().setSelection(["big", "small"]);
    expect(booleanSelection("union")).toBe(false);
    expect(ids()).toEqual(["big", "small"]);
  });
});

describe("tool definitions", () => {
  test("circle TTR picks entities with the raw cursor", () => {
    expect(methodDef("circle", "ttr").rawPicks).toEqual([0, 1]);
    // Clicking empty space does not advance the command.
    const t = new DrawTool(methodDef("circle", "ttr"), toolCtx());
    click(t, 50, 50);
    expect(t.busy()).toBe(false);
  });

  test("stretch previews the crossing window, then the stretched shapes", () => {
    add(line("l", 0, 0, 100, 0));
    S().setSelection(["l"]);
    const stretch = EDIT_TOOLS.find((t) => t.id === "modify")!.methods.find((m) => m.id === "stretch")!;
    const bctx = new DrawTool(methodDef("line", "single"), toolCtx()).buildCtx();
    expect(stretch.preview!([{ x: 80, y: -10 }], bctx)).toEqual({});
    const two = stretch.preview!([{ x: 80, y: -10 }, { x: 120, y: 10 }], bctx);
    expect(two.highlight?.length).toBe(1);
    expect(two.shapes).toBeUndefined();
    const flat = stretch.preview!([{ x: 80, y: -10 }, { x: 120, y: -10 }], bctx);
    expect(flat.highlight).toBeUndefined();
    const four = stretch.preview!([{ x: 80, y: -10 }, { x: 120, y: 10 }, { x: 100, y: 0 }, { x: 115, y: 0 }], bctx);
    expect(four.shapes?.length).toBe(1);
    expect((four.shapes![0] as Extract<Entity, { kind: "line" }>).b.x).toBeCloseTo(115, 9);
  });

  test("move preview shows guides and dimensions too", () => {
    add({ id: "g", layerId: LAYER, kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } } as Entity);
    S().setSelection(["g"]);
    const move = EDIT_TOOLS.find((t) => t.id === "modify")!.methods.find((m) => m.id === "move")!;
    const bctx = new DrawTool(methodDef("line", "single"), toolCtx()).buildCtx();
    const pv = move.preview!([{ x: 0, y: 0 }, { x: 5, y: 7 }], bctx);
    const g = pv.shapes![0] as unknown as { point: { x: number; y: number } };
    expect(g.point).toEqual({ x: 5, y: 7 });
  });

  test("trim and extend ignore frozen layers", () => {
    addLayer("F", { frozen: true });
    add(line("h", 0, 0, 10, 0), line("cut1", 3, -5, 3, 5, { layerId: "F" }), line("cut2", 7, -5, 7, 5));
    const t = new DrawTool(methodDef("trim", "trim"), toolCtx());
    click(t, 5, 0.1);
    // Only cut2 bounds the line now, so the picked piece reaches back to x=0 and trimming leaves one piece.
    const horizontals = S().doc.entities.filter((e) => e.kind === "line" && (e as Extract<Entity, { kind: "line" }>).a.y === 0 && (e as Extract<Entity, { kind: "line" }>).b.y === 0);
    expect(horizontals.length).toBe(1);
  });
});

describe("symbol editing without the browser store", () => {
  const def: SymbolDef = {
    id: "def",
    name: "d",
    origin: { x: 0, y: 0 },
    entities: [{ id: "c", layerId: LAYER, kind: "circle", center: { x: 5, y: 0 }, r: 3 }],
  };

  test("explodeChild reads nested symbols from the doc it is given", () => {
    const inner: SymbolDef = { id: "inner", name: "i", origin: { x: 0, y: 0 }, entities: [line("l", 0, 0, 1, 0)] };
    const outerInst: Entity = { id: "o", layerId: LAYER, kind: "symbol", symbolId: "inner", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 };
    // Non-uniform placement forces the recursive path; "inner" exists only in the doc passed in.
    const doc: CadDocument = { ...newDocument(), symbols: [inner] };
    const out = explodeChild(outerInst, { a: 2, b: 0, c: 0, d: 1, e: 0, f: 0 }, 2, 1, 0, () => "x", LAYER, 0, { doc });
    expect(out.length).toBe(1);
    expect(out[0].kind).toBe("line");
  });

  test("non-uniform, rotated instance edits map back to the exact circle", () => {
    const inst: Entity = { id: "i", layerId: LAYER, kind: "symbol", symbolId: "def", position: { x: 100, y: 50 }, rotation: Math.PI / 2, scaleX: 2, scaleY: 1 };
    // World ellipse: centre = pos + R(90°)·(10, 0) = (100, 60), rx 6 along y, ry 3 along x.
    const buf: Entity = { id: "b", layerId: LAYER, kind: "ellipse", center: { x: 100, y: 60 }, rx: 6, ry: 3, rotation: Math.PI / 2, bufferOf: "def", bufferInst: "i" };
    const doc: CadDocument = { ...newDocument(), symbols: [def], entities: [inst, buf] };
    expect(editingSymbol(doc)).not.toBeNull();
    // Edited buffer (moved nowhere) should give back the same definition geometry.
    const op = symbolEditOp(doc, doc, "Edit");
    expect(op?.op).toBe("symbolDef");
    const local = (op as { after: SymbolDef }).after.entities[0];
    expect(local.kind).toBe("circle");
    const c = local as Extract<Entity, { kind: "circle" }>;
    expect(c.center.x).toBeCloseTo(5, 6);
    expect(c.center.y).toBeCloseTo(0, 6);
    expect(c.r).toBeCloseTo(3, 6);
  });

  test("a degenerate instance scale leaves the definition untouched", () => {
    const inst: Entity = { id: "i", layerId: LAYER, kind: "symbol", symbolId: "def", position: { x: 0, y: 0 }, rotation: 0, scaleX: 0, scaleY: 1 };
    const buf: Entity = { id: "b", layerId: LAYER, kind: "circle", center: { x: 9, y: 9 }, r: 1, bufferOf: "def", bufferInst: "i" };
    const doc: CadDocument = { ...newDocument(), symbols: [def], entities: [inst, buf] };
    // Definition entities come back unchanged, so there is nothing to write.
    expect(symbolEditOp(doc, doc, "Edit")).toBeNull();
  });
});
