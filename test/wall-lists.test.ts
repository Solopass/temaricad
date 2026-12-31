// Labels for the panels of a job and the lists per wall. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { type CutPage, readCutPage } from "../src/state/cutList";
import { type ListRun, runJob } from "../src/state/jobFile";
import { type JobDone, type PanelJob, panelJob, wallFiles, wordingOf } from "../src/state/panelJob";
import { WALLS_FILE, labelsOf, wallsOf } from "../src/state/wallLists";
import { GRAY, OAK, cutSheet } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const IN = 25.4;
const fonts = `${join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts")}/`;
type Word = { text: string; x: number; y: number; w: number; h: number };
/** The words of every page, mm from the lower left corner. */
async function wordsOn(pdf: Uint8Array): Promise<Word[][]> {
  const doc = await pdfjs.getDocument({ data: pdf.slice(), standardFontDataUrl: fonts, verbosity: 0 }).promise;
  const out: Word[][] = [];
  for (let k = 1; k <= doc.numPages; k++) {
    const { items } = await (await doc.getPage(k)).getTextContent();
    out.push(items.flatMap((i) => ("str" in i && i.str.trim() ? [{ text: i.str, x: (i.transform[4] * IN) / 72, y: (i.transform[5] * IN) / 72, w: (i.width * IN) / 72, h: (i.height * IN) / 72 }] : [])));
  }
  return out;
}
const file = (d: Pick<JobDone, "files">, name: RegExp) => d.files.find((f) => name.test(f.name))!.data as Uint8Array;
/** Two walls with titles and both colors, on one page each. */
const wall = (title: string, more = 0) => {
  const s = new Sheet(48).board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS");
  for (let i = 0; i < 4 + more; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, '48"');
  s.board(0, 30.5, 48, 30, GRAY).board(48.5, 30.5, 30, 30, GRAY);
  return s.dim(0, 30, -14, '30"', true).text([90, -60], title, 14);
};
async function jobOf(sheets: Sheet[], job: Partial<PanelJob> = {}) {
  const bytes = pdfOf(...sheets);
  const open = await openPdfHere(bytes.slice());
  const pages: CutPage[] = [];
  for (let k = 1; k <= sheets.length; k++) pages.push(await readCutPage(open, k));
  return (await panelJob(pages, bytes, { pdf: "wall.pdf", colors: [{ color: "oak", name: "Oak" }, { color: "gray", name: "Gray" }], ...job }))!;
}

test("every counted panel is on one wall and has one label, and the lists add up to the job", async () => {
  const d = await jobOf([wall("WEST ELEVATION"), wall("EAST ELEVATION", 1)]);
  const walls = wallsOf(d.lists);
  expect(walls.map((w) => [w.name, w.page])).toEqual([["West Elevation", 1], ["East Elevation", 2]]);
  const keys = walls.flatMap((w) => w.rows.flatMap((r) => r.pieces.map((p) => `${r.color} ${p.key}`)));
  const total = d.lists.reduce((s, l) => s + l.list.count, 0);
  expect(total).toBe(13);
  expect(new Set(keys).size).toBe(total);
  expect(keys).toHaveLength(total);
  for (const l of d.lists) {
    const labels = labelsOf(l, d.lists, d.states);
    expect(labels.map((q) => q.piece.key).sort()).toEqual(l.list.pieces.filter((p) => !p.out).map((p) => p.key).sort());
    for (const s of l.list.sizes) expect(labels.filter((q) => q.id === s.id)).toHaveLength(s.count);
  }
  expect(labelsOf(d.lists[0], d.lists, d.states).map((q) => `${q.id} ${q.wall} ${q.no}/${q.of}`)).toEqual([...[1, 2, 3, 4].map((k) => `P-1 West Elevation ${k}/4`), ...[1, 2, 3, 4, 5].map((k) => `P-1 East Elevation ${k}/5`)]);
  const printed = (await wordsOn(file(d, /^Oak labels/))).flat().map((w) => w.text);
  expect(printed.filter((t) => t === "P-1")).toHaveLength(9);
  const pages = (await wordsOn(file(d, /^Lists per wall/))).map((p) => p.map((w) => w.text));
  expect(pages).toHaveLength(3);
  expect(pages[0]).toContain(String(total));
  expect(d.summary).toContain('"Oak labels.pdf": 9 labels, one for every panel, on 1 sheet.');
  const xml = Object.entries(unzipSync(file(d, /cut list\.xlsx$/))).filter(([k]) => k.endsWith(".xml")).map(([, v]) => strFromU8(v)).join();
  expect(xml).toContain('name="Per wall"');
});

test("one title on two pages is two walls, and an area without a title has its letter", async () => {
  const walls = wallsOf((await jobOf([wall("WEST ELEVATION"), wall("WEST ELEVATION")])).lists);
  expect(walls.map((w) => w.name)).toEqual(["West Elevation, page 1", "West Elevation, page 2"]);
  const bare = wallsOf((await jobOf([cutSheet()], { colors: [{ color: "oak" }] })).lists);
  expect(bare.map((w) => w.name)).toEqual(["Area A on page 1"]);
});

test("a waiting panel's label says not to cut it, and each state starts on a sheet of its own", async () => {
  // The notch holds one panel when folds are given.
  const fold = { left: IN, right: IN, top: IN, bottom: IN };
  const rules = { colors: [{ color: "oak", name: "Oak" }], fold, waste: 0, stock: { width: 60 * IN, height: 120 * IN, gap: 6, margin: 0, turn: false } };
  const d = await jobOf([cutSheet()], { ...rules, release: "P-2" });
  const labels = labelsOf(d.lists[0], d.lists, d.states);
  const pages = (await wordsOn(file(d, /labels/))).map((p) => p.map((w) => w.text));
  expect([...new Set(pages.map((p) => p[0].split(":")[0]))]).toEqual(["Released by you", "No open question", "Waiting for an answer"]);
  const said = (p: string[], t: RegExp) => p.filter((w) => t.test(w)).length;
  const count = (s: string) => labels.filter((l) => l.state === s).length;
  expect(count("waiting")).toBe(1);
  expect(said(pages.flat(), /^DO NOT CUT\. Waits for no\. \d+$/)).toBe(1);
  expect(said(pages.flat(), /^NOT RELEASED YET$/)).toBe(count("open"));
  expect(said(pages[0], /DO NOT|NOT RELEASED/)).toBe(0);
  expect(said(pages[0], /^Cut .* wide x .* high$/)).toBe(count("released"));
  // Its answer frees the label too.
  const free = await jobOf([cutSheet()], { ...rules, answered: d.items.filter((q) => q.ask || q.holds.length).map(wordingOf) });
  expect(said((await wordsOn(file(free, /labels/))).flat().map((w) => w.text), /DO NOT CUT/)).toBe(0);
});

test("words stay on their label, also long ones, in inches and mm", async () => {
  const d = await jobOf([wall("NORTH ELEVATION OF THE COMMUNITY WING AND THE OLD MEDIA CENTER WITH ITS TOWER")], {});
  const long = d.lists.map((l) => ({ ...l, name: `${l.name} ${"composite panel with a very long name ".repeat(4)}` }));
  for (const units of ["in", "mm"] as const) {
    const lists = long.map((l) => ({ ...l, list: { ...l.list, units } }));
    const { files } = wallFiles(lists, d.states, `${"a long name of a file ".repeat(6)}.pdf`);
    const s = units === "in" ? { left: 3.97, across: 106.375, w: 101.6, h: 50.8, top: 279.4 - 12.7, rows: 5, paper: 215.9 } : { left: 4.65, across: 101.6, w: 99.1, h: 38.1, top: 297 - 15.15, rows: 7, paper: 210 };
    for (const f of files) for (const page of await wordsOn(f.data)) for (const w of page) {
      expect(w.x).toBeGreaterThan(3);
      expect(w.x + w.w).toBeLessThan(s.paper - 3);
      if (f.name === WALLS_FILE || w.y > s.top) continue;
      const col = w.x < s.left + s.across ? 0 : 1;
      const row = Math.floor((s.top - w.y) / s.h);
      expect(row).toBeLessThan(s.rows);
      expect(w.x + w.w).toBeLessThan(s.left + col * s.across + s.w - 2);
      expect(w.y + 0.75 * w.h).toBeLessThan(s.top - row * s.h);
    }
  }
});

test("labels have the numbers of the cutting files", async () => {
  const d = await jobOf([wall("WEST ELEVATION")], { colors: [{ color: "oak", name: "Oak" }] });
  const [first] = d.lists[0].list.pieces.filter((p) => !p.out);
  const { files } = wallFiles(d.lists, d.states, "wall.pdf", (p) => (p.key === first.key ? "P-1A" : p.id));
  const texts = (await wordsOn(files[0].data)).flat().map((w) => w.text);
  expect(texts.filter((t) => t === "P-1A")).toHaveLength(1);
  expect(texts.filter((t) => t === "P-1")).toHaveLength(3);
  expect(texts).toContain("1 of 3 with this number on this wall");
  const bytes = pdfOf(cutSheet());
  const run = (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set: { colors: [{ color: "oak", name: "Oak" }], cuts: true } })) as ListRun;
  const keys = run.done.lists[0].list.pieces.filter((p) => !p.out).map((p) => p.key).sort();
  expect([...run.cuts!.numbers.keys()].sort()).toEqual(keys);
});

test("a color that the sheets don't name is asked for, and no paper for the shop has its bare value", async () => {
  const s = new Sheet(48);
  for (let i = 0; i < 4; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, '48"');
  const bytes = pdfOf(s.dim(0, 30, -14, '30"', true));
  const open = await openPdfHere(bytes.slice());
  const code = "#8c5933";
  const job = async (more: object, old?: ListRun) => (await runJob({ open, bytes, name: "wall.pdf", set: { colors: [{ color: code, ...more }], cuts: true, sheet: "60x120in", gap: "1/4in", fold: '1"' }, ...(old ? { old: old.job } : {}) })) as ListRun;
  /** All words on paper and in the spreadsheets for the shop, by file. */
  const shop = async (r: ListRun) => {
    const zip = unzipSync(r.files.find((f) => f.name === "Cutting files.zip")!.data as Uint8Array);
    const all = [...r.files.map((f) => [f.name, f.data] as const).filter(([k]) => /(?:labels|per wall|layouts)\.pdf$|xlsx$/.test(k)), ...Object.entries(zip).filter(([k]) => /\.(?:pdf|xlsx)$/.test(k))] as [string, Uint8Array][];
    return Promise.all(all.map(async ([k, d]) => [k, k.endsWith("pdf") ? (await wordsOn(d)).flat().map((w) => w.text).join(" ") : Object.values(unzipSync(d)).map((v) => strFromU8(v)).join(" ")] as const));
  };
  const none = await job({});
  const ask = none.done.items.find((q) => q.text.includes("What are this material and color called?"))!;
  expect(ask).toMatchObject({ ask: true, holds: [] });
  const papers = await shop(none);
  expect(papers.length).toBeGreaterThan(5);
  for (const [k, t] of papers) expect(`${k} ${t.replaceAll(`No name given, color ${code}`, "").replaceAll(`name the color ${code}`, "").includes(code.slice(1))}`).toBe(`${k} false`);
  expect(papers.find(([k]) => k.includes("labels"))![1]).toContain(`No name given, color ${code}`);
  // The name settles it, a tick doesn't, and the panels keep their numbers.
  const ticked = (await runJob({ open, bytes, name: "wall.pdf", old: none.job, answered: [ask.no] })) as ListRun;
  expect(ticked.done.message).toContain("called?");
  const named = await job({ name: "Taupe Gray" }, none);
  expect(named.done.message).not.toContain("called?");
  expect(named.done.lists[0].numbers).toEqual(none.done.lists[0].numbers);
  expect(named.stale.some((f) => f.includes("labels"))).toBe(true);
  const after = await shop(named);
  expect(after.filter(([, t]) => t.includes(code.slice(1))).map(([k]) => k)).toEqual([]);
  expect(after.filter(([, t]) => t.includes("Taupe Gray")).map(([k]) => k).join()).toMatch(/labels.*per wall.*Cutting list.*Picture of the sheets/);
});

test("a zero-size panel ring on a label does not produce NaN or Infinity coordinates", async () => {
  const { printLabels } = await import("../src/state/wallLists");
  const d = await jobOf([wall("WEST ELEVATION")], { colors: [{ color: "oak", name: "Oak" }] });
  const [label] = labelsOf(d.lists[0], d.lists, d.states);
  const flat = { ...label, piece: { ...label.piece, ring: [{ x: 10, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 10 }] } };
  const pdf = strFromU8(printLabels([flat], d.lists[0], "wall.pdf").pdf);
  expect(pdf).not.toContain("NaN");
  expect(pdf).not.toContain("Infinity");
});

test("thermal roll-printer preset emits one 4x2 label per page", async () => {
  const { labelSheet, printLabels } = await import("../src/state/wallLists");
  expect(labelSheet("in", "thermal")).toContain('4" x 2" thermal');
  const d = await jobOf([wall("WEST ELEVATION")], { colors: [{ color: "oak", name: "Oak" }] });
  const labels = labelsOf(d.lists[0], d.lists, d.states);
  const out = printLabels(labels, d.lists[0], "wall.pdf", "thermal");
  expect(out.labels).toBe(labels.length);
  expect(out.sheets).toBe(labels.length);
  expect(out.pdf.byteLength).toBeGreaterThan(500);
});

test("a job with thermal labels says so in its summary, not sheets of ten", async () => {
  const d = await jobOf([wall("WEST ELEVATION")], { colors: [{ color: "oak", name: "Oak" }], labelPreset: "thermal" });
  const read = d.files.find((f) => f.name === "Read this first.txt")!.data as string;
  expect(read).toContain('4" x 2" thermal roll');
  expect(read).not.toContain("Avery");
});
