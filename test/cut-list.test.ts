// Arrange ▸ Cut List from PDF and `tcad cutlist`: panels of one color counted by size, and both files. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { unzipSync, strFromU8 } from "fflate";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type CutFixes, readCutFixes } from "../src/kernel/cutFixes";
import { type CutListOptions, colorAt, colorNamed, makeCutList, readCutPage, sheetColors } from "../src/state/cutList";
import { cutMarkedPdf, cutWorkbook } from "../src/state/cutListFiles";
import { Sheet, openPdfHere, pdfOf } from "./sheets";
import { type SheetPage, POINT_MM } from "../src/kernel/sheetPage";
import { joinTexts, lengthIn, readDims } from "../src/kernel/sheetDims";
import { GRAY, OAK, cutSheet, inch } from "./cutSheets";

// Every sheet is drawn and read as pixels, which takes a slow machine seconds.
setDefaultTimeout(30_000);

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
/** Corrections as a drawing keeps them. */
const by = (f: Partial<CutFixes>): CutFixes => ({ pdf: { name: "wall.pdf", bytes: 1, print: "0".repeat(16) }, panels: [], areas: [], sizes: [], added: [], ...f });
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
  const less = await listOf(two, "oak", { skip: ["b"], fixes: by({ panels: [{ panel: all.pieces.find((p) => p.id === "P-2")!.key, out: true }] }), prefix: "OAK-" });
  expect(sizes(less)).toEqual([["OAK-1", 48, 24, 11], ["OAK-2", 30, 24, 2], ["OAK-3", 48, 24, 1]]);
  expect(less.areas[1]).toMatchObject({ out: true, pieces: 2 });
});

test("the spreadsheet adds up and the marked PDF has the same numbers", async () => {
  const bytes = pdfOf(cutSheet());
  const l = await listOf(cutSheet());
  const xml = Object.values(unzipSync(cutWorkbook(l, "Oak"))).map((b) => strFromU8(b)).join("\n");
  expect(xml).toContain('<sheet name="Cut list"');
  expect(xml).toContain("<f>SUM(C2:C4)</f><v>15</v>");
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
  // Its height is square to the slope, and the ends lean, so the piece it is cut from is longer.
  expect([inch(slanted.width), inch(slanted.height), slanted.count]).toEqual([60, 19.63, 2]);
  expect(slanted.words).toBe('slanted, its ends plumb and 20" high, down to the left');
  expect(slanted.cutWidth / 25.4).toBeCloseTo(60 + 19.625 * rise, 0);
  expect(slanted.rect).toBe(false);
});

test("sizes written along a slope are read, and one that differs from the drawing is marked", async () => {
  // Two panels 60" along a slope, their ends plumb, with the dimensions turned as the panels are.
  const wall = (rise: number, long: string, high: string) => {
    const s = cutSheet();
    const k = 1 / Math.hypot(1, rise);
    const d = [k, rise * k];
    for (const x of [0, 60.5 * k]) {
      const [a, b] = [[500 + x, 200 + x * rise], [500 + x + 60 * k, 200 + (x + 60 * k) * rise]] as [number, number][];
      s.fill([a, b, [b[0], b[1] + 20], [a[0], a[1] + 20]], OAK);
      // Below it its length, and before its end its height, square to the slope.
      if (long) s.slopeDim(a, b, -10, long);
      if (high && !x) s.slopeDim(a, [a[0] - d[1] * 20 * k, a[1] + d[0] * 20 * k], 10, high);
    }
    return listOf(s);
  };
  for (const rise of [0.2, -0.2, 0.05]) {
    const same = await wall(rise, '60"', "");
    const it = same.sizes.find((q) => q.words.startsWith("slanted"))!;
    expect([inch(it.width), it.written, it.count, it.unsure]).toEqual([60, "width written", 2, 0]);
    expect(same.differ).toEqual([]);
    const other = await wall(rise, '58"', "");
    expect(other.differ.map((q) => [q.side, inch(q.written), inch(q.drawn), q.pieces.length])).toEqual([["width", 58, 60, 2]]);
    expect(inch(other.sizes.find((q) => q.words.startsWith("slanted"))!.width)).toBe(58);
  }
  const both = await wall(0.2, '60"', '19 5/8"');
  expect(both.sizes.find((q) => q.words.startsWith("slanted"))!.written).toBe("written");
});

test("on a slight slope panels are no rectangles either, and mirrored ones get their own number", async () => {
  const s = cutSheet();
  const rise = 0.1;
  const para = (x: number, y: number, up: number) => s.fill([[x, y], [x + 60, y + 60 * up], [x + 60, y + 60 * up + 12], [x, y + 12]], OAK);
  para(400, 200, rise);
  para(400, 260, -rise);
  const l = await listOf(s);
  const slanted = l.sizes.filter((q) => q.words.startsWith("slanted"));
  expect(slanted.map((q) => [q.count, q.words.split(" ").at(-1), q.rect]).sort()).toEqual([[1, "left", false], [1, "right", false]]);
});

test("a long panel with one slanted end is not listed as a rectangle", async () => {
  const s = cutSheet();
  s.fill([[400, 200], [490, 200], [489, 210], [400, 210]], OAK);
  const it = (await listOf(s)).sizes.find((q) => inch(q.width) === 90)!;
  expect(it.words).toBe('right end slanted: 90" along the bottom, 89" along the top');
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

test("a dimension that ends at both edges of a panel is its size, although something else is drawn", async () => {
  const l = await oakAt(row().dim(242, 302, -14, '57"'));
  expect(l.sizes.map((q) => [inch(q.width), q.count]).sort()).toEqual([[57, 1], [60, 4]]);
  expect(l.pieces.find((p) => inch(p.width) === 57)!.doubt).toContain('written 57" wide, but drawn 60"');
});

test("a panel between the same lines as one with a written height has that height, with a gap between them too", async () => {
  const l = await oakAt(row().board(330, 0, 40, 24, OAK).dim(0, 24, -14, '23 5/8"', true));
  expect(l.sizes.find((q) => inch(q.width) === 40)!.height / 25.4).toBeCloseTo(23.625, 2);
});

test("loose lines that meet at the corners are the outline of a picture that ends before them", async () => {
  const s = row();
  // 90" x 6" between the lines, and the picture ends 1/2" before them.
  s.picture(0, 40, 89.5, 6, [["8c5933"]]).line([0, 40], [90, 40]).line([0, 46], [89.5, 46]).line([0, 40], [0, 46]).line([90, 40], [90, 46]);
  const it = (await oakAt(s)).pieces.find((p) => inch(p.height) === 6)!;
  expect(inch(it.width)).toBe(90);
  expect(it.doubt).toContain("Its outline and its color don't end at the same place");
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
  expect((await oakAt(s, { scale: 48, fixes: by({ panels: [{ panel: bit.key, keep: true }] }) })).count).toBe(7);
});

test("of two outlines a hair apart the one drawn like the other panels counts", async () => {
  const s = row().dim(0, 24, -14, '24"', true);
  // A thin gray frame behind the second panel.
  s.ops.push("0.6 G 0.15 w 233.7 143.2 92.5 37.6 re s");
  expect(sizes(await oakAt(s))).toEqual([["P-1", 60, 24, 5]]);
});

test("a size at a panel that its lines don't fit is told", async () => {
  const l = await oakAt(row().board(0, 60, 80, 30, OAK).dim(1, 79, 98, '77"'));
  const odd = l.pieces.find((p) => p.doubt)!;
  expect(odd.doubt).toBe('The sheet says 77" wide, its lines 80". The lines are in the list.');
});

test("a board longer than the full ones is told", async () => {
  const s = new Sheet().text([200, -60], `SCALE: 1/4" = 1'-0"`);
  for (let r = 0; r < 5; r++) for (let i = 0; i < 4; i++) s.board(i * 48.25, r * 6.25, 48, 6, OAK);
  const l = await oakAt(s.board(0, 5 * 6.25, 72, 6, OAK));
  expect(l.pieces.filter((p) => p.doubt).map((p) => p.doubt)).toEqual(['Longer than a full panel, which is 48". A joint may be missing on the sheet.']);
});

test("corrections by hand change sizes, numbers, totals and both files", async () => {
  const bytes = pdfOf(cutSheet().board(600, 0, 48, 24, OAK).board(600, 24.5, 48, 24, OAK));
  const pages = await pagesOf(bytes);
  const oak = colorNamed(sheetColors(pages), "oak")[0];
  const read = makeCutList(pages, oak);
  const [cut, notched] = ["P-2", "P-3"].map((id) => read.pieces.find((p) => p.id === id)!);
  const b = read.areas[1].box;
  const IN = 25.4;
  const fixes = by({
    // Any place on a panel names it, not only its middle.
    panels: [{ panel: `1:${(cut.box.minX + 3).toFixed(1)},${(cut.box.minY + 3).toFixed(1)}`, width: 31 * IN }, { panel: notched.key, width: 50 * IN }, { panel: "1:5,5", out: true }],
    areas: [{ panel: read.pieces.find((p) => p.area === "B")!.key, out: true }],
    sizes: [{ color: "oak", from: [48 * IN, 24 * IN], to: [47.25 * IN, 24 * IN] }, { color: "slate", from: [30 * IN, 24 * IN], to: [1, 1] }],
    added: [{ page: 1, color: "oak", box: [read.areas[0].box.minX, read.areas[0].box.maxY + 2, read.areas[0].box.minX + 60, read.areas[0].box.maxY + 32] }, { page: 1, color: "slate", box: [1, 1, 50, 50] }],
  });
  const l = makeCutList(pages, oak, { fixes });
  expect(sizes(l)).toEqual([["P-1", 47.25, 24, 11], ["P-2", 31, 24, 1], ["P-3", 30, 24, 2], ["P-4", 40, 20, 1], ["P-5", 50, 24, 1]]);
  // The cutout stays as large as it is.
  expect(l.sizes[4].words).toBe('10" wide x 8" high cut out, top right');
  expect(l.count).toBe(16);
  expect(l.face).toBeCloseTo(l.sizes.reduce((t, q) => t + q.count * q.face, 0), 3);
  expect(l.areas[1]).toMatchObject({ out: true, pieces: 2, box: b });
  expect(l.unused).toEqual(["1:5,5"]);
  expect(l.pieces.filter((p) => p.hand === "added")).toHaveLength(1);
  const files = unzipSync(cutWorkbook(l, "Oak"));
  expect(strFromU8(files["xl/workbook.xml"])).toContain('<sheet name="By hand"');
  const marked = await (await openPdfHere(cutMarkedPdf(bytes, l, "Oak").pdf)).sheet(1);
  expect(marked.sheet.texts.filter((t) => t.text === "P-4")).toHaveLength(1);
  // A size far from the lines is pointed out, in case it is a slip.
  const slip = makeCutList(pages, oak, { fixes: by({ panels: [{ panel: cut.key, width: 300 * IN }] }) });
  expect(slip.checks.some((c) => c.text.includes("slip"))).toBe(true);
  expect(slip.sizes.find((q) => inch(q.width) === 300)!.written).toBe("by hand");
});

test("a panel that isn't certain can be confirmed, and added on a page without the color", async () => {
  const s = row().board(0, 60, 80, 30, OAK).dim(0, 80, 98, '77"');
  const odd = (await oakAt(s)).pieces.find((p) => p.doubt)!;
  const sure = await oakAt(s, { fixes: by({ panels: [{ panel: odd.key, keep: true }] }) });
  expect(sure.pieces.some((p) => p.doubt)).toBe(false);
  expect(sure.pieces.find((p) => p.key === odd.key)!.hand).toBe("right");
  const other = new Sheet().text([200, -40], `SCALE: 1/4" = 1'-0"`);
  const fixes = by({ added: [{ page: 2, color: "PANEL COLOR A: OAK", at: [300, 300], width: 1000, height: 500 }] });
  expect((await listOf([cutSheet(), other], "oak", { fixes })).checks.some((c) => c.text.includes("was not counted, as that page was left out"))).toBe(true);
  for (let i = 0; i < 6; i++) other.board(i * 50, 0, 49, 30, GRAY);
  const l = await listOf([cutSheet(), other], "oak", { fixes });
  expect(l.areas.at(-1)).toMatchObject({ page: 2, pieces: 1 });
  expect(l.count).toBe(16);
});

test("sizes written with +/- and over each other are read", () => {
  const t = (text: string, x: number, y: number, w: number, h: number) => ({ text, c: { x, y }, w, h, angle: 0 });
  expect(lengthIn('35 3/4"+/-', "in")).toBeCloseTo(35.75 * 25.4, 6);
  expect(lengthIn('±12"', "in")).toBeCloseTo(12 * 25.4, 6);
  expect(lengthIn("+/-", "in")).toBeNull();
  // A small 36 1/2 stands over a large 35 3/4 whose fraction begins where its 35 ends.
  const read = joinTexts([t("36", 396, 32.2, 8, 9), t("1", 401.3, 35.4, 3, 6.7), t("2", 401.3, 28.9, 3, 6.7), t('"', 404.1, 32.2, 2.5, 9), t("35", 387.6, 32.6, 12, 13.5), t("3", 395.4, 37.1, 4.2, 9.4), t("4", 395.4, 28, 4.2, 9.4), t('"+/-', 405.9, 32.6, 16.7, 13.5)]);
  expect(read.map((q) => q.text).sort()).toEqual(['35 3/4"+/-', '36 1/2"']);
});

test("dimensions on a short stretch, with slashes in two triangles and the line outside, are read", () => {
  const line = (...pts: [number, number][]) => ({ pts: pts.map(([x, y]) => ({ x, y })), closed: false, fill: null, stroke: "#000000", width: 0.2 });
  const slash = (y: number) => [[[99, y - 1.2], [99.2, y - 1.2], [101, y + 1.2]], [[99, y - 1.2], [101, y + 1.2], [100.8, y + 1.2]]].map((q) => ({ pts: q.map(([x, y]) => ({ x, y })), closed: true, fill: "#000000", stroke: null }));
  const page = { width: 500, height: 500, shapes: [line([100, 111.5], [100, 125]), line([100, 97.5], [100, 100]), ...slash(100), ...slash(111.5)], dots: [], texts: [], pictured: 0 } as unknown as SheetPage;
  const text = { text: '12 1/4"', c: { x: 112, y: 128 }, w: 22, h: 13, angle: 0 };
  const K = (11.5 * POINT_MM) / (12.25 * 25.4);
  expect(readDims(page, [text], 1 / K, "in").dims.map((d) => [d.up, Math.round(d.a), Math.round(d.b * 2) / 2])).toEqual([[true, 100, 111.5]]);
});

test("tcad corrects a list step by step, keeps it in the drawing, and undoes it", () => {
  const dir = mkdtempSync(join(tmpdir(), "cutfix-"));
  try {
    const [pdf, plan] = [join(dir, "wall.pdf"), join(dir, "plan.tcad")];
    writeFileSync(pdf, pdfOf(cutSheet()));
    const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
    const list = (...a: string[]) => tcad("cutlist", pdf, "--color", "oak", ...a).data;
    expect(tcad("new", plan).ok).toBe(true);
    const pieces = list("--pieces").pieces;
    expect(pieces).toHaveLength(15);
    expect(pieces[0].id).toMatch(/^1:\d+,\d+$/);
    expect(pieces[0].box).toHaveLength(4);
    const small = pieces.filter((p: { width: string }) => p.width === '30"').map((p: { id: string }) => p.id);
    expect(tcad("cutlist.set", plan, "--panel", small.slice(0, 2).join(";"), "--width", '31 1/2"').code).toBe(1);
    expect(tcad("cutlist.set", plan, "--pdf", pdf, "--panel", small.slice(0, 2).join(";"), "--width", '31 1/2"').data).toMatchObject({ panels: small.slice(0, 2), corrections: 2 });
    expect(tcad("cutlist.omit", plan, "--panel", small[2]).data.corrections).toBe(3);
    expect(tcad("cutlist.set", plan, "--was", '48" x 24"', "--color", "oak", "--width", '47 1/4"').data.corrections).toBe(4);
    expect(tcad("cutlist.add", plan, "--page", "1", "--color", "oak", "--at", "600,600", "--width", '40"', "--height", '20"').data).toMatchObject({ panel: "1:600,600", corrections: 5 });
    const l = list("--drawing", plan, "--pieces", "unsure");
    expect(l.panels).toBe(15);
    expect(l.byHand).toEqual({ size: 13, added: 1, out: 1 });
    expect(l.sizes.map((s: { width: string; count: number }) => [s.width, s.count])).toEqual([['47 1/4"', 11], ['31 1/2"', 2], ['40"', 1], ['48"', 1]]);
    expect(tcad("undo", plan).ok).toBe(true);
    expect(tcad("cutlist.fixes", plan).data.pdfs[0].added).toEqual([]);
    expect(tcad("cutlist.clear", plan, "--panel", small[2]).data).toMatchObject({ cleared: 1, corrections: 3 });
    expect(tcad("cutlist.clear", plan, "--panel", "1:9,9").code).toBe(1);
    expect(tcad("cutlist.clear", plan, "--all").data.corrections).toBe(0);
    expect(tcad("cutlist.fixes", plan).data.pdfs).toEqual([]);
    expect(tcad("cutlist.keep", plan, "--pdf", pdf, "--panel", "P-3").error.message).toContain("place on a page");
    // Another version of the PDF does not take them over silently.
    tcad("cutlist.keep", plan, "--pdf", pdf, "--panel", small[0]);
    writeFileSync(pdf, pdfOf(cutSheet().text([10, 200], "REV 2")));
    expect(list("--drawing", plan).notes[0]).toContain("another version");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("saved corrections are checked again when a drawing is opened", () => {
  const good = by({ panels: [{ panel: "2:10,20", width: 100 }], sizes: [{ color: "oak", from: [1, 2], to: [3, 4] }] });
  expect(readCutFixes([good])).toEqual([good]);
  expect(readCutFixes([{ ...good, panels: [{ panel: "P-3", width: 5 }, { panel: "0:1,1", out: true }, { panel: "1:1,1", width: -4 }], sizes: [{ color: "oak", from: [1], to: [3, 4] }], added: [{ page: 1, color: "oak", at: [1, 1] }] }])).toEqual([]);
  expect(readCutFixes("no")).toEqual([]);
});
