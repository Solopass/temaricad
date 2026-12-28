// Boards that a sheet draws only in part, twice, or a hair off: around windows, under later paint, where a program rounded. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { colorNamed, makeCutList, readCutPage, sheetColors } from "../src/state/cutList";
import { GRAY, OAK, inch } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

// Every sheet is drawn and read as pixels, which takes a slow machine seconds.
setDefaultTimeout(30_000);

const listOf = async (s: Sheet) => {
  const page = await readCutPage(await openPdfHere(pdfOf(s).slice()), 1);
  return makeCutList([page], colorNamed(sheetColors([page]), "oak")[0], { scale: 48 });
};
type List = Awaited<ReturnType<typeof listOf>>;
const sizes = (l: List) => l.sizes.map((s) => [inch(s.width), inch(s.height), s.count]);
const GLASS = "0.8 0.9 1";

const keyed = () => new Sheet().board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS");
const paint = (s: Sheet, x: number, y: number, w: number, h: number) => s.board(x, y, w, h, OAK, true);
/** A panel as many programs plot it: two triangles without a line, then its outline. */
const plotted = (s: Sheet, x: number, y: number, w: number, h: number) => s.fill([[x, y], [x + w, y], [x, y + h]], OAK, true).fill([[x + w, y], [x + w, y + h], [x, y + h]], OAK, true).rect(x, y, w, h);
/** Whole boards 60" x 8" with joints of 1/2" in all rows but those left out. */
const rows = (s: Sheet, n: number, but: number[] = []) => {
  for (let r = 0; r < n; r++) if (!but.includes(r)) for (let c = 0; c < 4; c++) s.rect(c * 60.5, r * 8.5, 60, 8);
  return s;
};

test("a board notched by windows on both sides is one board, although its lines stop at the windows", async () => {
  const s = keyed();
  paint(s, 0, 0, 241.5, 42);
  rows(s, 5, [2]);
  s.rect(0, 17, 60, 8).rect(181.5, 17, 60, 8);
  // Two windows reach 5" up into the third row, and between them a board goes down to the joint.
  s.board(40, 8.25, 40, 13.75, GLASS, true).board(100, 8.25, 40, 13.75, GLASS, true);
  // The second row beside the windows was drawn whole. Of the third the sheet draws what is above the windows, and a line between them.
  s.poly([[60.5, 22], [60.5, 25], [120.5, 25], [120.5, 22]], "S").line([80, 17], [100, 17]);
  s.poly([[121, 22], [121, 25], [181, 25], [181, 17], [140, 17]], "S");
  const l = await listOf(s);
  const third = l.pieces.filter((p) => !p.out && Math.abs(inch(p.width) - 60) < 0.2 && p.shape.length > 4);
  // The one between the windows has its foot, and the one beside them its corner.
  expect(third.filter((p) => inch(p.height) === 8).length).toBeGreaterThanOrEqual(2);
  expect(l.sizes.some((q) => inch(q.height) === 3)).toBe(false);
});

test("the line of a smaller outline under the paint of a larger panel doesn't divide it", async () => {
  const s = keyed();
  for (let c = 0; c < 4; c++) for (const r of [0, 1]) plotted(s, c * 60.5, r * 30.5, 60, 30);
  // Drawn as 35" first, then the paint of the rest was laid over its end.
  plotted(s, 0, 61, 35, 20);
  s.fill([[34.6, 61], [60, 61], [34.6, 85]], OAK, true).fill([[60, 61], [60, 85], [34.6, 85]], OAK, true);
  s.poly([[34.6, 81], [34.6, 85], [60, 85], [60, 61], [34.6, 61]], "S");
  // A gray band over the top of both.
  s.board(0, 81, 60, 8, GRAY);
  expect(sizes(await listOf(s))).toEqual([[60, 30, 8], [60, 20, 1]]);
});

test("boards drawn a hair short of the whole ones are whole boards, and that is told", async () => {
  const s = keyed();
  paint(s, 0, 0, 241.5, 76);
  for (let r = 0; r < 9; r++) for (let c = 0; c < 4; c++) s.rect(c * 60.5, r * 8.5, c === 2 && r % 2 ? 59.89 : 60, 8);
  const l = await listOf(s);
  expect(sizes(l)).toEqual([[60, 8, 36]]);
  expect(l.checks.map((c) => c.text).join(" ")).toContain('4 boards (P-1) are drawn up to 1/8" shorter or longer than the whole boards.');
});

test("a cut board that is clearly shorter keeps its size", async () => {
  const s = keyed();
  paint(s, 0, 0, 241.5, 76);
  for (let r = 0; r < 9; r++) for (let c = 0; c < 4; c++) s.rect(c * 60.5, r * 8.5, c === 3 && r % 2 ? 59.75 : 60, 8);
  expect(sizes(await listOf(s))).toEqual([[60, 8, 32], [59.75, 8, 4]]);
});

test("two boards whose outlines lie over each other are counted and marked", async () => {
  const s = keyed();
  paint(s, 0, 0, 241.5, 42);
  rows(s, 5, [4]);
  // A window reaches into the top row, and its boards were drawn from both ends, 10" too long together.
  s.rect(0, 34, 60, 8).rect(181.5, 34, 60, 8).rect(60.5, 34, 65, 8).rect(115.5, 34, 65.5, 8);
  const l = await listOf(s);
  expect(l.pieces.filter((p) => p.doubt?.startsWith("Its outline and the one beside it lie partly over each other"))).toHaveLength(2);
  expect(l.count).toBe(20);
});

test("ends of boards beneath a panel of another color are no panels of that color", async () => {
  const s = keyed();
  // Gray boards were drawn 6" too far, and then an oak panel painted over their ends.
  s.board(0, 0, 120.5, 101.5, GRAY, true);
  for (const x of [114.5, 175, 235.5, 296]) plotted(s, x, 0, 60, 101.5);
  for (let r = 0; r < 12; r++) s.rect(0, r * 8.5, 60, 8).rect(60.5, r * 8.5, 60, 8);
  expect(sizes(await listOf(s))).toEqual([[60, 101.5, 4]]);
});
