// An estimate of folded trim as a job: what is asked about what nobody said, how many full sheets it takes, and its files.
// kernel/trim counts the panels. Nothing here touches the disk: `tcad trim` and the Panel Job window write what this makes.
import { strToU8, zipSync } from "fflate";
import { writeXlsx, type Cell, type Sheet } from "../io/xlsx";
import { lengthText } from "../kernel/readPanels";
import { addTotals, computeTrim, fitsSheet, trimLength, type TrimResult, type TrimRules, type TrimTotals, type TrimTyped, type TrimSize } from "../kernel/trim";
import { trimOf } from "../kernel/cutFixes";
import { measured, measuredText } from "../kernel/trimMeasure";
import { isPdf } from "../io/pdfPage";
import { MARKED_RUNS_FILE, markedRunsPdf, scaleName } from "./trimMarks";
import { sizePaint, CUT_WARNING } from "./cutListFiles";
import { sheetText, usedOf, usualGap, type StockCount, type StockList } from "./cutStock";
import { layoutPdf, type DrawnSheet } from "./cutStockFiles";
import { JOB_FILE, jobFileText, rulesOf, type JobFile } from "./jobFile";
import type { StepId } from "./jobSteps";
import { QUESTIONS_FILE, SUMMARY_FILE, questionsOf, wordingOf, type JobItem } from "./panelJob";

export const LAYOUTS_FILE = "Sheet layouts.pdf";
export const MEASURE_FIRST = "This is an estimate from the lengths that were typed in. Measure every run on site before anything is cut.";

export type TrimJobFile = JobFile & { trim: TrimTyped };
export type TrimItem = JobItem & { /** Where an answer is typed in. */ step?: StepId };

/** Folds and sheets as the job says them. Throws where one can't be read. */
export function trimRules(job: TrimJobFile): TrimRules {
  // Room for the cutter and the like mean nothing without a sheet, and are kept until there is one.
  const typed = job.sheet === undefined ? { ...job, gap: undefined, margin: undefined, turn: undefined } : job;
  const { fold, stock } = rulesOf(typed);
  return { ...(fold ? { fold } : {}), ...(stock ? { stock } : {}) };
}
export interface Estimate {
  rules: TrimRules;
  result: TrimResult;
  total: TrimTotals;
  /** No longest panel was given, and some run is split by it. */
  longestAssumed: boolean;
}
export function estimate(job: TrimJobFile): Estimate {
  const rules = trimRules(job);
  const result = computeTrim(job.trim, rules);
  const longestAssumed = !job.trim.longest?.trim() && job.trim.runs.some((r) => r.length.trim() && !r.pieces?.trim());
  return { rules, result, total: addTotals(result.buildings.map((b) => b.totals)), longestAssumed };
}

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const figure = (v: number) => (+v.toFixed(2)).toLocaleString("en-US");
const unitsOf = (r: TrimResult) => (r.units === "in" ? { len: "ft", area: "sq ft" } : { len: "m", area: "m²" });

/** The sizes of some buildings as a cut list, as far as sheets are counted from one. */
function stockList(e: Estimate, sizes: TrimSize[]): StockList {
  return {
    units: e.result.units,
    sizes: sizes.map((s) => ({ id: s.id, cutWidth: s.cutLength, cutHeight: s.cutWidth, count: s.count, unsure: 0 })),
    count: sizes.reduce((k, s) => k + s.count, 0),
    fold: e.rules.fold ?? null,
    waste: null,
    stock: e.rules.stock ?? null,
  };
}
export interface SheetPlan {
  /** One for each building, then all together when there are several. */
  lists: StockList[];
  /** With no longest panel given: the same with two lengths on a sheet, to say what that would take. */
  other?: { longest: number; list: StockList };
}
export function sheetPlan(job: TrimJobFile, e: Estimate): SheetPlan {
  const { buildings } = e.result;
  if (!e.rules.stock) return { lists: [] };
  const all = buildings.flatMap((b) => b.sizes);
  const lists = [...buildings.map((b) => stockList(e, b.sizes)), ...(buildings.length > 1 ? [stockList(e, all)] : [])];
  const two = e.longestAssumed ? fitsSheet(e.rules, e.result.units, 2) : null;
  if (!two) return { lists };
  const shorter = computeTrim(job.trim, e.rules, two);
  return { lists, ...(shorter.problems.length ? {} : { other: { longest: two, list: stockList(e, shorter.buildings.flatMap((b) => b.sizes)) } }) };
}
export interface TrimSheets {
  /** One for each building, in their order. */
  each: StockCount[];
  /** All buildings nested together. With one building it is that one. */
  all: StockCount | null;
  other?: { longest: number; sheets: number };
}
/** `counts` as sheetPlan lists them, and last the other one. */
export function sheetsOf(plan: SheetPlan, counts: (StockCount | null)[], buildings: number): TrimSheets {
  const got = counts.slice(0, plan.lists.length).flatMap((c) => c ?? []);
  const other = plan.other && counts[plan.lists.length];
  return { each: got.slice(0, buildings), all: got.at(-1) ?? null, ...(other ? { other: { longest: plan.other!.longest, sheets: other.sheets } } : {}) };
}
export const listsOf = (plan: SheetPlan) => [...plan.lists, ...(plan.other ? [plan.other.list] : [])];

/** What is missing or to be looked at. `ticked` answers are not taken out here. */
export function trimQuestions(job: TrimJobFile, e: Estimate, sheets: TrimSheets | null): TrimItem[] {
  const t = job.trim;
  const { result, total } = e;
  const say = (mm: number) => lengthText(mm, result.units);
  const u = unitsOf(result);
  const asks: [string, StepId?][] = [];
  const looks: string[] = [MEASURE_FIRST];
  const fold = e.rules.fold;
  if (job.fold === undefined && !fold) asks.push(["Do the panel edges fold back? If so, how much do I add on each side? Until then the cut size is only what is seen.", "sheets"]);
  else if (fold && (fold.left || fold.right || fold.top || fold.bottom)) asks.push([`If the drawings show short return legs: do those count as the folded edge? I cut each panel as what is seen plus the fold on each side (${[...new Set([fold.left, fold.right, fold.top, fold.bottom])].map(say).join(" / ")}).`]);
  if (!t.joint?.trim()) asks.push(["How wide is the joint between two panels? I counted none.", "lengths"]);
  if (e.longestAssumed) {
    const other = sheets?.other && sheets.all ? ` With ${say(sheets.other.longest)} two lengths fit on a sheet: ${n(sheets.other.sheets, "sheet")} instead of ${sheets.all.sheets}.` : "";
    asks.push([`How long can one panel be? ${result.longest ? `I used ${say(result.longest)}, the longest that fits the sheet.` : "I made one panel of each run."}${other}`, "lengths"]);
  }
  const stock = e.rules.stock;
  if (!stock) asks.push(["What size are the full sheets? Without it there is no number of sheets.", "sheets"]);
  else {
    if (!trimOf(stock)) asks.push(["How much is trimmed off each edge of a full sheet? I trimmed nothing.", "sheets"]);
    if (stock.gap === undefined) asks.push([`How much room does the cutter need between two pieces? I left ${say(usualGap(result.units))}.`, "sheets"]);
    if (stock.turn === undefined) asks.push(["May pieces be turned on the sheet? I turned none, so that a finish with a direction runs alike.", "sheets"]);
  }
  asks.push(["What color is the trim, and does the finish have a direction? I counted it as one color."]);
  for (const p of t.profiles) {
    const used = t.runs.filter((r) => r.length.trim() && r.profile.trim() === p.name.trim());
    if (!used.length) continue;
    const has = (end: string) => used.some((r) => r.ends?.includes(end as never));
    if (has("outside") && p.pieces.slice(1).some((q) => !q.back?.trim())) asks.push([`How far behind the front of the top piece do the lower pieces of "${p.name}" stand? Where I don't know I used 0, which makes the corner panels longer, so it is the safe side.`, "profile"]);
    if (has("inside") && p.pieces.some((q) => !q.deep?.trim())) asks.push([`How far back does each piece of "${p.name}" reach at an inside corner? I used the set back of the piece below it.`, "profile"]);
    if (p.pieces.length > 1 && p.pieces.slice(1).some((_, i) => !p.between?.[i])) asks.push([`Between the pieces of "${p.name}", is there a closed joint or an open gap? I counted a closed joint.`, "profile"]);
  }
  const bare = t.runs.filter((r) => r.length.trim() && [0, 1].some((i) => !r.ends?.[i]));
  if (bare.length) asks.push([`How do these runs end, where it is not said: ${bare.map((r) => `${r.building} ${r.name}`).join(", ")}? I let them stop there, with no corner and no joint.`, "lengths"]);
  asks.push([`What does "perimeter extrusion" mean in your count: every edge of every panel (${figure(total.edges)} ${u.len}), or only the outside edges (${figure(total.outside)} ${u.len})?`]);

  for (const b of result.buildings) {
    for (const [k, words] of [["outsideEnds", "outside corner"], ["insideEnds", "inside corner"], ["buttEnds", "butt"]] as const) {
      if (b.totals[k] % 2) looks.push(`${b.name}: an odd number of ${words} ends (${b.totals[k]}). A run is missing, or an end is wrong.`);
    }
  }
  sheets?.each.forEach((s, i) => {
    for (const big of s.tooLarge) {
      const p = s.pieces[big.piece];
      looks.push(`${result.buildings[i].name} ${p.id} (${say(p.width)} x ${say(p.height)}) fits on no sheet${big.turned ? " unless it is turned" : ""}, and is not in the number of sheets.`);
    }
  });
  const pages = new Map<string, number>();
  for (const r of t.runs) {
    if (!r.at || !r.length.trim()) continue;
    const key = `page ${r.at.page} at ${scaleName(r.at.scale)}`;
    pages.set(key, (pages.get(key) ?? 0) + 1);
    let was: number;
    try {
      was = measured(r.at).length;
    } catch {
      continue;
    }
    let typed = 0;
    try {
      typed = trimLength(r.length, result.units, "");
    } catch {
      continue;
    }
    if (was > 0 && Math.abs(typed - was) / was > 0.01) looks.push(`${r.building} ${r.name}: the length says ${say(typed)}, but ${measuredText(was, result.units)} was measured on page ${r.at.page}.`);
  }
  for (const [key, k] of pages) looks.push(`${n(k, "length")} measured on ${key}: check one written dimension on that page.`);
  looks.push(...(t.unread ?? []).filter((s) => s.trim()).map((s) => `Not read from the drawings: ${s.trim()}`));
  looks.push(...result.looks, ...result.problems.map((p) => `Not counted: ${p}`));
  return [
    ...asks.map(([text, step]) => ({ text, ask: true, ...(step ? { step } : {}) })),
    ...looks.map((text) => ({ text, ask: false })),
  ].map((q, i) => ({ ...q, no: i + 1, holds: [], places: [] }));
}

/** A label, and the figure of one building. */
const ROWS: [string, (t: TrimTotals) => number, "len" | "area" | "", boolean?][] = [
  ["Panels", (t) => t.panels, ""],
  ["Panel sizes", (t) => t.sizes, ""],
  ["Coverage", (t) => t.coverage, "area"],
  ["Of that soffits", (t) => t.soffits, "area", true],
  ["Height x length of the runs, only to compare", (t) => t.straight, "area", true],
  ["Length of runs", (t) => t.length, "len"],
  ["Horizontal joints", (t) => t.horizontal, "len"],
  ["Open gaps", (t) => t.open, "len", true],
  ["Vertical joints", (t) => t.vertical, "len"],
  ["Number of vertical joints", (t) => t.verticalNo, ""],
  ["Outside corners", (t) => t.outsideEnds / 2, "", true],
  ["Length of outside corners", (t) => t.outsideMitres, "len", true],
  ["Inside corners", (t) => t.insideEnds / 2, "", true],
  ["Length of inside corners", (t) => t.insideMitres, "len", true],
  ["Other mitres", (t) => t.straightEnds / 2, "", true],
  ["Length of other mitres", (t) => t.straightMitres, "len", true],
  ["Extrusion, every panel edge", (t) => t.edges, "len"],
  ["Extrusion, outside edges only", (t) => t.outside, "len"],
];
const rowsFor = (total: TrimTotals) => ROWS.filter(([, of, , skip]) => !skip || of(total) > 0);
/** Every number of the estimate, building by building. */
export function numberTable(e: Estimate, sheets: TrimSheets | null): { head: string[]; rows: [string, ...(number | string)[]][] } {
  const u = unitsOf(e.result);
  const { buildings } = e.result;
  const several = buildings.length > 1;
  const columns = [...buildings.map((b) => b.totals), ...(several ? [e.total] : [])];
  const rows: [string, ...(number | string)[]][] = rowsFor(e.total).map(([name, of, unit]) => [unit ? `${name}, ${u[unit]}` : name, ...columns.map((t) => +of(t).toFixed(2))]);
  if (sheets?.each.length === buildings.length) {
    rows.splice(2, 0, ["Full sheets", ...sheets.each.map((s) => s.sheets), ...(several ? [sheets.each.reduce((k, s) => k + s.sheets, 0)] : [])]);
    if (several && sheets.all) rows.splice(3, 0, ["Full sheets, buildings cut together", ...buildings.map(() => ""), sheets.all.sheets]);
  }
  return { head: ["", ...buildings.map((b) => b.name), ...(several ? ["All"] : [])], rows };
}
/** One line for each building, to paste in a message. */
export function numbersText(e: Estimate, sheets: TrimSheets | null): string {
  const { head, rows } = numberTable(e, sheets);
  return head.slice(1).map((name, i) => `${name}: ${rows.filter((r) => r[i + 1] !== "" && r[i + 1] !== 0).map((r) => `${r[0]} ${figure(Number(r[i + 1]))}`).join("; ")}`).join("\n");
}

export const jobName = (job: TrimJobFile) => job.trim.name?.trim().replace(/[\\/:*?"<>|]+/g, " ") || "Folded trim";

export interface TrimRun {
  files: { name: string; data: Uint8Array | string }[];
  job: TrimJobFile;
  items: TrimItem[];
}
/** The files of an estimate. `pdf`: the drawings the runs were measured on. Throws while a row can't be counted: a number with rows missing must not go out. */
export function trimFiles(job: TrimJobFile, e: Estimate, sheets: TrimSheets | null, pdf?: Uint8Array): TrimRun {
  const { result } = e;
  if (result.problems.length) throw new Error(result.problems.join("\n"));
  if (!result.buildings.some((b) => b.totals.panels)) throw new Error("There is no panel yet: type a profile and at least one run.");
  const name = jobName(job);
  const say = (mm: number) => lengthText(mm, result.units);
  const items = trimQuestions(job, e, sheets);
  const ticked = new Set(job.answered ?? []);
  const open = items.filter((q) => !ticked.has(wordingOf(q)));
  const table = numberTable(e, sheets);

  const summary = [
    `${name}: estimate of folded trim`,
    "",
    MEASURE_FIRST,
    "",
    "NUMBERS",
    numbersText(e, sheets),
    "",
    "Mitred panels count as rectangles of their longest edge, so the coverage is a little high.",
    ...(sheets ? ["Full sheets have no spares."] : ["No number of sheets: the size of a full sheet is not given."]),
    "",
    "TO LOOK AT",
    ...open.filter((q) => !q.ask && q.text !== MEASURE_FIRST).map((q) => `  ${q.no}. ${q.text}`),
    "",
    "ASSUMED OR TO ASK",
    ...open.filter((q) => q.ask).map((q) => `  ${q.no}. ${q.text}`),
    ...(sheets?.each.length ? ["", "SHEETS", ...sheets.each.flatMap((s, i) => [`  ${result.buildings[i].name}`, ...s.notes.map((l) => `    ${l}`)])] : []),
    "",
  ].join("\n");

  const cutRows = (sizes: TrimSize[]): Cell[][] => sizes.map((s) => [s.id, `${say(s.length)} x ${say(s.width)}`, `${say(s.cutLength)} x ${say(s.cutWidth)}`, s.count, s.where.join(", ")]);
  const tabs: Sheet[] = [
    { name: "Summary", widths: [46, ...table.head.slice(1).map(() => 18)], rows: [table.head, ...table.rows, [MEASURE_FIRST]] },
    ...result.buildings.map((b): Sheet => ({ name: `Cut list ${b.name}`, widths: [10, 24, 24, 10, 60], rows: [["Number", "Seen, length x width", "Cut size", "Quantity", "Where"], ...cutRows(b.sizes)] })),
    { name: "Runs", widths: [18, 30, 14, 14, 14, 22, 8, 60], rows: [["Building", "Run", "Detail", "Profile", "Length", "Ends, left and right", "Times", "Panel lengths of the first row"], ...result.runs.map((r): Cell[] => [r.building, r.name, r.ref, r.profile, say(r.length), r.ends.join(", "), r.times, r.panels.map(say).join("; ")])] },
    ...(sheets?.each.length ? [{ name: "Sheets", widths: [18, 12, 90], rows: [["Building", "Full sheets", "Notes"], ...sheets.each.flatMap((s, i): Cell[][] => s.notes.map((note, k) => [k ? "" : result.buildings[i].name, k ? null : s.sheets, note]))] } satisfies Sheet] : []),
    { name: "Questions", widths: [6, 110], rows: [["No.", "Question or thing to look at"], ...open.map((q): Cell[] => [q.no, q.text])] },
  ];
  const files: TrimRun["files"] = [
    { name: SUMMARY_FILE, data: summary },
    { name: `${name} estimate.xlsx`, data: writeXlsx(tabs) },
    { name: QUESTIONS_FILE, data: questionsOf(open, `the trim estimate "${name}"`) },
  ];
  if (sheets?.each.some((s) => s.sheets)) files.push({ name: LAYOUTS_FILE, data: layouts(name, e, sheets) });
  if (pdf && isPdf(pdf) && job.trim.runs.some((r) => r.at)) {
    try {
      files.push({ name: MARKED_RUNS_FILE, data: markedRunsPdf(pdf, job.trim) });
    } catch (x) {
      files[0].data = `${files[0].data}\nNo "${MARKED_RUNS_FILE}": ${(x as Error).message}\n`;
    }
  }
  return { files, job, items };
}

/** How the pieces lie on the sheets, building after building. */
function layouts(name: string, e: Estimate, sheets: TrimSheets): Uint8Array {
  const say = (mm: number) => lengthText(mm, e.result.units);
  const first = sheets.each[0];
  const drawn = sheets.each.flatMap((s, b): DrawnSheet[] => {
    const building = e.result.buildings[b].name;
    const list = stockList(e, e.result.buildings[b].sizes);
    let from = 1;
    return s.layouts.map((layout, i) => {
      const to = from + layout.times - 1;
      const head = `${building}, layout ${i + 1}: ${layout.times > 1 ? `sheets ${from} to ${to}, cut alike` : `sheet ${from}`} (of ${s.sheets}). ${sheetText(s.asked, e.result.units)}, ${n(layout.places.length, "piece")}, ${Math.round(100 * usedOf(s, layout))}% used.`;
      from = to + 1;
      return { head, pieces: layout.places.map((p) => { const { id, width, height } = s.pieces[p.piece]; return { x: p.x, y: p.y, w: p.w, h: p.h, id, size: `${say(width)} x ${say(height)}`, color: sizePaint(list, id) }; }) };
    });
  });
  return layoutPdf({
    title: `${name}: how the pieces lie on the sheets`,
    first: `${sheets.each.map((s, i) => `${e.result.buildings[i].name}: ${n(s.sheets, "full sheet")}`).join(". ")}.`,
    lines: ["An estimate: nothing is cut from these pages before the runs are measured on site.", ...first.notes.slice(1), CUT_WARNING],
    units: e.result.units,
    width: first.width,
    height: first.height,
    sheets: drawn,
  });
}

/** A whole estimate as one file, opened again with Open Saved Job. */
export function trimZip(run: TrimRun, pdf?: { name: string; bytes: Uint8Array }): Uint8Array {
  const own = run.files.map((f): [string, Uint8Array] => [f.name, typeof f.data === "string" ? strToU8(f.data) : f.data]);
  const job = pdf ? { ...run.job, pdf: pdf.name } : run.job;
  // A PDF is packed already.
  return zipSync({ ...Object.fromEntries(own), [JOB_FILE]: strToU8(jobFileText(job)), ...(pdf ? { [pdf.name]: [pdf.bytes, { level: 0 }] as [Uint8Array, { level: 0 }] } : {}) });
}

/** An estimate that shows how it works. */
export function exampleTrim(): TrimJobFile {
  return {
    pdf: "",
    fold: "2in",
    sheet: "62x196in",
    trim: {
      name: "Example cornice",
      units: "in",
      joint: "3/4in",
      longest: "120in",
      buildings: [{ name: "Main", prefix: "M-", round: "1/8in" }],
      profiles: [{ name: "Cornice", height: "14in", pieces: [{ name: "top", face: "4+8+2" }, { name: "bottom", face: "6+2", back: "2in", deep: "4in" }], between: ["joint"], below: "free" }],
      runs: [{ building: "Main", name: "North", ref: "detail 5", profile: "Cornice", length: "20ft", ends: ["outside", "inside"] }],
    },
  };
}
