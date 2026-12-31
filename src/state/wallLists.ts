// Once panels are cut they look alike. So a job also makes a label for every panel, and for every wall a list to check off when
// its panels are cut, packed and hung. Panel shops pack by wall and count by it, so a label says which wall its panel goes to.
//
// Both go by the numbers and states of the job. A panel that waits for an answer has a label that says not to cut it, on sheets
// apart from the others, so that nobody has to print those.
import { materialOf, sizeKilos, weightText } from "../kernel/panelWeight";
import { type PaperSheet, plotSheets } from "../io/pdfPlotter";
import { pdfBytes } from "../io/pdfWriter";
import { type Mark, PAPER_SIZES } from "../io/plot";
import type { Cell, Sheet } from "../io/xlsx";
import { boxOf } from "../kernel/colorFaces";
import { lengthText } from "../kernel/readPanels";
import type { SheetUnits } from "../kernel/sheetDims";
import { textWidth, wrapText } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import { type CutArea, type CutList, type CutPiece, type CutSize, areaText, inArea } from "./cutList";
import { edgeCells, edgeHeads } from "./edgeParts";
import { type PanelState, STATES, type StateName, stateName } from "./openQuestions";

/** The panels of one type and color. */
export interface WallColor {
  name: string;
  list: CutList;
}
export interface Wall {
  /** What the sheets call it, or its area where they don't. */
  name: string;
  page: number;
  /** Letters of its areas on the marked PDF. */
  areas: string[];
  panels: number;
  /** mm². */
  face: number;
  rows: WallRow[];
}
/** The panels with one number on one wall. */
export interface WallRow {
  color: string;
  /** The number it has on its label. */
  id: string;
  size: CutSize;
  pieces: CutPiece[];
}
/** The number of a panel, where the cutting files have another one than the list. */
export type NumberOf = (p: CutPiece) => string;

export const WALLS_FILE = "Lists per wall.pdf";
const INK = "#000000";
const GRAY = "#8a8a8a";
const numeric = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
/** Titles come in capitals. */
export const wallWords = (t: string) => t.toLowerCase().replace(/(^|[\s-])[a-z]/g, (c) => c.toUpperCase());

/** The walls of a job, in the order of its pages, with every counted panel on exactly one. */
export function wallsOf(colors: WallColor[], numberOf: NumberOf = (p) => p.id): Wall[] {
  const areas = colors.flatMap(({ list }) => list.areas);
  /** One title on two pages can be a wall that goes on, or that of another building: each page has a list of its own. */
  const called = (a: CutArea) => {
    if (!a.title) return `Area ${a.letter} on page ${a.page}`;
    return `${wallWords(a.title)}${areas.some((q) => q.page !== a.page && q.title && wallWords(q.title) === wallWords(a.title!)) ? `, page ${a.page}` : ""}`;
  };
  const walls = new Map<string, Wall>();
  for (const { name, list } of colors) {
    const sizes = new Map(list.sizes.map((s) => [s.id, s]));
    for (const p of list.pieces) {
      if (p.out) continue;
      const area = list.areas.find((a) => a.letter === p.area && a.page === p.page);
      const title = area ? called(area) : `Page ${p.page}`;
      // Two colors can each have an area A without a title, which are not one wall.
      const key = `${p.page} ${area && !area.title && colors.length > 1 ? `${name} ` : ""}${title}`;
      const wall = walls.get(key) ?? walls.set(key, { name: title, page: p.page, areas: [], panels: 0, face: 0, rows: [] }).get(key)!;
      if (area && !wall.areas.includes(area.letter)) wall.areas.push(area.letter);
      const id = numberOf(p);
      let row = wall.rows.find((r) => r.color === name && r.id === id);
      if (!row) wall.rows.push((row = { color: name, id, size: sizes.get(p.id)!, pieces: [] }));
      row.pieces.push(p);
      wall.panels++;
      wall.face += p.face;
    }
  }
  const order = (c: string) => colors.findIndex((q) => q.name === c);
  for (const w of walls.values()) {
    w.areas.sort(numeric);
    w.rows.sort((a, b) => order(a.color) - order(b.color) || numeric(a.id, b.id));
  }
  return [...walls.values()].sort((a, b) => a.page - b.page || numeric(a.areas[0] ?? "", b.areas[0] ?? ""));
}

/** The tab of the spreadsheet: a line for every number on every wall, to sort and filter. */
export function wallTab(colors: WallColor[], states: Map<string, PanelState>): Sheet {
  const { units } = colors[0].list;
  const several = colors.length > 1;
  const say = (mm: number) => lengthText(mm, units);
  const listOf = (name: string) => colors.find((c) => c.name === name)!.list;
  const rows = wallsOf(colors).flatMap((w) => w.rows.map((r): Cell[] => [w.name, w.page, ...(several ? [r.color] : []), r.id, r.pieces.length, say(r.size.width), say(r.size.height), say(r.size.cutWidth), say(r.size.cutHeight), +inArea(r.pieces.reduce((s, p) => s + p.face, 0), units).toFixed(2), ...edgeCells(listOf(r.color), r.size.id, r.pieces.length), r.pieces.filter((p) => stateName(states.get(p.key)) === "waiting").length || null]));
  const at = several ? 4 : 3;
  const sum = (i: number, digits: number): Cell => ({ sum: [2, rows.length + 1], value: +rows.reduce((s, r) => s + ((r[i] as number | null) ?? 0), 0).toFixed(digits) });
  return {
    name: "Per wall",
    total: 1,
    widths: [34, 8, ...(several ? [30] : []), 12, 10, 14, 14, 14, 14, 12, 14, 24, 24, 22],
    rows: [["Wall, by the title below it", "Page", ...(several ? ["Type and color"] : []), "Panel #", "Quantity", "Face width", "Face height", "Cut width", "Cut height", `Face, ${units === "in" ? "sq ft" : "m²"}`, ...edgeHeads(colors.map((c) => c.list), "total"), "Waiting for an answer"], ...rows, ["Total", null, ...(several ? [null] : []), null, sum(at, 0), null, null, null, null, sum(at + 5, 2), ...[6, 7, 8].map((k) => (rows.some((r) => r[at + k] !== null) ? sum(at + k, k === 8 ? 0 : 2) : null)), null]],
  };
}

// ---- Drawing on paper, in mm ----

const text = (str: string, x: number, y: number, h: number, more: { bold?: boolean; align?: "center" | "right"; color?: string } = {}): Mark => ({ t: "text", pos: { x, y }, angle: 0, str, height: h, align: more.align ?? "left", color: more.color ?? INK, ...(more.bold ? { look: { bold: true } } : {}) });
const rect = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const stroke = (pts: Vec2[], pen: number, color = INK, closed = true): Mark => ({ t: "stroke", pts, closed, pen, color });
const fill = (pts: Vec2[], color = INK): Mark => ({ t: "fill", rings: [pts], color });
/** One line, smaller where it doesn't fit, and cut off where that would make it too small to read. */
function line(str: string, x: number, y: number, h: number, room: number, more: { bold?: boolean; color?: string; least?: number } = {}): Mark {
  const look = more.bold ? ({ bold: true } as const) : false;
  const wide = (s: string) => textWidth(s, 1, look);
  const height = Math.max(Math.min(more.least ?? 2, h), Math.min(h, room / wide(str)));
  let out = str;
  while (out.length > 4 && wide(out) * height > room + 0.01) out = `${out.replace(/\.\.\.$/, "").slice(0, -1).trimEnd()}...`;
  return text(out, x, y, height, more);
}
const paperOf = (units: SheetUnits) => PAPER_SIZES.find((p) => p.id === (units === "in" ? "letter" : "a4"))!;

// ---- Labels ----

/** Label sheets that every office store has, mm. Avery gives the size of a label and how many; both layouts stand in the middle of the page. */
const LABELS = {
  in: { w: 101.6, h: 50.8, rows: 5, left: 3.97, top: 12.7, across: 106.375, buy: 'Avery 5163, or any Letter sheet with 10 labels of 4" x 2"' },
  mm: { w: 99.1, h: 38.1, rows: 7, left: 4.65, top: 15.15, across: 101.6, buy: "Avery L7163, or any A4 sheet with 14 labels of 99.1 x 38.1 mm" },
};
/** Thermal roll-printer preset: one 4" x 2" label per page. */
export const THERMAL_LABEL = { w: 101.6, h: 50.8, buy: '4" x 2" thermal roll (one label per page)' };
export type LabelPreset = "sheet" | "thermal";
export const labelSheet = (units: SheetUnits, preset: LabelPreset = "sheet") => (preset === "thermal" ? THERMAL_LABEL.buy : LABELS[units].buy);

export interface Label {
  id: string;
  piece: CutPiece;
  size: CutSize;
  wall: string;
  /** Which one it is of those with its number on its wall. */
  no: number;
  of: number;
  state: StateName;
  waits: number[];
  /** Instead of which one of its wall it is: for a panel that is cut again. */
  says?: string;
}
/** One for every counted panel: by number, as they are cut, and then by wall. */
export function labelsOf(color: WallColor, all: WallColor[], states: Map<string, PanelState>, numberOf?: NumberOf): Label[] {
  return wallsOf(all, numberOf)
    .flatMap((w) => w.rows.filter((r) => r.color === color.name).flatMap((r) => r.pieces.map((piece, i): Label => ({ id: r.id, piece, size: r.size, wall: w.name, no: i + 1, of: r.pieces.length, state: stateName(states.get(piece.key)), waits: states.get(piece.key)?.waits ?? [] }))))
    .map((l, i) => ({ l, i }))
    .sort((a, b) => numeric(a.l.id, b.l.id) || a.i - b.i)
    .map(({ l }) => l);
}

/** The panel as it stands on the elevation, and an arrow to its top. */
function look(ring: Vec2[], x: number, y: number, w: number, h: number): Mark[] {
  const arrow = 7;
  const b = boxOf(ring);
  const [long, high] = [b.maxX - b.minX, b.maxY - b.minY];
  const k = long > 0 && high > 0 ? Math.min((w - arrow - 2) / long, h / high) : 0;
  const mid = { x: x + (w - arrow - 2) / 2, y: y + h / 2 };
  const pts = ring.map((p) => ({ x: mid.x + (p.x - (b.minX + b.maxX) / 2) * k, y: mid.y + (p.y - (b.minY + b.maxY) / 2) * k }));
  const c = x + w - arrow / 2;
  const top = y + h - 4;
  return [stroke(pts, 0.35), text("UP", c, top + 1, 3.2, { bold: true, align: "center" }), fill([{ x: c, y: top }, { x: c + 3.2, y: top - 5 }, { x: c + 1.1, y: top - 5 }, { x: c + 1.1, y }, { x: c - 1.1, y }, { x: c - 1.1, y: top - 5 }, { x: c - 3.2, y: top - 5 }])];
}
function labelMarks(l: Label, name: string, pdf: string, list: CutList, x: number, y: number, w: number, h: number): Mark[] {
  const pad = 3.5;
  const say = (a: number, b: number) => `${lengthText(a, list.units)} wide x ${lengthText(b, list.units)} high`;
  const [left, room] = [x + pad, w - 2 * pad];
  const right = 34;
  const words = room - right - 2;
  // The smaller label has its lines closer together.
  const k = h / 50.8;
  const at = (down: number) => y + h - down * k;
  const { width, height, cutWidth, cutHeight } = l.size;
  const cut = !list.fold ? "Cut size: folded edges not given" : Math.abs(cutWidth - width) + Math.abs(cutHeight - height) < 0.1 ? "" : `Cut ${say(cutWidth, cutHeight)}`;
  const out = [
    line(l.id, left, at(12), 11 * k, words, { bold: true, least: 3 }),
    line(`Face ${say(width, height)}`, left, at(18.2), 3.7 * k, words, { bold: true }),
    ...(cut ? [line(cut, left, at(23), 3.4 * k, words)] : []),
    line(l.wall, left, at(30.2), 5 * k, room - right - 2, { bold: true, least: 2.6 }),
    line(l.says ?? `${l.no} of ${l.of} with this number on this wall`, left, at(34.7), 3 * k, words),
    line(name, left, at(39), 3 * k, words),
    ...look(l.piece.ring, x + w - pad - right, at(38.5), right, 35 * k),
  ];
  const material = materialOf(name, list.said);
  // Under the picture, for whoever lifts it.
  if (material) out.push(text(`About ${weightText(sizeKilos(l.size, material), list.units).slice(6)}`, x + w - pad - 9, at(41), 2.8 * k, { align: "right" }));
  const foot = at(47.2);
  if (l.state === "waiting") {
    const said = `DO NOT CUT. Waits for ${l.waits.length ? `no. ${l.waits.length > 8 ? `${l.waits.slice(0, 8).join(", ")} and more` : l.waits.join(", ")}` : "an answer"}`;
    const why = l.says && !l.waits.length ? "DO NOT CUT. The page that came with it says why" : said;
    out.push(fill(rect(left, foot, room, 5.6 * k)), line(why, left + 1.5, foot + 1.5 * k, 3.6 * k, room - 3, { bold: true, color: "#ffffff" }));
  } else {
    out.push(line(pdf, left, foot + 1.5 * k, 2.4 * k, l.state === "open" ? room - 40 : room, { least: 1.8 }));
    if (l.state === "open") out.push(text("NOT RELEASED YET", x + w - pad, foot + 1.5 * k, 3 * k, { bold: true, align: "right" }));
  }
  return out;
}
/** Stickers for the panels of one color. */
export function labelPdf(color: WallColor, all: WallColor[], states: Map<string, PanelState>, pdf: string, numberOf?: NumberOf, preset: LabelPreset = "sheet"): { pdf: Uint8Array; labels: number; sheets: number } {
  return printLabels(labelsOf(color, all, states, numberOf), color, pdf, preset);
}
/** To print at true size. Every state starts on a sheet of its own. */
export function printLabels(labels: Label[], { list, name }: WallColor, pdf: string, preset: LabelPreset = "sheet"): { pdf: Uint8Array; labels: number; sheets: number } {
  if (preset === "thermal") {
    const pages: PaperSheet[] = [];
    for (const state of STATES) {
      for (const l of labels.filter((q) => q.state === state.name)) {
        pages.push({ dl: { marks: labelMarks(l, name, pdf, list, 0, 0, THERMAL_LABEL.w, THERMAL_LABEL.h), bbox: null }, paper: { w: THERMAL_LABEL.w, h: THERMAL_LABEL.h } });
      }
    }
    return { pdf: pdfBytes(plotSheets(pages, { paper: { id: "thermal", label: '4" x 2" thermal', w: THERMAL_LABEL.w, h: THERMAL_LABEL.h }, landscape: false, scale: 1, title: `${name} labels`, compress: true }).pdf), labels: labels.length, sheets: pages.length };
  }
  const size = paperOf(list.units);
  const s = LABELS[list.units];
  const pages: PaperSheet[] = [];
  for (const state of STATES) {
    const mine = labels.filter((l) => l.state === state.name);
    const each = 2 * s.rows;
    for (let from = 0; from < mine.length; from += each) {
      const here = mine.slice(from, from + each);
      // Above the labels, where a sheet has a bare strip.
      const marks: Mark[] = [line(`${state.words}: labels ${from + 1} to ${from + here.length} of ${mine.length}. ${name}`, 10, size.h - s.top + 4.6, 2.8, size.w - 20, { bold: true }), line(`Print at actual size (100%), not "fit to page", on ${s.buy}.`, 10, size.h - s.top + 1.4, 2.3, size.w - 20)];
      for (const [i, l] of here.entries()) marks.push(...labelMarks(l, name, pdf, list, s.left + (i % 2) * s.across, size.h - s.top - (Math.floor(i / 2) + 1) * s.h, s.w, s.h));
      pages.push({ dl: { marks, bbox: null }, paper: { w: size.w, h: size.h } });
    }
  }
  return { pdf: pdfBytes(plotSheets(pages, { paper: size, landscape: false, scale: 1, title: `${name} labels`, compress: true }).pdf), labels: labels.length, sheets: pages.length };
}

// ---- Lists per wall ----

const MARGIN = 12;
const ROW = 7;

/** Pages to write on: words from the top down, and rows with a cell for every column. */
export function listPaper(units: SheetUnits, title: string) {
  const size = paperOf(units);
  const room = size.w - 2 * MARGIN;
  const pages: { sheet: PaperSheet; of: string }[] = [];
  let marks: Mark[] = [];
  let y = 0;
  return {
    room,
    page(of: string) {
      marks = [];
      pages.push({ sheet: { dl: { marks, bbox: null }, paper: { w: size.w, h: size.h } }, of });
      y = size.h - MARGIN;
    },
    skip(by: number) {
      y -= by;
    },
    /** Whether so many rows still have room. */
    fits: (rows: number, h = ROW) => y - rows * h >= MARGIN + 6,
    put(str: string, h: number, bold = false) {
      for (const l of wrapText(str, h, room, bold && { bold: true })) {
        y -= 1.4 * h;
        marks.push(text(l, MARGIN, y + 0.3 * h, h, { bold }));
      }
    },
    /** Cells from the left, each in its column. */
    row(widths: number[], cells: (string | Mark[])[], bold = false) {
      y -= ROW;
      let x = MARGIN;
      for (const [i, c] of cells.entries()) {
        if (typeof c === "string") {
          if (c) marks.push(line(c, x + 1, y + 2.3, 3.3, widths[i] - 2, { bold, least: 1.8 }));
        } else marks.push(...c.map((m) => (m.t === "text" ? { ...m, pos: { x: m.pos.x + x, y: m.pos.y + y } } : m.t === "stroke" ? { ...m, pts: m.pts.map((p) => ({ x: p.x + x, y: p.y + y })) } : m)));
        x += widths[i];
      }
      marks.push(stroke([{ x: MARGIN, y }, { x: MARGIN + room, y }], bold ? 0.4 : 0.13, bold ? INK : GRAY, false));
    },
    done(): Uint8Array {
      for (const [i, { sheet, of }] of pages.entries()) {
        const same = pages.filter((p) => p.of === of);
        sheet.dl.marks.push(line(`${of}${same.length > 1 ? `, page ${same.indexOf(pages[i]) + 1} of ${same.length}` : ""}`, MARGIN, 8, 2.8, room - 30), text(`${i + 1} / ${pages.length}`, size.w - MARGIN, 8, 2.8, { align: "right" }));
      }
      return pdfBytes(plotSheets(pages.map((p) => p.sheet), { paper: size, landscape: false, scale: 1, title, compress: true }).pdf);
    },
  };
}
/** An empty box to write in, in a row. */
export const blank = (x: number, w: number): Mark => stroke(rect(x, 1.2, w, ROW - 2.4), 0.2);

/** A page or more for every wall, to write on: how many of each number are cut, packed and hung. All walls together come first. */
export function wallPdf(colors: WallColor[], states: Map<string, PanelState>, pdf: string, warning: string, numberOf?: NumberOf): Uint8Array {
  const { units } = colors[0].list;
  const walls = wallsOf(colors, numberOf);
  const say = (a: number, b: number) => `${lengthText(a, units)} x ${lengthText(b, units)}`;
  const { room, page, skip, fits, put, row, done } = listPaper(units, `${pdf} per wall`);
  const total = walls.reduce((s, w) => s + w.panels, 0);

  const over = "All walls";
  page(over);
  put(`${pdf}: panels per wall`, 5.5, true);
  skip(1);
  put(colors.map((c) => c.name).join("; "), 3.4);
  put("Each wall has its own list on the next pages. Write in how many panels of each number are cut, packed and hung, so that a missing one shows before the crew stands at the wall. The numbers are those on the labels.", 3.2);
  put(warning, 3.2, true);
  skip(3);
  const first = [86, 40, 30, room - 156];
  const head = ["Wall", "Page and areas", "Panels", "Face"];
  row(first, head, true);
  for (const w of walls) {
    if (!fits(2)) {
      page(over);
      row(first, head, true);
    }
    row(first, [w.name, `${w.page}${w.areas.length ? `: ${w.areas.join(", ")}` : ""}`, String(w.panels), areaText(w.face, units)]);
  }
  row(first, ["All walls together, as in the cut list", "", String(total), areaText(walls.reduce((s, w) => s + w.face, 0), units)], true);

  const cols = [24, 43, 43, 15, 18, 18, 18, room - 179];
  const names = ["Panel", "Face, wide x high", "Cut size", "Pieces", "Cut", "Packed", "Hung", "Waiting"];
  for (const w of walls) {
    page(w.name);
    const [wait, open] = (["waiting", "open"] as const).map((k) => w.rows.flatMap((r) => r.pieces).filter((p) => stateName(states.get(p.key)) === k).length);
    put(w.name, 6, true);
    put(`${n(w.panels, "panel")}, ${areaText(w.face, units)}. Page ${w.page} of ${pdf}${w.areas.length ? `, area${w.areas.length > 1 ? "s" : ""} ${w.areas.join(", ")} on the marked PDF` : ""}.`, 3.4);
    if (wait) put(`${wait === w.panels ? (wait === 1 ? "The panel waits" : "All of them wait") : `${wait} of them ${wait === 1 ? "waits" : "wait"}`} for an answer: do not cut ${wait === 1 ? "it" : "them"} yet.`, 3.4, true);
    if (open) put(`${open} ${open === 1 ? "has" : "have"} no open question, but nobody has released ${open === 1 ? "it" : "them"} for cutting yet.`, 3.4, true);
    skip(2);
    let color = "";
    row(cols, names, true);
    for (const r of w.rows) {
      const next = colors.length > 1 && r.color !== color;
      if (!fits(next ? 2 : 1)) {
        page(w.name);
        put(`${w.name}, continued`, 4.5, true);
        skip(2);
        row(cols, names, true);
        color = "";
      }
      if (colors.length > 1 && r.color !== color) row([room], [r.color], true);
      color = r.color;
      const k = r.pieces.length;
      const waits = r.pieces.filter((p) => stateName(states.get(p.key)) === "waiting").length;
      const box: Mark[] = [blank(1, 7), text(`of ${k}`, 9, 2.3, 2.8)];
      const { list } = colors.find((c) => c.name === r.color)!;
      row(cols, [r.id, say(r.size.width, r.size.height), list.fold ? say(r.size.cutWidth, r.size.cutHeight) : "folds not given", String(k), box, box, box, waits ? String(waits) : ""]);
    }
    if (!fits(1)) page(w.name);
    row(cols, ["Total", "", "", String(w.panels), "", "", "", ""], true);
  }
  return done();
}
