// One panel job with cutting files for every color: numbers start again for each, so nothing of two colors may lie together. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { run } from "../src/cli/run";
import { type JobInput, type ListRun, jobZip, readJobZip, runJob } from "../src/state/jobFile";
import { readCutPage } from "../src/state/cutList";
import { recutJob } from "../src/state/recut";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const bytes = pdfOf(cutSheet());
const FULL = { fold: '1"', bend: "0", cuts: true, sheet: "62x196in", gap: '1/4"', margin: '1/2"', waste: 0, turn: false, profile: "none", fasteners: "none", notches: "out" };
const listJob = async (set: JobInput["set"], more: Partial<JobInput> = {}) => (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set, ...more })) as ListRun;
const savedOf = (r: ListRun) => readJobZip(jobZip(r, { name: "wall.pdf", bytes }), "wall job.zip");
const pdf = await openPdfHere(bytes.slice());
const page = await readCutPage(pdf, 1);
const first = await listJob(FULL);
const [a, b] = first.done.lists.map((l) => l.name);
const safe = (name: string) => name.replace(":", "-");
const zip = unzipSync(savedOf(first).cutting!);
const inFolder = (folder: string) => Object.keys(zip).filter((f) => f.startsWith(`${safe(folder)}/`) && f.endsWith(".dxf"));

test("every color has a folder, a drawing and sheets of its own, and every file says which it is", () => {
  expect(first.done.lists).toHaveLength(2);
  for (const [mine, other] of [[a, b], [b, a]]) {
    const files = inFolder(mine);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(f.split("/").pop()).toContain(`${safe(mine)} - `);
      const dxf = strFromU8(zip[f]);
      expect(dxf).toContain(mine);
      expect(dxf).not.toContain(other);
    }
  }
  expect(Object.keys(zip).filter((f) => f.endsWith(".dxf")).length).toBe(inFolder(a).length + inFolder(b).length);
  expect(strFromU8(zip["READ ME FIRST.txt"])).toContain("never put files, sheets or panels of two folders together");
  // One count of sheets over all colors, so that "sheet 3" means one thing.
  const sheets = first.job.last!.sheets!.map((s) => s.no);
  expect(new Set(sheets).size).toBe(sheets.length);
  expect(Object.keys(savedOf(first).drawings!).sort()).toEqual([`Drawing - ${safe(a)}.tcad`, `Drawing - ${safe(b)}.tcad`].sort());
  expect(first.files.map((f) => f.name)).toContain(`Drawing - ${safe(a)}.tcad`);
  expect(first.drawing).toBeUndefined();
  expect(first.done.summary).toContain("in a folder for each color");
});

test("a damaged panel of either color comes out as it was, and cut sheets take no panel of the other color off", async () => {
  const free = savedOf(await listJob({}, { old: first.job, release: "all" }));
  for (const color of [a, b]) {
    const r = (await recutJob({ open: pdf, page: async () => page, bytes, name: "wall.pdf", job: free.job, panels: `${color}: P-1`, date: "2026-12-29", cutting: free.cutting!, drawings: free.drawings! }))!;
    expect(r.panels[0]).toMatchObject({ color, panel: "P-1", hold: [] });
    const cut = unzipSync(free.cutting!);
    const was = Object.entries(cut).find(([k]) => k.endsWith(`/${safe(color)} - P-1_back.dxf`))![1];
    expect(r.files.find((f) => f.name.startsWith(`${safe(color)} - P-1 x 1`))!.data).toBe(strFromU8(was));
  }
  const sheet = free.job.last!.sheets!.find((s) => s.color === b)!;
  const next = await listJob({}, { old: free.job, alreadyCut: String(sheet.no) });
  const off = (r: ListRun, color: string) => r.job.last!.sheets!.filter((s) => s.color === color).reduce((n, s) => n + s.times * s.panels.reduce((k, p) => k + p.count, 0), 0);
  const was = (await listJob({}, { old: free.job })) as ListRun;
  expect(off(next, a)).toBe(off(was, a));
  expect(off(next, b)).toBeLessThan(off(was, b));
  expect(next.cuts!.check.join()).not.toContain("STOP");
  expect(next.job.last!.sheets!.every((s) => s.no !== sheet.no)).toBe(true);
});

test("what would mix colors is refused", async () => {
  await expect(listJob({ ...FULL, leftovers: "30x60" })).rejects.toThrow(/don't say their color/);
  await expect(listJob({ ...FULL, colors: [{ color: "oak", name: "Panel" }, { color: "gray", name: "panel" }] })).rejects.toThrow(/Two colors of this job are called/);
});

test("tcad job does the same, and keeps a drawing that was changed by hand", () => {
  const dir = mkdtempSync(join(tmpdir(), "colors-"));
  try {
    const at = join(dir, "wall.pdf");
    writeFileSync(at, bytes);
    const out = join(dir, "job");
    const answer = (...args: string[]) => JSON.parse(run(args).stdout.trim().split("\n").at(-1)!);
    expect(answer("job", at, "--out", out, "--cuts", "--fold", '1"', "--bend", "0", "--sheet", "62x196in", "--gap", '1/4"', "--margin", '1/2"')).toMatchObject({ ok: true });
    expect(existsSync(join(out, "Drawing.tcad"))).toBe(false);
    const drawing = join(out, `Drawing - ${safe(a)}.tcad`);
    writeFileSync(drawing, `${readFileSync(drawing, "utf8")}\n`);
    const again = answer("job", out);
    expect(again.data.kept).toContain(`Drawing - ${safe(a)} changed by hand.tcad`);
    expect(existsSync(join(out, `Drawing - ${safe(a)} changed by hand.tcad`))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
