// `tcad job` and Save Whole Job in the cut list window: everything a panel job needs from one run. The PDF and the rules of
// whoever gave the job go in; the cut lists, marked sheets, sheet layouts and the questions to send back come out.
//
// Counting, checking and laying out are done elsewhere (cutList, firstCheck, cutStock). Here they are put together: every
// question once, with the number it has on the marked page, and in words what was given, what is assumed, and what is not known.
import { type Approval, type ApprovalState, approvalLines, judge, sentRows } from "./approval";
import { type CutFixes, type CutFold, type CutHardware, type CutStock, SIDES, firstOf, noFixes, secondOf, trimOf } from "../kernel/cutFixes";
import { materialOf, weightText } from "../kernel/panelWeight";
import type { Box } from "../kernel/colorFaces";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import type { Cell, Sheet } from "../io/xlsx";
import { type CutDiffer, type CutList, type CutListOptions, type CutNumber, type CutPage, type CutPiece, CutListProblem, NO_KEY, type SheetColor, areaText, colorKey, colorNamed, foldText, hexOf, isCode, isHatched, makeCutList, nameOf, namedColors, reasonOf, samePlaces, sheetColors, shownName, togetherLists, wordsOf } from "./cutList";
import { CUT_WARNING, NO_MATERIAL, allWorkbook, cutMarkedPdf, cutWorkbook, fileStem, listWeight } from "./cutListFiles";
import { type Shift, type StockCount, gapShift, sheetText, stockSoon, trimShift } from "./cutStock";
import { stockPdf } from "./cutStockFiles";
import { edgeCount, inRun, runText, runUnit } from "./edgeParts";
import { CHECK_WARNING, type FirstCheck, type Place, firstCheck } from "./firstCheck";
import { firstCheckPdf } from "./firstCheckFiles";
import { pdfPrint } from "../io/pdfStamp";
import { type ColorState, type Holding, NOT_RIGHT, type PanelState, type Released, STATES, countText, holdLines, reachOf, release, statesOf, totalOf, withReleased } from "./openQuestions";
import { MEASURE_MARKED, SITE_TAB, measureMarked, measurePdf, siteTab, spanPlace } from "./siteFiles";
import { AGAIN_ASK, MEASURE_FILE, type SiteSettled, type SiteTyped, type SpanNumber, TAKE_ASK, resultWords, siteItems, siteName, sitesOf, spanNumbers } from "./siteSizes";
import { type LabelPreset, type NumberOf, WALLS_FILE, labelPdf, labelSheet, wallPdf, wallTab, wallWords, wallsOf } from "./wallLists";

/** What was said about cutting. What is missing was not said, and is a question. */
export interface JobRules {
  /** What one fold takes off, mm: a test bend at the shop shows it. */
  bend?: number;
  fold?: CutFold;
  waste?: number;
  stock?: CutStock;
  hardware?: CutHardware;
  /** Sizes that get the first numbers, mm. */
  first?: [number, number][];
  prefix?: string;
}
/** One type and color of the job. Its own rules go before those of the job. */
export interface JobColor extends JobRules {
  /** Words of its name in the color key, or #rrggbb. */
  color: string;
  name?: string;
  scale?: number;
  skip?: string[];
  keep?: string[];
}
export interface PanelJob extends JobRules {
  /** The PDF's name, for the message. */
  pdf: string;
  /** What whoever gave the job wrote. */
  asked?: string;
  /** Empty: every color of the color key. */
  colors: JobColor[];
  /** For colors without a scale of their own. */
  scale?: number;
  /** Questions that have their answer, in the words they were asked in. */
  answered?: string[];
  /** Numbers of the sheets whose second drawing is the same panel. */
  once?: string[];
  /** Panels that changed since the answers were given: a question about one of them is asked again. */
  reopen?: Place[];
  /** Corrections, and the numbers that panels have already. */
  fixes?: CutFixes;
  numbers?: (color: string) => CutNumber[];
  /** How many pages the PDF has, when only some are read. */
  total?: number;
  /** What the last run came to. */
  before?: JobResult;
  /** The job makes cutting files too, so what only they need to know is asked as well. */
  cuts?: boolean;
  /** What was sent for approval and what came back (state/approval). */
  approval?: Approval;
  /** Panels that a person released before, by color, and what is typed to release now: "P-1, P-7", "all" or "none". */
  released?: Record<string, Released[]>;
  release?: string;
  /** The numbers that lengths to measure on site have on paper already, and what is typed about them now. */
  spans?: SpanNumber[];
  site?: SiteTyped;
  /** Label output format: Avery sheet pages (default) or single 4" x 2" thermal labels. */
  labelPreset?: LabelPreset;
}
/** What one run came to, to say at the next one what is different. */
export interface JobResult {
  colors: { color: string; name: string; panels: number; face: number; sheets?: number; /** In words. Missing in jobs of older versions. */ fold?: string; waste?: string; /** mm and pieces, null while something is open. Missing in jobs of older versions. */ profile?: number | null; fasteners?: number | null; sizes: { id: string; width: number; height: number; count: number; /** How many wait for an answer. Missing for none, and in jobs of older versions. */ waiting?: number }[]; /** How many panels are in each state. Missing in jobs of older versions. */ open?: number; waiting?: number; released?: number }[];
}
/** How "they are the same, count them once" is carried out: by leaving panels of a color out, or by the numbers of the second drawings. */
export type SameAnswer = { leave: string[]; color: string } | { once: string[] };
export interface JobItem extends Holding {
  /** Of a question whether something is drawn twice. */
  same?: SameAnswer;
  /** As on the marked PDF. Questions come first. */
  no: number;
  text: string;
  /** Where this is a question for whoever gave the job. */
  ask: boolean;
  /** The type and color it is about, where the job has several. */
  about?: string;
  places: Place[];
}
export interface JobDone {
  files: { name: string; data: Uint8Array | string }[];
  lists: { color: string; name: string; list: CutList; stock: StockCount | null; numbers: CutNumber[]; open: ColorState }[];
  /** Of a job with something about approval. */
  approval?: ApprovalState;
  /** By the keys of the panels. */
  states: Map<string, PanelState>;
  /** Everything that is released now, for job.json. */
  released: Record<string, Released[]>;
  items: JobItem[];
  /** Answered questions that would have come again. */
  settled: string[];
  message: string;
  summary: string;
  result: JobResult;
  /** Names of colors in the color key that were not part of the job. */
  others: string[];
  /** The corrections, with what the measurements on site changed now. Missing when they are as they were given. */
  fixes?: CutFixes;
  /** For job.json: the numbers of the lengths to measure. */
  spans: SpanNumber[];
  site: ReturnType<typeof sitesOf>;
}

export const QUESTIONS_FILE = "Questions to send.txt";
export const SUMMARY_FILE = "Read this first.txt";
export const MARKED_FILE = "Questions marked.pdf";
/** Where a written size is off by less than this, mm, or more places than that are, they are one question together. */
const SMALL_OFF = 12.7;
const MOST_DIFFER = 6;

/** The answer to these is an amount that changes sizes, so they only go when it is given, also when it is 0. A tick is not enough. */
export const APPROVAL_WAIT = "Not approved yet. These panels wait until an approver's answer for them is recorded.";
const FOLD_ASK = "Do the panel edges fold back? If so, how much do I add on each side?";
const BEND_ASK = "How much length does one fold take off?";
/** Of a job that adds holes: how far they may stand from each other and from the edges hangs on it. */
export const THICK_ASK = "How thick are the panels?";
/** This one can change how many sheets to buy, and what fits on one. */
const TRIM_ASK = "How much is trimmed off each edge of a full sheet before panels are cut?";
/** What goes on the edges changes no panel, but nobody can order it before these are given. */
const PROFILE_ASK = "Does a metal profile go on the edges of the panels, and on which ones?";
const STICK_ASK = "How long are the profiles that we buy?";
const FASTENER_ASK = "What holds the panels: clips, screws or rivets?";
const NOTCH_ASK = "also run along those edges?";
/** A name instead of an amount, but a tick gives none either. */
const NAME_ASK = "What are this material and color called?";
/** The end of the question about holes whose width the sheet leaves out: a tick gives none. */
export const WIDTH_ASK = "How wide are they? Until then there are no cutting files.";
const AMOUNTS: { ask: string; at: string; /** Where the Panel Job window has the field. */ step?: "color" | "folds" | "holes" | "changes" }[] = [
  { ask: NAME_ASK, step: "color", at: 'Type it at "Name" above and save the job again.' },
  { ask: FOLD_ASK, step: "folds", at: "Type what each edge adds above, or 0 when none folds, press Set and save the job again." },
  { ask: BEND_ASK, step: "folds", at: 'Type it at "One fold takes off" above, or 0 for nothing, press Set and save the job again.' },
  { ask: TRIM_ASK, step: "folds", at: 'Type the amount at "Trim each edge" above, press Set and save the job again. Edges that differ can be typed like 1/4", top=1/2". 0 means nothing is trimmed.' },
  { ask: PROFILE_ASK, step: "folds", at: 'Choose it at "Profile" above, also when there is none, press Set and save the job again.' },
  { ask: STICK_ASK, step: "folds", at: 'Type it at "Bought in lengths of" above, press Set and save the job again.' },
  { ask: FASTENER_ASK, step: "folds", at: 'Fill in "Fasteners" above, or choose none, press Set and save the job again.' },
  { ask: TAKE_ASK, step: "changes", at: 'Choose it at "Measured on site" and save the job again.' },
  { ask: AGAIN_ASK, step: "changes", at: 'Correct it at "Measured on site" and save the job again.' },
  { ask: THICK_ASK, step: "holes", at: 'Type it at "Panel thickness", press Make Holes and save the job again.' },
  { ask: WIDTH_ASK, step: "holes", at: 'Type it at "Width of holes", press Make Holes and save the job again.' },
];
/** What to do in the window about a question that needs an amount. */
export const amountAt = (question: string): string | undefined => AMOUNTS.find((a) => question.includes(a.ask))?.at;
export const amountStep = (question: string) => AMOUNTS.find((a) => question.includes(a.ask))?.step;
export const needsAmount = (question: string) => amountAt(question) !== undefined;

/** A question by itself, as `answered` names it. */
export const wordingOf = (q: Pick<JobItem, "text" | "about">) => (q.about ? `${q.about}: ${q.text}` : q.text);
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const uniq = <T,>(all: T[]) => [...new Set(all)];
const listed = (all: string[], most = 12) => (all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const placesOf = (ps: CutPiece[]): Place[] => ps.map((p) => ({ page: p.page, box: p.box }));
const touch = (a: Box, b: Box, by = 12) => a.minX < b.maxX + by && a.maxX > b.minX - by && a.minY < b.maxY + by && a.maxY > b.minY - by;
/** Whether a dimension runs from edge to edge of a panel, however far away it stands. */
const alongside = (d: CutDiffer, b: Box) => (d.side === "width" ? Math.abs(d.box.minX - b.minX) < 3 && Math.abs(d.box.maxX - b.maxX) < 3 : Math.abs(d.box.minY - b.minY) < 3 && Math.abs(d.box.maxY - b.maxY) < 3);
/** Names of the color key come with quotes and odd spaces. */
const plainName = (s: string) => s.replace(/["“”]/g, " ").replace(/\s+([:,;])/g, "$1").replace(/\s+/g, " ").trim();

interface Made {
  color: string;
  /** Neither the job nor the sheets say what it is called. */
  unnamed: boolean;
  name: string;
  shown: SheetColor;
  list: CutList;
  stock: StockCount | null;
  rules: JobRules;
  numbers: CutNumber[];
}

/** Which colors of the sheets the job is about. Throws with the choices when it isn't clear. */
export function colorsOf(job: Pick<PanelJob, "colors">, pages: CutPage[]): { of: JobColor; color: SheetColor; name: string }[] {
  if (!job.colors.length) {
    const all = namedColors(pages);
    if (!all.length) throw new CutListProblem(NO_KEY);
    return all.map((color) => ({ of: { color: wordsOf(color) }, color, name: plainName(nameOf(color)) }));
  }
  const colors = sheetColors(pages);
  const out = job.colors.map((of) => {
    const fit = colorNamed(colors, of.color);
    if (fit.length !== 1) throw new CutListProblem(`${fit.length ? `"${of.color}" fits ${fit.length} colors` : `No color is called "${of.color}"`}. There are: ${colors.map((c) => c.name ?? hexOf(c.rgb)).join("; ") || "none"}.`);
    return { of, color: fit[0], name: shownName(plainName(of.name ?? fit[0].name ?? hexOf(fit[0].rgb))) };
  });
  const twice = out.find((c, i) => out.some((q, k) => k < i && wordsOf(q.color) === wordsOf(c.color)));
  if (twice) throw new CutListProblem(`"${twice.of.color}" is in the job twice.`);
  return out;
}

/** How the panels of one color are counted: its own rules go before those of the job. */
export function listOptions(job: PanelJob, of: JobColor, color: SheetColor): CutListOptions {
  return { ...rulesFor(job, of), ...((of.scale ?? job.scale) ? { scale: of.scale ?? job.scale } : {}), ...(of.skip ? { skip: of.skip } : {}), ...(of.keep ? { keep: of.keep } : {}), ...(job.fixes ? { fixes: job.fixes } : {}), numbers: job.numbers?.(wordsOf(color)) ?? [] };
}

/** The sheets needed when some answers are yes. Null for what there is nothing of, or without a sheet size. */
interface Else {
  /** Hatched pieces, and panels that are only outlined, belong to the job as well. */
  hatched: number | null;
  outlined: number | null;
  /** Parts of a wall that are drawn twice count once. */
  once: number | null;
  /** What more or less trimmed off the sheets, or room for the cutter, does to the number, where nobody gave them. */
  trim: Shift | null;
  gap: Shift | null;
}
async function otherwise({ list, stock }: Pick<Made, "list" | "stock">, stop?: () => boolean): Promise<Else> {
  const twice = new Set(list.repeats.flatMap((q) => q.b.keys));
  return {
    hatched: await sheetsWith(list, list.pieces.filter(isHatched), new Set(), stop),
    outlined: await sheetsWith(list, list.outlined.map((p) => ({ width: p.width, height: p.height, face: p.width * p.height })), new Set(), stop),
    once: await sheetsWith(list, [], twice, stop),
    trim: (stock?.sheets && !trimOf(stock.asked) && (await trimShift(list, stock, stop))) || null,
    gap: (stock?.sheets && stock.asked.gap === undefined && (await gapShift(list, stock, stop))) || null,
  };
}
async function sheetsWith(list: CutList, more: { width: number; height: number; face: number }[], less: Set<string>, stop?: () => boolean): Promise<number | null> {
  if (!list.stock || !(more.length || less.size)) return null;
  const f = list.fold ?? { left: 0, right: 0, top: 0, bottom: 0 };
  const sizes = more.map((p) => ({ id: "", width: p.width, height: p.height, cutWidth: p.width + f.left + f.right, cutHeight: p.height + f.top + f.bottom, count: 1, face: p.face, cover: p.face, rect: true, words: "", written: "drawn" as const, areas: [], unsure: 0 }));
  const gone = new Map<string, number>();
  for (const p of list.pieces) if (!p.out && less.has(p.key)) gone.set(p.id, (gone.get(p.id) ?? 0) + 1);
  const kept = list.sizes.map((s) => ({ ...s, count: s.count - (gone.get(s.id) ?? 0) })).filter((s) => s.count > 0);
  if (!kept.length) return null;
  const all = await stockSoon({ ...list, sizes: [...kept, ...sizes], count: list.count + more.length - less.size }, stop);
  return all && !all.tooLarge.length ? all.sheets : null;
}

/** Works out the whole job. Undefined when `stop` said so. */
export async function panelJob(pages: CutPage[], bytes: Uint8Array, job: PanelJob, stop: () => boolean = () => false): Promise<JobDone | undefined> {
  const picked = colorsOf(job, pages);
  const several = picked.length > 1;
  /** Every color, with these corrections. */
  const countWith = (fixes: CutFixes | undefined) => {
    const lists: Omit<Made, "stock">[] = [];
    const empty: { name: string; problem: string }[] = [];
    const { fixes: _f, ...rest } = job;
    for (const { of, color, name } of picked) {
      try {
        const list = makeCutList(pages, color, listOptions({ ...rest, ...(fixes ? { fixes } : {}) }, of, color));
        if (!list.count) throw new CutListProblem("No panels were counted.");
        lists.push({ color: wordsOf(color), unnamed: color.name === null && (!of.name || isCode(of.name)), name, shown: color, list, rules: rulesFor(job, of), numbers: list.pieces.flatMap((p) => (p.out ? [] : [{ key: p.key, id: p.id, width: p.width, height: p.height }])) });
      } catch (e) {
        // One of several colors without panels is something to know, not the end of the job.
        if (!(e instanceof CutListProblem) || !several) throw e;
        empty.push({ name, problem: e.message });
      }
    }
    return { lists, empty };
  };
  let counted = countWith(job.fixes);
  if (!counted.lists.length) throw new CutListProblem(`No panels were found in any color of this job. ${counted.empty[0]?.problem ?? ""}`.trim());
  // What was measured on site is worked out again each time, as sizes on the drawing can have been corrected since.
  const had = job.fixes?.site ?? [];
  const site = sitesOf(counted.lists.map((l) => l.list), job.spans ?? [], had, job.site, counted.lists.flatMap((l) => l.numbers));
  let changedFixes: CutFixes | undefined;
  if (JSON.stringify(site.sites) !== JSON.stringify(had)) {
    const { site: _s, ...others } = job.fixes ?? noFixes({ name: job.pdf, bytes: bytes.length, print: pdfPrint(bytes) });
    changedFixes = { ...others, ...(site.sites.length ? { site: site.sites } : {}) };
    counted = countWith(changedFixes);
  }
  const made: Made[] = [];
  const { empty } = counted;
  for (const l of counted.lists) {
    const stock = await stockSoon(l.list, stop);
    if (stock === undefined) return undefined;
    made.push({ ...l, stock });
  }
  const ids = new Map(made.flatMap((m) => m.numbers.map((q) => [q.key, q.id] as const)));
  const call = (key: string) => ids.get(key) ?? "a panel";

  const said = made.flatMap(({ list: l }) => [...(l.fold ? SIDES.flatMap((k) => [l.fold![k], firstOf(l.fold!, k), secondOf(l.fold!, k)]) : []), ...(l.stock ? [l.stock.width, l.stock.height, l.stock.gap ?? 0, l.stock.margin ?? 0, ...Object.values(l.stock.margins ?? {})] : []), l.hardware.stick ?? 0, l.hardware.spacing ?? 0, l.hardware.end ?? 0]).filter((v) => v > 0);
  const first = firstCheck(pages, job.asked, job.total ?? pages.length, { sizes: said, prefix: made[0].rules.prefix ?? "P-", ...(job.once ? { once: job.once } : {}) });
  const elses: Else[] = [];
  for (const m of made) elses.push(await otherwise(m, stop));
  if (stop()) return undefined;

  const { items, settled } = itemsOf(first, made, elses, several, job, pages, siteItems(site, made.map((m) => m.list), call).map(({ span, ...q }) => ({ ...q, places: span ? [spanPlace(span)] : [] })));
  const { units } = made[0].list;
  const approval = job.approval ? judge(job.approval, sentRows(wallsOf(made), made), units) : undefined;
  if (job.approval?.needed && approval) {
    const holds = made.flatMap(({ list }) => list.pieces.flatMap((p) => (p.out || approval.approved.has(p.key) ? [] : [p.key])));
    if (holds.length) items.push({ no: items.length + 1, ask: false, approval: true, text: APPROVAL_WAIT, places: [], holds });
  }
  const states = statesOf(items, made.flatMap(({ list }) => list.pieces.flatMap((p) => (p.out ? [] : [p.key]))));
  const folded = made.map((m) => { const { fold, units } = m.list; const bend = bendOf(m, job); return `${fold ? foldText(fold, units) : "not given"}${fold && bend !== undefined ? `, ${lengthText(bend, units)} taken off for each fold` : ""}`; });
  let released = job.released ?? {};
  if (job.release?.trim()) released = release(job.release, made.map(({ color, name, list }, i) => ({ color, name, list, fold: folded[i], states })), released);
  const opens = made.map(({ color, list }, i) => withReleased(list, folded[i], states, released[color] ?? []));
  const message = questionsOf(items, job.pdf);
  const result: JobResult = { colors: made.map(({ color, name, list, stock }, i) => ({ color, name, panels: list.count, face: Math.round(list.face), ...(stock ? { sheets: stock.sheets } : {}), fold: list.fold ? foldText(list.fold, list.units) : "not given", waste: list.waste === null ? "not given" : `${list.waste}%`, ...(({ profile, fasteners }) => ({ profile: profile === null ? null : Math.round(profile), fasteners }))(edgeCount(list)), sizes: list.sizes.map((s, k) => ({ id: s.id, width: +s.width.toFixed(2), height: +s.height.toFixed(2), count: s.count, ...(opens[i].sizes[k].waiting ? { waiting: opens[i].sizes[k].waiting } : {}) })), ...(({ open, waiting, released }) => ({ open, waiting, released }))(totalOf(opens[i].sizes)) })) };

  const files: JobDone["files"] = [];
  const names = new Set<string>();
  const put = (name: string, data: Uint8Array | string) => {
    let to = name;
    for (let k = 2; names.has(to.toLowerCase()); k++) to = name.replace(/(\.\w+)$/, ` ${k}$1`);
    names.add(to.toLowerCase());
    files.push({ name: to, data });
  };
  const notes: string[] = [];
  const asks: Cell[][] = items.filter((q) => q.ask).map((q) => [q.no, uniq(q.places.map((p) => p.page)).join(", ") || null, wordingOf(q)]);
  const waits: Cell[][] = made.flatMap(({ name }, i) => opens[i].sizes.map((s): Cell[] => [s.id, ...(several ? [name] : []), s.count, s.released || null, s.open || null, s.waiting || null, s.waits.join(", ") || null]));
  const tab: Sheet[] = [
    ...(asks.length ? [{ name: "Questions", widths: [8, 10, 120], rows: [["No.", "Page", "Question, with its number on the marked PDF"], ...asks] }] : []),
    { name: "What waits", widths: [12, ...(several ? [30] : []), 10, 18, 18, 22, 60], rows: [["Panel #", ...(several ? ["Type and color"] : []), "Quantity", ...STATES.map((s) => s.words), `Waits for no. (see "${SUMMARY_FILE}")`], ...waits] },
    wallTab(made, states),
    ...(site.results.length ? [siteTab(site, made.map((m) => ({ name: m.name, list: m.list, before: job.numbers?.(m.color) ?? [] })), call)] : []),
  ];
  // One color of several without panels is on the list of all as well.
  if (several) put("All colors cut list.xlsx", allWorkbook(togetherLists(pages, picked.map((c) => ({ color: c.color, name: c.name, list: made.find((m) => m.color === wordsOf(c.color))?.list ?? null, ...(empty.find((e) => e.name === c.name) ?? {}) })), job.fixes, job.colors.length > 0), tab));
  else put(`${fileStem(made[0].name)} cut list.xlsx`, cutWorkbook(made[0].list, made[0].name, tab));
  for (const m of made) {
    put(`${fileStem(m.name)} open questions.pdf`, cutMarkedPdf(bytes, m.list, m.name, states).pdf);
    const marked = cutMarkedPdf(bytes, m.list, m.name);
    put(`${fileStem(m.name)} marked up.pdf`, marked.pdf);
    notes.push(...marked.notes);
    if (m.stock?.sheets) put(`${fileStem(m.name)} sheet layouts.pdf`, stockPdf(m.list, m.name, m.stock));
  }
  const paper = wallFiles(made, states, job.pdf, undefined, job.labelPreset);
  for (const f of paper.files) put(f.name, f.data);
  if (site.spans.length) {
    put(MEASURE_FILE, measurePdf(site.spans, units, job.pdf, call));
    put(MEASURE_MARKED, measureMarked(bytes, site.spans));
  }
  if (items.some((q) => q.places.length)) put(MARKED_FILE, firstCheckPdf(bytes, items.filter((q) => !q.approval).map(({ no, text, ask, places }) => ({ no, kind: "asked" as const, text, places, ...(ask ? { ask: text } : {}) }))).pdf);
  if (message) put(QUESTIONS_FILE, message);
  const used = new Set(picked.map((p) => wordsOf(p.color)));
  const others = job.colors.length ? namedColors(pages).filter((c) => !used.has(wordsOf(c))).map((c) => plainName(nameOf(c))) : [];
  const summary = summaryOf({ job, first, made, empty, sheets: elses, items, units, others, opens, labels: paper.labels, notes: uniq(notes), site: site.spans.length ? siteLines(site, made, call) : [], files: files.map((f) => f.name), result, approval: approval && (job.approval!.needed || job.approval!.answers?.length) ? approvalLines(approval) : [] });
  files.unshift({ name: SUMMARY_FILE, data: summary });
  return { files, lists: made.map(({ rules: _r, shown: _s, unnamed: _u, ...m }, i) => ({ ...m, open: opens[i] })), states, released, ...(approval ? { approval } : {}), items, settled, message, summary, result, others, ...(changedFixes ? { fixes: changedFixes } : {}), spans: spanNumbers(site.spans, job.spans), site };
}
/** What the page to read first says about measuring. */
function siteLines(site: SiteSettled, made: Made[], call: (key: string) => string): string[] {
  const lists = made.map((m) => m.list);
  const say = (mm: number) => lengthText(mm, lists[0].units);
  if (!site.results.length) return [`Nothing measured on site is in this job yet. Real walls differ from drawings, so where a wall stands, measure it before its panels are cut. "${MEASURE_FILE}" is the list to write on, and "${MEASURE_MARKED}" shows each length on the elevations.`];
  const changed = lists.flatMap((l) => l.pieces).filter((p) => !p.out && p.drawnSize).length;
  return [...site.results.map((r) => `${siteName(r.site.no)}: ${say(r.site.measured)} on site${r.span ? `, ${say(r.site.instead ?? r.span.drawn)} on the drawing` : ""}: ${resultWords(r, lists, call)}.`), `${changed ? `${n(changed, "panel")} ${changed === 1 ? "has" : "have"} another size because of that` : "No panel has another size because of that"}. The spreadsheet has all of them on the tab "${SITE_TAB}", with the drawn, written and new size.`];
}
export interface PaperLists {
  files: { name: string; data: Uint8Array }[];
  labels: { name: string; labels: number; sheets: number }[];
}
/** Labels for the panels of each color, and the lists per wall for all of them. */
export function wallFiles(colors: { name: string; list: CutList }[], states: Map<string, PanelState>, pdf: string, numberOf?: NumberOf, labelPreset?: LabelPreset): PaperLists {
  const made = colors.map((c) => ({ name: c.name, ...labelPdf(c, colors, states, pdf, numberOf, labelPreset) }));
  return {
    files: [...made.map((m) => ({ name: labelsFile(m.name), data: m.pdf })), { name: WALLS_FILE, data: wallPdf(colors, states, pdf, CUT_WARNING, numberOf) }],
    labels: made.map(({ name, labels, sheets }) => ({ name, labels, sheets })),
  };
}
const labelsFile = (name: string) => `${fileStem(name)} labels.pdf`;
const pick = (r: JobRules): JobRules => Object.fromEntries((["fold", "bend", "waste", "stock", "hardware", "first", "prefix"] as const).flatMap((k) => (r[k] === undefined ? [] : [[k, r[k]]])));

/** Of a single color. What it says about a profile leaves what the job says about fasteners. */
export const rulesFor = (job: JobRules, of: JobRules): JobRules => ({ ...pick(job), ...pick(of), ...(job.hardware && of.hardware ? { hardware: { ...job.hardware, ...of.hardware } } : {}) });

const folds = (l: CutList) => !!l.fold && Object.values(l.fold).some((v) => typeof v === "number" && v > 0);
/** What one fold takes off, when somebody said, by the corrections of a drawing. Without a color: for all of them. */
export const bendIn = (fixes: CutFixes | null | undefined, shown: SheetColor | null) => {
  const said = (fixes?.extras ?? []).filter((e) => e.bend !== undefined);
  return ((shown && said.filter((e) => e.color !== undefined && colorNamed([shown], e.color).length).at(-1)) ?? said.find((e) => e.color === undefined))?.bend;
};
const bendOf = ({ shown, rules }: Pick<Made, "shown" | "rules">, job: PanelJob) => rules.bend ?? bendIn(job.fixes, shown);

/** What is wrong with panels that were released before. */
export const recalledIn = ({ lists }: { lists: Pick<JobDone["lists"][number], "name" | "open">[] }): string[] => lists.flatMap(({ name, open }) => open.recalled.map((l) => (lists.length > 1 ? `${name}: ${l}` : l)));
/** How many panels wait, in one line for each color, and what holds them. */
export const waitingIn = ({ lists, items }: Pick<JobDone, "lists" | "items">): string[] =>
  lists.flatMap(({ name, list, open }) => [`${lists.length > 1 ? `${name}. ` : ""}${countText(totalOf(open.sizes))}`, ...holdLines(items, list.pieces.flatMap((p) => (p.out ? [] : [{ key: p.key, name: p.id }])))]);

/** Everything to ask and to look at, once. */
function itemsOf(first: FirstCheck, made: Made[], sheets: Else[], several: boolean, job: PanelJob, pages: CutPage[], site: Omit<JobItem, "no">[]): { items: JobItem[]; settled: string[] } {
  const { units } = first;
  const say = (mm: number) => lengthText(mm, units);
  const asks: Omit<JobItem, "no">[] = [];
  const know: Omit<JobItem, "no">[] = [];
  const sheet = (page: number) => first.pages.find((p) => p.page === page)?.sheet ?? `page ${page}`;
  const differs = made.flatMap(({ list }) => list.differ);
  // ---- What an answer could change. More rather than less: see openQuestions ----
  const usedOn = (list: CutList) => list.pieces.filter((p) => !p.out);
  const keys = (ps: CutPiece[]) => ps.map((p) => p.key);
  const everyOne = made.flatMap(({ list }) => usedOn(list));
  /** Panels beside some others. */
  const beside = (list: CutList, ps: CutPiece[]) => usedOn(list).filter((q) => ps.some((p) => p.page === q.page && touch(p.box, q.box, 3)));
  /** Those in line whose size is only drawn: where the drawing is wrong for one, it may be so for the next. */
  const inLine = (list: CutList, ps: CutPiece[], side: "width" | "height") => beside(list, ps).filter((q) => !q.written[side === "width" ? 0 : 1] && !q.hand && ps.some((p) => p.page === q.page && touch(p.box, q.box, 3) && (side === "width" ? Math.min(p.box.maxY, q.box.maxY) - Math.max(p.box.minY, q.box.minY) > 1 : Math.min(p.box.maxX, q.box.maxX) - Math.max(p.box.minX, q.box.minX) > 1)));
  /** Panels of a color whose sample in the color key is one of these places. */
  const ofSample = (places: Place[]) => {
    const those = places.map((q) => colorKey(pages.find((p) => p.page === q.page)!).find((c) => c.sample && touch(c.sample.box, q.box, 0)));
    return made.filter(({ shown }) => those.some((c) => !c || c.rgb.every((v, i) => Math.abs(v - shown.rgb[i]) <= 14))).flatMap(({ list }) => usedOn(list));
  };

  const sizesText = (ps: { width: number; height: number }[]) => {
    const sizes = new Map<string, number>();
    for (const p of ps) sizes.set(`${say(p.width)} x ${say(p.height)}`, (sizes.get(`${say(p.width)} x ${say(p.height)}`) ?? 0) + 1);
    return listed([...sizes].map(([size, k]) => (k > 1 ? `${k} of ${size}` : size)), 9);
  };
  const withThem = (k: number, then: number | null, now?: number) => (then === null || now === undefined ? "" : then === now ? ` With ${k === 1 ? "it" : "them"} the number of full sheets stays at ${now}.` : ` With ${k === 1 ? "it" : "them"} it takes ${then} full sheets instead of ${now}.`);
  const fewer = (then: number | null, now?: number) => (then === null || now === undefined ? "" : then === now ? ` The number of full sheets stays at ${now}.` : ` Then it takes ${then} full sheets instead of ${now}.`);
  /** Whether a place has panels of this job that count. */
  const counted = (p: Place) => made.some(({ list }) => list.pieces.some((q) => !q.out && q.page === p.page && touch(q.box, p.box, 0)));
  /** Whether the two ends of a dimension are edges of panels of this job. The sheet has the sizes of the other colors too. */
  const spans = ({ page, box }: Place, up: boolean) => {
    const [a, b]: ["minY" | "minX", "maxY" | "maxX"] = up ? ["minY", "maxY"] : ["minX", "maxX"];
    const on = everyOne.filter((p) => p.page === page);
    return on.some((p) => Math.abs(p.box[a] - box[a]) < 3) && on.some((p) => Math.abs(p.box[b] - box[b]) < 3);
  };

  for (const f of first.findings) {
    // A wall on two sheets is asked with the panels that would go, or is settled when only one of the two still counts.
    // Second drawings that are in the list are asked with it, below. Their places come in pairs: in the wall, then the copy.
    if (f.once && (!f.places.some((p, i) => i % 2 === 1 && counted(p)) || made.some(({ list }) => list.repeats.some((r) => r.mark && f.once!.includes(r.mark))))) continue;
    if (f.kind === "same-area" && (!f.places.every(counted) || made.some(({ list }) => list.repeats.some((r) => [r.a, r.b].every((s) => f.places.some((p) => p.page === s.page && touch(p.box, s.box, 0))))))) continue;
    // The cut list finds the same places with the number of the panel.
    if (f.kind === "size-differs" && f.places.length && f.places.every((p) => differs.some((d) => d.page === p.page && f.text.includes(say(d.written)) && (touch(d.box, p.box) || alongside(d, p.box))))) continue;
    if (f.ask && f.kind === "size-differs" && !f.places.some((p) => spans(p, f.holds === "high"))) {
      know.push({ ask: false, text: `${f.text} No panel of this list starts and ends there, so it seems to be about something else.`, places: f.places, holds: [] });
      continue;
    }
    const holds = keys(f.holds === "color" ? ofSample(f.places) : reachOf(f, everyOne));
    if (f.ask) asks.push({ ask: true, text: f.ask, places: f.places, holds, ...(f.once ? { same: { once: f.once } } : {}) });
    else know.push({ ask: false, text: f.text, places: f.places, holds });
  }

  for (const [i, { name, list }] of made.entries()) {
    const about = several ? { about: name } : {};
    /** The sheet and the walls that some places are on. */
    const wall = (g: CutDiffer[]) => {
      const titles = uniq(g.flatMap((d) => list.areas.find((a) => a.letter === d.area)?.title ?? [])).map(wallWords);
      return `${sheet(g[0].page)}${titles.length ? `, ${listed(titles)}` : ""}`;
    };
    // ---- Written and drawn: the same two sizes on several panels are one question ----
    const groups: CutDiffer[][] = [];
    for (const d of list.differ) {
      const g = groups.find(([q]) => q.page === d.page && q.side === d.side && [q.written - d.written, q.drawn - d.drawn, q.used - d.used].every((v) => Math.abs(v) < 0.1));
      if (g) g.push(d);
      else groups.push([d]);
    }
    groups.sort((a, b) => Math.abs(b[0].written - b[0].drawn) - Math.abs(a[0].written - a[0].drawn));
    const clear = groups.filter(([d]) => Math.abs(d.written - d.drawn) >= SMALL_OFF).slice(0, MOST_DIFFER);
    // One left over is as short by itself.
    const single = groups.length - clear.length < 2 ? groups : clear;
    const those = (g: CutDiffer[]) => g.flatMap((d) => list.pieces.filter((p) => d.pieces.includes(p.key)));
    const boxes = (g: CutDiffer[]) => placesOf(those(g));
    const holdsOf = (g: CutDiffer[]) => uniq(g.flatMap((d) => { const ps = those([d]); return keys([...ps, ...inLine(list, ps, d.side)]); }));
    const usedOf = (d: CutDiffer) => (Math.abs(d.used - d.written) < 0.1 ? "written" : "drawn");
    for (const g of single) {
      const [d] = g;
      const ids = uniq(g.map((q) => q.id));
      const count = g.reduce((s, q) => s + q.pieces.length, 0);
      asks.push({ ...about, ask: true, places: boxes(g), holds: holdsOf(g), text: `${wall(g)}: ${count === 1 ? `panel ${ids[0]} is` : `${n(count, "panel")} (${listed(ids)}) are`} drawn ${say(d.drawn)} ${d.side === "height" ? "high" : "wide"}, but the size written there is ${say(d.written)}. Which one is right? I used the ${usedOf(d)} size.` });
    }
    const rest = groups.slice(single.length);
    if (rest.length) asks.push({ ...about, ask: true, places: rest.flatMap(boxes), holds: uniq(rest.flatMap(holdsOf)), text: `${single.length ? `On ${rest.length} more places` : `On ${rest.length} places`} a size is written that is not what is drawn: ${rest.slice(0, 6).map(([d]) => `${d.id} ${say(d.written)} written, ${say(d.drawn)} drawn`).join("; ")}${rest.length > 6 ? `; and ${rest.length - 6} more` : ""}. Which ones are right? I used the size in the column "In the list". The spreadsheet has all of them on the tab "Written or drawn".` });

    // ---- What the list left out or could not tell ----
    const lined = list.pieces.filter((p) => isHatched(p) && !list.areas.find((a) => a.letter === p.area)?.out);
    if (lined.length) {
      const now = made[i].stock?.sheets;
      asks.push({ ...about, ask: true, places: placesOf(lined), holds: [], text: `${n(lined.length, "piece")} ${lined.length === 1 ? "is" : "are"} drawn with lines across instead of filled in: ${sizesText(lined)}. ${lined.length === 1 ? "Does it" : "Do they"} belong to this order? I left ${lined.length === 1 ? "it" : "them"} out.${withThem(lined.length, sheets[i].hatched, now)}` });
    }
    // Several colors can meet at an outline: it is one question, with the first of them.
    const bare = list.outlined.filter((p) => !made.slice(0, i).some((m) => m.list.outlined.some((q) => q.page === p.page && touch(q.box, p.box, -1))) && !made.some((m) => m.list.pieces.some((q) => !q.out && q.page === p.page && touch(q.box, p.box, -1))));
    if (bare.length) asks.push({ ...about, ask: true, places: bare.map((p) => ({ page: p.page, box: p.box })), holds: [], text: `${n(bare.length, "panel")} beside the others ${bare.length === 1 ? "is" : "are"} only outlined, without the color: ${sizesText(bare)}. ${bare.length === 1 ? "Does it" : "Do they"} belong to this order? I left ${bare.length === 1 ? "it" : "them"} out.${bare.length < list.outlined.length ? "" : withThem(bare.length, sheets[i].outlined, made[i].stock?.sheets)}` });
    for (const q of list.repeats) {
      const those = list.pieces.filter((p) => !p.out && q.b.keys.includes(p.key));
      const [a, b] = [sheet(q.a.page), sheet(q.b.page)];
      const same = { leave: q.b.keys, color: made[i].color };
      if (q.mark) {
        asks.push({ ...about, ask: true, same, places: [q.a, q.b].map(({ page, box }) => ({ page, box })), holds: uniq([...q.a.keys, ...q.b.keys]), text: `${a === b ? `On ${a}` : `On ${a} and ${b}`} panel ${q.mark} is drawn a second time on its own, as details are. Is it the same panel, so that it is needed once? For now I counted both.` });
        continue;
      }
      asks.push({ ...about, ask: true, same, places: [q.a, q.b].map(({ page, box }) => ({ page, box })), holds: uniq([...q.a.keys, ...q.b.keys, ...keys(usedOn(list).filter((p) => [q.a, q.b].some((s) => s.page === p.page && touch(s.box, p.box, 0))))]), text: `${a === b ? `Two places on ${a}` : `${a} and ${b} both`} seem to show the same part of a wall, at grid line${q.grids.length > 1 ? "s" : ""} ${listed(q.grids)}. Is it one wall, so that its panels are needed once? For now I counted both. If it is one, the ${n(those.length, "panel")} on ${a === b ? "the second place" : b} ${those.length === 1 ? "goes" : "go"} out (${listed(uniq(those.map((p) => p.id)))}, ${areaText(those.reduce((s, p) => s + p.face, 0), units)}).${list.repeats.length > 1 ? "" : fewer(sheets[i].once, made[i].stock?.sheets)}` });
    }
    const used = list.pieces.filter((p) => !p.out);
    const thin = list.checks.find((c) => c.kind === "thin");
    if (thin) {
      const those = used.filter((p) => Math.min(p.width, p.height) < 100);
      asks.push({ ...about, ask: true, places: placesOf(those), holds: keys(beside(list, those)), text: `${n(those.length, "piece")} (${listed(uniq(those.map((p) => p.id)))}) ${those.length === 1 ? "is" : "are"} narrower than ${units === "in" ? '4"' : "100 mm"}. Cut ${those.length === 1 ? "it" : "them"} like that, or move a joint?` });
    }
    const between = list.checks.find((c) => c.kind === "between");
    const doubts = new Map<string, CutPiece[]>();
    for (const p of used) if (p.doubt) (doubts.get(reasonOf(p.doubt)) ?? doubts.set(reasonOf(p.doubt), []).get(reasonOf(p.doubt))!).push(p);
    for (const [why, ps] of doubts) {
      // Asked above already, with both sizes.
      if (ps.every((p) => list.differ.some((d) => d.pieces.includes(p.key)))) continue;
      const long = /^(Longer than a full panel, which is .*?)\. /.exec(why);
      if (long) asks.push({ ...about, ask: true, places: placesOf(ps), holds: keys(ps), text: `${n(ps.length, "panel")} (${listed(uniq(ps.map((p) => p.id)))}) ${ps.length === 1 ? "is" : "are"} drawn longer than a full panel, which is ${long[1].slice(long[1].indexOf("which is ") + 9)}. Where does the joint go?` });
      else know.push({ ...about, ask: false, places: placesOf(ps), holds: keys(ps), text: `Not sure about ${n(ps.length, "panel")} (${listed(uniq(ps.map((p) => p.id)))}). ${why}` });
    }
    const own = new Set(["two-kinds", "between", "first", "scale", "page-out"]);
    for (const c of list.checks) {
      if (c.kind && !own.has(c.kind)) continue;
      // The first check tells the scale once, and which pages can't be read.
      if (c.kind === "scale" && first.findings.some((f) => f.kind === "scale" && f.places.some((p) => p.page === c.page))) continue;
      if (c.kind === "page-out" && first.findings.some((f) => ["scan", "no-text", "scale"].includes(f.kind) && f.places.some((p) => p.page === c.page))) continue;
      const places = c.page && c.box ? [{ page: c.page, box: c.box }] : [];
      const holds = c.kind === "first" || c.unsure === "all" ? keys(usedOn(list)) : (c.keys ?? (c.unsure ? keys(usedOn(list).filter((p) => p.page === c.page)) : []));
      if (c === between) asks.push({ ...about, ask: true, places, holds, text: c.text.replace("The nearer one is in the list; ask for the true size before you order: ", "I used the nearer one. What are the true sizes? ") });
      else if (c.kind === "first") asks.push({ ...about, ask: true, places, holds, text: c.text.replace(/ was to get.*$/, " should be one of the first panel numbers, but I find no plain panel of that size. Which size do you mean?") });
      else know.push({ ...about, ask: false, places, holds, text: c.text });
    }
    // The same on every page is one line.
    for (const kind of ["area-out", "loose"] as const) {
      const those = list.checks.filter((c) => c.kind === kind);
      if (!those.length) continue;
      const places = those.flatMap((c) => (c.page && c.box ? [{ page: c.page, box: c.box }] : []));
      know.push({ ...about, ask: false, places, holds: [], text: those.length === 1 ? those[0].text : kind === "loose" ? `${those.length} pages show some of this color where no panel was made out: ${those.map((c) => /^Page \d+ shows .*? of this color/.exec(c.text)![0].replace(" of this color", "").replace("shows ", "")).join(", ")}. The largest piece of each is marked.` : those.map((c) => c.text).join(" ") });
    }
  }

  // ---- Panels that no full sheet is large enough for, and folds in places that a rule for four sides says nothing about ----
  for (const { name, list, stock } of made) {
    const about = several ? { about: name } : {};
    const wide = new Set(stock?.tooLarge.filter((t) => !t.turned || list.stock!.turn !== undefined).map((t) => stock.pieces[t.piece].id));
    const large = usedOn(list).filter((p) => wide.has(p.id));
    if (large.length) asks.push({ ...about, ask: true, places: placesOf(large), holds: keys(large), text: `${n(large.length, "panel")} (${listed(uniq(large.map((p) => p.id)))}) ${large.length === 1 ? "does" : "do"} not fit on a full sheet of ${sheetText(list.stock!, units)}, as pieces may lie. Is there a larger sheet, or where does a joint go?` });
    const odd = new Set(folds(list) ? list.sizes.filter((s) => !s.rect).map((s) => s.id) : []);
    const cut = usedOn(list).filter((p) => odd.has(p.id));
    if (cut.length) asks.push({ ...about, ask: true, places: placesOf(cut), holds: keys(cut), text: `${n(cut.length, "panel")} (${listed(uniq(cut.map((p) => p.id)))}) ${cut.length === 1 ? "has" : "have"} a notch or a slanted edge. Do the edges there fold back too, and by how much? The cut size is the rectangle around the face, with the folds of its four sides.` });
  }

  for (const { name, list } of made) {
    const { odd, profile, fasteners } = edgeCount(list);
    // Said already, one way or the other.
    if (list.hardware.noNotches !== undefined) continue;
    const what = [...(odd.profile ? ["the profile"] : []), ...(odd.fasteners ? ["the fasteners"] : [])];
    if (!what.length) continue;
    const ids = new Set(list.sizes.filter((s) => !s.rect).map((s) => s.id));
    const those = usedOn(list).filter((p) => ids.has(p.id));
    asks.push({ ...(several ? { about: name } : {}), ask: true, places: placesOf(those), holds: [], text: `${n(those.length, "panel")} (${listed(uniq(those.map((p) => p.id)))}) ${those.length === 1 ? "has" : "have"} a notch or a slanted edge. Does ${what.join(" and do ")} ${NOTCH_ASK} I counted them there. Without them it is ${[...(odd.profile ? [`${runText(profile! - odd.profile, units)} of profile instead of ${runText(profile!, units)}`] : []), ...(odd.fasteners ? [`${fasteners! - odd.fasteners} fasteners instead of ${fasteners}`] : [])].join(" and ")}.` });
  }

  for (const q of site) (q.ask ? asks : know).push(q);
  // Two colors that count one panel would each cut it, so it waits.
  if (job.cuts) {
    for (const [i, a] of made.entries()) for (const b of made.slice(i + 1)) {
      const twice = samePlaces(a.list, b.list);
      if (twice.length) know.push({ ask: false, places: placesOf(twice.map(([p]) => p)), holds: keys(twice.flat()), text: `${n(twice.length, "panel")} of ${a.name} ${twice.length === 1 ? "lies" : "lie"} at the same place as panels of ${b.name}, so ${twice.length === 1 ? "it would be" : "they would be"} cut in both colors. Leave ${twice.length === 1 ? "it" : "them"} out of one of the two.` });
    }
  }

  // ---- Rules that nobody gave. What all colors lack is one question ----
  const lacking = (no: (l: CutList, m: Made) => boolean, say: string | ((those: Made[]) => string), holds: boolean | ((m: Made) => CutPiece[]) = true) => {
    const those = made.filter((m) => no(m.list, m));
    if (!those.length) return;
    const text = typeof say === "string" ? say : say(those);
    asks.push({ ask: true, places: [], holds: holds ? those.flatMap((m) => keys(holds === true ? usedOn(m.list) : holds(m))) : [], text: those.length < made.length ? `${listed(those.map((m) => m.name))}: ${text}` : text });
  };
  lacking((l) => !l.fold, `${FOLD_ASK} For now the cut size is only the visible face.`);
  // Whether the grooves move is only for the cutting files.
  if (job.cuts) lacking((l, m) => folds(l) && bendOf(m, job) === undefined, `${BEND_ASK} A test bend at the shop shows it. For now nothing is taken off, and the grooves lie on the edges of the face.`);
  for (const { name, list, color, unnamed } of made) if (unnamed) asks.push({ ...(several ? { about: name } : {}), ask: true, places: placesOf(usedOn(list).slice(0, 1)), holds: [], text: `The sheets don't name the color ${color}. ${NAME_ASK} It goes on the labels and lists.` });
  lacking((l) => !l.stock, "What size are the full sheets? Then I can count how many to buy.");
  lacking((l) => !!l.stock && l.stock.turn === undefined, "May pieces be turned on the full sheet, or does the finish have a direction? For now all lie the same way.");
  /** What an answer changes, for every color it changes something for. */
  const shifts = (of: "trim" | "gap") => made.flatMap(({ name }, i) => (sheets[i][of]?.ask ? [` ${several ? `${name}: ` : ""}${sheets[i][of]!.ask}`] : [])).join("");
  const most = units === "in" ? 50.8 : 50;
  const tight = ({ list, stock }: Made) => {
    const { width: w, height: h, turn } = list.stock!;
    const fits = (a: number, b: number) => a <= w - 2 * most && b <= h - 2 * most;
    const ids = new Set(stock?.pieces.filter((p) => !fits(p.width, p.height) && (turn === false || !fits(p.height, p.width))).map((p) => p.id));
    return stock ? usedOn(list).filter((p) => ids.has(p.id)) : usedOn(list);
  };
  lacking((l) => !!l.stock && l.stock.gap === undefined, `How much space does the cutter need between two pieces? For now I left ${units === "in" ? '1/4"' : "6 mm"}.${shifts("gap")}`, false);
  // Trimming only changes panels that are nearly as large as the sheet, and those only where a lot comes off.
  lacking((l) => !!l.stock && !trimOf(l.stock), `${TRIM_ASK} For now I took nothing off.${shifts("trim")}`, tight);
  lacking((l) => l.waste === null, "Should I add anything for waste or spare panels? For now there is none.", false);
  // None of these changes a panel, so they hold none.
  lacking((l) => l.hardware.profile === undefined, (those) => `${PROFILE_ASK} Does every panel have its own, or do two panels share one in the joint? All edges together are ${runText(those.reduce((s, m) => s + edgeCount(m.list).edge, 0), units)}. For now no profile is counted.`, false);
  lacking((l) => Array.isArray(l.hardware.profile) && l.hardware.profile.length > 0 && l.hardware.stick === undefined, `${STICK_ASK} Then I can count how many to order.`, false);
  lacking((l) => edgeCount(l).missing.length > 0, (those) => `${FASTENER_ASK} I still need to know ${listed(uniq(those.flatMap((m) => edgeCount(m.list).missing)))}. That comes from the maker of the panel system or the engineer, as it depends on the wind and the wall. For now none are counted.`, false);
  // General ones first, then color by color.
  const general = asks.filter((q) => !q.about);
  const { open, settled } = stillOpen([...general, ...asks.filter((q) => q.about), ...know], job);
  return { items: open.map((q, i) => ({ no: i + 1, ...q })), settled };
}

/** How much of the larger one two places share, 0 to 1. */
export function shareOf(a: Box, b: Box): number {
  const [w, h] = [Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX), Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)];
  const both = Math.max(0, w) * Math.max(0, h);
  const area = (q: Box) => (q.maxX - q.minX) * (q.maxY - q.minY);
  return both ? both / (area(a) + area(b) - both) : 0;
}
/** Without what is settled. An answer about a panel that has changed since then counts no more, and neither does a tick where an amount is needed. */
export function stillOpen<Q extends Omit<JobItem, "no">>(all: Q[], job: Pick<PanelJob, "answered" | "reopen">): { open: Q[]; settled: string[] } {
  const done = new Set(job.answered);
  const changed = (q: Q) => q.places.some((p) => job.reopen?.some((r) => r.page === p.page && shareOf(r.box, p.box) > 0.8));
  const stays = (q: Q) => (q.ask ? needsAmount(q.text) : !q.holds.length) || !done.has(wordingOf(q)) || changed(q);
  const open = all.filter(stays);
  return { open, settled: all.filter((q) => !open.includes(q)).map(wordingOf) };
}

/** What a line of a changed state looks like, for the numbers that an answer set free. */
const freed = (was: JobResult["colors"][number], now: JobResult["colors"][number]) => now.sizes.filter((s) => { const old = was.sizes.find((q) => q.id === s.id); return !!old?.waiting && !s.waiting; }).map((s) => s.id);

/** Numbered lines, with the type and color above those that are about one. */
const linesOf = (items: Omit<JobItem, "holds">[]) => items.flatMap((q, i) => [...(q.about !== items[i - 1]?.about ? [...(i ? [""] : []), ...(q.about ? [`${q.about}:`] : [])] : []), `${q.no}. ${q.text}`]);
export function questionsOf(items: Omit<JobItem, "holds">[], pdf: string): string {
  const asks = items.filter((q) => q.ask);
  if (!asks.length) return "";
  const marked = asks.some((q) => q.places.length);
  return `${asks.length === 1 ? "One question" : `${asks.length} questions`} about ${pdf}${marked ? `. The numbers are marked on "${MARKED_FILE}"` : ""}:\n\n${linesOf(asks).join("\n")}\n`;
}

/** What is different from the last run, in lines. */
export function changesOf(before: JobResult, now: JobResult, units: SheetUnits): string[] {
  const out: string[] = [];
  for (const c of now.colors) {
    const was = before.colors.find((q) => q.color === c.color);
    if (!was) {
      out.push(`${c.name}: new, ${n(c.panels, "panel")}.`);
      continue;
    }
    if (was.panels !== c.panels) out.push(`${c.name}: ${n(c.panels, "panel")}, before ${was.panels}.`);
    if (Math.abs(was.face - c.face) > 600) out.push(`${c.name}: ${areaText(c.face, units)} of face, before ${areaText(was.face, units)}.`);
    if (was.sheets !== c.sheets) out.push(`${c.name}: ${c.sheets === undefined ? "no full sheets counted" : n(c.sheets, "full sheet")}, before ${was.sheets ?? "not counted"}.`);
    // The sizes below are those of the visible face, so a fold changes none of them.
    for (const [k, what] of [["fold", "folded edges"], ["waste", "waste"]] as const) if (was[k] !== undefined && was[k] !== c[k]) out.push(`${c.name}: ${what} ${c[k]}, before ${was[k]}${k === "fold" ? ", so the cut sizes are others" : ""}.`);
    const run = (v?: number | null) => (v === null || v === undefined ? "not counted" : `${+inRun(v, units).toFixed(1)} ${runUnit(units)}`);
    if (was.profile !== undefined && c.profile !== undefined && run(was.profile) !== run(c.profile)) out.push(`${c.name}: edge profile ${run(c.profile)}, before ${run(was.profile)}.`);
    if (was.fasteners !== undefined && c.fasteners !== undefined && was.fasteners !== c.fasteners) out.push(`${c.name}: fasteners ${c.fasteners ?? "not counted"}, before ${was.fasteners ?? "not counted"}.`);
    if (was.waiting !== undefined && c.waiting !== undefined && was.waiting !== c.waiting) {
      const no = freed(was, c);
      out.push(`${c.name}: ${n(c.waiting, "panel")} ${c.waiting === 1 ? "waits" : "wait"} for an answer, before ${was.waiting}.${no.length ? ` Without an open question now: ${listed(no, 20)}.` : ""}`);
    }
    if (was.released !== undefined && was.released !== c.released) out.push(`${c.name}: ${n(c.released ?? 0, "panel")} released by you, before ${was.released}.`);
    const size = (s: { width: number; height: number }) => `${lengthText(s.width, units)} x ${lengthText(s.height, units)}`;
    const lines: string[] = [];
    for (const s of c.sizes) {
      const old = was.sizes.find((q) => q.id === s.id);
      if (!old) lines.push(`${s.id} is new: ${s.count} of ${size(s)}`);
      else if (Math.abs(old.width - s.width) > 0.1 || Math.abs(old.height - s.height) > 0.1) lines.push(`${s.id} is ${size(s)}, before ${size(old)}`);
      else if (old.count !== s.count) lines.push(`${s.id}: ${s.count}, before ${old.count}`);
    }
    for (const s of was.sizes) if (!c.sizes.some((q) => q.id === s.id)) lines.push(`${s.id} is gone (${s.count} of ${size(s)})`);
    out.push(...lines.map((l) => `${c.name}: ${l}.`));
  }
  for (const q of before.colors) if (!now.colors.some((c) => c.color === q.color)) out.push(`${q.name}: no longer in the job.`);
  return out;
}

interface Told {
  approval: string[];
  job: PanelJob;
  first: FirstCheck;
  made: Made[];
  empty: { name: string; problem: string }[];
  sheets: Else[];
  items: JobItem[];
  units: SheetUnits;
  others: string[];
  opens: ColorState[];
  labels: PaperLists["labels"];
  site: string[];
  notes: string[];
  files: string[];
  result: JobResult;
}
/** The page to read first: what came out, what it stands on, and what is open. */
function summaryOf({ job, made, empty, sheets, items, units, others, opens, labels, site, notes, files, result, approval }: Told): string {
  const out: string[] = [`Panel job: ${job.pdf}`, "", CUT_WARNING, ""];
  const [asks, know] = [items.filter((q) => q.ask), items.filter((q) => !q.ask && !q.approval)];
  for (const [i, { name, list, stock }] of made.entries()) {
    const unsure = list.sizes.reduce((s, q) => s + q.unsure, 0);
    out.push(name.toUpperCase(), `  ${n(list.count, "panel")} in ${n(list.sizes.length, "size")}, ${areaText(list.face, units)} of visible face.${unsure ? ` ${n(unsure, "panel")} ${unsure === 1 ? "is" : "are"} not certain (red outline).` : ""}`);
    const walls = wallsOf([{ name, list }]);
    if (walls.length > 1) for (const w of walls) out.push(`    ${w.name}: ${n(w.panels, "panel")}, ${areaText(w.face, units)}`);
    if (stock) out.push(`  To buy: ${n(stock.sheets, "full sheet")} of ${sheetText(stock.asked, units)}.${sheets[i].hatched !== null && sheets[i].hatched !== stock.sheets ? ` ${sheets[i].hatched} if the hatched pieces belong to the job too.` : ""}${sheets[i].outlined !== null && sheets[i].outlined !== stock.sheets ? ` ${sheets[i].outlined} if the outlined panels without color do.` : ""}${sheets[i].once !== null && sheets[i].once !== stock.sheets ? ` ${sheets[i].once} if what seems to be drawn twice counts once.` : ""}${stock.sheets && !trimOf(stock.asked) ? ` NOT FINAL: nobody said how much is trimmed off the edges of a sheet. ${sheets[i].trim?.short ?? ""}`.trimEnd() : ""}`);
    const material = materialOf(name, list.said);
    if (material) {
      const { all, heaviest } = listWeight(list, material);
      out.push(`  Weight, an estimate: ${weightText(all, units)} in all, the heaviest panel ${weightText(heaviest, units)}. Taken as ${material.words}, sheet only.${list.fold ? "" : " Folded edges are not in it."}`);
    } else out.push(`  ${NO_MATERIAL}`);
    out.push(`  Folded edges: ${list.fold ? `${foldText(list.fold, units)}, as given` : "NOT GIVEN, so the cut size is only the visible face"}.`, `  Waste: ${list.waste === null ? "NOT GIVEN, none added" : `${list.waste}%, as given`}.`);
    const edges = edgeCount(list);
    const [waiting, notch] = [totalOf(opens[i].sizes).waiting, items.some((q) => q.text.includes(NOTCH_ASK) && (!q.about || q.about === name))];
    const open = (k: number | null, odd: number | null) => { const why = [...(notch && odd ? ["the notches and slanted edges are still a question"] : []), ...(waiting ? [`${n(waiting, "panel")} ${waiting === 1 ? "waits" : "wait"} for an answer that can change ${waiting === 1 ? "its" : "their"} size`] : [])]; return k && why.length ? ` NOT FINAL: ${why.join(", and ")}.` : ""; };
    out.push(`  Edges: ${edges.notes.edge}`, `  Edge profile: ${edges.notes.profile}${open(edges.profile, edges.odd.profile)}`, `  Fasteners: ${edges.notes.fasteners}${open(edges.fasteners, edges.odd.fasteners)}`);
    // The first note is the number itself.
    if (stock) out.push(...stock.notes.slice(1).filter((s) => !/^Folded edges were not given/.test(s)).map((s) => `  ${s}`));
    out.push("");
  }
  for (const e of empty) out.push(`${e.name.toUpperCase()}`, `  ${e.problem}`, "");
  if (others.length) out.push(`Also in the color key, but not in this job: ${others.join("; ")}.`, "");
  if (job.before) {
    const lines = changesOf(job.before, result, units);
    out.push("CHANGED SINCE THE LAST RUN", ...(lines.length ? lines.map((l) => `  ${l}`) : ["  Nothing in the counts, sizes, folds and numbers."]), "");
  }
  const recalled = recalledIn({ lists: made.map(({ name }, i) => ({ name, open: opens[i] })) });
  if (recalled.length) out.push("STOP: RELEASED PANELS HAVE CHANGED", ...recalled.map((l) => `  ${l}`), "");
  if (approval.length) out.push("APPROVAL", ...approval.map((l) => `  ${l}`), "");
  out.push("WHAT WAITS FOR AN ANSWER");
  for (const [i, { name, list }] of made.entries()) {
    out.push(`  ${made.length > 1 ? `${name}. ` : ""}${countText(totalOf(opens[i].sizes))}`);
    out.push(...holdLines(items, list.pieces.flatMap((p) => (p.out ? [] : [{ key: p.key, name: p.id }]))).map((l) => `    ${l}`));
  }
  out.push(`  ${NOT_RIGHT}`, "");
  out.push(asks.length ? `TO ASK: ${n(asks.length, "question")}, in "${QUESTIONS_FILE}".` : "TO ASK: nothing was found.");
  if (job.answered?.length) out.push(`  ${n(job.answered.length, "question")} marked as answered ${job.answered.length === 1 ? "is" : "are"} left out.`);
  if (site.length) out.push("", "MEASURED ON SITE", ...site.map((l) => `  ${l}`));
  out.push("", "LABELS AND LISTS PER WALL", ...labels.map((l) => `  "${labelsFile(l.name)}": ${n(l.labels, "label")}, one for every panel, on ${n(l.sheets, "sheet")}. Print at actual size (100%) on ${labelSheet(units, job.labelPreset)}. Every state starts on a sheet of its own, so you can print only the released ones.`), "  Stick a label on with its arrow to the top of the panel as it hangs. Its small picture shows the panel from the front.", `  "${WALLS_FILE}": every wall with its panels, to write in how many are cut, packed and hung.`);
  out.push("", "LOOK AT THIS YOURSELF", ...(know.length ? linesOf(know).map((l) => (l ? `  ${l}` : l)) : ["  Nothing was found."]), `  ${CHECK_WARNING}`, "", "FILES", ...files.map((f) => `  ${f}`), ...(notes.length ? ["", ...notes] : []));
  return `${out.join("\n")}\n`;
}
