// Cut lists of walls as CAD programs plot them: the color of a wall first, then the outlines of its boards, then labels and trims over them. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { colorAt, colorNamed, hexOf, makeCutList, readCutPage, sheetColors } from "../src/state/cutList";
import { GRAY, OAK, inch } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

// Every sheet is drawn and read as pixels, which takes a slow machine seconds.
setDefaultTimeout(30_000);

const listOf = async (s: Sheet, options = {}) => {
  const pdf = await openPdfHere(pdfOf(s).slice());
  const page = await readCutPage(pdf, 1);
  return makeCutList([page], colorNamed(sheetColors([page]), "oak")[0], { scale: 48, ...options });
};
type List = Awaited<ReturnType<typeof listOf>>;
const counted = (l: List) => l.pieces.filter((p) => !p.out);
const sizes = (l: List) => l.sizes.map((s) => [inch(s.width), inch(s.height), s.count]);
const doubts = (l: List) => counted(l).flatMap((p) => (p.doubt ? [[inch(p.width), inch(p.height), p.doubt]] : []));

/** A sheet with a color key. */
const keyed = () => new Sheet().board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS");
/** The color of a wall without a line around it. */
const paint = (s: Sheet, x: number, y: number, w: number, h: number, rgb = OAK) => s.board(x, y, w, h, rgb, true);
/** Outlines of boards 60" x 8" with joints of 1/2", `rows` from the bottom, each a list of widths. */
const boards = (s: Sheet, rows: number[][], [x0, y0] = [0, 0]) => {
  for (const [i, row] of rows.entries()) {
    let x = x0;
    for (const w of row) {
      s.rect(x, y0 + i * 8.5, w, 8);
      x += w + 0.5;
    }
  }
  return s;
};
const wall = () => {
  const s = keyed();
  paint(s, 0, 0, 241.5, 42);
  return boards(s, Array.from({ length: 5 }, () => [60, 60, 60, 60]));
};

test("a label over the joints and the end of a wall hides no board", async () => {
  const s = wall();
  // White, over the corners of four boards, and one over the end of the wall with a whole board's end beneath.
  s.board(45, 6, 34, 12, "1 1 1", true).text([62, 12], "OAK", 6);
  s.board(220, 16, 40, 10, "1 1 1", true).text([240, 21], "TYP.", 6);
  const l = await listOf(s);
  expect(sizes(l)).toEqual([[60, 8, 20]]);
});

test("where outlines run on past the color of the wall, the color ends the boards", async () => {
  const s = keyed();
  paint(s, 0, 0, 211.5, 42);
  const l = await listOf(boards(s, Array.from({ length: 5 }, () => [60, 60, 60, 60])));
  expect(sizes(l)).toEqual([[60, 8, 15], [30, 8, 5]]);
});

test("gray lines of the floor and the ground across boards don't cut them", async () => {
  const s = wall();
  for (const y of [3, 21, 38]) s.ops.push("0.6 G 0.3 w"), s.line([-20, y], [260, y], 0.3);
  expect(sizes(await listOf(s))).toEqual([[60, 8, 20]]);
});

test("an old layout under the new color of a wall is not counted", async () => {
  const s = keyed();
  paint(s, 0, 0, 241.5, 42);
  // The old one, 3" off, is covered by the paint of the new one.
  boards(s, Array.from({ length: 5 }, () => [57, 60, 60, 60]), [0, -0.5]);
  paint(s, 0, -1, 241.5, 43);
  const l = await listOf(boards(s, Array.from({ length: 5 }, () => [60, 60, 60, 60])));
  expect(sizes(l)).toEqual([[60, 8, 20]]);
});

test("a trim that laps over an edge leaves the whole board in the list and is told", async () => {
  const s = wall();
  // 1" of the last board of every row is under a gray trim.
  s.board(240.5, -4, 6, 50, GRAY);
  const l = await listOf(s);
  expect(sizes(l)).toEqual([[60, 8, 20]]);
  expect(doubts(l).map(([w, h, why]) => [w, h, String(why).slice(0, 38)])).toEqual(Array.from({ length: 5 }, () => [60, 8, "Something laps a little over its edge."]));
});

test("a row of which a band shows only a strip is counted, and told", async () => {
  const s = wall();
  // Of the bottom row 2" show above the band.
  s.board(-4, -4, 250, 10, GRAY);
  const l = await listOf(s);
  expect(l.count).toBe(20);
  expect(sizes(l)).toEqual([[60, 8, 16], [60, 2, 4]]);
  expect(doubts(l)).toHaveLength(4);
  expect(doubts(l)[0][2]).toContain('Its outline goes on beneath, to 60" x 8"');
});

test("narrow ends of rows beyond a window count", async () => {
  const s = keyed();
  paint(s, 0, 0, 181, 42);
  boards(s, Array.from({ length: 5 }, () => [60, 60, 60]));
  // A window down to 4" before the end of the wall.
  s.board(90, 8.25, 87, 25.5, "0.8 0.9 1");
  const l = await listOf(s);
  expect(sizes(l).filter(([w]) => w < 5)).toEqual([[4, 8, 3]]);
  expect(l.count).toBe(15);
});

test("a small bit of the color in a picture is a logo, told and left out, and can be kept", async () => {
  const s = wall();
  const [o, g] = ["8c5933", "e0e0e0"];
  s.picture(600, 100, 40, 40, [[g, g, g, g], [g, o, g, g], [g, g, g, g], [g, g, g, g]]);
  const l = await listOf(s);
  expect(l.count).toBe(20);
  const out = l.areas.filter((a) => a.out);
  expect(out).toHaveLength(1);
  expect(out[0].why).toContain("probably a logo");
  expect((await listOf(s, { keep: [out[0].letter] })).count).toBe(21);
});

test("boards and large panels of one color are told apart, with the areas for a list of each", async () => {
  const s = wall();
  boards(s, []);
  for (let i = 0; i < 3; i++) s.board(400 + i * 48.5, 0, 48, 96, OAK);
  const l = await listOf(s);
  expect(l.count).toBe(23);
  const [board, large] = [20, 3].map((k) => l.areas.find((a) => a.pieces === k)!.letter);
  const told = l.checks.find((c) => c.text.startsWith("Two kinds"))!.text;
  expect(told).toContain('20 panels about 8" across');
  expect(told).toContain(`leave out areas ${large} for the boards, or ${board} for the others`);
  // One kind alone says nothing.
  expect((await listOf(wall())).checks.some((c) => c.text.startsWith("Two kinds"))).toBe(false);
});

test("a written size that is not the drawn one is in the list, and told", async () => {
  const s = keyed();
  for (let i = 0; i < 4; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, i === 2 ? '47 1/2"' : '48"');
  const l = await listOf(s);
  expect(sizes(l)).toEqual([[48, 30, 3], [47.5, 30, 1]]);
  expect(doubts(l)).toEqual([[47.5, 30, 'It is written 47 1/2" wide, but drawn 48". The written size is in the list.']]);
});

test("boards that end beside a label with a name are no color key", async () => {
  const s = keyed();
  // The label's middle is at a joint, so the two boards beside it reach it.
  paint(s, 0, 0, 24, 42);
  boards(s, Array.from({ length: 5 }, () => [24])).text([50, 16.6], "GRAY PANELS", 7);
  const pdf = await openPdfHere(pdfOf(s).slice());
  const page = await readCutPage(pdf, 1);
  expect(sheetColors([page]).filter((c) => c.name).map((c) => c.name)).toEqual(["OAK PANELS", "GRAY PANELS"]);
  expect(makeCutList([page], colorNamed(sheetColors([page]), "oak")[0], { scale: 48 }).count).toBe(5);
});

test("the window counts a color with the same shade that a saved job has", async () => {
  // Browsers paint a page a little differently: a job knows a color by its name or its code, not by the pixels.
  const s = keyed();
  boards(s, Array.from({ length: 5 }, () => [24]));
  for (let i = 0; i < 4; i++) s.board(200 + i * 48.5, 0, 48, 30, "0.31 0.52 0.47");
  const page = await readCutPage(await openPdfHere(pdfOf(s).slice()), 1);
  const colors = sheetColors([page]);
  expect(colors.some((c) => c.name) && colors.some((c) => !c.name)).toBe(true);
  for (const c of colors) expect(colorNamed(colors, c.name ?? hexOf(c.rgb))[0]).toMatchObject({ rgb: c.rgb, spread: c.spread });
  const board = page.sheet.shapes.find((q) => q.closed && q.fill && q.fill !== "#ffffff")!;
  const at = { x: (board.pts[0].x + board.pts[2].x) / 2, y: (board.pts[0].y + board.pts[2].y) / 2 };
  const picked = colorAt(page, at)!;
  expect(colorNamed(colors, picked.name ?? hexOf(picked.rgb))[0]).toMatchObject({ rgb: picked.rgb, spread: picked.spread });
});
