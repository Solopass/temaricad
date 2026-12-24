// Text measurement shared by the canvas, hit-testing, PDF and DXF: Helvetica
// advance widths (Adobe AFM, 1/1000 em). Text "height" everywhere in this app
// is the em size, so a string's width = sum(widths) / 1000 × height.
import { PDF_GROW, type TextLook, faceOf } from "./fonts";
import type { TextEntity } from "./types";
import type { Vec2 } from "./vec";
import { add, rotate } from "./vec";

const ASCII = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, // space ! " # $ % & ' ( ) * + , - . /
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, // 0-9 : ; < = > ?
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, // @ A-O
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, // P-Z [ \ ] ^ _
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, // ` a-o
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, // p-z { | } ~
];
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, // space ! " # $ % & ' ( ) * + , - . /
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, // 0-9 : ; < = > ?
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, // @ A-O
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, // P-Z [ \ ] ^ _
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, // ` a-o
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584, // p-z { | } ~
];
/** Times, from its AFM files; a space to ~ as above. */
const TIMES = {
  serif: [250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541],
  serifBold: [250, 333, 555, 500, 500, 1000, 833, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333, 570, 570, 570, 500, 930, 722, 667, 722, 722, 667, 611, 778, 778, 389, 500, 778, 667, 944, 722, 778, 611, 778, 722, 556, 667, 722, 722, 1000, 722, 722, 667, 333, 278, 333, 581, 500, 333, 500, 556, 444, 556, 444, 333, 500, 556, 278, 333, 556, 278, 833, 556, 500, 556, 556, 444, 389, 333, 556, 500, 722, 500, 500, 444, 394, 220, 394, 520],
  serifItalic: [250, 333, 420, 500, 500, 833, 778, 214, 333, 333, 500, 675, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333, 675, 675, 675, 500, 920, 611, 611, 667, 722, 611, 611, 722, 722, 333, 444, 667, 556, 833, 667, 722, 611, 722, 611, 500, 556, 722, 611, 833, 611, 556, 556, 389, 278, 389, 422, 500, 333, 500, 500, 444, 500, 444, 278, 500, 500, 278, 278, 444, 278, 722, 500, 500, 500, 500, 389, 389, 278, 500, 444, 667, 444, 444, 389, 400, 275, 400, 541],
  serifBoldItalic: [250, 389, 555, 500, 500, 833, 778, 278, 333, 333, 500, 570, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333, 570, 570, 570, 500, 832, 667, 667, 667, 722, 667, 667, 722, 778, 389, 500, 667, 611, 889, 722, 722, 611, 722, 667, 556, 611, 722, 667, 889, 667, 611, 611, 333, 278, 333, 570, 500, 333, 500, 500, 444, 500, 444, 333, 500, 556, 278, 278, 500, 278, 778, 556, 500, 500, 500, 389, 389, 278, 556, 444, 667, 500, 444, 389, 348, 220, 348, 570],
};
const EXTRA: Record<string, number> = { "°": 400, "±": 584, "Ø": 778, "⌀": 778, "×": 584, "½": 834, "¼": 834, "¾": 834, "′": 191, "″": 355 };

/** Bold or not, or the whole look of the letters. */
type Look = boolean | TextLook | undefined;

export function charWidth(ch: string, look: Look = false): number {
  const c = ch.codePointAt(0)!;
  const { bold = false, italic = false, font = undefined } = typeof look === "object" ? look : { bold: look };
  if (ch === "\u00a0") return charWidth(" ", look); // a space that doesn't break
  const { kind, squeeze } = faceOf(font);
  if (kind === "mono") return 600 * PDF_GROW.mono;
  if (kind === "sans") return sansWidth(ch, c, bold) * squeeze;
  const w = c >= 32 && c <= 126 ? TIMES[bold ? (italic ? "serifBoldItalic" : "serifBold") : italic ? "serifItalic" : "serif"][c - 32] : (EXTRA[ch] ?? 556) * 0.9;
  return w * PDF_GROW.serif;
}

function sansWidth(ch: string, c: number, bold: boolean): number {
  if (c >= 32 && c <= 126) return (bold ? BOLD : ASCII)[c - 32];
  return EXTRA[ch] ?? 556;
}

export const LINE_HEIGHT = 1.35;

export const textLines = (str: string): string[] => str.split(/\r?\n/);

function singleLineWidth(str: string, h: number, look: Look = false): number {
  let w = 0;
  for (const ch of str) w += charWidth(ch, look);
  return (w / 1000) * h;
}

/** Width of `str` (or its widest line) at em size `h`. */
export function textWidth(str: string, h: number, look: Look = false): number {
  let max = 0;
  for (const line of textLines(str)) max = Math.max(max, singleLineWidth(line, h, look));
  return max;
}

/**
 * Break each line of `str` at spaces so it fits `width` at em size `h`, like a CAD paragraph with a set width.
 * A word wider than `width` stays whole. A width of 0 (or less) means no limit.
 */
export function wrapText(str: string, h: number, width: number, look: Look = false): string[] {
  const lines = textLines(str);
  if (!(width > 0) || !(h > 0)) return lines;
  const max = width * 1.0001; // text set to exactly its own width must not break
  return lines.flatMap((line) => {
    if (singleLineWidth(line, h, look) <= max) return [line];
    const out: string[] = [];
    let cur = "";
    // Each piece is a word with the spaces before it; spaces at a break are dropped.
    for (const piece of line.match(/\s*\S+/g) ?? []) {
      if (cur && singleLineWidth(cur + piece, h, look) > max) {
        out.push(cur);
        cur = piece.trimStart();
      } else cur += piece;
    }
    if (cur) out.push(cur);
    return out.length ? out : [""];
  });
}

/** The number at the start of a note, as in "1. ", "12) " or "A. ", with the spaces after it. */
export const NOTE_NUMBER = /^(?:\d{1,3}|[A-Za-z])[.)]\s+(?=\S)/;

/**
 * The words of a text as they are drawn: broken to its width when it has one. A numbered note that hangs has its other
 * lines moved in by spaces that don't break, which are as wide as its number in every place that draws text.
 */
export function shownText(e: Pick<TextEntity, "text" | "height" | "wrap" | "hang" | "align" | "widthFactor" | "style">): string {
  if (!e.wrap) return e.text;
  const width = e.wrap / (e.widthFactor ?? 1);
  if (!e.hang || e.align !== "left") return wrapText(e.text, e.height, width, e.style).join("\n");
  return textLines(e.text)
    .flatMap((line) => {
      const number = NOTE_NUMBER.exec(line)?.[0];
      if (!number) return wrapText(line, e.height, width, e.style);
      const pad = "\u00a0".repeat(Math.round(singleLineWidth(number, e.height, e.style) / singleLineWidth("\u00a0", e.height, e.style)));
      const room = width - singleLineWidth(pad, e.height, e.style);
      // Too narrow to hang anything.
      if (room < 2 * e.height) return wrapText(line, e.height, width, e.style);
      return wrapText(line.slice(number.length), e.height, room, e.style).map((l, i) => (i ? pad : number) + l);
    })
    .join("\n");
}

export type TextAlign = "left" | "center" | "right";

/**
 * Corners of a text box (CCW from bottom-left). The anchor is on the first line's
 * baseline at the left, centre or right; additional lines step down by LINE_HEIGHT * h.
 */
export function textBoxCorners(anchor: Vec2, str: string, h: number, angle: number, align: TextAlign = "left", widthFactor = 1, look: Look = false): Vec2[] {
  const lines = textLines(str);
  const w = textWidth(str, h, look) * widthFactor;
  const x0 = align === "left" ? 0 : align === "center" ? -w / 2 : -w;
  const lo = -0.22 * h - Math.max(0, lines.length - 1) * LINE_HEIGHT * h;
  const hi = 0.78 * h;
  return [
    { x: x0, y: lo },
    { x: x0 + w, y: lo },
    { x: x0 + w, y: hi },
    { x: x0, y: hi },
  ].map((p) => add(anchor, rotate(p, angle)));
}
