// The AI's tool for an estimate of folded trim: it types in what it read from the drawings, and the program counts and writes
// the folder. The amounts of the shop (folds, sheets) have to stand in the user's words, like in the other jobs.
import { strToU8 } from "fflate";
import { pdfPrint } from "../io/pdfStamp";
import { ENDS, SIDES_OF_SOFFIT, type TrimTyped } from "../kernel/trim";
import { stockOf } from "../state/cutStock";
import { JOB_FILE, type JobFile, isTrimJob, jobFileText } from "../state/jobFile";
import { SUMMARY_FILE, wordingOf } from "../state/panelJob";
import { type TrimJobFile, estimate, listsOf, numbersText, sheetPlan, sheetsOf, trimFiles, trimQuestions } from "../state/trimJob";
import { type Args, type Handler, fail, obj, onlyKeys } from "./common";
import { bytesOf, short } from "./cutTools";
import { toBase64 } from "./fileTools";
import { beforeOf, wordsOf } from "./jobTools";

const listOf = <T,>(v: unknown, allowed: readonly T[], what: string): T[] => (Array.isArray(v) && v.every((x) => (allowed as readonly unknown[]).includes(x)) ? (v as T[]) : fail(`'${what}' is a list of ${allowed.map((q) => JSON.stringify(q)).join(", ")}`));
const LISTS = ["buildings", "profiles", "runs", "soffits"] as const;
const RULES = ["fold", "left", "right", "top", "bottom", "sheet", "gap", "margin", "turn"] as const;

const rows = (v: unknown, what: string): Record<string, unknown>[] => (Array.isArray(v) && v.length <= 500 ? v.map((x, i) => obj(x, `${what}[${i}]`)) : fail(`'${what}' must be a list`));
const words = (x: Record<string, unknown>, key: string, what: string, needed = true): string | undefined => {
  const v = x[key];
  if (v === undefined && !needed) return undefined;
  if (typeof v !== "string" || (needed && !v.trim()) || v.length > 300) return fail(`${what} needs '${key}' as text`);
  return v.trim();
};

/** What the AI gave, over what the folder had. */
function merged(a: Args, old: JobFile | null): TrimTyped {
  const had = old?.trim;
  const t: TrimTyped = had ? { ...had } : { buildings: [], profiles: [], runs: [] };
  for (const key of ["name", "joint", "longest"] as const) if (a[key] !== undefined) t[key] = words(a as Record<string, unknown>, key, "The job", false);
  if (a.units !== undefined) t.units = a.units === "mm" || a.units === "in" ? a.units : fail("'units' must be in or mm");
  if (a.buildings !== undefined) t.buildings = rows(a.buildings, "buildings").map((b, i) => ({ name: words(b, "name", `buildings[${i}]`)!, ...(b.prefix === undefined ? {} : { prefix: words(b, "prefix", `buildings[${i}]`, false) }), ...(b.round === undefined ? {} : { round: words(b, "round", `buildings[${i}]`, false) }) }));
  if (a.profiles !== undefined) {
    t.profiles = rows(a.profiles, "profiles").map((p, i) => {
      const at = `profiles[${i}]`;
      return {
        name: words(p, "name", at)!,
        ...(p.height === undefined ? {} : { height: words(p, "height", at, false) }),
        pieces: rows(p.pieces, `${at}.pieces`).map((q, j) => ({ face: words(q, "face", `${at}.pieces[${j}]`)!, ...Object.fromEntries(["name", "back", "deep"].flatMap((k) => (q[k] === undefined ? [] : [[k, words(q, k, `${at}.pieces[${j}]`, false)]]))) })),
        ...(p.between === undefined ? {} : { between: listOf(p.between, ["joint", "open", ""] as const, `${at}.between`) }),
        ...(p.below === undefined ? {} : { below: p.below === "soffit" || p.below === "free" ? p.below : fail(`${at}.below is free or soffit`) }),
      };
    });
  }
  if (a.runs !== undefined) {
    t.runs = rows(a.runs, "runs").map((r, i) => {
      const at = `runs[${i}]`;
      const ends = r.ends === undefined ? undefined : listOf(r.ends, [...ENDS, ""] as const, `${at}.ends`);
      const run = { building: words(r, "building", at)!, name: words(r, "name", at)!, ref: words(r, "ref", at)!, profile: words(r, "profile", at)!, length: words(r, "length", at)!, ...(ends ? { ends } : {}), ...(r.pieces === undefined ? {} : { pieces: words(r, "pieces", at, false) }), ...(r.times === undefined ? {} : { times: r.times as number }) };
      // Measured by a person in the window: kept while the run is the same.
      const old_ = had?.runs.find((q) => q.building === run.building && q.name === run.name && q.length === run.length);
      return old_?.at ? { ...run, at: old_.at } : run;
    });
  }
  if (a.soffits !== undefined) {
    t.soffits = rows(a.soffits, "soffits").map((s, i) => {
      const at = `soffits[${i}]`;
      return { building: words(s, "building", at)!, name: words(s, "name", at)!, across: words(s, "across", at)!, deep: words(s, "deep", at)!, ...(s.joined === undefined ? {} : { joined: listOf(s.joined, SIDES_OF_SOFFIT, `${at}.joined`) }), ...(s.times === undefined ? {} : { times: s.times as number }) };
    });
  }
  if (a.unread !== undefined) t.unread = Array.isArray(a.unread) && a.unread.every((s) => typeof s === "string" && s.length <= 300) ? (a.unread as string[]) : fail("'unread' must be a list of short texts");
  if (!t.buildings.length || !t.profiles.length || (!t.runs.length && !t.soffits?.length)) fail("Give buildings, profiles and runs (or soffits).");
  return t;
}

export const TRIM_HANDLERS: Record<string, Handler> = {
  async run_trim_job(a) {
    onlyKeys(a, ["path", "asked", "name", "units", "joint", "longest", ...LISTS, "unread", ...RULES, "folder", "answered", "_file", "_full", "_stamp", "_job"], "run_trim_job");
    const bytes = a._file === undefined ? undefined : bytesOf(a);
    const was = beforeOf(a, bytes ?? new Uint8Array());
    const old = was.job;
    if (old && !isTrimJob(old)) fail(`The folder "${String(a.folder)}" has another kind of job. Leave folder out, or give a new name.`);
    const { asked, size, pair } = wordsOf(a, old);
    const trim = merged(a, old);
    if (bytes && trim.runs.some((r) => r.at) && trim.print && trim.print !== pdfPrint(bytes)) fail("The runs of this job were measured on another PDF. Use that one, or a new folder.");
    if (bytes) trim.print = pdfPrint(bytes);
    const rules: Record<string, unknown> = {};
    for (const k of RULES) {
      if (a[k] === undefined) continue;
      if (k === "turn") rules[k] = typeof a[k] === "boolean" ? a[k] : fail("'turn' must be true or false");
      else if (k === "sheet") rules[k] = pair(k, a[k]);
      else rules[k] = k === "margin" && /^0+$/.test(String(a[k]).replace(/\s*(in|mm|")$/, "")) ? "0in" : size(k, a[k]);
    }
    const job: TrimJobFile = { ...(old ?? {}), ...rules, pdf: bytes ? was.pdf : (old?.pdf ?? ""), asked, trim } as TrimJobFile;
    let e = estimate(job);
    const plan = sheetPlan(job, e);
    const sheets = e.rules.stock ? sheetsOf(plan, listsOf(plan).map(stockOf), e.result.buildings.length) : null;
    // A question that has its answer is not asked again.
    const numbers = a.answered === undefined ? [] : Array.isArray(a.answered) ? (a.answered as number[]) : fail("'answered' must be a list of numbers");
    if (numbers.length) {
      const items = trimQuestions(job, e, sheets);
      const said = numbers.map((no) => items.find((q) => q.no === no) ?? fail(`There is no question ${no}.`));
      job.answered = [...new Set([...(job.answered ?? []), ...said.map(wordingOf)])];
      e = estimate(job);
    }
    let run;
    try {
      run = trimFiles(job, e, sheets, bytes);
    } catch (x) {
      return fail((x as Error).message);
    }
    const files = run.files.map((f) => ({ name: f.name, base64: toBase64(typeof f.data === "string" ? strToU8(f.data) : f.data) }));
    files.push({ name: JOB_FILE, base64: toBase64(strToU8(jobFileText(run.job))) });
    const ticked = new Set(job.answered ?? []);
    const open = run.items.filter((q) => !ticked.has(wordingOf(q)));
    return {
      status: "AN ESTIMATE from lengths that were read, not measured on site.",
      folder: String(a.folder),
      readFirst: SUMMARY_FILE,
      files: files.map((f) => f.name).filter((f) => f !== JOB_FILE),
      numbers: numbersText(e, sheets).split("\n"),
      questions: short(open.filter((q) => q.ask).map((q) => `${q.no}. ${q.text}`), 20),
      lookAt: short(open.filter((q) => !q.ask).map((q) => q.text), 10),
      tellUser: "Give the numbers of each building, then the questions in plain words, and say for each run where you read its length, and what you could not read. Say that it is an estimate: every run has to be measured on site before anything is cut.",
      next: `After an answer from the user call run_trim_job again with folder ${JSON.stringify(String(a.folder))}, their words in asked, only what changes, and the numbers of the answered questions in answered.`,
      __files: files,
    };
  },
};
