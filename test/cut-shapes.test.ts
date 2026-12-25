// export.cut and cut.check: only what is cut goes into the file, and what a shop would send back is said.
import { expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { importDxf, pairs } from "../src/io/dxfCodec";
import { closestOnPrim, primPoint, primsOf } from "../src/kernel/prims";
import type { CadDocument, Entity, PolylineEntity } from "../src/kernel/types";

const L = "layer-1";
type Part<T> = T extends Entity ? Omit<T, "id" | "layerId"> & { layerId?: string } : never;
let n = 0;
const make = (shapes: Part<Entity>[], more: Partial<CadDocument> = {}) => new Session({ ...newDocument(), units: "mm", ...more, entities: shapes.map((e) => ({ id: `s${++n}`, layerId: L, ...e }) as Entity) });
const line = (x: number, y: number, u: number, v: number): Part<Entity> => ({ kind: "line", a: { x, y }, b: { x: u, y: v } });
const box = (x: number, y: number, w: number, h: number): Part<Entity> => ({ kind: "rect", center: { x: x + w / 2, y: y + h / 2 }, width: w, height: h, rotation: 0, cornerRadius: 0 });
const circle = (x: number, y: number, r: number): Part<Entity> => ({ kind: "circle", center: { x, y }, r });
const text: Part<Entity> = { kind: "text", position: { x: 0, y: 0 }, text: "PART A", height: 3, rotation: 0, align: "left" };

const check = (s: Session, args = {}) => {
  const r = execute(s, "cut.check", args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const cut = (s: Session, args = {}) => {
  const r = execute(s, "export.cut", args);
  if (!r.ok) throw new Error(r.error.message);
  const d = r.data as any;
  const kinds = pairs(d.content).filter(([c], i, all) => c === 0 && i > all.findIndex(([, w]) => w === "ENTITIES")).map(([, v]) => v);
  return { ...d, back: importDxf(d.content).doc, kinds: kinds.slice(0, kinds.indexOf("ENDSEC")) };
};
const todo = (r: any) => r.problems.filter((p: any) => !p.fixed).map((p: any) => p.type);

test("a plate with holes and notes: only the plate and the holes are in the file, at 0,0, holes first", () => {
  const s = make([box(100, 50, 300, 200), circle(150, 100, 5), circle(350, 200, 5), text, { kind: "dimension", dimType: "horizontal", points: [{ x: 100, y: 50 }, { x: 400, y: 50 }], refs: [null, null], linePoint: { x: 200, y: 0 } }]);
  const r = cut(s);
  expect(r).toMatchObject({ ready: true, units: "mm", width: 300, height: 200, parts: 1, holes: 2, openLines: 0 });
  expect(r.problems).toHaveLength(1);
  expect(r.problems[0]).toMatchObject({ type: "text", fixed: true });
  expect(r.kinds).toEqual(["CIRCLE", "CIRCLE", "LWPOLYLINE"]);
  expect(r.content).not.toContain("PART A");
  const c = r.back.entities[0] as any;
  expect([c.center.x, c.center.y, c.r]).toEqual([50, 50, 5]);
  const kept = cut(s, { keepPlace: true }).back.entities[0] as any;
  expect([kept.center.x, kept.center.y]).toEqual([150, 100]);
});

test("inches: the file is in inches by itself, and says so", () => {
  const r = cut(make([box(0, 0, 254, 127)], { units: "architectural" }));
  expect(r).toMatchObject({ units: "in", width: 10, height: 5 });
  expect(r.content).toMatch(/\$INSUNITS\r\n\s*70\r\n\s*1\r\n/);
  expect(cut(make([box(0, 0, 254, 127)], { units: "architectural" }), { units: "mm" }).width).toBe(254);
});

test("loose lines and arcs that meet become one closed outline", () => {
  const s = make([line(0, 0, 100, 0), line(100, 50, 100, 0), { kind: "arc", center: { x: 50, y: 50 }, r: 50, start: 0, end: Math.PI }, line(0, 50, 0, 0)]);
  const r = cut(s);
  expect(r).toMatchObject({ ready: true, parts: 1, openLines: 0 });
  expect(r.kinds).toEqual(["LWPOLYLINE"]);
  const e = r.back.entities[0] as PolylineEntity;
  expect(e.closed).toBe(true);
  expect(e.points).toHaveLength(4);
  const arcs = primsOf(e).filter((p) => p.t === "arc");
  expect(arcs).toHaveLength(1);
  expect(arcs[0].t === "arc" && arcs[0].r).toBeCloseTo(50, 6);
});

test("an open outline is found with its gap, and closed when asked", () => {
  const s = make([line(0, 0, 100, 0), line(100, 0, 100, 50), line(100, 50, 0, 50), line(0, 50, 0, 0.4)]);
  const r = check(s);
  expect(r.ready).toBe(false);
  expect(todo(r)).toEqual(["open"]);
  expect(r.problems[0].message).toContain("0.4 mm");
  const fixed = cut(s, { gap: 0.5 });
  expect(fixed).toMatchObject({ ready: true, parts: 1 });
  expect(fixed.problems[0]).toMatchObject({ type: "gap", fixed: true });
  expect((fixed.back.entities[0] as PolylineEntity).points).toHaveLength(4);
  expect(execute(s, "cut.check", { gap: 50 }).ok).toBe(false);
});

test("two gaps in one outline are one or two faults, and a lone line is said to be one", () => {
  const r = check(make([line(0, 0, 100, 0), line(100, 0.3, 100, 50), line(100, 50, 0, 50), line(0, 50, 0, 0)]));
  expect(todo(r)).toEqual(["open"]);
  expect(check(make([line(0, 0, 100, 0)])).problems[0].message).toContain("engraved");
});

test("lines that meet three at a time can't be an outline", () => {
  const r = check(make([box(0, 0, 100, 100), line(0, 200, 50, 200), line(50, 200, 50, 250), line(50, 200, 90, 180)]));
  expect(todo(r)).toEqual(["open"]);
  expect(r.problems[0].message).toContain("3 shapes meet");
});

test("what is drawn twice goes in once, also when it was drawn in another way", () => {
  const s = make([box(0, 0, 100, 50), box(0, 0, 100, 50), line(0, 0, 100, 0), circle(50, 25, 10), circle(50, 25, 10)]);
  const r = cut(s);
  expect(r).toMatchObject({ ready: true, parts: 1, holes: 1 });
  expect(r.kinds).toEqual(["CIRCLE", "LWPOLYLINE"]);
  expect(r.problems[0]).toMatchObject({ type: "doubled", fixed: true });
  expect(r.problems[0].ids).toHaveLength(3);
});

test("a shared edge, a line half on another, and an arc on a circle are cut twice", () => {
  expect(todo(check(make([box(0, 0, 100, 50), box(100, 0, 100, 50)])))).toEqual(["doubled"]);
  expect(todo(check(make([box(0, 0, 100, 50), line(20, 0, 60, 0)])))).toContain("doubled");
  expect(todo(check(make([circle(0, 0, 50), { kind: "arc", center: { x: 0, y: 0 }, r: 50, start: 0.3, end: 1 }])))).toContain("doubled");
  // Beside each other is fine.
  expect(check(make([box(0, 0, 100, 50), box(106, 0, 100, 50)]))).toMatchObject({ ready: true, parts: 2 });
});

test("crossing outlines are found, holes and parts inside holes are not", () => {
  expect(todo(check(make([box(0, 0, 100, 100), circle(100, 50, 20)])))).toEqual(["crossing"]);
  expect(todo(check(make([{ kind: "polygon", points: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }] }])))).toEqual(["crossing"]);
  expect(check(make([box(0, 0, 100, 100), box(10, 10, 80, 80), circle(50, 50, 20)]))).toMatchObject({ ready: true, parts: 2, holes: 1 });
});

test("layers: only the chosen ones, hidden and unplotted ones not by themselves", () => {
  const layers = ["Cut: outside", "Notes", "Hidden", "Güide"].map((name, i) => ({ id: `l${i}`, name, visible: i !== 2, locked: false, scale: 1, color: i ? undefined : "#ff0000", ...(i === 3 ? { plot: false } : {}) }));
  const s = make([{ ...box(0, 0, 10, 10), layerId: "l0" }, { ...box(20, 0, 10, 10), layerId: "l1" }, { ...box(40, 0, 10, 10), layerId: "l2" }, { ...circle(60, 5, 5), layerId: "l3" }], { layers, activeLayerId: "l0" });
  expect(check(s).parts).toBe(2);
  const r = cut(s, { layers: ["Cut: outside"] });
  expect(r.parts).toBe(1);
  expect(r.back.layers.map((l: any) => l.name)).toContain("Cut_ outside");
  expect(cut(s, { layers: ["Güide"] }).back.layers.map((l: any) => l.name)).toContain("Güide");
  expect(cut(s, { ids: [s.doc.entities[2].id] }).parts).toBe(1);
  expect(execute(s, "export.cut", { layers: ["nope"] }).ok).toBe(false);
  // The same line on two layers would be cut twice.
  const both = make([{ ...box(0, 0, 10, 10), layerId: "l0" }, { ...box(0, 0, 10, 10), layerId: "l1" }], { layers, activeLayerId: "l0" });
  expect(new Set(todo(check(both)))).toEqual(new Set(["doubled"]));
});

test("ellipses and free curves become arcs that stay within a hundredth of a millimetre", () => {
  const curves: Part<Entity>[] = [
    { kind: "ellipse", center: { x: 0, y: 0 }, rx: 200, ry: 60, rotation: 0.4 },
    { kind: "spline", mode: "interpolated", closed: true, points: [{ x: 500, y: 0 }, { x: 650, y: 40 }, { x: 700, y: 150 }, { x: 560, y: 120 }, { x: 470, y: 200 }] },
  ];
  const s = make(curves);
  const r = cut(s, { keepPlace: true });
  expect(r).toMatchObject({ ready: true, parts: 2 });
  expect(r.kinds).toEqual(["LWPOLYLINE", "LWPOLYLINE"]);
  r.back.entities.forEach((e: Entity, i: number) => {
    const prims = primsOf(e);
    expect(prims.length).toBeLessThan(200);
    const [p] = primsOf(s.doc.entities[i], s.index.ctx);
    const [a, b] = p.t === "ell" ? [p.start, p.start + p.sweep] : p.t === "curve" ? [p.u0, p.u1] : [0, 0];
    for (let k = 0; k < 500; k++) {
      const q = primPoint(p, a + ((b - a) * k) / 500);
      expect(Math.min(...prims.map((x) => closestOnPrim(x, q).distance))).toBeLessThan(0.015);
    }
  });
});

test("an old round hole of short straight lines becomes a circle; an octagon does not", () => {
  const ring = (n: number, r: number) => Array.from({ length: n }, (_, i) => ({ x: 100 + r * Math.cos((i * 2 * Math.PI) / n), y: 100 + r * Math.sin((i * 2 * Math.PI) / n) }));
  const plate = (hole: { x: number; y: number }[]): Part<Entity> => ({ kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }], holes: [hole] });
  const r = cut(make([plate(ring(140, 40))]));
  expect(r.kinds).toEqual(["CIRCLE", "LWPOLYLINE"]);
  expect((r.back.entities[0] as any).r).toBeCloseTo(40, 3);
  expect(r.problems[0]).toMatchObject({ type: "facets", fixed: true });
  expect(cut(make([plate(ring(8, 40))])).kinds).toEqual(["LWPOLYLINE", "LWPOLYLINE"]);
});

test("a hole cut out with subtract is a circle in the file", () => {
  const s = make([box(0, 0, 300, 200), circle(150, 100, 40)]);
  execute(s, "boolean", { op: "subtract", ids: s.doc.entities.map((e) => e.id) });
  const r = cut(s);
  expect(r).toMatchObject({ ready: true, parts: 1, holes: 1 });
  expect(r.kinds).toEqual(["CIRCLE", "LWPOLYLINE"]);
});

test("symbols, tables, guides, revision marks and dashed lines", () => {
  const symbols = [{ id: "sym", name: "Bracket", origin: { x: 0, y: 0 }, entities: [{ id: "a", layerId: L, ...box(0, 0, 40, 20) } as Entity, { id: "b", layerId: L, ...circle(20, 10, 4) } as Entity] }];
  const s = make([{ kind: "symbol", symbolId: "sym", position: { x: 10, y: 10 }, rotation: 0, scaleX: 2, scaleY: 2 }, { kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } }], { symbols });
  execute(s, "draw.table", { at: [200, 200], rows: [["A", "1"], ["B", "2"]], lines: "grid" });
  const r = cut(s);
  expect(r).toMatchObject({ ready: true, parts: 1, holes: 1, width: 80, height: 40 });
  expect(r.problems.map((p: any) => p.type)).toEqual(["drawing"]);
  expect(todo(check(make([box(0, 0, 100, 100), { ...line(0, 50, 100, 50), style: { dash: "center" } } as Part<Entity>])))).toEqual(expect.arrayContaining(["dashed"]));
});

test("nothing to cut is refused in words", () => {
  const r = execute(make([text]), "export.cut", {});
  expect(r.ok).toBe(false);
  expect(!r.ok && r.error.message).toContain("nothing to cut");
  expect(check(make([])).ready).toBe(false);
});
