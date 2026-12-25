// The title block drawn in the corner of every sheet. One layout, used by the
// on-screen page, the Plot dialog's preview, and the PDF.
import type { CadDocument, Layout, TitleBlock } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { isImperial, sizeText } from "../kernel/panels";
import { triangleAt } from "../kernel/revisionCloud";
import { textWidth, wrapText } from "../kernel/textMetrics";
import { STRIP_TEXTS } from "../kernel/titleBlock";
import { revisionsOnSheet } from "./revisionMarks";
import { activeScale, layoutPaper, normalizeSheet, paperMm, setOnSheet, withoutScale } from "./sheetModel";
import { PRINT_SCALES, printScaleLabel, scaleLabel } from "./scales";

export interface TitleMark {
  /** Paper millimetres, origin at the block's lower left. */
  w: number;
  h: number;
  lines: [Vec2, Vec2][];
  texts: { pos: Vec2; str: string; h: number; align: "left" | "center"; bold?: boolean; color?: string }[];
}

export function titleBlockOf(doc: CadDocument): TitleBlock {
  const t = doc.titleBlock;
  return {
    title: t?.title ?? "",
    drawnBy: t?.drawnBy ?? "",
    date: t?.date ?? "",
    scale: t?.scale ?? "",
    sheetNo: t?.sheetNo || "1",
    ...Object.fromEntries((["form", ...STRIP_TEXTS, "parties", "revisions"] as const).flatMap((k) => (t?.[k] ? [[k, t[k]]] : []))),
  };
}

/** A sheet with viewports at several scales is labelled with its main one: the largest. */
function layoutScale(doc: CadDocument, layout: Layout): string | undefined {
  const main = [...layout.viewports].sort((a, b) => b.w * b.h - a.w * a.h)[0];
  if (!main?.scale) return undefined;
  // Panel details are enlarged, and each has its own scale under its title.
  // Details and sections say their own scale; a sheet at full size in a set is a cover or a sheet of those.
  const set = setOnSheet(doc, layout);
  return (set && set.panelView?.kind !== "fixings") || (main.scale === 1 && doc.titleBlock?.form === "strip") ? "As noted" : scaleWords(doc, main.scale);
}

/** A scale as the drawing's units have it: 1/4" = 1'-0" says little in a drawing in millimeters. */
export const scaleWords = (doc: CadDocument, k: number) => {
  if (k === 1) return scaleLabel(k);
  // Inches on paper for a foot, where that is a size on a scale ruler.
  const inch = 12 / k;
  if (isImperial(doc.units) && Math.abs(inch * 32 - Math.round(inch * 32)) < 1e-6) return `${sizeText(inch * 25.4, doc.units)} = 1'-0"`;
  // Site plans go by the engineer's ruler: 10 to 100 feet to the inch.
  if (isImperial(doc.units) && k >= 120) return printScaleLabel(k);
  return `1:${+k.toFixed(4)}`;
};

/** How the model is plotted: model mm per paper mm, and whether that came from fitting it to the paper. */
export interface PlottedAt {
  scale: number;
  fit?: boolean;
}

/** Words that name a scale (1:50, 1/4" = 1'-0", full size), and not "As noted" or "NTS". */
const NAMES_SCALE = /\d[^\d:=]*[:=]|\d\s*\/\s*\d|\d\s+to\s+\d|\b(full|half)\b/i;

/**
 * The scale in the title block of a plot of the model. At the drawing's own scale it is what was typed, if anything.
 * At another one a typed scale would be wrong, so it gives way to the real one. A drawing fitted to the paper is
 * "Not to scale", as on professional sheets, unless it happens to land on a scale that a ruler has.
 */
export function plottedScale(doc: CadDocument, at: PlottedAt = { scale: activeScale(doc) }): string {
  const typed = titleBlockOf(doc).scale;
  const own = activeScale(doc);
  if (typed && (nearScale(own, at.scale) || !NAMES_SCALE.test(typed))) return typed;
  return plottedWords(doc, at) ?? "Not to scale";
}

const nearScale = (a: number, b: number) => Math.abs(a - b) < 1e-3 * b;

/** The scale of a plot in words; none when it was fitted to the paper and is no usual scale. */
export function plottedWords(doc: CadDocument, at: PlottedAt): string | undefined {
  if (!at.fit) return scaleWords(doc, at.scale);
  const known = [activeScale(doc), ...PRINT_SCALES.map(([, k]) => k)].find((k) => nearScale(k, at.scale));
  return known ? scaleWords(doc, known) : undefined;
}

/**
 * The number of a sheet. The one filled in is that of the first sheet, and the next ones count on from it: 1, 2, 3 or
 * A-101, A-102. The model is the first sheet when the others were made for its details and flat patterns.
 */
export function sheetNumber(doc: CadDocument, layout?: Layout | null): string {
  if (layout?.number) return layout.number;
  const first = titleBlockOf(doc).sheetNo;
  const layouts = doc.layouts ?? [];
  const at = layout ? layouts.findIndex((l) => l.id === layout.id) : -1;
  if (at < 0) return first;
  const n = at + (layouts.every((l) => setOnSheet(doc, l)) ? 1 : 0);
  if (!n) return first;
  const digits = /\d+$/.exec(first)?.[0];
  if (!digits || digits.length > 9) return `${first}-${n + 1}`;
  return first.slice(0, -digits.length) + String(+digits + n).padStart(digits.length, "0");
}

/** Names that say nothing about what a sheet shows: Layout 1, sheet-a1. */
const PLAIN_NAME = /^(layout|sheet)?[\s_-]*[a-z]?[\s_-]*[\d.]*$/i;
/**
 * The drawing's title. One that was not filled in is the title of the wall whose panels the sheet shows, or the name of
 * the sheet; with several walls or none there is no title.
 */
export function drawingTitle(doc: CadDocument, layout?: Layout | null): string {
  const typed = titleBlockOf(doc).title.trim();
  if (typed) return typed;
  const walls = doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels && !e.bufferOf ? [{ name: e.panels.name?.trim() ?? "", points: e.points }] : []));
  const main = layout ? [...layout.viewports].sort((a, b) => b.w * b.h - a.w * a.h)[0] : undefined;
  const seen = main && !setOnSheet(doc, layout!) ? walls.filter((w) => w.points.some((p) => Math.abs(p.x - main.cx) <= (main.w * main.scale) / 2 && Math.abs(p.y - main.cy) <= (main.h * main.scale) / 2)) : walls;
  const names = new Set((seen.length ? seen : walls).map((w) => w.name));
  if (names.size === 1 && !names.has("")) return [...names][0];
  return layout && !layout.title && !PLAIN_NAME.test(layout.name) ? layout.name : "";
}

/** What the sheet shows: its own title, or the name of its tab. The model has the drawing's title. */
export const sheetTitle = (doc: CadDocument, layout?: Layout | null): string => (layout ? layout.title || layout.name : drawingTitle(doc) || "Untitled");

/** Every sheet of the set with its number and title, in order: the model too when the other sheets were made for its details. */
export function sheetList(doc: CadDocument): { number: string; title: string; layout?: string }[] {
  const layouts = doc.layouts ?? [];
  const model = layouts.every((l) => setOnSheet(doc, l)) ? [{ number: sheetNumber(doc), title: sheetTitle(doc) }] : [];
  return [...model, ...layouts.map((l) => ({ number: sheetNumber(doc, l), title: sheetTitle(doc, l), layout: l.name }))];
}

/** Paper mm: the title block stands this far from the edges of the sheet. */
export const TITLE_AT = 8;
const STRIP_WIDE = 84;
/** On lower paper the strip has no room for its words. */
const STRIP_LEAST = 270;
const CORNER = { w: 168, h: 22 };
const stripOn = (doc: CadDocument, paper: { w: number; h: number }) => doc.titleBlock?.form === "strip" && paper.h >= STRIP_LEAST && paper.w >= STRIP_LEAST;

/** What the title block leaves free on a sheet, paper mm from its lower left corner. */
export function sheetRoom(doc: CadDocument, paper: { w: number; h: number }): { x: number; y: number; w: number; h: number } {
  if (stripOn(doc, paper)) return { x: TITLE_AT + 4, y: TITLE_AT + 4, w: paper.w - 2 * TITLE_AT - STRIP_WIDE - 8, h: paper.h - 2 * TITLE_AT - 8 };
  return { x: 10, y: 36, w: Math.max(40, paper.w - 20), h: Math.max(40, paper.h - 46) };
}

/**
 * The block's lines and words, independent of where on the page it sits. `layout` is the sheet it is drawn on, if any.
 * `corner`: the small block, for a drawing without a page around it. `at`: how the model is plotted, when not as it stands on its page.
 */
export function titleBlockLocal(doc: CadDocument, layout?: Layout | null, corner = false, at?: PlottedAt): TitleMark {
  const tb = titleBlockOf(doc);
  const scale = layout && !tb.scale && withoutScale(doc, layout) ? "" : (layout && (tb.scale || layoutScale(doc, layout))) || plottedScale(doc, at);
  const paper = layout ? layoutPaper(doc, layout) : paperMm(normalizeSheet(doc.sheet));
  if (!corner && stripOn(doc, paper)) return strip(doc, tb, layout, scale, paper);
  const { w, h } = CORNER;
  const lines: [Vec2, Vec2][] = [
    [{ x: 0, y: 0 }, { x: w, y: 0 }],
    [{ x: w, y: 0 }, { x: w, y: h }],
    [{ x: w, y: h }, { x: 0, y: h }],
    [{ x: 0, y: h }, { x: 0, y: 0 }],
    [{ x: 0, y: 11 }, { x: w - 28, y: 11 }],
    [{ x: w - 28, y: 0 }, { x: w - 28, y: h }],
    [{ x: 56, y: 0 }, { x: 56, y: 11 }],
    [{ x: 112, y: 0 }, { x: 112, y: 11 }],
  ];
  const revision = revisionsOnSheet(doc, tb.revisions ?? [], layout).at(-1)?.no;
  const title = [...new Set([drawingTitle(doc, layout), layout?.title])].filter(Boolean).join(": ") || "Untitled";
  return {
    w,
    h,
    lines,
    texts: [
      { pos: { x: 3, y: 14.2 }, str: title, h: Math.min(4.2, (4.2 * (w - 34)) / textWidth(title, 4.2)), align: "left" },
      { pos: { x: 2, y: 3.4 }, str: tb.drawnBy || "Drawn by", h: 2.6, align: "left" },
      { pos: { x: 58, y: 3.4 }, str: tb.date || "Date", h: 2.6, align: "left" },
      { pos: { x: 114, y: 3.4 }, str: scale, h: 2.6, align: "left" },
      { pos: { x: w - 14, y: 8 }, str: sheetNumber(doc, layout), h: 4, align: "center" },
      ...(revision ? [{ pos: { x: w - 14, y: 2.6 }, str: `REV ${revision}`, h: Math.min(2.6, (2.6 * 24) / textWidth(`REV ${revision}`, 2.6)), align: "center" as const }] : []),
    ],
  };
}

/**
 * The block down the right side, as shop drawings have it: whose job it is at the top, then room for the reviewer's
 * stamp, the revisions, and what sheet this is in the lower right corner, where a folded set still shows it.
 */
function strip(doc: CadDocument, tb: TitleBlock, layout: Layout | null | undefined, scale: string, paper: { w: number; h: number }): TitleMark {
  const [w, h] = [STRIP_WIDE, paper.h - 2 * TITLE_AT];
  const lines: TitleMark["lines"] = [];
  const texts: TitleMark["texts"] = [];
  const line = (x0: number, y0: number, x1: number, y1: number) => lines.push([{ x: x0, y: y0 }, { x: x1, y: y1 }]);
  const across = (y: number) => line(0, y, w, y);
  const text = (x: number, y: number, str: string, size: number, o: Partial<TitleMark["texts"][number]> = {}) => str && texts.push({ pos: { x, y }, str, h: size, align: "left", ...o });
  const label = (y: number, str: string) => text(2, y, str, 1.9);
  /** Words in as many lines as there is room for, smaller when they need it. Returns where the next line goes. */
  const block = (y: number, str: string, size: number, most: number, bold = false) => {
    let s = size;
    let rows = wrapText(str, s, w - 6, bold);
    while (s > 0.5 * size && (rows.length > most || rows.some((r) => textWidth(r, s, bold) > w - 5))) rows = wrapText(str, (s *= 0.92), w - 6, bold);
    rows.slice(0, most).forEach((r, i) => text(3, y - i * 1.35 * s, r, s, bold ? { bold } : {}));
    return y - Math.min(rows.length, most) * 1.35 * s;
  };
  // The frame of the whole sheet, and the strip.
  const left = -(paper.w - 2 * TITLE_AT - w);
  line(left, 0, w, 0);
  line(left, h, w, h);
  line(left, 0, left, h);
  line(w, 0, w, h);
  line(0, 0, 0, h);

  // From the bottom up.
  const number = sheetNumber(doc, layout);
  label(20, "SHEET NUMBER");
  text(w / 2, 7.5, number, Math.min(11, (11 * (w - 8)) / textWidth(number, 11, true)), { align: "center", bold: true });
  const all = sheetList(doc);
  const at = all.findIndex((s) => s.layout === layout?.name);
  if (at >= 0 && all.length > 1) text(w / 2, 2.4, `SHEET ${at + 1} OF ${all.length}`, 2.2, { align: "center" });
  across(23);
  label(41.5, "SHEET TITLE");
  block(36, sheetTitle(doc, layout).toUpperCase(), 4.4, 3, true);
  across(44.5);
  let y = 44.5;
  for (const [name, value] of [["DATE", tb.date], ["CHECKED BY", tb.checkedBy], ["DRAWN BY", tb.drawnBy], ["JOB NO.", tb.jobNo], ["SCALE", scale]] as const) {
    text(2, y + 2.2, name, 1.9);
    text(26, y + 2, value ?? "", Math.min(2.8, (2.8 * (w - 29)) / Math.max(1, textWidth(value ?? "", 2.8))));
    y += 6.5;
    across(y);
  }
  line(24, 44.5, 24, y);
  if (tb.status) {
    const size = Math.min(4.6, (4.6 * (w - 6)) / textWidth(tb.status, 4.6, true));
    text(w / 2, y + 7 - 0.36 * size, tb.status, size, { align: "center", bold: true, color: "#b00018" });
    y += 14;
    across(y);
  }

  // From the top down.
  let top = h - 5;
  label(top, "PROJECT");
  top = block(top - 7, (tb.project || drawingTitle(doc, layout) || "Untitled").toUpperCase(), 5.4, 3, true);
  if (tb.address) top = block(top, tb.address, 2.8, 3);
  top -= 1;
  across(top);
  // A line for each revision, the last one at the top; the oldest go when there is no more room.
  const rows = revisionsOnSheet(doc, tb.revisions ?? [], layout);
  const parties = tb.parties ?? [];
  for (const p of parties) {
    if (top - 12 < y + 24) break;
    label(top - 4, p.role.toUpperCase());
    top = block(top - 8.5, p.name, 3, 2) - 0.5;
    across(top);
  }
  const shown = rows.slice(-Math.max(1, Math.min(rows.length, Math.floor((top - y - 12) / 6)))).reverse();
  const cells = Math.min(Math.max(shown.length, 4), Math.max(1, Math.floor((top - y - 12) / 6)));
  const from = y;
  for (let i = 0; i < cells; i++) {
    const r = shown[cells - 1 - i];
    if (r) {
      if (r.marked) {
        // The same triangle as on the drawing.
        const t = triangleAt({ x: 4.25, y: y + 0.6 }, r.no, 0.56);
        t.points.forEach((p, j) => line(p.x, p.y, t.points[(j + 1) % 3].x, t.points[(j + 1) % 3].y));
        text(t.text.x, t.text.y, r.no, t.textHeight * 0.56, { align: "center" });
      } else text(2, y + 2, r.no, 2.4);
      text(10, y + 2, r.date, 2.4);
      text(31, y + 2, r.text, Math.min(2.4, (2.4 * (w - 33)) / Math.max(1, textWidth(r.text, 2.4))));
    }
    across((y += 6));
  }
  for (const [x, name] of [[2, "NO."], [10, "DATE"], [31, "REVISION"]] as const) text(x, y + 1.6, name, 1.9);
  across((y += 5));
  for (const x of [8.5, 29.5]) line(x, from, x, y);
  // What is left is for the stamp of whoever reviews the set.
  if (top - y > 12) label(top - 4, "REVIEW STAMP");
  return { w, h, lines, texts };
}

/** The title block to draw on a sheet. One from another program's file brings its own, or has none unless this drawing's was filled in. */
export function layoutTitle(doc: CadDocument, layout: Layout): TitleMark | undefined {
  if (layout.entities && (layout.entities.length || !doc.titleBlock)) return undefined;
  return titleBlockLocal(doc, layout);
}
