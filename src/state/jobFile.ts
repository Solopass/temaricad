// What a panel job is between two runs, and one run of it: the cut lists of a PDF (panelJob) or holes for its panels (holeJob).
// Nothing here touches the disk. `tcad job` (cli/job.ts) keeps a job in a folder and the app window keeps it in a ZIP, both with
// the same files: job.json with the rules as they were typed and what the last run came to, and corrections.tcad with what was
// corrected by hand. So after an answer the job runs again, and panels keep their numbers.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { execute, lengthArg } from "../api/registry";
import { type JobCuts, colorDrawing, colorFolder, joinCuts, jobCuts } from "../api/jobCuts";
import { Session, newDocument, newId } from "../api/session";
import "../api/commands";
import { bendArg, foldsArg, hardwareArg, stockArg, wasteArg } from "../api/commands/cutList";
import { type CutFixes, FOLD_KEYS, HARDWARE_KEYS, fixesOf, isEmpty, noFixes, samePanel } from "../kernel/cutFixes";
import { parseDocument, serializeDocument } from "../io/nativeJson";
import { isPdf } from "../io/pdfPage";
import { pdfPrint } from "../io/pdfStamp";
import { isImperial } from "../kernel/panels";
import type { TrimTyped } from "../kernel/trim";
import { checkMark } from "../kernel/trimMeasure";
import { APPROVAL_FILE, APPROVAL_MESSAGE, type ApprovalInfo, approvalSet } from "./approvalSet";
import { DETAILS_FILE, type DetailPage } from "./approvalDetails";
import { holeApprovalSet } from "./approvalHoles";
import { type Approval, SIGNED_FILE, wantsSet, withSet } from "./approval";
import { type CutNumber, type CutPage, type CutPiece, hexOf, readCutPage, wordsOf } from "./cutList";
import { type EdgeRule, type HoleJobDone, type HoleJobResult, type HolesRead, holeJob } from "./holeJob";
import type { Place } from "./firstCheck";
import { type CutSheet, type Leftover, leftoversFrom, sheetsText, cutSheetOf, markCut } from "./fullSheets";
import { pdfSource } from "./ontoPdf";
import type { SiteTyped, SpanNumber } from "./siteSizes";
import { type Holding, type Released } from "./openQuestions";
import type { LabelPreset, NumberOf } from "./wallLists";
import { spanPlace } from "./siteFiles";
import { type JobColor, type JobItem, colorsOf, type JobDone, type SameAnswer, type JobResult, type JobRules, MARKED_FILE, QUESTIONS_FILE, SUMMARY_FILE, changesOf, needsAmount, panelJob, recalledIn, rulesFor, wallFiles, wordingOf } from "./panelJob";
import type { OpenPdf } from "./pdfFile";

/** Rules as they are typed, for one color or for the whole job. */
export const RULE_FLAGS = [...FOLD_KEYS, "bend", "waste", "sheet", "gap", "margin", "turn", ...HARDWARE_KEYS, "first", "prefix"] as const;
/** The same for a job that adds holes to panels. */
export const HOLE_FLAGS = ["holes", "holeSize", "from", "leave", "edges", "spacing", "thickness"] as const;
type TypedHoles = Partial<Record<(typeof HOLE_FLAGS)[number], unknown>>;
type Typed = Partial<Record<(typeof RULE_FLAGS)[number], unknown>>;
interface TypedColor extends Typed {
  color: string;
  name?: string;
  scale?: number;
  skip?: string[];
  keep?: string[];
}
/** What job.json holds. People may change all of it but `last`. */
export interface JobFile extends Typed, TypedHoles {
  pdf: string;
  /** An estimate of folded trim, typed in (state/trimJob). It has no PDF, no panels of a sheet and no cutting files. */
  trim?: TrimTyped;
  asked?: string;
  pages?: number[];
  /** Missing or empty: every color of the color key. */
  colors?: TypedColor[];
  /** For colors without a scale of their own. */
  scale?: number;
  /** Also the drawing of the panels and a cutting file for every number. With several colors, each has its own. */
  cuts?: boolean;
  answered?: string[];
  /** Of a job with holes that went on with a new version of its PDF: panels that keep the holes they had, mm from their lower left corner. */
  kept?: HoleJobResult["panels"];
  /** Numbers of panels whose second drawing was said to be the same panel (holes). */
  once?: string[];
  /** What the set to approve says, what was sent and what came back (state/approval). `needed`: panels wait for it. */
  approval?: Approval;
  /** Panels that a person released for cutting, by color. Only `release` changes it. */
  released?: Record<string, Released[]>;
  /** Panels that were cut again (state/recut), and the pieces left over that they were cut from. They change no number and no count. */
  recuts?: { no: number; date: string; panels: { color: string; panel: string; count: number }[]; from?: string[] }[];
  /** Full sheets that are cut already. Their panels are left off the next sheets. */
  cutSheets?: CutSheet[];
  /** Pieces that lie in the shop, "30x60; 24x48 x 3", width as the panel hangs. Released panels are cut from them first. */
  leftovers?: string;
  /** Minimum [short, long] size (mm) for leftover pieces to keep. */
  minLeftover?: [short: number, long: number];
  /** Leftover pieces from a prior job (from `leftoversFrom`) to consume before cutting new full sheets. */
  priorLeftovers?: Leftover[];
  /** Label output format: Avery sheet pages (default) or single 4" x 2" thermal labels. */
  labelPreset?: LabelPreset;
  last?: { print: string; questions: string[]; /** Of the questions whether something is drawn twice: how "the same" is carried out. */ same?: ({ no: number } & SameAnswer)[]; /** How many panels each of them held. */ holds?: number[]; /** What had to be looked at and held panels: settled by its number, like a question. */ looks?: { no: number; text: string; holds: number }[]; numbers: Record<string, CutNumber[]>; result: JobResult; files: string[]; /** Numbers of the lengths to measure on site, as printed. */ spans?: SpanNumber[]; /** Of a job with holes. */ holes?: HoleJobResult; drawing?: string; /** With several colors, a drawing for each, by its name. */ drawings?: Record<string, string>; /** The full sheets that may be cut. */ sheets?: CutSheet[]; /** Portable leftover pieces exported from full sheets for reuse in later jobs. */ leftovers?: Leftover[] };
}

/** `93 1/2x23 1/2` or a list of them, in inches unless they say another unit. */
export function firstArg(v: unknown, name = "first"): [number, number][] {
  return (Array.isArray(v) ? v.map(String) : String(v).split(";")).filter((s) => s.trim()).map((s) => {
    const parts = s.split(/[x×]/i).map((q) => q.trim());
    const unit = /[a-z"″”]+$/i.exec(parts[1] ?? "")?.[0] ?? "in";
    if (parts.length !== 2) throw new Error(`"${name}" must be sizes like 93 1/2 x 23 1/2, with ; between them. "${s.trim()}" is none.`);
    return parts.map((q) => lengthArg(/[a-z"'″”′’]$/i.test(q) ? q : `${q}${unit}`, "mm", name)) as [number, number];
  });
}
const LEFT_HOW = 'Type each leftover piece as width x height, with ; between them, and how many where there are several: "30x60; 24x48 x 3".';
/** Inches unless a size says another unit. Throws where one can't be read. */
export function leftoversArg(typed: string): { w: number; h: number; times: number }[] {
  return typed.split(";").map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^(.*?[x×].*?)(?:\s*[x×]\s*(\d+))?$/i.exec(s);
    if (!m) throw new Error(`${LEFT_HOW} "${s}" is not like that.`);
    let size: [number, number];
    try {
      [size] = firstArg(m[1], "leftovers");
    } catch {
      throw new Error(`${LEFT_HOW} "${s}" is not like that.`);
    }
    const [w, h] = size;
    const times = m[2] === undefined ? 1 : Number(m[2]);
    if (!(w > 0 && h > 0 && times >= 1)) throw new Error(`${LEFT_HOW} "${s}" is not like that.`);
    return { w, h, times };
  });
}
/** Throws where a rule can't be read. */
export function rulesOf(t: Typed): JobRules {
  const a = t as Record<string, unknown>;
  const [fold, stock, hardware] = [foldsArg(a), stockArg(a), hardwareArg(a)];
  return { ...(fold ? { fold } : {}), ...(t.bend === undefined ? {} : { bend: bendArg(t.bend) }), ...(t.waste === undefined ? {} : { waste: wasteArg(t.waste) }), ...(stock ? { stock } : {}), ...(hardware ? { hardware } : {}), ...(t.first === undefined ? {} : { first: firstArg(t.first) }), ...(t.prefix === undefined ? {} : { prefix: String(t.prefix) }) };
}

const EDGE = /^(left|right|top|bottom|sides)\s*=\s*(.+)$/i;
const HOW = '"edges" must be like top=2, bottom=3, with ; before other panels: sides=2; M-12, M-14: bottom=3.';
/** `sides=2, top=2 1/2; M-12, M-14: bottom=3`: for all panels, then for some. Inches unless it says another unit. */
export function edgesArg(v: unknown): EdgeRule[] {
  return (Array.isArray(v) ? v.map(String) : String(v).split(";")).filter((q) => q.trim()).map((q) => {
    const [, marks, rest] = /^(?:([^:=]*):)?(.*)$/s.exec(q.trim())!;
    const edges: EdgeRule["edges"] = {};
    for (const part of rest.split(",").map((s) => s.trim()).filter(Boolean)) {
      const m = EDGE.exec(part);
      if (!m) throw new Error(`${HOW} "${part}" is not.`);
      const mm = holeLength(m[2], "edges");
      for (const e of m[1].toLowerCase() === "sides" ? (["left", "right"] as const) : [m[1].toLowerCase() as "left" | "right" | "top" | "bottom"]) edges[e] = mm;
    }
    if (!Object.keys(edges).length) throw new Error(HOW);
    return { ...(marks?.trim() ? { for: marks.split(",").map((s) => s.trim()).filter(Boolean) } : {}), edges };
  });
}
function holeLength(v: unknown, name: string): number {
  const s = String(v).trim();
  const mm = lengthArg(/[a-z"'″”′’]$/i.test(s) ? s : `${s}in`, "mm", name);
  if (!(mm >= 1 && mm <= 3000)) throw new Error(`"${name}" must be a length above zero, like 2 1/2".`);
  return mm;
}
/** `5/16`, or by the color of the dots: `black=5/16, blue=7/32`. As panels.read takes it, mm. */
export function holeSizes(v: unknown): number | Record<string, number> {
  const parts = String(v).split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 1 && !parts[0].includes("=")) return holeLength(parts[0], "hole-size");
  return Object.fromEntries(parts.map((s) => {
    const [color, size, more] = s.split("=").map((q) => q.trim());
    if (!color || !size || more !== undefined) throw new Error('"hole-size" must be a width like 5/16, or one for each color of the dots, like black=5/16, blue=7/32.');
    return [color.toLowerCase(), /^unknown$/i.test(size) ? 0 : holeLength(size, "hole-size")];
  }));
}
/** Throws where something can't be read. */
export function holeRules(t: TypedHoles) {
  const words = (v: unknown) => (Array.isArray(v) ? v.map(String) : [String(v)]).filter((s) => s.trim());
  const holes = words(t.holes === undefined || t.holes === true || /^\s*all\s*$/i.test(String(t.holes)) ? [] : t.holes);
  return { panels: holes, ...(t.from === undefined ? {} : { from: words(t.from) }), ...(t.leave === undefined ? {} : { leave: words(t.leave) }), ...(t.edges === undefined ? {} : { rules: edgesArg(t.edges) }), ...(t.spacing === undefined ? {} : { spacing: holeLength(t.spacing, "spacing") }), ...(t.thickness === undefined ? {} : { thickness: holeLength(t.thickness, "thickness") }) };
}

export const [JOB_FILE, FIXES_FILE, DRAWING_FILE, CUTS_FILE] = ["job.json", "corrections.tcad", "Drawing.tcad", "Cutting files.zip"];

/** Reads job.json. Throws with what is wrong; `where` names the file. */
export function readJobFile(text: string, where = JOB_FILE): JobFile {
  try {
    const j = JSON.parse(text) as JobFile;
    if (!j || typeof j.pdf !== "string" || (j.colors !== undefined && !(Array.isArray(j.colors) && j.colors.every((c) => c && typeof c.color === "string")))) throw new Error('it needs "pdf", and a "color" for each of its "colors"');
    const t = j.trim;
    const lists = (...all: unknown[]) => all.every((l) => Array.isArray(l) && l.every((q) => q && typeof q === "object"));
    if (t !== undefined && !(t && lists(t.buildings, t.profiles, t.runs, t.soffits ?? []) && t.profiles.every((p) => lists(p.pieces)))) throw new Error('"trim" needs "buildings", "profiles" with their "pieces", and "runs"');
    for (const r of t?.runs ?? []) if (r.at !== undefined) checkMark(r.at, `run "${r.name}"`);
    return j;
  } catch (e) {
    throw new Error(`${where} can't be read: ${(e as Error).message}.`);
  }
}
/** The numbers of hundreds of panels are for the program: each on one line. */
export const jobFileText = (job: JobFile) =>
  `${JSON.stringify(job, null, 1).replace(/\{\s+"key": ([^}]*?)\s+\}/g, (s) => s.replace(/\n\s*/g, " ")).replace(/\[\s+(-?[\d.]+),\s+(-?[\d.]+),\s+([01])\s+\]/g, "[$1, $2, $3]").replace(/\{\s+"no": \d+,\s+"page": [^}]*\}/g, (s) => s.replace(/\n\s*/g, " "))}\n`;

export interface JobInput {
  /** The PDF, open, and its bytes. They are not changed. */
  open: OpenPdf;
  bytes: Uint8Array;
  /** Its name, and what job.json calls it when it lies elsewhere. */
  name: string;
  pdf?: string;
  /** Its whole path, for the drawing with the holes. */
  path?: string | null;
  /** job.json of the last run. */
  old?: JobFile | null;
  /** What is new or different now. */
  set?: Partial<Omit<JobFile, "pdf" | "last" | "answered" | "kept" | "released" | "recuts">>;
  /** Numbers of questions of the last run that have their answer, and of what was to look at and is settled. */
  answered?: number[];
  /** Full sheets of the last run that are cut now, as "1, 2, 4 x 3". */
  alreadyCut?: string;
  /** Numbers of questions of the last run whether something is drawn twice: it is the same, and counts once. */
  same?: number[];
  /** Panels to release for cutting, as typed: "P-1, P-7", "all" or "none". Only a person decides that. */
  release?: string;
  /** What was measured on site, and who takes up the difference, as typed. The corrections keep it. */
  site?: SiteTyped;
  /** Corrections of the panels, from the drawing that keeps them. */
  fixes?: CutFixes;
  /** Numbers that panels have by now, such as those on the drawing. Default: those of the last run. */
  numbers?: (color: string) => CutNumber[];
  /** Panels that changed since the last run: answers about them count no more. */
  reopen?: Place[];
  /** The user's own PDF of attachment details, with its chosen pages drawn (state/approvalDetails). */
  details?: { data: Uint8Array; pages: DetailPage[] };
  /** Where the user's own pages can't be drawn (the AI's tools): the set is not made again, rather than made without them. */
  withoutOwnPages?: boolean;
  /** For the set to approve, as 2026-12-30. Default: today. */
  date?: string;
  /** Pages that were read already. */
  page?: (n: number) => Promise<CutPage>;
  /** Asked now and then. True: the run stops, and the answer is undefined. */
  stop?: () => boolean;
}
interface JobRun {
  /** All but job.json, corrections.tcad and Drawing.tcad. */
  files: { name: string; data: Uint8Array | string }[];
  /** For the next run: `old`, and as text job.json. */
  job: JobFile;
  /** Files of the last run that this one doesn't make. Left where they are, they would be taken for new ones. */
  stale: string[];
  /** What is different from the last run, in lines. Null for the first one. */
  changes: string[] | null;
}
export interface ListRun extends JobRun {
  kind: "list";
  done: JobDone;
  /** The corrections from now on, where this run changed them by what was measured on site. */
  fixes?: CutFixes;
  /** Of a job with `cuts`: Drawing.tcad, and what is in it. */
  drawing?: string;
  cuts?: JobCuts;
}
/** The cutting files of a whole job. */
export interface AllCuts {
  all: JobCuts;
  /** One for each list of the job, in its order. Missing for a list without panels. */
  each: (JobCuts | undefined)[];
  /** Of a job with several colors: their drawings. With one color it is `all.doc`. */
  drawings: { name: string; data: string }[];
  /** The number a panel has in the files, and so on its label. */
  numberOf: NumberOf;
}
export interface HolesRun extends JobRun {
  kind: "holes";
  done: HoleJobDone;
  /** Drawing.tcad: the page with the panels, the new holes and their dimensions. */
  drawing: string;
}

export interface OpenItem {
  no: number;
  /** It asks whether something is drawn twice, and can be answered with "the same". */
  same?: true;
  text: string;
  ask: boolean;
  /** How many panels wait for it. Missing in jobs of older versions. */
  holds?: number;
}
/** What the last run left to settle: its questions, and what somebody has to look at before some panels are free. */
export const openOf = (last: JobFile["last"]): OpenItem[] => [...(last?.questions ?? []).map((text, i) => ({ no: i + 1, text, ask: true, ...(last?.same?.some((q) => q.no === i + 1) ? { same: true as const } : {}), ...(last?.holds ? { holds: last.holds[i] } : {}) })), ...(last?.looks ?? []).map((q) => ({ ...q, ask: false }))];
/** The same, for job.json. */
function leftOpen(items: JobItem[]) {
  const many = (q: Holding) => new Set(q.holds).size;
  const looks = items.filter((q) => !q.ask && !q.approval && q.holds.length).map((q) => ({ no: q.no, text: wordingOf(q), holds: many(q) }));
  const asks = items.filter((q) => q.ask);
  const same = asks.flatMap((q) => (q.same ? [{ no: q.no, ...q.same }] : []));
  return { questions: asks.map(wordingOf), holds: asks.map(many), ...(same.length ? { same } : {}), ...(looks.length ? { looks } : {}) };
}

/** Everything around a second run: the same PDF, rules that changed, and questions that have their answer. */
function begin(i: JobInput) {
  if (isTrimJob(i.old) || i.set?.trim) throw new Error("This job is an estimate of folded trim. It runs with tcad trim, or in the Panel Job window.");
  const print = pdfPrint(i.bytes);
  const { last, answered: had = [], ...was } = i.old ?? ({} as Partial<JobFile>);
  if (last && last.print !== print) throw new Error(`This job is for another PDF, or for an older version of ${i.name}. Make a new job for this one, so that its numbers and files don't mix. To go on with this job and a newer version of its PDF: New Version of the PDF in the window of the saved job, or tcad job with its folder and --pdf new.pdf.`);
  const job: JobFile = { ...was, ...i.set, pdf: i.pdf ?? i.name };
  const open = openOf(last);
  const textOf = (k: number) => open.find((q) => q.no === k)?.text;
  const wrong = i.answered?.find((k) => !textOf(k));
  if (wrong !== undefined) throw new Error(`The last run had no question ${wrong}.${last ? ` It had ${last.questions.length}${last.looks?.length ? `, and no. ${last.looks.map((q) => q.no).join(", ")} to look at` : ""}.` : ""}`);
  const answered = [...new Set([...had, ...(i.answered ?? []).map((k) => textOf(k)!)])].filter((q) => !needsAmount(q));
  // "The same" is kept with the job: as the numbers that count once, or as panels left out in the corrections.
  let fixes = i.fixes;
  for (const k of i.same ?? []) {
    const q = last?.same?.find((s) => s.no === k);
    if (!q) throw new Error(`Question ${k} of the last run doesn't ask whether something is drawn twice, so it can't be answered with "the same".${last?.same?.length ? ` Those that do: ${last.same.map((s) => s.no).join(", ")}.` : ""}`);
    if ("once" in q) job.once = [...new Set([...(job.once ?? []), ...q.once])];
    else {
      const { page: _p, ...pdf } = pdfSource(i.bytes, i.name, i.path ?? null, 1);
      const had = fixes ?? noFixes(pdf);
      fixes = { ...had, panels: [...had.panels.filter((p) => !q.leave.some((k) => samePanel(k, p.panel))), ...q.leave.map((panel) => ({ panel, out: true as const, color: q.color }))] };
    }
  }
  /** Files made by a run, by their names: nothing else in a folder is taken for stale. */
  const stale = (names: string[], kind: RegExp) => (last?.files ?? []).filter((f) => !names.includes(f) && !/[\\/]/.test(f) && ([QUESTIONS_FILE, MARKED_FILE].includes(f) || kind.test(f)));
  if (i.alreadyCut !== undefined) job.cutSheets = markCut(last?.sheets ?? [], job.cutSheets ?? [], i.alreadyCut);
  if (job.leftovers) leftoversArg(job.leftovers);
  return { print, last, job, answered, stale, fixes, read: i.page ?? ((n: number) => readCutPage(i.open, n)) };
}
export const isTrimJob = (job: Pick<JobFile, "trim"> | null | undefined) => job?.trim !== undefined;
export const isHoleJob = (job: Pick<JobFile, "holes"> | null | undefined) => job?.holes !== undefined;

const without = <T extends object, K extends keyof T>(t: T, k: K): Omit<T, K> => { const { [k]: _gone, ...rest } = t; return rest; };

/** The next run of a job, whichever kind it is. */
export const runJob = (i: JobInput): Promise<ListRun | HolesRun | undefined> => (isHoleJob({ ...i.old, ...i.set }) ? runHoleJob(i) : runListJob(i));

/** The panels of a job, counted and with what each waits for. `cut` makes the drawing and cutting files of one color,
 *  `cutAll` those of every color. */
export interface CountedJob {
  done: JobDone;
  cut(l: JobDone["lists"][number]): Promise<JobCuts>;
  cutAll(): Promise<AllCuts>;
  /** The set to send out for approval (state/approvalSet). `numberOf` where cutting files renamed panels. */
  approval(info: ApprovalInfo, date: string, numberOf?: NumberOf): ReturnType<typeof approvalSet>;
}
/** The first half of a run. The job itself stays as it is. */
export async function countJob(i: JobInput, { last, job, answered, read, fixes: kept }: Pick<ReturnType<typeof begin>, "last" | "job" | "answered" | "read" | "fixes"> = begin(i)): Promise<CountedJob | undefined> {
  const colors = (job.colors ?? []).map(({ color, name, scale, skip, keep, ...t }): JobColor => ({ color, ...(name ? { name } : {}), ...(scale ? { scale } : {}), ...(skip ? { skip } : {}), ...(keep ? { keep } : {}), ...rulesOf(t) }));
  const rules = rulesOf(job);
  const total = i.open.pages;
  const wanted = [...new Set(job.pages ?? Array.from({ length: total }, (_, k) => k + 1))].sort((a, b) => a - b);
  const none = wanted.find((k) => k > total);
  if (none) throw new Error(`There is no page ${none}: the PDF has ${total}.`);
  const pages: CutPage[] = [];
  for (const k of wanted) {
    if (i.stop?.()) return undefined;
    pages.push(await read(k));
  }
  const done = await panelJob(pages, i.bytes, { ...rules, pdf: i.name, ...(job.asked ? { asked: job.asked } : {}), colors, ...(job.scale ? { scale: job.scale } : {}), ...(job.once ? { once: job.once } : {}), ...(answered.length ? { answered } : {}), ...(i.reopen ? { reopen: i.reopen } : {}), ...(kept ? { fixes: kept } : {}), numbers: i.numbers ?? ((c) => last?.numbers[c] ?? []), total, ...(job.cuts ? { cuts: true } : {}), ...(job.approval ? { approval: job.approval } : {}), ...(job.released ? { released: job.released } : {}), ...(i.release ? { release: i.release } : {}), ...(last?.spans ? { spans: last.spans } : {}), ...(i.site ? { site: i.site } : {}), ...(job.labelPreset ? { labelPreset: job.labelPreset } : {}), ...(last ? { before: last.result } : {}) }, i.stop);
  if (!done) return undefined;
  const fixes = done.fixes ?? kept;
  /** The highest numbers of sheets and leftover pieces so far: no two of a job have the same. */
  const given = (piece: boolean, sheets: CutSheet[]) => Math.max(0, ...sheets.filter((s) => !!s.piece === piece).map((s) => s.no));
  const cut = (l: JobDone["lists"][number], from?: { sheets: number; pieces: number; cut: CutSheet[] }) => {
    const { page: _p, ...pdf } = pdfSource(i.bytes, i.name, i.path ?? null, 1);
    const spare = job.leftovers ? leftoversArg(job.leftovers) : [];
    const used = rulesFor(rules, colorsOf({ colors }, pages).find((c) => wordsOf(c.color) === l.color)?.of ?? {});
    return jobCuts(l.list, { color: l.color, name: l.name, states: done.states, ...(l.stock ? { together: l.stock.sheets } : {}), ...(job.minLeftover === undefined ? {} : { minLeftover: job.minLeftover }), ...(from ? { ...(from.cut.length ? { cutSheets: from.cut } : {}), sheetsFrom: from.sheets, piecesFrom: from.pieces } : job.cutSheets?.length ? { cutSheets: job.cutSheets, sheetsFrom: given(false, last?.sheets ?? []), piecesFrom: given(true, last?.sheets ?? []) } : {}), ...(spare.length || job.priorLeftovers ? { priorLeftovers: [...(job.priorLeftovers ?? []), ...spare.map((q, k) => ({ ...q, key: `No. ${k + 1} of the leftover pieces you gave`, color: l.name }))] } : {}), ...(i.stop ? { stop: i.stop } : {}), pages, pdf, open: async () => i.open, ...(fixes ? { fixes } : {}), ...(used.fold ? { fold: used.fold } : {}), ...(used.bend === undefined ? {} : { bend: used.bend }), ...(used.waste === undefined ? {} : { waste: used.waste }), ...(used.stock ? { stock: used.stock } : {}), ...(used.hardware ? { hardware: used.hardware } : {}) });
  };
  const cutAll = async (): Promise<AllCuts> => {
    const those = done.lists.filter((l) => l.list.count > 0);
    const numbered = (each: (JobCuts | undefined)[]): NumberOf => {
      const marks = new Map<CutPiece, string>(done.lists.flatMap((l, i) => l.list.pieces.flatMap((p): [CutPiece, string][] => { const mark = each[i]?.numbers.get(p.key); return mark ? [[p, mark]] : []; })));
      return (p) => marks.get(p) ?? p.id;
    };
    if (done.lists.length === 1) {
      const all = await cut(done.lists[0]);
      return { all, each: [all], drawings: [], numberOf: numbered([all]) };
    }
    // Files and drawings are told apart by the names of the colors.
    const names = those.map((l) => colorFolder(l.name).normalize("NFC").toLowerCase());
    const twice = those.find((_, i) => names.indexOf(names[i]) !== i);
    if (twice) throw new Error(`Two colors of this job are called "${twice.name}", so their cutting files can't be told apart. Give one of them another name.`);
    if (job.leftovers?.trim()) throw new Error("Leftover pieces that are typed in don't say their color, and this job has several. Take them out, or load them from a saved job, which knows the color of each.");
    // A sheet or piece that is cut is of one color: it takes no panel of another off the sheets.
    const mine = (name: string) => (job.cutSheets ?? []).filter((s) => (s.color ?? "").trim().toLowerCase() === name.trim().toLowerCase());
    const had = job.cutSheets ?? [];
    const from = { sheets: had.length ? Math.max(given(false, had), given(false, last?.sheets ?? [])) : 0, pieces: had.length ? Math.max(given(true, had), given(true, last?.sheets ?? [])) : 0 };
    const made: { name: string; cuts: JobCuts }[] = [];
    for (const l of those) {
      let c: JobCuts;
      try {
        c = await cut(l, { ...from, cut: mine(l.name) });
      } catch (e) {
        throw new Error(`${l.name}: ${(e as Error).message}`);
      }
      from.sheets = Math.max(from.sheets, ...(c.sheets?.files.map((q) => q.no) ?? []));
      from.pieces = Math.max(from.pieces, given(true, c.sheets?.pieces ?? []));
      made.push({ name: l.name, cuts: c });
    }
    const joined = joinCuts(made);
    const unplaced = had.filter((s) => !those.some((l) => mine(l.name).includes(s)));
    if (unplaced.length) joined.all.check.unshift(`STOP: ${unplaced.map((s) => s.name).join(", ")} ${unplaced.length === 1 ? "is" : "are"} marked as cut, and no color of this job is called as it was then. Its panels are on the new sheets again: do not cut them twice.`);
    const each = done.lists.map((l) => joined.each[those.indexOf(l)]);
    return { all: joined.all, each, drawings: those.map((l, i) => ({ name: colorDrawing(l.name), data: serializeDocument(joined.each[i].doc) })), numberOf: numbered(each) };
  };
  const approval = (info: ApprovalInfo, date: string, numberOf?: NumberOf) => {
    const shown = colorsOf({ colors }, pages);
    return approvalSet({ ...(job.approval?.sets ? { sets: job.approval.sets } : {}), ...(job.approval?.answers ? { answers: job.approval.answers } : {}), pdf: i.name, colors: done.lists.map((l) => ({ name: l.name, list: l.list, paint: hexOf(shown.find((c) => wordsOf(c.color) === l.color)!.color.rgb) })), pages, items: done.items, info, date, ...(i.details ? { own: i.details.pages } : {}), measured: done.site.results.flatMap((r) => (r.span ? [{ page: r.span.page, box: spanPlace(r.span).box }] : [])), ...(numberOf ? { numberOf } : {}) });
  };
  return { done, cut, cutAll, approval };
}
/** Cut lists, marked sheets, sheet layouts and questions. */
export async function runListJob(i: JobInput): Promise<ListRun | undefined> {
  const begun = begin(i);
  const { print, last, job, answered, stale } = begun;
  const counted = await countJob(i, begun);
  if (!counted) return undefined;
  const { done } = counted;
  let made: JobCuts | undefined;
  let every: AllCuts | undefined;
  if (job.cuts) {
    every = await counted.cutAll();
    made = every.all;
    if (i.stop?.()) return undefined;
    if (made.zip) done.files.push({ name: CUTS_FILE, data: made.zip });
    // The label on a panel has the number of the file it was cut from.
    if (made.renamed.length) for (const f of wallFiles(done.lists, done.states, i.name, every.numberOf, job.labelPreset).files) done.files.find((q) => q.name === f.name)!.data = f.data;
    done.summary += cutsText(made, every.drawings.map((d) => d.name));
    done.files.find((f) => f.name === SUMMARY_FILE)!.data = done.summary;
    done.files.push(...every.drawings);
  }
  // With the changes that were made now.
  let approval = done.approval?.record ?? job.approval;
  const cantDraw = i.withoutOwnPages && !i.details && !!job.approval?.info?.own;
  if (cantDraw && wantsSet(job.approval)) {
    done.summary += `\nNo approval set was made: it takes the pages of "${job.approval!.info!.own!.name}". Make it in the Panel Job window or with tcad job.\n`;
    done.files.find((f) => f.name === SUMMARY_FILE)!.data = done.summary;
  }
  if (!cantDraw && wantsSet(job.approval)) {
    const set = counted.approval(job.approval!.info ?? {}, i.date ?? new Date().toLocaleDateString("en-CA"), made?.renamed.length ? every!.numberOf : undefined);
    done.files.push({ name: APPROVAL_FILE, data: set.pdf }, { name: APPROVAL_MESSAGE, data: set.message });
    if (job.approval!.info?.own && i.details) done.files.push({ name: DETAILS_FILE, data: i.details.data });
    approval = withSet(approval, set.record);
  }
  const several = !!every?.drawings.length;
  const drawing = made && !several ? serializeDocument(made.doc) : undefined;
  const drawings = several ? Object.fromEntries(every!.drawings.map((d) => [d.name, pdfPrint(strToU8(d.data))])) : undefined;
  const names = done.files.map((f) => f.name);
  // A number that no panel has any more stays in there, so that no other size gets it. Lists with it may be out.
  const numbers = { ...last?.numbers, ...Object.fromEntries(done.lists.map((l) => [l.color, [...(last?.numbers[l.color] ?? []).filter((q) => !l.numbers.some((k) => k.id === q.id)), ...l.numbers]])) };
  return {
    kind: "list",
    done,
    ...(done.fixes ?? (i.same?.length ? begun.fixes : undefined) ? { fixes: done.fixes ?? begun.fixes } : {}),
    ...(made ? { cuts: made, ...(drawing ? { drawing } : {}) } : {}),
    files: done.files,
    job: { ...without(job, "released"), ...(approval ? { approval } : {}), ...(answered.length ? { answered } : {}), ...(Object.keys(done.released).length ? { released: done.released } : {}), last: { print, ...leftOpen(done.items), numbers, result: done.result, files: names, ...(done.spans.length ? { spans: done.spans } : {}), ...(drawing ? { drawing: pdfPrint(strToU8(drawing)) } : {}), ...(drawings ? { drawings } : {}), ...(made?.sheets ? { sheets: [...made.sheets.files.filter((f) => !f.held && !f.unreleased).map(cutSheetOf), ...made.sheets.pieces], leftovers: leftoversFrom(made.sheets) } : {}) } },
    stale: stale(names, /^Cutting files\.zip$| (?:cut list|marked up|open questions|sheet layouts|labels)(?: \d+)?\.(?:xlsx|pdf)$|^Lists per wall\.pdf$|^What to measure (?:on site|marked)\.pdf$|^Drawing - .*\.tcad$|^Approval (?:set\.pdf|message\.txt)$/),
    changes: last ? [...(done.approval?.stops ?? []).map((l) => `STOP. ${l}`), ...recalledIn(done).map((l) => `STOP, a released panel has changed. ${l}`), ...changesOf(last.result, done.result, done.lists[0].list.units)] : null,
  };
}

/** What the page to read first says about the drawing and the cutting files. */
function cutsText(c: JobCuts, drawings: string[]): string {
  const few = (all: string[]) => (all.length > 30 ? `${all.slice(0, 30).join(", ")} and ${all.length - 30} more` : all.join(", "));
  return `\n${[
    "DRAWING AND CUTTING FILES",
    drawings.length ? `  ${drawings.join(", ")}: ${c.panels} panels at true size, a drawing for each color with the numbers of its list.` : `  ${DRAWING_FILE}: ${c.panels} panels at true size, with the numbers of the list.`,
    c.zip ? `  ${CUTS_FILE}: ${c.files} files for ${c.inFiles} of ${c.panels} panels, ${drawings.length ? "in a folder for each color, and in it one" : "in a folder"} for each state: what waits for an answer is apart from the rest.` : "  There are no cutting files.",
    ...(c.sheets ? sheetsText(c.sheets).map((l) => `  ${l}`) : []),
    ...(c.sheets?.files.length ? ["  Cut by the files of the full sheets or by those of the single panels, never by both."] : []),
    ...c.left.map((l) => `  No file for ${few(l.panels)}: ${l.why}`),
    ...(c.renamed.length ? [`  Panels with one number that are not cut alike have numbers of their own there, on the labels and on the lists per wall: ${few(c.renamed.map((r) => `${r.from} is ${r.to}`))}.`] : []),
    ...c.check.map((q) => `  ${q}`),
  ].join("\n")}\n`;
}

/** Adds a line to the page to read first. */
function note(done: HoleJobDone, line: string) {
  done.summary += `\n${line}\n`;
  done.files.find((f) => f.name === SUMMARY_FILE)!.data = done.summary;
}

/** A page with its panels and holes as a drawing of its own, for holeJob and to look at. */
export async function holesOnPage(i: Pick<JobInput, "open" | "bytes" | "name" | "path">, page: number, holes?: number | Record<string, number>): Promise<{ s: Session; read: HolesRead; panels: number; units: "in" | "mm" }> {
  const s = new Session(newDocument());
  const { sheet, scales } = await i.open.sheet(page);
  const { image, paper, lines } = await i.open.read(page);
  const r = execute(s, "panels.read", { sheet, scales, ...(holes === undefined ? {} : { holes }), picture: { image, paper, ...(lines ? { lines } : {}), pdf: pdfSource(i.bytes, i.name, i.path ?? null, page) } });
  if (!r.ok) throw new Error(r.error.message);
  const d = r.data as { holes: HolesRead["kinds"]; panels: { id: string; says?: string }[]; doubts: { type: string; message: string }[] };
  return { s, units: isImperial(s.doc.units) ? "in" : "mm", panels: d.panels.length, read: { kinds: d.holes, none: Object.fromEntries(d.panels.flatMap((p) => (p.says ? [[p.id, p.says]] : []))), doubts: d.doubts.map((q) => ({ type: q.type, text: q.message })) } };
}

/** Panels of one page get their holes. */
export async function runHoleJob(i: JobInput): Promise<HolesRun | undefined> {
  const { print, last, job, answered, stale, read } = begin(i);
  if (i.site) throw new Error("Sizes measured on site are for a cut list. The panels of a job with holes have their sizes on the sheet: ask for a changed one.");
  if (i.release) throw new Error("A job with holes can't release panels yet: an engineer has to agree before anyone drills.");
  if (job.colors?.length) throw new Error("Holes and a cut list by color are two jobs. Make each a job of its own.");
  const total = i.open.pages;
  if (total > 1 && job.pages?.length !== 1) throw new Error(`The PDF has ${total} pages. Say on which one the panels get holes, with pages.`);
  const page = job.pages?.[0] ?? 1;
  if (page > total) throw new Error(`There is no page ${page}: the PDF has ${total}.`);
  const rules = holeRules(job);
  const on = await holesOnPage(i, page, job.holeSize === undefined ? undefined : holeSizes(job.holeSize));
  if (i.stop?.()) return undefined;
  const cut = await read(page);
  if (i.stop?.()) return undefined;
  // A new rule about the pattern is for the kept ones as well.
  const pattern = (r: ReturnType<typeof holeRules>) => {
    // The same rule can be typed in other units or another order.
    const row = (e: EdgeRule["edges"]) => (["left", "right", "top", "bottom"] as const).map((k) => e[k]?.toFixed(1) ?? "").join();
    const all = r.rules?.filter((q) => !q.for).map((q) => q.edges) ?? [];
    return JSON.stringify([r.from?.join().replace(/\s/g, ""), row(Object.assign({}, ...all)), ...(r.rules ?? []).flatMap((q) => (q.for ? [[q.for.join().replace(/\s/g, ""), row(q.edges)]] : [])), r.spacing?.toFixed(1)]);
  };
  const kept = job.kept && pattern(rules) === pattern(holeRules(i.old ?? {})) ? job.kept : undefined;
  if (!kept) delete job.kept;
  const hw = rulesOf(job).hardware;
  const done = holeJob(on.s, cut, i.bytes, on.read, { pdf: i.name, ...rules, ...(hw && Object.keys(hw).length ? { hardware: hw } : {}), ...(job.asked ? { asked: job.asked } : {}), ...(job.once ? { once: job.once } : {}), ...(answered.length ? { answered } : {}), ...(i.reopen ? { reopen: i.reopen } : {}), ...(kept ? { kept } : {}), ...(last?.holes ? { before: last.holes } : {}), ...(job.approval ? { approval: job.approval } : {}) }, newId);
  // With the changes that were made now.
  let approval = done.approval?.record ?? job.approval;
  const cantDraw = i.withoutOwnPages && !i.details && !!job.approval?.info?.own;
  if (cantDraw && wantsSet(job.approval)) note(done, `No approval set was made: it takes the pages of "${job.approval!.info!.own!.name}". Make it in the window of the hole job or with tcad job.`);
  if (!cantDraw && wantsSet(job.approval)) {
    const set = holeApprovalSet({ pdf: i.name, sheet: done.sheet, page: cut, units: on.units, items: done.items, info: job.approval!.info ?? {}, date: i.date ?? new Date().toLocaleDateString("en-CA"), ...(job.approval!.sets ? { sets: job.approval!.sets } : {}), ...(job.approval!.answers ? { answers: job.approval!.answers } : {}), ...(i.details ? { own: i.details.pages } : {}) });
    done.files.push({ name: APPROVAL_FILE, data: set.pdf }, { name: APPROVAL_MESSAGE, data: set.message });
    if (job.approval!.info?.own && i.details) done.files.push({ name: DETAILS_FILE, data: i.details.data });
    approval = withSet(approval, set.record);
  }
  const drawing = serializeDocument(done.doc);
  const names = done.files.map((f) => f.name);
  return {
    kind: "holes",
    done,
    drawing,
    files: done.files,
    job: { ...job, ...(approval ? { approval } : {}), ...(answered.length ? { answered } : {}), last: { print, ...leftOpen(done.items), numbers: {}, result: { colors: [] }, files: names, holes: done.result, drawing: pdfPrint(strToU8(drawing)) } },
    stale: stale(names, /^Cutting files\.zip$| with holes\.pdf$|^Approval (?:set\.pdf|message\.txt)$/),
    changes: done.changes && [...(done.approval?.stops ?? []).map((l) => `STOP. ${l}`), ...done.changes],
  };
}

/** A whole job as one file: everything a run made, the PDF, and what the next run needs. Unpacked it is the folder of `tcad job`. */
export function jobZip(run: ListRun | HolesRun, pdf: { name: string; bytes: Uint8Array }, fixes?: CutFixes): Uint8Array {
  const text = (v: Uint8Array | string) => (typeof v === "string" ? strToU8(v) : v);
  const own: [string, Uint8Array][] = run.files.map((f) => [f.name, text(f.data)]);
  if (run.drawing) own.push([DRAWING_FILE, strToU8(run.drawing)]);
  const kept = run.kind === "list" ? (run.fixes ?? fixes) : undefined;
  if (run.kind === "list") own.push([FIXES_FILE, strToU8(serializeDocument({ ...newDocument(), ...(kept && !isEmpty(kept) ? { cutFixes: [kept] } : {}) }))]);
  // A PDF is packed already.
  return zipSync({ ...Object.fromEntries(own), [JOB_FILE]: strToU8(jobFileText({ ...run.job, pdf: pdf.name })), [pdf.name]: [pdf.bytes, { level: 0 }] });
}
export interface SavedJob {
  job: JobFile;
  /** Null when only its name is known: a folder of `tcad job` can have its PDF somewhere else. */
  pdf: { name: string; bytes: Uint8Array } | null;
  fixes?: CutFixes;
  /** Cutting files.zip and Drawing.tcad as they were made or changed since. */
  cutting?: Uint8Array;
  drawing?: Uint8Array;
  /** The same for a job with several colors, by name. */
  drawings?: Record<string, Uint8Array>;
  /** Signed copies of approval sets. */
  signed?: { name: string; data: Uint8Array }[];
  /** The user's own PDF of attachment details. */
  details?: Uint8Array;
}
/** Reads what jobZip made, or a folder of `tcad job` that somebody packed. Throws with what is wrong. */
export function readJobZip(zip: Uint8Array, name: string): SavedJob {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip);
  } catch {
    throw new Error(`"${name}" can't be read. A saved job is a ZIP that Save Whole Job made.`);
  }
  return readJobFiles(files, name);
}
/** The same for its files by their paths: Safari on a Mac unpacks a ZIP by itself, and then the job is a folder. */
export function readJobFiles(packed: Record<string, Uint8Array>, name: string): SavedJob {
  // A Mac can write the accents of a file name in another way than the job does.
  const files = Object.fromEntries(Object.entries(packed).map(([k, v]) => [k.normalize("NFC"), v]));
  const at = Object.keys(files).filter((f) => f === JOB_FILE || f.endsWith(`/${JOB_FILE}`)).sort((a, b) => a.length - b.length)[0];
  if (!at) throw new Error(`"${name}" has no ${JOB_FILE} in it, so it can't go on from there. Jobs saved by older versions of TemariCad don't have it: start with the PDF again.`);
  const folder = at.slice(0, -JOB_FILE.length);
  const job = readJobFile(strFromU8(files[at]), `${JOB_FILE} in "${name}"`);
  const called = job.pdf.split(/[\\/]/).pop()!;
  const bytes = called ? files[(folder + called).normalize("NFC")] : undefined;
  if (bytes && !isPdf(bytes)) throw new Error(`"${called}" in "${name}" is not a PDF.`);
  if (bytes && job.last && pdfPrint(bytes) !== job.last.print) throw new Error(`"${called}" in "${name}" is not the PDF that this job was made from.`);
  if (bytes && job.trim?.print && pdfPrint(bytes) !== job.trim.print) throw new Error(`"${called}" in "${name}" is not the PDF that its runs were measured on.`);
  const kept = files[folder + FIXES_FILE];
  let fixes: CutFixes | undefined;
  if (kept && bytes) {
    try {
      fixes = fixesOf(parseDocument(strFromU8(kept)).doc.cutFixes, { bytes: bytes.length, print: pdfPrint(bytes) });
    } catch (e) {
      throw new Error(`${FIXES_FILE} in "${name}" can't be read: ${(e as Error).message}.`);
    }
  }
  const [cutting, drawing, details] = [files[folder + CUTS_FILE], files[folder + DRAWING_FILE], files[folder + DETAILS_FILE]];
  const drawings = Object.fromEntries(Object.entries(files).flatMap(([k, data]) => (k.startsWith(folder) && /^Drawing - [^/]*\.tcad$/.test(k.slice(folder.length)) ? [[k.slice(folder.length), data]] : [])));
  const signed = Object.entries(files).flatMap(([k, data]) => (k.startsWith(folder) && SIGNED_FILE.test(k.slice(folder.length)) ? [{ name: k.slice(folder.length), data }] : []));
  return { job, pdf: bytes ? { name: called, bytes } : null, ...(signed.length ? { signed } : {}), ...(fixes ? { fixes } : {}), ...(cutting ? { cutting } : {}), ...(drawing ? { drawing } : {}), ...(Object.keys(drawings).length ? { drawings } : {}), ...(details ? { details } : {}) };
}
