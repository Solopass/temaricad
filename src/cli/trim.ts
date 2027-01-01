// `tcad trim <folder or job.json>`: an estimate of folded trim from a job.json that has it typed in (state/trimJob). The files
// are written into the folder of job.json, which stays as it is.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pdfPrint } from "../io/pdfStamp";
import { stockOf } from "../state/cutStock";
import { JOB_FILE, isTrimJob, readJobFile } from "../state/jobFile";
import { estimate, listsOf, numbersText, sheetPlan, sheetsOf, trimFiles, type TrimJobFile } from "../state/trimJob";
import { wordingOf } from "../state/panelJob";
import { writeAtomic } from "./atomicWrite";

/** Throws with what is wrong. */
export function trimCommand(from: string): Record<string, unknown> {
  if (!existsSync(from)) throw new Error(`There is no file or folder "${from}".`);
  const at = resolve(statSync(from).isDirectory() ? join(from, JOB_FILE) : from);
  if (!existsSync(at)) throw new Error(`${from} has no ${JOB_FILE}.`);
  const job = readJobFile(readFileSync(at, "utf8"), at);
  if (!isTrimJob(job)) throw new Error(`${at} is not an estimate of folded trim: it has no "trim". A job from a PDF runs with tcad job.`);
  const e = estimate(job as TrimJobFile);
  const plan = sheetPlan(job as TrimJobFile, e);
  const sheets = e.rules.stock ? sheetsOf(plan, listsOf(plan).map(stockOf), e.result.buildings.length) : null;
  const pdfAt = job.pdf ? resolve(dirname(at), job.pdf) : null;
  if (pdfAt && !existsSync(pdfAt)) throw new Error(`The PDF "${job.pdf}" that the job names is not there. Put it beside job.json.`);
  const pdf = pdfAt ? new Uint8Array(readFileSync(pdfAt)) : undefined;
  if (pdf && job.trim!.print && pdfPrint(pdf) !== job.trim!.print) throw new Error(`"${job.pdf}" is not the PDF that the runs were measured on.`);
  const run = trimFiles(job as TrimJobFile, e, sheets, pdf);
  const folder = dirname(at);
  for (const f of run.files) writeAtomic(join(folder, f.name), f.data);
  const ticked = new Set(job.answered ?? []);
  return {
    folder,
    files: run.files.map((f) => f.name),
    numbers: numbersText(e, sheets).split("\n"),
    buildings: e.result.buildings.map((b, i) => ({ name: b.name, ...b.totals, ...(sheets ? { fullSheets: sheets.each[i].sheets } : {}) })),
    ...(sheets?.all ? { fullSheetsTogether: sheets.all.sheets } : {}),
    questions: run.items.filter((q) => q.ask && !ticked.has(wordingOf(q))).map((q) => `${q.no}. ${q.text}`),
    look: run.items.filter((q) => !q.ask && !ticked.has(wordingOf(q))).map((q) => q.text),
  };
}
