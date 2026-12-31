// What came back from the approver: panels wait until an answer covers them, for exactly what was sent. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run as tcad } from "../src/cli/run";
import { type NowRow, type SentPanel, changesMade, judge, recordAnswer } from "../src/state/approval";
import { type ListRun, jobZip, readJobZip, runJob } from "../src/state/jobFile";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);

const panel = (wall: string, id: string, width: number, count = 1): SentPanel => ({ color: "Oak", wall, panel: id, count, width, height: 2000, cutWidth: width, cutHeight: 2000, face: width * 2000, fold: "not given" });
const rows = (...all: SentPanel[]): NowRow[] => all.map((sent) => ({ sent, keys: Array.from({ length: sent.count }, (_, k) => `${sent.wall} ${sent.panel} ${k}`) }));
const sent = [panel("North", "P-1", 1000, 3), panel("North", "P-2", 800), panel("South", "P-1", 1000, 2)];
const set = { no: 1, date: "2026-03-04", file: "wall.pdf", sheets: ["C-1"], panels: sent, questions: [] };
const base = { needed: true, sets: [set] };
const got = (a: ReturnType<typeof recordAnswer>, now = rows(...sent)) => judge(a, now, "in");

test("approving one wall frees only that wall", () => {
  const s = got(recordAnswer(base, { result: "approved", by: "J. Doe", date: "d", walls: ["north"] }));
  expect(s.walls).toEqual([{ wall: "North", panels: 4, approved: 4 }, { wall: "South", panels: 2, approved: 0 }]);
  expect(s.stops).toEqual([]);
});

test("a changed size loses its approval, an unchanged one keeps it, and more than were approved wait", () => {
  const a = recordAnswer(base, { result: "approved", by: "J. Doe", date: "d" });
  const s = got(a, rows(panel("North", "P-1", 1000, 4), panel("North", "P-2", 850), panel("South", "P-1", 1000, 2)));
  expect([...s.approved].sort()).toEqual(["North P-1 0", "North P-1 1", "North P-1 2", "South P-1 0", "South P-1 1"]);
  expect(s.stops).toHaveLength(2);
  expect(s.stops.join(" ")).toContain("needs approval again");
});

test("a later answer that says no takes it back", () => {
  const a = recordAnswer(recordAnswer(base, { result: "approved", by: "J. Doe", date: "d" }), { result: "no", by: "J. Doe", date: "e", panels: ["P-2"] });
  expect(got(a).approved.size).toBe(5);
});

test("what a change touches waits until it is made, and then covers what it became", () => {
  const a = recordAnswer(base, { result: "changes", by: "J. Doe", date: "d", changes: [{ text: "make P-2 narrower", touches: ["P-2"] }] });
  expect(got(a).approved.size).toBe(5);
  const now = rows(sent[0], panel("North", "P-9", 700), sent[2]);
  expect(got(a, now).approved.size).toBe(5);
  const made = got(changesMade(a, [1]), now);
  expect(made.approved.size).toBe(6);
  // What it became is kept, so another size later needs approval again.
  expect(got(made.record, rows(sent[0], panel("North", "P-9", 600), sent[2])).approved.size).toBe(5);
});

test("an answer that names what is not on the set records nothing", () => {
  expect(() => recordAnswer(base, { result: "approved", by: "J. Doe", date: "d", walls: ["East"] })).toThrow("no wall");
  expect(() => recordAnswer(base, { result: "changes", by: "J. Doe", date: "d", changes: [] })).toThrow("needs the changes");
  expect(() => recordAnswer({ needed: true }, { result: "approved", by: "J. Doe", date: "d" })).toThrow("No approval set");
});

test("a job that waits cuts nothing before its answer, and keeps the signed copy", async () => {
  const bytes = pdfOf(cutSheet());
  const open = await openPdfHere(bytes.slice());
  const set = { colors: [{ color: "oak", name: "Oak" }], fold: '1"', approval: { needed: true, info: {} } };
  const first = (await runJob({ open, bytes, name: "wall.pdf", set, date: "2026-03-04" })) as ListRun;
  const total = first.done.lists[0].list.count;
  expect(first.done.items.find((q) => q.approval)!.holds).toHaveLength(total);
  expect(first.job.approval!.sets).toHaveLength(1);
  expect(first.job.last!.looks?.some((q) => q.text.includes("approved")) ?? false).toBe(false);
  const answered = recordAnswer(first.job.approval, { result: "approved", by: "J. Doe", date: "2026-03-10" });
  const next = (await runJob({ open, bytes, name: "wall.pdf", old: { ...first.job, approval: answered }, date: "2026-03-11" })) as ListRun;
  expect(next.done.items.some((q) => q.approval)).toBe(false);
  // The same panels are the same set, and approval releases nothing.
  expect(next.job.approval!.sets).toHaveLength(1);
  expect(next.job.released).toBeUndefined();
  next.done.files.push({ name: "Signed approval 1.pdf", data: new Uint8Array([1, 2]) });
  expect(readJobZip(jobZip(next, { name: "wall.pdf", bytes }), "x.zip").signed!.map((f) => f.name)).toEqual(["Signed approval 1.pdf"]);
  // Another fold is another panel: it waits again, and a new set is made.
  const folded = (await runJob({ open, bytes, name: "wall.pdf", old: next.job, set: { fold: '2"' }, date: "2026-03-12" })) as ListRun;
  expect(folded.done.approval!.approved.size).toBe(0);
  expect(folded.done.approval!.stops.length).toBeGreaterThan(0);
  expect(folded.job.approval!.sets!.map((s) => s.no)).toEqual([1, 2]);
});

test("a job that only waits makes no set", async () => {
  const bytes = pdfOf(cutSheet());
  const open = await openPdfHere(bytes.slice());
  const run = (await runJob({ open, bytes, name: "wall.pdf", set: { colors: [{ color: "oak", name: "Oak" }], approval: { needed: true } } })) as ListRun;
  expect(run.done.files.map((f) => f.name)).not.toContain("Approval set.pdf");
});

test("the command line records an answer", () => {
  const dir = mkdtempSync(join(tmpdir(), "approval-"));
  const pdf = join(dir, "wall.pdf");
  writeFileSync(pdf, pdfOf(cutSheet()));
  writeFileSync(join(dir, "signed.pdf"), "x");
  const out = join(dir, "job");
  const cli = (...args: string[]) => tcad(["job", ...args]);
  const first = cli(pdf, "--out", out, "--color", "oak", "--approval-set", "--wait-approval", "yes");
  expect(first.stderr).toBe("");
  const answer = cli(out, "--approval", "changes", "--by", "J. Doe", "--change", "P-1: move the joint", "--signed", join(dir, "signed.pdf"));
  expect(answer.stdout).toContain("NOT MADE YET");
  expect(existsSync(join(out, "Signed approval 1.pdf"))).toBe(true);
  expect(cli(out, "--change-made", "1").stdout).toContain("panels are approved");
  expect(JSON.parse(readFileSync(join(out, "job.json"), "utf8")).approval.answers[0].changes[0].done).toBe(true);
});

test("recordAnswer rejects a blank date and deduplicates walls and panels", () => {
  expect(() => recordAnswer(base, { result: "approved", by: "J. Doe", date: "   " })).toThrow("date");
  const a = recordAnswer(base, {
    result: "approved",
    by: "J. Doe",
    date: " 2026-03-10 ",
    walls: ["north", "North"],
    panels: ["P-1", "p-1"],
  });
  expect(a.answers![0].date).toBe("2026-03-10");
  expect(a.answers![0].walls).toEqual(["North"]);
  expect(a.answers![0].panels).toEqual(["P-1"]);
});

test("a completed change on a later answer captures resized panels even if a superseded earlier answer had an open change", () => {
  const first = recordAnswer(base, {
    result: "changes",
    by: "J. Doe",
    date: "2026-03-05",
    walls: ["North"],
    changes: [{ text: "old un-done change", touches: ["P-2"] }],
  });
  const second = recordAnswer(first, {
    result: "changes",
    by: "J. Doe",
    date: "2026-03-06",
    walls: ["North"],
    changes: [{ text: "new change", touches: ["P-2"] }],
  });
  const made = changesMade(second, [2]);
  const now = rows(sent[0], panel("North", "P-2", 750), sent[2]);
  const judged = judge(made, now, "in");
  expect([...judged.approved].sort()).toEqual(["North P-1 0", "North P-1 1", "North P-1 2", "North P-2 0"]);
  expect(judged.record.answers![1].changes![0].became).toHaveLength(1);
  expect(judged.record.answers![1].changes![0].became![0].width).toBe(750);
});

test("the command line takes no --panels without a value and no folder as the signed copy", () => {
  const dir = mkdtempSync(join(tmpdir(), "answers-"));
  const pdf = join(dir, "wall.pdf");
  writeFileSync(pdf, pdfOf(cutSheet()));
  const out = join(dir, "job");
  const cli = (...a: string[]) => tcad(["job", ...a]);
  expect(cli(pdf, "--out", out, "--color", "oak", "--approval-set").stderr).toBe("");
  expect(cli(out, "--approval", "approved", "--by", "J. Doe", "--panels").stderr).toContain("needs a value");
  expect(cli(out, "--approval", "approved", "--by", "J. Doe", "--signed", dir).stderr).toContain("signed copy");
});
