// Pass-3 audit regressions: nested symbol text colour, fillet trim when the pick sits over the
// tangency point, empty ids in .tcad files, multi-line DXF text tags on every line, and the
// Select tool / Match Properties skipping entities on hidden (frozen) layers.
import { beforeEach, describe, expect, test } from "bun:test";
import { fillet } from "../src/kernel/booleanOps";
import { symbolTexts } from "../src/kernel/prims";
import type { CadDocument, Entity, SymbolDef } from "../src/kernel/types";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { entityOk, parseDocument, serializeDocument } from "../src/io/nativeJson";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { methodDef } from "../src/tools/defs";
import { SelectTool, type ToolContext } from "../src/tools/runtime";

type Text = Extract<Entity, { kind: "text" }>;
type Sym = Extract<Entity, { kind: "symbol" }>;
const S = () => useDocumentStore.getState();
const L = "layer-1";
const txt = (id: string, text: string, extra: Partial<Text> = {}): Text => ({ id, layerId: "", kind: "text", position: { x: 0, y: 0 }, text, height: 3, rotation: 0, align: "left", ...extra });
const inst = (id: string, symbolId: string, extra: Partial<Sym> = {}): Sym => ({ id, layerId: L, kind: "symbol", symbolId, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, ...extra });
const line = (id: string, ax: number, ay: number, bx: number, by: number, layerId = L): Entity => ({ id, layerId, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } }) as Entity;

describe("1. symbolTexts carries nested symbol colour", () => {
  const defs = (): Record<string, SymbolDef> => ({
    inner: { id: "inner", name: "Inner", origin: { x: 0, y: 0 }, entities: [txt("t1", "plain"), txt("t2", "own", { style: { color: "#00ff00" } })] },
    outer: { id: "outer", name: "Outer", origin: { x: 0, y: 0 }, entities: [inst("n", "inner", { layerId: "", style: { color: "#0000ff" } }), txt("t3", "top")] },
    bare: { id: "bare", name: "Bare", origin: { x: 0, y: 0 }, entities: [inst("n2", "inner", { layerId: "" })] },
  });
  test("text in a coloured nested symbol takes that colour; explicit text colour wins", () => {
    const out = symbolTexts(inst("i", "outer", { style: { color: "#ff0000" } }), { symbols: defs() });
    const by = (s: string) => out.find((t) => t.text === s)!;
    expect(by("plain").style?.color).toBe("#0000ff");
    expect(by("own").style?.color).toBe("#00ff00");
    expect(by("top").style?.color).toBe("#ff0000");
    expect(out.every((t) => t.layerId === L)).toBe(true);
  });
  test("an uncoloured nested symbol inherits the outer instance colour", () => {
    const out = symbolTexts(inst("i", "bare", { style: { color: "#ff0000" } }), { symbols: defs() });
    expect(out.find((t) => t.text === "plain")!.style?.color).toBe("#ff0000");
    expect(out.find((t) => t.text === "own")!.style?.color).toBe("#00ff00");
  });
  test("no colour anywhere leaves style untouched", () => {
    const out = symbolTexts(inst("i", "bare"), { symbols: defs() });
    expect(out.find((t) => t.text === "plain")!.style).toBeUndefined();
  });
});

describe("2. fillet line-to-circle with the pick right over the tangency point", () => {
  test("the line on the far side of T is still trimmed", () => {
    const ln = line("l", -40, 0, -20, 0);
    const c = { id: "c", layerId: L, kind: "circle", center: { x: 0, y: 8 }, r: 5 } as Entity;
    let n = 0;
    const first = fillet(ln, { x: -25, y: 0 }, c, { x: -5, y: 8 }, 3, "both", () => `n${n++}`)!;
    const T = (first.replace[0] as Extract<Entity, { kind: "line" }>).b;
    const r = fillet(ln, { x: T.x, y: 1 }, c, { x: -5, y: 8 }, 3, "both", () => `n${n++}`);
    expect(r).not.toBeNull();
    const l = r!.replace[0] as Extract<Entity, { kind: "line" }>;
    expect(l.a).toEqual({ x: -40, y: 0 });
    expect(l.b.x).toBeCloseTo(T.x, 9);
  });
});

describe("3. .tcad parsing rejects empty ids", () => {
  test("entityOk refuses an empty id or layerId", () => {
    expect(entityOk(line("", 0, 0, 1, 0))).toBe(false);
    expect(entityOk(line("a", 0, 0, 1, 0, ""))).toBe(false);
    expect(entityOk(line("a", 0, 0, 1, 0))).toBe(true);
  });
  test("layers, symbols, layouts and viewports with empty ids are dropped", () => {
    const doc = newDocument() as CadDocument;
    doc.layers.push({ ...doc.layers[0], id: "", name: "Blank" });
    doc.symbols = [
      { id: "", name: "Blank", origin: { x: 0, y: 0 }, entities: [line("s1", 0, 0, 1, 0)] },
      { id: "ok", name: "Ok", origin: { x: 0, y: 0 }, entities: [line("s2", 0, 0, 1, 0)] },
    ];
    doc.entities = [line("", 0, 0, 1, 0), line("e", 0, 0, 1, 0)];
    const vp = { id: "", x: 0, y: 0, w: 10, h: 10, cx: 0, cy: 0, scale: 1 };
    const json = JSON.parse(serializeDocument(doc));
    json.document.layouts = [
      { id: "", name: "Blank", viewports: [] },
      { id: "lay", name: "Sheet", viewports: [vp, { ...vp, id: "vp" }] },
    ];
    const back = parseDocument(JSON.stringify(json));
    expect(back.doc.layers.some((l) => l.id === "")).toBe(false);
    expect(back.doc.symbols.map((s) => s.id)).toEqual(["ok"]);
    expect(back.doc.entities.map((e) => e.id)).toEqual(["e"]);
    const layouts = (back.doc as CadDocument & { layouts?: { id: string; viewports: { id: string }[] }[] }).layouts ?? [];
    expect(layouts.map((l) => l.id)).toEqual(["lay"]);
    expect(layouts[0].viewports.map((v) => v.id)).toEqual(["vp"]);
  });
});

describe("4. DXF multi-line text keeps textScale, tags and colour on every line", () => {
  test("a 2-line text in a symbol on a 1:48 layer round-trips both lines", () => {
    const doc = newDocument();
    doc.units = "architectural";
    doc.layers[0].scale = 48;
    doc.symbols = [{ id: "sym", name: "Note", origin: { x: 0, y: 0 }, entities: [txt("t", "ONE\nTWO", { tags: ["k"], style: { color: "#123456" } })] }];
    doc.entities = [inst("i", "sym", { layerId: doc.layers[0].id })];
    const dxf = exportDxf(doc, {});
    expect(dxf.match(/textScale=48/g)?.length).toBe(2);
    const texts = importDxf(dxf).doc.symbols[0].entities.filter((e): e is Text => e.kind === "text");
    expect(texts.map((t) => t.text).join("\n")).toBe("ONE\nTWO");
    for (const t of texts) {
      expect(t.height).toBeCloseTo(3, 6);
      expect(t.style?.color?.toLowerCase()).toBe("#123456");
      expect(t.tags).toEqual(["k"]);
    }
  });
});

describe("5. Select tool and Match skip entities on hidden layers", () => {
  beforeEach(() => {
    const doc = newDocument();
    doc.layers.push({ ...doc.layers[0], id: "layer-2", name: "Layer 2" });
    doc.entities = [line("a", 0, 0, 10, 0), line("b", 0, 5, 10, 5, "layer-2")];
    S().load(doc);
    S().setSelection(["a", "b"]);
  });
  const ctx = (extra: Partial<ToolContext> = {}): ToolContext => ({
    doc: () => S().doc,
    index: () => S().index,
    commit: (p) => S().commit(p),
    selection: () => S().selection,
    setSelection: (x) => S().setSelection(x),
    settings: () => useToolStore.getState().settings,
    tolerance: () => 0.5,
    newId: () => `n${Math.random().toString(36).slice(2)}`,
    layerHidden: (id) => id === "layer-2",
    ...extra,
  });
  test("Delete removes only the visible-layer entity", () => {
    expect(new SelectTool(ctx()).key("Delete")).toBe(true);
    expect(S().doc.entities.map((e) => e.id)).toEqual(["b"]);
  });
  test("Delete with only hidden entities selected changes nothing", () => {
    S().setSelection(["b"]);
    const before = S().doc;
    new SelectTool(ctx()).key("Backspace");
    expect(S().doc).toBe(before);
  });
  test("polygon select drops the double-click spike point", () => {
    const t = new SelectTool(ctx({ layerHidden: undefined }));
    const tt = t as unknown as { mode: string; path: { x: number; y: number }[] };
    tt.mode = "polygon";
    // The spike (-1.4, 2) adds a sliver that would swallow the left end of line c.
    S().load({ ...S().doc, entities: [...S().doc.entities, line("c", -1.1, 1.9, 5, 1.9)] });
    tt.path = [{ x: -1, y: -1 }, { x: 11, y: -1 }, { x: 11, y: 2 }, { x: -1, y: 2 }, { x: -1.4, y: 2 }];
    S().setSelection([]);
    t.dblclick();
    expect([...S().selection]).toEqual(["a"]);
    expect(tt.path).toEqual([]);
  });
  test("Match Properties onto Selection skips hidden-layer targets", () => {
    const src = { ...line("src", 0, 20, 10, 20), style: { color: "#ff0000" } } as Entity;
    S().load({ ...S().doc, entities: [...S().doc.entities, src] });
    S().setSelection(["a", "b"]);
    const m = methodDef("match", "selection")!;
    const patch = m.edit!([{ x: 5, y: 20 }], { ...ctx(), sourceEntityAt: () => src } as never);
    expect(patch).not.toBeNull();
    const touched = patch!.ops.map((o) => ("entity" in o ? o.entity.id : (o as { after: Entity }).after.id));
    expect(touched).toContain("a");
    expect(touched).not.toContain("b");
  });
});

describe("3b. symbol contents keep their empty layerId", () => {
  test("entityOk allows layerId \"\" only inside a symbol", () => {
    expect(entityOk(line("a", 0, 0, 1, 0, ""), true)).toBe(true);
    expect(entityOk(line("", 0, 0, 1, 0, ""), true)).toBe(false);
  });
});
