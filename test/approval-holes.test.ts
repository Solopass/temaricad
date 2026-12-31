// The approval set of a job that adds holes: what is in it, and which panels wait. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { inflateSync } from "node:zlib";
import { recordAnswer } from "../src/state/approval";
import { APPROVAL_FILE, APPROVAL_MESSAGE } from "../src/state/approvalSet";
import { type HolesRun, type JobFile, jobZip, readJobZip, runJob } from "../src/state/jobFile";
import { wall } from "./holeSheets";
import { openPdfHere } from "./sheets";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

setDefaultTimeout(60_000);

/** All words of a PDF, also from its packed pages. */
function wordsIn(pdf: Uint8Array): string {
  const all = Buffer.from(pdf).toString("latin1");
  return [...all.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)].map((m) => {
    try {
      return inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
    } catch {
      return m[1];
    }
  }).join("\n").replace(/\\([()\\])/g, "$1");
}
const bytes = wall();
const run = async (set: object, old?: JobFile) => (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set, date: "2026-03-04", ...(old ? { old } : {}) })) as HolesRun;
const waiting = (r: HolesRun) => Object.keys(unzipSync(r.files.find((f) => f.name === "Cutting files.zip")!.data as Uint8Array)).filter((f) => f.endsWith(".dxf") && /approv|wait/i.test(f)).length;
const summary = (r: HolesRun) => String(r.files.find((f) => f.name === "Read this first.txt")!.data);

test("a hole job that wants it gets the set, with boxes for the approver and an engineer, and keeps it", async () => {
  const done = await run({ holes: "all", thickness: "3/8", approval: { needed: true, info: { company: "Acme Panels", job: "Invented Hall" } } });
  const words = wordsIn(done.files.find((f) => f.name === APPROVAL_FILE)!.data as Uint8Array);
  // The hole list says how many there are across and up.
  expect(words).toContain("GRID");
  expect(words).toMatch(/\d x \d/);
  for (const want of ["Acme Panels", "Invented Hall", "HOLES IN PANELS, FOR APPROVAL", "AGREEMENT OF THE ENGINEER", "HOLE LIST", "PANELS THAT STAY WITHOUT NEW HOLES", "HOLE DISTANCES", "NOT MEASURED ON SITE"]) expect(words).toContain(want);
  expect(words).not.toContain("Nothing is made until");
  expect(String(done.files.find((f) => f.name === APPROVAL_MESSAGE)!.data)).toContain("Nothing is drilled until both are signed");
  const rows = done.job.approval!.sets![0].panels;
  expect(rows.reduce((s, p) => s + p.count, 0)).toBe(done.done.panels.length);
  expect(summary(done)).toContain("0 of 4 panels are approved");
  const zip = unzipSync(jobZip(done, { name: "wall.pdf", bytes }));
  expect(Object.keys(zip)).toContain(APPROVAL_FILE);
  expect(strFromU8(zip["job.json"])).toContain("Invented Hall");
  expect(readJobZip(jobZip(done, { name: "wall.pdf", bytes }), "x.zip").job.approval!.sets).toHaveLength(1);
});

test("an approval is for the holes that were sent: a wall at a time, and a moved hole waits again", async () => {
  const one = await run({ holes: "all", thickness: "3/8", approval: { needed: true, info: {} } });
  const walls = one.done.approval!.walls;
  expect(walls.map((w) => w.approved)).toEqual([0, 0]);
  const answered = recordAnswer(one.job.approval, { result: "approved", by: "A. Person", date: "2026-03-05", walls: [walls[0].wall] });
  const two = await run({ approval: answered }, one.job);
  expect(two.done.approval!.walls.map((w) => w.approved)).toEqual([2, 0]);
  expect(two.job.approval!.sets).toHaveLength(1);
  const all = recordAnswer(two.job.approval, { result: "approved", by: "A. Person", date: "2026-03-05" });
  const three = await run({ approval: all }, two.job);
  expect(summary(three)).toContain("All 4 panels are approved");
  // Another distance moves holes of the panels of one size.
  const four = await run({ edges: "K-9: bottom=4" }, three.job);
  expect(four.done.approval!.walls.reduce((s, w) => s + w.approved, 0)).toBe(3);
  expect(four.changes![0]).toStartWith("STOP. K-9");
  expect(four.changes![0]).toContain("with other holes");
  expect(four.job.approval!.sets).toHaveLength(2);
});

test("a hole job that says nothing about approval has no set and nothing waits for one", async () => {
  const done = await run({ holes: "all" });
  expect(done.files.map((f) => f.name)).not.toContain(APPROVAL_FILE);
  expect(done.job.approval).toBeUndefined();
  expect(summary(done)).not.toContain("APPROVAL");
  expect(waiting(done)).toBe(waiting(await run({ holes: "all", approval: { needed: false } })));
});

test("a note on how the panels attach is printed, stays with the job, and another note is another set", async () => {
  const approval = { needed: true, info: { attachmentDetails: "On aluminum rails, by others" } };
  const one = await run({ holes: "all", thickness: "3/8", approval });
  const set = one.files.find((f) => f.name === "Approval set.pdf")!;
  const task = getDocument({ data: set.data.slice(), verbosity: 0 });
  const pdf = await task.promise;
  let words = "";
  for (let p = 1; p <= pdf.numPages; p++) words += (await (await pdf.getPage(p)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" ") + "\n";
  void task.destroy();
  expect(words).toContain("How the panels are attached: On aluminum rails");
  expect(one.job.approval!.info!.attachmentDetails).toBe("On aluminum rails, by others");
  const two = await run({ approval: { ...one.job.approval!, info: { attachmentDetails: "Direct to studs" } } }, one.job);
  expect(two.job.approval!.sets!.map((s) => s.no)).toEqual([1, 2]);
});
