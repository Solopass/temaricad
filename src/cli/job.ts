// `tcad job sheets.pdf --out folder --color "OAK" --fold 1" --sheet 48x96in --asked "..."`: a whole panel job in one run (state/panelJob).
// The folder keeps the job: job.json has the rules as they were typed, and corrections.tcad what was corrected. So after an
// answer `tcad job folder` runs it again, and panels keep their numbers.
// The command line is not async, so `run` starts this file as a program of its own (see pdfPage.ts):
//   bun job.ts <JSON of JobAsk>
// The last line it prints is JSON: the answer, or { problem }.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { newDocument } from "../api/session";
import { fixesOf } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { parseDocument, serializeDocument } from "../io/nativeJson";
import { pdfPrint } from "../io/pdfStamp";
import { areaText } from "../state/cutList";
import { totalOf } from "../state/openQuestions";
import { DRAWING_FILE, FIXES_FILE, type HolesRun, JOB_FILE, type JobFile, type ListRun, jobFileText, readJobFile, runJob } from "../state/jobFile";
import { SUMMARY_FILE, waitingIn, wordingOf } from "../state/panelJob";
import { openHere } from "./openPdf";

export interface JobAsk {
  /** The PDF, or the folder of a job that ran before. */
  from: string;
  out?: string;
  set: Partial<Omit<JobFile, "last" | "answered" | "released">>;
  /** Numbers of questions of the last run that have their answer. */
  answered?: number[];
  /** Panels to release for cutting: "P-1, P-7", "all" or "none". */
  release?: string;
}
const [JOB, FIXES, DRAWING] = [JOB_FILE, FIXES_FILE, DRAWING_FILE];

/** Throws with what is wrong. */
export function jobCommand(ask: JobAsk): Record<string, unknown> {
  if (!existsSync(ask.from)) throw new Error(`There is no file or folder "${ask.from}".`);
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(ask)], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28, windowsHide: true });
  const answer = JSON.parse(r.stdout?.toString().trim().split("\n").at(-1) || '{"problem":"The PDF could not be read."}') as { problem?: string } & Record<string, unknown>;
  if (answer.problem) throw new Error(answer.problem);
  return answer;
}

async function make(ask: JobAsk): Promise<Record<string, unknown>> {
  const again = statSync(ask.from).isDirectory();
  const folder = resolve(again ? ask.from : ask.out!);
  const at = join(folder, JOB);
  const old = existsSync(at) ? readJobFile(readFileSync(at, "utf8"), at) : null;
  if (again && !old) throw new Error(`${ask.from} has no ${JOB}, so no job ran there. Start one with tcad job sheets.pdf --out folder.`);
  const pdf = again ? (isAbsolute(old!.pdf) ? old!.pdf : resolve(folder, old!.pdf)) : resolve(ask.from);
  if (!existsSync(pdf)) throw new Error(`The PDF of this job is not at ${pdf} any more. Put its place in ${at}.`);
  const bytes = new Uint8Array(readFileSync(pdf));
  // In the folder or beside it, so that both can move together.
  const near = relative(folder, pdf).replace(/\\/g, "/");
  const write = (name: string, data: Uint8Array | string) => {
    try {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, name), data);
    } catch (e) {
      throw new Error(`"${name}" could not be written, so this folder is only partly new: ${(e as Error).message}. Close the file if it is open in another program, and run the job again.`);
    }
  };
  const drawing = join(folder, FIXES);
  const print = pdfPrint(bytes);
  const fixes = existsSync(drawing) ? fixesOf(parseDocument(readFileSync(drawing, "utf8")).doc.cutFixes, { bytes: bytes.length, print }) : undefined;
  const run = (await runJob({ open: await openHere(pdf), bytes, name: basename(pdf), path: pdf, pdf: /^(?:\.\.\/)?[^/:]+$/.test(near) ? near : pdf, old, set: ask.set, ...(ask.answered ? { answered: ask.answered } : {}), ...(ask.release === undefined ? {} : { release: ask.release }), ...(fixes ? { fixes } : {}) }))!;

  // Someone may have moved holes in the drawing by hand. That work is not lost with a new run.
  const made = join(folder, DRAWING);
  let kept: string | undefined;
  if (run.drawing && existsSync(made) && old?.last?.drawing !== pdfPrint(new Uint8Array(readFileSync(made)))) {
    for (let k = 1; !kept || existsSync(join(folder, kept)); k++) kept = `Drawing changed by hand${k > 1 ? ` ${k}` : ""}.tcad`;
    write(kept, readFileSync(made));
  }
  for (const f of run.files) write(f.name, f.data);
  if (run.drawing) write(DRAWING, run.drawing);
  if (run.kind === "list" && !existsSync(drawing)) write(FIXES, serializeDocument(newDocument()));
  for (const f of run.stale) rmSync(join(folder, f), { force: true });
  write(JOB, jobFileText(run.job));
  const common = {
    look: run.done.items.filter((q) => !q.ask).map((q) => `${q.no}. ${wordingOf(q)}`),
    ...(run.changes ? { changes: run.changes } : {}),
    files: [...run.files.map((f) => f.name), ...(run.drawing ? [DRAWING] : []), ...(run.kind === "list" ? [FIXES] : []), JOB],
    ...(run.stale.length ? { removed: run.stale } : {}),
    ...(kept ? { kept: `The drawing was changed by hand since the last run. That one is now "${kept}".` } : {}),
  };
  const same = `"tcad job ${relative(process.cwd(), folder) || "."}"`;
  return run.kind === "list" ? listAnswer(run, folder, pdf, common, same) : holesAnswer(run, folder, common, same);
}
function listAnswer({ done, cuts }: ListRun, folder: string, pdf: string, { look, ...common }: Record<string, unknown>, again: string): Record<string, unknown> {
  const { units } = done.lists[0].list;
  const say = (mm: number) => lengthText(mm, units);
  return {
    folder,
    first: SUMMARY_FILE,
    colors: done.lists.map(({ name, list, stock, open }) => ({ color: name, panels: list.count, sizes: list.sizes.length, face: areaText(list.face, units), unsure: list.sizes.reduce((s, q) => s + q.unsure, 0), number1: list.sizes.filter((s) => s.id.endsWith("-1")).map((s) => `${s.id}: ${say(s.width)} x ${say(s.height)}`)[0] ?? null, ...(stock ? { fullSheets: stock.sheets } : {}), ...(({ open, waiting, released }) => ({ noOpenQuestion: open, waiting, released }))(totalOf(open.sizes)) })),
    holds: waitingIn(done),
    ...(cuts ? { cutting: { files: cuts.files, panels: cuts.inFiles, ...(cuts.left.length ? { left: cuts.left } : {}), check: cuts.check } } : {}),
    questions: done.message,
    look,
    ...(done.others.length ? { notInJob: done.others } : {}),
    ...common,
    next: `After an answer: correct panels with cutlist.set, cutlist.omit, cutlist.keep or cutlist.add on "${join(folder, FIXES)}" --pdf "${pdf}", or give a rule here, and run ${again} again. --answered 2,3 takes those numbers off the list and frees the panels they held. Panels keep their numbers. --release "P-1, P-7" notes that you release them for cutting: only you decide that.`,
  };
}
function holesAnswer({ done }: HolesRun, folder: string, common: Record<string, unknown>, again: string): Record<string, unknown> {
  return {
    folder,
    first: SUMMARY_FILE,
    ...(({ open, waiting }) => ({ noOpenQuestion: open, waiting }))(totalOf(done.open)),
    holes: done.panels.reduce((k, p) => k + p.holes, 0),
    panels: done.panels,
    ...(done.result.bare.length ? { withoutHoles: done.result.bare } : {}),
    questions: done.message,
    ...common,
    next: `After an answer give the rule here and run ${again} again: --edges "bottom=3; M-12: top=2" (inches), --leave "M-14", --from "M-7,M-8", --spacing, --thickness, --hole-size "black=5/16, blue=7/32". --answered 2,3 takes those questions off the list.`,
  };
}
export const jobFolderOf = (pdf: string) => join(dirname(pdf), `${basename(pdf).replace(/\.pdf$/i, "")} job`);

if (import.meta.main) {
  let out: Record<string, unknown>;
  try {
    out = await make(JSON.parse(process.argv[2]) as JobAsk);
  } catch (e) {
    out = { problem: (e as Error).message };
  }
  process.stdout.write(`\n${JSON.stringify(out)}\n`, () => process.exit(0));
}
