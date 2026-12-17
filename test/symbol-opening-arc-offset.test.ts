// Regression tests: arc dynamic lengthen, offsetEntity edge cases, wall openings through non-uniform explode, symbol library import order, nested wall-opening symbol re-index.
import { describe, expect, test } from "bun:test";
import type { ArcEntity, CadDocument, Entity, SymbolDef } from "../src/kernel/types";
import { EntityIndex } from "../src/kernel";
import { lengthenArc } from "../src/kernel/lengthen";
import { offsetEntity } from "../src/kernel/booleanOps";
import { scaling } from "../src/kernel/transform";
import { explodeChild, importLibraryOps } from "../src/state/symbols";
import { syncContext } from "../src/state/ops";
import { newDocument } from "../src/state/useDocumentStore";

const L = "layer-1";
const arc = { id: "a", layerId: L, kind: "arc", center: { x: 0, y: 0 }, r: 10, start: 0, end: Math.PI / 2 } as ArcEntity;

describe("lengthenArc dynamic", () => {
  test("end follows the cursor angle, start follows it too", () => {
    const e = lengthenArc(arc, "end", "dynamic", 0, { x: -5, y: 5 })!;
    expect(e.end).toBeCloseTo((3 * Math.PI) / 4);
    expect(e.start).toBe(0);
    const s = lengthenArc(arc, "start", "dynamic", 0, { x: 5, y: -5 })!;
    expect(s.start).toBeCloseTo((7 * Math.PI) / 4);
    expect(s.end).toBe(arc.end);
  });
  test("rejects a collapsed or wrapped pick and a missing cursor", () => {
    expect(lengthenArc(arc, "end", "dynamic", 0, { x: 10, y: 0 })).toBeNull();
    expect(lengthenArc(arc, "end", "dynamic", 0)).toBeNull();
    expect(lengthenArc(arc, "start", "dynamic", 0, { x: 0, y: 10 })).toBeNull();
  });
  test("delta is unchanged", () => {
    expect(lengthenArc(arc, "end", "delta", 10)!.end).toBeCloseTo(Math.PI / 2 + 1);
  });
});

describe("offsetEntity edge cases", () => {
  const id = () => "n";
  test("zero-length line gives null", () => {
    const l = { id: "l", layerId: L, kind: "line", a: { x: 1, y: 1 }, b: { x: 1, y: 1 } } as Entity;
    expect(offsetEntity(l, 2, { x: 0, y: 5 }, id)).toBeNull();
  });
  test("holed polyline gives null", () => {
    const sq = (o: number, s: number) => [{ x: o, y: o }, { x: o + s, y: o }, { x: o + s, y: o + s }, { x: o, y: o + s }];
    const p = { id: "p", layerId: L, kind: "polyline", points: sq(0, 100), closed: true, holes: [sq(30, 20)] } as unknown as Entity;
    expect(offsetEntity(p, 5, { x: 200, y: 50 }, id)).toBeNull();
  });
  test("a full ellipse with explicit 0..2π offsets to a closed spline", () => {
    const e = { id: "e", layerId: L, kind: "ellipse", center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation: 0, start: 0, end: 2 * Math.PI } as Entity;
    const r = offsetEntity(e, 3, { x: 100, y: 0 }, id)!;
    const s = r.add[0] as Extract<Entity, { kind: "spline" }>;
    expect(s.kind).toBe("spline");
    expect(s.closed).toBe(true);
  });
});

describe("wall openings survive a non-uniform explode", () => {
  const wall = { id: "w", layerId: L, kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: 10, justify: "center", openings: [{ id: "o", at: 40, width: 20, swingFlip: false }] } as unknown as Entity;
  test("at and width follow the wall length", () => {
    const r = explodeChild(wall, scaling(2, 1), 2, 1, 0, () => "n", L, 0, { doc: newDocument() })[0] as Extract<Entity, { kind: "wall" }>;
    expect(r.b.x).toBe(200);
    expect(r.openings).toEqual([{ id: "o", at: 80, width: 40, swingFlip: false }]);
  });
  test("a mirror flips the swing", () => {
    const r = explodeChild(wall, scaling(2, -1), 2, -1, 0, () => "n", L, 0, { doc: newDocument() })[0] as Extract<Entity, { kind: "wall" }>;
    expect(r.openings![0].swingFlip).toBe(true);
  });
  test("a wall without openings gets no openings key", () => {
    const { openings: _o, ...bare } = wall as Extract<Entity, { kind: "wall" }>;
    const r = explodeChild(bare as Entity, scaling(2, 1), 2, 1, 0, () => "n", L, 0, { doc: newDocument() })[0];
    expect("openings" in r).toBe(false);
  });
});

describe("importLibraryOps", () => {
  const sym = (id: string, name: string, entities: Entity[]): SymbolDef => ({ id, name, origin: { x: 0, y: 0 }, entities });
  const ln = (x: number) => ({ id: "l" + x, layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x, y: 0 } }) as Entity;
  const inst = (symbolId: string) => ({ id: "i", layerId: L, kind: "symbol", symbolId, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 }) as Entity;
  const lib = (symbols: SymbolDef[]) => JSON.stringify({ format: "tcsym", version: 1, symbols });
  test("a parent of a remapped child is not deduplicated onto a parent of the old child", () => {
    const doc = { ...newDocument(), symbols: [sym("c", "child", [ln(5)]), sym("p0", "parent", [inst("c")])] } as CadDocument;
    const { ops } = importLibraryOps(doc, lib([sym("c", "child", [ln(9)]), sym("p", "parent", [inst("c")])]));
    const added = ops.filter((o) => o.op === "symbolDef").map((o) => (o as { after: SymbolDef }).after);
    expect(added.length).toBe(2);
    const child = added.find((d) => d.entities[0].kind === "line")!;
    const parent = added.find((d) => d.entities[0].kind === "symbol")!;
    expect(child.id).not.toBe("c");
    expect((parent.entities[0] as { symbolId: string }).symbolId).toBe(child.id);
  });
  test("different symbols sharing an id are refused; identical copies are skipped", () => {
    expect(importLibraryOps(newDocument(), lib([sym("x", "a", [ln(1)]), sym("x", "a", [ln(1)])])).added).toBe(1);
    expect(() => importLibraryOps(newDocument(), lib([sym("x", "a", [ln(1)]), sym("x", "b", [ln(2)])]))).toThrow(/more than once/);
  });
  test("cyclic libraries terminate", () => {
    const { added } = importLibraryOps(newDocument(), lib([sym("a", "a", [inst("b")]), sym("b", "b", [inst("a")])]));
    expect(added).toBe(2);
  });
});

describe("syncContext reaches parents through wall-opening symbols", () => {
  test("instances of a symbol whose wall uses an edited door symbol are re-indexed", () => {
    const wall = { id: "w", layerId: L, kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: 10, openings: [{ id: "o", at: 50, width: 20, symbolId: "door" }] } as unknown as Entity;
    const door: SymbolDef = { id: "door", name: "door", origin: { x: 0, y: 0 }, entities: [] };
    const parent: SymbolDef = { id: "room", name: "room", origin: { x: 0, y: 0 }, entities: [wall] };
    const doc = { ...newDocument(), symbols: [door, parent] } as CadDocument;
    const index = new EntityIndex([]);
    const hit: string[] = [];
    const orig = index.reindexSymbol.bind(index);
    index.reindexSymbol = (id: string) => (hit.push(id), orig(id));
    syncContext(doc, index, { symbols: ["door"] });
    expect(hit.sort()).toEqual(["door", "room"]);
  });
});
