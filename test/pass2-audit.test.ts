// Regressions for the Pass-2 audit: malformed dimension relocation, dashed hatch limits,
// symbol explode/import/in-use with buffers, symbol re-index on layer scale, zero-length
// stretch, lock/unlock on hidden layers, layout centring, and emptying an in-place symbol edit.
import { describe, expect, test } from "bun:test";
import { relocateLinePoint } from "../src/kernel/dimensions";
import { hatchRings, type HatchPattern } from "../src/kernel/hatch";
import { scaling } from "../src/kernel/transform";
import type { CadDocument, DimensionEntity, Entity, SymbolDef, WallEntity } from "../src/kernel/types";
import { newDocument } from "../src/api/session";
import { entityOk } from "../src/io/nativeJson";
import { explodeChild, importLibraryOps, symbolInUse } from "../src/state/symbols";
import { stretchPatch } from "../src/state/modify";
import { lockSelection, unlockSelection } from "../src/state/groups";
import { makeLayout } from "../src/state/layouts";
import { subscribeNotices } from "../src/state/notices";
import { useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const L0 = (doc: CadDocument) => doc.layers[0].id;
const line = (id: string, layerId: string, a: [number, number], b: [number, number], extra: Partial<Entity> = {}): Entity =>
  ({ id, layerId, kind: "line", a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, ...extra }) as Entity;
const inst = (id: string, symbolId: string, layerId: string, extra: Partial<Extract<Entity, { kind: "symbol" }>> = {}): Entity =>
  ({ id, layerId, kind: "symbol", symbolId, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, ...extra }) as Entity;

describe("relocateLinePoint", () => {
  const dim = (dimType: DimensionEntity["dimType"], n: number): DimensionEntity =>
    ({ id: "d", layerId: "l", kind: "dimension", dimType, points: Array.from({ length: n }, (_, i) => ({ x: i * 10, y: i })), refs: [], linePoint: { x: 5, y: 20 } }) as DimensionEntity;
  test("returns the old line point instead of throwing on missing points", () => {
    for (const t of ["horizontal", "vertical", "aligned"] as const) {
      expect(relocateLinePoint(dim(t, 1), [{ x: 1, y: 1 }])).toEqual({ x: 5, y: 20 });
      expect(relocateLinePoint(dim(t, 2), [{ x: 1, y: 1 }])).toEqual({ x: 5, y: 20 });
      expect(relocateLinePoint(dim(t, 0), [])).toEqual({ x: 5, y: 20 });
    }
    expect(relocateLinePoint(dim("angular", 3), [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }])).toEqual({ x: 5, y: 20 });
    expect(relocateLinePoint(dim("angular", 4), [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }])).toEqual({ x: 5, y: 20 });
  });
  test("well-formed dimensions still follow their points", () => {
    expect(relocateLinePoint(dim("horizontal", 2), [{ x: 3, y: 0 }, { x: 13, y: 1 }])).toEqual({ x: 8, y: 20 });
  });
});

describe("dashed hatch limits", () => {
  const dashed: HatchPattern = { id: "t", label: "t", families: [{ angle: 0, origin: [0, 0], shift: 0, spacing: 10, dashes: [1, -1] }] };
  const rect = (x0: number, x1: number): { x: number; y: number }[][] => [[{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 25 }, { x: x0, y: 25 }]];
  test("a row with more dashes than the limit reports dense instead of truncating", () => {
    const r = hatchRings(rect(0, 1e7), dashed, 1)!;
    expect(r.dense).toBe(true);
    expect(r.segs.length).toBe(0);
  });
  test("far-off coordinates where the dash period no longer moves s go dense, without a long loop", () => {
    const t0 = performance.now();
    const r = hatchRings(rect(1e20, 1e20 + 1e5), dashed, 1)!;
    expect(r.dense).toBe(true);
    expect(performance.now() - t0).toBeLessThan(500);
  });
  test("normal dashed hatches still draw", () => {
    const r = hatchRings(rect(0, 100), dashed, 1)!;
    expect(r.dense).toBe(false);
    expect(r.segs.length).toBeGreaterThan(50);
  });
});

describe("symbols", () => {
  test("library and JSON loads strip edit-buffer markers", () => {
    const e = line("x", "l", [0, 0], [1, 0], { bufferOf: "s", bufferInst: "i" } as Partial<Entity>);
    expect(entityOk(e)).toBe(true);
    expect(e.bufferOf).toBeUndefined();
    expect(e.bufferInst).toBeUndefined();
    const doc = newDocument();
    const lib = JSON.stringify({ format: "tcsym", version: 1, symbols: [{ id: "lib1", name: "Lib One", origin: { x: 0, y: 0 }, entities: [line("c", "l", [0, 0], [5, 0], { bufferOf: "lib1", bufferInst: "z" } as Partial<Entity>)] }] });
    const { ops } = importLibraryOps(doc, lib);
    const def = ops.find((o) => o.op === "symbolDef")!;
    expect(def.op === "symbolDef" && def.after!.entities.every((c) => !c.bufferOf && !c.bufferInst)).toBe(true);
  });

  test("explodeChild with a doc but no ctx can expand nested built-in symbols", () => {
    const doc = newDocument();
    const nested = inst("n", "builtin:door-single", L0(doc));
    const out = explodeChild(nested, scaling(2, 1), 2, 1, 0, (() => { let i = 0; return () => `x${i++}`; })(), L0(doc), 0, { doc });
    expect(out.length).toBeGreaterThan(0);
  });

  test("nested symbols exploded under a non-uniform scale carry the instance's colour, tags and groups", () => {
    const doc = newDocument();
    const L = L0(doc);
    const inner: SymbolDef = {
      id: "inner",
      name: "Inner",
      origin: { x: 0, y: 0 },
      entities: [line("a", L, [0, 0], [1, 0]), line("b", L, [0, 0], [0, 1], { style: { color: "#00ff00" }, tags: ["own"], groups: ["g-own"] })],
    };
    doc.symbols.push(inner);
    const child = inst("n", "inner", L, { style: { color: "#ff0000" }, tags: ["outer"], groups: ["g-outer"] });
    let i = 0;
    const out = explodeChild(child, scaling(2, 1), 2, 1, 0, () => `x${i++}`, L, 0, { doc });
    expect(out.length).toBe(2);
    expect(out[0].style?.color).toBe("#ff0000");
    expect(out[0].tags).toEqual(["outer"]);
    expect(out[0].groups).toEqual(["g-outer"]);
    expect(out[1].style?.color).toBe("#00ff00");
    expect(out[1].tags?.sort()).toEqual(["outer", "own"]);
    expect(out[1].groups).toEqual(["g-outer", "g-own"]);
  });

  test("symbolInUse ignores in-place edit buffers", () => {
    const doc = newDocument();
    const L = L0(doc);
    doc.symbols.push({ id: "host", name: "Host", origin: { x: 0, y: 0 }, entities: [line("h", L, [0, 0], [1, 0])] }, { id: "leaf", name: "Leaf", origin: { x: 0, y: 0 }, entities: [line("f", L, [0, 0], [1, 0])] });
    doc.entities.push(inst("i", "host", L), { ...inst("bufref", "leaf", L), bufferOf: "host", bufferInst: "i" } as Entity);
    expect(symbolInUse(doc, "leaf")).toBe(false);
    expect(symbolInUse(doc, "host")).toBe(true);
  });
});

describe("layer scale re-indexes symbols with text", () => {
  test("a symbol's indexed box grows with its layer's annotation scale", () => {
    const doc = newDocument();
    const L = L0(doc);
    doc.layers[0] = { ...doc.layers[0], scale: 1 };
    doc.symbols.push({ id: "lbl", name: "Label", origin: { x: 0, y: 0 }, entities: [{ id: "t", layerId: L, kind: "text", position: { x: 0, y: 0 }, text: "HELLO WORLD", height: 5, rotation: 0, align: "left" } as Entity] });
    doc.entities.push(inst("i", "lbl", L));
    S().load(doc);
    const far = { minX: 1000, minY: -1, maxX: 1001, maxY: 1 };
    expect(S().index.spatial.search(far)).not.toContain("i");
    const before = S().doc.layers[0];
    S().commit({ label: "Layer Scale", ops: [{ op: "layer", before, after: { ...before, scale: 100 }, index: 0 }] });
    expect(S().index.spatial.search(far)).toContain("i");
  });
});

describe("stretch", () => {
  const box = { minX: 9, minY: -1, maxX: 11, maxY: 1 };
  test("moving one end onto the other is refused for lines, double lines and walls", () => {
    const ents: Entity[] = [
      line("l", "x", [0, 0], [10, 0]),
      { id: "d", layerId: "x", kind: "doubleLine", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, width: 2 } as Entity,
      { id: "w", layerId: "x", kind: "wall", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, thickness: 1, justify: "center", openings: [{ id: "o", at: 5, width: 2 }] } as WallEntity,
    ];
    expect(stretchPatch(ents, box, { x: -10, y: 0 })).toBeNull();
    expect(stretchPatch(ents, box, { x: -5, y: 0 })?.ops.length).toBe(3);
  });
});

describe("lock / unlock", () => {
  test("Unlock with nothing selected leaves entities on hidden layers locked and unselected", () => {
    const doc = newDocument();
    const L = L0(doc);
    doc.layers.push({ ...doc.layers[0], id: "L2", name: "Layer 2", visible: false });
    doc.entities.push(line("vis", L, [0, 0], [1, 0], { locked: true }), line("hid", "L2", [0, 0], [1, 0], { locked: true }));
    S().load(doc);
    S().setSelection([]);
    unlockSelection();
    expect(S().doc.entities.find((e) => e.id === "vis")?.locked).toBeFalsy();
    expect(S().doc.entities.find((e) => e.id === "hid")?.locked).toBe(true);
    expect(S().selection.has("hid")).toBe(false);
  });
  test("Lock skips selected entities on hidden layers", () => {
    const doc = newDocument();
    doc.layers.push({ ...doc.layers[0], id: "L2", name: "Layer 2", visible: false });
    doc.entities.push(line("hid", "L2", [0, 0], [1, 0]));
    S().load(doc);
    S().setSelection(["hid"]);
    lockSelection();
    expect(S().doc.entities[0].locked).toBeFalsy();
  });
});

describe("new layout centre", () => {
  test("skips hidden, frozen and no-plot layers and edit buffers", () => {
    const doc = newDocument();
    const L = L0(doc);
    doc.layers.push({ ...doc.layers[0], id: "H", name: "H", visible: false }, { ...doc.layers[0], id: "F", name: "F", frozen: true }, { ...doc.layers[0], id: "N", name: "N", plot: false });
    doc.entities.push(
      line("a", L, [0, 0], [100, 100]),
      line("h", "H", [1e5, 1e5], [1e5 + 1, 1e5]),
      line("f", "F", [-1e5, 0], [-1e5 + 1, 0]),
      line("n", "N", [0, 1e5], [1, 1e5]),
      line("b", L, [5e4, 5e4], [5e4 + 1, 5e4], { bufferOf: "s", bufferInst: "i" } as Partial<Entity>),
    );
    S().load(doc);
    const vp = makeLayout(S().doc, "A").viewports[0];
    expect(vp.cx).toBeCloseTo(50);
    expect(vp.cy).toBeCloseTo(50);
  });
});

describe("in-place symbol edit", () => {
  test("deleting every in-place copy is refused instead of emptying the definition", () => {
    const doc = newDocument();
    const L = L0(doc);
    doc.symbols.push({ id: "s", name: "S", origin: { x: 0, y: 0 }, entities: [line("c", L, [0, 0], [10, 0])] });
    doc.entities.push(inst("i", "s", L), line("buf", L, [0, 0], [10, 0], { bufferOf: "s", bufferInst: "i" } as Partial<Entity>));
    S().load(doc);
    const notes: string[] = [];
    const off = subscribeNotices((n) => n && notes.push(n.message));
    const buf = S().doc.entities.find((e) => e.id === "buf")!;
    S().commit({ label: "Delete", ops: [{ op: "remove", entity: buf, index: 1 }] });
    off();
    expect(S().doc.entities.some((e) => e.id === "buf")).toBe(true);
    expect(S().doc.symbols[0].entities.length).toBe(1);
    expect(notes.length).toBe(1);
  });
});
