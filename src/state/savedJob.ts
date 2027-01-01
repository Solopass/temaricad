// Going on with a whole job in the app window: the ZIP that Save Whole Job made is opened, and the window of its kind takes it.
import { isPdf } from "../io/pdfPage";
import { openFile, openFolder } from "../io/platform";
import { type CutExtra, type CutFixes, FOLD_KEYS, HARDWARE_KEYS, isEmpty, noFixes } from "../kernel/cutFixes";
import { type ReportFiles, carryJob } from "./carryJob";
import type { CutNumber } from "./cutList";
import { type HolesRun, type JobFile, type ListRun, type SavedJob, isHoleJob, isTrimJob, readJobFiles, readJobZip, rulesOf, type JobInput } from "./jobFile";
import { postNotice } from "./notices";
import { type OpenPdf, openPdf } from "./pdfFile";

const command = (detail: string) => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail }));
export interface OpenedJob extends SavedJob {
  /** Of the ZIP. */
  name: string;
  /** It was carried over to this version of the PDF just now, and is not saved yet. */
  version?: { run: ListRun | HolesRun; added: ReportFiles; lines: string[] };
}
/** Today by the clock of this computer, as files have it. */
export const today = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((v) => String(v).padStart(2, "0")).join("-");
let waiting: OpenedJob | null = null;
/** The job that a window was opened for. It is given once. */
export function takeJob(): OpenedJob | null {
  const job = waiting;
  waiting = null;
  return job;
}
/** Opens the Panel Job window with it, or the plain cut list window that asked for it. */
export function showJob(job: OpenedJob, plain = false) {
  waiting = job;
  command(isTrimJob(job.job) ? "trimJob.open" : isHoleJob(job.job) ? "holeJob.open" : plain ? "cutList.open" : "panelJob.open");
}
export const openHoleJob = () => command("holeJob.open");
export const openPanelJob = () => command("panelJob.open");
/** A PDF that was chosen already, for the window of the other kind of job. */
export interface HandedPdf {
  name: string;
  path: string | null;
  bytes: Uint8Array;
}
/** The three things that File ▸ Panel Job does. */
export type JobKindName = "list" | "holes" | "trim";
let handed: HandedPdf | null = null;
export function takePdf(): HandedPdf | null {
  const pdf = handed;
  handed = null;
  return pdf;
}
export function switchJob(to: JobKindName, pdf: HandedPdf | null): void {
  handed = to === "trim" ? null : pdf;
  command(`${to === "list" ? "panelJob" : to === "holes" ? "holeJob" : "trimJob"}.open`);
}
/** Asks for the ZIP, then opens its window. */
export async function openSavedJob(plain = false): Promise<void> {
  try {
    const f = await openFile([{ name: "Saved job", extensions: ["zip"] }]);
    if (f) showJob({ name: f.name, ...readJobZip(new Uint8Array(f.bytes), f.name) }, plain);
  } catch (e) {
    postNotice((e as Error).message, "error");
  }
}

/** The same for the folder that a browser made of the ZIP when it unpacked it. */
export async function openJobFolder(): Promise<void> {
  try {
    // A folder chosen by mistake can hold anything, and a job is never that large.
    const f = await openFolder(400);
    if (f) showJob({ name: f.name, ...readJobFiles(f.files, f.name) });
  } catch (e) {
    postNotice((e as Error).message, "error");
  }
}

/** A job that a window has open, and which of its questions have their answer. */
export interface JobInHand {
  file: JobFile;
  ticked: string[];
  /** Numbers of the questions whether something is drawn twice that were answered with "the same". */
  same: number[];
  /** Panels to release with the next run, as typed. */
  release: string;
  /** Of the last run in this window. */
  changes: string[] | null;
  message: string;
}
export const inHand = (file: JobFile, changes: string[] | null = null, message = ""): JobInHand => ({ file, ticked: file.answered ?? [], same: [], release: "", changes, message });
/** What the next run is told about the last one. Answers go by their wording, so also those that no saved run had asked. */
export function goingOn(j: JobInHand): { old: JobFile; release?: string; same?: number[] } {
  const { answered: _had, ...file } = j.file;
  return { old: { ...file, ...(j.ticked.length ? { answered: j.ticked } : {}) }, ...(j.release.trim() ? { release: j.release } : {}), ...(j.same.length ? { same: j.same } : {}) };
}

/** A new version of the PDF for a job that a window has open. What comes back opens in the window like a saved job. */
export async function newVersion(i: { job: JobInHand; /** What the window shows by now. */ set: Partial<JobFile>; fixes?: CutFixes; old: { open: OpenPdf; bytes: Uint8Array; name: string }; now: { bytes: Uint8Array; name: string }; numbers?: (color: string) => CutNumber[]; details?: JobInput["details"]; on(step: string): Promise<void>; stop(): boolean }): Promise<OpenedJob | undefined> {
  if (!isPdf(i.now.bytes)) throw new Error(`"${i.now.name}" is not a PDF.`);
  const { old } = goingOn(i.job);
  const { bytes, name } = i.now;
  // Reading a PDF takes its bytes away.
  const open = await openPdf(bytes.slice());
  try {
    const made = await carryJob({ job: { ...old, ...i.set }, old: i.old, now: { open, bytes, name }, on: i.on, stop: i.stop, ...(i.fixes ? { fixes: i.fixes } : {}), ...(i.numbers ? { numbers: i.numbers } : {}), ...(i.details ? { details: i.details } : {}) });
    return made && { name, job: made.run.job, pdf: { name, bytes }, ...(made.fixes ? { fixes: made.fixes } : {}), version: { run: made.run, added: made.added, lines: made.report.lines } };
  } finally {
    open.close();
  }
}

/** The numbers that panels have already: those on the drawing go before those of the last run. */
export function numbersOf(drawn: CutNumber[], last: CutNumber[] = []): CutNumber[] {
  const keys = new Set(drawn.map((q) => q.key));
  return drawn.length ? [...drawn, ...last.filter((q) => !keys.has(q.key))] : last;
}

/**
 * In the window, folds, waste and sheets stand with the corrections of the drawing. A job of `tcad job` has them as rules in
 * job.json: they move over, so that there is one place to change them.
 */
export function rulesToFixes(job: JobFile, had: CutFixes | undefined, pdf: CutFixes["pdf"]): { file: JobFile; fixes: CutFixes | null } {
  type Rules = Partial<Pick<CutExtra, "fold" | "bend" | "waste" | "stock" | "hardware">>;
  const given = (t: Parameters<typeof rulesOf>[0]): Rules => {
    const { fold, bend, waste, stock, hardware } = rulesOf(t);
    return { ...(fold ? { fold } : {}), ...(bend === undefined ? {} : { bend }), ...(waste === undefined ? {} : { waste }), ...(stock ? { stock } : {}), ...(hardware ? { hardware } : {}) };
  };
  /** Each part of the hardware is a rule by itself. */
  const over = (e: Rules, r: Rules) => Object.assign(e, r, e.hardware && r.hardware ? { hardware: { ...e.hardware, ...r.hardware } } : {});
  const rest = <T extends object>(t: T): T => Object.fromEntries(Object.entries(t).filter(([k]) => !([...FOLD_KEYS, "bend", "waste", "sheet", "gap", "margin", "turn", ...HARDWARE_KEYS] as string[]).includes(k))) as T;
  const extras = (had?.extras ?? []).map((e) => ({ ...e }));
  const put = (color: string | undefined, r: Rules) => {
    if (!Object.keys(r).length) return;
    const old = extras.find((e) => e.color?.toLowerCase() === color?.toLowerCase());
    if (old) over(old, r);
    else extras.push({ ...(color === undefined ? {} : { color }), ...r });
  };
  const all = given(job);
  put(undefined, all);
  // A rule of the job goes before what is with the corrections, also for a single color.
  for (const e of extras) if (e.color !== undefined) over(e, all);
  for (const c of job.colors ?? []) put(c.color, given(c));
  const fixes: CutFixes = { ...(had ?? noFixes(pdf)), pdf, ...(extras.length ? { extras } : {}) };
  return { file: { ...rest(job), ...(job.colors ? { colors: job.colors.map(rest) } : {}) }, fixes: isEmpty(fixes) ? null : fixes };
}
