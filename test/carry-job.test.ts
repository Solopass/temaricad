// A saved job goes on with a new version of its PDF: what is drawn as before stays, and only the rest is told. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { pdfPrint } from "../src/io/pdfStamp";
import { type CutFixes, noFixes } from "../src/kernel/cutFixes";
import { type CarryInput, addReport, carryJob } from "../src/state/carryJob";
import { type HolesRun, type JobInput, type ListRun, runJob } from "../src/state/jobFile";
import { GRAY, OAK } from "./cutSheets";
import { wall } from "./holeSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);

interface Look {
  /** The whole wall moved by this, in inches of the building. */
  by?: [number, number];
  /** Joints of the bottom row, and the height of the top row. */
  joints?: number[];
  top?: number;
  notch?: number;
  words?: string;
  oak?: string;
  more?: (s: Sheet) => unknown;
  /** Panels that are not there: "row column". */
  without?: string[];
}
/** Three rows of oak panels, all of them with sizes, and two gray ones above. */
function sheet({ by: [dx, dy] = [0, 0], joints = [48, 48, 48, 30], top = 24, notch = 8, words, oak = "PANEL COLOR A: OAK", more, without = [] }: Look = {}): Sheet {
  const s = new Sheet(48);
  for (let row = 0; row < 3; row++) {
    let x = dx;
    (row ? [48, 48, 48, 30] : joints).forEach((w, col) => {
      const [y, h] = [dy + row * 24.5, row === 2 ? top : 24];
      if (!without.includes(`${row} ${col}`)) {
        if (row === 1 && col === 2) s.fill([[x, y], [x + w, y], [x + w, y + 24 - 8], [x + w - notch, y + 24 - 8], [x + w - notch, y + 24], [x, y + 24]], OAK);
        else s.board(x, y, w, h, OAK);
      }
      if (row !== 1) s.dim(x, x + w, row ? dy + 86 : dy - 14, `${w}"`);
      if (!col) s.dim(y, y + h, dx - 14, `${h}"`, true);
      x += w + 0.5;
    });
  }
  s.board(0, 160, 60, 36, GRAY).board(60.5, 160, 60, 36, GRAY).dim(0, 60, 208, '60"').dim(60.5, 120.5, 208, '60"').dim(160, 196, -14, '36"', true);
  for (const [i, [rgb, name]] of ([[OAK, oak], [GRAY, "PANEL COLOR B: SLATE GRAY"]] as const).entries()) s.board(700, 400 - i * 20, 20, 12, rgb).text([726 + (name.length * 0.3 * 7 * 48) / 72, 406 - i * 20], name);
  s.text([500, -40], `SCALE: 1/4" = 1'-0"`).text([80, -45], "WEST ELEVATION", 12);
  if (words) s.text([500, 300], words);
  more?.(s);
  return s;
}
const version = async (pages: Sheet[], name: string) => { const bytes = pdfOf(...pages); return { open: await openPdfHere(bytes.slice()), bytes, name }; };
const RULES = { colors: [{ color: "oak", name: "Oak" }], fold: '1"', waste: 0 };
async function start(pages: Sheet[] = [sheet()], set: JobInput["set"] = RULES) {
  const old = await version(pages, "wall.pdf");
  const again = async (o: Partial<JobInput>) => (await runJob({ ...old, ...o })) as ListRun;
  return { old, again, one: await again({ set }) };
}
async function carry(from: { old: CarryInput["old"]; one: ListRun | HolesRun }, pages: Sheet[], more: Partial<CarryInput> = {}) {
  const r = (await carryJob({ job: from.one.job, old: from.old, now: await version(pages, "wall rev 2.pdf"), ...more }))!;
  return { ...r, list: (r.run as ListRun).done.lists[0].list, told: r.report.panels.map((p) => [p.what, p.was, p.now].filter(Boolean).join(" ")).sort() };
}
const ids = (run: ListRun) => Object.fromEntries(run.done.lists[0].list.sizes.map((s) => [s.id, `${+(s.width / 25.4).toFixed(2)} x ${+(s.height / 25.4).toFixed(2)}: ${s.count}`]));

test("a new version without a changed panel keeps every number", async () => {
  const s = await start();
  expect(ids(s.one)).toEqual({ "P-1": "48 x 24: 8", "P-2": "30 x 24: 3", "P-3": "48 x 24: 1" });
  const c = await carry(s, [sheet({ words: "REVISION 2" })]);
  expect(c.told).toEqual([]);
  expect(c.report).toMatchObject({ same: 12, retired: [] });
  expect(ids(c.run as ListRun)).toEqual(ids(s.one));
  expect(c.report.text).toContain("No panel changed.");
  expect(c.report.text).toMatch(/ALSO CHANGED ON THE SHEETS[\s\S]*REVISION 2/);
  expect(c.run.files.map((f) => f.name)).toEqual(expect.arrayContaining(["What changed.txt", "What changed marked.pdf"]));
  expect(c.run.job.last!.print).toBe(pdfPrint(pdfOf(sheet({ words: "REVISION 2" }))));
  // Going on after that is an ordinary run.
  const now = await version([sheet({ words: "REVISION 2" })], "wall rev 2.pdf");
  expect((await runJob({ ...now, old: c.run.job }))!.changes).toEqual([]);
  expect(carry(s, [sheet()])).rejects.toThrow("the same PDF");
});

test("only the changed panels are told, and their old numbers are over", async () => {
  const s = await start();
  // One joint moves by 2", so two panels change; one panel is gone, and the notch gets wider.
  const c = await carry(s, [sheet({ joints: [48, 46, 50, 30], without: ["1 0"], notch: 12 })]);
  expect(c.told).toEqual(["changed P-1 P-4", "changed P-1 P-5", "changed P-3 P-6", "gone P-1"]);
  expect(c.report.same).toBe(8);
  expect(ids(c.run as ListRun)).toMatchObject({ "P-1": "48 x 24: 5", "P-2": "30 x 24: 3" });
  // The notched one has the size it had, but no longer its number.
  expect(c.report.retired).toEqual(['P-3 (48" x 24" with a cutout or a slant)']);
  expect(c.report.text).toContain("P-1: 5, before 8");
  expect(c.report.text).toMatch(/P-1, 48" x 24", is now P-\d, 46" x 24" \(West Elevation, page 1\)/);
  expect(c.run.done.summary).toContain("THE PDF IS A NEW VERSION");
  // A number that is over is not given to the next new size either.
  const d = await carry({ old: await version([sheet({ joints: [48, 46, 50, 30], without: ["1 0"], notch: 12 })], "wall rev 2.pdf"), one: c.run }, [sheet({ joints: [48, 46, 50, 28], without: ["1 0"] })]);
  expect(d.told).toEqual(["changed P-2 P-7", "changed P-6 P-8"]);
});

test("a released panel that changed stops everybody, the others stay released", async () => {
  const s = await start();
  const one = await s.again({ old: s.one.job, answered: s.one.job.last!.questions.map((_, k) => k + 1), set: { sheet: "62x196in", turn: false, gap: '1/4"' } });
  const free = await s.again({ old: one.job, release: "all" });
  const gave = free.job.released!["PANEL COLOR A: OAK"].map((r) => r.panel).sort();
  expect(gave).toEqual(["P-1", "P-2", "P-3"]);
  const c = await carry({ ...s, one: free }, [sheet({ notch: 12, oak: "PANEL TYPE A: OAK" })]);
  expect(c.told).toEqual(["changed P-3 P-4"]);
  expect(c.report.text).toMatch(/STOP: PANELS THAT WERE RELEASED FOR CUTTING\n {2}P-3 was released/);
  expect(c.run.done.summary).toContain("STOP, a released panel has changed. P-3");
  const now = (c.run as ListRun).done.lists[0].open.sizes;
  expect(now.map((q) => [q.id, q.released])).toEqual(expect.arrayContaining([["P-1", 8], ["P-2", 3], ["P-4", 0]]));
});

test("a wall that moved on the page, or a sheet at another place in the set, is still the same", async () => {
  const s = await start();
  const c = await carry(s, [sheet({ by: [37, 21], joints: [48, 48, 48, 28] })]);
  expect(c.told).toEqual(["changed P-2 P-4"]);
  expect(c.report.same).toBe(11);
  const cover = new Sheet(48).text([200, 200], "DRAWING INDEX AND GENERAL NOTES").text([300, 100], "COVER");
  const d = await carry(s, [cover, sheet()]);
  expect(d.told).toEqual([]);
  expect(d.report.text).toContain("Page 1 is new in this version, and counted too");
  expect((d.run as ListRun).done.lists[0].list.pieces.every((p) => p.page === 2)).toBe(true);
});

test("corrections go along with the panels they were made for", async () => {
  const s = await start();
  const at = (col: number, row: number) => s.one.done.lists[0].list.pieces.filter((p) => !p.out).sort((a, b) => a.box.minY - b.box.minY || a.box.minX - b.box.minX)[row * 4 + col].key;
  const fixes: CutFixes = {
    ...noFixes({ name: "wall.pdf", bytes: s.old.bytes.length, print: pdfPrint(s.old.bytes) }),
    panels: [{ panel: at(0, 0), width: 1200 }, { panel: at(3, 0), width: 750 }, { panel: at(0, 1), out: true }, { panel: at(1, 1), keep: true }],
    added: [{ page: 1, color: "PANEL COLOR A: OAK", at: [900, 600], width: 500, height: 500 }],
  };
  const one = await s.again({ old: s.one.job, fixes });
  expect(one.done.lists[0].list.count).toBe(12);
  const c = await carry({ ...s, one }, [sheet({ by: [12, 0], joints: [48, 48, 48, 28], oak: "PANEL TYPE A: OAK" })], { fixes });
  expect(c.told).toHaveLength(1);
  expect(c.report.same).toBe(11);
  expect(c.fixes!.pdf).toMatchObject({ name: "wall rev 2.pdf" });
  expect(c.fixes!.panels).toHaveLength(3);
  expect(c.fixes!.added[0].color).toBe("PANEL TYPE A: OAK");
  expect(c.list.pieces.filter((p) => p.hand).map((p) => p.hand).sort()).toEqual(["added", "out", "right", "size"]);
  expect(c.report.text).toMatch(/given as width by hand and is drawn differently now\. The correction was not taken along/);
  expect(c.report.text).toContain('is called "PANEL TYPE A: OAK" in the new version');
});

test("an answer counts until the panel it is about changes", async () => {
  // One panel is drawn `w` wide, and 41" is written at it.
  const wrong = (w: number) => { const s = sheet({ joints: [48, 48, w, 30] }); s.ops = s.ops.map((o) => o.replace(`(${w}")`, '(41")')); return s; };
  const s = await start([wrong(44)]);
  const no = s.one.job.last!.questions.findIndex((q) => q.includes('41"')) + 1;
  expect(no).toBeGreaterThan(0);
  const one = await s.again({ old: s.one.job, answered: [no] });
  expect(one.done.message).not.toContain('41"');
  const words = wrong(44).text([500, 300], "REVISION 2");
  const c = await carry({ ...s, one }, [words]);
  expect(c.run.job.answered).toHaveLength(1);
  expect(c.run.done.message).not.toContain('41"');
  const d = await carry({ ...s, one }, [wrong(45)]);
  expect(d.run.done.message).toContain('41"');
  expect(d.run.job.answered).toBeUndefined();
});

/** The wall of test/holeSheets with some of its drawing changed. */
const holeWall = async (name: string, ...edits: [string, string][]) => {
  let text = Array.from(wall(), (c) => String.fromCharCode(c)).join("");
  for (const [a, b] of edits) { if (!text.includes(a)) throw new Error(`${a} is not there`); text = text.replace(a, b); }
  const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
  return { open: await openPdfHere(bytes.slice()), bytes, name };
};
test("panels keep their holes, and a new number at the same place is followed", async () => {
  const old = await holeWall("wall.pdf");
  const one = (await runJob({ ...old, set: { holes: ["K-9 to K-12"], edges: "K-10: top=3", thickness: "3/8" } })) as HolesRun;
  // K-12 is K-21 now, and K-11 is gone (its number with it).
  const now = await holeWall("wall rev 2.pdf", ["(K-12) Tj", "(K-21) Tj"], ["(K-11) Tj", "(    ) Tj"]);
  const c = (await carryJob({ job: one.job, old, now }))!;
  const run = c.run as HolesRun;
  expect(run.done.result.panels.map((p) => p.mark)).toEqual(["K-9", "K-10", "K-21"]);
  for (const [was, is] of [["K-9", "K-9"], ["K-10", "K-10"], ["K-12", "K-21"]]) expect(run.done.result.panels.find((p) => p.mark === is)!.holes).toEqual(one.done.result.panels.find((p) => p.mark === was)!.holes);
  expect(c.report.text).toContain("K-12 is K-21 now");
  expect(c.report.text).toContain("gone from the sheet: K-11");
  expect(c.report.retired.map((t) => t.split(" ")[0]).sort()).toEqual(["K-11", "K-12"]);
  expect(run.job.holes).toEqual(["K-9", "K-10", "K-21"]);
  expect(run.done.settled).toEqual([]);

  // Holes that were at other places before stay there until a rule changes.
  const shifted = structuredClone(one.job);
  shifted.last!.holes!.panels[0].holes = shifted.last!.holes!.panels[0].holes.map(([x, y, f]) => [x, y > 200 ? y - 20 : y, f]);
  const d = (await carryJob({ job: shifted, old, now }))!.run as HolesRun;
  expect(d.done.result.panels[0].holes).toEqual(shifted.last!.holes!.panels[0].holes);
  expect(d.done.summary).toContain("K-9: this panel is as before, so it keeps its holes");
  const same = (await runJob({ ...now, old: d.job })) as HolesRun;
  expect(same.done.result.panels[0].holes).toEqual(shifted.last!.holes!.panels[0].holes);
  const other = (await runJob({ ...now, old: d.job, set: { edges: "bottom=4" } })) as HolesRun;
  expect(other.done.result.panels[0].holes).not.toEqual(shifted.last!.holes!.panels[0].holes);
  expect(other.job.kept).toBeUndefined();
});

test("tcad job goes on with a new PDF, and keeps the files of the older version", () => {
  const dir = mkdtempSync(join(tmpdir(), "carry-"));
  try {
    const at = (...p: string[]) => join(dir, ...p);
    const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
    writeFileSync(at("wall.pdf"), pdfOf(sheet()));
    writeFileSync(at("rev2.pdf"), pdfOf(sheet({ joints: [48, 46, 50, 30] })));
    expect(tcad("job", at("wall.pdf"), "--out", at("job"), "--color", "oak").code).toBe(0);
    expect(tcad("job", at("job"), "--pdf", at("none.pdf")).error.message).toContain("no file");
    expect(tcad("job", at("job"), "--pdf", at("rev2.pdf"), "--old-pdf", at("rev2.pdf")).error.message).toContain("is not the PDF that this job was made from");
    const r = tcad("job", at("job"), "--pdf", at("rev2.pdf"));
    expect(r.data.older).toContain("Older version");
    expect(r.data.changes[0]).toBe("10 panels are as before and keep their numbers. 2 changed, 0 new, 0 gone.");
    expect(readFileSync(at("job", "What changed.txt"), "utf8")).toContain("wall.pdf is replaced by rev2.pdf");
    expect(JSON.parse(readFileSync(at("job", "job.json"), "utf8")).pdf).toBe("../rev2.pdf");
    expect(existsSync(at("job", "Older version", "Questions to send.txt"))).toBe(true);
    // The older version is a job of its own that still runs.
    expect(tcad("job", at("job", "Older version")).data.changes).toEqual([]);
    expect(tcad("job", at("job")).data.changes).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("addReport handles a summary without a blank line", () => {
  const run = { done: { summary: "Panel job: single line" }, files: [{ name: "Read this first.txt", data: "Panel job: single line" }], job: { pdf: "a.pdf", last: { files: ["Read this first.txt"] } } } as unknown as Parameters<typeof addReport>[0];
  addReport(run, { head: "NEW VERSION\n", files: [{ name: "What changed.txt", data: "ok" }] });
  expect(run.done.summary).toBe("NEW VERSION\n\nPanel job: single line");
  expect(run.files.map((f) => f.name)).toEqual(["Read this first.txt", "What changed.txt"]);
});
