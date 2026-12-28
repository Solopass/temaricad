// What a cut list says about sheets to buy, and what a panel sheet often has that must not be counted or mixed up: hatched
// pieces, sizes that are nearly the same, and written sizes that aren't the drawn ones. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type CutStock, readCutFixes } from "../src/kernel/cutFixes";
import { type CutListOptions, colorNamed, makeCutList, namedColors, oneOfAll, readCutPage, sheetColors, togetherLists } from "../src/state/cutList";
import { allWorkbook, cutWorkbook } from "../src/state/cutListFiles";
import { gapShift, stockOf, stockSoon, trimShift } from "../src/state/cutStock";
import { stockPdf } from "../src/state/cutStockFiles";
import { GRAY, OAK, cutSheet, inch } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(30_000);

const pagesOf = async (s: Sheet) => [await readCutPage(await openPdfHere(pdfOf(s)), 1)];
const listOf = async (s: Sheet, color = "oak", o: CutListOptions = {}) => {
  const pages = await pagesOf(s);
  return makeCutList(pages, colorNamed(sheetColors(pages), color)[0], o);
};
const stock = (more: Partial<CutStock> = {}): CutStock => ({ width: 48 * 25.4, height: 96 * 25.4, ...more });
const textOf = (book: Uint8Array) => Object.values(unzipSync(book)).map((b) => strFromU8(b)).join("\n");
const keyed = () => new Sheet(48).board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS");

test("the sheets to buy come with everything that number assumes", async () => {
  // Twelve of 48 x 24 and three of 30 x 24.
  const none = await listOf(cutSheet());
  expect(stockOf(none)).toBeNull();
  expect(none.checks.map((c) => c.text).join()).toContain("Give the size of a full sheet");
  const s = stockOf(await listOf(cutSheet(), "oak", { stock: stock(), waste: 10 }))!;
  expect(s.sheets).toBe(5);
  const said = s.notes.join("\n");
  for (const t of ['5 full sheets of 48" x 96" for 15 panels', 'so 1/4" is assumed', "Still open: how much is trimmed", "Nobody said how much is trimmed", "all lie the same way, with their", "Folded edges were not given", "10% waste is not added"]) expect(said).toContain(t);
  const all = stockOf(await listOf(cutSheet(), "oak", { stock: stock({ gap: 0, margin: 0, turn: true }), fold: { left: 0, right: 0, top: 0, bottom: 0 } }))!;
  expect(all.sheets).toBe(4);
  expect(all.notes.join()).not.toMatch(/assumed|Nobody|not given|Still open/);
  expect(all.notes.join()).toContain("A cutter always takes some");
});

test("how much may be trimmed before more sheets are needed", async () => {
  // Pieces of 48 x 24 and 30 x 24 on 97 x 49: two in a row and two rows with 1/4" between them leave 3/8" on each edge.
  const size = { width: 97 * 25.4, height: 49 * 25.4 };
  const l = await listOf(cutSheet(), "oak", { stock: size });
  const now = stockOf(l)!;
  expect(now.sheets).toBe(4);
  expect(now.notes.join()).toContain('room for 3/8" on each edge');
  const s = (await trimShift(l, now))!;
  expect(s.ask).toContain('with up to 3/8" off each edge it stays at 4 full sheets, with 1/2" it takes ');
  // The same as when that is given.
  const more = stockOf(await listOf(cutSheet(), "oak", { stock: { ...size, margin: 12.7 } }))!;
  expect(more.sheets).toBeGreaterThan(4);
  expect(s.short).toBe(`With 1/2" off each edge it is ${more.sheets} full sheets.`);
  expect(more.notes.join()).toContain('1/2" trimmed off or kept free along each edge of a sheet, as given');
  expect((await gapShift(l, now))!.ask).toBe("");
  // Panels as wide as the sheet don't fit any more, and that is said instead of a smaller number.
  const tight = await listOf(cutSheet(), "oak", { stock: { width: 48 * 25.4, height: 29 * 25.4 } });
  const t = (await trimShift(tight, stockOf(tight)!))!;
  expect(t.ask).toMatch(/with 1\/8" it takes \d+ full sheets? without \d+ panels that no longer fit \(P-1/);
  // Plenty of room.
  const wide = await listOf(cutSheet(), "oak", { stock: { width: 60 * 25.4, height: 110 * 25.4 } });
  expect(await trimShift(wide, stockOf(wide)!)).toMatchObject({ ask: expect.stringContaining('up to 1" off each edge the number stays'), short: "" });
});

test("panels larger than a sheet are named and not in the number", async () => {
  const l = await listOf(cutSheet(), "oak", { stock: { width: 36 * 25.4, height: 40 * 25.4 } });
  const s = stockOf(l)!;
  expect(s.notes[0]).toContain("for 3 panels");
  expect(s.notes.join()).toContain("larger than a sheet: P-1 (11 panels");
});

test("the window gets the same answer in short steps, or stops", async () => {
  const l = await listOf(cutSheet(), "oak", { stock: stock({ gap: 3 }) });
  const s = await stockSoon(l);
  expect(s).toEqual(stockOf(l));
  expect(await stockSoon(await listOf(cutSheet()))).toBeNull();
});

test("the spreadsheet has a tab for the sheets, for one color and for all, and the shop a PDF", async () => {
  const pages = await pagesOf(cutSheet());
  const l = makeCutList(pages, namedColors(pages)[0], { stock: stock() });
  const xml = textOf(cutWorkbook(l, "Oak"));
  for (const t of ['<sheet name="Sheets to buy"', "Sheets cut like it", "P-1 x ", "is assumed"]) expect(xml).toContain(t);
  expect(textOf(cutWorkbook(makeCutList(pages, namedColors(pages)[0], {}), "Oak"))).not.toContain("Sheets to buy");
  const [oak, gray] = namedColors(pages);
  const all = togetherLists(pages, [oneOfAll(pages, oak, { stock: stock() }), oneOfAll(pages, gray, {})]);
  const both = textOf(allWorkbook(all));
  for (const t of ["Full sheets to buy", "no sheet size given", '<sheet name="Sheets to buy"']) expect(both).toContain(t);
  const pdf = await openPdfHere(stockPdf(l, "Oak", stockOf(l)!));
  const words = (await pdf.sheet(1)).sheet.texts.map((t) => t.text).join(" ");
  for (const t of ["5 full sheets", "Layout 1", "No professional has checked"]) expect(words).toContain(t);
});

test("tcad keeps the sheet size in the drawing and writes the layouts beside the list", () => {
  const dir = mkdtempSync(join(tmpdir(), "cutsheets-"));
  try {
    const [pdf, plan, out] = [join(dir, "wall.pdf"), join(dir, "plan.tcad"), join(dir, "oak.xlsx")];
    writeFileSync(pdf, pdfOf(cutSheet()));
    const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
    tcad("new", plan);
    const extra = (...a: string[]) => tcad("cutlist.extra", plan, "--pdf", pdf, ...a);
    expect(extra("--gap", '1/4"').error.message).toContain("size of a full sheet too");
    for (const bad of ["48 x 96", '48"', '1" x 96"', "wide"]) expect(extra("--sheet", bad).code).not.toBe(0);
    expect(extra("--sheet", "48x96in", "--margin", '30"').code).not.toBe(0);
    expect(extra("--sheet", "1220 x 2440 mm").data.extra).toEqual({ stock: { width: 1220, height: 2440 } });
    // What was given before stays.
    expect(extra("--gap", "6mm", "--turn").data.extra).toEqual({ stock: { width: 1220, height: 2440, gap: 6, turn: true } });
    expect(readCutFixes(JSON.parse(JSON.stringify([{ pdf: { name: "a", bytes: 1, print: "0".repeat(16) }, extras: [{ stock: { width: 1220, height: 5 } }, { stock: { width: 1220, height: 2440, gap: -1, turn: "yes" } }] }])))[0].extras).toEqual([{ stock: { width: 1220, height: 2440 } }]);
    const one = tcad("cutlist", pdf, "--color", "oak", "--drawing", plan, "--out", out).data;
    expect(one.sheets.buy).toBe(5);
    expect(one.sheets.layouts.reduce((s: number, l: { sheets: number }) => s + l.sheets, 0)).toBe(5);
    expect(readFileSync(one.layouts).subarray(0, 5).toString()).toBe("%PDF-");
    // Given with the call it goes before the drawing.
    const all = tcad("cutlist", pdf, "--color", "all", "--drawing", plan, "--sheet", '60" x 120"', "--out", join(dir, "all.xlsx")).data;
    expect(all.colors.map((c: { sheets: { size: string } }) => c.sheets.size)).toEqual(['60" x 120"', '60" x 120"']);
    for (const c of all.colors) expect(existsSync(c.layouts)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pieces hatched with lines are left out, named, and counted when someone says so", async () => {
  const s = keyed();
  for (let i = 0; i < 6; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, '48"');
  // Further back: not painted, only lines close together in the color.
  s.rect(0, 60, 48, 20);
  for (let x = 0.5; x < 28; x += 0.5) s.ops.push(`${OAK} RG 0.45 w ${[144 + x * 1.5, 234].map((v) => v.toFixed(2)).join(" ")} m ${[144 + (x + 20) * 1.5, 264].map((v) => v.toFixed(2)).join(" ")} l S`);
  const l = await listOf(s);
  expect(l.count).toBe(6);
  const told = l.checks.find((c) => c.text.includes("hatched"))!;
  expect(told.text).toContain("piece");
  const p = l.pieces.find((q) => q.out && q.doubt?.startsWith("Hatched"))!;
  const kept = await listOf(s, "oak", { fixes: { pdf: { name: "a", bytes: 1, print: "0".repeat(16) }, panels: [{ panel: p.key, keep: true }], areas: [], sizes: [], added: [] } });
  expect(kept.count).toBe(7);
});

test("the bits of a slanted rail between its posts are no hatched piece", async () => {
  const s = keyed();
  for (let i = 0; i < 6; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, '48"');
  for (let i = 0; i < 12; i++) for (const up of [0, 2]) s.ops.push(`${OAK} RG 0.45 w ${144 + i * 9} ${(240 + i * 3 + up).toFixed(2)} m ${144 + i * 9 + 7} ${(240 + i * 3 + up + 7 / 3).toFixed(2)} l S`);
  const l = await listOf(s);
  expect(l.count).toBe(6);
  expect(l.checks.some((c) => c.text.includes("hatched"))).toBe(false);
});

test("sizes an eighth of an inch apart stay apart", async () => {
  const s = keyed();
  const wide = [48, 48, 48.25, 48.25, 47.875, 48];
  let x = 0;
  for (const w of wide) {
    s.board(x, 0, w, 30, OAK).dim(x, x + w, -14, w === 48 ? '48"' : w > 48 ? '48 1/4"' : '47 7/8"');
    x += w + 0.5;
  }
  // Without a written size the lines tell as much.
  s.board(0, 60, 48, 30, OAK).board(48.5, 60, 48.25, 30, OAK).board(97.25, 60, 47.75, 30, OAK);
  const l = await listOf(s);
  expect(l.sizes.map((q) => [inch(q.width), inch(q.height), q.count]).sort((a, b) => b[0] - a[0])).toEqual([[48.25, 30, 3], [48, 30, 4], [47.88, 30, 1], [47.75, 30, 1]]);
});

test("every place where written and drawn sizes differ is listed for the job giver", async () => {
  const s = keyed();
  for (let i = 0; i < 4; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, i === 2 ? '46"' : '48"');
  const l = await listOf(s);
  expect(l.differ).toHaveLength(1);
  expect(l.differ[0]).toMatchObject({ page: 1, side: "width" });
  expect([l.differ[0].written, l.differ[0].drawn].map(inch)).toEqual([46, 48]);
  expect(l.checks.map((c) => c.text).join()).toContain("Written and drawn sizes differ");
  const xml = textOf(cutWorkbook(l, "Oak"));
  expect(xml).toContain('<sheet name="Written or drawn"');
  // Where they agree there is no such tab.
  const same = await listOf(cutSheet(), "slate");
  expect(same.differ).toEqual([]);
  expect(textOf(cutWorkbook(same, "Slate"))).not.toContain("Written or drawn");
});
