// `tcad job` and Save Whole Job in the cut list window: everything a panel job needs from one run. The PDF and the rules of
// whoever gave the job go in; the cut lists, marked sheets, sheet layouts and the questions to send back come out.
//
// Counting, checking and laying out are done elsewhere (cutList, firstCheck, cutStock). Here they are put together: every
// question once, with the number it has on the marked page, and in words what was given, what is assumed, and what is not known.
import { type CutFixes, type CutFold, type CutStock, SIDES, firstOf, secondOf } from "../kernel/cutFixes";
import type { Box } from "../kernel/colorFaces";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import type { Cell, Sheet } from "../io/xlsx";
import { type CutDiffer, type CutList, type CutListOptions, type CutNumber, type CutPage, type CutPiece, CutListProblem, NO_KEY, type SheetColor, areaText, colorNamed, foldText, hexOf, isHatched, makeCutList, nameOf, namedColors, reasonOf, sheetColors, togetherLists, wordsOf } from "./cutList";
import { CUT_WARNING, allWorkbook, cutMarkedPdf, cutWorkbook, fileStem } from "./cutListFiles";
import { type StockCount, sheetText, stockSoon } from "./cutStock";
import { stockPdf } from "./cutStockFiles";
import { CHECK_WARNING, type FirstCheck, type Place, firstCheck } from "./firstCheck";
import { firstCheckPdf } from "./firstCheckFiles";

/** What was said about cutting. What is missing was not said, and is a question. */
export interface JobRules {
  fold?: CutFold;
  waste?: number;
  stock?: CutStock;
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
  /** Panels that changed since the answers were given: a question about one of them is asked again. */
  reopen?: Place[];
  /** Corrections, and the numbers that panels have already. */
  fixes?: CutFixes;
  numbers?: (color: string) => CutNumber[];
  /** How many pages the PDF has, when only some are read. */
  total?: number;
  /** What the last run came to. */
  before?: JobResult;
}
/** What one run came to, to say at the next one what is different. */
export interface JobResult {
  colors: { color: string; name: string; panels: number; face: number; sheets?: number; /** In words. Missing in jobs of older versions. */ fold?: string; waste?: string; sizes: { id: string; width: number; height: number; count: number }[] }[];
}
export interface JobItem {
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
  lists: { color: string; name: string; list: CutList; stock: StockCount | null; numbers: CutNumber[] }[];
  items: JobItem[];
  /** Answered questions that would have come again. */
  settled: string[];
  message: string;
  summary: string;
  result: JobResult;
  /** Names of colors in the color key that were not part of the job. */
  others: string[];
}

export const QUESTIONS_FILE = "Questions to send.txt";
export const SUMMARY_FILE = "Read this first.txt";
export const MARKED_FILE = "Questions marked.pdf";
/** Where a written size is off by less than this, mm, or more places than that are, they are one question together. */
const SMALL_OFF = 12.7;
const MOST_DIFFER = 6;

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
/** Titles come in capitals. */
const wallWords = (t: string) => t.toLowerCase().replace(/(^|[\s-])[a-z]/g, (c) => c.toUpperCase());

interface Made {
  color: string;
  name: string;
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
    return { of, color: fit[0], name: plainName(of.name ?? fit[0].name ?? hexOf(fit[0].rgb)) };
  });
  const twice = out.find((c, i) => out.some((q, k) => k < i && wordsOf(q.color) === wordsOf(c.color)));
  if (twice) throw new CutListProblem(`"${twice.of.color}" is in the job twice.`);
  return out;
}

/** How the panels of one color are counted: its own rules go before those of the job. */
export function listOptions(job: PanelJob, of: JobColor, color: SheetColor): CutListOptions {
  return { ...pick(job), ...pick(of), ...((of.scale ?? job.scale) ? { scale: of.scale ?? job.scale } : {}), ...(of.skip ? { skip: of.skip } : {}), ...(of.keep ? { keep: of.keep } : {}), ...(job.fixes ? { fixes: job.fixes } : {}), numbers: job.numbers?.(wordsOf(color)) ?? [] };
}

/** The sheets needed when some answers are yes. Null for what there is nothing of, or without a sheet size. */
interface Else {
  /** Hatched pieces, and panels that are only outlined, belong to the job as well. */
  hatched: number | null;
  outlined: number | null;
  /** Parts of a wall that are drawn twice count once. */
  once: number | null;
}
async function otherwise(list: CutList, stop?: () => boolean): Promise<Else> {
  const twice = new Set(list.repeats.flatMap((q) => q.b.keys));
  return {
    hatched: await sheetsWith(list, list.pieces.filter(isHatched), new Set(), stop),
    outlined: await sheetsWith(list, list.outlined.map((p) => ({ width: p.width, height: p.height, face: p.width * p.height })), new Set(), stop),
    once: await sheetsWith(list, [], twice, stop),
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
  const made: Made[] = [];
  const empty: { name: string; problem: string }[] = [];
  for (const { of, color, name } of picked) {
    const rules: JobRules = { ...pick(job), ...pick(of) };
    try {
      const list = makeCutList(pages, color, listOptions(job, of, color));
      if (!list.count) throw new CutListProblem("No panels were counted.");
      const stock = await stockSoon(list, stop);
      if (stock === undefined) return undefined;
      made.push({ color: wordsOf(color), name, list, stock, rules, numbers: list.pieces.flatMap((p) => (p.out ? [] : [{ key: p.key, id: p.id, width: p.width, height: p.height }])) });
    } catch (e) {
      // One of several colors without panels is something to know, not the end of the job.
      if (!(e instanceof CutListProblem) || !several) throw e;
      empty.push({ name, problem: e.message });
    }
  }
  if (!made.length) throw new CutListProblem(`No panels were found in any color of this job. ${empty[0]?.problem ?? ""}`.trim());

  const said = made.flatMap(({ list: l }) => [...(l.fold ? SIDES.flatMap((k) => [l.fold![k], firstOf(l.fold!, k), secondOf(l.fold!, k)]) : []), ...(l.stock ? [l.stock.width, l.stock.height, l.stock.gap ?? 0, l.stock.margin ?? 0] : [])]).filter((v) => v > 0);
  const first = firstCheck(pages, job.asked, job.total ?? pages.length, { sizes: said, prefix: made[0].rules.prefix ?? "P-" });
  const elses: Else[] = [];
  for (const m of made) elses.push(await otherwise(m.list, stop));
  if (stop()) return undefined;

  const { items, settled } = itemsOf(first, made, elses, several, job);
  const { units } = made[0].list;
  const message = questionsOf(items, job.pdf);
  const result: JobResult = { colors: made.map(({ color, name, list, stock }) => ({ color, name, panels: list.count, face: Math.round(list.face), ...(stock ? { sheets: stock.sheets } : {}), fold: list.fold ? foldText(list.fold, list.units) : "not given", waste: list.waste === null ? "not given" : `${list.waste}%`, sizes: list.sizes.map((s) => ({ id: s.id, width: +s.width.toFixed(2), height: +s.height.toFixed(2), count: s.count })) })) };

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
  const tab: Sheet[] = asks.length ? [{ name: "Questions", widths: [8, 10, 120], rows: [["No.", "Page", "Question, with its number on the marked PDF"], ...asks] }] : [];
  // One color of several without panels is on the list of all as well.
  if (several) put("All colors cut list.xlsx", allWorkbook(togetherLists(pages, picked.map((c) => ({ color: c.color, name: c.name, list: made.find((m) => m.color === wordsOf(c.color))?.list ?? null, ...(empty.find((e) => e.name === c.name) ?? {}) })), job.fixes, job.colors.length > 0), tab));
  else put(`${fileStem(made[0].name)} cut list.xlsx`, cutWorkbook(made[0].list, made[0].name, tab));
  for (const m of made) {
    const marked = cutMarkedPdf(bytes, m.list, m.name);
    put(`${fileStem(m.name)} marked up.pdf`, marked.pdf);
    notes.push(...marked.notes);
    if (m.stock?.sheets) put(`${fileStem(m.name)} sheet layouts.pdf`, stockPdf(m.list, m.name, m.stock));
  }
  if (items.some((q) => q.places.length)) put(MARKED_FILE, firstCheckPdf(bytes, items.map(({ no, text, ask, places }) => ({ no, kind: "asked" as const, text, places, ...(ask ? { ask: text } : {}) }))).pdf);
  if (message) put(QUESTIONS_FILE, message);
  const used = new Set(picked.map((p) => wordsOf(p.color)));
  const others = job.colors.length ? namedColors(pages).filter((c) => !used.has(wordsOf(c))).map((c) => plainName(nameOf(c))) : [];
  const summary = summaryOf({ job, first, made, empty, sheets: elses, items, units, others, notes: uniq(notes), files: files.map((f) => f.name), result });
  files.unshift({ name: SUMMARY_FILE, data: summary });
  return { files, lists: made.map(({ rules: _r, ...m }) => m), items, settled, message, summary, result, others };
}
const pick = (r: JobRules): JobRules => Object.fromEntries((["fold", "waste", "stock", "first", "prefix"] as const).flatMap((k) => (r[k] === undefined ? [] : [[k, r[k]]])));

/** Everything to ask and to look at, once. */
function itemsOf(first: FirstCheck, made: Made[], sheets: Else[], several: boolean, job: PanelJob): { items: JobItem[]; settled: string[] } {
  const { units } = first;
  const say = (mm: number) => lengthText(mm, units);
  const asks: Omit<JobItem, "no">[] = [];
  const know: Omit<JobItem, "no">[] = [];
  const sheet = (page: number) => first.pages.find((p) => p.page === page)?.sheet ?? `page ${page}`;
  const differs = made.flatMap(({ list }) => list.differ);

  const sizesText = (ps: { width: number; height: number }[]) => {
    const sizes = new Map<string, number>();
    for (const p of ps) sizes.set(`${say(p.width)} x ${say(p.height)}`, (sizes.get(`${say(p.width)} x ${say(p.height)}`) ?? 0) + 1);
    return listed([...sizes].map(([size, k]) => (k > 1 ? `${k} of ${size}` : size)), 9);
  };
  const withThem = (k: number, then: number | null, now?: number) => (then === null || now === undefined ? "" : then === now ? ` With ${k === 1 ? "it" : "them"} the number of full sheets stays at ${now}.` : ` With ${k === 1 ? "it" : "them"} it takes ${then} full sheets instead of ${now}.`);
  const fewer = (then: number | null, now?: number) => (then === null || now === undefined ? "" : then === now ? ` The number of full sheets stays at ${now}.` : ` Then it takes ${then} full sheets instead of ${now}.`);
  /** Whether a place has panels of this job that count. */
  const counted = (p: Place) => made.some(({ list }) => list.pieces.some((q) => !q.out && q.page === p.page && touch(q.box, p.box, 0)));

  for (const f of first.findings) {
    // A wall on two sheets is asked with the panels that would go, or is settled when only one of the two still counts.
    if (f.kind === "same-area" && (!f.places.every(counted) || made.some(({ list }) => list.repeats.some((r) => [r.a, r.b].every((s) => f.places.some((p) => p.page === s.page && touch(p.box, s.box, 0))))))) continue;
    // The cut list finds the same places with the number of the panel.
    if (f.kind === "size-differs" && f.places.length && f.places.every((p) => differs.some((d) => d.page === p.page && f.text.includes(say(d.written)) && (touch(d.box, p.box) || alongside(d, p.box))))) continue;
    if (f.ask) asks.push({ ask: true, text: f.ask, places: f.places });
    else know.push({ ask: false, text: f.text, places: f.places });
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
    const boxes = (g: CutDiffer[]) => g.flatMap((d) => placesOf(list.pieces.filter((p) => d.pieces.includes(p.key))));
    const usedOf = (d: CutDiffer) => (Math.abs(d.used - d.written) < 0.1 ? "written" : "drawn");
    for (const g of single) {
      const [d] = g;
      const ids = uniq(g.map((q) => q.id));
      const count = g.reduce((s, q) => s + q.pieces.length, 0);
      asks.push({ ...about, ask: true, places: boxes(g), text: `${wall(g)}: ${count === 1 ? `panel ${ids[0]} is` : `${n(count, "panel")} (${listed(ids)}) are`} drawn ${say(d.drawn)} ${d.side === "height" ? "high" : "wide"}, but the size written there is ${say(d.written)}. Which one is right? I used the ${usedOf(d)} size.` });
    }
    const rest = groups.slice(single.length);
    if (rest.length) asks.push({ ...about, ask: true, places: rest.flatMap(boxes), text: `${single.length ? `On ${rest.length} more places` : `On ${rest.length} places`} a size is written that is not what is drawn: ${rest.slice(0, 6).map(([d]) => `${d.id} ${say(d.written)} written, ${say(d.drawn)} drawn`).join("; ")}${rest.length > 6 ? `; and ${rest.length - 6} more` : ""}. Which ones are right? I used the size in the column "In the list". The spreadsheet has all of them on the tab "Written or drawn".` });

    // ---- What the list left out or could not tell ----
    const lined = list.pieces.filter((p) => isHatched(p) && !list.areas.find((a) => a.letter === p.area)?.out);
    if (lined.length) {
      const now = made[i].stock?.sheets;
      asks.push({ ...about, ask: true, places: placesOf(lined), text: `${n(lined.length, "piece")} ${lined.length === 1 ? "is" : "are"} drawn with lines across instead of filled in: ${sizesText(lined)}. ${lined.length === 1 ? "Does it" : "Do they"} belong to this order? I left ${lined.length === 1 ? "it" : "them"} out.${withThem(lined.length, sheets[i].hatched, now)}` });
    }
    // Several colors can meet at an outline: it is one question, with the first of them.
    const bare = list.outlined.filter((p) => !made.slice(0, i).some((m) => m.list.outlined.some((q) => q.page === p.page && touch(q.box, p.box, -1))) && !made.some((m) => m.list.pieces.some((q) => !q.out && q.page === p.page && touch(q.box, p.box, -1))));
    if (bare.length) asks.push({ ...about, ask: true, places: bare.map((p) => ({ page: p.page, box: p.box })), text: `${n(bare.length, "panel")} beside the others ${bare.length === 1 ? "is" : "are"} only outlined, without the color: ${sizesText(bare)}. ${bare.length === 1 ? "Does it" : "Do they"} belong to this order? I left ${bare.length === 1 ? "it" : "them"} out.${bare.length < list.outlined.length ? "" : withThem(bare.length, sheets[i].outlined, made[i].stock?.sheets)}` });
    for (const q of list.repeats) {
      const those = list.pieces.filter((p) => !p.out && q.b.keys.includes(p.key));
      const [a, b] = [sheet(q.a.page), sheet(q.b.page)];
      asks.push({ ...about, ask: true, places: [q.a, q.b].map(({ page, box }) => ({ page, box })), text: `${a === b ? `Two places on ${a}` : `${a} and ${b} both`} seem to show the same part of a wall, at grid line${q.grids.length > 1 ? "s" : ""} ${listed(q.grids)}. Is it one wall, so that its panels are needed once? For now I counted both. If it is one, the ${n(those.length, "panel")} on ${a === b ? "the second place" : b} ${those.length === 1 ? "goes" : "go"} out (${listed(uniq(those.map((p) => p.id)))}, ${areaText(those.reduce((s, p) => s + p.face, 0), units)}).${list.repeats.length > 1 ? "" : fewer(sheets[i].once, made[i].stock?.sheets)}` });
    }
    const used = list.pieces.filter((p) => !p.out);
    const thin = list.checks.find((c) => c.kind === "thin");
    if (thin) {
      const those = used.filter((p) => Math.min(p.width, p.height) < 100);
      asks.push({ ...about, ask: true, places: placesOf(those), text: `${n(those.length, "piece")} (${listed(uniq(those.map((p) => p.id)))}) ${those.length === 1 ? "is" : "are"} narrower than ${units === "in" ? '4"' : "100 mm"}. Cut ${those.length === 1 ? "it" : "them"} like that, or move a joint?` });
    }
    const between = list.checks.find((c) => c.kind === "between");
    const doubts = new Map<string, CutPiece[]>();
    for (const p of used) if (p.doubt) (doubts.get(reasonOf(p.doubt)) ?? doubts.set(reasonOf(p.doubt), []).get(reasonOf(p.doubt))!).push(p);
    for (const [why, ps] of doubts) {
      // Asked above already, with both sizes.
      if (ps.every((p) => list.differ.some((d) => d.pieces.includes(p.key)))) continue;
      const long = /^(Longer than a full panel, which is .*?)\. /.exec(why);
      if (long) asks.push({ ...about, ask: true, places: placesOf(ps), text: `${n(ps.length, "panel")} (${listed(uniq(ps.map((p) => p.id)))}) ${ps.length === 1 ? "is" : "are"} drawn longer than a full panel, which is ${long[1].slice(long[1].indexOf("which is ") + 9)}. Where does the joint go?` });
      else know.push({ ...about, ask: false, places: placesOf(ps), text: `Not sure about ${n(ps.length, "panel")} (${listed(uniq(ps.map((p) => p.id)))}). ${why}` });
    }
    const own = new Set(["two-kinds", "between", "first", "scale", "page-out"]);
    for (const c of list.checks) {
      if (c.kind && !own.has(c.kind)) continue;
      // The first check tells the scale once, and which pages can't be read.
      if (c.kind === "scale" && first.findings.some((f) => f.kind === "scale" && f.places.some((p) => p.page === c.page))) continue;
      if (c.kind === "page-out" && first.findings.some((f) => ["scan", "no-text", "scale"].includes(f.kind) && f.places.some((p) => p.page === c.page))) continue;
      const places = c.page && c.box ? [{ page: c.page, box: c.box }] : [];
      if (c === between) asks.push({ ...about, ask: true, places, text: c.text.replace("The nearer one is in the list; ask for the true size before you order: ", "I used the nearer one. What are the true sizes? ") });
      else if (c.kind === "first") asks.push({ ...about, ask: true, places, text: c.text.replace(/ was to get.*$/, " should be one of the first panel numbers, but I find no plain panel of that size. Which size do you mean?") });
      else know.push({ ...about, ask: false, places, text: c.text });
    }
    // The same on every page is one line.
    for (const kind of ["area-out", "loose"] as const) {
      const those = list.checks.filter((c) => c.kind === kind);
      if (!those.length) continue;
      const places = those.flatMap((c) => (c.page && c.box ? [{ page: c.page, box: c.box }] : []));
      know.push({ ...about, ask: false, places, text: those.length === 1 ? those[0].text : kind === "loose" ? `${those.length} pages show some of this color where no panel was made out: ${those.map((c) => /^Page \d+ shows .*? of this color/.exec(c.text)![0].replace(" of this color", "").replace("shows ", "")).join(", ")}. The largest piece of each is marked.` : those.map((c) => c.text).join(" ") });
    }
  }

  // ---- Rules that nobody gave. What all colors lack is one question ----
  const lacking = (no: (l: CutList) => boolean, text: string) => {
    const those = made.filter((m) => no(m.list));
    if (those.length) asks.push({ ask: true, places: [], text: those.length < made.length ? `${listed(those.map((m) => m.name))}: ${text}` : text });
  };
  lacking((l) => !l.fold, "Do the panel edges fold back? If so, how much do I add on each side? For now the cut size is only the visible face.");
  lacking((l) => !l.stock, "What size are the full sheets? Then I can count how many to buy.");
  lacking((l) => !!l.stock && l.stock.turn === undefined, "May pieces be turned on the full sheet, or does the finish have a direction? For now all lie the same way.");
  lacking((l) => !!l.stock && l.stock.gap === undefined, `How much space does the cutter need between two pieces? For now I left ${units === "in" ? '1/4"' : "6 mm"}.`);
  lacking((l) => l.waste === null, "Should I add anything for waste or spare panels? For now there is none.");
  // General ones first, then color by color.
  const general = asks.filter((q) => !q.about);
  const { open, settled } = stillOpen([...general, ...asks.filter((q) => q.about)], job);
  return { items: [...open, ...know].map((q, i) => ({ no: i + 1, ...q })), settled };
}

/** How much of the larger one two places share, 0 to 1. */
export function shareOf(a: Box, b: Box): number {
  const [w, h] = [Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX), Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)];
  const both = Math.max(0, w) * Math.max(0, h);
  const area = (q: Box) => (q.maxX - q.minX) * (q.maxY - q.minY);
  return both ? both / (area(a) + area(b) - both) : 0;
}
/** Without the questions that have their answer. An answer about a panel that has changed since then counts no more. */
export function stillOpen<Q extends Omit<JobItem, "no">>(asks: Q[], job: Pick<PanelJob, "answered" | "reopen">): { open: Q[]; settled: string[] } {
  const done = new Set(job.answered);
  const changed = (q: Q) => q.places.some((p) => job.reopen?.some((r) => r.page === p.page && shareOf(r.box, p.box) > 0.8));
  const open = asks.filter((q) => !done.has(wordingOf(q)) || changed(q));
  return { open, settled: asks.filter((q) => !open.includes(q)).map(wordingOf) };
}

/** Numbered lines, with the type and color above those that are about one. */
const linesOf = (items: JobItem[]) => items.flatMap((q, i) => [...(q.about !== items[i - 1]?.about ? [...(i ? [""] : []), ...(q.about ? [`${q.about}:`] : [])] : []), `${q.no}. ${q.text}`]);
export function questionsOf(items: JobItem[], pdf: string): string {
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
  job: PanelJob;
  first: FirstCheck;
  made: Made[];
  empty: { name: string; problem: string }[];
  sheets: Else[];
  items: JobItem[];
  units: SheetUnits;
  others: string[];
  notes: string[];
  files: string[];
  result: JobResult;
}
/** The page to read first: what came out, what it stands on, and what is open. */
function summaryOf({ job, made, empty, sheets, items, units, others, notes, files, result }: Told): string {
  const out: string[] = [`Panel job: ${job.pdf}`, "", CUT_WARNING, ""];
  const [asks, know] = [items.filter((q) => q.ask), items.filter((q) => !q.ask)];
  for (const [i, { name, list, stock }] of made.entries()) {
    const unsure = list.sizes.reduce((s, q) => s + q.unsure, 0);
    out.push(name.toUpperCase(), `  ${n(list.count, "panel")} in ${n(list.sizes.length, "size")}, ${areaText(list.face, units)} of visible face.${unsure ? ` ${n(unsure, "panel")} ${unsure === 1 ? "is" : "are"} not certain (red outline).` : ""}`);
    const walls = new Map<string, { panels: number; face: number }>();
    for (const a of list.areas) if (a.pieces && !a.out) {
      const title = a.title ? wallWords(a.title) : `Area ${a.letter} on page ${a.page}`;
      const w = walls.get(title) ?? walls.set(title, { panels: 0, face: 0 }).get(title)!;
      w.panels += a.pieces;
      w.face += a.face;
    }
    if (walls.size > 1) for (const [title, w] of walls) out.push(`    ${title}: ${n(w.panels, "panel")}, ${areaText(w.face, units)}`);
    if (stock) out.push(`  To buy: ${n(stock.sheets, "full sheet")} of ${sheetText(stock.asked, units)}.${sheets[i].hatched !== null && sheets[i].hatched !== stock.sheets ? ` ${sheets[i].hatched} if the hatched pieces belong to the job too.` : ""}${sheets[i].outlined !== null && sheets[i].outlined !== stock.sheets ? ` ${sheets[i].outlined} if the outlined panels without color do.` : ""}${sheets[i].once !== null && sheets[i].once !== stock.sheets ? ` ${sheets[i].once} if walls that seem to be drawn twice count once.` : ""}`);
    out.push(`  Folded edges: ${list.fold ? `${foldText(list.fold, units)}, as given` : "NOT GIVEN, so the cut size is only the visible face"}.`, `  Waste: ${list.waste === null ? "NOT GIVEN, none added" : `${list.waste}%, as given`}.`);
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
  out.push(asks.length ? `TO ASK: ${n(asks.length, "question")}, in "${QUESTIONS_FILE}".` : "TO ASK: nothing was found.");
  if (job.answered?.length) out.push(`  ${n(job.answered.length, "question")} marked as answered ${job.answered.length === 1 ? "is" : "are"} left out.`);
  out.push("", "LOOK AT THIS YOURSELF", ...(know.length ? linesOf(know).map((l) => (l ? `  ${l}` : l)) : ["  Nothing was found."]), `  ${CHECK_WARNING}`, "", "FILES", ...files.map((f) => `  ${f}`), ...(notes.length ? ["", ...notes] : []));
  return `${out.join("\n")}\n`;
}
