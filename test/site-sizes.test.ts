// Lengths measured on site in a panel job: a wall adds up again, and no panel changes without being named. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { type SiteSize, noFixes, readCutFixes } from "../src/kernel/cutFixes";
import { type CutList, colorNamed, makeCutList, readCutPage, sheetColors } from "../src/state/cutList";
import { carryJob } from "../src/state/carryJob";
import { type JobInput, type ListRun, jobZip, readJobZip, runJob } from "../src/state/jobFile";
import { wordingOf } from "../src/state/panelJob";
import { mainSpans } from "../src/state/siteFiles";
import { shares, siteItems, sitesOf } from "../src/state/siteSizes";
import { sizeBefore } from "../src/state/siteSpans";
import { GRAY, OAK, cutSheet } from "./cutSheets";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const IN = 25.4;

/** A wall with a window: two full rows, and two rows with panels left and right of an opening 60" wide. All joints 1/2". */
function windowWall({ end = 30 }: { end?: number } = {}): Sheet {
  const s = new Sheet(48);
  for (const row of [0, 3]) {
    let x = 0;
    for (const w of [48, 48, 48, 48, end]) {
      s.board(x, row * 24.5, w, 24, OAK).dim(x, x + w, row ? 104 : -14, `${w}"`);
      x += w + 0.5;
    }
  }
  const right = 48.5 * 4 + end - 48 - 0.5 - 28;
  for (const row of [1, 2]) for (const [x, w] of [[0, 48], [48.5, 28], [right, 28], [right + 28.5, 48]]) s.board(x, row * 24.5, w, 24, OAK).dim(x, x + w, row === 1 ? -26 : 116, `${w}"`);
  for (let row = 0; row < 4; row++) s.dim(row * 24.5, row * 24.5 + 24, -14, '24"', true);
  for (const [i, [rgb, name]] of ([[OAK, "PANEL COLOR A: OAK"], [GRAY, "PANEL COLOR B: SLATE GRAY"]] as const).entries()) s.board(700, 400 - i * 20, 20, 12, rgb).text([726 + (name.length * 0.3 * 7 * 48) / 72, 406 - i * 20], name);
  return s.text([500, -40], `SCALE: 1/4" = 1'-0"`).text([80, -45], "WEST ELEVATION", 12);
}
async function listOf(s: Sheet, site: SiteSize[] = []): Promise<CutList> {
  const page = await readCutPage(await openPdfHere(pdfOf(s)), 1);
  const [c] = colorNamed(sheetColors([page]), "oak");
  return makeCutList([page], c, site.length ? { fixes: { ...noFixes({ name: "a.pdf", bytes: 1, print: "0123456789abcdef" }), site } } : {});
}
const callIn = (l: CutList) => (key: string) => l.pieces.find((p) => p.key === key)?.id ?? "?";
/** The lengths by what they are. */
const find = (all: ReturnType<typeof sitesOf>["spans"], side: "width" | "height", inches: number, opening = false) => all.find((s) => s.side === side && !!s.opening === opening && Math.abs(s.drawn - inches * IN) < 2)!;

test("rows, columns, their parts beside a window and the window itself can be measured", async () => {
  const l = await listOf(windowWall());
  const { spans, results } = sitesOf([l], [], []);
  expect(results).toEqual([]);
  // 4 x 48 + 30 + 4 joints; left and right of the window 48 + 28 + a joint; the window between them.
  const whole = find(spans, "width", 224);
  expect(whole.rows).toHaveLength(4);
  expect(whole.wall).toMatch(/west elevation/i);
  expect(find(spans, "width", 224 - 2 * 76.5, true).rows.length).toBeGreaterThan(0);
  expect(spans.filter((s) => s.side === "width" && !s.opening && Math.abs(s.drawn - 76.5 * IN) < 2)).toHaveLength(2);
  expect(find(spans, "height", 97.5)).toBeDefined();
  expect(find(spans, "height", 49.5, true) ?? find(spans, "height", 48.5, true)).toBeDefined();
  // Every panel is on one of those to measure first, across and up.
  const first = mainSpans(spans);
  expect(first.size).toBeLessThan(spans.length);
  for (const side of ["width", "height"]) expect(new Set([...first].filter((s) => s.side === side).flatMap((s) => s.rows.flatMap((r) => r.keys))).size).toBe(l.pieces.length);
});

test("nothing changes before somebody has chosen, and every way of sharing it out adds up", async () => {
  const s = cutSheet();
  const l = await listOf(s);
  const typed = sitesOf([l], [], [], { measured: 'S-1 = 225 1/2"' });
  expect(typed.sites[0].moves).toBeUndefined();
  expect(typed.results[0]).toMatchObject({ state: "open", suggest: { who: "last" } });
  const [ask] = siteItems(typed, [l], callIn(l));
  expect(ask.ask).toBe(true);
  expect(ask.text).toContain('is 225 1/2" on site and 224" on the drawing. Which panels take up the difference? I suggest right: 3 times P-2 31 1/2" instead of 30"');
  expect(ask.holds).toHaveLength(15);
  for (const who of ["left", "right", "both", "all"]) {
    const done = sitesOf([l], [], typed.sites, { take: `S-1 = ${who}` });
    expect(done.results[0].state).toBe("done");
    const after = await listOf(s, done.sites);
    for (const r of done.spans.find((q) => q.no === 1)!.rows) {
      const sum = r.keys.reduce((t, k) => t + after.pieces.find((p) => p.key === k)!.width - sizeBefore(after.pieces.find((p) => p.key === k)!)[0], 0);
      expect(sum).toBeCloseTo(1.5 * IN, 3);
    }
    // Counted again from the changed list, the same comes out.
    expect(sitesOf([after], [], done.sites).sites).toEqual(done.sites);
  }
  const joints = sitesOf([l], [], typed.sites, { take: "S-1 = joints" });
  expect(joints.results[0].state).toBe("done");
  expect(joints.sites[0].moves).toBeUndefined();
  expect(shares(1.5 * IN, 4, "in").map((v) => Math.round((v / IN) * 1600) / 100)).toEqual([6, 6, 6, 6]);
  expect(shares(1, 4, "mm")).toEqual([1, 0, 0, 0]);
});

test("a small difference goes into the joints, and what a tape can't show is none", async () => {
  const l = await listOf(cutSheet());
  expect(sitesOf([l], [], [], { measured: 'S-1 = 224 1/16"' }).results[0].state).toBe("fits");
  expect(sitesOf([l], [], [], { measured: 'S-1 = 224 1/8"' }).results[0].suggest?.who).toBe("joints");
  // The drawing says something else between the points that were measured.
  expect(sitesOf([l], [], [], { measured: 'S-1 = 230" for 230"' }).results[0]).toMatchObject({ state: "fits", off: 0 });
});

test("a window and the wall around it are worked out together, and what contradicts itself is told", async () => {
  const l = await listOf(windowWall());
  const { spans } = sitesOf([l], [], []);
  const [whole, hole] = [find(spans, "width", 224), find(spans, "width", 71, true)];
  // The window is 1" wider, the wall as drawn: the panels beside the window give an inch, the full rows stay.
  const both = sitesOf([l], [], [], { measured: `S-${hole.no} = 72; S-${whole.no} = 224`, take: `S-${hole.no} = both` });
  const site = both.results.find((r) => r.site.no === hole.no)!;
  expect(site.state).toBe("done");
  expect(both.results.find((r) => r.site.no === whole.no)!.state).toBe("fits");
  expect(site.site.moves!.map(([, v]) => v / IN)).toEqual([-0.5, -0.5, -0.5, -0.5]);
  // The left part is measured as well, so all of it goes to the right.
  const left = spans.find((s) => s.side === "width" && !s.opening && Math.abs(s.drawn - 76.5 * IN) < 2 && s.from === whole.from)!;
  const three = sitesOf([l], [], both.sites, { measured: `S-${left.no} = 76 1/2` });
  expect(three.results.every((r) => r.state !== "open")).toBe(true);
  // Now the wall is 2" longer: rows without the window get 2", those beside it get what is left.
  const long = sitesOf([l], [], both.sites, { measured: `S-${whole.no} = 226`, take: `S-${whole.no} = right` });
  expect(long.results.every((r) => r.state === "done")).toBe(true);
  const after = await listOf(windowWall(), long.sites);
  for (const r of whole.rows) {
    const sum = r.keys.reduce((t, k) => { const p = after.pieces.find((q) => q.key === k)!; return t + p.width - sizeBefore(p)[0]; }, 0);
    expect(sum / IN).toBeCloseTo(r.gaps.length ? 1 : 2, 3);
  }
  // Left, window and right measured, and the whole is not their sum.
  const right = spans.find((s) => s.side === "width" && !s.opening && Math.abs(s.drawn - 76.5 * IN) < 2 && s !== left)!;
  const no = sitesOf([l], [], [], { measured: `S-${left.no} = 76 1/2; S-${right.no} = 76 1/2; S-${hole.no} = 71; S-${whole.no} = 226`, take: `S-${whole.no} = right` });
  expect(no.results.find((r) => r.site.no === whole.no)!.state).toBe("against");
  expect(siteItems(no, [l], callIn(l)).some((q) => q.ask && q.text.includes("Please measure it again."))).toBe(true);
});

test("what can't be meant is refused", async () => {
  const l = await listOf(cutSheet());
  const typed = (t: Parameters<typeof sitesOf>[3], had: SiteSize[] = []) => () => sitesOf([l], [], had, t, l.pieces);
  expect(typed({ measured: "S-99 = 224" })).toThrow("no S-99");
  expect(typed({ measured: "S-1 = 22.4" })).toThrow("too far off");
  expect(typed({ measured: "224" })).toThrow("Type it like S-3");
  expect(typed({ take: "S-1 = right" })).toThrow("Type first what was measured");
  expect(typed({ measured: "S-1 = 226", take: "S-1 = top" })).toThrow("is a width");
  expect(typed({ measured: "S-1 = 226", take: "S-1 = P-77" })).toThrow("no panel in S-1");
  expect(typed({ measured: "S-1 = none" })).toThrow("nothing to take back");
  // Chosen by number: every row has one of them.
  const { results, sites } = typed({ measured: "S-1 = 226", take: "S-1 = P-2" })();
  expect(results[0].state).toBe("done");
  expect(sites[0].moves).toHaveLength(3);
  expect(readCutFixes([{ ...noFixes({ name: "a.pdf", bytes: 1, print: "0123456789abcdef" }), site: [...sites, { no: 0 }, { ...sites[0], from: "x" }] }])[0].site).toEqual(sites);
});

const RULES = { colors: [{ color: "oak", name: "Oak" }], fold: '1"', waste: 0 };
test("in a job a changed panel gets a new number, the others keep theirs, and a released one stops everybody", async () => {
  const bytes = pdfOf(cutSheet());
  const go = async (o: Partial<JobInput>) => (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", ...o })) as ListRun;
  const one = await go({ set: RULES });
  expect(one.files.map((f) => f.name)).toContain("What to measure on site.pdf");
  expect(one.fixes).toBeUndefined();
  const open = one.job.last!.questions.map((_, i) => i + 1);
  const free = await go({ old: one.job, answered: open, release: "all" });
  const two = await go({ old: free.job, site: { measured: `S-1 = 18' 9 1/2"` } });
  expect(two.done.lists[0].list.sizes.map((s) => s.id)).toEqual(one.done.lists[0].list.sizes.map((s) => s.id));
  const ask = two.done.items.find((q) => q.text.startsWith("S-1:"))!;
  expect(ask.ask).toBe(true);
  // A tick settles nothing: somebody has to choose.
  const ticked = await go({ old: { ...two.job, answered: [wordingOf(ask)] }, fixes: two.fixes! });
  expect(ticked.done.items.some((q) => q.ask && q.text.startsWith("S-1:"))).toBe(true);
  const three = await go({ old: two.job, fixes: two.fixes!, site: { take: "S-1 = right" } });
  const { list } = three.done.lists[0];
  const changed = list.pieces.filter((p) => p.drawnSize);
  expect([...new Set(changed.map((p) => p.id))]).toEqual(["P-4"]);
  expect(list.sizes.find((s) => s.id === "P-4")).toMatchObject({ count: 3, written: "on site" });
  expect(list.sizes.some((s) => s.id === "P-2")).toBe(false);
  expect(three.done.summary).toMatch(/STOP[\s\S]*P-2/);
  expect(three.done.summary).toContain('S-1: 225 1/2" on site, 224" on the drawing: right: 3 times P-4 31 1/2" instead of 30".');
  expect(three.changes!.join(" ")).toContain("P-4 is new");
  // Through the ZIP, and once more: nothing changes any more.
  const back = readJobZip(jobZip(three, { name: "wall.pdf", bytes }), "job.zip");
  expect(back.fixes!.site).toEqual(three.fixes!.site);
  const four = await go({ old: back.job, fixes: back.fixes! });
  expect(four.fixes).toBeUndefined();
  // The warning stays until the new list is released.
  expect(four.changes!.filter((c) => !c.startsWith("STOP"))).toEqual([]);
  // Taken back, the drawn size counts again. It gets a number of its own once more, as lists with P-2 may be out.
  const five = await go({ old: four.job, fixes: back.fixes!, site: { measured: "S-1 = none" } });
  expect(five.done.lists[0].list.sizes.map((s) => `${s.count} of ${Math.round(s.width / IN)}`).sort()).toEqual(["1 of 48", "11 of 48", "3 of 30"]);
  expect(five.fixes!.site).toBeUndefined();
});

test("a new version of the PDF keeps a measurement, and asks again where the wall is drawn differently", async () => {
  const at = async (s: Sheet, name: string) => { const bytes = pdfOf(s); return { open: await openPdfHere(bytes.slice()), bytes, name }; };
  const old = await at(windowWall(), "wall.pdf");
  const one = (await runJob({ ...old, set: RULES })) as ListRun;
  const no = one.done.site.spans.find((s) => s.side === "width" && !s.opening && Math.abs(s.drawn - 224 * IN) < 2)!.no;
  const two = (await runJob({ ...old, old: one.job, site: { measured: `S-${no} = 226`, take: `S-${no} = right` } })) as ListRun;
  const to = async (s: Sheet) => (await carryJob({ job: two.job, fixes: two.fixes!, old: { ...old, open: await openPdfHere(old.bytes.slice()) }, now: await at(s, "wall B.pdf") }))!;
  const same = await to(windowWall().text([500, 300], "ISSUED FOR CONSTRUCTION"));
  expect(same.fixes!.site![0]).toMatchObject({ no, who: "last" });
  expect(same.report.panels).toEqual([]);
  expect((same.run as ListRun).done.lists[0].list.sizes).toEqual(two.done.lists[0].list.sizes);
  const other = await to(windowWall({ end: 34 }));
  const run = other.run as ListRun;
  // The row is 4" longer now, so the old measurement says nothing about it, and that is told.
  const [kept] = (run.fixes ?? other.fixes!).site!;
  expect(kept.who).toBeUndefined();
  expect(kept.moves).toBeUndefined();
  expect(other.report.text).toContain("has to be chosen again");
  expect(run.done.lists[0].list.pieces.some((p) => p.drawnSize)).toBe(false);
  expect(run.done.items.some((q) => q.text.includes("there is no such row"))).toBe(true);
});

test("on the command line: measured, chosen, and the drawing keeps it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tcad-site-"));
  try {
    const pdf = join(dir, "wall.pdf");
    writeFileSync(pdf, pdfOf(cutSheet()));
    const job = async (...a: string[]) => { const r = await run(["job", ...a]); const t = JSON.parse(r.stdout || r.stderr || "{}"); return { code: r.code, ...t }; };
    const out = join(dir, "job");
    expect((await job(pdf, "--out", out, "--color", "oak", "--measured", "S-1 = 226")).ok).toBe(false);
    expect((await job(pdf, "--out", out, "--color", "oak")).ok).toBe(true);
    const r = await job(out, "--measured", `S-1 = 18' 9 1/2"`, "--take", "S-1 = right");
    expect(r.ok).toBe(true);
    expect(r.data.onSite[0]).toContain("P-4 31 1/2");
    expect(readFileSync(join(out, "corrections.tcad"), "utf8")).toContain('"who":"last"');
    expect(existsSync(join(out, "What to measure marked.pdf"))).toBe(true);
    expect((await job(out)).data.changes).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a wider opening rejects taking the difference in the joints when the gap would get too narrow", async () => {
  const l = await listOf(windowWall());
  const opening = find(sitesOf([l], [], []).spans, "width", 224 - 2 * 76.5, true);
  const measured = sitesOf([l], [], [], { measured: `S-${opening.no} = 73"` });
  const tried = sitesOf([l], [], measured.sites, { take: `S-${opening.no} = joints` });
  expect(tried.results[0].state).toBe("against");
  expect(tried.results[0].why).toBe("the joints are too narrow for it");
});

test("corrupt corrections.tcad inside a saved job names the file in its error", async () => {
  const { FIXES_FILE, readJobFiles } = await import("../src/state/jobFile");
  const bytes = pdfOf(cutSheet());
  const run = (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set: RULES })) as ListRun;
  const files = { "job.json": new TextEncoder().encode(JSON.stringify(run.job)), "wall.pdf": bytes, [FIXES_FILE]: new TextEncoder().encode("{bad") };
  expect(() => readJobFiles(files, "broken job.zip")).toThrow('corrections.tcad in "broken job.zip" can\'t be read');
});
