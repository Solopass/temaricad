// Regressions for the ninth audit: symbol-edit ops never resurrect a removed definition, dynamic spline
// lengthen can't fold the curve, raw argument text from the parser, DXF hatch scale and dimension XDATA.
import { beforeEach, describe, expect, test } from "bun:test";
import type { CadDocument, Entity, SplineEntity } from "../src/kernel/types";
import { lengthenSpline } from "../src/kernel/lengthen";
import { parseCall, rawArgs } from "../src/api/lineSyntax";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { symbolEditOp } from "../src/state/symbolEditOps";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { makeSymbol } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const L1 = "layer-1";

beforeEach(() => {
  const d = newDocument();
  d.units = "mm";
  S().load(d);
});

describe("symbolEditOp", () => {
  test("returns null when the patch removed the definition being edited", () => {
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "a", layerId: L1, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, index: 0 }] });
    S().setSelection(["a"]);
    makeSymbol("Thing");
    const inst = S().doc.entities.find((e) => e.kind === "symbol")!;
    S().setSelection([inst.id]);
    expect(enterSymbolEdit()).toBe(true);
    const before = S().doc;
    const moved = before.entities.map((e) => (e.bufferOf && e.kind === "line" ? { ...e, b: { x: 20, y: 0 } } : e));
    const after: CadDocument = { ...before, symbols: [], entities: moved };
    expect(symbolEditOp(before, after, "Move")).toBeNull();
  });
});

describe("lengthenSpline dynamic", () => {
  test("dragging inward stops before the end passes its neighbour", () => {
    const s: SplineEntity = { id: "s", layerId: L1, kind: "spline", points: [{ x: 0, y: 0 }, { x: 50, y: 10 }, { x: 100, y: 0 }], closed: false } as SplineEntity;
    const r = lengthenSpline(s, "end", "dynamic", 0, { x: -500, y: 0 })!;
    const end = r.points[2];
    // Still on the far side of the neighbouring control point along the end direction.
    expect(end.x).toBeGreaterThan(50);
    // Outward drags still extend.
    expect(lengthenSpline(s, "end", "dynamic", 0, { x: 200, y: -20 })!.points[2].x).toBeGreaterThan(100);
  });
});

describe("rawArgs", () => {
  test("each argument's raw text comes from its own token, not from inside a quoted value", () => {
    const c = parseCall('draw.text text="see id=foo" id=42')!;
    expect(rawArgs('draw.text text="see id=foo" id=42').id).toBe("42");
    expect(c.args.text).toBe("see id=foo");
  });
});

describe("DXF", () => {
  const roundTrip = (d: CadDocument) => importDxf(exportDxf(d, {}), {}).doc;
  test("a hatch's pattern scale survives a round trip and is written to group 41, times the layer's scale of 48", () => {
    const d = newDocument();
    d.units = "mm";
    d.entities.push({ id: "p", layerId: d.layers[0].id, kind: "polyline", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], closed: true, style: { fill: "brick", fillScale: 2.5 } } as Entity);
    const text = exportDxf(d, {});
    expect(text).toMatch(/\r?\n41\r?\n120\.0\r?\n/);
    const back = roundTrip(d).entities.find((e) => e.kind === "polyline")!;
    expect(back.style?.fill).toBe("brick");
    expect(back.style?.fillScale).toBe(2.5);
  });
  test("a tagged dimension's XDATA is not copied onto every line of its block", () => {
    const d = newDocument();
    d.units = "mm";
    d.entities.push({ id: "d", layerId: d.layers[0].id, kind: "dimension", dimType: "aligned", refs: [null, null], points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], linePoint: { x: 50, y: 20 }, tags: ["key"] } as unknown as Entity);
    const text = exportDxf(d, {});
    const n = text.split(/\r?\n/).filter((l) => l === "tags=key").length;
    expect(n).toBe(1);
  });
});
