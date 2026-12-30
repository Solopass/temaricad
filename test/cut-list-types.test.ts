// Panel types that are painted in one color, told apart by the callouts that point at the walls. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type CutFixes, noFixes } from "../src/kernel/cutFixes";
import { colorNamed, makeCutList, namedColors, oneOfAll, readCutPage, sheetColors, togetherLists } from "../src/state/cutList";
import { GRAY, OAK } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(30_000);

/** A wall of two panels 48" x 36" with its sizes, its left end at x. */
function wall(s: Sheet, x: number) {
  for (const at of [x, x + 48.5]) s.board(at, 0, 48, 36, GRAY).dim(at, at + 48, -14, '48"');
  return s.dim(0, 36, x - 14, '36"', true);
}
/** A callout above a wall, its arrow on the first panel. */
function callout(s: Sheet, x: number, words: string) {
  const end = x + 30 + (words.length * 0.3 * 7 * 48) / 72;
  s.text([x + 30 + (words.length * 0.3 * 7 * 48) / 144, 80], words);
  s.line([x + 20, 20], [x + 20, 80]).line([x + 20, 80], [x + 20, 80]).line([x + 20, 20], [end - (words.length * 0.3 * 7 * 48) / 72 - 4, 80]);
  return s.fill([[x + 20, 20], [x + 22, 25], [x + 18, 25]], "0 0 0", true);
}
function sheet(names: [string, string], says: (string | null)[], second = GRAY): Sheet {
  const s = new Sheet(48);
  says.forEach((words, i) => { wall(s, i * 200); if (words) callout(s, i * 200, words); });
  names.forEach((name, i) => s.board(900, 400 - i * 20, 20, 12, i ? second : GRAY).text([926 + (name.length * 0.3 * 7 * 48) / 72, 406 - i * 20], name));
  return s.text([200, -40], `SCALE: 1/4" = 1'-0"`);
}
const pagesOf = async (s: Sheet) => [await readCutPage(await openPdfHere(pdfOf(s)), 1)];
const TWINS: [string, string] = ["RIBBED M5 SUEDE", "RIBBED M6 SLATE"];

test("two types of the key in one color are listed apart by their callouts, and the rest is asked about", async () => {
  const pages = await pagesOf(sheet(TWINS, ["RIBBED # M5:", "RIBBED # M6:", null]));
  const colors = namedColors(pages);
  expect(colors.map((c) => c.name)).toEqual(TWINS);
  const [m5, m6] = colors.map((c) => oneOfAll(pages, c, {}).list!);
  // The wall without a callout is counted once, with the first, and marked.
  expect([m5.count, m6.count]).toEqual([4, 2]);
  expect(m5.pieces.filter((p) => !p.out && p.doubt).map((p) => p.type)).toEqual(["M5 or M6", "M5 or M6"]);
  expect(m6.checks.map((c) => c.text).join()).toContain("could be M5 or M6");
  expect(togetherLists(pages, colors.map((c) => oneOfAll(pages, c, {}))).checks.map((c) => c.text).join()).not.toContain("counted twice");
  // The same by its name alone, as a job asks for it.
  expect(makeCutList(pages, colorNamed(sheetColors(pages), "M6")[0]).count).toBe(2);
});

test("a type given by hand holds for the rest of its wall", async () => {
  const pages = await pagesOf(sheet(TWINS, ["RIBBED # M5:", "RIBBED # M6:", null]));
  const before = makeCutList(pages, namedColors(pages)[0]);
  const open = before.pieces.find((p) => !p.out && p.doubt)!;
  const fixes: CutFixes = { ...noFixes({ name: "a.pdf", bytes: 1, print: "0".repeat(16) }), panels: [{ panel: open.key, type: "M6" }] };
  const [m5, m6] = namedColors(pages).map((c) => makeCutList(pages, c, { fixes }));
  expect([m5.count, m6.count]).toEqual([2, 4]);
  expect([...m5.pieces, ...m6.pieces].filter((p) => !p.out && p.doubt)).toEqual([]);
});

test("a type the key doesn't have gets its own numbers, and nothing is left out", async () => {
  const pages = await pagesOf(sheet(["RIBBED M5 SUEDE", "SMOOTH M1 OAK"], ["RIBBED # M2:", null], OAK));
  const list = makeCutList(pages, colorNamed(sheetColors(pages), "M5")[0]);
  expect(list.count).toBe(4);
  expect(list.sizes.map((s) => s.type).sort()).toEqual(["M2", "M5"]);
});

test("without a callout the types stay one list, and it says so", async () => {
  const pages = await pagesOf(sheet(TWINS, [null, null]));
  expect(namedColors(pages)).toHaveLength(1);
  const list = makeCutList(pages, namedColors(pages)[0]);
  expect(list.count).toBe(4);
  expect(list.checks.map((c) => c.text).join()).toContain("nothing on the walls says which is which");
});
