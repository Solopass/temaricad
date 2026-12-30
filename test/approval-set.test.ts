// The approval set: one PDF to sign before anything is cut. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { APPROVAL_FILE, APPROVAL_MESSAGE, forApprover } from "../src/state/approvalSet";
import { type ListRun, jobZip, readJobZip, runJob } from "../src/state/jobFile";
import { detailPages } from "../src/state/approvalDetails";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);

/** All words of a PDF, also from its packed pages. */
function wordsIn(pdf: Uint8Array): string {
  const all = Buffer.from(pdf).toString("latin1");
  const streams = [...all.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)].map((m) => {
    try {
      return inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
    } catch {
      return m[1];
    }
  });
  return streams.join("\n").replace(/\\([()\\])/g, "$1");
}
const run = async (set: object, date = "2026-03-04") => {
  const bytes = pdfOf(cutSheet());
  const open = await openPdfHere(bytes.slice());
  const done = (await runJob({ open, bytes, name: "wall.pdf", set: { colors: [{ color: "oak", name: "Oak phenolic" }], ...set }, date })) as ListRun;
  return { bytes, done };
};

test("a job that wants it gets the set and the message, and keeps them in its ZIP", async () => {
  const { bytes, done } = await run({ fold: '1"', approval: { info: { company: "Acme Panels", job: "Invented Hall", sentTo: "J. Doe" } } });
  const file = done.files.find((f) => f.name === APPROVAL_FILE)!;
  const words = wordsIn(file.data as Uint8Array);
  for (const want of ["Acme Panels", "Invented Hall", "J. Doe", "APPROVED WITH THE CHANGES MARKED", "PANEL LIST", "WALL ELEVATIONS", "TO CONFIRM", "NOT MEASURED ON SITE", "FOR APPROVAL"]) expect(words).toContain(want);
  // The shop's own questions stay with the shop.
  expect(words).not.toContain("trimmed off each edge");
  expect(words).not.toContain("waste or spare");
  expect(String(done.files.find((f) => f.name === APPROVAL_MESSAGE)!.data)).toContain("Nothing is made until it is signed");
  const zip = unzipSync(jobZip(done, { name: "wall.pdf", bytes }));
  expect(Object.keys(zip)).toContain(APPROVAL_FILE);
  expect(strFromU8(zip["job.json"])).toContain("Invented Hall");
  expect(readJobZip(jobZip(done, { name: "wall.pdf", bytes }), "x.zip").job.approval!.info!.job).toBe("Invented Hall");
});

test("a job that doesn't ask for it makes the same files as before", async () => {
  const { done } = await run({});
  expect(done.files.map((f) => f.name)).not.toContain(APPROVAL_FILE);
});

test("the panels on the walls and in the record add up to the list, and what was not given says so", async () => {
  const bytes = pdfOf(cutSheet());
  const open = await openPdfHere(bytes.slice());
  const { countJob } = await import("../src/state/jobFile");
  const counted = (await countJob({ open, bytes, name: "wall.pdf", set: { colors: [{ color: "oak", name: "Oak" }] } }))!;
  const set = counted.approval({}, "2026-03-04");
  const total = counted.done.lists.reduce((s, l) => s + l.list.count, 0);
  expect(set.record.panels.reduce((s, p) => s + p.count, 0)).toBe(total);
  const byNumber = new Map<string, number>();
  for (const p of set.record.panels) byNumber.set(p.panel, (byNumber.get(p.panel) ?? 0) + p.count);
  for (const s of counted.done.lists[0].list.sizes) expect(byNumber.get(s.id)).toBe(s.count);
  const words = wordsIn(set.pdf);
  expect(words).toContain("FOLDED EDGES: NOT GIVEN");
  expect(words).toContain("Weights were not estimated");
  expect(set.sheets[0]).toBe("C-1");
  expect(set.sheets).toEqual(expect.arrayContaining(["E-1", "L-1", "D-1", "Q-1"]));
  expect(set.record.questions).toHaveLength(counted.done.items.filter(forApprover).length);
});

test("general details are added only when chosen, marked typical; the next set says they changed", async () => {
  const plain = (await run({ fold: '1"', approval: { info: {} } })).done;
  const words = wordsIn(plain.files.find((f) => f.name === APPROVAL_FILE)!.data as Uint8Array);
  expect(words).toContain("not given in this set");
  expect(words).not.toContain("TYPICAL");
  const { done } = await run({ fold: '1"', approval: { info: { attach: "both" }, sets: plain.job.approval!.sets } });
  const typical = wordsIn(done.files.find((f) => f.name === APPROVAL_FILE)!.data as Uint8Array);
  for (const want of ["TYPICAL, TO BE CONFIRMED: COMPOSITE PANELS", "TYPICAL, TO BE CONFIRMED: PHENOLIC PANELS", "HORIZONTAL JOINT", "typical details on D-2", "not the same as in set 1"]) expect(typical).toContain(want);
  expect(typical).not.toContain("TOP OF DOOR");
  expect(done.job.approval!.sets!.map((s) => s.no)).toEqual([1, 2]);
});

test("pages of the user's own PDF get a sheet each and go with the job; without the PDF no set is made", async () => {
  const theirs = pdfOf(cutSheet(), cutSheet());
  const pages = await detailPages(await openPdfHere(theirs.slice()), [2]);
  const bytes = pdfOf(cutSheet());
  const given = { open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set: { colors: [{ color: "oak" }], approval: { info: { own: { name: "ours.pdf", pages: [2] } } } } };
  const done = (await runJob({ ...given, details: { data: theirs, pages } })) as ListRun;
  const words = wordsIn(done.files.find((f) => f.name === APPROVAL_FILE)!.data as Uint8Array);
  expect(words).toContain("ATTACHMENT DETAILS AS GIVEN: ours.pdf, page 2");
  expect(words).toContain("as given on D-2");
  expect(readJobZip(jobZip(done, { name: "wall.pdf", bytes }), "x.zip").details).toEqual(theirs);
  await expect(runJob({ ...given, open: await openPdfHere(bytes.slice()) })).rejects.toThrow("not with the job");
  const without = (await runJob({ ...given, open: await openPdfHere(bytes.slice()), withoutOwnPages: true })) as ListRun;
  expect(without.files.map((f) => f.name)).not.toContain(APPROVAL_FILE);
  await expect(detailPages(await openPdfHere(theirs.slice()), [3])).rejects.toThrow("There is no page 3");
});
