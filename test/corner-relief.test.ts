// corners.relieve: room for square corners where a round cutter goes. Whether they fit is worked out apart from the
// code that makes them: a cutter is moved over the opening, and the whole square opening must get cut.
import { describe, expect, test } from "bun:test";
import { unzipSync } from "fflate";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { importDxf } from "../src/io/dxfCodec";
import { bulgeArc, closestOnPrim, type Prim } from "../src/kernel/prims";
import { pointInRing } from "../src/kernel/regionOps";
import { cutPaths, flatPath } from "../src/kernel/cutPaths";
import type { Entity, PolylineEntity } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";

const start = () => {
  const s = new Session(newDocument());
  run(s, "doc.set", { units: "mm" });
  return s;
};
const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const get = (s: Session, id: string) => s.doc.entities.find((e) => e.id === id) as PolylineEntity;
const rect = (s: Session, id: string, x: number, y: number, w: number, h: number, more = {}) => run(s, "draw.rect", { id, from: [x, y], to: [x + w, y + h], ...more });
const poly = (s: Session, id: string, points: number[][]) => run(s, "draw.polyline", { id, points, closed: true });

/** Points of the square opening that a cutter leaves uncut when it stays inside the drawn outline. */
function uncut(s: Session, square: Vec2[], cutter: number, around: number, step = 0.4) {
  const paths = cutPaths(s.doc, s.index.ctx).paths.filter((p) => p.closed);
  const prims = paths.flatMap((p) => p.points.map((a, i): Prim => (a.bulge ? bulgeArc(a, p.points[(i + 1) % p.points.length], a.bulge) : { t: "seg", a, b: p.points[(i + 1) % p.points.length] })));
  const rings = paths.map(flatPath);
  const [xs, ys] = [square.map((p) => p.x), square.map((p) => p.y)];
  const box = { x0: Math.min(...xs) - around, x1: Math.max(...xs) + around, y0: Math.min(...ys) - around, y1: Math.max(...ys) + around };
  const free: Vec2[] = [];
  const places: Vec2[] = [];
  for (let x = box.x0; x <= box.x1; x += step) for (let y = box.y0; y <= box.y1; y += step) places.push({ x, y });
  // Along a round line the cutter runs at its own distance, which a grid would miss.
  for (const p of prims) if (p.t === "arc") for (let k = 0; k < 32; k++) places.push({ x: p.c.x + (p.r - cutter / 2) * Math.cos(k * Math.PI / 16), y: p.c.y + (p.r - cutter / 2) * Math.sin(k * Math.PI / 16) });
  for (const q of places) {
    // Waste: inside an even number of outlines.
    if (rings.filter((r) => pointInRing(q, r)).length % 2) continue;
    if (prims.every((p) => closestOnPrim(p, q).distance >= cutter / 2 - 0.02)) free.push(q);
  }
  const left: Vec2[] = [];
  for (let x = box.x0 + around + 0.05; x < box.x1 - around; x += 0.5) for (let y = box.y0 + around + 0.05; y < box.y1 - around; y += 0.5) {
    const q = { x, y };
    // Half a step of the grid is all that may be missing.
    if (pointInRing(q, square) && !free.some((c) => (c.x - x) ** 2 + (c.y - y) ** 2 <= (cutter / 2 + step * 0.75) ** 2)) left.push(q);
  }
  return left;
}
const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];

describe("a slot in a plate", () => {
  const plate = (w: number, h: number) => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    rect(s, "S", 50, 30, w, h);
    return s;
  };

  test("a cutter leaves the corners, and with dogbones or T-bones it doesn't", () => {
    expect(uncut(plate(40, 18), box(50, 30, 40, 18), 6, 0).length).toBeGreaterThan(3);
    for (const style of ["dogbone", "tbone"]) {
      const s = plate(40, 18);
      expect(run(s, "corners.relieve", { cutter: 6, style })).toMatchObject({ corners: 4, [`${style}s`]: 4, changed: ["S"] });
      expect(uncut(s, box(50, 30, 40, 18), 6, 0)).toEqual([]);
      expect(run(s, "cut.check", { cutter: 6 }).notes).toBeUndefined();
      expect(run(s, "cut.check", { cutter: 6 })).toMatchObject({ ready: true, parts: 1, holes: 1, width: 200, height: 100 });
      expect(get(s, "P").kind as string).toBe("rect");
    }
  });

  test("a dogbone reaches the corner and no further, 3.2 mm wide for a cutter of 3 mm", () => {
    const s = plate(40, 18);
    run(s, "corners.relieve", { cutter: 3 });
    const e = get(s, "S");
    const i = e.points.findIndex((p) => p.x === 50 && p.y === 30);
    const arc = bulgeArc(e.points[i], e.points[i + 1], e.bulges![i]);
    expect(arc.r).toBeCloseTo(1.6, 6);
    expect(arc.c.x).toBeCloseTo(50 + 1.6 / Math.SQRT2, 6);
    expect(arc.c.y).toBeCloseTo(30 + 1.6 / Math.SQRT2, 6);
  });

  test("T-bones go into the long sides, and the short ones stay whole", () => {
    const s = plate(40, 18);
    run(s, "corners.relieve", { cutter: 6, style: "tbone" });
    const flat = flatPath(cutPaths(s.doc, s.index.ctx).paths.find((p) => p.ids[0] === "S")!);
    expect(Math.min(...flat.map((p) => p.x))).toBeCloseTo(50, 6);
    expect(Math.min(...flat.map((p) => p.y))).toBeLessThan(27.3);
  });

  test("where two dogbones don't fit side by side they become T-bones, and where the cutter doesn't fit nothing changes", () => {
    const s = plate(60, 8);
    expect(run(s, "corners.relieve", { cutter: 6.35 })).toMatchObject({ corners: 4, tbones: 4, switched: 4 });
    expect(uncut(s, box(50, 30, 60, 8), 6.35, 0, 0.25)).toEqual([]);
    const t = plate(60, 6);
    expect(() => run(t, "corners.relieve", { cutter: 6.35 })).toThrow(/doesn't fit in there/);
    // Exactly as wide as the cutter is enough.
    expect(run(t, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 4, tbones: 4 });
  });

  test("undo, taking it out again, and another cutter", () => {
    const s = plate(40, 18);
    const area = run(s, "cut.check").area;
    run(s, "corners.relieve", { cutter: 6 });
    expect(run(s, "cut.check").area).toBeLessThan(area);
    expect(run(s, "cut.check").sizes[1]).toBe("hole: 40 mm x 18 mm, with extra room in 4 corners, middle at (70 mm, 39 mm)");
    // Done once is done.
    expect(() => run(s, "corners.relieve", { cutter: 6 })).toThrow(/no inside corners/);
    // Bitten out for a narrower cutter.
    expect(() => run(s, "corners.relieve", { cutter: 10 })).toThrow(/narrower cutter/);
    expect(run(s, "corners.relieve", { remove: true, at: [[50, 30]] })).toEqual({ square: 1 });
    expect(run(s, "corners.relieve", { remove: true })).toEqual({ square: 3 });
    expect(get(s, "S").points).toHaveLength(4);
    expect(run(s, "cut.check").area).toBe(area);
    run(s, "corners.relieve", { cutter: 6, style: "tbone" });
    expect(run(s, "corners.relieve", { remove: true, ids: ["S"] })).toEqual({ square: 4 });
    expect(run(s, "cut.check").area).toBe(area);
    expect(() => run(s, "corners.relieve", { remove: true })).toThrow(/no corners with extra room/);
  });

  test("only some corners, and a dimension stays on its corner", () => {
    const s = plate(40, 18);
    run(s, "draw.dim", { type: "horizontal", from: [50, 30], to: [90, 30], offset: -20, attach: ["S"] });
    expect(run(s, "corners.relieve", { cutter: 6, at: [[50, 30], [90.2, 30]] })).toMatchObject({ corners: 2 });
    const d = s.doc.entities.find((e) => e.kind === "dimension") as any;
    expect(d.refs.map((r: any) => r?.entityId)).toEqual(["S", "S"]);
    expect(d.points.slice(0, 2)).toEqual([{ x: 50, y: 30 }, { x: 90, y: 30 }]);
  });

  test("the file holds the bites as arcs, and they are known again when it is opened", () => {
    const s = plate(40, 18);
    run(s, "corners.relieve", { cutter: 6 });
    const back = new Session(importDxf(run(s, "export.cut").content).doc);
    expect(run(back, "cut.check", { cutter: 6 })).toMatchObject({ ready: true, parts: 1, holes: 1 });
    expect(run(back, "corners.relieve", { remove: true })).toEqual({ square: 4 });
  });
});

test("parts laid out on sheets keep the room in their corners", () => {
  const s = start();
  rect(s, "P", 0, 0, 200, 100);
  rect(s, "S", 50, 30, 40, 18);
  run(s, "corners.relieve", { cutter: 6 });
  const { base64, sheets } = run(s, "export.cutsheets", { width: 500, height: 500, copies: 2, units: "mm" });
  const files = unzipSync(Buffer.from(base64, "base64"));
  const dxf = Object.keys(files).filter((n) => n.endsWith(".dxf"));
  expect([sheets.length, dxf.length]).toEqual([1, 1]);
  const back = new Session(importDxf(new TextDecoder().decode(files[dxf[0]])).doc);
  expect(run(back, "cut.check")).toMatchObject({ ready: true, parts: 2, holes: 2 });
  expect(run(back, "corners.relieve", { remove: true })).toEqual({ square: 8 });
});

describe("which corners", () => {
  test("notches of a part count, its outside corners don't, either way round", () => {
    const comb = [[0, 0], [200, 0], [200, 100], [120, 100], [120, 60], [100, 60], [100, 100], [0, 100]];
    for (const points of [comb, [...comb].reverse()]) {
      const s = start();
      poly(s, "C", points);
      expect(run(s, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 2, dogbones: 2 });
      expect(uncut(s, box(100, 60, 20, 39), 6, 0)).toEqual([]);
      expect(run(s, "corners.relieve", { remove: true })).toEqual({ square: 2 });
      const t = start();
      poly(t, "C", points);
      expect(run(t, "corners.relieve", { cutter: 6, style: "tbone" })).toMatchObject({ corners: 2, tbones: 2 });
      expect(uncut(t, box(100, 60, 20, 39), 6, 0)).toEqual([]);
    }
  });

  test("slanted corners: wide and narrow ones get a dogbone the cutter fits in, very narrow ones are left", () => {
    // 60 degrees at (50, 30), 120 at (90, 30).
    const h = 40 * Math.sin(Math.PI / 3);
    const hole = [[50, 30], [100, 30], [120, 30 + h], [70, 30 + h]];
    for (const style of ["dogbone", "tbone"]) {
      const s = start();
      rect(s, "P", 0, 0, 200, 100);
      poly(s, "H", hole);
      expect(run(s, "corners.relieve", { cutter: 6, style })).toMatchObject({ corners: 4, dogbones: 4 });
      expect(uncut(s, hole.map(([x, y]) => ({ x, y })), 6, 0)).toEqual([]);
      expect(run(s, "corners.relieve", { remove: true })).toEqual({ square: 4 });
    }
    const t = start();
    rect(t, "P", 0, 0, 200, 100);
    poly(t, "H", [[50, 20], [150, 20], [150, 50]]);
    expect(run(t, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 2, left: [{ at: { x: 50, y: 20 }, why: "it is narrower than 45 degrees" }] });
  });

  test("pockets get it, engravings don't, and a groove that runs out over the edge only inside the part", () => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    run(s, "layer.add", { name: "Dado", work: "pocket", depth: 6 });
    rect(s, "G", -5, 40, 100, 18, { layer: "Dado" });
    expect(run(s, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 2, changed: ["G"] });
    run(s, "corners.relieve", { remove: true });
    run(s, "layer.set", { layer: "Dado", work: "engrave" });
    expect(() => run(s, "corners.relieve", { cutter: 6 })).toThrow(/no inside corners/);
  });

  test("a hole kept in a polyline, and only the chosen shapes", () => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    rect(s, "A", 20, 20, 30, 30);
    rect(s, "B", 100, 20, 30, 30);
    const [id] = run(s, "boolean", { op: "subtract", ids: ["P", "A", "B"] }).created;
    expect(run(s, "corners.relieve", { cutter: 6, at: [[20, 20], [100, 20]] })).toMatchObject({ corners: 2 });
    expect(get(s, id).holes!.map((h) => h.length)).toEqual([6, 6]);
    expect(run(s, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 6 });
    expect(run(s, "corners.relieve", { remove: true })).toEqual({ square: 8 });
    expect(get(s, id).points).toHaveLength(4);
    const t = start();
    rect(t, "P", 0, 0, 200, 100);
    rect(t, "A", 20, 20, 30, 30);
    rect(t, "B", 100, 20, 30, 30);
    expect(run(t, "corners.relieve", { cutter: 6, ids: ["B"] })).toMatchObject({ corners: 4, changed: ["B"] });
  });

  test("loose lines become one outline", () => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    for (const [from, to] of [[[50, 30], [90, 30]], [[90, 60], [90, 30]], [[90, 60], [50, 60]], [[50, 60], [50, 30]]]) run(s, "draw.line", { from, to });
    expect(run(s, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 4, joined: 1 });
    expect(s.doc.entities).toHaveLength(2);
    expect(uncut(s, box(50, 30, 40, 30), 6, 0)).toEqual([]);
    run(s, "undo");
    expect(s.doc.entities).toHaveLength(5);
  });

  test("a side with an extra point in it counts as one side", () => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    poly(s, "H", [[50, 30], [51, 30], [90, 30], [90, 60], [50, 60]]);
    expect(run(s, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 4, dogbones: 4 });
    expect(uncut(s, box(50, 30, 40, 30), 6, 0)).toEqual([]);
  });
});

describe("what is left alone, and said", () => {
  test("curved sides, corners rounded too little, symbols, locked shapes and doubles", () => {
    const why = (draw: (s: Session) => void) => {
      const s = start();
      rect(s, "P", 0, 0, 200, 100);
      draw(s);
      const before = JSON.stringify(s.doc.entities);
      const r = execute(s, "corners.relieve", { cutter: 6 });
      if (!r.ok) expect(JSON.stringify(s.doc.entities)).toBe(before);
      return r.ok ? (r.data as any).left?.map((x: any) => x.why).join() : r.error.message;
    };
    expect(why((s) => rect(s, "S", 50, 30, 40, 30, { cornerRadius: 2 }))).toContain("already rounded");
    expect(why((s) => run(s, "draw.add", { entity: { kind: "polyline", points: [{ x: 50, y: 30 }, { x: 90, y: 30 }], closed: true, bulges: [0, 1] } }))).toContain("one of its sides is curved");
    expect(why((s) => { rect(s, "S", 50, 30, 40, 30); run(s, "lock", { ids: ["S"], locked: true }); })).toContain("it is locked");
    expect(why((s) => { rect(s, "S", 50, 30, 40, 30); rect(s, "T", 50, 30, 40, 30); })).toContain("drawn twice");
  });

  test("a finger too thin for bites from both sides keeps its material", () => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    // 3 mm between two slots: dogbones of 6 mm reach 0.9 mm in from each side, T-bones 3.1 mm.
    rect(s, "A", 50, 30, 20, 30);
    rect(s, "B", 73, 30, 20, 30);
    expect(run(s, "corners.relieve", { cutter: 6 })).toMatchObject({ corners: 8, dogbones: 8, thin: [expect.stringContaining("of material is left")] });
    run(s, "corners.relieve", { remove: true });
    const r = run(s, "corners.relieve", { cutter: 6, style: "tbone" });
    expect(r.corners).toBe(8);
    expect(run(s, "cut.check").ready).toBe(true);
    expect(uncut(s, box(50, 30, 20, 30), 6, 0)).toEqual([]);
  });

  test("a corner beside the edge of the part doesn't break through it", () => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    rect(s, "A", 0.5, 30, 30, 30);
    const r = run(s, "corners.relieve", { cutter: 6 });
    expect(run(s, "cut.check").ready).toBe(true);
    expect(r).toMatchObject({ corners: 4, dogbones: 2, tbones: 2 });
  });

  test("odd values", () => {
    const s = start();
    rect(s, "P", 0, 0, 200, 100);
    expect(() => run(s, "corners.relieve")).toThrow(/width of the cutter/);
    expect(() => run(s, "corners.relieve", { cutter: 0 })).toThrow(/0.5 to 100/);
    expect(() => run(s, "corners.relieve", { cutter: 6, at: [] })).toThrow(/at/);
    expect(() => run(s, "corners.relieve", { cutter: 6 })).toThrow(/no inside corners/);
    rect(s, "S", 50, 30, 25.4, 25.4);
    expect(run(s, "corners.relieve", { cutter: "1/4 in" })).toMatchObject({ corners: 4 });
    const radii = new Set((get(s, "S") as Entity & PolylineEntity).bulges!.flatMap((b, i, all) => (b ? [bulgeArc(get(s, "S").points[i], get(s, "S").points[(i + 1) % all.length], b).r.toFixed(3)] : [])));
    expect([...radii]).toEqual(["3.334"]);
  });
});
