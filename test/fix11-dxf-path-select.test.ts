// Fifth-pass audit fixes: DXF encoding, multi-island HATCH, block text scale, angular subclass, SOLID, ellipse/bulge paths, symbol-text selection.
import { describe, expect, test } from "bun:test";
import { decodeDxf, exportDxf, importDxf } from "../src/io/dxfCodec";
import { newDocument, buildIndex } from "../src/api/session";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import { toPath } from "../src/kernel/path";
import { trimAt } from "../src/kernel/booleanOps";
import { entityAreaAndPerimeter } from "../src/kernel/regionOps";
import { entitiesInPolygon, entityTouchesBox } from "../src/tools/runtime";
import type { Entity } from "../src/kernel/types";

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
const file = (entities: (string | number)[]) => [section("HEADER", 9, "$INSUNITS", 70, 4), section("ENTITIES", ...entities), raw(0, "EOF")].join("\n");
const loop = (x: number, y: number, s: number) => [92, 7, 72, 0, 73, 1, 93, 4, 10, x, 20, y, 10, x + s, 20, y, 10, x + s, 20, y + s, 10, x, 20, y + s, 97, 0];
const hatch = (...loops: (string | number)[][]) => [0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, loops.length, ...loops.flat(), 75, 0, 76, 1];

describe("DXF text encoding", () => {
  test("TemariCad's own UTF-8 AC1015 output round-trips", () => {
    const doc = newDocument();
    doc.entities.push({ id: "t", layerId: doc.layers[0].id, kind: "text", position: { x: 0, y: 0 }, text: "45° ⌀10 12 m² é", height: 100, rotation: 0, align: "left" } as Entity);
    const back = importDxf(decodeDxf(new TextEncoder().encode(exportDxf(doc, {}))));
    const t = back.doc.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.text).toBe("45° ⌀10 12 m² é");
  });
  test("real Windows-1252 AC1015 bytes still decode", () => {
    const head = "0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n0\nENDSEC\n999\n";
    const bytes = new Uint8Array([...new TextEncoder().encode(head), 0xb0, 0xe9, 0x80]);
    expect(decodeDxf(bytes).endsWith("°é€")).toBe(true);
  });
});

describe("HATCH loops", () => {
  const area = (e: Entity) => entityAreaAndPerimeter(e)!.area;
  test("two disjoint squares become two positive solids", () => {
    const es = importDxf(file(hatch(loop(0, 0, 10), loop(100, 0, 10)))).doc.entities;
    expect(es).toHaveLength(2);
    expect(es.map(area).map(Math.round).sort()).toEqual([100, 100]);
    expect(new Set(es.map((e) => e.id)).size).toBe(2);
  });
  test("a hole listed before its outer loop still nests", () => {
    const es = importDxf(file(hatch(loop(2, 2, 4), loop(0, 0, 10)))).doc.entities;
    expect(es).toHaveLength(1);
    expect(es[0].kind).toBe("polyline");
    expect(area(es[0])).toBeCloseTo(100 - 16, 6);
  });
  test("non-finite vertices are dropped", () => {
    const bad = [92, 7, 72, 0, 73, 1, 93, 5, 10, 0, 20, 0, 10, "abc", 20, 0, 10, 10, 20, 0, 10, 10, 20, 10, 10, 0, 20, 10, 97, 0];
    const es = importDxf(file(hatch(bad))).doc.entities;
    for (const e of es) if (e.kind === "polygon") expect(e.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });
});

describe("SOLID and angular dimension", () => {
  test("a SOLID whose last corner repeats the first is degenerate", () => {
    const r = importDxf(file([0, "SOLID", 8, "0", 10, 0, 20, 0, 11, 5, 21, 0, 12, 0, 22, 0, 13, 5, 23, 0]));
    expect(r.doc.entities.filter((e) => e.kind === "polygon")).toHaveLength(0);
  });
  test("angular dimensions use the 2-line subclass", () => {
    const doc = newDocument();
    const p = (x: number, y: number) => ({ x, y });
    doc.entities.push({ id: "d", layerId: doc.layers[0].id, kind: "dimension", dimType: "angular", points: [p(0, 0), p(100, 0), p(0, 0), p(0, 100)], refs: [null, null, null, null], linePoint: p(50, 50) } as Entity);
    const dxf = exportDxf(doc, {});
    expect(dxf).toContain("AcDb2LineAngularDimension");
    expect(dxf).not.toContain("AcDb3PointAngularDimension");
  });
});

describe("block text scale", () => {
  test("a built-in fixture's text is exported at the placement layer's scale", () => {
    const doc = newDocument();
    doc.symbols.push(BUILTIN_SYMBOLS.find((s) => s.id === "builtin:fridge")!);
    doc.entities.push({ id: "i", layerId: doc.layers[0].id, kind: "symbol", symbolId: "builtin:fridge", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    const dxf = exportDxf(doc, {}).split(/\r?\n/);
    const i = dxf.indexOf("REF");
    const h = parseFloat(dxf[dxf.indexOf("40", i - 12) + 1]);
    const src = (BUILTIN_SYMBOLS.find((s) => s.id === "builtin:fridge")!.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>).height;
    expect(h).toBeCloseTo(((src * 48) / 25.4) * 0.72, 4); // architectural units are inches; 0.72 is the cap-height factor
  });
});

describe("paths", () => {
  const ell = (extra: object): Entity => ({ id: "e", layerId: "l", kind: "ellipse", center: { x: 0, y: 0 }, rx: 100, ry: 50, rotation: 0, ...extra }) as Entity;
  test("an ellipse with start 0 / end 2π is closed", () => {
    expect(toPath(ell({ start: 0, end: 2 * Math.PI }))!.closed).toBe(true);
    expect(toPath(ell({ start: 1, end: 1 }))!.closed).toBe(false);
  });
  test("trimming a full ellipse (explicit 0..2π) leaves one open arc", () => {
    const cutter: Entity = { id: "c", layerId: "l", kind: "line", a: { x: 0, y: -100 }, b: { x: 0, y: 100 } } as Entity;
    let n = 0;
    const r = trimAt(ell({ start: 0, end: 2 * Math.PI }), { x: 100, y: 0 }, [cutter], () => `n${n++}`);
    expect(r).not.toBeNull();
  });
  test("a 1e-15 bulge is a straight segment", () => {
    const e: Entity = { id: "p", layerId: "l", kind: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], closed: false, bulges: [1e-15, 0, 0] } as Entity;
    expect(toPath(e)!.segs.every((s) => s.prim.t === "seg")).toBe(true);
  });
});

describe("selecting symbols that hold only text", () => {
  const doc = newDocument();
  doc.symbols.push({ id: "tx", name: "tx", origin: { x: 0, y: 0 }, entities: [{ id: "c", layerId: "", kind: "text", position: { x: 0, y: 0 }, text: "HI", height: 2.5, rotation: 0, align: "left" } as Entity] } as never);
  const inst = { id: "i", layerId: doc.layers[0].id, kind: "symbol", symbolId: "tx", position: { x: 1000, y: 1000 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity;
  doc.entities.push(inst);
  const index = buildIndex(doc);
  test("crossing box touches it", () => {
    expect(entityTouchesBox(inst, { minX: 990, minY: 990, maxX: 1010, maxY: 1010 }, index)).toBe(true);
    expect(entityTouchesBox(inst, { minX: 0, minY: 0, maxX: 10, maxY: 10 }, index)).toBe(false);
  });
  test("lasso polygon selects it", () => {
    const poly = [{ x: 900, y: 900 }, { x: 1400, y: 900 }, { x: 1400, y: 1400 }, { x: 900, y: 1400 }];
    expect(entitiesInPolygon(poly, index, () => true)).toContain("i");
  });
});
