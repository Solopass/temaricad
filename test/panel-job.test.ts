// `tcad job` and Save Whole Job: one run from a PDF and the rules of the job giver to every file and question. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type CutPage, readCutPage } from "../src/state/cutList";
import { type PanelJob, changesOf, panelJob, wordingOf } from "../src/state/panelJob";
import { GRAY, OAK, cutSheet } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const IN = 25.4;
/** Nothing goes on the edges, so nothing is asked about it. */
const hardware = { profile: [], fasteners: [] };
const fold = (v: number) => ({ left: v * IN, right: v * IN, top: v * IN, bottom: v * IN });

const pagesOf = async (bytes: Uint8Array): Promise<CutPage[]> => [await readCutPage(await openPdfHere(bytes.slice()), 1)];
const jobOf = async (s: Sheet, job: Partial<PanelJob> = {}) => {
  const bytes = pdfOf(s);
  return (await panelJob(await pagesOf(bytes), bytes, { pdf: "wall.pdf", colors: [{ color: "oak" }], ...job }))!;
};
const asks = (d: { items: { ask: boolean; text: string }[] }) => d.items.filter((q) => q.ask).map((q) => q.text).join("\n");

test("rules that nobody gave are questions, and given ones are not", async () => {
  const none = await jobOf(cutSheet());
  expect(asks(none)).toMatch(/edges fold back[\s\S]*size are the full sheets[\s\S]*waste/);
  expect(none.summary).toContain("Folded edges: NOT GIVEN");
  expect(none.files.map((f) => f.name)).toEqual(["Read this first.txt", "PANEL COLOR A OAK cut list.xlsx", "PANEL COLOR A OAK open questions.pdf", "PANEL COLOR A OAK marked up.pdf", "PANEL COLOR A OAK labels.pdf", "Lists per wall.pdf", "What to measure on site.pdf", "What to measure marked.pdf", "Questions to send.txt"]);
  const rules = { fold: fold(1), waste: 0, stock: { width: 60 * IN, height: 120 * IN, gap: 6, margin: 0, turn: false }, hardware };
  // The sheet has one notched panel, and a rule for four sides says nothing about its notch.
  const notch = asks(await jobOf(cutSheet(), rules));
  expect(notch).toMatch(/^1 panel \(P-\d+\) has a notch or a slanted edge\. .*$/);
  const all = await jobOf(cutSheet(), { ...rules, answered: [notch] });
  expect(asks(all)).toBe("");
  expect(all.message).toBe("");
  expect(all.summary).toContain('1" on every side, as given');
  expect(all.files.map((f) => f.name)).toEqual(["Read this first.txt", "PANEL COLOR A OAK cut list.xlsx", "PANEL COLOR A OAK open questions.pdf", "PANEL COLOR A OAK marked up.pdf", "PANEL COLOR A OAK sheet layouts.pdf", "PANEL COLOR A OAK labels.pdf", "Lists per wall.pdf", "What to measure on site.pdf", "What to measure marked.pdf"]);
});

test("the trimmed edge of a sheet stays a question until its amount is given", async () => {
  const stock = { width: 97 * IN, height: 49 * IN, gap: 6.35, turn: false };
  const open = await jobOf(cutSheet(), { fold: fold(0), waste: 0, stock, hardware });
  const q = open.items.filter((i) => i.ask);
  expect(q).toHaveLength(1);
  expect(q[0].text).toMatch(/^How much is trimmed off each edge .* stays at 4 full sheets, with 1\/2" it takes \d+ full sheets/);
  expect(open.summary).toMatch(/To buy: 4 full sheets .* NOT FINAL: nobody said how much is trimmed .* With 1\/2" off each edge it is \d+/);
  const ticked = await jobOf(cutSheet(), { fold: fold(0), waste: 0, stock, hardware, answered: [wordingOf(q[0])] });
  expect(ticked.message).toContain("How much is trimmed");
  for (const margin of [0, 12.7]) {
    const done = await jobOf(cutSheet(), { fold: fold(0), waste: 0, hardware, stock: { ...stock, margin } });
    expect(done.message).toBe("");
    expect(done.summary).not.toContain("NOT FINAL");
    expect(done.lists[0].stock!.sheets > 4).toBe(margin > 0);
  }
});

test("a size that doesn't fit is asked about in the job of the panel it is for, not in one of another color", async () => {
  // The gray panel is written 64" wide and drawn 66".
  const wall = () => cutSheet().board(300, 100, 66, 36, GRAY).dim(300, 366, 148, '64"');
  const oak = await jobOf(wall());
  expect(asks(oak)).not.toContain('64"');
  const told = oak.items.filter((q) => q.text.includes('64"'));
  expect(told.map((q) => [q.ask, q.holds.length])).toEqual([[false, 0]]);
  expect(told[0].text).toContain("it seems to be about something else");
  expect(asks(await jobOf(wall(), { colors: [{ color: "gray" }] }))).toContain('64"');
});

test("a rule in the instructions is not looked for on the sheet, and a size to be P-1 is", async () => {
  const words = 'Oak, 30" x 24" is P-1, add 1 3/4" on every side, full sheets 62" x 196"';
  const stock = { width: 62 * IN, height: 196 * IN };
  const d = await jobOf(cutSheet(), { asked: words, fold: fold(1.75), stock, first: [[30 * IN, 24 * IN]] });
  expect(asks(d)).not.toMatch(/You mention/);
  expect(d.lists[0].list.sizes[0]).toMatchObject({ id: "P-1", count: 3 });
  // Named the other way round it is the same panel.
  expect((await jobOf(cutSheet(), { first: [[24 * IN, 30 * IN]] })).lists[0].list.sizes[0].count).toBe(3);
  const gone = await jobOf(cutSheet(), { asked: 'P-1 is 77" x 24"', first: [[77 * IN, 24 * IN]] });
  expect(asks(gone)).toContain('77" x 24" should be one of the first panel numbers');
  expect(gone.lists[0].list.sizes[0].count).toBe(11);
  // Without the rule the same words are looked up.
  expect(asks(await jobOf(cutSheet(), { asked: words }))).toContain('You mention panels of 196" x 62"');
});

test("contradictions of the sheet and hatched pieces are asked once, with their place and what they change", async () => {
  const s = new Sheet(48).board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS");
  for (let i = 0; i < 4; i++) s.board(i * 48.5, 0, 48, 30, OAK).dim(i * 48.5, i * 48.5 + 48, -14, i === 2 ? '46"' : '48"');
  s.text([90, -60], "WEST ELEVATION", 14).text([400, 200], "FIELD VERIFY");
  const d = await jobOf(s);
  const differ = d.items.filter((q) => /46"/.test(q.text));
  expect(differ).toHaveLength(1);
  expect(differ[0]).toMatchObject({ ask: true, places: [{ page: 1 }] });
  expect(differ[0].text).toContain("West Elevation: panel P-");
  expect(differ[0].text).toMatch(/I used the (written|drawn) size/);
  expect(asks(d)).toContain('says "verify"');
  expect(d.files.some((f) => f.name === "Questions marked.pdf")).toBe(true);
  expect(d.items.map((q) => q.no)).toEqual(d.items.map((_, i) => i + 1));
  // An answered question does not come again.
  const less = await jobOf(s, { answered: [wordingOf(differ[0])] });
  expect(less.message).not.toContain('46"');
  expect(less.summary).toContain("1 question marked as answered");
});

test("several colors share the questions that are about all of them", async () => {
  const d = await jobOf(cutSheet(), { colors: [], waste: 5 });
  expect(d.lists.map((l) => l.list.count)).toEqual([15, 2]);
  expect(d.message.match(/fold back/g)).toHaveLength(1);
  expect(d.files.map((f) => f.name)).toContain("All colors cut list.xlsx");
  const own = await jobOf(cutSheet(), { colors: [{ color: "oak", fold: fold(1) }, { color: "slate", prefix: "S-" }] });
  expect(own.message).toContain("PANEL COLOR B: SLATE GRAY: Do the panel edges");
  expect(own.lists[1].list.sizes[0].id).toBe("S-1");
  expect((await jobOf(cutSheet())).summary).toContain("not in this job: PANEL COLOR B: SLATE GRAY");
  expect(jobOf(cutSheet(), { colors: [{ color: "walnut" }] })).rejects.toThrow('No color is called "walnut"');
  expect(jobOf(cutSheet(), { colors: [{ color: "oak" }, { color: "panel color a oak" }] })).rejects.toThrow("twice");
});

test("what changed is said size by size", () => {
  const one = (sizes: [string, number, number][]) => ({ colors: [{ color: "oak", name: "Oak", panels: sizes.reduce((s, q) => s + q[2], 0), face: 1e6, sheets: sizes.length, sizes: sizes.map(([id, w, count]) => ({ id, width: w * IN, height: 24 * IN, count })) }] });
  expect(changesOf(one([["P-1", 48, 5]]), one([["P-1", 48, 5]]), "in")).toEqual([]);
  expect(changesOf(one([["P-1", 48, 5], ["P-2", 30, 1]]), one([["P-1", 48, 4], ["P-3", 31, 2], ["P-4", 9, 1]]), "in")).toEqual(["Oak: 7 panels, before 6.", "Oak: 3 full sheets, before 2.", "Oak: P-1: 4, before 5.", 'Oak: P-3 is new: 2 of 31" x 24".', 'Oak: P-4 is new: 1 of 9" x 24".', 'Oak: P-2 is gone (1 of 30" x 24").']);
});

test("tcad job keeps its folder: rules, corrections, numbers and answers", () => {
  const dir = mkdtempSync(join(tmpdir(), "job-"));
  try {
    const [pdf, out] = [join(dir, "wall.pdf"), join(dir, "job")];
    writeFileSync(pdf, pdfOf(cutSheet()));
    const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
    const a = tcad("job", pdf, "--out", out, "--color", "oak", "--name", "Oak", "--fold", '1"', "--sheet", "62x196in", "--first", "30x24", "--asked", 'Oak, P-1 is 30" x 24"');
    expect(a.code).toBe(0);
    expect(a.data.colors[0]).toMatchObject({ color: "Oak", panels: 15, number1: 'P-1: 30" x 24"' });
    expect(a.data.changes).toBeUndefined();
    expect(readdirSync(out).sort()).toEqual([...a.data.files].sort());
    const book = () => Object.values(unzipSync(new Uint8Array(readFileSync(join(out, "Oak cut list.xlsx"))))).map((b) => strFromU8(b)).join("\n");
    expect(book()).toContain('<sheet name="Questions"');
    // One small panel gets another size, and the cutter's room is known now.
    const job = () => JSON.parse(readFileSync(join(out, "job.json"), "utf8"));
    const small = job().last.numbers["PANEL COLOR A: OAK"].find((q: { id: string }) => q.id === "P-1").key;
    expect(tcad("cutlist.set", join(out, "corrections.tcad"), "--pdf", pdf, "--panel", small, "--width", '31"').code).toBe(0);
    const b = tcad("job", out, "--gap", '3/8"');
    expect(b.code).toBe(0);
    expect(b.data.colors[0].panels).toBe(15);
    expect(b.data.changes).toContain("Oak: P-1: 2, before 3.");
    expect(b.data.changes).toContain('Oak: P-4 is new: 1 of 31" x 24".');
    expect(b.data.questions).not.toContain("cutter");
    expect(job()).toMatchObject({ pdf: "../wall.pdf", fold: '1"', gap: '3/8"', sheet: "62x196in" });
    // Taken back, its number stays unused for others.
    expect(tcad("cutlist.set", join(out, "corrections.tcad"), "--panel", small, "--width", '32"').code).toBe(0);
    expect(tcad("job", out).data.changes).toContain('Oak: P-5 is new: 1 of 32" x 24".');
    // Everything is answered, so the old message must not stay behind.
    expect(existsSync(join(out, "Questions to send.txt"))).toBe(true);
    const left = job().last.questions.length;
    const every = Array.from({ length: left }, (_, i) => i + 1).join(",");
    // A tick is no amount.
    expect(tcad("job", out, "--answered", every).data.questions).toContain("How much is trimmed off each edge");
    expect(job().answered.join()).not.toContain("trimmed");
    const c = tcad("job", out, "--margin", "0", "--profile", "none", "--fasteners", "none");
    expect(c.data.questions).toBe("");
    expect(c.data.removed).toContain("Questions to send.txt");
    expect(existsSync(join(out, "Questions to send.txt"))).toBe(false);
    // Mistakes.
    expect(tcad("job", out, "--answered", "99").error.message).toContain("no question 99");
    // What is to look at has numbers too, and holds panels until it is settled.
    if (c.data.colors[0].waiting) expect(tcad("job", out, "--answered", "1").data.colors[0].waiting).toBeLessThan(c.data.colors[0].waiting);
    expect(tcad("job", pdf, "--release", "all").error.message).toContain("ran before");
    const d = tcad("job", out, "--release", "all").data.colors[0];
    expect(d.released + d.waiting).toBe(15);
    expect(d.released).toBeGreaterThan(0);
    expect(tcad("job", out, "--release", "P-99").error.message).toContain("no panel P-99");
    expect(tcad("job", out, "--out", dir).code).toBe(2);
    expect(tcad("job", dir).error.message).toContain("no job ran there");
    expect(tcad("job", pdf, "--fold", "wide").code).toBe(2);
    expect(tcad("job", pdf, "--first", "48").error.message).toContain("must be sizes");
    expect(tcad("job", pdf, "--skip", "B").error.message).toContain("one color");
    expect(tcad("job", pdf, "--colour", "oak").error.message).toContain("Unknown flag");
    writeFileSync(pdf, pdfOf(cutSheet().text([10, 200], "REV 2")));
    expect(tcad("job", out).error.message).toContain("older version");
    rmSync(pdf);
    expect(tcad("job", out).error.message).toContain("not at");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
