// Edges that fold twice, the second time inward behind the face: the blank, both grooves and the corners, and that the cut
// list, the drawing of one panel and the cutting files have the same sizes. Invented sizes only.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type CutFold, readCutFixes } from "../src/kernel/cutFixes";
import { flatPattern, foldedPattern } from "../src/kernel/flatPattern";
import type { PanelLayout } from "../src/kernel/panels";
import type { Vec2 } from "../src/kernel/vec";
import { pdfOpener } from "../src/state/pdfFile";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
const dir = mkdtempSync(join(tmpdir(), "second-"));
afterAll(() => {
  pdfOpener.open = open;
  rmSync(dir, { recursive: true, force: true });
});
const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
const IN = 25.4;
const ring = (...p: [number, number][]): Vec2[] => p.map(([x, y]) => ({ x, y }));
const has = (r: Vec2[], x: number, y: number) => r.some((p) => Math.hypot(p.x - x, p.y - y) < 1e-6);
const rect = ring([0, 0], [1000, 0], [1000, 500], [0, 500]);
const area = (r: Vec2[]) => r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * p.y, 0) / 2;
const every = (v: number) => ({ left: v, right: v, top: v, bottom: v });
/** 25 and then 15 on every side. */
const twice: CutFold = { ...every(40), second: every(15) };
/** The lines on a layer of a cutting file, from and to, in the units of the file. */
const linesOn = (dxf: string, layer: string) =>
  dxf.split(/\r\n0\r\nLINE\r\n/).slice(1).flatMap((part) => {
    const s = `\r\n${part.split("\r\n0\r\n")[0]}\r\n`;
    const at = (code: number) => Number(new RegExp(`\\r\\n\\s*${code}\\r\\n([-\\d.]+)\\r\\n`).exec(s)![1]);
    return s.includes(`\r\n${layer}\r\n`) ? [[at(10), at(20), at(11), at(21)]] : [];
  });

test("the blank is the face with both folds, with a groove for each and slanted ends behind the face", () => {
  const f = foldedPattern([rect], twice);
  expect(f.clash).toBeUndefined();
  expect(f.box).toEqual({ x0: -40, y0: -40, x1: 1040, y1: 540 });
  expect(f.folds).toHaveLength(8);
  expect([...new Set(f.folds.filter((q) => q.a.y === q.b.y).map((q) => q.a.y))].sort((a, b) => a - b)).toEqual([-25, 0, 500, 525]);
  // The edge at the bottom stops 4 mm short, and behind the face it gets shorter by as much as it is deep.
  for (const [x, y] of [[4, 0], [4, -25], [19, -40], [981, -40], [996, -25]]) expect(has(f.outer, x, y)).toBe(true);
  for (const [x, y] of [[-25, 0], [-40, 15], [-40, 485]]) expect(has(f.outer, x, y)).toBe(true);
  // What one fold takes off moves both grooves in, and never the blank: between them lies what the first fold adds.
  const g = foldedPattern([rect], twice, 2);
  expect(g.box).toEqual(f.box);
  expect([...new Set(g.folds.filter((q) => q.a.x === q.b.x).map((q) => q.a.x))].sort((a, b) => a - b)).toEqual([-24, 1, 999, 1024]);
});

test("a panel by itself folds like the same panel of a wall layout", () => {
  // The layout gives finished depths, 1" and 1/2", with 2 mm taken off by each fold.
  const layout = { returns: [27, 17], fold: 2 } as unknown as PanelLayout;
  const wall = flatPattern(layout, { x: 0, y: 0, width: 1000, outer: rect, holes: [] });
  const one = foldedPattern([rect], twice, 2);
  const spots = (r: Vec2[]) => r.map((p) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`).sort();
  // The layout also has the points where a notch runs straight on along a fold.
  expect(spots(wall.outer)).toEqual(expect.arrayContaining(spots(one.outer)));
  expect(area(one.outer)).toBeCloseTo(area(wall.outer), 6);
  expect(one.folds).toEqual(wall.folds);
});

test("sides can differ, and notches and windows fold once", () => {
  const f = foldedPattern([rect], { left: 20, right: 0, top: 40, bottom: 20, second: { left: 0, right: 0, top: 15, bottom: 0 } });
  expect(f.box).toEqual({ x0: -20, y0: -20, x1: 1000, y1: 540 });
  expect(f.folds).toHaveLength(4);
  const notched = ring([0, 0], [1000, 0], [1000, 300], [700, 300], [700, 500], [0, 500]);
  const n = foldedPattern([notched, ring([300, 200], [300, 300], [500, 300], [500, 200])], twice);
  expect(n.clash).toBeUndefined();
  // Four outer edges twice, two in the notch and four in the window once.
  expect(n.folds).toHaveLength(4 * 2 + 2 + 4);
  expect(n.slits[0]).toEqual([{ x: 700, y: 300 }, { x: 725, y: 325 }]);
});

test("parts that would meet behind the face are a clash", () => {
  const strip = ring([0, 0], [1000, 0], [1000, 60], [0, 60]);
  const sides = (v: number): CutFold => ({ left: 0, right: 0, top: 20 + v, bottom: 20 + v, second: { left: 0, right: 0, top: v, bottom: v } });
  expect(foldedPattern([strip], sides(29)).clash).toBeUndefined();
  expect(foldedPattern([strip], sides(31)).clash).toBe(true);
  // Behind a window it would show.
  const window = (y: number) => ring([400, y], [400, 300], [600, 300], [600, y]);
  expect(foldedPattern([rect, window(80)], { ...every(75), second: every(60) }, 0, { inner: 0 }).clash).toBeUndefined();
  expect(foldedPattern([rect, window(50)], { ...every(75), second: every(60) }, 0, { inner: 0 }).clash).toBe(true);
});

test("the drawing of one panel says and draws both folds, and its cutting file has them", () => {
  const file = join(dir, "one.tcad");
  tcad("new", file, "--units", "architectural");
  const draw = (args: object) => tcad("draw.foldedPanel", file, "--args", JSON.stringify({ panel: "P-3", width: "40 in", height: "20 in", quantity: 4, replace: true, ...args }));
  const once = draw({ fold: "1 in" });
  expect(once.data).toMatchObject({ folds: '1" on every side', flat: { text: '42" x 22"' }, foldLines: 4 });
  expect(readFileSync(file, "utf8")).toContain("EACH FOLDS BACK ONCE, BY 90 DEGREES.");
  const r = draw({ fold: "1 in", second: "1/2 in", bend: "0.08 in" });
  expect(r.data).toMatchObject({ folds: '1", then again 1/2" on every side', flat: { text: '43" x 23"' }, foldLines: 8 });
  const text = readFileSync(file, "utf8").replace(/\\n/g, " ");
  expect(text).toContain("A SECOND TIME");
  expect(text).not.toContain("BACK ONCE");
  const out = join(dir, "one.zip");
  const c = tcad("panels.cut", file, "--out", out);
  expect(c.data.files).toMatchObject([{ name: "P-3_back.dxf", folded: true }]);
  expect(c.data.files[0].width / IN).toBeCloseTo(43, 6);
  expect(c.data.files[0].height / IN).toBeCloseTo(23, 6);
  expect(c.data.check.join(" ")).toContain("a second time, inward");
  const dxf = strFromU8(unzipSync(readFileSync(out))["P-3_back.dxf"]);
  const level = linesOn(dxf, "VGROOVE").filter(([, y, , v]) => Math.abs(y - v) < 1e-6).map(([, y]) => +y.toFixed(3)).sort((a, b) => a - b);
  expect(level).toEqual([0.54, 1.54, 21.46, 22.46]);
  // One side alone, and what doesn't add up is asked about.
  expect(draw({ fold: "1 in", secondTop: "1/2 in" }).data).toMatchObject({ folds: 'left 1", right 1", top 1", then again 1/2", bottom 1"', flat: { text: '42" x 22 1/2"' }, foldLines: 5 });
  expect(draw({ second: "1/2 in" }).error.message).toContain("first fold");
  expect(draw({ top: "1 in", secondLeft: "1/2 in" }).error.message).toContain("first fold");
});

test("cut list, drawing and cutting files of a color have one size", async () => {
  const pdf = join(dir, "wall.pdf");
  writeFileSync(pdf, pdfOf(cutSheet()));
  const file = join(dir, "job.tcad");
  tcad("new", file, "--units", "architectural");
  const extra = (...a: string[]) => tcad("cutlist.extra", file, "--pdf", pdf, "--color", "oak", ...a);
  expect(extra("--second", '1/2"').error.message).toContain("first fold");
  expect(extra("--fold", '1"', "--second", '1/2"').ok).toBe(true);
  const list = () => tcad("cutlist", pdf, "--color", "oak", "--drawing", file).data;
  expect(list().folds).toBe('1", then again 1/2" on every side');
  // A side changed later keeps what is known of its second fold, unless it folds no more.
  extra("--top", '2"');
  expect(list().folds).toBe('left 1", then again 1/2", right 1", then again 1/2", top 2", then again 1/2", bottom 1", then again 1/2"');
  extra("--top", "0");
  expect(list().folds).toContain("top none");
  extra("--fold", '1"', "--second", '1/2"');
  const { sizes } = list();
  expect(tcad("cutlist.draw", file, "--pdf", pdf, "--color", "oak").ok).toBe(true);
  tcad("panels.number", file);
  const out = join(dir, "job.zip");
  const cut = tcad("panels.cut", file, "--out", out).data;
  const one = cut.files.find((f: { panel: string }) => f.panel === "P-1");
  expect([one.width / IN, one.height / IN].map((v) => +v.toFixed(2))).toEqual([51, 27]);
  expect(JSON.stringify(sizes[0])).toContain("51");
  expect(cut.check.join(" ")).toContain("only once and without its second fold");
  expect(tcad("draw.foldedPanel", file, "--panel", "P-1").data).toMatchObject({ folds: '1", then again 1/2" on every side', flat: { text: '51" x 27"' }, foldLines: 8 });
  // The same with the flags of the count itself.
  expect(tcad("cutlist", pdf, "--color", "oak", "--fold", '1"', "--second", '1/2"', "--second-top", "0").data.folds).toBe('left 1", then again 1/2", right 1", then again 1/2", top 1", bottom 1", then again 1/2"');
});

test("a job keeps the second fold and can get it later", () => {
  const pdf = join(dir, "job.pdf");
  writeFileSync(pdf, pdfOf(cutSheet()));
  const folder = join(dir, "job");
  const first = tcad("job", pdf, "--out", folder, "--color", "oak", "--fold", '1"');
  expect(first.ok).toBe(true);
  expect(tcad("job", folder, "--second", '1/2"').ok).toBe(true);
  const job = JSON.parse(readFileSync(join(folder, "job.json"), "utf8"));
  expect(job).toMatchObject({ fold: '1"', second: '1/2"' });
  expect(job.last.result.colors[0].fold).toBe('1", then again 1/2" on every side');
});

test("a damaged second fold takes the folds with it, so that nothing folds in the wrong place", () => {
  const read = (fold: unknown) => readCutFixes([{ pdf: { name: "a.pdf", bytes: 5, print: "0".repeat(16) }, extras: [{ waste: 5, fold }] }])[0].extras![0].fold;
  expect(read(twice)).toEqual(twice);
  expect(read(every(25))).toEqual(every(25));
  expect(read({ ...every(25), second: every(0) })).toEqual(every(25));
  for (const second of [every(25), every(-1), { left: 5 }, 5, null]) expect(read({ ...every(25), second })).toBeUndefined();
});
