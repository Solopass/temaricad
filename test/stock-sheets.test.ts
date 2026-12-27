// How many full sheets rectangles need, and how they lie on them.
import { expect, test } from "bun:test";
import { type StockChoice, type StockPiece, stockSheets } from "../src/kernel/stockSheets";

const inch = (v: number) => v * 25.4;
const sheet = (w: number, h: number, o: Partial<StockChoice> = {}): StockChoice => ({ width: inch(w), height: inch(h), gap: 0, margin: 0, lay: "same", ...o });
const piece = (w: number, h: number, count: number): StockPiece => ({ width: inch(w), height: inch(h), count });
/** Counts the sheets and makes sure that every piece is there once, on the sheet, and clear of the others. */
function lay(pieces: StockPiece[], o: StockChoice) {
  const s = stockSheets(pieces, o);
  const count = pieces.map(() => 0);
  for (const l of s.layouts) for (const [i, p] of l.places.entries()) {
    count[p.piece] += l.times;
    const q = pieces[p.piece];
    const as = p.turned ? [q.height, q.width] : [q.width, q.height];
    expect([p.w, p.h].map((v) => +v.toFixed(3))).toEqual(as.map((v) => +v.toFixed(3)));
    expect(Math.min(p.x, p.y)).toBeGreaterThanOrEqual(o.margin - 1e-6);
    expect(p.x + p.w).toBeLessThanOrEqual(s.width - o.margin + 1e-6);
    expect(p.y + p.h).toBeLessThanOrEqual(s.height - o.margin + 1e-6);
    for (const r of l.places.slice(i + 1)) expect(p.x + p.w + o.gap <= r.x + 1e-6 || r.x + r.w + o.gap <= p.x + 1e-6 || p.y + p.h + o.gap <= r.y + 1e-6 || r.y + r.h + o.gap <= p.y + 1e-6).toBe(true);
  }
  expect(count).toEqual(pieces.map((p, i) => (s.tooLarge.some((t) => t.piece === i) ? 0 : p.count)));
  expect(s.layouts.reduce((k, l) => k + l.times, 0)).toBe(s.sheets);
  expect(s.least).toBeLessThanOrEqual(s.sheets);
  return s;
}

test("pieces that fill a sheet to the edge fit, and with a cutter between them no longer", () => {
  const four = [piece(48, 24, 8)];
  expect(lay(four, sheet(48, 96))).toMatchObject({ sheets: 2, least: 2, layouts: [{ times: 2 }] });
  expect(lay(four, sheet(48, 96, { gap: inch(0.25) }))).toMatchObject({ sheets: 3, least: 3 });
  // With a margin only one of them is left on each.
  expect(lay(four, sheet(48, 96, { margin: inch(0.5) }))).toMatchObject({ sheets: 8, least: 8, tooLarge: [] });
  expect(lay([piece(96, 48, 1)], sheet(48, 96, { margin: inch(0.5) })).tooLarge).toEqual([{ piece: 0, turned: false }]);
});

test("different sizes share a sheet", () => {
  // 60 + 36 along the sheet, 30 + 18 across it.
  const s = lay([piece(60, 30, 4), piece(36, 30, 4), piece(60, 18, 4), piece(36, 18, 4)], sheet(48, 96));
  expect(s).toMatchObject({ sheets: 4, least: 4 });
});

test("pieces lie the same way unless they may be turned", () => {
  const mixed = [piece(90, 40, 2), piece(40, 90, 2)];
  const same = lay(mixed, sheet(48, 96));
  expect(same.sheets).toBe(2);
  expect(same.tooLarge).toHaveLength(1);
  expect(same.tooLarge[0].turned).toBe(true);
  expect(lay(mixed, sheet(48, 96, { lay: "any" }))).toMatchObject({ sheets: 4, tooLarge: [] });
  expect(lay([piece(200, 40, 1)], sheet(48, 96, { lay: "any" }))).toMatchObject({ sheets: 0, layouts: [], tooLarge: [{ piece: 0, turned: false }] });
});

test("sizes that are the same under two numbers are laid out together, and nothing is no sheet", () => {
  expect(lay([piece(48, 24, 2), piece(48, 24, 2)], sheet(48, 96)).sheets).toBe(1);
  expect(lay([], sheet(48, 96))).toMatchObject({ sheets: 0, tooLarge: [] });
  expect(lay([piece(10, 10, 0)], sheet(48, 96)).sheets).toBe(0);
});

test("a long mixed list comes close to the fewest sheets there can be", () => {
  // Always the same invented list.
  let seed = 7;
  const next = (k: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % k;
  const pieces = Array.from({ length: 40 }, () => piece(12 + next(400) / 8, 8 + next(240) / 8, 1 + next(9)));
  const o = sheet(60, 144, { gap: inch(0.25), margin: inch(0.25) });
  const s = lay(pieces, o);
  const area = pieces.reduce((a, p) => a + p.width * p.height * p.count, 0) / (o.width * o.height);
  expect(s.sheets).toBeGreaterThanOrEqual(Math.ceil(area));
  expect(s.sheets).toBeLessThanOrEqual(Math.ceil(1.2 * area));
}, 30_000);
