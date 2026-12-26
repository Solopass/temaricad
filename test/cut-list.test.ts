// Arrange ▸ Cut List from PDF and `tcad cutlist`: panels of one color counted by size, and both files. Invented sheets only.
import { expect, test } from "bun:test";
import { unzipSync, strFromU8 } from "fflate";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type CutListOptions, colorAt, colorNamed, makeCutList, readCutPage, sheetColors } from "../src/state/cutList";
import { cutMarkedPdf, cutWorkbook } from "../src/state/cutListFiles";
import { Sheet, openPdfHere, pdfOf } from "./sheets";
import { GRAY, OAK, cutSheet, inch } from "./cutSheets";

const pagesOf = async (bytes: Uint8Array) => {
  const pdf = await openPdfHere(bytes.slice());
  const out = [];
  for (let k = 1; k <= pdf.pages; k++) out.push(await readCutPage(pdf, k));
  return out;
};
const listOf = async (s: Sheet | Sheet[], color = "oak", o: CutListOptions = {}) => {
  const pages = await pagesOf(pdfOf(...[s].flat()));
  return makeCutList(pages, colorNamed(sheetColors(pages), color)[0], o);
};
const sizes = (l: Awaited<ReturnType<typeof listOf>>) => l.sizes.map((s) => [s.id, inch(s.width), inch(s.height), s.count]);

test("the color key names the colors, and a panel can be pointed at", async () => {
  const [page] = await pagesOf(pdfOf(cutSheet()));
  const colors = sheetColors([page]);
  expect(colors.slice(0, 2).map((c) => c.name)).toEqual(["PANEL COLOR A: OAK", "PANEL COLOR B: SLATE GRAY"]);
  expect(colorNamed(colors, "gray")).toHaveLength(1);
  expect(colorNamed(colors, "panel color")).toHaveLength(2);
  expect(colorNamed(colors, "pink")).toHaveLength(0);
  // The middle of the first panel: 144 points in, 1.5 points to the inch.
  expect(colorAt(page, { x: 144 + 24 * 1.5, y: 144 + 5 * 1.5 })?.name).toBe("PANEL COLOR A: OAK");
});

test("every size gets one number, the most common whole size the first", async () => {
  const l = await listOf(cutSheet());
  expect(sizes(l)).toEqual([["P-1", 48, 24, 11], ["P-2", 30, 24, 3], ["P-3", 48, 24, 1]]);
  expect(l.count).toBe(15);
  // 11 whole, 3 cut and one with 10" x 8" out of a corner.
  expect(l.face / 645.16 / 144).toBeCloseTo(11 * 8 + 3 * 5 + (8 - 80 / 144), 1);
  expect(l.sizes[2].words).toBe('10" wide x 8" high cut out, top right');
  expect(inch(l.joint)).toBe(0.5);
  expect(l.cover).toBeGreaterThan(l.face);
  expect(l.sizes[0].written).toBe("written");
  expect(l.sizes.flatMap((s) => s.areas).reduce((s, [, k]) => s + k, 0)).toBe(15);
  // The other color.
  expect(sizes(await listOf(cutSheet(), "gray"))).toEqual([["P-1", 60, 36, 2]]);
});

test("labels, leaders and cut lines over panels don't split or hide them", async () => {
  const s = cutSheet();
  // A white label over a joint with its leader, and a dashed cut line through a column.
  s.fill([[30, 20], [66, 20], [66, 29], [30, 29]], "1 1 1", true).text([48, 24.5], "OAK TYP.", 6).line([66, 24], [130, 40], 0.3);
  for (let y = -8; y < 80; y += 6) s.line([110, y], [110, y + 4], 0.4);
  expect(sizes(await listOf(s))).toEqual([["P-1", 48, 24, 11], ["P-2", 30, 24, 3], ["P-3", 48, 24, 1]]);
});

test("a sheet printed smaller than it says is read at its true scale, and says so", async () => {
  // Drawn at 1:50 with the words of 1:48.
  const l = await listOf(cutSheet(50));
  expect(l.scales[0].scale).toBeCloseTo(50, 0);
  expect(sizes(l)[0]).toEqual(["P-1", 48, 24, 11]);
  expect(l.checks.some((c) => c.text.includes("says 1:48"))).toBe(true);
});

test("a page without a scale is left out and named, and alone it asks for one", async () => {
  const bare = new Sheet();
  for (let i = 0; i < 6; i++) bare.board(i * 50.5, 0, 50, 20, OAK);
  const l = await listOf([cutSheet(), bare]);
  expect(l.count).toBe(15);
  expect(l.checks.some((c) => c.page === 2 && c.text.includes("left out"))).toBe(true);
  const pages = await pagesOf(pdfOf(bare));
  const oak = colorAt(pages[0], { x: 160, y: 150 })!;
  expect(() => makeCutList(pages, oak)).toThrow("Give the scale");
  expect(makeCutList(pages, oak, { scale: 48 }).count).toBe(6);
});

test("areas and panels can be left out, and pages without the color don't matter", async () => {
  const s = cutSheet().board(600, 0, 48, 24, OAK).board(600, 24.5, 48, 24, OAK);
  const two = [new Sheet().text([300, 300], "COVER SHEET", 20), s];
  const all = await listOf(two);
  expect(all.areas.map((a) => [a.letter, a.page, a.pieces])).toEqual([["A", 2, 15], ["B", 2, 2]]);
  expect(sizes(all)[0]).toEqual(["P-1", 48, 24, 13]);
  const less = await listOf(two, "oak", { skip: ["b"], without: [all.pieces.find((p) => p.id === "P-2")!.key], prefix: "OAK-" });
  expect(sizes(less)).toEqual([["OAK-1", 48, 24, 11], ["OAK-2", 30, 24, 2], ["OAK-3", 48, 24, 1]]);
  expect(less.areas[1]).toMatchObject({ out: true, pieces: 2 });
});

test("the spreadsheet adds up and the marked PDF has the same numbers", async () => {
  const bytes = pdfOf(cutSheet());
  const l = await listOf(cutSheet());
  const xml = Object.values(unzipSync(cutWorkbook(l, "Oak"))).map((b) => strFromU8(b)).join("\n");
  expect(xml).toContain('<sheet name="Cut list"');
  expect(xml).toContain("<f>SUM(E2:E4)</f><v>15</v>");
  expect(xml).toContain("No professional has checked this list");
  const { pdf } = cutMarkedPdf(bytes, l, "Oak");
  // The original stays in it, byte for byte.
  expect(Buffer.from(pdf.slice(0, bytes.length)).equals(Buffer.from(bytes))).toBe(true);
  const again = await (await openPdfHere(pdf)).sheet(1);
  const texts = again.sheet.texts.map((t) => t.text);
  for (const s of l.sizes) expect(texts.filter((t) => t === s.id)).toHaveLength(s.count);
  expect(texts.some((t) => t.startsWith("Oak: 15 panels on this page"))).toBe(true);
});

test("slanted panels are measured along the slope", async () => {
  const s = cutSheet();
  const rise = 0.2;
  // Two panels 60" along the slope, their ends 20" high and plumb.
  const run_ = 60 / Math.hypot(1, rise);
  for (const x of [0, run_ + 0.5]) s.fill([[500 + x, 200 + x * rise], [500 + x + run_, 200 + (x + run_) * rise], [500 + x + run_, 220 + (x + run_) * rise], [500 + x, 220 + x * rise]], OAK);
  const l = await listOf(s);
  const slanted = l.sizes.find((q) => q.words.startsWith("slanted"))!;
  expect([inch(slanted.width), inch(slanted.height), slanted.count]).toEqual([60, 20, 2]);
});

test("tcad cutlist names the colors, then writes both files, and never over the PDF", () => {
  const dir = mkdtempSync(join(tmpdir(), "cutlist-"));
  try {
    const pdf = join(dir, "wall.pdf");
    const bytes = pdfOf(cutSheet());
    writeFileSync(pdf, bytes);
    const tcad = (...a: string[]) => { const r = run(["cutlist", ...a]); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
    expect(tcad(pdf).data.colors.map((c: { name?: string }) => c.name)).toContain("PANEL COLOR A: OAK");
    const out = join(dir, "oak.xlsx");
    const made = tcad(pdf, "--color", "oak", "--out", out);
    expect(made.data).toMatchObject({ panels: 15, file: out, marked: join(dir, "oak marked up.pdf") });
    expect(made.data.sizes[0]).toMatchObject({ panel: "P-1", width: '48"', height: '24"', count: 11 });
    expect(readFileSync(out).length).toBeGreaterThan(1000);
    expect(readFileSync(made.data.marked).length).toBeGreaterThan(bytes.length);
    expect(tcad(pdf, "--color", "pink").error.message).toContain("PANEL COLOR B: SLATE GRAY");
    expect(tcad(pdf, "--color", "oak", "--out", pdf).code).toBe(2);
    expect(tcad(pdf, "--pages", "3", "--color", "oak").error.message).toContain("no page 3");
    expect(tcad(pdf, "--sheet", "3").code).toBe(2);
    expect(tcad(join(dir, "none.pdf")).error.message).toContain("no file");
    expect(Buffer.from(readFileSync(pdf)).equals(Buffer.from(bytes))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a scan and a color that is nowhere say what is wrong", async () => {
  const scan = await pagesOf(pdfOf("q 1700 0 0 1200 0 0 cm /Im Do Q"));
  expect(() => makeCutList(scan, { name: null, rgb: [10, 200, 10], spread: 5 })).toThrow();
  const pages = await pagesOf(pdfOf(cutSheet()));
  expect(() => makeCutList(pages, { name: null, rgb: [250, 20, 250], spread: 5 })).toThrow("No panels of this color");
  expect(GRAY).not.toBe(OAK);
});

/** A wall of five gray panels in a row, and what the test puts with them. */
const row = (s = new Sheet()) => {
  for (let i = 0; i < 5; i++) s.board(i * 60.5, 0, 60, 24, OAK);
  return s.dim(0, 60, -14, '60"').dim(60.5, 120.5, -14, '60"').dim(121, 181, -14, '60"').text([200, -60], `SCALE: 1/4" = 1'-0"`);
};
const oakAt = async (s: Sheet, o: CutListOptions = { scale: 48 }) => {
  const pages = await pagesOf(pdfOf(s));
  return makeCutList(pages, colorAt(pages[0], { x: 150, y: 150 })!, o);
};

test("a height at the end of a row is for the whole row, also where it is not what is drawn", async () => {
  // The only height stands left of the first panel and is written a little smaller.
  const l = await oakAt(row().dim(0, 24, -14, '23 5/8"', true));
  expect(sizes(l)).toEqual([["P-1", 60, 23.63, 5]]);
});

test("a dashed line across a panel is no joint, a joint in every other row is one", async () => {
  const s = new Sheet().text([200, -60], `SCALE: 1/4" = 1'-0"`);
  for (let r = 0; r < 6; r++) for (let i = 0; i < 4; i++) s.board(i * 48.25 + (r % 2 ? 24 : 0), r * 6.25, 48, 6, OAK);
  for (let r = 0; r < 6; r += 2) s.board(4 * 48.25, r * 6.25, 23.75, 6, OAK);
  for (let r = 1; r < 6; r += 2) s.board(0, r * 6.25, 23.75, 6, OAK);
  s.board(0, 60, 96, 40, OAK);
  for (let y = 60; y < 98; y += 4) s.line([40, y], [40, y + 2.6], 0.5);
  const l = await oakAt(s);
  expect(sizes(l)).toEqual([["P-1", 48, 6, 24], ["P-2", 96, 40, 1], ["P-3", 23.75, 6, 6]]);
});

test("a panel with something drawn over its edge is counted whole when a size says so, and is marked as not sure", async () => {
  const cover = (s: Sheet) => s.fill([[121, 18], [181.5, 18], [181.5, 30], [121, 30]], "1 1 1", true);
  const sure = await oakAt(cover(row().dim(0, 24, -14, '24"', true)).dim(0, 24, 188 + 121, '24"', true));
  const all = sure.pieces.filter((p) => !p.out);
  expect(all).toHaveLength(5);
  expect(all.filter((p) => p.doubt)).toHaveLength(1);
  expect(all.find((p) => p.doubt)!.doubt).toStartWith("Something is drawn over a part of it.");
  expect(sure.sizes.reduce((n, s) => n + s.unsure, 0)).toBe(1);
  const xml = Object.values(unzipSync(cutWorkbook(sure, "Oak"))).map((b) => strFromU8(b)).join("\n");
  expect(xml).toContain('<sheet name="Not sure"');
});

test("small bits of the color are left out and named, and can be counted; a cut end of a row stays", async () => {
  const s = row().board(302.5, 0, 4, 24, OAK).board(20, 40, 3, 3, OAK).board(90, 40, 3, 3, OAK).board(700, 400, 3, 3, OAK);
  const l = await oakAt(s);
  expect(l.count).toBe(6);
  expect(l.checks.find((c) => c.text.includes("small bit"))!.text).toStartWith("1 more small bit");
  expect(l.checks.some((c) => c.text.startsWith("2 small bits"))).toBe(true);
  const bit = l.pieces.find((p) => p.out)!;
  expect((await oakAt(s, { scale: 48, also: [bit.key] })).count).toBe(7);
});

test("of two outlines a hair apart the one drawn like the other panels counts", async () => {
  const s = row().dim(0, 24, -14, '24"', true);
  // A thin gray frame behind the second panel.
  s.ops.push("0.6 G 0.15 w 233.7 143.2 92.5 37.6 re s");
  expect(sizes(await oakAt(s))).toEqual([["P-1", 60, 24, 5]]);
});

test("a size at a panel that its lines don't fit is told", async () => {
  const l = await oakAt(row().board(0, 60, 80, 30, OAK).dim(0, 80, 98, '77"'));
  const odd = l.pieces.find((p) => p.doubt)!;
  expect(odd.doubt).toBe('The sheet says 77" wide, its lines 80". The lines are in the list.');
});

test("a board longer than the full ones is told", async () => {
  const s = new Sheet().text([200, -60], `SCALE: 1/4" = 1'-0"`);
  for (let r = 0; r < 5; r++) for (let i = 0; i < 4; i++) s.board(i * 48.25, r * 6.25, 48, 6, OAK);
  const l = await oakAt(s.board(0, 5 * 6.25, 72, 6, OAK));
  expect(l.pieces.filter((p) => p.doubt).map((p) => p.doubt)).toEqual(['Longer than a full panel, which is 48". A joint may be missing on the sheet.']);
});
