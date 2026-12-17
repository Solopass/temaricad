// list filters (color, dash, fill, locked, textContains), audit and purge.
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import type { Entity, Layer, SymbolDef } from "../src/kernel/types";

const fresh = () => {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  return s;
};
const ok = (r: ReturnType<typeof execute>) => {
  expect(r.ok).toBe(true);
  return (r as { data: Record<string, any> }).data;
};
const code = (r: ReturnType<typeof execute>) => (r.ok ? "ok" : r.error.code);
const L = "layer-1";
const line = (id: string, b = [10, 0], extra: object = {}) => ({ id, layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: b[0], y: b[1] }, ...extra }) as Entity;
const text = (id: string, t: string, extra: object = {}) => ({ id, layerId: L, kind: "text", position: { x: 0, y: 0 }, text: t, height: 100, rotation: 0, align: "left", ...extra }) as Entity;
const sym = (id: string, symbolId: string) => ({ id, layerId: L, kind: "symbol", symbolId, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 }) as Entity;
const def = (id: string, entities: Entity[] = []) => ({ id, name: id, origin: { x: 0, y: 0 }, entities }) as SymbolDef;
const add = (s: Session, ...es: Entity[]) => s.commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: s.doc.entities.length + i })) });
const addSym = (s: Session, ...ds: SymbolDef[]) => s.commit({ label: "sym", ops: ds.map((d, i) => ({ op: "symbolDef" as const, before: null, after: d, index: s.doc.symbols.length + i })) });
const addLayer = (s: Session, id: string, extra: Partial<Layer> = {}) => s.commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id, name: id, visible: true, locked: false, ...extra } as Layer, index: s.doc.layers.length }] });

describe("list filters", () => {
  test("color, dash, fill, locked and textContains are AND-ed with the rest", () => {
    const s = fresh();
    add(s, line("a", [10, 0], { style: { color: "#ff0000", dash: "dashed", fill: "hatch" } }), line("b", [10, 0], { style: { color: "#ff0000" }, locked: true }), line("c"), text("t1", "Living Room"), text("t2", "Kitchen", { locked: true }));
    const ids = (args: Record<string, unknown>) => ok(execute(s, "list", args)).entities.map((e: any) => e.id);
    expect(ids({ color: "#ff0000" })).toEqual(["a", "b"]);
    expect(ids({ color: "#ff0000", dash: "dashed" })).toEqual(["a"]);
    expect(ids({ fill: "hatch" })).toEqual(["a"]);
    expect(ids({ locked: true })).toEqual(["b", "t2"]);
    expect(ids({ locked: false })).toEqual(["a", "c", "t1"]);
    expect(ids({ textContains: "room" })).toEqual(["t1"]);
    expect(ids({ textContains: "ROOM", locked: true })).toEqual([]);
    expect(ids({ kind: "line", color: "#ff0000", locked: true })).toEqual(["b"]);
  });
  test("bad argument types are rejected", () => {
    const s = fresh();
    expect(code(execute(s, "list", { locked: "yes" }))).toBe("bad_args");
    expect(code(execute(s, "list", { color: 5 }))).toBe("bad_args");
  });
});

describe("audit", () => {
  test("a clean drawing is ok", () => {
    const s = fresh();
    add(s, line("a"));
    const r = ok(execute(s, "audit"));
    expect(r).toMatchObject({ zeroLengthLines: [], invalidBBox: [], orphanedDimRefs: [], missingSymbolDefs: [], unusedSymbols: [], emptyLayers: [], ok: true });
  });
  test("reports each problem class", () => {
    const s = fresh();
    addLayer(s, "spare");
    addSym(s, def("used", [line("u")]), def("outer", [sym("n", "inner")]), def("inner", [line("v")]), def("dead"));
    add(
      s,
      line("z", [0, 0]),
      line("nan", [Number.NaN, 0]),
      text("blank", ""),
      { id: "dim", layerId: L, kind: "dimension", dimType: "linear", points: [], refs: [{ entityId: "gone", handle: "a" }, null], linePoint: { x: 0, y: 5 } } as unknown as Entity,
      sym("i1", "used"),
      sym("i2", "outer"),
      sym("bad", "nope"),
      { id: "g", layerId: L, kind: "guide" } as unknown as Entity,
    );
    const r = ok(execute(s, "audit"));
    expect(r.zeroLengthLines).toEqual(["z"]);
    expect(r.invalidBBox).toEqual(expect.arrayContaining(["nan", "blank"]));
    expect(r.invalidBBox).not.toContain("g");
    expect(r.orphanedDimRefs).toEqual(["dim"]);
    expect(r.missingSymbolDefs).toEqual(["bad"]);
    expect(r.unusedSymbols).toEqual(["dead"]);
    expect(r.emptyLayers).toEqual(["spare"]);
    expect(r.ok).toBe(false);
  });
  test("audit does not change the drawing", () => {
    const s = fresh();
    add(s, line("z", [0, 0]));
    const before = s.state.undoStack.length;
    ok(execute(s, "audit"));
    expect(s.state.undoStack.length).toBe(before);
  });
});

describe("purge", () => {
  const setup = () => {
    const s = fresh();
    addLayer(s, "spare");
    addLayer(s, "locked", { locked: true });
    addSym(s, def("live"), def("outer", [sym("n", "inner")]), def("inner"), def("dead"));
    add(s, line("a"), line("z", [0, 0]), line("zl", [0, 0], { layerId: "locked" }), line("zk", [0, 0], { locked: true }), sym("i", "outer"));
    return s;
  };
  test("defaults remove unused symbols and empty layers in one undo step", () => {
    const s = setup();
    const before = s.state.undoStack.length;
    const r = ok(execute(s, "purge"));
    expect(r).toEqual({ removedSymbols: ["live", "dead"], removedLayers: ["spare"], removedEntities: [] });
    expect(s.doc.symbols.map((x) => x.id)).toEqual(["outer", "inner"]);
    expect(s.doc.layers.map((l) => l.id)).toEqual([L, "locked"]);
    expect(s.state.undoStack.length).toBe(before + 1);
    expect(s.state.undoStack.at(-1)?.label).toBe("Purge");
    ok(execute(s, "undo"));
    expect(s.doc.symbols.map((x) => x.id)).toEqual(["live", "outer", "inner", "dead"]);
    expect(s.doc.layers.map((l) => l.id)).toEqual([L, "spare", "locked"]);
  });
  test("zeroLength skips locked entities and locked layers, and layers emptied by it go too", () => {
    const s = setup();
    const r = ok(execute(s, "purge", { zeroLength: true, symbols: false }));
    expect(r.removedEntities).toEqual(["z"]);
    expect(s.doc.entities.map((e) => e.id)).toEqual(["a", "zl", "zk", "i"]);
    expect(r.removedLayers).toEqual(["spare"]);
    ok(execute(s, "undo"));
    expect(s.doc.entities.map((e) => e.id)).toEqual(["a", "z", "zl", "zk", "i"]);
  });
  test("options can be turned off; nothing to do makes no undo step", () => {
    const s = setup();
    const r = ok(execute(s, "purge", { symbols: false, layers: false }));
    expect(r).toEqual({ removedSymbols: [], removedLayers: [], removedEntities: [] });
    expect(s.state.undoStack.at(-1)?.label).not.toBe("Purge");
    expect(code(execute(s, "purge", { layers: "yes" }))).toBe("bad_args");
  });
  test("the active layer and the last layer survive", () => {
    const s = fresh();
    addLayer(s, "spare");
    ok(execute(s, "layer.active", { layer: "spare" }));
    const r = ok(execute(s, "purge"));
    expect(r.removedLayers).toEqual([L]);
    expect(s.doc.layers.map((l) => l.id)).toEqual(["spare"]);
    expect(ok(execute(s, "purge")).removedLayers).toEqual([]);
  });
  test("a wall opening keeps its symbol alive", () => {
    const s = fresh();
    addSym(s, def("door"), def("dead"));
    add(s, { id: "w", layerId: L, kind: "wall", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 200, justify: "center", openings: [{ id: "o", at: 1000, width: 900, symbolId: "door" }] } as Entity);
    expect(ok(execute(s, "purge")).removedSymbols).toEqual(["dead"]);
  });
});
