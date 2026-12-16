// Regressions: closed-ellipse trim/split, draw.add validation, symbol edit isolation,
// BS 308 open arrowheads, justified-wall opening grips, readViews finiteness.
import { beforeEach, describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument as apiDoc } from "../src/api/session";
import { buildDisplayList } from "../src/io/plot";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { splitAt, trimAt, trimPiece } from "../src/kernel/booleanOps";
import { STANDARDS, dimGeometry } from "../src/kernel/dimensions";
import { gripsOf, moveHandle } from "../src/kernel/handles";
import type { DimensionEntity, Entity, WallEntity } from "../src/kernel/types";
import { editableSelected, selectableIds } from "../src/state/selection";
import { enterSymbolEdit, exitSymbolEdit } from "../src/state/symbolEdit";
import { makeSymbol } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const LAYER = "layer-1";
let n = 0;
const nid = () => `n${n++}`;

describe("closed ellipse trim / split", () => {
  const ell: Entity = { id: "e", layerId: LAYER, kind: "ellipse", center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation: 0 };
  const vline = (x: number): Entity => ({ id: "c", layerId: LAYER, kind: "line", a: { x, y: -50 }, b: { x, y: 50 } });
  const diag: Entity = { id: "c", layerId: LAYER, kind: "line", a: { x: -30, y: -30 }, b: { x: 30, y: 30 } };

  test("trim keeps the opposite arc on either side, for vertical and diagonal cutters", () => {
    for (const cutter of [vline(5), diag]) {
      for (const pick of [{ x: 20, y: 0 }, { x: -20, y: 0 }, { x: 0, y: 10 }, { x: 0, y: -10 }]) {
        const r = trimAt(ell, pick, [cutter], nid);
        expect(r).not.toBeNull();
        expect(r!.remove ?? []).not.toContain("e");
        const kept = [...r!.replace, ...r!.add].filter((e) => e.kind === "ellipse");
        expect(kept.length).toBeGreaterThan(0);
        for (const k of kept) expect(k.kind === "ellipse" && k.start !== undefined && k.end !== undefined).toBe(true);
        expect(trimPiece(ell, pick, [cutter])).not.toBeNull();
      }
    }
  });

  test("split on a full ellipse returns an arc ellipse", () => {
    const r = splitAt(ell, { x: 20, y: 0 }, nid);
    expect(r).not.toBeNull();
    const all = [...r!.replace, ...r!.add];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((e) => e.kind === "ellipse")).toBe(true);
  });
});

describe("draw.add validation", () => {
  const s = () => new Session(apiDoc());
  const bad = (e: Record<string, unknown>) => {
    const r = execute(s(), "draw.add", { entity: e });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("bad_args");
  };
  test("rejects malformed entities", () => {
    bad({ kind: "circle", center: { x: 0, y: 0 }, r: -10 });
    bad({ kind: "rect", center: { x: 0, y: 0 }, width: -5, height: 5 });
    bad({ kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: -10 });
    bad({ kind: "symbol", symbolId: "x", position: { x: 0, y: 0 }, scaleX: 0, scaleY: 1 });
    bad({ kind: "dimension", dimType: "aligned", points: "nope", linePoint: { x: 0, y: 0 } });
  });
  test("a wall with malformed openings is repaired to a plain wall", () => {
    const ses = s();
    const r = execute(ses, "draw.add", { entity: { id: "w", kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: 10, openings: "nope" } });
    expect(r.ok).toBe(true);
    expect((ses.doc.entities.find((e) => e.id === "w") as WallEntity).openings).toBeUndefined();
  });
  test("accepts valid raw entities without mutating the input", () => {
    const input = { kind: "circle", center: { x: 0, y: 0 }, r: 10 };
    const copy = JSON.stringify(input);
    expect(execute(s(), "draw.add", { entity: input }).ok).toBe(true);
    expect(JSON.stringify(input)).toBe(copy);
    expect(execute(s(), "draw.add", { entity: { kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 5 } } }).ok).toBe(true);
    expect(execute(s(), "draw.add", { entity: { kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: 10, justify: "center" } }).ok).toBe(true);
    expect(execute(s(), "draw.add", { entity: { kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } } }).ok).toBe(true);
  });
});

describe("symbol edit selection isolation", () => {
  beforeEach(() => {
    const doc = newDocument();
    doc.units = "mm";
    S().load(doc);
  });
  test("hidden instance is not selectable while editing, and is again after exit", () => {
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "a", layerId: LAYER, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as Entity, index: 0 }] });
    S().setSelection(["a"]);
    makeSymbol("Thing");
    const inst = S().doc.entities.find((e) => e.kind === "symbol")!;
    S().setSelection([inst.id]);
    expect(enterSymbolEdit()).toBe(true);
    const doc = S().doc;
    expect(selectableIds(doc)).not.toContain(inst.id);
    expect(selectableIds(doc).length).toBeGreaterThan(0);
    expect(editableSelected(doc, new Set([inst.id]))).toHaveLength(0);
    exitSymbolEdit();
    expect(selectableIds(S().doc)).toContain(inst.id);
  });
});

describe("BS 308 open arrowheads", () => {
  const dim: DimensionEntity = { id: "d", layerId: LAYER, kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], refs: [], linePoint: { x: 0, y: 20 } };
  test("arrowAt gives a chevron [wing, tip, wing]", () => {
    const g = dimGeometry(dim, 1, STANDARDS.BS308, "mm");
    expect(g.filledArrows).toBe(false);
    const a = g.arrows[0];
    expect(a).toHaveLength(3);
    // tip is the middle vertex and the wings sit on opposite sides, same distance back
    expect(a[0].y + a[2].y).toBeCloseTo(2 * a[1].y, 6);
    expect(a[0].x).toBeCloseTo(a[2].x, 6);
  });
  test("plot emits an open stroke", () => {
    const doc = newDocument();
    doc.units = "mm";
    doc.standard = "BS308";
    doc.entities = [dim];
    const strokes = buildDisplayList(doc, {}, 1).marks.filter((m) => m.t === "stroke" && m.pts.length === 3);
    expect(strokes.length).toBeGreaterThan(0);
    expect(strokes.every((m) => m.t === "stroke" && m.closed === false)).toBe(true);
  });
});

describe("justified wall opening grips", () => {
  const wall = (justify: "left" | "right" | "center"): WallEntity =>
    ({ id: "w", layerId: LAYER, kind: "wall", a: { x: 0, y: 0 }, b: { x: 200, y: 0 }, thickness: 20, justify, openings: [{ id: "o1", at: 100, width: 40, kind: "door" }] }) as unknown as WallEntity;
  test("grips sit on the band centre; swing flips across it", () => {
    for (const [j, y] of [["center", 0], ["left", 10], ["right", -10]] as const) {
      const w = wall(j);
      const at = gripsOf(w).find((h) => h.name === "open:o1:at")!;
      expect(at.p.x).toBeCloseTo(100, 6);
      expect(Math.abs(at.p.y)).toBeCloseTo(Math.abs(y), 6);
      const centreY = at.p.y;
      const flipped = moveHandle(w, "open:o1:swing", { x: 100, y: centreY - 5 });
      expect((flipped as WallEntity).openings![0].swingFlip).toBe(true);
      const kept = moveHandle(w, "open:o1:swing", { x: 100, y: centreY + 5 });
      expect(!!(kept as WallEntity).openings![0].swingFlip).toBe(false);
    }
  });
});

describe("readViews", () => {
  test("drops saved views with non-finite centres", () => {
    const doc = newDocument();
    const text = serializeDocument({ ...doc, views: [{ id: "v1", name: "ok", cx: 1, cy: 2, zoom: 1 }, { id: "v2", name: "bad", cx: 0, cy: 2, zoom: 1 }] });
    const parsed = parseDocument(text.replace('"cx":0,', '"cx":1e999,'));
    expect(parsed.doc.views?.map((v) => v.id)).toEqual(["v1"]);
  });
});
