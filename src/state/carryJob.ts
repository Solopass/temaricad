// A saved job goes on with a new version of its PDF. Panels that are drawn as before keep their number, what was corrected by
// hand and their holes; everything else is counted anew. The report says which panels are new, changed or gone, which numbers
// must not be cut any more, and what could not be taken along.
//
// One rule goes before all others: a panel number stands for one size and shape for good. Lists and cutting files with it may
// be out already, so a panel that changed gets a new number, and the old one is never given to another panel.
import type { Box } from "../kernel/colorFaces";
import { type CutAdd, type CutFix, type CutFixes, type SiteSize, middleOf, noFixes, panelAt, placeOf, samePanel } from "../kernel/cutFixes";
import { isImperial } from "../kernel/panels";
import { lengthText } from "../kernel/readPanels";
import { pointInRing } from "../kernel/regionOps";
import type { SheetUnits } from "../kernel/sheetDims";
import { POINT_MM } from "../kernel/sheetPage";
import { textWidth } from "../kernel/textMetrics";
import { underlayBox } from "../kernel/underlay";
import type { Vec2 } from "../kernel/vec";
import { openPage, pdfPrint } from "../io/pdfStamp";
import { plotOver } from "../io/pdfPlotter";
import type { Mark } from "../io/plot";
import { type ComparedPages, compareFiles } from "./compareFiles";
import type { Fit } from "../kernel/compareSheets";
import { type CutList, type CutListOptions, type CutNumber, type CutPage, type CutPiece, CutListProblem, colorNamed, hexOf, isRect, makeCutList, namedColors, readCutPage, sheetColors, wordsOf, type SheetColor } from "./cutList";
import { mm, numberAt, plate, words } from "./cutListFiles";
import { type JobFile, type JobInput, type HolesRun, type ListRun, type SavedJob, edgesArg, holeRules, holeSizes, holesOnPage, isHoleJob, openOf, rulesOf, runHoleJob, runListJob } from "./jobFile";
import { type HoleJobResult, marksIn } from "./holeJob";
import { findHoles, panelSize, panelsWithNumbers } from "./panelHoles";
import { type PanelJob, SUMMARY_FILE, listOptions, recalledIn } from "./panelJob";
import type { OpenPdf } from "./pdfFile";
import { sizeBefore } from "./siteSpans";
import { type SpanNumber, siteName } from "./siteSizes";
import { type Placed, partnersOf, sameOutline } from "./samePlace";

export const CHANGES_FILE = "What changed.txt";
export const CHANGES_PDF = "What changed marked.pdf";

export interface PdfVersion {
  open: OpenPdf;
  bytes: Uint8Array;
  name: string;
  /** Pages that were read already. */
  page?: (n: number) => Promise<CutPage>;
}
export interface CarryInput extends Pick<JobInput, "set" | "answered" | "stop" | "details" | "withoutOwnPages"> {
  job: SavedJob["job"];
  fixes?: CutFixes;
  old: PdfVersion;
  now: PdfVersion & { /** What job.json calls it, when it lies elsewhere. */ pdf?: string; path?: string | null };
  /** Numbers that panels of the old version have on a drawing. Default: those of the last run. */
  numbers?: (color: string) => CutNumber[];
  /** Before each step, in words. */
  on?: (step: string) => Promise<void> | void;
}
/** What became of a panel. */
export interface PanelChange {
  what: "changed" | "new" | "gone";
  /** Its number before and now. */
  was?: string;
  now?: string;
  /** In words. */
  text: string;
  /** Page of the new version. Missing when its page is gone. */
  page?: number;
  /** In points of that page; of a panel that is gone where it was. */
  ring?: Vec2[];
}
export interface CarryReport {
  /** Panels that are as before and keep their numbers. */
  same: number;
  panels: PanelChange[];
  /** Panel numbers that nothing should be cut from any more. */
  retired: string[];
  /** Everything, as it is in "What changed.txt". */
  text: string;
  /** The same in short lines, for a window. */
  lines: string[];
}
export interface CarriedJob {
  run: ListRun | HolesRun;
  fixes?: CutFixes;
  report: CarryReport;
  /** What a later run with the new PDF has to say too, until it is saved: for addReport. */
  added: ReportFiles;
}
/** What a new version of the PDF adds to the files of a run. */
export interface ReportFiles {
  /** For the page to read first. */
  head: string;
  files: { name: string; data: Uint8Array | string }[];
}
/** Puts the report into the files of a run, and in front of the page to read first. */
export function addReport(run: ListRun | HolesRun, { head, files }: ReportFiles): void {
  const at = run.done.summary.indexOf("\n\n");
  run.done.summary = at < 0 ? `${head}\n${run.done.summary}` : `${run.done.summary.slice(0, at)}\n\n${head}${run.done.summary.slice(at + 1)}`;
  run.files.find((f) => f.name === SUMMARY_FILE)!.data = run.done.summary;
  run.files.splice(1, 0, ...files);
  if (run.job.last) run.job.last.files = run.files.map((f) => f.name);
}

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const uniq = <T,>(all: T[]) => [...new Set(all)];
const listed = (all: string[], most = 40) => (all.length > most ? `${all.slice(0, most).join(", ")} and ${all.length - most} more` : all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const byId = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const boxOf = (ring: Vec2[]): Box => ({ minX: Math.min(...ring.map((p) => p.x)), minY: Math.min(...ring.map((p) => p.y)), maxX: Math.max(...ring.map((p) => p.x)), maxY: Math.max(...ring.map((p) => p.y)) });
const touch = (a: Box, b: Box, by = 0) => a.minX < b.maxX + by && a.maxX > b.minX - by && a.minY < b.maxY + by && a.maxY > b.minY - by;
const onto = (f: Fit, p: Vec2): Vec2 => ({ x: p.x * f.scale + f.dx, y: p.y * f.scale + f.dy });
const wallWords = (t: string) => t.toLowerCase().replace(/(^|[\s-])[a-z]/g, (c) => c.toUpperCase());

/** Which page of the new version each old page is, and where it lies on it. */
interface Pages {
  pairs: ComparedPages[];
  /** By the old page. */
  to: Map<number, { page: number; fit: Fit }>;
  /** Old pages that are gone, and new ones that no old page belongs to. */
  gone: number[];
  fresh: number[];
}
async function pagesOf(i: CarryInput): Promise<Pages | null> {
  let stopped = false;
  const pairs = await compareFiles(i.old.open, i.now.open, { on: (k, all) => { if (i.stop?.()) stopped = true; void i.on?.(all > 1 ? `Comparing page ${k + 1} of ${all}\u2026` : "Comparing the two versions\u2026"); return !stopped; } });
  if (stopped) return null;
  return {
    pairs,
    to: new Map(pairs.flatMap((p) => (p.view ? [[p.old!, { page: p.now!, fit: p.view.fit }] as const] : []))),
    gone: pairs.flatMap((p) => (p.now === null ? [p.old!] : [])),
    fresh: pairs.flatMap((p) => (p.old === null ? [p.now!] : [])),
  };
}
/** What is the same before every kind of job. */
function check(i: CarryInput) {
  const [was, print] = [pdfPrint(i.old.bytes), pdfPrint(i.now.bytes)];
  if (i.job.last && i.job.last.print !== was) throw new Error(`"${i.old.name}" is not the PDF that this job was made from.`);
  if (!i.job.last) throw new Error("This job has not run yet, so there is nothing to carry over. Start with the new PDF.");
  if (was === print) throw new Error(`"${i.now.name}" is the same PDF that this job has already. Nothing was changed.`);
  return { print, last: i.job.last };
}

/** Goes on with a job and a new version of its PDF. Undefined when `stop` said so. */
export const carryJob = (i: CarryInput): Promise<CarriedJob | undefined> => (isHoleJob(i.job) ? carryHoles(i) : carryList(i));

// ------------------------------------------------------------------ cut lists

type OldPiece = Placed & { p: CutPiece; /** Its size as it was read, without what was typed for it. */ read: [number, number] };
type NewPiece = Placed & { p: CutPiece };
interface OneColor {
  /** What the list calls it, before and now. */
  was: string;
  now: string;
  before: CutList;
  /** The old panels on the pages of the new version, and those whose page is gone. */
  old: OldPiece[];
  lost: CutPiece[];
  /** The new version as it is read, without corrections. */
  raw: NewPiece[];
  to: Map<OldPiece, NewPiece>;
}
const sameSize = (a: [number, number], b: { width: number; height: number }) => Math.abs(a[0] - b.width) < 0.5 && Math.abs(a[1] - b.height) < 0.5;
/** Drawn as before, with the same size: all that was said about it still counts. */
const asBefore = (a: OldPiece, b: NewPiece) => sameSize(a.read, b.p) && sameOutline(a, b);
const sizeKey = (p: { width: number; height: number }) => `${p.width.toFixed(1)} ${p.height.toFixed(1)}`;

async function carryList(i: CarryInput): Promise<CarriedJob | undefined> {
  const { print, last } = check(i);
  const { job } = i;
  const pages = await pagesOf(i);
  if (!pages) return undefined;
  const notes: string[] = [];

  // ---- Pages ----
  const every = (f: OpenPdf) => Array.from({ length: f.pages }, (_, k) => k + 1);
  const oldPages = job.pages ?? every(i.old.open);
  const newPages = job.pages ? oldPages.flatMap((k) => pages.to.get(k)?.page ?? []).sort((a, b) => a - b) : every(i.now.open);
  const away = oldPages.filter((k) => !pages.to.has(k));
  if (away.length) notes.push(`${away.length === 1 ? `Page ${away[0]} of the old version is` : `Pages ${listed(away.map(String))} of the old version are`} not in the new one. ${away.length === 1 ? "Its" : "Their"} panels are gone from the list. Ask whether ${away.length === 1 ? "that sheet still counts" : "those sheets still count"}.`);
  if (pages.fresh.length) notes.push(`${pages.fresh.length === 1 ? `Page ${pages.fresh[0]} is` : `Pages ${listed(pages.fresh.map(String))} are`} new in this version, and ${job.pages ? "not counted, as the job is about some pages only. Add it to the pages of the job if it belongs to it" : "counted too"}.`);
  if (!newPages.length) throw new Error("None of the pages of this job was found in the new PDF. Is it another set of sheets? Then start a new job.");
  const doubtful = pages.pairs.filter((p) => p.view?.unsure && newPages.includes(p.now!));
  for (const p of doubtful) notes.push(`Page ${p.now}: ${p.view!.notes.find((t) => /scan|not .*version|other sheet|different/i.test(t)) ?? "the two versions could not be compared well"}`);

  const reader = (v: PdfVersion) => {
    const have = new Map<number, Promise<CutPage>>();
    return (k: number) => have.get(k) ?? have.set(k, v.page ? v.page(k) : readCutPage(v.open, k)).get(k)!;
  };
  const [readOld, readNew] = [reader(i.old), reader(i.now)];
  const [before, after]: CutPage[][] = [[], []];
  for (const [k, list, read, which] of [...oldPages.map((k) => [k, before, readOld, "old"] as const), ...newPages.map((k) => [k, after, readNew, "new"] as const)]) {
    await i.on?.(`Reading page ${k} of the ${which} version\u2026`);
    if (i.stop?.()) return undefined;
    list.push(await read(k));
  }

  // ---- A sheet that was printed at another size has another scale ----
  const sizes = uniq([...pages.to].filter(([k]) => oldPages.includes(k)).map(([, t]) => +t.fit.scale.toFixed(4)));
  const typedScale = job.scale !== undefined || job.colors?.some((c) => c.scale !== undefined);
  const scaled = (v: number) => (Math.abs(sizes[0] - 1) < 1e-3 ? v : +(v / sizes[0]).toFixed(4));
  if (typedScale && sizes.length > 1) notes.push("The scale of this job was typed, and the pages of the new version have other sizes on paper. The typed scale is used as it was: check a written size.");
  else if (typedScale && sizes.length === 1 && Math.abs(sizes[0] - 1) >= 1e-3) notes.push("The new version is printed at another size, so the typed scale was changed with it.");
  const scaleTo = (v: number | undefined) => (v === undefined || sizes.length !== 1 ? v : scaled(v));

  // ---- Colors, and both versions counted ----
  const rules: Omit<PanelJob, "colors"> = { ...rulesOf(job), pdf: i.old.name, ...(job.scale ? { scale: job.scale } : {}), ...(i.fixes ? { fixes: i.fixes } : {}), numbers: (c) => i.numbers?.(c) ?? last.numbers[c] ?? [] };
  const [wasColors, isColors] = [job.colors?.length ? sheetColors(before) : namedColors(before), job.colors?.length ? sheetColors(after) : namedColors(after)];
  const typed: NonNullable<JobFile["colors"]> = job.colors?.length ? job.colors : wasColors.map((c) => ({ color: wordsOf(c) }));
  const lists: OneColor[] = [];
  const renamed = new Map<string, string>();
  const kept: NonNullable<JobFile["colors"]> = [];
  const without: { was: string; before: CutList }[] = [];
  for (const [at, t] of typed.entries()) {
    await i.on?.(typed.length > 1 ? `Counting color ${at + 1} of ${typed.length}\u2026` : "Counting both versions\u2026");
    if (i.stop?.()) return undefined;
    const { color: ask, name, scale, skip, keep, ...own } = t;
    const [was] = colorNamed(wasColors, ask);
    if (!was) throw new Error(`The old PDF has no color called "${ask}".`);
    const now = newColor(was, ask, isColors);
    const words = wordsOf(was);
    const of = { color: ask, ...(name ? { name } : {}), ...(scale ? { scale } : {}), ...(skip ? { skip } : {}), ...(keep ? { keep } : {}), ...rulesOf(own) };
    const options = listOptions({ ...rules, colors: [of] }, of, was);
    let old: CutList;
    try {
      old = makeCutList(before, was, options);
    } catch (e) {
      // One color of several can have no panels.
      if (!(e instanceof CutListProblem) || typed.length === 1) throw e;
      kept.push({ ...t, ...(now ? { color: askFor(now, ask, isColors) } : {}) });
      continue;
    }
    if (!now) {
      without.push({ was: words, before: old });
      notes.push(`The color key of the new version has no "${words}" any more, so ${n(old.count, "panel")} of it ${old.count === 1 ? "is" : "are"} gone from the list. Ask whether that type has another name now.`);
      continue;
    }
    if (wordsOf(now) !== words) {
      renamed.set(words.toLowerCase(), wordsOf(now)).set(ask.toLowerCase(), wordsOf(now));
      notes.push(`"${words}" is called "${wordsOf(now)}" in the new version. It has the same color, so it was taken for the same type. Ask if that is not certain.`);
    }
    const plain: CutListOptions = { ...options, numbers: [], ...(options.scale ? { scale: scaleTo(options.scale)! } : {}) };
    for (const k of ["fixes", "skip", "keep", "first"] as const) delete plain[k];
    let raw: CutList | null = null;
    try {
      raw = makeCutList(after, now, plain);
    } catch (e) {
      if (!(e instanceof CutListProblem)) throw e;
      if (typed.length === 1) throw new Error(`The new version has no panels in "${wordsOf(now)}": ${e.message}`);
      notes.push(`"${wordsOf(now)}" has no panels any more in the new version.`);
    }
    const place = (p: CutPiece): OldPiece | null => {
      const t = pages.to.get(p.page);
      if (!t) return null;
      const ring = p.ring.map((q) => onto(t.fit, q));
      return { page: t.page, wall: p.area, ring, box: boxOf(ring), p, read: p.read ?? sizeBefore(p) };
    };
    const placed = old.pieces.map((p) => ({ p, at: place(p) }));
    const mine = placed.flatMap(({ at }) => (at ? [at] : []));
    const fresh = (raw?.pieces ?? []).map((p): NewPiece => ({ page: p.page, wall: p.area, ring: p.ring, box: p.box, p }));
    lists.push({ was: words, now: wordsOf(now), before: old, old: mine, lost: placed.flatMap(({ p, at }) => (at ? [] : [p])), raw: fresh, to: partnersOf(mine.filter((o) => o.p.hand !== "added"), fresh) });
    const letters = (all: string[] | undefined, what: string) => {
      if (!all) return undefined;
      const { found, missing } = lettersOf(all, lists.at(-1)!);
      if (missing.length) notes.push(`Area ${listed(missing)}, ${what}, was not found in the new version. Look whether something has to be ${what} there.`);
      return found;
    };
    const [skipTo, keepTo] = [letters(skip, "left out"), letters(keep, "counted")];
    const { skip: _s, keep: _k, ...rest } = t;
    kept.push({ ...rest, color: askFor(now, ask, isColors), ...(scale ? { scale: scaleTo(scale)! } : {}), ...(skipTo?.length ? { skip: skipTo } : {}), ...(keepTo?.length ? { keep: keepTo } : {}) });
  }
  if (!lists.some((l) => l.raw.length)) throw new Error("None of the colors of this job was found in the new PDF. Is it another set of sheets? Then start a new job.");

  // ---- Corrections, numbers, and answers that count no more ----
  const source = { name: i.now.name, ...(i.now.path ? { path: i.now.path } : {}), bytes: i.now.bytes.length, print };
  const moved = i.fixes ? moveFixes(i.fixes, lists, pages, renamed) : null;
  const fixes = moved ? { ...moved.fixes, pdf: source } : undefined;
  const numbers: Record<string, CutNumber[]> = {};
  for (const l of lists) numbers[l.now] = numbersFor(l, rules.numbers!(l.was));
  for (const [c, all] of Object.entries(last.numbers)) if (!lists.some((l) => l.was === c || l.now === c)) numbers[c] = all.map((q) => ({ ...q, key: `gone ${q.id}` }));
  const reopen = lists.flatMap((l) => l.raw.filter((b) => { const a = [...l.to].find(([, q]) => q === b)?.[0]; return !a || !asBefore(a, b); }).map((b) => ({ page: b.page, box: b.box })));

  const { pages: _p, scale: _s, colors: _c, ...others } = job;
  const going: JobFile = {
    ...others,
    ...(job.pages ? { pages: newPages } : {}),
    ...(job.scale ? { scale: scaleTo(job.scale)! } : {}),
    ...(job.colors ? { colors: job.colors.length ? kept : [] } : {}),
    ...(job.released ? { released: Object.fromEntries(Object.entries(job.released).map(([c, all]) => [renamed.get(c.toLowerCase()) ?? c, all])) } : {}),
    last: { ...last, print, numbers, ...(last.spans ? { spans: last.spans.map((s) => spanTo(s, pages)) } : {}), result: { colors: last.result.colors.map((c) => ({ ...c, color: renamed.get(c.color.toLowerCase()) ?? c.color })) } },
  };
  await i.on?.("Counting with what was carried over\u2026");
  const run = await runListJob({ open: i.now.open, bytes: i.now.bytes, name: i.now.name, ...(i.now.pdf ? { pdf: i.now.pdf } : {}), ...(i.now.path ? { path: i.now.path } : {}), old: going, ...(i.set ? { set: i.set } : {}), ...(i.answered ? { answered: i.answered } : {}), ...(fixes ? { fixes } : {}), reopen, page: readNew, ...(i.details ? { details: i.details } : {}), ...(i.withoutOwnPages ? { withoutOwnPages: true } : {}), ...(i.stop ? { stop: i.stop } : {}) });
  if (!run) return undefined;

  // ---- What became of every panel ----
  const { units } = run.done.lists[0].list;
  const several = lists.length + without.length > 1;
  const panels: PanelChange[] = [];
  const retired: string[] = [];
  const counts: string[] = [];
  const odd: string[] = [];
  let same = 0;
  let elsewhere = 0;
  for (const l of [...lists, ...without.map((w): OneColor => ({ ...w, now: w.was, old: [], lost: w.before.pieces, raw: [], to: new Map() }))]) {
    const now = run.done.lists.find((q) => q.color === l.now)?.list ?? null;
    const label = several ? `${l.now}: ` : "";
    const size = (p: { width: number; height: number }, list: CutList) => `${lengthText(p.width, units)} x ${lengthText(p.height, units)}${list.sizes.find((s) => s.id === (p as CutPiece).id)?.rect === false ? " with a cutout or a slant" : ""}`;
    const where = (p: CutPiece, list: CutList, page: number) => { const t = list.areas.find((a) => a.letter === p.area)?.title; return `${t ? `${wallWords(t)}, ` : ""}page ${page}`; };
    const finals = new Map((now?.pieces ?? []).map((p) => [p.key, p]));
    const finalAt = (b: NewPiece) => finals.get(b.p.key) ?? now?.pieces.find((p) => samePanel(p.key, b.p.key));
    const used = new Set<CutPiece>();
    const gone: { p: CutPiece; at?: OldPiece; why?: string }[] = l.lost.filter((p) => !p.out).map((p) => ({ p, why: "its page is gone" }));
    for (const o of l.old) {
      const b = o.p.hand === "added" ? undefined : l.to.get(o);
      const q = b ? finalAt(b) : o.p.hand === "added" ? now?.pieces.find((p) => !used.has(p) && p.page === o.page && touch(p.box, o.box, -1) && (p.hand === "added" || !p.out)) : undefined;
      if (o.p.out) continue;
      if (!q || q.out) {
        gone.push({ p: o.p, at: o, ...(q ? { why: q.doubt && q.hand !== "out" ? "there is something, but not counted now" : "not counted now" } : {}) });
        continue;
      }
      used.add(q);
      if (sameSize([o.p.width, o.p.height], q) && (!b || sameOutline(o, b))) {
        same++;
        if (o.p.id !== q.id) odd.push(`${label}${o.p.id} is ${q.id} now`);
      } else {
        const [a, c] = [size(o.p, l.before), size(q, now!)];
        if (o.p.id === q.id) panels.push({ what: "changed", was: o.p.id, now: q.id, page: q.page, ring: q.ring, text: `${label}${o.p.id}, ${a}, keeps its number and size, but its outline is drawn differently now (${where(q, now!, q.page)}). Look which size is right` });
        else panels.push({ what: "changed", was: o.p.id, now: q.id, page: q.page, ring: q.ring, text: `${label}${o.p.id}, ${a}, is now ${q.id}, ${a === c ? "the same width and height with another shape" : c} (${where(q, now!, q.page)})` });
      }
    }
    // One that went to another place with its size and number is no change for the shop.
    const fresh = (now?.pieces ?? []).filter((p) => !p.out && !used.has(p));
    for (const g of [...gone]) {
      const k = fresh.findIndex((p) => p.id === g.p.id && sameSize([g.p.width, g.p.height], p));
      if (k < 0) continue;
      fresh.splice(k, 1);
      gone.splice(gone.indexOf(g), 1);
      elsewhere++;
    }
    for (const p of fresh) panels.push({ what: "new", now: p.id, page: p.page, ring: p.ring, text: `${label}${p.id}, ${size(p, now!)} (${where(p, now!, p.page)})` });
    for (const g of gone) panels.push({ what: "gone", was: g.p.id, ...(g.at ? { page: g.at.page, ring: g.at.ring } : {}), text: `${label}${g.p.id}, ${size(g.p, l.before)} (${where(g.p, l.before, g.at?.page ?? g.p.page)}${g.why ? `, ${g.why}` : ""})` });
    // ---- Numbers that are out ----
    for (const s of l.before.sizes) {
      const q = now?.sizes.find((x) => x.id === s.id);
      if (!q || !sameSize([q.width, q.height], s)) retired.push(`${label}${s.id} (${size({ ...s }, l.before)})`);
      else if (q.count !== s.count) counts.push(`${label}${s.id}: ${q.count}, before ${s.count}`);
    }
    const told = last.result.colors.find((c) => c.color === l.was);
    if (told && told.panels !== l.before.count) notes.push(`${label}This version of TemariCad counts ${l.before.count} panels on the old PDF, and the last run had ${told.panels}. That difference does not come from the new PDF.`);
  }
  if (odd.length) notes.push(`Some panels that did not change have another number now: ${listed(uniq(odd))}. Go by the new list.`);

  notes.push(...(run.done.approval?.stops ?? []).map((t) => `STOP. ${t}`));
  // What a person released can be at the shop already.
  const given = Object.values(run.job.released ?? {}).flat().map((r) => r.panel);
  const recalled = [...recalledIn(run.done), ...uniq(panels.filter((p) => p.was && p.was === p.now && given.includes(p.was)).map((p) => `${p.was} is released, and one of them is drawn differently now, with the size as before.`))];
  const { settled } = run.done;
  const had = uniq([...(job.answered ?? []), ...(i.answered ?? []).flatMap((k) => openOf(last).find((q) => q.no === k)?.text ?? [])]);
  const asked = run.done.items.filter((q) => q.ask || q.holds.length).map((q) => (q.about ? `${q.about}: ${q.text}` : q.text));
  run.job.answered = settled;
  if (!settled.length) delete run.job.answered;
  const report = reportOf({
    i, pages, panels, same, elsewhere, retired, counts, notes, recalled,
    corrections: moved?.lines ?? [],
    answers: { kept: settled.length, again: had.filter((q) => asked.includes(q)), ended: had.filter((q) => !asked.includes(q) && !settled.includes(q)) },
    rule: run.changes?.filter((c) => /folded edges|: waste /.test(c)) ?? [],
    counted: newPages,
  });
  return finish(i, run, report, pages, fixes);
}

/** The words that find this color again, as short as they were typed. */
const askFor = (c: SheetColor, ask: string, colors: SheetColor[]) => { const fit = colorNamed(colors, ask); return fit.length === 1 && wordsOf(fit[0]) === wordsOf(c) ? ask : wordsOf(c); };
/** The same type and color in the new version: by its name, else by its color, as names in a color key are corrected too. */
function newColor(was: SheetColor, ask: string, colors: SheetColor[]): SheetColor | null {
  const exact = colors.filter((c) => c.name !== null && wordsOf(c) === wordsOf(was));
  if (exact.length) return exact[0];
  const named = was.name ? colorNamed(colors, was.name) : [];
  if (named.length === 1) return named[0];
  const alike = colors.filter((c) => c.rgb.every((v, k) => Math.abs(v - was.rgb[k]) <= 6));
  if (alike.length) return alike.sort((a, b) => a.rgb.reduce((s, v, k) => s + Math.abs(v - was.rgb[k]), 0) - b.rgb.reduce((s, v, k) => s + Math.abs(v - was.rgb[k]), 0))[0];
  // A color without a name is asked for by its value, wherever it is.
  const typed = colorNamed(colors, ask);
  return was.name === null && typed.length === 1 && hexOf(typed[0].rgb) === hexOf(was.rgb) ? typed[0] : null;
}
/** Letters follow the order of the walls on the page, so another wall can have the letter now. */
function lettersOf(all: string[], l: OneColor): { found: string[]; missing: string[] } {
  const found: string[] = [];
  const missing: string[] = [];
  for (const letter of all.map((q) => q.toUpperCase())) {
    const votes = new Map<string, number>();
    for (const [o, b] of l.to) if (o.wall === letter) votes.set(b.wall, (votes.get(b.wall) ?? 0) + 1);
    // Most of what is in the new area has to come from the old one: areas can grow together.
    const mine = [...votes].filter(([w, k]) => k >= 0.5 * l.raw.filter((b) => b.wall === w).length).map(([w]) => w);
    if (mine.length) found.push(...mine);
    else missing.push(letter);
  }
  return { found: uniq(found), missing };
}

/** The numbers that panels of the new version have already, before it is counted. */
function numbersFor(l: OneColor, had: CutNumber[]): CutNumber[] {
  const out: CutNumber[] = [];
  const at = new Map(had.map((q) => [q.key, q]));
  /** Of a panel as it counts in the old list. An entry can be of an older size at the same place: that number is over. */
  const entry = (p: CutPiece) => { const e = at.get(p.key); return p.id && !p.out ? (e?.id === p.id ? e : { key: p.key, id: p.id, width: p.width, height: p.height }) : undefined; };
  const given = new Set<NewPiece>();
  for (const [o, b] of l.to) {
    const e = entry(o.p);
    // A plain panel whose drawn edge moved, while the size written on it stayed, is still the same part.
    if (!e || !(asBefore(o, b) || (sameSize(o.read, b.p) && isRect(o.p) && isRect(b.p)))) continue;
    out.push({ ...e, key: b.p.key });
    given.add(b);
  }
  for (const o of l.old) if (o.p.hand === "added") { const e = entry(o.p); if (e) out.push({ ...e, key: panelAt(o.page, middleOf({ page: o.page, color: "", box: [o.box.minX, o.box.minY, o.box.maxX, o.box.maxY] })) }); }
  // A size that is only at other places now keeps its number too.
  const plain = new Map<string, OldPiece[]>();
  for (const o of l.old) if (!o.p.out && !o.p.hand) (plain.get(sizeKey(o.p)) ?? plain.set(sizeKey(o.p), []).get(sizeKey(o.p))!).push(o);
  for (const b of l.raw) {
    if (given.has(b) || b.p.out) continue;
    const alike = plain.get(sizeKey(b.p))?.find((o) => sameOutline(o, b));
    const e = alike && entry(alike.p);
    if (e) out.push({ ...e, key: b.p.key });
  }
  // The others are over, and stay known so that no other size gets them.
  const live = new Set(out.map((q) => q.id));
  const over = new Map<string, CutNumber>();
  for (const q of [...had, ...l.before.pieces.flatMap((p) => entry(p) ?? [])]) if (!live.has(q.id)) over.set(q.id, { ...q, key: `gone ${q.id}` });
  return [...over.values(), ...out];
}

/** A length to measure goes along to where it is now. One whose page is gone is on page 0, so that nothing else gets its number. */
function spanTo<T extends SpanNumber>(s: T, pages: Pages): T {
  const t = pages.to.get(s.page);
  if (!t) return { ...s, page: 0 };
  const wide = s.side === "width";
  const [a, b] = [s.from, s.to].map((v) => onto(t.fit, wide ? { x: v, y: s.at } : { x: s.at, y: v }));
  const r = (v: number) => +v.toFixed(2);
  return { ...s, page: t.page, from: r(wide ? a.x : a.y), to: r(wide ? b.x : b.y), at: r(wide ? a.y : a.x) };
}

/** Corrections, for the panels they were made for. What was said about a panel that has changed since is not taken along. */
function moveFixes(f: CutFixes, lists: OneColor[], pages: Pages, renamed: Map<string, string>): { fixes: CutFixes; lines: string[] } {
  const out: CutFixes = noFixes(f.pdf);
  const lines: string[] = [];
  let taken = 0;
  const colorTo = <T extends { color?: string }>(x: T): T => (x.color && renamed.has(x.color.toLowerCase()) ? { ...x, color: renamed.get(x.color.toLowerCase())! } : x);
  const plainAt = (panel: string): string | null => {
    const p = placeOf(panel)!;
    const t = pages.to.get(p.page);
    return t ? panelAt(t.page, onto(t.fit, p)) : null;
  };
  /** The panel a correction was for, as the list finds it. */
  const find = (panel: string, color?: string) => {
    const at = placeOf(panel)!;
    const mine = lists.filter((l) => !color || l.was.toLowerCase() === color.toLowerCase());
    for (const l of mine.length ? mine : lists) {
      const o = l.old.find((q) => q.p.hand !== "added" && samePanel(q.p.key, panel)) ?? l.old.filter((q) => q.p.hand !== "added" && q.p.page === at.page && pointInRing(at, q.p.ring)).sort((a, b) => a.p.face - b.p.face)[0];
      if (o) return { l, o, b: l.to.get(o) };
    }
    return null;
  };
  const say = (l: OneColor, v: number) => lengthText(v, l.before.units);
  const nameOf = (l: OneColor, o: OldPiece) => `${lists.length > 1 ? `${l.was}: ` : ""}${o.p.id || "a panel that was left out"} (${say(l, o.p.width)} x ${say(l, o.p.height)}, page ${o.p.page})`;
  for (const x of f.panels) {
    const what = x.out ? "left out by hand" : x.keep && !x.width && !x.height ? "confirmed by hand" : `given as ${[x.width && "width", x.height && "height"].filter(Boolean).join(" and ")} by hand`;
    const hit = find(x.panel, x.color);
    if (!hit) {
      // For a color that is not in this job, or for nothing: it stays at its place.
      const key = plainAt(x.panel);
      if (key) out.panels.push(colorTo({ ...x, panel: key }));
      continue;
    }
    const { l, o, b } = hit;
    if (!b) {
      if (!x.out) lines.push(`${nameOf(l, o)} was ${what}. It is gone, and the correction with it.`);
      continue;
    }
    if (asBefore(o, b)) {
      out.panels.push(colorTo({ ...x, panel: b.p.key }));
      taken++;
      continue;
    }
    if (x.out) {
      out.panels.push(colorTo({ ...x, panel: b.p.key }));
      lines.push(`${nameOf(l, o)} was ${what} and is drawn differently now. It is still left out: look whether that is right.`);
      continue;
    }
    // A width that was given still counts where only the height was changed.
    const still: CutFix = { panel: b.p.key, ...(x.color ? { color: x.color } : {}), ...(x.width && Math.abs(o.read[0] - b.p.width) < 0.5 ? { width: x.width } : {}), ...(x.height && Math.abs(o.read[1] - b.p.height) < 0.5 ? { height: x.height } : {}) };
    if (still.width || still.height) out.panels.push(colorTo(still));
    lines.push(`${nameOf(l, o)} was ${what} and is drawn differently now. ${still.width && still.height ? "Its width and height were taken along, as both sides are drawn as before." : still.width || still.height ? `Only its ${still.width ? "width" : "height"} was taken along, as that side is drawn as before.` : "The correction was not taken along."} Look at its size.`);
  }
  for (const a of f.areas) {
    const hit = find(a.panel);
    const b = hit && (hit.b ?? [...hit.l.to].find(([o]) => o.wall === hit.o.wall && o.p.page === hit.o.p.page)?.[1]);
    if (b) {
      out.areas.push({ panel: b.p.key, out: a.out });
      taken++;
    } else if (hit) lines.push(`Area ${hit.o.wall}, ${a.out ? "left out" : "counted"} by hand, is gone.`);
    else {
      const key = plainAt(a.panel);
      if (key) out.areas.push({ panel: key, out: a.out });
    }
  }
  for (const s of f.sizes) {
    out.sizes.push(colorTo(s));
    const l = lists.find((q) => q.was.toLowerCase() === s.color.toLowerCase());
    if (!l) continue;
    const mine = l.raw.filter((b) => !b.p.out && sameSize(s.from, b.p));
    const known = new Set([...l.to].filter(([o, b]) => asBefore(o, b)).map(([, b]) => b));
    if (mine.length) taken++;
    const more = mine.filter((b) => !known.has(b)).length;
    const words = `All panels of ${s.from.map((v) => say(l, v)).join(" x ")} are counted as ${s.to.map((v) => say(l, v)).join(" x ")}, as corrected before.`;
    if (more) lines.push(`${words} That now also counts for ${n(more, "panel")} that ${more === 1 ? "is" : "are"} new or changed: look whether it should.`);
  }
  for (const a of f.added) {
    const t = pages.to.get(a.page);
    const l = lists.find((q) => q.was.toLowerCase() === a.color.toLowerCase());
    const c = middleOf(a);
    const o = l?.old.find((q) => q.p.hand === "added" && q.p.page === a.page && Math.hypot((q.p.box.minX + q.p.box.maxX) / 2 - c.x, (q.p.box.minY + q.p.box.maxY) / 2 - c.y) < 1);
    const what = `A panel added by hand${o ? `, ${nameOf(l!, o)},` : ` on page ${a.page}`}`;
    if (!t) {
      lines.push(`${what} is gone with its page.`);
      continue;
    }
    if (o && l!.raw.some((b) => !b.p.out && b.page === o.page && Math.min(b.box.maxX, o.box.maxX) - Math.max(b.box.minX, o.box.minX) > 0.5 * Math.min(b.box.maxX - b.box.minX, o.box.maxX - o.box.minX) && Math.min(b.box.maxY, o.box.maxY) - Math.max(b.box.minY, o.box.minY) > 0.5 * Math.min(b.box.maxY - b.box.minY, o.box.maxY - o.box.minY))) {
      lines.push(`${what} is found on the new sheet by itself, so it is not added any more.`);
      continue;
    }
    const at = (x: number, y: number): [number, number] => { const p = onto(t.fit, { x, y }); return [+p.x.toFixed(2), +p.y.toFixed(2)]; };
    const to: CutAdd = colorTo({ ...a, page: t.page, ...(a.box ? { box: [...at(a.box[0], a.box[1]), ...at(a.box[2], a.box[3])] as CutAdd["box"] } : {}), ...(a.at ? { at: at(a.at[0], a.at[1]) } : {}) });
    out.added.push(to);
    taken++;
    const here = o?.box ?? { minX: at(c.x, c.y)[0] - 5, maxX: at(c.x, c.y)[0] + 5, minY: at(c.x, c.y)[1] - 5, maxY: at(c.x, c.y)[1] + 5 };
    if (pages.pairs.some((p) => p.now === t.page && p.view?.changes.some((q) => q.box && touch(q.box, here)))) lines.push(`${what} is still counted, but the sheet has changed there: look at it.`);
  }
  if (f.extras) out.extras = f.extras.map(colorTo);
  // ---- Measured on site ----
  const site: SiteSize[] = [];
  for (const { who, moves, ...s } of f.site ?? []) {
    const place = spanTo(s, pages);
    if (!place.page) {
      lines.push(`${siteName(s.no)}, measured on site, is gone with its page.`);
      continue;
    }
    // The panels along it, and those that took something up.
    const row = lists.flatMap((l) => l.old.filter((o) => {
      if (o.p.out || o.p.page !== s.page) return false;
      const b = o.p.box;
      const [lo, hi, a, c] = s.side === "width" ? [b.minX, b.maxX, b.minY, b.maxY] : [b.minY, b.maxY, b.minX, b.maxX];
      return (lo < s.to + 5 && hi > s.from - 5 && a < s.at && c > s.at) || moves?.some(([k]) => samePanel(k, o.p.key));
    }).map((o) => ({ o, b: l.to.get(o) })));
    const asDrawn = row.length > 0 && row.every(({ o, b }) => o.p.hand === "added" || (b && asBefore(o, b)));
    if (!asDrawn && s.instead !== undefined) {
      lines.push(`${siteName(s.no)}, measured on site as ${lengthText(s.measured, lists[0].before.units)}, was compared with ${lengthText(s.instead, lists[0].before.units)} on the old drawing. Its wall is drawn differently now, so it was not taken along. Type it again with what the new drawing says there.`);
      continue;
    }
    const keyOf = (k: string) => row.find(({ o }) => samePanel(o.p.key, k))?.b?.p.key;
    const named = Array.isArray(who) ? who.flatMap((k) => keyOf(k) ?? []) : who;
    const still = asDrawn && who !== undefined && (!Array.isArray(who) || named!.length === who.length);
    site.push({ ...place, ...(still ? { who: named! } : {}) });
    if (asDrawn) taken++;
    else lines.push(`${siteName(s.no)}, measured on site as ${lengthText(s.measured, lists[0].before.units)}, is on a wall that is drawn differently now. The measurement was taken along${who === undefined ? "" : ", and which panels take up the difference has to be chosen again"}.`);
  }
  if (site.length) out.site = site;
  if (taken) lines.unshift(`${n(taken, "correction")} taken along.`);
  return { fixes: out, lines };
}

// ------------------------------------------------------------------ holes

interface OnPage extends Placed {
  mark: string;
  size: string;
}
const plainMark = (s: string) => s.toUpperCase().replace(/[\s.-]/g, "");
/** The numbered panels of a page, in points of the page. */
async function panelsOn(v: PdfVersion, page: number, job: JobFile): Promise<{ panels: OnPage[]; units: SheetUnits }> {
  const { s } = await holesOnPage(v, page, job.holeSize === undefined ? undefined : holeSizes(job.holeSize));
  const { height, width } = (await v.open.sheet(page)).sheet;
  const under = underlayBox(s.doc.underlay!);
  const k = (under.maxX - under.minX) / width || POINT_MM;
  const at = (p: Vec2): Vec2 => ({ x: (p.x - under.minX) / k, y: height - (under.maxY - p.y) / k });
  return {
    units: isImperial(s.doc.units) ? "in" : "mm",
    panels: panelsWithNumbers(findHoles(s.doc, s.index.ctx)).flatMap((p): OnPage[] => {
      if (!p.mark) return [];
      const ring = p.rings[0].map(at);
      return [{ page, wall: "", ring, box: boxOf(ring), mark: p.mark, size: panelSize(p, s.doc) }];
    }),
  };
}

async function carryHoles(i: CarryInput): Promise<CarriedJob | undefined> {
  const { print, last } = check(i);
  const { job } = i;
  const pages = await pagesOf(i);
  if (!pages) return undefined;
  const was = job.pages?.[0] ?? 1;
  const to = pages.to.get(was);
  if (!to) throw new Error(`Page ${was}, which this job is about, was not found in the new PDF. Is it another set of sheets? Then start a new job.`);
  await i.on?.("Reading the panels of both versions\u2026");
  const [a, b] = [await panelsOn(i.old, was, job), await panelsOn(i.now, to.page, job)];
  if (i.stop?.()) return undefined;
  const notes: string[] = [];
  const old = a.panels.map((p): OnPage => { const ring = p.ring.map((q) => onto(to.fit, q)); return { ...p, page: to.page, ring, box: boxOf(ring) }; });
  const partner = partnersOf(old, b.panels);
  /** By its number where that is there once in both, as numbers are what the job goes by. Else by its place, each new panel claimed at most once. */
  const twins = new Map<OnPage, OnPage>();
  const claimed = new Set<OnPage>();
  const byMark = (all: OnPage[], mark: string) => all.filter((p) => plainMark(p.mark) === plainMark(mark));
  for (const o of old) {
    const [mine, theirs] = [byMark(old, o.mark), byMark(b.panels, o.mark)];
    if (mine.length === 1 && theirs.length === 1) {
      twins.set(o, theirs[0]);
      claimed.add(theirs[0]);
      continue;
    }
    const at = partner.get(o);
    if (at && plainMark(at.mark) === plainMark(o.mark) && !claimed.has(at)) {
      twins.set(o, at);
      claimed.add(at);
    }
  }
  const paired = new Set(partner.values());
  for (const o of old) {
    if (twins.has(o)) continue;
    const match = byMark(b.panels, o.mark).find((p) => p.size === o.size && !claimed.has(p) && !paired.has(p));
    if (match) {
      twins.set(o, match);
      claimed.add(match);
    }
  }
  const twin = (o: OnPage): OnPage | undefined => twins.get(o);
  const there = new Set(b.panels.map((p) => plainMark(p.mark)));
  const before = new Set(old.map((p) => plainMark(p.mark)));
  /** A number that is gone, while the same panel stands there with a new one. */
  const called = new Map<string, string>();
  for (const [o, q] of partner) if (!there.has(plainMark(o.mark)) && !before.has(plainMark(q.mark)) && o.size === q.size) called.set(o.mark, q.mark);

  // ---- Rules by panel number ----
  const marks = uniq(old.map((p) => p.mark));
  const lostIn = new Set<string>();
  const move = (list: string[]): string[] => {
    const all = marksIn(list, marks);
    if (all.every((m) => there.has(plainMark(m)))) return list;
    return all.flatMap((m) => {
      if (there.has(plainMark(m))) return [m];
      if (called.has(m)) return [called.get(m)!];
      lostIn.add(m);
      return [];
    });
  };
  const rules = holeRules(job);
  const next: JobFile = { ...job };
  if (rules.panels.length) {
    next.holes = move(rules.panels);
    if (!(next.holes as string[]).length) throw new Error("None of the panels of this job is in the new version of the PDF.");
  }
  for (const k of ["leave", "from"] as const) if (rules[k]) {
    const list = move(rules[k]!);
    if (list.length) next[k] = list;
    else {
      delete next[k];
      notes.push(k === "from" ? "None of the panels that gave the pattern is there any more, so it comes from the panels that are most alike." : "None of the panels that were to stay without holes is there any more.");
    }
  }
  if (job.edges !== undefined) {
    const typed = (Array.isArray(job.edges) ? job.edges.map(String) : String(job.edges).split(";")).filter((q) => q.trim());
    const list = typed.flatMap((q) => {
      const [rule] = edgesArg(q);
      if (!rule.for) return [q];
      const for_ = move(rule.for);
      return for_.length ? [`${for_.join(", ")}:${q.slice(q.indexOf(":") + 1)}`] : [];
    });
    if (list.length) next.edges = list;
    else delete next.edges;
  }
  if (called.size) notes.push(`Panels with a new number at the same place: ${[...called].map(([m, k]) => `${m} is ${k} now`).join(", ")}. The job goes on with the new numbers.`);
  if (lostIn.size) notes.push(`Named in the job and gone from the sheet: ${listed([...lostIn].sort(byId))}.`);
  if (pages.to.get(was)!.page !== was) notes.push(`Page ${was} of the old version is page ${to.page} now.`);
  if (i.now.open.pages > 1) next.pages = [to.page];
  else delete next.pages;

  // ---- Holes of the panels that are as before ----
  const wasHoles = last.holes ?? { panels: [], bare: [] };
  const kept: HoleJobResult["panels"] = [];
  const reopen = b.panels.filter((q) => { const o = old.find((p) => twin(p) === q); return !o || o.size !== q.size || !sameOutline(o, q); }).map((q) => ({ page: q.page, box: q.box }));
  const steady = (o: OnPage) => { const q = twin(o) ?? (called.has(o.mark) ? partner.get(o) : undefined); return q && q.size === o.size && sameOutline(o, q) ? q : null; };
  for (const h of wasHoles.panels) {
    const those = old.filter((p) => plainMark(p.mark) === plainMark(h.mark) && p.size === h.size);
    const q = those.length === 1 ? steady(those[0]) : null;
    if (q) kept.push({ ...h, mark: q.mark });
  }
  next.kept = kept;
  if (!kept.length) delete next.kept;
  const renamedHoles = (m: string) => called.get(m) ?? m;
  next.last = { ...last, print, holes: { panels: wasHoles.panels.map((p) => ({ ...p, mark: renamedHoles(p.mark) })), bare: wasHoles.bare.map(renamedHoles) } };
  await i.on?.("Placing the holes\u2026");
  const run = await runHoleJob({ open: i.now.open, bytes: i.now.bytes, name: i.now.name, ...(i.now.pdf ? { pdf: i.now.pdf } : {}), ...(i.now.path ? { path: i.now.path } : {}), old: next, ...(i.set ? { set: i.set } : {}), ...(i.answered ? { answered: i.answered } : {}), reopen, ...(i.now.page ? { page: i.now.page } : {}), ...(i.stop ? { stop: i.stop } : {}) });
  if (!run) return undefined;

  // ---- What became of every panel ----
  const panels: PanelChange[] = [];
  const retired: string[] = [];
  let same = 0;
  const seen = new Set<OnPage>();
  const { result } = run.done;
  const holesOf = (r: HoleJobResult, p: OnPage) => r.panels.find((h) => plainMark(h.mark) === plainMark(p.mark) && h.size === p.size);
  const alike = (x: HoleJobResult["panels"][number], y: HoleJobResult["panels"][number]) => x.holes.length === y.holes.length && x.holes.every((h) => y.holes.some((k) => Math.hypot(h[0] - k[0], h[1] - k[1]) < 1.6 && h[2] === k[2]));
  for (const o of old) {
    const q = twin(o) ?? (called.has(o.mark) ? partner.get(o) : undefined);
    const had = holesOf(wasHoles, o);
    if (q) seen.add(q);
    const has = q && holesOf(result, q);
    const moved = !!had && !!has && !alike(had, has);
    if (!q) panels.push({ what: "gone", was: o.mark, page: o.page, ring: o.ring, text: `${o.mark}, ${o.size}${had ? ", one of the panels that got holes" : ""}` });
    else if (o.size !== q.size || !sameOutline(o, q)) panels.push({ what: "changed", was: o.mark, now: q.mark, page: q.page, ring: q.ring, text: `${q.mark}, ${o.size}, is now ${o.size === q.size ? "the same width and height with another shape" : q.size}${had ? (has ? ", with new holes" : ", and got no holes") : ""}` });
    else if (had && (!has || moved)) panels.push({ what: "changed", was: o.mark, now: q.mark, page: q.page, ring: q.ring, text: `${q.mark}, ${q.size}: ${has ? "its holes are at other places" : "it got no holes this time"}` });
    else same++;
    if (had && (!q || o.mark !== q.mark || !has || moved || o.size !== q.size || !sameOutline(o, q))) retired.push(`${o.mark} (${o.size})`);
  }
  for (const q of b.panels) if (!seen.has(q)) { const h = holesOf(result, q); panels.push({ what: "new", now: q.mark, page: q.page, ring: q.ring, text: `${q.mark}, ${q.size}${h ? `, which got ${n(h.holes.length, "hole")}` : result.bare.some((m) => plainMark(m) === plainMark(q.mark)) ? ", without holes" : ""}` }); }
  notes.push(...(run.done.approval?.stops ?? []).map((t) => `STOP. ${t}`));
  const { settled } = run.done;
  const had = uniq([...(job.answered ?? []), ...(i.answered ?? []).flatMap((k) => openOf(last).find((q) => q.no === k)?.text ?? [])]);
  const asked = run.done.items.filter((q) => q.ask || q.holds.length).map((q) => q.text);
  run.job.answered = settled;
  if (!settled.length) delete run.job.answered;
  const report = reportOf({
    i, pages, panels, same, elsewhere: 0, retired, counts: [], notes, corrections: [], rule: [], counted: [to.page], holes: true,
    answers: { kept: settled.length, again: had.filter((q) => asked.includes(q)), ended: had.filter((q) => !asked.includes(q) && !settled.includes(q)) },
  });
  return finish(i, run, report, pages, undefined);
}

// ------------------------------------------------------------------ the report

interface Told {
  i: CarryInput;
  pages: Pages;
  panels: PanelChange[];
  same: number;
  elsewhere: number;
  retired: string[];
  counts: string[];
  /** Released panels that are not what they were. */
  recalled?: string[];
  corrections: string[];
  answers: { kept: number; again: string[]; ended: string[] };
  notes: string[];
  /** Rules for cutting that changed in the same run. */
  rule: string[];
  counted: number[];
  holes?: boolean;
}
/** Changes on the sheets that are not a panel of the job, with the number they have on the marked page. */
function otherChanges(pages: Pages, panels: PanelChange[], counted: number[]) {
  let no = 0;
  return pages.pairs.flatMap((p) =>
    p.view && counted.includes(p.now!)
      ? p.view.changes.flatMap((c) => {
          const { box } = c;
          // The outline of a panel that is in the list above, or its neighbor's.
          if (!box || panels.some((q) => q.page === p.now && q.ring && touch(boxOf(q.ring), box, 1) && c.parts.every((x) => x.what !== "text" && x.what !== "circle"))) return [];
          return [{ no: ++no, page: p.now!, box, text: c.text }];
        })
      : [],
  );
}
function reportOf(t: Told): CarryReport & { others: ReturnType<typeof otherChanges> } {
  const { i, panels, same, elsewhere, retired, counts, corrections, answers, notes, rule } = t;
  const others = otherChanges(t.pages, panels, t.counted);
  const of = (what: PanelChange["what"]) => {
    const all = new Map<string, number>();
    for (const p of panels) if (p.what === what) all.set(p.text, (all.get(p.text) ?? 0) + 1);
    return [...all].sort(([a], [b]) => byId(a, b)).map(([text, k]) => (k > 1 ? `${k} times: ${text}` : text));
  };
  const count = (what: PanelChange["what"]) => panels.filter((p) => p.what === what).length;
  const [changed, fresh, gone] = [count("changed"), count("new"), count("gone")];
  const first = `${n(same + elsewhere, "panel")} ${same + elsewhere === 1 ? "is" : "are"} as before and ${same + elsewhere === 1 ? "keeps its number" : "keep their numbers"}${t.holes ? " and holes" : ""}. ${changed + fresh + gone ? `${changed} changed, ${fresh} new, ${gone} gone.` : "No panel changed."}`;
  const out = [`${i.old.name} \u2192 ${i.now.name}`.replace("\u2192", "is replaced by"), "", first];
  if (elsewhere) out.push(`${n(elsewhere, "panel")} of these ${elsewhere === 1 ? "stands" : "stand"} at another place now, with the same size.`);
  out.push("");
  const part = (title: string, lines: string[]) => { if (lines.length) out.push(title, ...lines.map((l) => `  ${l}`), ""); };
  const recalled = t.recalled ?? [];
  part("STOP: PANELS THAT WERE RELEASED FOR CUTTING", [...recalled, ...(recalled.length ? ["Ask the shop today whether they are cut already."] : [])]);
  part("CHANGED", of("changed"));
  part("NEW", of("new"));
  part("GONE", of("gone"));
  const files = t.holes ? "cutting files" : "lists and cutting files";
  const stop = retired.length ? [`Do not cut these any more: ${listed(retired, 200)}.${t.holes ? "" : " Their numbers are not used again. Throw away labels with them that are not on a panel yet."}`] : [];
  part("WHAT IS OUT OF DATE", [
    ...stop,
    ...(counts.length ? [`Another number of pieces: ${listed(counts, 200)}.`] : []),
    ...rule.map((r) => `${r} That is for every cutting file made before.`),
    ...(retired.length && !rule.length ? [`Cutting files of all other numbers made before are still right.`, "If the shop has cut any of the panels above, tell whoever gave the job now."] : []),
    `The ${t.holes ? "sheet with holes and the hole list" : "cut list, the marked PDF, the sheet layouts, the labels and the lists per wall"} of the old version: use the new ones. ${panels.length ? `Send the shop the new ${files}.` : ""}`.trim(),
  ]);
  part("CORRECTIONS BY HAND", corrections);
  part("ANSWERS", [
    ...(answers.kept ? [`${n(answers.kept, "answer")} still ${answers.kept === 1 ? "counts" : "count"}.`] : []),
    ...answers.again.map((q) => `Asked again, because the panel it is about has changed: ${q}`),
    ...answers.ended.map((q) => `Does not come up in these words any more. If a question like it is on the new list, ask again: ${q}`),
  ]);
  part("LOOK AT THIS", notes);
  part(`ALSO CHANGED ON THE SHEETS${others.length ? `, WITH THE NUMBERS ON "${CHANGES_PDF}"` : ""}`, others.slice(0, 200).flatMap((c) => [`${c.no}. Page ${c.page}: ${c.text.slice(0, 6).join("; ")}${c.text.length > 6 ? `; and ${c.text.length - 6} more` : ""}`]));
  if (others.length > 200) out.push(`  And ${others.length - 200} more places.`, "");
  out.push("Two versions are compared by their lines and words. Look through the new sheets yourself as well.");
  const lines = [
    first,
    ...recalled.map((r) => `STOP, a released panel has changed. ${r}`),
    ...stop,
    ...(["changed", "new", "gone"] as const).flatMap((w) => of(w).map((l) => `${{ changed: "Changed", new: "New", gone: "Gone" }[w]}: ${l}.`)),
    ...corrections, ...answers.again.map((q) => `Asked again: ${q}`), ...notes,
    ...(others.length ? [`${n(others.length, "other change")} on the sheets, listed in "${CHANGES_FILE}" of the saved job.`] : []),
  ];
  return { same: same + elsewhere, panels, retired, text: `${out.join("\n").trimEnd()}\n`, lines, others };
}

const COLORS = { changed: "#d97800", new: "#0a8f3c", gone: "#d6001c" };
/** The new PDF with every panel that is new, changed or gone, and numbered boxes around the other changes. */
function markedChanges(bytes: Uint8Array, panels: PanelChange[], others: ReturnType<typeof otherChanges>): Uint8Array {
  let pdf = bytes;
  for (const k of uniq([...panels.flatMap((p) => p.page ?? []), ...others.map((c) => c.page)]).sort((a, b) => a - b)) {
    const page = openPage(pdf, k);
    const mine = panels.filter((p) => p.page === k && p.ring);
    const marks: Mark[] = [];
    for (const p of mine) {
      const color = COLORS[p.what];
      const text = p.what === "changed" ? (p.was === p.now ? p.now! : `${p.now} was ${p.was}`) : p.what === "gone" ? `${p.was} gone` : `${p.now} new`;
      marks.push({ t: "stroke", pts: p.ring!.map(mm), closed: true, pen: 0.7, color, ...(p.what === "gone" ? { dash: [2, 1.2] } : {}) });
      const { at, h, angle } = numberAt({ id: text, ring: p.ring! });
      const w = textWidth(text, h, { bold: true }) + 3;
      if (!angle) marks.push(plate(at, w, h + 2));
      marks.push(words(text, at, h, angle, color));
    }
    for (const c of others.filter((q) => q.page === k)) {
      const b = { minX: c.box.minX - 3, minY: c.box.minY - 3, maxX: c.box.maxX + 3, maxY: c.box.maxY + 3 };
      marks.push({ t: "stroke", pts: [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }].map(mm), closed: true, pen: 0.3, color: "#7a2bbf" }, words(String(c.no), { x: Math.min(page.width - 6, b.maxX + 6), y: Math.min(page.height - 6, b.maxY + 4) }, 9, 0, "#7a2bbf"));
    }
    const title = "Orange: changed panel. Green: new. Red, dashed: gone. Violet box: another change, numbered as in the text.";
    const w = textWidth(title, 9, { bold: true }) + 10;
    marks.push(plate({ x: 6 + w / 2, y: page.height - 12 }, w, 14), words(title, { x: 6 + w / 2, y: page.height - 12 }, 9));
    const { ops, look } = plotOver({ marks, bbox: null }, { minX: 0, minY: 0, maxX: page.width * POINT_MM, maxY: page.height * POINT_MM }, 1, { scale: 1 });
    pdf = page.add(ops, look);
  }
  return pdf;
}

function finish(i: CarryInput, run: ListRun | HolesRun, { others, ...report }: ReturnType<typeof reportOf>, _pages: Pages, fixes: CutFixes | undefined): CarriedJob {
  const head = `THE PDF IS A NEW VERSION\n  ${report.lines.filter((l, k) => !k || /^(?:STOP|Do not cut)/.test(l)).join("\n  ")}\n  Read "${CHANGES_FILE}" before anything is cut.\n`;
  const own: ReportFiles["files"] = [{ name: CHANGES_FILE, data: report.text }];
  if (report.panels.some((p) => p.ring) || others.length) own.push({ name: CHANGES_PDF, data: markedChanges(i.now.bytes, report.panels, others) });
  const added = { head, files: own };
  addReport(run, added);
  run.changes = report.lines;
  return { run, ...(fixes ? { fixes } : {}), report, added };
}
