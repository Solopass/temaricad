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
import { foldsArg, stockArg, wasteArg } from "../api/commands/cutList";
import { lengthArg } from "../api/registry";
import { fixesOf } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { parseDocument, serializeDocument } from "../io/nativeJson";
import { pdfPrint } from "../io/pdfStamp";
import { type CutNumber, type CutPage, areaText, readCutPage } from "../state/cutList";
import { type JobColor, type JobResult, type JobRules, MARKED_FILE, QUESTIONS_FILE, SUMMARY_FILE, changesOf, panelJob, wordingOf } from "../state/panelJob";
import { openHere } from "./openPdf";

/** Rules as they are typed, for one color or for the whole job. */
export const RULE_FLAGS = ["fold", "left", "right", "top", "bottom", "waste", "sheet", "gap", "margin", "turn", "first", "prefix"] as const;
type Typed = Partial<Record<(typeof RULE_FLAGS)[number], unknown>>;
interface TypedColor extends Typed {
  color: string;
  name?: string;
  scale?: number;
  skip?: string[];
  keep?: string[];
}
/** What job.json holds. People may change all of it but `last`. */
export interface JobFile extends Typed {
  pdf: string;
  asked?: string;
  pages?: number[];
  /** Missing or empty: every color of the color key. */
  colors?: TypedColor[];
  answered?: string[];
  last?: { print: string; questions: string[]; numbers: Record<string, CutNumber[]>; result: JobResult; files: string[] };
}
export interface JobAsk {
  /** The PDF, or the folder of a job that ran before. */
  from: string;
  out?: string;
  set: Partial<Omit<JobFile, "last" | "answered">>;
  /** Numbers of questions of the last run that have their answer. */
  answered?: number[];
}
const [JOB, FIXES] = ["job.json", "corrections.tcad"];

/** Throws with what is wrong. */
export function jobCommand(ask: JobAsk): Record<string, unknown> {
  if (!existsSync(ask.from)) throw new Error(`There is no file or folder "${ask.from}".`);
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(ask)], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28, windowsHide: true });
  const answer = JSON.parse(r.stdout?.toString().trim().split("\n").at(-1) || '{"problem":"The PDF could not be read."}') as { problem?: string } & Record<string, unknown>;
  if (answer.problem) throw new Error(answer.problem);
  return answer;
}

/** `93 1/2x23 1/2` or a list of them, in inches unless they say another unit. */
function firstArg(v: unknown): [number, number][] {
  return (Array.isArray(v) ? v.map(String) : String(v).split(";")).filter((s) => s.trim()).map((s) => {
    const parts = s.split(/[x×]/i).map((q) => q.trim());
    const unit = /[a-z"″”]+$/i.exec(parts[1] ?? "")?.[0] ?? "in";
    if (parts.length !== 2) throw new Error(`"first" must be sizes like 93 1/2 x 23 1/2, with ; between them. "${s.trim()}" is none.`);
    return parts.map((q) => lengthArg(/[a-z"'″”′’]$/i.test(q) ? q : `${q}${unit}`, "mm", "first")) as [number, number];
  });
}
/** Throws where a rule can't be read. */
export function rulesOf(t: Typed): JobRules {
  const a = t as Record<string, unknown>;
  const [fold, stock] = [foldsArg(a), stockArg(a)];
  return { ...(fold ? { fold } : {}), ...(t.waste === undefined ? {} : { waste: wasteArg(t.waste) }), ...(stock ? { stock } : {}), ...(t.first === undefined ? {} : { first: firstArg(t.first) }), ...(t.prefix === undefined ? {} : { prefix: String(t.prefix) }) };
}

function readJob(folder: string): JobFile | null {
  const path = join(folder, JOB);
  if (!existsSync(path)) return null;
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as JobFile;
    if (!j || typeof j.pdf !== "string" || (j.colors !== undefined && !(Array.isArray(j.colors) && j.colors.every((c) => c && typeof c.color === "string")))) throw new Error('it needs "pdf", and a "color" for each of its "colors"');
    return j;
  } catch (e) {
    throw new Error(`${path} can't be read: ${(e as Error).message}.`);
  }
}

async function make(ask: JobAsk): Promise<Record<string, unknown>> {
  const again = statSync(ask.from).isDirectory();
  const folder = resolve(again ? ask.from : ask.out!);
  const old = readJob(folder);
  if (again && !old) throw new Error(`${ask.from} has no ${JOB}, so no job ran there. Start one with tcad job sheets.pdf --out folder.`);
  const pdf = again ? (isAbsolute(old!.pdf) ? old!.pdf : resolve(folder, old!.pdf)) : resolve(ask.from);
  if (!existsSync(pdf)) throw new Error(`The PDF of this job is not at ${pdf} any more. Put its place in ${join(folder, JOB)}.`);
  const bytes = new Uint8Array(readFileSync(pdf));
  const print = pdfPrint(bytes);
  if (old?.last && old.last.print !== print) throw new Error(`${folder} has the job of another PDF, or of an older version of ${basename(pdf)}. Give this one a folder of its own, so that its numbers and files don't mix. tcad compare says what changed between two versions.`);

  const { last, answered: had = [], ...was } = old ?? ({ pdf } as JobFile);
  // In the folder or beside it, so that both can move together.
  const near = relative(folder, pdf).replace(/\\/g, "/");
  const job: JobFile = { ...was, ...ask.set, pdf: /^(?:\.\.\/)?[^/:]+$/.test(near) ? near : pdf };
  const wrong = ask.answered?.find((k) => !last?.questions[k - 1]);
  if (wrong !== undefined) throw new Error(`The last run had no question ${wrong}.${last ? ` It had ${last.questions.length}.` : ""}`);
  const answered = [...new Set([...had, ...(ask.answered ?? []).map((k) => last!.questions[k - 1])])];
  const colors = (job.colors ?? []).map(({ color, name, scale, skip, keep, ...t }): JobColor => ({ color, ...(name ? { name } : {}), ...(scale ? { scale } : {}), ...(skip ? { skip } : {}), ...(keep ? { keep } : {}), ...rulesOf(t) }));
  const rules = rulesOf(job);

  const open = await openHere(pdf);
  const wanted = [...new Set(job.pages ?? Array.from({ length: open.pages }, (_, i) => i + 1))].sort((a, b) => a - b);
  const none = wanted.find((k) => k > open.pages);
  if (none) throw new Error(`There is no page ${none}: the PDF has ${open.pages}.`);
  const pages: CutPage[] = [];
  for (const k of wanted) pages.push(await readCutPage(open, k));

  const drawing = join(folder, FIXES);
  const fixes = existsSync(drawing) ? fixesOf(parseDocument(readFileSync(drawing, "utf8")).doc.cutFixes, { bytes: bytes.length, print }) : undefined;
  const done = (await panelJob(pages, bytes, { ...rules, pdf: basename(pdf), ...(job.asked ? { asked: job.asked } : {}), colors, ...(answered.length ? { answered } : {}), ...(fixes ? { fixes } : {}), numbers: (c) => last?.numbers[c] ?? [], total: open.pages, ...(last ? { before: last.result } : {}) }))!;

  mkdirSync(folder, { recursive: true });
  const write = (name: string, data: Uint8Array | string) => {
    try {
      writeFileSync(join(folder, name), data);
    } catch (e) {
      throw new Error(`"${name}" could not be written, so this folder is only partly new: ${(e as Error).message}. Close the file if it is open in another program, and run the job again.`);
    }
  };
  for (const f of done.files) write(f.name, f.data);
  if (!existsSync(drawing)) write(FIXES, serializeDocument(newDocument()));
  // Files of the last run that this one doesn't have would be taken for new ones.
  const names = done.files.map((f) => f.name);
  const stale = (last?.files ?? []).filter((f) => !names.includes(f) && f === basename(f) && ([QUESTIONS_FILE, MARKED_FILE].includes(f) || / (?:cut list|marked up|sheet layouts)(?: \d+)?\.(?:xlsx|pdf)$/.test(f)));
  for (const f of stale) rmSync(join(folder, f), { force: true });
  const kept: JobFile = { ...job, ...(answered.length ? { answered } : {}), last: { print, questions: done.items.filter((q) => q.ask).map(wordingOf), numbers: { ...last?.numbers, ...Object.fromEntries(done.lists.map((l) => [l.color, [...(last?.numbers[l.color] ?? []).filter((q) => !l.numbers.some((k) => k.id === q.id)), ...l.numbers]])) }, result: done.result, files: names } };
  // A number that no panel has any more stays in there, so that no other size gets it. Lists with it may be out.
  // The numbers of hundreds of panels are for the program: each on one line.
  write(JOB, `${JSON.stringify(kept, null, 1).replace(/\{\s+"key": ([^}]*?)\s+\}/g, (s) => s.replace(/\n\s*/g, " "))}\n`);

  const { units } = done.lists[0].list;
  const changes = last ? changesOf(last.result, done.result, units) : null;
  const say = (mm: number) => lengthText(mm, units);
  return {
    folder,
    first: SUMMARY_FILE,
    colors: done.lists.map(({ name, list, stock }) => ({ color: name, panels: list.count, sizes: list.sizes.length, face: areaText(list.face, units), unsure: list.sizes.reduce((s, q) => s + q.unsure, 0), number1: list.sizes.filter((s) => s.id.endsWith("-1")).map((s) => `${s.id}: ${say(s.width)} x ${say(s.height)}`)[0] ?? null, ...(stock ? { fullSheets: stock.sheets } : {}) })),
    questions: done.message,
    look: done.items.filter((q) => !q.ask).map((q) => `${q.no}. ${wordingOf(q)}`),
    ...(done.others.length ? { notInJob: done.others } : {}),
    ...(changes ? { changes } : {}),
    files: [...names, FIXES, JOB],
    ...(stale.length ? { removed: stale } : {}),
    next: `After an answer: correct panels with cutlist.set, cutlist.omit, cutlist.keep or cutlist.add on "${join(folder, FIXES)}" --pdf "${pdf}", or give a rule here, and run "tcad job ${relative(process.cwd(), folder) || "."}" again. --answered 2,3 takes those questions off the list. Panels keep their numbers.`,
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
