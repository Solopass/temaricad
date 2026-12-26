// Folded edges, waste and every color in one run, for cut lists from a PDF. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type CutExtra, type CutFixes, readCutFixes } from "../src/kernel/cutFixes";
import { type CutListOptions, colorNamed, makeCutList, namedColors, oneOfAll, readCutPage, sheetColors, togetherLists } from "../src/state/cutList";
import { allWorkbook, cutWorkbook } from "../src/state/cutListFiles";
import { GRAY, OAK, cutSheet, inch } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

// Every sheet is drawn and read as pixels, which takes a slow machine seconds.
setDefaultTimeout(30_000);

const pagesOf = async (s: Sheet) => [await readCutPage(await openPdfHere(pdfOf(s)), 1)];
const listOf = async (s: Sheet, color = "oak", o: CutListOptions = {}) => {
  const pages = await pagesOf(s);
  return makeCutList(pages, colorNamed(sheetColors(pages), color)[0], o);
};
const given = (...extras: CutExtra[]): CutFixes => ({ pdf: { name: "wall.pdf", bytes: 1, print: "0".repeat(16) }, panels: [], areas: [], sizes: [], added: [], extras });
const every = (v: number) => ({ left: v, right: v, top: v, bottom: v });
const cuts = (l: Awaited<ReturnType<typeof listOf>>) => l.sizes.map((s) => [inch(s.width), inch(s.height), inch(s.cutWidth), inch(s.cutHeight)]);
const sqFt = (mm2: number) => +(mm2 / 92_903.04).toFixed(2);
const textOf = (book: Uint8Array) => Object.values(unzipSync(book)).map((b) => strFromU8(b)).join("\n");

test("nothing is added until someone gives it, and the list says so", async () => {
  const l = await listOf(cutSheet());
  expect(cuts(l)).toEqual([[48, 24, 48, 24], [30, 24, 30, 24], [48, 24, 48, 24]]);
  expect([l.fold, l.waste]).toEqual([null, null]);
  // The notched one comes out of a whole rectangle.
  expect(sqFt(l.sheet)).toBe(12 * 8 + 3 * 5);
  expect(l.order).toBe(l.sheet);
  expect(l.checks[0].text).toContain("Nobody has said whether edges fold back");
  expect(l.checks[1].text).toContain("No waste was given");
  expect(textOf(cutWorkbook(l, "Oak"))).toContain("Cut width, no folds given");
});

test("folded edges make the cut size, and waste the material, beside the visible face", async () => {
  const l = await listOf(cutSheet(), "oak", { fold: { left: 25.4, right: 25.4, top: 50.8, bottom: 0 }, waste: 10 });
  expect(cuts(l)).toEqual([[48, 24, 50, 26], [30, 24, 32, 26], [48, 24, 50, 26]]);
  expect(sqFt(l.face)).toBeCloseTo(11 * 8 + 3 * 5 + 8 - 80 / 144, 1);
  expect(sqFt(l.sheet)).toBe(+((12 * 50 * 26 + 3 * 32 * 26) / 144).toFixed(2));
  expect(l.order / l.sheet).toBeCloseTo(1.1, 9);
  expect(l.checks[0].text).toContain('left 1", right 1", top 2", bottom none');
  const xml = textOf(cutWorkbook(l, "Oak"));
  for (const s of ["Face width", "Cut width", "Material with 10% waste", '50"', '26"']) expect(xml).toContain(s.replace(/"/g, "&quot;"));
  expect(xml).not.toContain("no folds given");
  // None is an answer too.
  const none = await listOf(cutSheet(), "oak", { fold: every(0), waste: 0 });
  expect(none.checks[0].text).toContain("as given: none");
  expect(none.checks[1].text).toContain("as given: 0%");
});

test("beside a slanted edge the fold reaches out sideways as well", async () => {
  const s = cutSheet();
  // 80" wide, 40" high on the left and 100" on the right: the top goes 3 to 4.
  s.fill([[300, 0], [380, 0], [380, 100], [300, 40]], OAK);
  const l = await listOf(s, "oak", { fold: { left: 0, right: 0, top: 254, bottom: 0 } });
  const it = l.sizes.find((q) => inch(q.width) === 80)!;
  // The strip of 10" leans 6" to the left and 8" up.
  expect([inch(it.cutWidth), inch(it.cutHeight)]).toEqual([86, 108]);
});

test("what is given for a color goes before what is given for all, and words for two colors count for neither", async () => {
  const pages = await pagesOf(cutSheet());
  const [oak, gray] = namedColors(pages);
  const fixes = given({ fold: every(25.4), waste: 5 }, { color: "slate", fold: every(0) });
  expect(makeCutList(pages, oak, { fixes })).toMatchObject({ fold: every(25.4), waste: 5 });
  expect(makeCutList(pages, gray, { fixes })).toMatchObject({ fold: every(0), waste: 5 });
  // What is given with the call goes before the drawing.
  expect(makeCutList(pages, gray, { fixes, waste: 0 }).waste).toBe(0);
  const both = makeCutList(pages, gray, { fixes: given({ color: "panel color", waste: 7 }) });
  expect(both.waste).toBeNull();
  expect(both.checks.map((c) => c.text).join()).toContain('given for "panel color" were not used');
  const twice = makeCutList(pages, gray, { fixes: given({ color: "slate", waste: 7 }, { color: "gray", waste: 9 }) });
  expect(twice.waste).toBe(9);
  expect(twice.checks.map((c) => c.text).join()).toContain("given more than once");
});

test("every color of the key is counted in one run, with a tab each", async () => {
  // A third color without panels, a fourth that looks like the second, and one that is not in the key.
  const s = cutSheet();
  for (const [i, [rgb, name]] of ([["0.8 0.2 0.2", "PANEL COLOR C: RED"], [GRAY, "PANEL COLOR D: STONE"]] as const).entries()) s.board(700, 360 - i * 20, 20, 12, rgb).text([726 + (name.length * 0.3 * 7 * 48) / 72, 366 - i * 20], name);
  s.board(200, 100, 50, 30, "0.2 0.5 0.8").board(251, 100, 50, 30, "0.2 0.5 0.8");
  const pages = await pagesOf(s);
  const colors = namedColors(pages);
  expect(colors.map((c) => [c.name, c.also])).toEqual([["PANEL COLOR A: OAK", undefined], ["PANEL COLOR B: SLATE GRAY", ["PANEL COLOR D: STONE"]], ["PANEL COLOR C: RED", undefined]]);
  const fixes = given({ color: "stone", waste: 12 }, { color: "purple", waste: 1 });
  const all = togetherLists(pages, colors.map((c) => oneOfAll(pages, c, { fixes })), fixes);
  expect(all.colors.map((c) => c.list?.count ?? null)).toEqual([15, 2, null]);
  expect(all.colors[1].list!.waste).toBe(12);
  const said = all.checks.map((c) => c.text).join("\n");
  for (const t of ["in the same color", "PANEL COLOR C: RED: No panels", 'given for "purple", which is no color', "not in the color key", "start again"]) expect(said).toContain(t);
  const xml = textOf(allWorkbook(all));
  for (const t of ['<sheet name="Summary"', '<sheet name="PANEL COLOR A OAK"', '<sheet name="PANEL COLOR B SLATE GRAY', "12%", "not given"]) expect(xml).toContain(t);
  expect(xml).not.toContain("NaN");
});

test("panels that two lists count are named", async () => {
  const pages = await pagesOf(cutSheet());
  const [oak] = namedColors(pages);
  const all = togetherLists(pages, [oneOfAll(pages, oak, {}), { ...oneOfAll(pages, oak, {}), name: "OTHER" }]);
  expect(all.checks[0].text).toContain("15 panels of PANEL COLOR A: OAK lie at the same place as panels of OTHER");
});

test("tcad keeps folded edges and waste in the drawing and writes every color", () => {
  const dir = mkdtempSync(join(tmpdir(), "cutextra-"));
  try {
    const [pdf, plan, out] = [join(dir, "wall.pdf"), join(dir, "plan.tcad"), join(dir, "all.xlsx")];
    writeFileSync(pdf, pdfOf(cutSheet()));
    const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
    tcad("new", plan);
    const extra = (...a: string[]) => tcad("cutlist.extra", plan, "--pdf", pdf, ...a);
    // 1 could be an inch or a millimeter.
    expect(extra("--fold", "1").error.message).toContain("with its unit");
    expect(extra("--waste", "200").code).not.toBe(0);
    expect(extra().code).not.toBe(0);
    expect(extra("--clear").code).not.toBe(0);
    expect(extra("--fold", '1"', "--waste", "10%").data.extra).toEqual({ fold: every(25.4), waste: 10 });
    // One side changes and the others stay.
    expect(extra("--top", '2"').data).toMatchObject({ extra: { fold: { ...every(25.4), top: 50.8 }, waste: 10 }, corrections: 0 });
    expect(extra("--color", "slate", "--fold", "0").data.extra).toEqual({ color: "slate", fold: every(0) });
    // Corrections go, these stay.
    tcad("cutlist.keep", plan, "--panel", "1:9,9");
    tcad("cutlist.clear", plan, "--all");
    expect(tcad("cutlist.fixes", plan).data.pdfs[0].extras).toHaveLength(2);

    const one = tcad("cutlist", pdf, "--color", "oak", "--drawing", plan).data;
    expect(one).toMatchObject({ waste: 10, folds: 'left 1", right 1", top 2", bottom 1"' });
    expect(one.sizes[0]).toMatchObject({ width: '48"', height: '24"', cutWidth: '50"', cutHeight: '27"' });
    const all = tcad("cutlist", pdf, "--color", "all", "--drawing", plan, "--out", out).data;
    expect(all.colors.map((c: Record<string, unknown>) => [c.color, c.panels, c.folds, c.waste])).toEqual([["PANEL COLOR A: OAK", 15, 'left 1", right 1", top 2", bottom 1"', 10], ["PANEL COLOR B: SLATE GRAY", 2, "none", 10]]);
    expect(all.panels).toBe(17);
    expect(existsSync(out)).toBe(true);
    for (const c of all.colors) expect(readFileSync(c.marked).subarray(0, 5).toString()).toBe("%PDF-");
    expect(new Set(all.colors.map((c: { marked: string }) => c.marked)).size).toBe(2);
    expect(tcad("cutlist", pdf, "--color", "all", "--skip", "A").error.message).toContain("for one color");
    expect(tcad("cutlist", pdf, "--color", "oak", "--fold", "25mm", "--waste", "0").data).toMatchObject({ folds: '63/64" on every side', waste: 0 });
    expect(extra("--clear").data.extra).toEqual({});
    expect(extra("--color", "slate", "--clear").ok).toBe(true);
    expect(tcad("cutlist.fixes", plan).data.pdfs).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);

test("damaged amounts are left out when a drawing is opened", () => {
  const good = given({ fold: every(20) }, { color: "oak", waste: 0 });
  expect(readCutFixes([good])).toEqual([good]);
  expect(readCutFixes([given({ fold: { ...every(20), top: -1 } }, { waste: 500 }, { color: "" , waste: 5 }, {})])).toEqual([]);
});
