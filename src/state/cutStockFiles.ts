// The sheets of a cut list as a PDF for the shop: how the pieces lie on every full sheet, with their numbers and cut sizes.
import { type PaperSheet, plotSheets } from "../io/pdfPlotter";
import { pdfBytes } from "../io/pdfWriter";
import { type Mark, PAPER_SIZES } from "../io/plot";
import { lengthText } from "../kernel/readPanels";
import { textWidth } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import type { CutList } from "./cutList";
import { CUT_WARNING, sizePaint } from "./cutListFiles";
import { type StockCount, sheetText, usedOf } from "./cutStock";

const INK = "#0b2e83";
const MARGIN = 12;
/** Between a drawing and what stands above it, mm. */
const HEAD = 9;

const text = (str: string, pos: Vec2, height: number, more: { align?: "center"; bold?: boolean; angle?: number } = {}): Mark => ({ t: "text", pos, angle: more.angle ?? 0, str, height, align: more.align ?? "left", color: INK, ...(more.bold ? { look: { bold: true } } : {}) });
const rect = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
/** Words in lines no longer than `width`, mm. */
function wrap(s: string, height: number, width: number): string[] {
  const lines = [""];
  for (const word of s.split(" ")) {
    const more = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && textWidth(more, height) > width) lines.push(word);
    else lines[lines.length - 1] = more;
  }
  return lines;
}

/** The number of a piece and, where there is room, its size below it; along the longer side. */
function labels(id: string, size: string, x: number, y: number, w: number, h: number): Mark[] {
  const up = h > w;
  const [long, short] = up ? [h, w] : [w, h];
  const fit = (s: string, share: number, most: number) => Math.min(most, share * short, (0.92 * long) / textWidth(s, 1, { bold: true }));
  const at = (off: number): Vec2 => (up ? { x: x + w / 2 - off, y: y + h / 2 } : { x: x + w / 2, y: y + h / 2 + off });
  const angle = up ? Math.PI / 2 : 0;
  const small = fit(size, 0.36, 2.6);
  const words = (s: string, height: number, middle: number) => text(s, at(middle - 0.36 * height), height, { align: "center", bold: true, angle });
  if (small < 1.4) return [words(id, Math.max(0.8, fit(id, 0.75, 3.4)), 0)];
  const large = fit(id, 0.46, 3.4);
  return [words(id, large, 0.55 * small), words(size, small, -0.6 * large)];
}

/** Every way that sheets are cut, once, with how many sheets are cut like it. */
export function stockPdf(list: CutList, name: string, s: StockCount): Uint8Array {
  const size = PAPER_SIZES.find((p) => p.id === (list.units === "in" ? "letter" : "a4"))!;
  const paper = { w: size.h, h: size.w };
  const say = (mm: number) => lengthText(mm, list.units);
  const room = { w: paper.w - 2 * MARGIN, h: paper.h - 2 * MARGIN };
  const k = Math.min(room.w / s.width, (room.h - HEAD) / s.height);
  const [w, h] = [s.width * k, s.height * k];
  const pages: PaperSheet[] = [];
  let marks: Mark[] = [];
  let y = 0;
  const page = () => {
    marks = [];
    pages.push({ dl: { marks, bbox: null }, paper });
    y = paper.h - MARGIN;
  };
  const say2 = (str: string, height: number, bold = false) => {
    for (const line of wrap(str, height, room.w)) {
      y -= 1.4 * height;
      marks.push(text(line, { x: MARGIN, y: y + 0.3 * height }, height, { bold }));
    }
  };
  page();
  say2(`${name}: how the pieces lie on the sheets`, 5, true);
  y -= 1;
  say2(s.notes[0], 4, true);
  for (const line of [...s.notes.slice(1), `Sizes are ${list.fold ? "cut sizes with the folded edges" : "the visible face"}. Numbers as in the cut list. Drawn to a scale, but cut by the sizes and not by measuring here.`, CUT_WARNING]) say2(line, 3.2);
  let from = 1;
  for (const [i, layout] of s.layouts.entries()) {
    if (y - HEAD - h < MARGIN - 0.01) page();
    const to = from + layout.times - 1;
    y -= HEAD;
    marks.push(text(`Layout ${i + 1}: ${layout.times > 1 ? `sheets ${from} to ${to}, ${layout.times} cut alike` : `sheet ${from}`} (of ${s.sheets}). ${sheetText(s.asked, list.units)}, ${layout.places.length} piece${layout.places.length === 1 ? "" : "s"}${layout.times > 1 ? " on each" : ""}, ${Math.round(100 * usedOf(s, layout))}% used.`, { x: MARGIN, y: y + 2 }, 3.2, { bold: true }));
    from = to + 1;
    y -= h;
    marks.push({ t: "stroke", pts: rect(MARGIN, y, w, h), closed: true, pen: 0.35, color: "#000000" });
    for (const p of layout.places) {
      const piece = s.pieces[p.piece];
      const box = [MARGIN + p.x * k, y + p.y * k, p.w * k, p.h * k] as const;
      marks.push({ t: "fill", rings: [rect(...box)], color: pale(sizePaint(list, piece.id)) }, { t: "stroke", pts: rect(...box), closed: true, pen: 0.13, color: INK }, ...labels(piece.id, `${say(piece.width)} x ${say(piece.height)}`, ...box));
    }
  }
  return pdfBytes(plotSheets(pages, { paper: size, landscape: true, scale: 1, title: `${name} sheets`, compress: true }).pdf);
}
/** The color of a size on the marked sheets, mixed with white. */
const pale = (c: string) => `#${[1, 3, 5].map((i) => Math.round(255 - 0.45 * (255 - parseInt(c.slice(i, i + 2), 16))).toString(16).padStart(2, "0")).join("")}`;
