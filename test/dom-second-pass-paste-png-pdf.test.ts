// Second-pass audit: paste brings nested built-ins and keeps symbol names unique, PNG exports leave out
// padlocks, DXF merge does not shadow built-in symbol names, and PDF border/title-block pens are 0.4 mm.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom, type RecordedCtx } from "./dom/setup";

installDom();

const { drawEntities } = await import("../src/canvas/render");
const { plotPaper } = await import("../src/io/pdfPlotter");
const { BUILTIN_SYMBOLS } = await import("../src/kernel/builtinSymbols");
const { copySelection, pasteSelection } = await import("../src/state/clipboard");
const { useDialogStore } = await import("../src/state/dialogs");
const { mergeDxfPatch } = await import("../src/state/dxfMerge");
const { exportPngFile } = await import("../src/state/fileCommands");
const { makeLayout, useLayoutStore } = await import("../src/state/layouts");
const { layoutDisplayList } = await import("../src/io/layoutPlot");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { recordingContext } = await import("./dom/setup");
import type { Entity, SymbolDef } from "../src/kernel/types";

afterAll(uninstallDom);
const S = () => useDocumentStore.getState();
const W = window as unknown as Record<string, unknown>;
beforeAll(() => {
  delete W.__TAURI_INTERNALS__;
});
beforeEach(() => {
  const d = newDocument();
  d.units = "mm";
  S().load(d);
  useDialogStore.setState({ queue: [] });
});
afterEach(() => {
  useLayoutStore.getState().setActive(null);
});

const line = (id: string, layerId: string, extra: Partial<Entity> = {}) => ({ id, layerId, kind: "line", a: { x: 0, y: 0 }, b: { x: 500, y: 0 }, ...extra }) as Entity;
const NORTH = BUILTIN_SYMBOLS.find((b) => b.id === "builtin:north")!;

describe("PNG export leaves out padlocks", () => {
  const strokeRects = (calls: RecordedCtx["calls"]) => calls.filter(([n]) => n === "strokeRect").length;
  const capture = () => {
    const proto = (globalThis as unknown as { HTMLCanvasElement: { prototype: Record<string, unknown> } }).HTMLCanvasElement.prototype;
    const box: { calls: RecordedCtx["calls"] } = { calls: [] };
    proto.toBlob = function (this: HTMLCanvasElement, cb: (b: Blob) => void) {
      box.calls = (this.getContext("2d") as unknown as RecordedCtx).calls;
      cb(new Blob(["png"]));
    };
    URL.createObjectURL = () => "blob:x";
    return box;
  };
  const run = async (locked: boolean, layout: boolean) => {
    const box = capture();
    const d = newDocument();
    d.units = "mm";
    d.entities = [line("a", d.layers[0].id, locked ? { locked: true } : {})];
    if (layout) {
      const l = makeLayout(d, "L");
      d.layouts = [l];
      S().load(d);
      useLayoutStore.getState().setActive(l.id);
    } else S().load(d);
    await exportPngFile();
    return strokeRects(box.calls);
  };
  test("model space", async () => {
    expect(await run(true, false)).toBe(await run(false, false));
  });
  test("layout", async () => {
    expect(await run(true, true)).toBe(await run(false, true));
  });
  test("the canvas still draws the padlock when hideLocks is unset", () => {
    const d = newDocument();
    const dc = { cam: { cx: 0, cy: 0, zoom: 1, width: 800, height: 600 }, theme: {} as never, layers: new Map(d.layers.map((l) => [l.id, l])), symbols: {}, showWeights: false, dimStyle: {} as never, units: "mm" as const };
    const on = recordingContext();
    drawEntities(on as never, [line("a", d.layers[0].id, { locked: true })], dc as never);
    expect(strokeRects(on.calls)).toBe(1);
    const off = recordingContext();
    drawEntities(off as never, [line("a", d.layers[0].id, { locked: true })], { ...dc, hideLocks: true } as never);
    expect(strokeRects(off.calls)).toBe(0);
  });
});

describe("paste symbols", () => {
  const place = (symbolId: string) => {
    const e = { id: "inst", layerId: S().doc.activeLayerId, kind: "symbol", symbolId, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as unknown as Entity;
    S().commit({ label: "add", ops: [{ op: "add", entity: e, index: S().doc.entities.length }] });
    S().setSelection(["inst"]);
  };
  const def = (id: string, name: string, child?: string): SymbolDef => ({
    id,
    name,
    origin: { x: 0, y: 0 },
    entities: [line(`${id}-l`, ""), ...(child ? [{ id: `${id}-c`, layerId: "", kind: "symbol", symbolId: child, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as unknown as Entity] : [])],
  });

  test("a custom symbol nesting a built-in two levels down brings the built-in into the drawing", () => {
    const d = newDocument();
    // The source drawing has the outer and middle symbols; the built-in leaf it uses is the drawing's own copy.
    d.symbols = [NORTH, def("mid", "Mid", NORTH.id), def("outer", "Outer", "mid")];
    S().load(d);
    place("outer");
    expect(copySelection()).toBe(true);
    S().load(newDocument());
    expect(pasteSelection()).toBe(true);
    const ids = S().doc.symbols.map((s) => s.id);
    expect(ids).toContain("outer");
    expect(ids).toContain("mid");
    expect(ids).toContain(NORTH.id);
    // The built-in is the stock one, not a renamed duplicate.
    expect(S().doc.symbols.filter((s) => s.name.toLowerCase().startsWith("north arrow"))).toHaveLength(1);
  });

  test("pasting a built-in instance reuses it without a rename", () => {
    const d = newDocument();
    d.symbols = [NORTH];
    S().load(d);
    place(NORTH.id);
    copySelection();
    expect(pasteSelection()).toBe(true);
    expect(S().doc.symbols.map((s) => [s.id, s.name])).toEqual([[NORTH.id, NORTH.name]]);
  });

  test("a pasted symbol whose name the drawing already uses gets a (2) suffix", () => {
    const src = newDocument();
    src.symbols = [def("x1", "Chair")];
    S().load(src);
    place("x1");
    copySelection();
    const dst = newDocument();
    dst.symbols = [{ ...def("y1", "chair"), entities: [line("other", "", { b: { x: 9, y: 9 } })] }];
    S().load(dst);
    expect(pasteSelection()).toBe(true);
    expect(S().doc.symbols.map((s) => s.name)).toEqual(["chair", "Chair (2)"]);
  });

  test("a pasted symbol named like a built-in does not shadow it", () => {
    const src = newDocument();
    src.symbols = [def("n1", "north arrow")];
    S().load(src);
    place("n1");
    copySelection();
    S().load(newDocument());
    pasteSelection();
    expect(S().doc.symbols.map((s) => s.name)).toEqual(["north arrow (2)"]);
  });
});

describe("DXF merge and built-in names", () => {
  test("a block named like a built-in is renamed", () => {
    const doc = newDocument();
    const imp = newDocument();
    imp.symbols = [{ id: "B1", name: "NORTH ARROW", origin: { x: 0, y: 0 }, entities: [line("B1-l", imp.layers[0].id)] }];
    const { patch } = mergeDxfPatch(doc, imp, "p");
    const names = patch.ops.filter((o) => o.op === "symbolDef").map((o) => (o as { after: SymbolDef }).after.name);
    expect(names).toEqual(["NORTH ARROW (2)"]);
  });
});

describe("PDF sheet border and title block pens", () => {
  test("are 0.4 mm (1.134 pt), not 0.4 pt", () => {
    const doc = newDocument();
    doc.titleBlock = { title: "PLAN", drawnBy: "", date: "", scale: "", sheetNo: "1" };
    const layout = makeLayout(doc, "L");
    const dl = layoutDisplayList(doc, {}, layout);
    const pdf = plotPaper(dl, { w: 279.4, h: 215.9 }, { scale: 1, titleBlock: { w: 100, h: 30, lines: [[{ x: 0, y: 0 }, { x: 100, y: 0 }]], texts: [] } } as never).pdf;
    expect(pdf).not.toMatch(/(^|\s)0\.4 w/);
    expect(pdf.match(/1\.134 w 0 G 0 0 /)).toBeTruthy();
    expect(pdf).toContain("0 G\n0 g\n1.134 w");
  });
});
