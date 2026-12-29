// `tcad cutlist sheet.pdf --color "OAK"`: how many panels of each size one type and color has on the pages of a PDF, as a
// spreadsheet and as a copy of the PDF with the same numbers. Without a color it says which colors there are.
// The command line is not async, so `run` starts this file as a program of its own (see pdfPage.ts):
//   bun cutList.ts <JSON of CutAsk>
// The last line it prints is JSON: the answer, or { problem }.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { type CutFixes, type CutFold, type CutHardware, type CutStock, fixesOf } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { parseDocument } from "../io/nativeJson";
import { pdfPrint } from "../io/pdfStamp";
import { type CutList, type CutNumber, type CutPage, NO_KEY, colorNamed, foldText, hexOf, inArea, makeCutList, namedColors, oneOfAll, readCutPage, sheetColors, togetherLists, wordsOf } from "../state/cutList";
import { edgeCount, inRun } from "../state/edgeParts";
import { type StockCount, onSheet, sheetText, stockOf } from "../state/cutStock";
import { stockPdf } from "../state/cutStockFiles";
import { CUT_WARNING, allWorkbook, cutMarkedPdf, cutWorkbook, fileStem } from "../state/cutListFiles";
import { numbersOn, originOf } from "../state/cutPanels";
import type { CadDocument } from "../kernel/types";
import { Session } from "../api/session";
import { writeAtomic } from "./atomicWrite";
import { openHere } from "./openPdf";

export interface CutAsk {
  pdf: string;
  /** From 1. Default: all. */
  pages?: number[];
  /** Words of its name in the color key, or #rrggbb, or "all" for every one of the color key. */
  color?: string;
  /** What the list calls it. Default: its name in the color key. */
  name?: string;
  scale?: number;
  skip?: string[];
  keep?: string[];
  prefix?: string;
  /** Folded edges, mm, waste in percent, and the full sheets to cut from. */
  fold?: CutFold;
  waste?: number;
  stock?: CutStock;
  hardware?: CutHardware;
  /** A drawing whose corrections count, and the numbers of the panels that are on it. */
  drawing?: string;
  /** Instead of a drawing: its corrections and numbers for this PDF, as cutlist.draw has them. */
  fixes?: CutFixes;
  numbers?: { color: string; list: CutNumber[] }[];
  /** Only the list itself, for cutlist.draw. */
  raw?: true;
  /** Also tell every panel with its place, or only those that are not certain. */
  pieces?: true | "unsure";
  /** The spreadsheet, and the marked PDF. For every color, `marked` is what the names of the PDFs begin with. */
  out?: string;
  marked?: string;
}

/** Throws with what is wrong. */
export function cutListCommand(ask: CutAsk): Record<string, unknown> {
  try {
    readFileSync(ask.pdf);
  } catch {
    throw new Error(`There is no file "${ask.pdf}".`);
  }
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(ask)], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28, windowsHide: true });
  const answer = JSON.parse(r.stdout?.toString().trim().split("\n").at(-1) || '{"problem":"The PDF could not be read."}') as { problem?: string } & Record<string, unknown>;
  if (answer.problem) throw new Error(answer.problem);
  return answer;
}

/** What the list of one color has to go by: corrections, and the numbers of panels that are on the drawing. */
type Known = { fixes?: CutFixes; numbers(color: string): CutNumber[] };
function knownIn(ask: CutAsk, notes: string[]): Known {
  if (ask.drawing === undefined) return { ...(ask.fixes ? { fixes: ask.fixes } : {}), numbers: (c) => ask.numbers?.find((n) => n.color === c)?.list ?? [] };
  const { doc } = parseDocument(readFileSync(ask.drawing, "utf8"));
  const print = pdfPrint(new Uint8Array(readFileSync(ask.pdf)));
  const drawn = doc.entities.some((e) => originOf(e)?.print === print);
  const fixes = fixesIn(doc, ask.pdf, notes, drawn);
  return { ...(fixes ? { fixes } : {}), numbers: (c) => numbersOn(doc, print, c, drawn ? new Session(doc).index.ctx : undefined) };
}
/** The corrections a drawing keeps for this PDF, and a word when it has none. */
function fixesIn(doc: CadDocument, pdf: string, notes: string[], drawn: boolean): CutFixes | undefined {
  const bytes = new Uint8Array(readFileSync(pdf));
  const mine = fixesOf(doc.cutFixes, { bytes: bytes.length, print: pdfPrint(bytes) });
  if (!mine && !drawn) notes.push(doc.cutFixes?.some((f) => f.pdf.name === basename(pdf)) ? `The corrections in the drawing are for another version of ${basename(pdf)}, so they were not used.` : "The drawing has no corrections for this PDF.");
  return mine;
}

async function make(ask: CutAsk): Promise<Record<string, unknown>> {
  const pdf = await openHere(ask.pdf);
  const wanted = [...new Set(ask.pages ?? Array.from({ length: pdf.pages }, (_, i) => i + 1))].sort((a, b) => a - b);
  const none = wanted.find((k) => k > pdf.pages);
  if (none) throw new Error(`There is no page ${none}: the PDF has ${pdf.pages}.`);
  const pages: CutPage[] = [];
  for (const k of wanted) pages.push(await readCutPage(pdf, k));
  const colors = sheetColors(pages);
  const shown = colors.map((c) => ({ ...(c.name ? { name: c.name } : {}), color: hexOf(c.rgb) }));
  if (ask.color === undefined) return { pages: pdf.pages, colors: shown, next: colors.length ? "Give one of them with --color." : "No colored panels were found. Give a color as --color #rrggbb." };
  if (ask.color.trim().toLowerCase() === "all") return every(ask, pages);
  const fit = colorNamed(colors, ask.color);
  if (fit.length !== 1) throw new Error(`${fit.length ? `"${ask.color}" fits ${fit.length} colors` : `No color is called "${ask.color}"`}. There ${shown.length === 1 ? "is" : "are"}: ${shown.map((c) => c.name ?? c.color).join("; ") || "none"}.`);
  const notes: string[] = [];
  const known = knownIn(ask, notes);
  const list = makeCutList(pages, fit[0], { ...ask, ...(known.fixes ? { fixes: known.fixes } : {}), numbers: known.numbers(wordsOf(fit[0])) });
  if (ask.raw) return { list, color: wordsOf(fit[0]), sheets: pages.map((p) => ({ page: p.page, width: p.sheet.width, height: p.sheet.height })) };
  const name = ask.name ?? fit[0].name ?? hexOf(fit[0].rgb);
  if (ask.out) writeAtomic(ask.out, cutWorkbook(list, name));
  if (ask.marked) {
    const made = cutMarkedPdf(new Uint8Array(readFileSync(ask.pdf)), list, name);
    writeAtomic(ask.marked, made.pdf);
    notes.push(...made.notes);
  }
  const stock = stockOf(list);
  const cuts = stock?.sheets && ask.out ? ask.out.replace(/\.xlsx$/i, " sheets.pdf") : undefined;
  if (cuts) writeAtomic(cuts, stockPdf(list, name, stock!));
  const say = (mm: number) => lengthText(mm, list.units);
  const unit = list.units === "in" ? "sqFt" : "m2";
  const area = (mm2: number) => +inArea(mm2, list.units).toFixed(2);
  return {
    color: name,
    panels: list.count,
    [unit]: area(list.face),
    [`${unit}Wall`]: area(list.cover),
    folds: list.fold ? foldText(list.fold, list.units) : "not given",
    waste: list.waste ?? "not given",
    [`${unit}Material`]: area(list.sheet),
    ...(list.waste === null ? {} : { [`${unit}MaterialWithWaste`]: area(list.order) }),
    ...(stock ? { sheets: { ...bought(list, stock), layouts: stock.layouts.map((l) => ({ sheets: l.times, pieces: onSheet(stock, l) })) } } : {}),
    edges: edgesTold(list),
    joint: list.joint ? say(list.joint) : null,
    scales: list.scales.map((s) => ({ page: s.page, scale: +s.scale.toFixed(2) })),
    sizes: list.sizes.map((s) => ({ panel: s.id, width: say(s.width), height: say(s.height), cutWidth: say(s.cutWidth), cutHeight: say(s.cutHeight), count: s.count, [unit]: area(s.face * s.count), ...(s.words ? { shape: s.words } : {}), from: s.written, ...(s.unsure ? { unsure: s.unsure } : {}) })),
    areas: list.areas.filter((a) => a.pieces).map((a) => ({ area: a.letter, page: a.page, panels: a.pieces, [unit]: area(a.face), ...(a.out ? { counted: false } : {}), ...(a.why ? { why: a.why } : {}) })),
    ...(list.pieces.some((p) => p.hand) ? { byHand: Object.fromEntries((["size", "added", "right", "out"] as const).map((h) => [h, list.pieces.filter((p) => p.hand === h).length] as const).filter(([, k]) => k)) } : {}),
    ...(list.differ.length ? { differ: list.differ.map((d) => ({ panel: d.id, pieces: d.pieces, page: d.page, side: d.side, written: say(d.written), drawn: say(d.drawn), inList: say(d.used), why: d.why })) } : {}),
    ...(list.outlined.length ? { outlined: list.outlined.map((p) => ({ page: p.page, box: [p.box.minX, p.box.minY, p.box.maxX, p.box.maxY].map((v) => +v.toFixed(1)), width: say(p.width), height: say(p.height) })) } : {}),
    ...(list.repeats.length ? { perhapsTwice: list.repeats.map((r) => ({ grids: r.grids, page: r.a.page, again: r.b.page, leaveOut: r.b.keys })) } : {}),
    ...(list.unused.length ? { unusedCorrections: list.unused } : {}),
    ...(ask.pieces
      ? {
          pieces: list.pieces
            .filter((p) => ask.pieces === true || (p.doubt && !list.areas.find((a) => a.letter === p.area)!.out))
            .map((p) => ({ id: p.key, page: p.page, box: [p.box.minX, p.box.minY, p.box.maxX, p.box.maxY].map((v) => +v.toFixed(1)), area: p.area, ...(p.out ? { counted: false } : { panel: p.id }), width: say(p.width), height: say(p.height), ...(p.hand ? { byHand: p.hand } : {}), ...(p.doubt ? { doubt: p.doubt } : {}) })),
        }
      : {}),
    check: [...list.checks.map((c) => (c.page ? `Page ${c.page}: ${c.text}` : c.text)), CUT_WARNING],
    ...(notes.length ? { notes } : {}),
    ...(ask.out ? { file: ask.out } : {}),
    ...(ask.marked ? { marked: ask.marked } : {}),
    ...(cuts ? { layouts: cuts } : {}),
  };
}

/** Feet or meters of edge and profile, and fasteners. Null for what is still open. */
export function edgesTold(list: CutList) {
  const { edge, profile, fasteners, sticks, notes } = edgeCount(list);
  const [u, run] = [list.units === "in" ? "Ft" : "M", (v: number) => +inRun(v, list.units).toFixed(1)];
  return { [`edge${u}`]: run(edge), [`profile${u}`]: profile === null ? null : run(profile), ...(sticks === null ? {} : { profileLengths: sticks }), fasteners, notes };
}
/** The full sheets to buy, and what that number depends on. */
const bought = (list: CutList, s: StockCount) => ({ buy: s.sheets, size: sheetText(s.asked, list.units), ...(s.least ? { least: s.least } : {}), notes: s.notes });

/** Every color of the color key: a line for each, one spreadsheet, and a marked PDF for each. */
function every(ask: CutAsk, pages: CutPage[]): Record<string, unknown> {
  const colors = namedColors(pages);
  if (!colors.length) throw new Error(NO_KEY);
  const notes: string[] = [];
  const { fixes, numbers } = knownIn(ask, notes);
  const all = togetherLists(pages, colors.map((c) => oneOfAll(pages, c, { ...ask, ...(fixes ? { fixes } : {}), numbers: numbers(wordsOf(c)) })), fixes);
  const lists = all.colors.flatMap((c) => (c.list?.count ? [{ name: c.name, list: c.list }] : []));
  if (!lists.length) throw new Error(`No panels were found in any color of the color key. ${all.colors.find((c) => c.problem)?.problem ?? ""}`.trim());
  if (ask.out) writeAtomic(ask.out, allWorkbook(all));
  const marked: string[] = [];
  const stocks = lists.map(({ list }) => stockOf(list));
  const cuts: string[] = [];
  if (ask.out) for (const [i, { name, list }] of lists.entries()) if (stocks[i]?.sheets) {
    const stem = `${ask.out.replace(/\.xlsx$/i, "")} ${fileStem(name)}`;
    let to = `${stem} sheets.pdf`;
    for (let k = 2; cuts.includes(to); k++) to = `${stem} ${k} sheets.pdf`;
    writeAtomic(to, stockPdf(list, name, stocks[i]!));
    cuts[i] = to;
  }
  if (ask.marked) {
    const bytes = new Uint8Array(readFileSync(ask.pdf));
    for (const { name, list } of lists) {
      const made = cutMarkedPdf(bytes, list, name);
      let to = `${ask.marked} ${fileStem(name)} marked up.pdf`;
      for (let k = 2; marked.includes(to); k++) to = `${ask.marked} ${fileStem(name)} ${k} marked up.pdf`;
      writeAtomic(to, made.pdf);
      marked.push(to);
      notes.push(...made.notes.filter((s) => !notes.includes(s)));
    }
  }
  const unit = all.units === "in" ? "sqFt" : "m2";
  const area = (mm2: number) => +inArea(mm2, all.units).toFixed(2);
  return {
    color: "all",
    panels: lists.reduce((s, c) => s + c.list.count, 0),
    colors: lists.map(({ name, list }, i) => ({ color: name, panels: list.count, sizes: list.sizes.length, [unit]: area(list.face), [`${unit}Wall`]: area(list.cover), folds: list.fold ? foldText(list.fold, list.units) : "not given", waste: list.waste ?? "not given", [`${unit}Material`]: area(list.sheet), ...(list.waste === null ? {} : { [`${unit}MaterialWithWaste`]: area(list.order) }), ...(stocks[i] ? { sheets: bought(list, stocks[i]!) } : {}), edges: edgesTold(list), unsure: list.sizes.reduce((s, q) => s + q.unsure, 0), check: list.checks.map((c) => (c.page ? `Page ${c.page}: ${c.text}` : c.text)), ...(marked[i] ? { marked: marked[i] } : {}), ...(cuts[i] ? { layouts: cuts[i] } : {}) })),
    none: all.colors.filter((c) => !c.list?.count).map((c) => c.name),
    check: [...all.checks.map((c) => (c.page ? `Page ${c.page}: ${c.text}` : c.text)), CUT_WARNING],
    ...(notes.length ? { notes } : {}),
    ...(ask.out ? { file: ask.out } : {}),
    next: "Count one color with --color for its sizes and pieces.",
  };
}

if (import.meta.main) {
  let out: Record<string, unknown>;
  try {
    out = await make(JSON.parse(process.argv[2]) as CutAsk);
  } catch (e) {
    out = { problem: (e as Error).message };
  }
  process.stdout.write(`\n${JSON.stringify(out)}\n`, () => process.exit(0));
}
