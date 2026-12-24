// Third-pass tool fixes: boundary filtering, closed curves, picks across zoom, locked hits, Match, title block.
import { interiorPoint } from "../src/kernel/regionOps";
import { applySolidView } from "../src/state/solidViewEdit";
import { beforeEach, describe, expect, test } from "bun:test";
import type { Entity } from "../src/kernel/types";
import { methodDef, type MethodDef } from "../src/tools/defs";
import { DrawTool, SelectTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";
import { matchFlags } from "../src/tools/editTools";
import { applyMatch } from "../src/state/match";
import { setTitleBlock } from "../src/state/titleBlockChange";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";

const S = () => useDocumentStore.getState();
const LAYER = "layer-1";
const line = (id: string, ax: number, ay: number, bx: number, by: number, extra: Partial<Entity> = {}): Entity =>
  ({ id, layerId: LAYER, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, ...extra }) as Entity;
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const at = (x: number, y: number): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x: x * 10, y: -y * 10 }, shift: false, alt: false, ctrl: false });
let tol = 0.5;
const ctx = (): ToolContext => ({
  doc: () => S().doc,
  index: () => S().index,
  commit: (p) => S().commit(p),
  selection: () => S().selection,
  setSelection: (x) => S().setSelection(x),
  settings: () => useToolStore.getState().settings,
  tolerance: () => tol,
  newId: () => `n${Math.random().toString(36).slice(2)}`,
});
const click = (t: DrawTool | SelectTool, x: number, y: number) => {
  t.down(at(x, y));
  t.up(at(x, y));
};
const square = (extra: Partial<Entity> = {}) => [line("s1", 0, 0, 10, 0, extra), line("s2", 10, 0, 10, 10, extra), line("s3", 10, 10, 0, 10, extra), line("s4", 0, 10, 0, 0, extra)];

beforeEach(() => {
  tol = 0.5;
  useToolStore.setState({ settings: { ...useToolStore.getState().settings, fill: "", offsetDistance: 0 } });
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("1. boundaries", () => {
  test("Room Tag and Boundary Hatch ignore symbol-edit buffer entities", () => {
    add(...square({ bufferOf: "sym", bufferInst: "inst" } as Partial<Entity>));
    const n = S().doc.entities.length;
    click(new DrawTool(methodDef("text", "room"), ctx()), 5, 5);
    click(new DrawTool(methodDef("hatch", "region"), ctx()), 5, 5);
    expect(S().doc.entities.length).toBe(n);
  });
  test("Hatch region ignores a guide boundary", () => {
    add(...square({ kind: "guide" } as unknown as Partial<Entity>));
    const n = S().doc.entities.length;
    click(new DrawTool(methodDef("hatch", "region"), ctx()), 5, 5);
    expect(S().doc.entities.length).toBe(n);
  });
  test("Trim ignores the hidden instance being edited as a cutter", () => {
    add(line("h", 0, 0, 10, 0), line("cut", 3, -5, 3, 5), line("inst", 7, -5, 7, 5), line("buf", 50, 50, 60, 50, { bufferOf: "sym", bufferInst: "inst" } as Partial<Entity>));
    click(new DrawTool(methodDef("trim", "trim"), ctx()), 5, 0.1);
    const hs = S().doc.entities.filter((e) => e.kind === "line" && e.a.y === 0 && e.b.y === 0);
    expect(hs.length).toBe(1);
  });
});

describe("2. closed curves", () => {
  test("closing a 2-point spline leaves it open", () => {
    const m: MethodDef = { ...methodDef("spline", "interpolated"), closes: true, min: 2 };
    const t = new DrawTool(m, ctx());
    click(t, 0, 0);
    click(t, 10, 0);
    click(t, 0, 0);
    const sp = S().doc.entities.find((e) => e.kind === "spline");
    expect(sp && sp.kind === "spline" && sp.closed).toBe(false);
  });
  test("a closed 3-point curve takes the active fill", () => {
    useToolStore.setState({ settings: { ...useToolStore.getState().settings, fill: "ansi31" } });
    const t = new DrawTool(methodDef("spline", "interpolated"), ctx());
    click(t, 0, 0);
    click(t, 10, 0);
    click(t, 10, 10);
    expect(t.key("C")).toBe(true);
    const sp = S().doc.entities.find((e) => e.kind === "spline")!;
    expect(sp.kind === "spline" && sp.closed).toBe(true);
    expect(sp.style?.fill).toBe("ansi31");
  });
});

describe("3. picks survive a zoom", () => {
  test("Offset still resolves the first pick after the tolerance shrinks", () => {
    useToolStore.setState({ settings: { ...useToolStore.getState().settings, offsetDistance: 2 } });
    add(line("l", 0, 0, 10, 0));
    const t = new DrawTool(methodDef("offset", "offset"), ctx());
    click(t, 5, 0.4);
    tol = 0.01; // zoomed in
    click(t, 5, 3);
    expect(S().doc.entities.length).toBe(2);
  });
});

describe("4. select vs locked", () => {
  test("an unlocked entity overlapping a locked one is selected", () => {
    add(line("locked", 0, 0, 10, 0, { locked: true }), line("free", 0, 0.2, 10, 0.2));
    const t = new SelectTool(ctx());
    click(t, 5, 0.05);
    expect(S().selection.has("free")).toBe(true);
  });
  test("a locked entity alone still gives the hint", () => {
    add(line("locked", 0, 0, 10, 0, { locked: true }));
    const t = new SelectTool(ctx());
    click(t, 5, 0.05);
    expect(t.prompt()).toContain("Locked");
  });
  test("a hidden symbol instance does not trigger the locked hint", () => {
    add(line("inst", 0, 0, 10, 0, { locked: true }), line("buf", 50, 50, 60, 50, { bufferOf: "sym", bufferInst: "inst" } as Partial<Entity>));
    const t = new SelectTool(ctx());
    click(t, 5, 0.05);
    expect(t.prompt()).not.toContain("Locked");
  });
});

describe("5. Match Properties", () => {
  const flags = { pen: false, color: true, dash: false, endings: false, fill: false, layer: false };
  test("applyMatch transfers colour", () => {
    const src = line("a", 0, 0, 1, 0, { style: { color: "#ff0000" } });
    const out = applyMatch(src, line("b", 0, 0, 1, 1), flags)!;
    expect(out.style?.color).toBe("#ff0000");
    expect(applyMatch(src, line("c", 0, 0, 1, 1), { ...flags, color: false })).toBeNull();
  });
  test("a locked source layer never receives the targets", () => {
    S().commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id: "B", name: "B", visible: true, locked: true, scale: 1 }, index: S().doc.layers.length }] });
    const src = line("a", 0, 0, 1, 0, { layerId: "B" });
    const bctx = { settings: useToolStore.getState().settings, doc: () => S().doc } as never;
    expect(matchFlags(bctx, src).layer).toBe(false);
    expect(matchFlags(bctx, line("x", 0, 0, 1, 0)).layer).toBe(true);
  });
});

describe("6a. leader callout", () => {
  test("text is placed from the active layer's scale at commit time", () => {
    S().commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id: "B", name: "B", visible: true, locked: false, scale: 10 }, index: S().doc.layers.length }] });
    let done: ((t: string) => void) | undefined;
    const c: ToolContext = { ...ctx(), openText: (_p, _i, cb) => void (done = cb) };
    const t = new DrawTool(methodDef("text", "leader"), c);
    click(t, 0, 0);
    click(t, 10, 0);
    t.key("Enter");
    S().commit({ label: "active", ops: [{ op: "activeLayer", before: S().doc.activeLayerId, after: "B" }] });
    done!("hi");
    const txt = S().doc.entities.find((e) => e.kind === "text")!;
    expect(txt.kind === "text" && txt.position.x).toBeCloseTo(10 + 15, 6);
  });
});

describe("6b. notes on a 3D view", () => {
  test("a callout and a dimension made with the mouse hold on to the part that was clicked", () => {
    S().load(newDocument());
    expect(applySolidView(null, { view: "iso-right", solids: [{ kind: "box", name: "top", x: 0, y: 0, z: 0, w: 600, d: 400, h: 100 }] }, { x: 0, y: 0 })).toBe(true);
    S().setSelection([]);
    const side = S().doc.entities.find((e) => e.kind === "polyline" && e.style?.fill && e.points.some((p) => p.x > 400))!;
    const on = side.kind === "polyline" ? interiorPoint(side.points) : { x: 0, y: 0 };
    const c: ToolContext = { ...ctx(), openText: (_p, _i, cb) => cb("OAK") };
    let t = new DrawTool(methodDef("text", "leader"), c);
    click(t, on.x, on.y);
    click(t, 900, 300);
    t.key("Enter");
    expect(S().doc.entities.at(-1)).toMatchObject({ kind: "text", text: "OAK", callout: { on: { part: "top" } } });
    t = new DrawTool(methodDef("dimension", "solid"), c);
    click(t, on.x, on.y);
    click(t, 520, -90);
    const depth = S().doc.entities.at(-1)!;
    expect(depth).toMatchObject({ kind: "dimension", solid: { along: "y", from: "top" } });
    expect(depth.kind === "dimension" && depth.real).toBeCloseTo(400, 6);
    t = new DrawTool(methodDef("dimension", "solid"), c);
    click(t, on.x, on.y);
    click(t, -200, -200);
    expect(S().doc.entities.at(-1)).toMatchObject({ kind: "dimension", solid: { along: "x", side: "bottom" } });
  });
});

describe("6. title block", () => {
  test("setTitleBlock with unchanged values pushes no undo step", () => {
    setTitleBlock({ title: "A", drawnBy: "", date: "", scale: "", sheetNo: "1" });
    const depth = S().undoStack.length;
    setTitleBlock({ title: "A", drawnBy: "", date: "", scale: "", sheetNo: "1" });
    expect(S().undoStack.length).toBe(depth);
  });
});
