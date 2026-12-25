// export.cut and cut.check: only what is cut goes into the file, and what a shop would send back is said.
import { expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { importDxf, pairs } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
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

test("closing a gap keeps the edges square: they get longer or shorter, and don't turn", () => {
  const corners = (list: any[]) => {
    const r = cut(make(list), { gap: 0.5 });
    expect(r).toMatchObject({ ready: true, parts: 1 });
    expect(r.notes).toBeUndefined();
    return (r.back.entities[0] as PolylineEntity).points.map((p) => [+p.x.toFixed(4), +p.y.toFixed(4)]).sort().join(" ");
  };
  const square = "0,0 0,50 100,0 100,50";
  // The right side stops short of the top edge, or runs past it; the loop is walked from every side.
  for (const top of [49.6, 50.4]) {
    const lines = [line(0, 0, 100, 0), line(100, 0, 100, top), line(100, 50, 0, 50), line(0, 50, 0, 0)];
    for (let i = 0; i < 4; i++) expect(corners([...lines.slice(i), ...lines.slice(0, i)])).toBe(square);
  }
  // Both edges stop short, and an edge in two parts.
  expect(corners([line(0, 0, 100, 0), line(100, 0, 100, 49.8), line(99.7, 50, 0, 50), line(0, 50, 0, 0)])).toBe(square);
  // Side by side, no corner can close it, so a short line does.
  expect(corners([line(0, 0, 100, 0), line(100, 0, 100, 25), line(100.4, 25, 100.4, 50), line(100.4, 50, 0, 50), line(0, 50, 0, 0)])).toBe("0,0 0,50 100,0 100,25 100.4,25 100.4,50");
});

test("a missing corner is pointed out, with the area, and is still ready", () => {
  const slots = [[600, 0], [600, 300], [459, 300], [459, 150], [441, 150], [441, 300], [309, 300], [309, 150], [291, 150], [291, 300], [159, 300], [159, 150], [141, 150], [141, 300]];
  const shape = (points: number[][]): Part<Entity> => ({ kind: "polyline", closed: true, points: points.map(([x, y]) => ({ x, y })) });
  const whole = check(make([shape([[0, 0], ...slots, [0, 300]])]));
  expect(whole).toMatchObject({ ready: true, area: 600 * 300 - 3 * 18 * 150 });
  expect(whole.notes).toBeUndefined();
  const bad = check(make([shape([[0, 0], ...slots])]));
  expect(bad).toMatchObject({ ready: true, area: whole.area - (141 * 300) / 2 });
  expect(bad.notes).toHaveLength(1);
  expect(bad.notes[0].message).toContain("An edge slants: from (141 mm, 300 mm) to (0 mm, 0 mm)");
  // Turned as a whole it is just as square; a hair off square is said in its own words; a hexagon is itself.
  const turn = ([x, y]: number[]) => [x * Math.cos(0.3) - y * Math.sin(0.3), x * Math.sin(0.3) + y * Math.cos(0.3)];
  expect(check(make([shape([[0, 0], ...slots, [0, 300]].map(turn))])).notes).toBeUndefined();
  expect(check(make([shape([[0, 0], [100, 0], [100, 49.6], [0, 50]])])).notes[0].message).toContain("almost square");
  expect(check(make([shape([0, 1, 2, 3, 4, 5].map((i) => [50 * Math.cos((i * Math.PI) / 3), 50 * Math.sin((i * Math.PI) / 3)]))])).notes).toBeUndefined();
});

test("a hole's size is drawn in the same font as the other sizes in a picture", async () => {
  const { rasterize } = await import("../src/api/rasterize");
  const say = (sign: string) => rasterize(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><text x="5" y="30" font-family="Helvetica, Arial, sans-serif" font-size="24">${sign}40.00 mm</text></svg>`, 200, "white").base64;
  expect(say("⌀")).toBe(say("Ø"));
});

const kinds = (r: any) => (r.notes ?? []).map((x: any) => x.type).sort();
const rounded = (x: number, y: number, w: number, h: number, r: number): Part<Entity> => ({ ...box(x, y, w, h), cornerRadius: r }) as Part<Entity>;

test("parts too close together are told without a cutter given, and measured with one", () => {
  const apart = (d: number) => make([box(0, 0, 100, 100), box(100 + d, 0, 100, 100)]);
  const r = check(apart(2));
  expect(r.ready).toBe(true);
  expect(kinds(r)).toEqual(["space"]);
  expect(r.notes[0].message).toContain("only 2 mm apart");
  expect(check(apart(6)).notes).toBeUndefined();
  expect(kinds(check(apart(6), { cutter: 8 }))).toEqual(["space"]);
  expect(check(apart(2), { cutter: 0 }).notes).toBeUndefined();
  // Around a corner the way across counts, and a part in the hole of another is a part too.
  expect(kinds(check(make([box(0, 0, 100, 100), box(30, 30, 40, 40), box(33, 33, 34, 34)])))).toEqual(["space"]);
});

test("a cutter: narrow slots and notches, holes to drill, thin leftovers", () => {
  const slot = make([box(0, 0, 200, 100), rounded(20, 40, 60, 5, 2.5)]);
  expect(check(slot).notes).toBeUndefined();
  const r = check(slot, { cutter: "1/4\"" });
  expect(kinds(r)).toEqual(["corner", "slot"]);
  expect(r.notes[0].message).toContain("only 5 mm wide");
  expect(check(slot, { cutter: 5 }).notes).toBeUndefined();
  const notch: Part<Entity> = { kind: "polyline", closed: true, points: [[0, 0], [100, 0], [100, 50], [52, 50], [52, 20], [48, 20], [48, 50], [0, 50]].map(([x, y]) => ({ x, y })) };
  expect(kinds(check(make([notch]), { cutter: 6 }))).toEqual(["corner", "slot"]);
  const holes = check(make([box(0, 0, 200, 100), circle(50, 50, 2), circle(80, 50, 2), circle(150, 50, 10)]), { cutter: 6 });
  expect(kinds(holes)).toEqual(["drill"]);
  expect(holes.notes[0].message).toContain("2 round holes are");
  const thin = check(make([box(0, 0, 200, 100), circle(20.5, 50, 20)]));
  expect(kinds(thin)).toEqual(["thin"]);
  expect(thin.notes[0].message).toMatch(/Only 0\.5\d* mm of material/);
  // A small hole that nearly touches the edge.
  expect(kinds(check(make([box(0, 0, 254, 254), circle(3.3, 127, 3.175)])))).toEqual(["thin"]);
});

test("inside corners: those of holes and notches, not the outside of a part or what is round enough", () => {
  const corners = (shapes: Part<Entity>[]) => check(make(shapes), { cutter: 6 }).notes?.find((x: any) => x.type === "corner")?.message;
  expect(corners([box(0, 0, 200, 100)])).toBeUndefined();
  expect(corners([box(0, 0, 200, 100), box(50, 30, 40, 40)])).toContain("4 inside corners");
  expect(corners([box(0, 0, 200, 100), rounded(50, 30, 40, 40, 3)])).toBeUndefined();
  expect(corners([box(0, 0, 200, 100), rounded(50, 30, 40, 40, 1)])).toContain("4 inside corners");
  // An L has one, whichever way round it was drawn.
  const ell = [[0, 0], [100, 0], [100, 40], [40, 40], [40, 100], [0, 100]].map(([x, y]) => ({ x, y }));
  for (const points of [ell, [...ell].reverse()]) expect(corners([{ kind: "polyline", closed: true, points }])).toContain("1 inside corner is");
});

test("a groove across a part is told, whatever its layer is called; so is a pocket inside one", () => {
  const two = (name: string) => ({ layers: [...newDocument().layers, { ...newDocument().layers[0], id: "B", name }] });
  const over = check(make([box(0, 0, 300, 600), { ...box(0, 290, 300, 20), layerId: "B" } as Part<Entity>], two("Shelf")));
  expect(over.ready).toBe(true);
  expect(kinds(over)).toEqual(["depth"]);
  expect(over.notes[0].message).toContain('on layer "Shelf" lies over the edge');
  const inside = (name: string) => check(make([box(0, 0, 300, 600), { ...box(50, 290, 200, 20), layerId: "B" } as Part<Entity>], two(name)));
  expect(kinds(inside("Pocket 10"))).toEqual(["depth"]);
  expect(inside("Holes").notes).toBeUndefined();
});

const plus = (...more: [string, object][]) => ({ layers: [...newDocument().layers, ...more.map(([name, o]) => ({ ...newDocument().layers[0], id: name, name, ...o }))] });
const on = (layerId: string, e: Part<Entity>) => ({ ...e, layerId }) as Part<Entity>;

test("a groove with its depth is no hole: size, corner, area and the name in the file", () => {
  const layers = plus(["Shelf", { cut: { kind: "pocket", depth: 9.525 } }], ["Pins", { cut: { kind: "drill", depth: 12 } }], ["Screws", { cut: { kind: "drill" } }]);
  // The groove is drawn past both edges, as is usual.
  const s = make([box(0, 0, 300, 600), on("Shelf", box(-5, 290, 310, 20)), on("Pins", circle(50, 100, 3)), on("Screws", circle(50, 500, 4))], layers);
  const r = cut(s);
  expect(r).toMatchObject({ ready: true, width: 300, height: 600, parts: 1, holes: 1, layerNames: ["Shelf_pocket_9.525mm", "Pins_drill_12mm", "Screws_drill"] });
  expect(r.area).toBeCloseTo(300 * 600 - Math.PI * 16, 0);
  expect(r.notes).toBeUndefined();
  expect(r.work).toEqual([{ layer: "Shelf", work: "pocket", depth: 9.525, shapes: 1 }, { layer: "Pins", work: "drill", depth: 12, shapes: 1 }, { layer: "Screws", work: "drill", shapes: 1 }]);
  expect(r.back.layers.map((l: any) => l.name)).toEqual(expect.arrayContaining(["Shelf_pocket_9.525mm", "Pins_drill_12mm"]));
  // The part's own corner lies at 0,0, not the groove's; the part is cut last.
  expect(r.kinds.at(-1)).toBe("LWPOLYLINE");
  const last = r.back.entities.at(-1) as PolylineEntity;
  expect([Math.min(...last.points.map((p) => p.x)), Math.max(...last.points.map((p) => p.x))]).toEqual([0, 300]);
  expect(cut(s, { units: "in" }).layerNames[0]).toBe("Shelf_pocket_0.375in");
  const plain = cut(s, { plainNames: true });
  expect(plain.layerNames).toBeUndefined();
  expect(plain.back.layers.map((l: any) => l.name)).toContain("Shelf");
});

test("engraving may be open, meet and cross; the same on a layer that is cut may not", () => {
  const lines = [line(20, 20, 80, 20), line(50, 20, 50, 60), line(20, 40, 80, 45)];
  const as = (c: object) => check(make([box(0, 0, 100, 100), ...lines.map((l) => on("E", l))], plus(["E", c])));
  expect(as({ cut: { kind: "engrave", depth: 1 } })).toMatchObject({ ready: true, openLines: 0, parts: 1, holes: 0 });
  expect(as({}).ready).toBe(false);
  expect(as({ cut: { kind: "pocket", depth: 1 } }).ready).toBe(false);
});

test("what a layer's work leaves to ask: no depth, a pocket too narrow, drilling that isn't round, through over the edge", () => {
  const one = (cutAs: object | undefined, e: Part<Entity>, args = {}) => check(make([box(0, 0, 300, 600), on("P", e)], plus(["P", cutAs ? { cut: cutAs } : {}])), args);
  expect(one({ kind: "pocket" }, box(50, 50, 100, 20)).notes[0].message).toContain("not how deep");
  expect(kinds(one({ kind: "pocket", depth: 5 }, box(50, 50, 100, 4), { cutter: 6 }))).toEqual(["corner", "slot"]);
  // The corners of a groove that runs through are in the open, also when it is drawn past the edge.
  expect(one({ kind: "pocket", depth: 5 }, box(0, 50, 300, 20), { cutter: 6 }).notes).toBeUndefined();
  expect(one({ kind: "pocket", depth: 5 }, box(-5, 50, 310, 20), { cutter: 6 }).notes).toBeUndefined();
  expect(one({ kind: "pocket", depth: 5 }, box(-5, 50, 100, 20), { cutter: 6 }).notes[0].message).toContain("2 inside corners");
  expect(kinds(one({ kind: "drill" }, box(50, 50, 100, 20)))).toEqual(["drill"]);
  expect(one({ kind: "drill", depth: 5 }, circle(50, 50, 2), { cutter: 6 }).notes).toBeUndefined();
  expect(one({ kind: "through" }, box(0, 290, 300, 20)).notes[0].message).toContain("Both are cut all the way through");
});

test("a layer's work: set, changed, taken off, refused, and kept in the file", () => {
  const s = make([]);
  const run = (name: string, args: object) => execute(s, name, args as any);
  expect(run("layer.add", { name: "G", work: "pocket", depth: "3/8\"" }).ok).toBe(true);
  const g = () => s.doc.layers.find((l) => l.name === "G")!.cut;
  expect(g()).toEqual({ kind: "pocket", depth: 9.525 });
  run("layer.set", { layer: "G", depth: 5 });
  expect(g()).toEqual({ kind: "pocket", depth: 5 });
  const back = parseDocument(serializeDocument(s.doc)).doc;
  expect(back.layers.find((l: any) => l.name === "G")!.cut).toEqual({ kind: "pocket", depth: 5 });
  run("layer.set", { layer: "G", work: "through" });
  expect(g()).toEqual({ kind: "through" });
  expect(run("layer.set", { layer: "G", depth: 5 }).ok).toBe(false);
  run("layer.set", { layer: "G", work: "none" });
  expect(g()).toBeUndefined();
  expect(run("layer.add", { name: "H", depth: 5 }).ok).toBe(false);
  expect(s.doc.layers.some((l) => l.name === "H")).toBe(false);
});

test("in a file in inches, shapes drawn in mm as if they were inches are pointed out", () => {
  const units = (r: any) => (r.notes ?? []).filter((n: any) => n.type === "units");
  const inch = { units: "inches" as const };
  const I = 25.4;
  // The whole part.
  const small = check(make([box(0, 0, 8, 6), circle(1, 1, 0.1875)], inch));
  expect(units(small)).toHaveLength(1);
  expect(units(small)[0].message).toMatch(/2 shapes look 25\.4 times too small.*8 x 6 mm \(0\.315 x 0\.2362 in\)\. Was 8 x 6 in meant/);
  // Only what is in it: a groove and two holes.
  const partly = check(make([box(0, 0, 20 * I, 6 * I), box(1, 0.5, 18, 0.25), circle(2, 5, 0.09375), circle(18, 5, 0.09375)], inch));
  expect(units(partly)[0].ids).toHaveLength(3);
  // Right in inches, holes for metric screws, a larger part in mm, and files in mm.
  expect(units(check(make([box(0, 0, 8 * I, 6 * I), circle(I, I, 0.1875 * I), circle(2 * I, I, 2.5), circle(3 * I, I, 4)], inch)))).toEqual([]);
  expect(units(check(make([box(0, 0, 0.5 * I, 0.25 * I), circle(3, 3, I / 32)], inch)))).toEqual([]);
  expect(units(check(make([box(0, 0, 300, 200)], inch)))).toEqual([]);
  expect(units(check(make([box(0, 0, 8, 6)], inch), { units: "mm" }))).toEqual([]);
  expect(units(check(make([box(0, 0, 8, 6)])))).toEqual([]);
});
