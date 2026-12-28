// Going on with a whole job in the app window: the ZIP that Save Whole Job made is opened, and the window of its kind takes it.
import { openFile } from "../io/platform";
import { type CutExtra, type CutFixes, FOLD_KEYS, isEmpty, noFixes } from "../kernel/cutFixes";
import type { CutNumber } from "./cutList";
import { type JobFile, type SavedJob, isHoleJob, openOf, readJobZip, rulesOf } from "./jobFile";
import { postNotice } from "./notices";

const command = (detail: string) => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail }));
export interface OpenedJob extends SavedJob {
  /** Of the ZIP. */
  name: string;
}
let waiting: OpenedJob | null = null;
/** The job that a window was opened for. It is given once. */
export function takeJob(): OpenedJob | null {
  const job = waiting;
  waiting = null;
  return job;
}
export function showJob(job: OpenedJob) {
  waiting = job;
  command(isHoleJob(job.job) ? "holeJob.open" : "cutList.open");
}
export const openHoleJob = () => command("holeJob.open");
/** Asks for the ZIP, then opens its window. */
export async function openSavedJob(): Promise<void> {
  try {
    const f = await openFile([{ name: "Saved job", extensions: ["zip"] }]);
    if (f) showJob({ name: f.name, ...readJobZip(new Uint8Array(f.bytes), f.name) });
  } catch (e) {
    postNotice((e as Error).message, "error");
  }
}

/** A job that a window has open, and which of its questions have their answer. */
export interface JobInHand {
  file: JobFile;
  ticked: string[];
  /** Panels to release with the next run, as typed. */
  release: string;
  /** Of the last run in this window. */
  changes: string[] | null;
  message: string;
}
export const inHand = (file: JobFile, changes: string[] | null = null, message = ""): JobInHand => ({ file, ticked: file.answered ?? [], release: "", changes, message });
/** What the next run is told about the last one. */
export function goingOn(j: JobInHand): { old: JobFile; answered: number[]; release?: string } {
  const { answered = [], ...file } = j.file;
  const still = answered.filter((q) => j.ticked.includes(q));
  return { old: { ...file, ...(still.length ? { answered: still } : {}) }, answered: openOf(file.last).flatMap((q) => (j.ticked.includes(q.text) ? [q.no] : [])), ...(j.release.trim() ? { release: j.release } : {}) };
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
  type Rules = Partial<Pick<CutExtra, "fold" | "bend" | "waste" | "stock">>;
  const given = (t: Parameters<typeof rulesOf>[0]): Rules => {
    const { fold, bend, waste, stock } = rulesOf(t);
    return { ...(fold ? { fold } : {}), ...(bend === undefined ? {} : { bend }), ...(waste === undefined ? {} : { waste }), ...(stock ? { stock } : {}) };
  };
  const rest = <T extends object>(t: T): T => Object.fromEntries(Object.entries(t).filter(([k]) => !([...FOLD_KEYS, "bend", "waste", "sheet", "gap", "margin", "turn"] as string[]).includes(k))) as T;
  const extras = (had?.extras ?? []).map((e) => ({ ...e }));
  const put = (color: string | undefined, r: Rules) => {
    if (!Object.keys(r).length) return;
    const old = extras.find((e) => e.color?.toLowerCase() === color?.toLowerCase());
    if (old) Object.assign(old, r);
    else extras.push({ ...(color === undefined ? {} : { color }), ...r });
  };
  const all = given(job);
  put(undefined, all);
  // A rule of the job goes before what is with the corrections, also for a single color.
  for (const e of extras) if (e.color !== undefined) Object.assign(e, all);
  for (const c of job.colors ?? []) put(c.color, given(c));
  const fixes: CutFixes = { ...(had ?? noFixes(pdf)), pdf, ...(extras.length ? { extras } : {}) };
  return { file: { ...rest(job), ...(job.colors ? { colors: job.colors.map(rest) } : {}) }, fixes: isEmpty(fixes) ? null : fixes };
}
