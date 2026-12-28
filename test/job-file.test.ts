// A job between two runs, as one ZIP: what the app window saves and opens again. Invented sheets only.
import { expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { pdfPrint } from "../src/io/pdfStamp";
import { noFixes } from "../src/kernel/cutFixes";
import { type ListRun, jobZip, readJobZip, runJob } from "../src/state/jobFile";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);

test("a job saved in a ZIP goes on after an answer: numbers, corrections and answers stay", async () => {
  const bytes = pdfOf(cutSheet());
  const open = await openPdfHere(bytes.slice());
  const pdf = { name: "wall.pdf", bytes };
  const one = (await runJob({ open, bytes, name: "wall.pdf", set: { colors: [{ color: "oak", name: "Oak" }], fold: '1"', asked: "Oak please" } })) as ListRun;
  expect(one.changes).toBeNull();
  const first = one.done.lists[0].list.sizes.find((s) => s.id === "P-1")!;
  const key = one.done.lists[0].list.pieces.find((p) => p.id === "P-1")!.key;
  const fixes = { ...noFixes({ name: "wall.pdf", bytes: bytes.length, print: pdfPrint(bytes) }), panels: [{ panel: key, width: first.width + 25.4 }] };
  const zip = jobZip(one, pdf, fixes);
  expect(Object.keys(unzipSync(zip))).toEqual(expect.arrayContaining(["Read this first.txt", "job.json", "corrections.tcad", "wall.pdf"]));

  const back = readJobZip(zip, "wall job.zip");
  expect(back.job).toEqual(one.job);
  expect(back.pdf!.bytes).toEqual(bytes);
  expect(back.fixes).toEqual(fixes);
  const no = one.job.last!.questions.findIndex((q) => q.includes("full sheets")) + 1;
  const two = (await runJob({ open, bytes: back.pdf!.bytes, name: back.pdf!.name, old: back.job, answered: [no], fixes: back.fixes })) as ListRun;
  expect(two.changes!.join("\n")).toContain(`Oak: P-1: ${first.count - 1}, before ${first.count}.`);
  expect(two.done.message).not.toContain("full sheets");
  expect(two.job.answered).toHaveLength(1);

  // Packed by hand, with its folder.
  const inside = unzipSync(zip);
  expect(readJobZip(zipSync(Object.fromEntries(Object.entries(inside).map(([n, d]) => [`my job/${n}`, d]))), "x.zip").pdf!.name).toBe("wall.pdf");
  const { "wall.pdf": _p, ...without } = inside;
  expect(readJobZip(zipSync(without), "x.zip").pdf).toBeNull();
  expect(() => readJobZip(zipSync({ "Read this first.txt": strToU8("") }), "old.zip")).toThrow("no job.json");
  expect(() => readJobZip(strToU8("no zip"), "a.zip")).toThrow("can't be read");
  expect(() => readJobZip(zipSync({ ...inside, "wall.pdf": pdfOf(cutSheet().text([10, 200], "REV 2")) }), "x.zip")).toThrow("not the PDF");
  expect(strFromU8(inside["job.json"])).toContain('"pdf": "wall.pdf"');
  const other = pdfOf(cutSheet().text([10, 200], "REV 2"));
  expect(runJob({ open, bytes: other, name: "wall.pdf", old: back.job })).rejects.toThrow("older version");
});
