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
/** A callout above a wall, its arrow on the first panel, `y` up it. */
function callout(s: Sheet, x: number, words: string, y = 20) {
  const end = x + 30 + (words.length * 0.3 * 7 * 48) / 72;
  s.text([x + 30 + (words.length * 0.3 * 7 * 48) / 144, 80], words);
  s.line([x + 20, y], [x + 20, 80]).line([x + 20, 80], [x + 20, 80]).line([x + 20, y], [end - (words.length * 0.3 * 7 * 48) / 72 - 4, 80]);
  return s.fill([[x + 20, y], [x + 22, y + 5], [x + 18, y + 5]], "0 0 0", true);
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

/** A wall painted without outlines, its joints drawn as lines, and as corrugated sheet also ribs of three hairlines every 6". */
function sheeted(s: Sheet, x: number, ribs: boolean) {
  // Painted as two triangles, as programs do, so that only the lines say where the panels are.
  s.fill([[x, 0], [x + 96.5, 0], [x + 96.5, 36]], GRAY, true).fill([[x, 0], [x + 96.5, 36], [x, 36]], GRAY, true);
  for (const at of [x, x + 48.5]) {
    s.dim(at, at + 48, -14, '48"');
    for (const e of [at, at + 48]) s.line([e, 0], [e, 36], 0.4);
  }
  for (const y of [0, 12, 24, 36]) s.line([x, y], [x + 96.5, y], 0.4);
  if (ribs) for (let y = 3; y < 36; y += 6) for (const d of [0, 0.5, 1]) s.line([x, y + d], [x + 96.5, y + d], 0);
  return s.dim(0, 12, x - 14, '12"', true);
}

test("ribs are no joints, and they settle the type of a ribbed wall that has no callout", async () => {
  const s = new Sheet(48);
  [true, false, true, false].forEach((ribs, i) => sheeted(s, i * 200, ribs));
  callout(s, 0, "RIBBED # M5:", 33);
  callout(s, 200, "RIBBED # M6:", 33);
  TWINS.forEach((name, i) => s.board(900, 400 - i * 20, 20, 12, GRAY).text([926 + (name.length * 0.3 * 7 * 48) / 72, 406 - i * 20], name));
  const pages = await pagesOf(s.text([200, -40], `SCALE: 1/4" = 1'-0"`));
  const [m5, m6] = namedColors(pages).map((c) => makeCutList(pages, c));
  // Two ribbed walls of 2 x 3 panels, and the plain wall that nothing settles, counted with the first and marked.
  expect([m5.count, m6.count]).toEqual([18, 6]);
  expect(m5.sizes.every((z) => Math.abs(z.height - 12 * 25.4) < 15)).toBe(true);
  expect(m5.pieces.filter((p) => !p.out && p.doubt && p.type === "M5 or M6")).toHaveLength(6);
});

test("a ribbed sheet painted in parts is one panel, straight across the crests of its wavy end", async () => {
  const s = new Sheet(48);
  for (const y of [0, 12, 24]) {
    // Each row in two shapes with no line between them, the first as wavy at its end as the profile.
    s.fill([[0, y], [30, y], [30, y + 12], [0, y + 12], [0, y + 9], [3, y + 9], [3, y + 3], [0, y + 3]], GRAY, true);
    s.board(30, y, 18, 12, GRAY, true);
    for (const d of [0, 0.5, 1]) for (const up of [3, 9]) s.line([0, y + up + d], [48, y + up + d], 0);
  }
  for (const y of [0, 12, 24, 36]) s.line([0, y], [48, y], 0.4);
  for (const x of [0, 48]) s.line([x, 0], [x, 36], 0.4);
  TWINS.forEach((name, i) => s.board(900, 400 - i * 20, 20, 12, GRAY).text([926 + (name.length * 0.3 * 7 * 48) / 72, 406 - i * 20], name));
  const pages = await pagesOf(s.dim(0, 48, -14, '48"').dim(0, 12, -14, '12"', true).text([200, -40], `SCALE: 1/4" = 1'-0"`));
  const list = makeCutList(pages, namedColors(pages)[0]);
  expect(list.sizes.map((z) => [Math.round(z.width / 25.4), Math.round(z.height / 25.4), z.count, z.rect])).toEqual([[48, 12, 3, true]]);
});

test("a double joint line down a whole painted wall divides the sheets it crosses", async () => {
  const s = new Sheet(48);
  for (const y of [0, 12, 24, 36]) {
    s.rect(0, y, 72, 12).board(0, y, 72, 12, GRAY, true);
    for (const d of [0, 0.5, 1]) for (const up of [3, 9]) s.line([0, y + up + d], [72, y + up + d], 0);
  }
  for (const y of [0, 12, 24, 36, 48]) s.line([0, y], [72, y]);
  for (const x of [0, 24, 24.4, 72]) s.line([x, 0], [x, 48]);
  TWINS.forEach((name, i) => s.board(900, 400 - i * 20, 20, 12, GRAY).text([926 + (name.length * 0.3 * 7 * 48) / 72, 406 - i * 20], name));
  const pages = await pagesOf(s.dim(0, 72, -14, '72"').dim(0, 12, -14, '12"', true).text([200, -40], `SCALE: 1/4" = 1'-0"`));
  const list = makeCutList(pages, namedColors(pages)[0]);
  expect(list.sizes.map((z) => [Math.round(z.width / 25.4), Math.round(z.height / 25.4), z.count]).sort((a, b) => a[0] - b[0])).toEqual([[24, 12, 4], [48, 12, 4]]);
});
