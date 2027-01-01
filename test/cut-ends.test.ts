// Where a panel ends when the lines of a sheet and its color differ a little (state/cutEnds). Invented shapes only.
import { expect, test } from "bun:test";
import type { SheetPage, SheetShape } from "../src/kernel/sheetPage";
import { type Ended, cornerCut, evened, linesEndPast, linesRunDown, linesRunOn, unevenStacks } from "../src/state/cutEnds";

/** 25 mm of the building for a point of paper, so that 0.3 points are about the width of a line. */
const K = 25;
const panel = (minX: number, maxX: number, minY: number, maxY: number, o: Partial<Ended> = {}): Ended => ({ page: 1, box: { minX, maxX, minY, maxY }, ring: [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }], out: false, board: true, ...o });
const line = (x0: number, x1: number, y: number): SheetShape => ({ pts: [{ x: x0, y }, { x: x1, y }], closed: false, fill: null, stroke: "#000000" });
const filled = (minX: number, maxX: number, fill: string): SheetShape => ({ pts: panel(minX, maxX, -5, 10).ring, closed: true, fill, stroke: null });
const page = (...shapes: SheetShape[]) => ({ width: 500, height: 500, shapes, texts: [], dots: [] }) as unknown as SheetPage;
const OAK = [136, 89, 48];

test("lines that run on under the next material past the end of the color are measured", () => {
  const p = panel(0, 50, 0, 6);
  const next = filled(50.6, 80, "#dd9b46");
  expect(linesRunOn(page(next, line(0, 60, 0), line(0, 60, 6)), p, OAK, K)).toBeCloseTo(15, 0);
  // The lines stop with the color.
  expect(linesRunOn(page(next, line(0, 50, 0), line(0, 50, 6)), p, OAK, K)).toBeNull();
  // Nothing else is painted there, or it is a white label.
  expect(linesRunOn(page(line(0, 60, 0)), p, OAK, K)).toBeNull();
  expect(linesRunOn(page(filled(50.6, 80, "#ffffff"), line(0, 60, 0)), p, OAK, K)).toBeNull();
});

test("two lines that end a line's width past the counted end are measured", () => {
  const p = panel(0, 50, 0, 6);
  expect(linesEndPast(page(line(0, 50.27, 0), line(0, 50.27, 6)), p, K)).toBeCloseTo(6.75, 1);
  expect(linesEndPast(page(line(0, 50.27, 0), line(0, 80, 6)), p, K)).toBeCloseTo(6.75, 1);
  expect(linesEndPast(page(line(0, 50, 0), line(0, 50.27, 6)), p, K)).toBeNull();
  expect(linesEndPast(page(line(0, 80, 0), line(0, 80, 6)), p, K)).toBeNull();
});

test("boards above each other that nearly end together are named, and true joints are not", () => {
  const [a, b, c] = [panel(0, 18.45, 0, 6), panel(0, 18.72, 6.3, 12.3), panel(0, 30, 12.6, 18.6)];
  const uneven = unevenStacks([a, b, c], K);
  expect([...uneven.keys()]).toEqual([a, b]);
  expect(uneven.get(a)).toBeCloseTo(18.72 * K, 5);
});

test("a covered board shows what its row shows, and ends where the one above it does", () => {
  const row = [panel(0, 50, 0, 2.5), panel(50.3, 100, 0, 2.5)];
  const low = panel(100.3, 150, 0.27, 2.5);
  const above = panel(140, 151, 2.8, 9);
  const got = evened([low], [...row, low, above], K).get(low)!;
  expect(got).toEqual({ minX: 100.3, maxX: 151, minY: 0, maxY: 2.5 });
});

test("lines at both ends that run on below the color are measured", () => {
  const p = panel(0, 50, 3, 6);
  const side = (x: number, y0: number, y1: number): SheetShape => ({ pts: [{ x, y: y0 }, { x, y: y1 }], closed: false, fill: null, stroke: "#000000" });
  expect(linesRunDown(page(side(0, 2.28, 6), side(50, 0, 6)), p, K)).toBeCloseTo(18, 0);
  // One end stops with the color, or only one end has a line.
  expect(linesRunDown(page(side(0, 2.28, 6), side(50, 3, 6)), p, K)).toBeNull();
  expect(linesRunDown(page(side(0, 2.28, 6)), p, K)).toBeNull();
});

test("a corner cut out of the panel beside it is pointed out on the one drawn whole", () => {
  const p = panel(50.3, 100, 0, 6);
  const q = panel(0, 50, 0, 6, { ring: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 4 }, { x: 25, y: 4 }, { x: 25, y: 6 }, { x: 0, y: 6 }] });
  const upright: SheetShape = { pts: [{ x: 74, y: 4 }, { x: 74, y: 40 }], closed: false, fill: null, stroke: "#999999" };
  const [wide, high] = cornerCut(page(line(25, 74, 4), upright), p, [q, p], K)!;
  expect(wide).toBeCloseTo((74 - 50.3) * K, 5);
  expect(high).toBeCloseTo(2 * K, 5);
  // The window's line stops at the joint.
  expect(cornerCut(page(line(25, 50, 4), upright), p, [q, p], K)).toBeNull();
});
