// What a cut list counts twice or not at all: walls that two sheets show, and panels that are only outlined. Invented sheets only.
import { detailCopies } from "../src/kernel/detailCopies";
import { expect, setDefaultTimeout, test } from "bun:test";
import { type CutList, type CutPage, colorNamed, makeCutList, readCutPage, sheetColors } from "../src/state/cutList";
import type { CutAdd, CutFix, CutFixes } from "../src/kernel/cutFixes";
import { panelJob } from "../src/state/panelJob";
import { type JobInput, runListJob } from "../src/state/jobFile";
import { firstCheck } from "../src/state/firstCheck";
import { GRAY, OAK, inch } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);

const keyed = (sheet: string) => new Sheet().board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS").text([200, -60], `SCALE: 1/4" = 1'-0"`).text([980, -60], sheet, 18);
const bubbles = (s: Sheet, marks: [string, number][], y = 180) => { for (const [name, x] of marks) s.dot([x, y], 9, "0 0 0", true).text([x, y], name); return s; };
/** Rows of 24" from the bottom, each panel as wide as `widths` say, 1/2" joints. */
const wall = (s: Sheet, x0: number, widths: number[], rows = 3) => {
  for (let r = 0; r < rows; r++) {
    let x = x0;
    for (const w of widths) { s.board(x, r * 24.5, w, 24, OAK); if (!r) s.dim(x, x + w, -14, `${w}"`); x += w + 0.5; }
  }
  return s.dim(0, 24, x0 - 14, '24"', true);
};
const fixesFor = (panels: CutFix[], added: CutAdd[] = []): CutFixes => ({ pdf: { name: "wall.pdf", bytes: 1, print: "" } as CutFixes["pdf"], panels, areas: [], sizes: [], added });
const listOf = async (...sheets: Sheet[]) => {
  const pdf = await openPdfHere(pdfOf(...sheets));
  const pages: CutPage[] = [];
  for (let i = 1; i <= sheets.length; i++) pages.push(await readCutPage(pdf, i));
  return { pages, list: makeCutList(pages, colorNamed(sheetColors(pages), "oak")[0]) };
};
const sizes = (l: CutList) => l.outlined.map((p) => `${inch(p.width)} x ${inch(p.height)}`);

/** From grid line 1 to 3, and on the second sheet from 2 on, with other joints. */
const first = () => bubbles(wall(keyed("E-1"), 0, [48, 48, 48, 48, 48]), [["1", 0], ["2", 97], ["3", 242]]);
const second = (rows = 3, names = ["2", "3", "4"]) => bubbles(wall(keyed("E-2"), 0, [72, 72.5, 60, 60], rows), [[names[0], 0], [names[1], 145], [names[2], 266]]);

test("a part of a wall that two sheets show is counted twice and asked about, with the panels that would go", async () => {
  const { pages, list } = await listOf(first(), second());
  expect(list.count).toBe(27);
  expect(list.repeats).toHaveLength(1);
  const [r] = list.repeats;
  expect([r.a.page, r.b.page, r.grids]).toEqual([1, 2, ["2", "3"]]);
  expect([r.a.keys.length, r.b.keys.length]).toEqual([9, 6]);
  const check = list.checks.find((c) => c.kind === "repeat")!;
  expect(check.text).toMatch(/^Pages 1 and 2 probably both show the same part of a wall, at grid lines 2, 3\. Both are counted\. If it is the same wall, leave out the 6 panels marked on page 2/);
  // Leaving them out settles it.
  const fixes = fixesFor(check.leave!.map((panel) => ({ panel, out: true })));
  const once = makeCutList(pages, colorNamed(sheetColors(pages), "oak")[0], { fixes });
  expect([once.count, once.repeats.length]).toEqual([21, 0]);
});

test("walls that only have the same grid lines, or only look alike, are not taken for one", async () => {
  // Another height, the opposite wall with its names the other way round, and other names.
  for (const s of [second(2), second(3, ["3", "2", "1"]), second(3, ["7", "8", "9"])]) expect((await listOf(first(), s)).list.repeats).toEqual([]);
});

test("the question of a job names both sheets, marks both places and says how many full sheets it changes", async () => {
  const bytes = pdfOf(first(), second());
  const { pages } = await listOf(first(), second());
  const d = (await panelJob(pages, bytes, { pdf: "walls.pdf", colors: [{ color: "oak" }], stock: { width: 48 * 25.4, height: 96 * 25.4, gap: 0 } }))!;
  const asked = d.items.filter((q) => /same part of (?:a|the) wall/.test(q.text));
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ ask: true, places: [{ page: 1 }, { page: 2 }] });
  expect(asked[0].text).toMatch(/both seem to show the same part of a wall, at grid lines 2 and 3\. Is it one wall, so that its panels are needed once\? For now I counted both\. If it is one, the 6 panels on E-2 go out \(.*\)\. (?:Then it takes \d+ full sheets instead of \d+|The number of full sheets stays at \d+)\./);
});

test("panels that are only outlined are asked about and not counted", async () => {
  const s = wall(keyed("E-1"), 0, [48, 48, 48, 48]).rect(194, 0, 30, 24).rect(194, 24.5, 30, 24);
  // Not panels: a label, a window with its panes, and an outline far from the wall.
  s.rect(194, 49, 30, 8).text([209, 53], "SEE NOTE 4").rect(500, 0, 48, 24).rect(0, 73.5, 48, 24).rect(2, 75, 21, 21).rect(25, 75, 21, 21);
  const { pages, list } = await listOf(s);
  expect(list.count).toBe(12);
  expect(sizes(list)).toEqual(["30 x 24", "30 x 24"]);
  const d = (await panelJob(pages, pdfOf(s), { pdf: "wall.pdf", colors: [{ color: "oak" }] }))!;
  const asked = d.items.filter((q) => /only outlined/.test(q.text));
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ ask: true, places: [{ page: 1 }, { page: 1 }] });
  expect(asked[0].text).toContain('2 panels beside the others are only outlined, without the color: 2 of 30" x 24". Do they belong to this order? I left them out.');
  // Counted by hand, they are no longer asked about.
  const fixes = fixesFor([], list.outlined.map((p) => ({ page: 1, color: "OAK PANELS", box: [p.box.minX, p.box.minY, p.box.maxX, p.box.maxY] as CutAdd["box"] })));
  const more = makeCutList(pages, colorNamed(sheetColors(pages), "oak")[0], { fixes });
  expect([more.count, more.outlined.length]).toEqual([14, 0]);
});

test("a numbered panel drawn again on its own is a copy; two in a wall are two panels", () => {
  const at = (mark: string, x: number, y: number, k = 1) => ({ mark, page: 1, box: { minX: x, minY: y, maxX: x + 1000 * k, maxY: y + 600 * k } });
  const wall = [at("M-1", 0, 0), at("M-2", 1010, 0), at("M-1", 2020, 0)];
  expect(detailCopies(wall).size).toBe(0);
  expect([...detailCopies([...wall, at("M-2", 0, 5000)])]).toEqual([[3, 1]]);
  // Bigger, as details are, but not another shape.
  expect([...detailCopies([...wall, at("M-2", 0, 5000, 2)])]).toEqual([[3, 1]]);
  expect(detailCopies([...wall, { ...at("M-2", 0, 5000), box: { minX: 0, minY: 5000, maxX: 500, maxY: 5600 } }]).size).toBe(0);
  // Panels that all stand apart, as on a sheet of parts, repeat nothing.
  expect(detailCopies([at("M-1", 0, 0), at("M-1", 0, 5000)]).size).toBe(0);
});

/** A wall of numbered panels, and one of them again on its own below. */
const numbered = () => {
  const s = wall(keyed("E-1"), 0, [48, 48, 48, 48], 1);
  [0, 1, 2, 3].forEach((i) => s.text([i * 48.5 + 24, 12], `M-${i + 1}`));
  return s.board(60, -90, 48, 24, OAK).text([84, -78], "M-2");
};

test("a detail of a numbered panel is asked about, and counted once when somebody says it is the same", async () => {
  const bytes = pdfOf(numbered());
  const input = async (more: Partial<JobInput>) => ({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", ...more });
  const first = (await runListJob(await input({ set: { colors: [{ color: "oak" }] } })))!;
  expect(first.done.lists[0].list.count).toBe(5);
  const asked = first.done.items.filter((q) => q.same);
  expect(asked).toHaveLength(1);
  expect(asked[0].text).toMatch(/panel M-2 is drawn a second time on its own/);
  expect(first.done.items.filter((q) => /drawn a second time/.test(q.text))).toHaveLength(1);
  const again = (await runListJob(await input({ old: first.job, same: [asked[0].no] })))!;
  expect(again.done.lists[0].list.count).toBe(4);
  expect(again.fixes!.panels).toMatchObject([{ out: true }]);
  expect(again.done.items.filter((q) => /drawn a second time/.test(q.text))).toEqual([]);
  expect(runListJob(await input({ old: first.job, same: [99] }))).rejects.toThrow(/doesn't ask whether something is drawn twice/);
});

test("the first check asks about second drawings, until their numbers are known to be the same", async () => {
  const { pages } = await listOf(numbered());
  const found = firstCheck(pages).findings.filter((f) => f.once);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ once: ["M-2"], ask: expect.stringContaining("panel M-2 is drawn a second time") });
  expect(firstCheck(pages, "", 1, { once: ["M-2"] }).findings.filter((f) => f.once)).toEqual([]);
});
