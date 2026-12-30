// Cutting files for full sheets: every panel once, on the sheet, clear of the others, as in its own file; and nothing that may
// still change in a file that looks ready to cut. Invented sheets only.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type CutPart, cutDxf, workOf } from "../src/io/cutFiles";
import { laidPart, leftOver, sheetDxf, sheetFault } from "../src/io/panelSheets";
import { leftoversArg } from "../src/state/jobFile";
import { type FullSheets, leftoversFrom, sheetsText } from "../src/state/fullSheets";
import { type JobInput, type ListRun, runJob } from "../src/state/jobFile";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const dir = mkdtempSync(join(tmpdir(), "full-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };

type Ring = [number, number][];
/** What a file has on each layer, by its records. */
function readDxf(data: Uint8Array) {
  const lines = strFromU8(data).split(/\r?\n/);
  const at = lines.indexOf("ENTITIES");
  const out: { type: string; layer: string; at: Ring; text: string }[] = [];
  for (let i = at + 1; i + 1 < lines.length && lines[i + 1] !== "ENDSEC"; i += 2) {
    const [code, v] = [lines[i].trim(), lines[i + 1]];
    if (code === "0") out.push({ type: v, layer: "", at: [], text: "" });
    else if (code === "8") out.at(-1)!.layer = v;
    else if (code === "10") out.at(-1)!.at.push([+v, 0]);
    else if (code === "20") out.at(-1)!.at.at(-1)![1] = +v;
    else if (code === "1") out.at(-1)!.text = v;
  }
  return out;
}
const box = (r: Ring) => [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))];

/** Reads every sheet of a zip and holds it against the files of the single panels. */
function look(zip: Uint8Array, o: { width: number; height: number; gap: number; margin: number }) {
  const files = unzipSync(zip);
  const names = Object.keys(files).filter((n) => n.endsWith(".dxf"));
  const single = new Map(names.filter((n) => !n.includes("Full sheets")).map((n) => [n.split("/").pop()!.replace(/^Oak - /, "").replace(/_(?:back|face).*/, ""), readDxf(files[n])]));
  const count: Record<string, number> = {};
  const folders: Record<string, number> = {};
  let sheets = 0;
  for (const name of names.filter((n) => n.includes("Full sheets"))) {
    const times = Number(/ x (\d+)_/.exec(name)![1]);
    sheets += times;
    const all = readDxf(files[name]);
    const texts = all.filter((e) => e.type === "TEXT");
    expect(texts.every((t) => t.layer === "NOTE_DO_NOT_CUT")).toBe(true);
    const marks = texts.filter((t) => !/^(?:DO NOT CUT|Oak$)/.test(t.text));
    expect(texts.filter((t) => t.text === "Oak")).toHaveLength(name.includes("Oak - Sheet") ? marks.length : 0);
    expect(texts.filter((t) => t.text.startsWith("DO NOT CUT")).length).toBe(name.includes("DO NOT CUT YET") ? marks.length : 0);
    const boxes = all.filter((e) => e.type === "LWPOLYLINE").map((e) => box(e.at));
    expect(boxes).toHaveLength(marks.length);
    for (const [i, a] of boxes.entries()) {
      expect(Math.min(a[0], a[1])).toBeGreaterThanOrEqual(o.margin - 1e-3);
      expect(a[2]).toBeLessThanOrEqual(o.width - o.margin + 1e-3);
      expect(a[3]).toBeLessThanOrEqual(o.height - o.margin + 1e-3);
      for (const b of boxes.slice(i + 1)) expect(Math.max(b[0] - a[2], a[0] - b[2], b[1] - a[3], a[1] - b[3])).toBeGreaterThanOrEqual(o.gap - 1e-3);
      const mark = marks.find((t) => t.at[0][0] > a[0] && t.at[0][0] < a[2] && t.at[0][1] > a[1] && t.at[0][1] < a[3])!.text;
      const own = single.get(mark)!;
      const b = box(own.find((e) => e.type === "LWPOLYLINE")!.at);
      // All may lie turned by a quarter.
      const sides = (q: number[]) => [q[2] - q[0], q[3] - q[1]].sort((x, y) => x - y).map((v) => v.toFixed(3));
      expect(sides(a)).toEqual(sides(b));
      count[mark] = (count[mark] ?? 0) + times;
      folders[name.split("/Full")[0]] = (folders[name.split("/Full")[0]] ?? 0) + times;
    }
    // Nothing of a panel is lost, and nothing is added but the numbers.
    const work = marks.flatMap((t) => single.get(t.text)!.filter((e) => e.type !== "TEXT").map((e) => `${e.type} ${e.layer}`)).sort();
    expect(all.filter((e) => e.type !== "TEXT").map((e) => `${e.type} ${e.layer}`).sort()).toEqual(work);
  }
  return { files, names, count, folders, sheets };
}

const bytes = pdfOf(cutSheet());
const listJob = async (set: JobInput["set"], more: Partial<JobInput> = {}) => (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set: { colors: [{ color: "oak", name: "Oak" }], fold: '1"', bend: "0", cuts: true, sheet: "62x196in", ...set }, ...more })) as ListRun;
const countsOf = (r: ListRun) => Object.fromEntries(r.done.lists[0].list.sizes.map((s) => [s.id, s.count]));
const ROOM = { width: 196, height: 62, gap: 0.25, margin: 0.5 };

test("a job has every panel on a full sheet, as often as the list says, and nothing overlaps", async () => {
  const r = await listJob({ gap: '1/4"', margin: '1/2"' });
  const got = look(r.cuts!.zip!, ROOM);
  expect(got.count).toEqual(countsOf(r));
  expect(r.cuts!.sheets).toMatchObject({ sheets: got.sheets, panels: 15, left: [] });
  expect(r.done.summary).toContain(`Full sheets: ${got.sheets} sheet`);
  const folder = Object.keys(got.files).find((n) => n.endsWith("Full sheets/READ ME FIRST.txt"))!;
  expect(strFromU8(got.files[folder])).toContain("never by both");
  expect(Object.keys(got.files)).toEqual(expect.arrayContaining([folder.replace("READ ME FIRST.txt", "Sheet list.xlsx"), folder.replace("READ ME FIRST.txt", "Picture of the sheets.pdf")]));
  // Without the size of a sheet there are only the single panels.
  const bare = await listJob({ sheet: undefined });
  expect(bare.cuts!.sheets).toBeUndefined();
  expect(Object.keys(unzipSync(bare.cuts!.zip!)).join()).not.toContain("Full sheets");
});

test("every file says what the material is called, and it is never on a layer that is cut", async () => {
  const r = await listJob({ gap: '1/4"', margin: '1/2"' });
  const files = unzipSync(r.cuts!.zip!);
  const dxfs = Object.entries(files).filter(([n]) => n.endsWith(".dxf"));
  expect(dxfs.every(([n]) => n.split("/").pop()!.includes("Oak - "))).toBe(true);
  for (const [, data] of dxfs) {
    const texts = readDxf(data).filter((e) => e.type === "TEXT");
    expect(texts.some((t) => t.text === "Oak")).toBe(true);
    expect(texts.every((t) => t.layer === "NOTE_DO_NOT_CUT")).toBe(true);
    expect(workOf(strFromU8(data))).not.toContain("TEXT");
  }
  for (const [n, data] of Object.entries(files)) {
    if (n.endsWith("READ ME FIRST.txt")) expect(strFromU8(data)).toMatch(/^.*(?:CUTTING FILES: Oak|FULL SHEETS of Oak)/);
    if (n.endsWith("Sheet list.xlsx")) expect(Object.values(unzipSync(data)).map((x) => strFromU8(x)).join()).toContain(">Oak</t>");
  }
  // The words change nothing in what is cut, and an outline that is another one is told apart.
  const one = part(100, 40);
  const bare = cutDxf(one, "mm");
  const named = cutDxf(one, "mm", ["P-1", "Grün"]);
  expect(bare).not.toContain("NOTE");
  expect(named).toContain("Gr\\U+00FCn");
  expect(workOf(named)).toBe(workOf(bare));
  expect(workOf(cutDxf(part(100, 41), "mm"))).not.toBe(workOf(bare));
  expect(workOf(cutDxf(one, "in"))).not.toBe(workOf(bare));
});

test("without the cutter's room and the trimmed edge no sheet looks ready, whatever the panels wait for", async () => {
  const r = await listJob({});
  const one = await listJob({}, { old: r.job, answered: r.done.items.filter((q) => !q.text.includes("trimmed")).map((q) => q.no) });
  expect(one.done.lists[0].open.sizes.reduce((s, q) => s + q.open, 0)).toBe(15);
  const got = look(one.cuts!.zip!, { ...ROOM, margin: 0 });
  expect(got.folders).toEqual({ "Waiting for an answer": 15 });
  expect(got.names.filter((n) => n.includes("Full sheets")).every((n) => n.includes("/DO NOT CUT YET - "))).toBe(true);
  expect(one.cuts!.sheets!.held).toBe(one.cuts!.sheets!.sheets);
  expect(one.done.summary).toContain("NOBODY HAS SAID how much room the cutter needs between two pieces or how much is trimmed off");
  // No room for a cutter: no files at all.
  const none = await listJob({ gap: "0in", margin: "0in" });
  expect(none.cuts!.sheets).toMatchObject({ files: [], left: [{ why: expect.stringContaining("no room for a cutter") }] });
});

test("panels in different states are never on one sheet", async () => {
  const given = { gap: '1/4"', margin: '1/2"', waste: 0, turn: false };
  const first = await listJob(given);
  const nos = first.done.items.map((q) => q.no);
  const free = await listJob(given, { old: first.job, answered: nos });
  expect(free.cuts!.sheets).toMatchObject({ held: 0, unreleased: free.cuts!.sheets!.sheets });
  expect(Object.keys(unzipSync(free.cuts!.zip!)).filter((n) => n.includes("Full sheets") && n.endsWith(".dxf")).every((n) => n.startsWith("No open question/Full sheets/NOT RELEASED - "))).toBe(true);
  const some = await listJob(given, { old: free.job, release: "P-1" });
  const got = look(some.cuts!.zip!, ROOM);
  expect(got.count).toEqual(countsOf(some));
  expect(got.folders).toEqual({ "Released by you": countsOf(some)["P-1"], "No open question": 15 - countsOf(some)["P-1"] });
  expect(got.names.filter((n) => n.startsWith("Released by you/Full")).every((n) => /\/Oak - Sheet \d+ x \d+_back\.dxf$/.test(n))).toBe(true);
  // No two files of a set have the same number.
  const numbers = got.names.flatMap((n) => /Sheet (\d+) x/.exec(n)?.[1] ?? []);
  expect(new Set(numbers).size).toBe(numbers.length);
});

test("panels.cut lays out drawn panels too, and keeps those that are not finished apart", () => {
  const [plan, zip] = [join(dir, "a.tcad"), join(dir, "a.zip")];
  tcad("new", plan, "--units", "mm");
  const panel = (mark: string, x: number, holes: number) => {
    tcad("draw.rect", plan, "--args", JSON.stringify({ from: [x, 0], to: [x + 1000, 800] }));
    tcad("draw.text", plan, "--args", JSON.stringify({ text: mark, at: [x + 400, 400], height: 2 }));
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]].slice(0, holes)) tcad("draw.circle", plan, "--args", JSON.stringify({ center: [x + 50 + 900 * i, 50 + 700 * j], r: 4 }));
  };
  panel("P-1", 0, 4);
  panel("P-2", 1100, 4);
  panel("P-3", 2200, 0);
  expect(tcad("panels.cut", plan, "--out", zip).data.fullSheets).toBeUndefined();
  const cut = (...a: string[]) => tcad("panels.cut", plan, "--out", zip, "--sheet", "1220x2440mm", ...a);
  const r = cut("--gap", "6mm", "--margin", "10mm");
  // Nobody said whether edges fold: that holds all of them.
  expect(r.data.fullSheets).toMatchObject({ panels: 3, notToCutYet: r.data.fullSheets.sheets });
  const got = look(readFileSync(zip), { width: 2440, height: 1220, gap: 6, margin: 10 });
  expect(got.count).toEqual({ "P-1": 1, "P-2": 1, "P-3": 1 });
  expect(strFromU8(got.files["Full sheets/DO NOT CUT YET/READ ME FIRST.txt"])).toContain("P-3: it has no holes, where others have some.");
  expect(cut("--id", "x").error).toBeDefined();
  expect(tcad("panels.cut", plan, "--out", zip, "--gap", "6mm").error.message).toContain("size of a full sheet");
  // Larger than the sheet: it has its own file and is named.
  expect(tcad("panels.cut", plan, "--out", zip, "--sheet", "700x900mm", "--gap", "6mm", "--margin", "0mm").data.fullSheets.onNoSheet[0].why).toContain("larger than a full sheet");
});

const part = (w: number, h: number): CutPart => ({ width: w, height: h, cut: [[{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]], slits: [], grooves: [[{ x: 10, y: 0 }, { x: 10, y: h }]], drill: [{ c: { x: 20, y: 30 }, r: 5 }], fixed: [], slide: [] });

test("a turned piece turns as a whole and is never mirrored", () => {
  const p = laidPart({ mark: "A", part: part(100, 40), x: 1000, y: 500, turned: true });
  expect([p.width, p.height]).toEqual([40, 100]);
  expect(p.drill[0].c).toEqual({ x: 1010, y: 520 });
  expect(p.grooves[0]).toEqual([{ x: 1040, y: 510 }, { x: 1000, y: 510 }]);
  const area = p.cut[0].reduce((s, a, i, r) => s + a.x * r[(i + 1) % 4].y - r[(i + 1) % 4].x * a.y, 0) / 2;
  expect(area).toBeCloseTo(4000);
});

test("the check finds pieces that overlap, stand too close or leave the sheet", () => {
  const at = (x: number, y = 10) => ({ mark: `P-${x}`, part: part(100, 40), x, y, turned: false });
  const o = { width: 300, height: 100, gap: 6, margin: 10 };
  expect(sheetFault([at(10), at(116)], o)).toBeNull();
  expect(sheetFault([at(10), at(112)], o)).toContain("too close");
  expect(sheetFault([at(10), at(195)], o)).toContain("over the edge");
  expect(sheetFault([at(5)], o)).toContain("over the edge");
  const all = readDxf(new TextEncoder().encode(sheetDxf([at(10), at(116)], "mm")));
  // Holes and grooves of all pieces come before any piece is cut loose.
  expect(all.map((e) => e.layer).join()).toBe("DRILL,DRILL,VGROOVE,VGROOVE,CUT,CUT,NOTE_DO_NOT_CUT,NOTE_DO_NOT_CUT");
});

test("what is left over is free, large enough and named once", () => {
  const o = { width: 2440, height: 1220, gap: 6, margin: 10 };
  const taken = [{ x: 10, y: 10, w: 1500, h: 700 }];
  const over = leftOver(taken, o, [300, 600]);
  expect(over[0]).toMatchObject({ x: 10, y: 716, w: 2420, h: 494 });
  expect(over[1]).toMatchObject({ x: 1516, y: 10, w: 914, h: 700 });
  expect(over).toHaveLength(2);
  expect(leftOver([{ x: 10, y: 10, w: 2200, h: 1000 }], o, [300, 600])).toEqual([]);
});

test("leftoversFrom exports non-held sheet offcuts with stable keys", () => {
  const sheets: FullSheets = {
    files: [
      { name: "Full sheets/Oak - Sheet 01 x 2_back.dxf", key: "Full sheets/Sheet 01 x 2_back.dxf", times: 2, no: 1, panels: [{ mark: "P-1", count: 1, width: 100, height: 100 }], held: false, color: "Oak", over: [{ x: 10, y: 716, w: 2420, h: 494 }], turned: false, stamp: "a" },
      { name: "Full sheets/DO NOT CUT YET/Oak - Sheet 02 x 1_back.dxf", key: "Full sheets/DO NOT CUT YET/Sheet 02 x 1_back.dxf", times: 1, no: 2, panels: [{ mark: "P-2", count: 1, width: 100, height: 100 }], held: true, color: "Oak", over: [{ x: 0, y: 0, w: 500, h: 800 }], turned: false, stamp: "b" },
    ],
    sheets: 3, held: 1, unreleased: 0, panels: 2, pieces: [], left: [], notes: [],
  };
  expect(leftoversFrom(sheets)).toEqual([{ key: "Full sheets/Sheet 01 x 2_back.dxf@10.0,716.0", w: 2420, h: 494, times: 2, color: "Oak", turned: false }]);
});

test("priorLeftovers consumes matching offcuts before full sheets and emits leftover DXFs", async () => {
  const given = { gap: '1/4"', margin: '1/2"', waste: 0, turn: false };
  const first = await listJob({ ...given, priorLeftovers: [{ key: "prev/Sheet 01@0,0", w: 5000, h: 5000, times: 2, color: "Oak" }] });
  // Held panels must never consume prior leftovers.
  expect(Object.keys(unzipSync(first.cuts!.zip!)).filter((k) => k.includes("Prior leftover "))).toHaveLength(0);
  const answered = first.done.items.map((q) => q.no);
  const base = await listJob(given, { old: first.job, answered, release: "all" });
  const withPrior = await listJob({ ...given, priorLeftovers: [{ key: "prev/Sheet 01@0,0", w: 5000, h: 5000, times: 2, color: "Oak" }] }, { old: first.job, answered, release: "all" });
  const files = unzipSync(withPrior.cuts!.zip!);
  const priorDxfs = Object.keys(files).filter((k) => k.includes("Prior leftover "));
  // Both pieces would do, and one has room for them all.
  expect(priorDxfs).toHaveLength(1);
  expect(withPrior.cuts!.sheets!.panels).toBe(base.cuts!.sheets!.panels);
  expect(withPrior.cuts!.sheets!.notes.some((n) => n.includes("Reused 1 leftover piece from prior jobs"))).toBe(true);
  // The sentence about the full sheets counts only what lies on them.
  const cut = withPrior.cuts!.sheets!;
  expect(cut.fromLeftovers).toBe(15);
  expect(sheetsText({ ...cut, files: [{} as FullSheets["files"][number]], sheets: 1, panels: 20, fromLeftovers: 15 })[0]).toContain("for 5 panels.");
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["READ ME FIRST.txt", "Piece list.xlsx", "Picture of the pieces.pdf"].map((n) => priorDxfs[0].replace(/[^/]+$/, n))));
  // Several panels on one piece, each with room for the cutter around it.
  for (const name of priorDxfs) {
    const boxes = readDxf(files[name]).filter((e) => e.type === "LWPOLYLINE").map((e) => box(e.at));
    for (const [i, a] of boxes.entries()) {
      expect(Math.min(a[0], a[1])).toBeGreaterThanOrEqual(0.25 - 1e-3);
      for (const b of boxes.slice(i + 1)) expect(Math.max(b[0] - a[2], a[0] - b[2], b[1] - a[3], a[1] - b[3])).toBeGreaterThanOrEqual(0.25 - 1e-3);
    }
  }
  // Another color, or a color nobody gave, is not cut from it.
  for (const color of ["Slate", undefined]) {
    const other = await listJob({ ...given, priorLeftovers: [{ key: "prev/Sheet 01@0,0", w: 5000, h: 5000, times: 2, color }] }, { old: first.job, answered, release: "all" });
    expect(Object.keys(unzipSync(other.cuts!.zip!)).join()).not.toContain("Prior leftover");
  }
});

test("the panels of sheets that are cut are not laid out again", async () => {
  const given = { gap: '1/4"', margin: '1/2"', waste: 0, turn: false };
  const first = await listJob(given);
  const answered = first.done.items.map((q) => q.no);
  const more = { old: first.job, answered, release: "all" as const };
  const base = await listJob(given, more);
  const before = base.job.last!.sheets!;
  const [one] = before;
  const onIt = one.panels.reduce((s, p) => s + p.count, 0) * one.times;
  const again = await listJob(given, { old: base.job, alreadyCut: String(one.no) });
  const { sheets, zip } = again.cuts!;
  expect(again.job.cutSheets).toEqual([one]);
  expect(sheets!.panels).toBe(base.cuts!.sheets!.panels - onIt);
  // None of the new sheets has the number of one of the last run.
  expect(Math.min(...sheets!.files.map((f) => f.no))).toBeGreaterThan(Math.max(...before.map((s) => s.no)));
  expect(sheets!.notes.join(" ")).toContain("already cut");
  expect(unzipSync(zip!)[base.cuts!.sheets!.files[0].name]).toBeUndefined();
  // With other folds what was cut fits no more.
  const changed = await listJob({ ...given, fold: '2"' }, { old: again.job });
  expect(changed.cuts!.sheets!.notes.join(" ")).toContain("STOP");
  await expect(listJob(given, { old: base.job, alreadyCut: "99" })).rejects.toThrow("no sheet 99");
});

test("a leftover piece that is cut is not used again, and its panels are not laid out again", async () => {
  const given = { gap: '1/4"', margin: '1/2"', waste: 0, turn: false, priorLeftovers: [{ key: "k", w: 5000, h: 5000, times: 2, color: "Oak" }] };
  const first = await listJob(given);
  const more = { old: first.job, answered: first.done.items.map((q) => q.no), release: "all" as const };
  const base = await listJob(given, more);
  const [piece] = base.job.last!.sheets!.filter((s) => s.piece);
  expect(piece.no).toBe(1);
  const onIt = piece.panels.reduce((s, p) => s + p.count, 0);
  const again = await listJob(given, { old: base.job, release: "all", alreadyCut: "L1" });
  const { sheets, zip } = again.cuts!;
  expect(again.job.cutSheets).toEqual([piece]);
  expect(sheets!.panels).toBe(base.cuts!.sheets!.panels - onIt);
  expect(sheets!.notes.join(" ")).toContain("1 leftover piece is already cut");
  expect(Object.keys(unzipSync(zip!)).join()).not.toContain("Prior leftover 1_");
  await expect(listJob(given, { old: base.job, alreadyCut: "L9" })).rejects.toThrow("no leftover piece 9");
});

test("leftover pieces are read as they are typed", () => {
  expect(leftoversArg('30x60; 24 x 48 x 3')).toEqual([{ w: 762, h: 1524, times: 1 }, { w: 24 * 25.4, h: 48 * 25.4, times: 3 }]);
  for (const wrong of ["30", "30x", "0x40", "30x60 x 0"]) expect(() => leftoversArg(wrong)).toThrow("width x height");
});

test("trim by side keeps every panel clear of each edge by its own amount", async () => {
  // Left and right are the short ends of the sheet, which lies 196 across and 62 high.
  const r = await listJob({ gap: '1/4"', margin: 'left=3", right=0, top=1/2", bottom=2"' });
  const got = look(r.cuts!.zip!, { ...ROOM, margin: 0 });
  expect(got.count).toEqual(countsOf(r));
  expect(r.cuts!.sheets).toMatchObject({ left: [] });
  // The count of sheets to buy lays them the same way.
  const counted = r.done.lists[0].stock!;
  expect([counted.width, counted.height, counted.tooLarge.length]).toEqual([196 * 25.4, 62 * 25.4, 0]);
  expect(Math.min(...counted.layouts.flatMap((l) => l.places.map((p) => p.x)))).toBeCloseTo(3 * 25.4, 2);
  const boxes = Object.entries(got.files).filter(([n]) => /Sheet \d+ x \d+_\w+\.dxf$/.test(n)).flatMap(([, data]) => readDxf(data).filter((e) => e.type === "LWPOLYLINE").map((e) => box(e.at)));
  expect(Math.min(...boxes.map((b) => b[0]))).toBeCloseTo(3, 2);
  expect(Math.min(...boxes.map((b) => b[1]))).toBeCloseTo(2, 2);
  expect(Math.max(...boxes.map((b) => b[2]))).toBeLessThanOrEqual(196 + 1e-3);
  expect(Math.max(...boxes.map((b) => b[3]))).toBeLessThanOrEqual(61.5 + 1e-3);
});

test("a trim that differs by side answers the question", async () => {
  const r = await listJob({ gap: '1/4"', margin: '1/4", top=1/2"' });
  expect(r.done.summary).not.toContain("trimmed off the edges of a sheet");
});
