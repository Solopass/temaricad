// Parts laid out on sheets: nothing overlaps, nothing is lost or mirrored, and the files say where the sheet lies.
import { expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { importDxf } from "../src/io/dxfCodec";
import { checkCut } from "../src/io/cutShapes";
import { cutSheets, usualGap, usualMargin } from "../src/io/cutSheets";
import { type NestChoice, type NestPart, nestParts, turned } from "../src/kernel/nest";
import { pointInRing } from "../src/kernel/regionOps";
import type { CadDocument, Entity } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";

type Part<T> = T extends Entity ? Omit<T, "id" | "layerId"> & { layerId?: string } : never;
const L = "layer-1";
let n = 0;
const make = (shapes: Part<Entity>[], more: Partial<CadDocument> = {}) => new Session({ ...newDocument(), units: "mm", ...more, entities: shapes.map((e) => ({ id: `s${++n}`, layerId: L, ...e }) as Entity) });
const box = (x: number, y: number, w: number, h: number, layerId = L): Part<Entity> => ({ kind: "rect", center: { x: x + w / 2, y: y + h / 2 }, width: w, height: h, rotation: 0, cornerRadius: 0, layerId });
const circle = (x: number, y: number, r: number): Part<Entity> => ({ kind: "circle", center: { x, y }, r });
const line = (x: number, y: number, u: number, v: number, layerId = L): Part<Entity> => ({ kind: "line", a: { x, y }, b: { x: u, y: v }, layerId });

const partOf = (...rings: Vec2[][]): NestPart => {
  const xs = rings.flat().map((p) => p.x);
  const ys = rings.flat().map((p) => p.y);
  return { rings, extra: [], box: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) } };
};
const rect = (w: number, h: number, x = 0, y = 0): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const O: NestChoice = { width: 1000, height: 2000, margin: 10, gap: 12, turn: "half", copies: 1 };

const toEdge = (p: Vec2, a: Vec2, b: Vec2) => {
  const [ux, uy] = [b.x - a.x, b.y - a.y];
  const f = Math.max(0, Math.min(1, ((p.x - a.x) * ux + (p.y - a.y) * uy) / (ux * ux + uy * uy || 1)));
  return Math.hypot(p.x - a.x - ux * f, p.y - a.y - uy * f);
};
const crosses = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => {
  const s = (p: Vec2, q: Vec2, r: Vec2) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return s(a, b, c) * s(a, b, d) < 0 && s(c, d, a) * s(c, d, b) < 0;
};
/** Worked out apart from the program's own grid: every part on the sheet, and the gap between any two. */
function proven(parts: NestPart[], o: NestChoice) {
  const nest = nestParts(parts, o);
  for (const sheet of nest.sheets) {
    const laid = sheet.map((q) => parts[q.part].rings.map((r) => r.map((p) => { const t = turned(p, q.turn); return { x: t.x + q.dx, y: t.y + q.dy }; })));
    for (const p of laid.flat(2)) {
      expect(p.x).toBeGreaterThan(o.margin - 1e-6);
      expect(p.y).toBeGreaterThan(o.margin - 1e-6);
      expect(p.x).toBeLessThan(o.width - o.margin + 1e-6);
      expect(p.y).toBeLessThan(o.height - o.margin + 1e-6);
    }
    for (let i = 0; i < laid.length; i++)
      for (let k = i + 1; k < laid.length; k++) {
        let least = Infinity;
        for (const r of laid[i]) for (const s of laid[k]) r.forEach((a, x) => s.forEach((c, y) => {
          const [b, d] = [r[(x + 1) % r.length], s[(y + 1) % s.length]];
          least = crosses(a, b, c, d) ? 0 : Math.min(least, toEdge(a, c, d), toEdge(b, c, d), toEdge(c, a, b), toEdge(d, a, b));
        }));
        expect(least).toBeGreaterThan(o.gap - 1e-6);
        // Never inside the material of the other.
        const solid = (p: Vec2, r: Vec2[][]) => r.filter((x) => pointInRing(p, x)).length % 2 === 1;
        expect(solid(laid[i][0][0], laid[k]) || solid(laid[k][0][0], laid[i])).toBe(false);
      }
  }
  expect(nest.sheets.flat()).toHaveLength((parts.length - nest.tooLarge.length) * o.copies);
  return nest;
}

test("rectangles that fill the sheet to the last millimetre do fit", () => {
  // 980 across: two of 484 and a gap of 12. 1980 along: three of 652 and two gaps.
  expect(proven([partOf(rect(484, 652))], { ...O, copies: 6 }).sheets).toHaveLength(1);
  expect(proven([partOf(rect(484, 652))], { ...O, copies: 7 }).sheets).toHaveLength(2);
  expect(proven([partOf(rect(484.1, 652))], { ...O, copies: 6 }).sheets).toHaveLength(2);
});

test("the grain: a long part is only laid across when quarter turns are allowed", () => {
  const long = partOf(rect(1500, 300));
  expect(nestParts([long], O).tooLarge).toEqual([{ part: 0, turned: true }]);
  expect(nestParts([partOf(rect(2500, 300))], O).tooLarge).toEqual([{ part: 0, turned: false }]);
  const any = proven([long], { ...O, turn: "any" });
  expect(any.sheets[0][0].turn % 2).toBe(1);
  const mixed = [long, partOf(rect(300, 700)), partOf(rect(200, 500))];
  for (const p of proven(mixed, { ...O, width: 2000, copies: 4 }).sheets.flat()) expect(p.turn % 2).toBe(0);
  for (const p of proven(mixed, { ...O, width: 2000, copies: 4, turn: "none" }).sheets.flat()) expect(p.turn).toBe(0);
});

test("parts reach into each other: triangles, L shapes and large holes", () => {
  const tri = partOf([{ x: 0, y: 0 }, { x: 900, y: 0 }, { x: 0, y: 900 }]);
  // Two boxes of 900 don't fit in 980 x 980.
  expect(proven([tri], { ...O, height: 1000, copies: 2 }).sheets).toHaveLength(1);
  const ell = partOf([{ x: 0, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 200 }, { x: 200, y: 200 }, { x: 200, y: 900 }, { x: 0, y: 900 }]);
  expect(proven([ell, partOf(rect(600, 600))], { ...O, height: 950 }).sheets).toHaveLength(1);
  const frame = partOf(rect(900, 900), rect(700, 700, 100, 100));
  expect(proven([frame, partOf(rect(600, 600))], { ...O, height: 950 }).sheets).toHaveLength(1);
});

test("many odd shapes, upright and lying sheets: always the gap, the edge and every part", () => {
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const [width, height] of [[1220, 2440], [2440, 1220], [600, 400]]) {
    const parts = Array.from({ length: 14 }, () => {
      const k = 3 + Math.floor(random() * 7);
      const size = Math.min(width, height) * (0.1 + random() * 0.3);
      return partOf(Array.from({ length: k }, (_, i) => { const r = size * (0.3 + random() * 0.7); return { x: Math.cos((i / k) * 6.283) * r + 5000, y: Math.sin((i / k) * 6.283) * r - 300 }; }));
    });
    for (const turn of ["half", "any"] as const) proven(parts, { width, height, margin: 12, gap: 12.7, turn, copies: 2 });
  }
}, 30_000);

const run = (s: Session, a = {}) => execute(s, "export.cutsheets", a) as any;
const files = (r: any) => unzipSync(Buffer.from(r.data.base64, "base64"));

test("the files: 0,0 is the corner of the sheet, holes and pockets go with their part, nothing is mirrored", () => {
  const { layers } = newDocument();
  const one = make([box(5000, 5000, 400, 300), circle(5050, 5050, 10), box(5100, 5200, 320, 20, "p")], { layers: [...layers, { ...layers[0], id: "p", name: "Shelf", cut: { kind: "pocket", depth: 9 } }] });
  const r = run(one, { turn: "none" });
  expect(r.ok).toBe(true);
  expect(r.data).toMatchObject({ units: "mm", parts: 1, sheets: [{ file: "Sheet 1 of 1.dxf", parts: 1 }], sheet: { width: 1220, height: 2440, margin: 12, space: 12 } });
  const zip = files(r);
  expect(Object.keys(zip).sort()).toEqual(["Picture of the sheets.svg", "READ ME FIRST.txt", "Sheet 1 of 1.dxf"]);
  const back = importDxf(strFromU8(zip["Sheet 1 of 1.dxf"])).doc;
  expect(back.entities).toHaveLength(3);
  const hole = back.entities.find((e) => e.kind === "circle") as any;
  expect([hole.center.x, hole.center.y].map((v) => +v.toFixed(3))).toEqual([62, 62]);
  expect(back.layers.some((l) => l.name === "Shelf_pocket_9mm")).toBe(true);
  expect(strFromU8(zip["READ ME FIRST.txt"])).toContain("Not everything is cut through");
});

test("a turned part keeps its arcs, and one in a hole is cut before the hole", () => {
  const half: Part<Entity>[] = [line(0, 0, 800, 0), { kind: "arc", center: { x: 400, y: 0 }, r: 400, start: 0, end: Math.PI }];
  const s = make([...half.slice(1), line(0, 0, 800, 0)]);
  const r = checkCut(s.doc, s.index.ctx, {});
  const laid = cutSheets(r, { ...O, copies: 4, width: 850, height: 2000 });
  expect(laid.sheets).toHaveLength(1);
  // Half circles face each other, so that four take less than four times their height.
  expect(laid.sheets[0].paths.every((p) => p.points.some((q) => q.bulge))).toBe(true);
  const f = make([box(0, 0, 900, 900), box(100, 100, 700, 700), box(2000, 0, 600, 600)]);
  const inside = cutSheets(checkCut(f.doc, f.index.ctx, {}), { ...O, height: 950 });
  expect(inside.sheets).toHaveLength(1);
  expect(inside.sheets[0].paths.map((p) => p.depth).sort()).toEqual([0, 1, 2]);
});

test("what can't be laid out is said, and no file is made", () => {
  expect(run(make([box(0, 0, 1500, 300)])).error.message).toContain("does fit when parts may be turned a quarter");
  expect(run(make([line(0, 0, 100, 0)])).error.message).toContain("not ready to cut");
  expect(run(make([])).ok).toBe(false);
  expect(run(make([box(0, 0, 50, 50)]), { cutter: 20, space: 10 }).error.message).toContain('"space"');
  expect(run(make([box(0, 0, 50, 50)]), { copies: 500, width: 100, height: 100, turn: "none" }).data.sheets).toHaveLength(500);
  const layers = [...newDocument().layers, { ...newDocument().layers[0], id: "e", name: "Mark", cut: { kind: "engrave" as const, depth: 1 } }];
  expect(run(make([box(0, 0, 100, 100), box(200, 0, 100, 100), line(50, 50, 250, 50, "e")], { layers })).error.message).toContain("more than one part");
  const stray = run(make([box(0, 0, 100, 100), line(500, 50, 600, 50, "e")], { layers }));
  expect(stray.data.warnings[0]).toContain("no part");
});

test("the usual room: half an inch for a router, twice a wide cutter, less for a beam", () => {
  expect(usualGap("in", 6.35)).toBeCloseTo(12.7);
  expect(usualGap("in", 12.7)).toBeCloseTo(25.4);
  expect(usualGap("mm", 0)).toBe(6);
  expect(usualMargin("in", 6.35)).toBeCloseTo(12.7);
  expect(usualMargin("mm", 6)).toBe(12);
  expect(usualMargin("mm", 0)).toBe(6);
});
