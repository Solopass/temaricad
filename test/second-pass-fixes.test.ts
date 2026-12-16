import { beforeEach, describe, expect, test } from "bun:test";
import type { Entity, SymbolDef } from "../src/kernel/types";
import { copyEntities } from "../src/state/arrange";
import { copySelection, pasteSelection } from "../src/state/clipboard";
import { enterSymbolEdit, exitSymbolEdit } from "../src/state/symbolEdit";
import { explodeChild, importLibraryOps, makeSymbol, makeSymbolPatch } from "../src/state/symbols";
import { addLayout } from "../src/state/layouts";
import { addLayer } from "../src/state/layers";
import { multiply, rotation as rotT, scaling } from "../src/kernel/transform";
import { Session, newDocument as newSessionDoc } from "../src/api/session";
import { execute } from "../src/api/commands";
import { parseArgv } from "../src/cli/run";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";

const S = () => useDocumentStore.getState();
const line = (id: string, extra: Partial<Entity> = {}): Entity => ({ id, layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ...extra }) as Entity;
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("1. buffer metadata never leaks through copy / clipboard / make symbol", () => {
  test("copyEntities drops bufferOf and bufferInst", () => {
    const [c] = copyEntities([line("a", { bufferOf: "s", bufferInst: "i" })], { a: 1, b: 0, c: 0, d: 1, e: 5, f: 0 });
    expect(c.bufferOf).toBeUndefined();
    expect(c.bufferInst).toBeUndefined();
  });

  test("makeSymbolPatch strips buffer fields and groups", () => {
    add(line("a", { bufferOf: "s", bufferInst: "i", groups: ["g"] }));
    const made = makeSymbolPatch(S().doc, S().index, ["a"], "X")!;
    const def = (made.patch.ops[0] as { after: SymbolDef }).after;
    expect(def.entities[0].bufferOf).toBeUndefined();
    expect(def.entities[0].bufferInst).toBeUndefined();
    expect(def.entities[0].groups).toBeUndefined();
  });

  test("copy in a symbol edit, exit, paste: the pasted entity is a plain one that survives a save", () => {
    add(line("a"));
    S().setSelection(["a"]);
    makeSymbol("Thing");
    S().setSelection([S().doc.entities.find((e) => e.kind === "symbol")!.id]);
    expect(enterSymbolEdit()).toBe(true);
    const buf = S().doc.entities.find((e) => e.bufferOf)!;
    S().setSelection([buf.id]);
    expect(copySelection()).toBe(true);
    // Pasting while still editing attaches the active edit session again.
    expect(pasteSelection()).toBe(true);
    const editingPaste = S().doc.entities[S().doc.entities.length - 1];
    expect(editingPaste.bufferOf).toBe(buf.bufferOf);
    expect(editingPaste.bufferInst).toBe(buf.bufferInst);
  });

  test("exit the edit, then paste: no buffer fields, and it survives save", () => {
    add(line("a"));
    S().setSelection(["a"]);
    makeSymbol("Thing");
    S().setSelection([S().doc.entities.find((e) => e.kind === "symbol")!.id]);
    enterSymbolEdit();
    S().setSelection([S().doc.entities.find((e) => e.bufferOf)!.id]);
    copySelection();
    expect(exitSymbolEdit()).toBe(true);
    expect(S().doc.entities.some((e) => e.bufferOf)).toBe(false);
    expect(pasteSelection()).toBe(true);
    const pasted = S().doc.entities[S().doc.entities.length - 1];
    expect(pasted.kind).toBe("line");
    expect(pasted.bufferOf).toBeUndefined();
    expect(pasted.bufferInst).toBeUndefined();
    const back = parseDocument(serializeDocument(S().doc));
    expect(back.doc.entities.some((e) => e.id === pasted.id)).toBe(true);
  });
});

describe("3. CLI string-or-list flags keep numeric ids", () => {
  test("numbers stay strings, string arrays parse", () => {
    const f = (...a: string[]) => parseArgv(["trim", "p.tcad", ...a]).flags;
    expect(f("--cutters", "10").cutters).toBe("10");
    expect(f("--boundaries", "20").boundaries).toBe("20");
    expect(f("--attach", "3").attach).toBe("3");
    expect(f("--tag", "101").tag).toBe("101");
    expect(f("--ids", "7").ids).toBe("7");
    expect(f("--cutters", '["10","20"]').cutters).toEqual(["10", "20"]);
    expect(f("--cutters", "[1,2]").cutters).toBe("[1,2]");
  });
});

describe("4. default names skip existing ones", () => {
  test("layer.add after deleting Layer 1", () => {
    const s = new Session(newSessionDoc());
    execute(s, "layer.add", {});
    expect(s.doc.layers.map((l) => l.name)).toEqual(["Layer 1", "Layer 2"]);
    execute(s, "layer.delete", { layer: "Layer 1" });
    const r = execute(s, "layer.add", {});
    expect(r.ok).toBe(true);
    expect(s.doc.layers.map((l) => l.name)).toEqual(["Layer 2", "Layer 3"]);
    expect(execute(s, "layer.add", { name: "Layer 3" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("layout.add after deleting Layout 1", () => {
    const s = new Session(newSessionDoc());
    execute(s, "draw.line", { from: [0, 0], to: [100, 0] });
    execute(s, "layout.add", {});
    execute(s, "layout.add", {});
    execute(s, "layout.delete", { layout: "Layout 1" });
    expect(execute(s, "layout.add", {}).ok).toBe(true);
    expect(s.doc.layouts!.map((l) => l.name)).toEqual(["Layout 2", "Layout 3"]);
    expect(execute(s, "layout.add", { name: "Layout 3" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("UI addLayout / addLayer", () => {
    addLayout();
    addLayout();
    const first = S().doc.layouts![0].id;
    S().commit({ label: "x", ops: [{ op: "layouts", before: S().doc.layouts, after: S().doc.layouts!.filter((l) => l.id !== first) } as never] });
    addLayout();
    const names = S().doc.layouts!.map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
    addLayer();
    addLayer();
    const ln = S().doc.layers.map((l) => l.name);
    expect(new Set(ln).size).toBe(ln.length);
  });
});

describe("5. importLibraryOps and explodeChild", () => {
  const lib = (symbols: object[]) => JSON.stringify({ format: "tcsym", symbols });
  test("a different symbol claiming a built-in id gets a new id", () => {
    const b = BUILTIN_SYMBOLS[0];
    const mine = { id: b.id, name: "Mine", origin: { x: 0, y: 0 }, entities: [line("e", { a: { x: 0, y: 0 }, b: { x: 1234, y: 5 } })] };
    const { ops } = importLibraryOps(newDocument(), lib([mine]));
    const after = (ops[0] as { after: SymbolDef }).after;
    expect(after.id).not.toBe(b.id);
  });
  test("invalid opening is rejected", () => {
    const sym = (opening: unknown) => lib([{ id: "s", name: "S", origin: { x: 0, y: 0 }, entities: [], opening }]);
    expect(() => importLibraryOps(newDocument(), sym({ width: 0 }))).toThrow();
    expect(() => importLibraryOps(newDocument(), sym("x"))).toThrow();
    expect(() => importLibraryOps(newDocument(), sym({ width: 900 }))).not.toThrow();
  });
  test("nested symbol references are remapped inside the stored definitions", () => {
    const inner = { id: BUILTIN_SYMBOLS[0].id, name: "In", origin: { x: 0, y: 0 }, entities: [line("e", { b: { x: 77, y: 0 } })] };
    const outer = { id: "outer", name: "Out", origin: { x: 0, y: 0 }, entities: [{ id: "i", layerId: "l", kind: "symbol", symbolId: inner.id, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 }] };
    const { ops } = importLibraryOps(newDocument(), lib([inner, outer]));
    const defs = ops.filter((o) => o.op === "symbolDef").map((o) => (o as { after: SymbolDef }).after);
    const newInner = defs.find((d) => d.name === "In")!;
    const out = defs.find((d) => d.name === "Out")!;
    expect((out.entities[0] as { symbolId: string }).symbolId).toBe(newInner.id);
  });
  test("circle under shear explodes to the exact transformed ellipse", () => {
    const T = multiply(rotT(Math.PI / 6), scaling(3, 1));
    const sheared = multiply(T, { a: 1, b: 0, c: 0.5, d: 1, e: 0, f: 0 });
    const [e] = explodeChild({ id: "c", layerId: "l", kind: "circle", center: { x: 0, y: 0 }, r: 10 } as Entity, sheared, 3, 1, 0, () => "n", "l");
    expect(e.kind).toBe("ellipse");
    // Sample the ellipse and compare with the mapped circle: a point (10cos t,10sin t) maps to an ellipse point.
    const ell = e as Extract<Entity, { kind: "ellipse" }>;
    const p = { x: sheared.a * 10 + sheared.e, y: sheared.b * 10 + sheared.f };
    const dx = p.x - ell.center.x;
    const dy = p.y - ell.center.y;
    const u = (dx * Math.cos(ell.rotation) + dy * Math.sin(ell.rotation)) / ell.rx;
    const v = (-dx * Math.sin(ell.rotation) + dy * Math.cos(ell.rotation)) / ell.ry;
    expect(u * u + v * v).toBeCloseTo(1, 6);
  });
  test("sheared arc flattens to a polyline", () => {
    const sheared = { a: 2, b: 0, c: 1, d: 1, e: 0, f: 0 };
    const out = explodeChild({ id: "a", layerId: "l", kind: "arc", center: { x: 0, y: 0 }, r: 10, start: 0, end: Math.PI / 2 } as Entity, sheared, 2, 1, 0, () => "n" + Math.random(), "l");
    expect(out[0].kind).toBe("polyline");
  });
});

describe("2. render accepts background", () => {
  test("render svg with background none omits the backdrop; png goes through", async () => {
    await import("../src/api/commands/png");
    const s = new Session(newSessionDoc());
    execute(s, "draw.line", { from: [0, 0], to: [100, 0] });
    const none = execute(s, "render", { background: "none" }) as { ok: true; data: { content: string } };
    expect(none.ok).toBe(true);
    expect(none.data.content).not.toContain('width="100%"');
    expect((execute(s, "render", {}) as { data: { content: string } }).data.content).toContain('fill="#ffffff"');
    expect(execute(s, "render", { as: "png", width: 32, background: "none" }).ok).toBe(true);
  });
});
