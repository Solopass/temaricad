// A damaged panel of a saved job is cut again: the same file, a label, a piece left over, and a job that stays as it is. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { pdfPrint } from "../src/io/pdfStamp";
import { run } from "../src/cli/run";
import { type JobFile, type JobInput, type ListRun, jobZip, readJobZip, runJob } from "../src/state/jobFile";
import { readCutPage } from "../src/state/cutList";
import { type RecutInput, recutArg, recutJob } from "../src/state/recut";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const bytes = pdfOf(cutSheet());
const OAK = { color: "oak", name: "Oak" };
const FULL = { colors: [OAK], fold: '1"', bend: "0", cuts: true, sheet: "62x196in", gap: '1/4"', margin: '1/2"', waste: 0, turn: false };
const listJob = async (set: JobInput["set"], more: Partial<JobInput> = {}) => (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set, ...more })) as ListRun;
/** As it is after saving and opening it again. */
const savedOf = (r: ListRun) => readJobZip(jobZip(r, { name: "wall.pdf", bytes }), "wall job.zip");
const pdf = await openPdfHere(bytes.slice());
const page = await readCutPage(pdf, 1);
const again = async (r: ReturnType<typeof savedOf>, panels: string, more: Partial<RecutInput> = {}) => (await recutJob({ open: pdf, page: async () => page, bytes, name: "wall.pdf", job: r.job, panels, date: "2026-12-29", ...(r.cutting ? { cutting: r.cutting } : {}), ...(r.drawing ? { drawing: r.drawing } : {}), ...more }))!;
const without = ({ recuts: _r, ...job }: JobFile) => job;
const first = await listJob(FULL);
/** The question about the notch waits, the rest is released. */
const free = savedOf(await listJob({}, { old: first.job, release: "all" }));
const notched = first.done.lists[0].list.sizes.find((s) => !s.rect)!.id;

test("what is typed is read, or refused with an example", () => {
  expect(recutArg("P-7 x 2, P-9; Oak: P-1x3")).toEqual([{ panel: "P-7", count: 2 }, { panel: "P-9", count: 1 }, { color: "Oak", panel: "P-1", count: 3 }]);
  for (const bad of ["", " , ", "P-7 x 0", "P-7 x two", "P-7, p-7 x 2"]) expect(() => recutArg(bad)).toThrow();
});

test("a released panel comes out as the same file, with a label, and the job stays as it is", async () => {
  const before = JSON.stringify(free.job);
  const r = await again(free, "p-1 x 2");
  expect(JSON.stringify(free.job)).toBe(before);
  expect(r.panels).toMatchObject([{ panel: "P-1", count: 2, state: "released", hold: [], file: "Oak - P-1 x 2_back.dxf" }]);
  const cut = unzipSync(free.cutting!);
  const was = Object.entries(cut).find(([k]) => k.endsWith("/Oak - P-1_back.dxf"))![1];
  expect(r.files.find((f) => f.name === "Oak - P-1 x 2_back.dxf")!.data).toBe(strFromU8(was));
  expect(r.files.map((f) => f.name)).toEqual(["Read this first.txt", "Oak - P-1 x 2_back.dxf", "Oak - Leftover 1_back.dxf", "Recut labels.pdf"]);
  expect(r.from[0].file).toBe("Oak - Leftover 1_back.dxf");
  const leftoverDxf = r.files.find((f) => f.name === "Oak - Leftover 1_back.dxf")!.data as string;
  expect(leftoverDxf).toContain("SECTION");
  expect(leftoverDxf).toContain("ENTITIES");
  expect(leftoverDxf).toContain("P-1");
  expect(r.text).toContain('Layout: "Oak - Leftover 1_back.dxf"');
  expect(r.text).toMatch(/^RECUT 1: 2 panels of wall\.pdf/);
  expect(without(r.job)).toEqual(free.job);
  // The next run of the job counts as before and still knows of the recut.
  const next = await listJob({}, { old: r.job });
  expect(next.changes).toEqual([]);
  expect(next.job.recuts).toEqual(r.job.recuts);
  expect(next.job.last!.result).toEqual(free.job.last!.result);
});

test("a panel that waits for an answer is marked in the name, on the page and as its state", async () => {
  const r = await again(free, `${notched}, P-1`);
  expect(r.panels.map((p) => p.state)).toEqual(["waiting", "released"]);
  expect(r.panels[0].file).toStartWith("DO NOT CUT YET - ");
  expect(r.panels[1].file).not.toContain("DO NOT CUT");
  expect(r.text).toMatch(new RegExp(`^DO NOT CUT ${notched} YET`));
  expect(r.text).toMatch(new RegExp(`DO NOT CUT ${notched} YET: it waits for no\\. \\d`));
  // Nobody has released anything in the first run.
  const open = await again(savedOf(first), "P-1");
  expect(open.panels[0]).toMatchObject({ state: "open", file: "NOT RELEASED - Oak - P-1 x 1_back.dxf" });
});

test("it fits on a piece left over from a sheet, once, with room for the cutter", async () => {
  const cut = unzipSync(free.cutting!);
  const r = await again(free, "P-1");
  expect(r.from).toHaveLength(1);
  const name = /from "(.*)"/.exec(r.from[0].piece)![1];
  expect(Object.keys(cut).some((k) => k.endsWith(`Full sheets/${name}`))).toBe(true);
  expect(name).not.toContain("DO NOT CUT");
  expect(r.rest).toEqual([]);
  // The next recut doesn't get a piece that is used up.
  const [key] = r.job.recuts![0].from!;
  const next = await again({ ...free, job: { ...r.job, recuts: [{ ...r.job.recuts![0], from: Array(20).fill(key) }] } }, "P-1");
  expect(next.no).toBe(2);
  expect(next.job.recuts!.at(-1)!.from ?? []).not.toContain(key);
  // P-1 is cut 50 x 26: with 1/4" on every side it takes 50 1/2 x 26 1/2.
  expect((await again(free, "P-1", { pieces: "50 1/2 x 26 1/2" })).from[0]).toMatchObject({ piece: "the piece that you have", panels: [{ panel: "P-1", count: 1 }] });
  expect((await again(free, "P-1", { pieces: "50 1/4 x 26 1/2; 26 1/2 x 50 1/2" })).from[0].piece).not.toContain("you have");
  // Two on one piece need the cutter between them only once.
  const onOwn = await again(free, "P-1 x 2", { pieces: "50 1/2 x 52 3/4" });
  expect(onOwn.from).toMatchObject([{ panels: [{ panel: "P-1", count: 2 }], file: "Oak - Leftover 1_back.dxf" }]);
  const ownDxf = onOwn.files.find((f) => f.name === "Oak - Leftover 1_back.dxf")!.data as string;
  expect(ownDxf.split("\r\nP-1\r\n").length - 1).toBe(2);
});

test("files of an older version, without the name of the material, are still the same files", async () => {
  const old = Object.fromEntries(Object.entries(unzipSync(free.cutting!)).map(([k, v]) => [k.replace("Oak - ", ""), k.endsWith(".dxf") ? strToU8(strFromU8(v).replaceAll("\r\nOak\r\n", "\r\nP-0\r\n")) : v]));
  const [now, then] = [await again(free, "P-1"), await again({ ...free, cutting: zipSync(old) }, "P-1")];
  expect(then.panels).toEqual(now.panels);
  expect(then.from.map((f) => f.size)).toEqual(now.from.map((f) => f.size));
  // What a recut notes doesn't depend on the name, so that no piece is offered twice.
  expect(now.job.recuts![0].from![0]).not.toContain("Oak");
});

test("a file that is not what was cut the first time is held", async () => {
  const cut = unzipSync(free.cutting!);
  const other = Object.fromEntries(Object.entries(cut).map(([k, v]) => [k, k.endsWith("/Oak - P-1_back.dxf") ? strToU8(strFromU8(v).replace(/(ENTITIES[^]*?\n)50\.0/, (_, start) => `${start}51.0`)) : v]));
  const r = await again({ ...free, cutting: zipSync(other) }, "P-1");
  expect(r.panels[0]).toMatchObject({ state: "waiting", hold: [expect.stringContaining("not the same")] });
  // Holes somebody drew in the drawing of the job are not in the new file.
  const doc = JSON.parse(strFromU8(free.drawing!));
  const moved = strToU8(JSON.stringify(doc).replace(/P-1"/g, 'Q-1"'));
  expect((await again({ ...free, drawing: moved }, "P-1")).panels[0].hold[0]).toContain("by hand");
  expect((await again({ ...free, drawing: strToU8(JSON.stringify(doc, null, 3)) }, "P-1")).panels[0].hold).toEqual([]);
  // Answers that came since the last run are not in the files yet.
  expect((await again({ ...free, job: { ...free.job, fold: '2"' } }, "P-1")).panels[0].state).toBe("waiting");
});

test("jobs without cutting files, sheets or one color work too, and mistakes are named", async () => {
  const plain = savedOf(await listJob({ colors: [] }));
  const r = await again(plain, "PANEL COLOR A: OAK: P-1");
  expect(r.panels[0]).toMatchObject({ state: "waiting", color: "PANEL COLOR A: OAK" });
  expect(r.from).toEqual([]);
  expect(r.notes.join(" ")).toContain("no cutting files to compare");
  expect(r.notes.join(" ")).toContain("how large the full sheets are");
  await expect(again(plain, "P-1")).rejects.toThrow("Put the color before it");
  await expect(again(free, "P-99")).rejects.toThrow("no panel P-99");
  await expect(again(free, "P-1 x 50")).rejects.toThrow("can't be damaged");
  await expect(again(free, "P-1", { wall: "Moon" })).rejects.toThrow("not on a wall");
  await expect(again(free, "P-1", { pieces: "big" })).rejects.toThrow('"pieces"');
});

test("tcad job folder --recut writes a folder beside the files of the job", async () => {
  const dir = mkdtempSync(join(tmpdir(), "recut-"));
  try {
    const out = join(dir, "job");
    writeFileSync(join(dir, "wall.pdf"), bytes);
    const tcad = (...a: string[]) => { const r = run([...a, "--format", "json"]); return JSON.parse(r.stdout || r.stderr); };
    expect(tcad("job", join(dir, "wall.pdf"), "--out", out, "--color", "oak", "--fold", '1"', "--bend", "0", "--sheet", "62x196in", "--gap", '1/4"', "--margin", '1/2"', "--cuts").ok).toBe(true);
    const before = readdirSync(out).filter((f) => f !== "job.json").map((f) => [f, readFileSync(join(out, f)).toString("base64")]);
    const r = tcad("job", out, "--recut", "P-1 x 2");
    expect(r.data).toMatchObject({ recut: 1, panels: [{ panel: "P-1", count: 2, state: "waiting", hold: [], cut: '50" x 26"' }] });
    expect(r.data.notes[0]).toMatch(/^DO NOT CUT P-1 yet: it waits for no\. \d/);
    expect(readdirSync(r.data.folder).sort()).toEqual(["DO NOT CUT YET - PANEL COLOR A- OAK - P-1 x 2_back.dxf", "Read this first.txt", "Recut labels.pdf"]);
    expect(before.map(([f]) => [f, readFileSync(join(out, f)).toString("base64")])).toEqual(before);
    expect(tcad("job", out, "--recut", "P-1").data.recut).toBe(2);
    expect(tcad("job", out, "--recut", "P-1", "--gap", "1in").error.message).toContain("changes nothing in the job");
    expect(tcad("job", out, "--wall", "North").error.message).toContain("--recut");
    expect(tcad("job", join(dir, "wall.pdf"), "--recut", "P-1").error.message).toContain("ran before");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a panel with a size measured on site is cut again with that size", async () => {
  const measured = savedOf(await listJob({}, { old: first.job, site: { measured: 'S-1 = 225 1/2"', take: "S-1 = right" } }));
  const id = measured.job.last!.numbers[Object.keys(measured.job.last!.numbers)[0]].find((q) => Math.abs(q.width - 31.5 * 25.4) < 0.1)!.id;
  const r = await again(measured, id, { fixes: measured.fixes! });
  const was = Object.entries(unzipSync(measured.cutting!)).find(([k]) => k.endsWith(` - ${id}_back.dxf`))![1];
  expect(r.files.find((f) => f.name.endsWith(".dxf"))!.data).toBe(strFromU8(was));
  // The folds add 1" on each side.
  expect(r.text).toContain('33 1/2"');
});

test("corrupt cutting ZIP or drawing in recut throws a clear file-named error", async () => {
  await expect(again(free, "P-1", { cutting: new Uint8Array([1, 2, 3, 4]) })).rejects.toThrow("Cutting files.zip");
  await expect(again(free, "P-1", { drawing: new TextEncoder().encode("{not json") })).rejects.toThrow("Drawing.tcad");
});

test("hole-job recut extracts saved panel DXFs preserving hold state", async () => {
  const holeJob: JobFile = {
    pdf: "holes.pdf",
    holes: ["M-12"],
    last: { print: pdfPrint(bytes), questions: [], numbers: {}, result: { colors: [] }, files: ["Cutting files.zip"], holes: { panels: [{ mark: "M-12", size: '48" x 24"', holes: [[10, 10, 0]] }, { mark: "M-13", size: '48" x 24"', holes: [[10, 10, 1]] }], bare: [] } },
  };
  const cutting = zipSync({
    "M-12_face.dxf": strToU8("DXF-M12"),
    "DO NOT CUT YET/M-13_back.dxf": strToU8("DXF-M13"),
  });
  const r = (await recutJob({ open: pdf, page: async () => page, bytes, name: "holes.pdf", job: holeJob, panels: "M-12 x 2, M-13", date: "2026-12-30", cutting }))!;
  expect(r.no).toBe(1);
  expect(r.units).toBe("in");
  expect(r.panels.map((p) => [p.panel, p.state, p.file])).toEqual([
    ["M-12", "released", "M-12 x 2_face.dxf"],
    ["M-13", "waiting", "DO NOT CUT YET - M-13 x 1_back.dxf"],
  ]);
  expect(r.files.find((f) => f.name === "M-12 x 2_face.dxf")!.data).toBe("DXF-M12");
  expect(r.files.find((f) => f.name === "DO NOT CUT YET - M-13 x 1_back.dxf")!.data).toBe("DXF-M13");
  expect(r.job.recuts).toHaveLength(1);
  await expect(recutJob({ open: pdf, page: async () => page, bytes, name: "holes.pdf", job: holeJob, panels: "M-99", date: "2026-12-30", cutting })).rejects.toThrow("no cutting file for panel M-99");
  await expect(recutJob({ open: pdf, page: async () => page, bytes: strToU8("different-pdf"), name: "holes.pdf", job: holeJob, panels: "M-12", date: "2026-12-30", cutting })).rejects.toThrow("another PDF");
});
