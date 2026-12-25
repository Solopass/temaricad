// A picture that lies behind the drawing to trace over. It is saved in the drawing, but never plotted.
import type { BBox } from "./types";
import { MAX_LINES, type PackedLines, readPacked } from "./underlayLines";
import type { Vec2 } from "./vec";

/** Where a PDF page came from. Its file is needed again to save the drawing onto a copy of it. */
export interface PdfSource {
  name: string;
  /** Not known in a browser. */
  path?: string;
  /** From 1. */
  page: number;
  /** Its length and fingerprint, to tell whether it is still the same file. */
  bytes: number;
  print: string;
}

export interface Underlay {
  /** Lower left corner, model mm. */
  at: Vec2;
  /** Model mm per pixel. */
  size: number;
  /** Pixels. */
  w: number;
  h: number;
  /** Mm of paper per pixel, when it is a page of a PDF. */
  paper?: number;
  pdf?: PdfSource;
  /** How much of it is faded away: 0 as it is, 1 gone. */
  fade: number;
  hidden?: true;
  /** The lines of a PDF page, to snap to. */
  lines?: PackedLines;
  /** Where words stand on a PDF page that panels were read from, as two corners of each, for dimensions to keep clear of. */
  words?: PackedLines;
  /** What each of them says, in the same order. */
  wordTexts?: string[];
  /** How wide that page draws its holes, mm of paper. */
  dots?: number;
  /** Don't snap to them. */
  noSnap?: true;
}

export const MAX_FADE = 0.95;
/** Characters of the picture's data URL: about 15 MB of picture. */
export const MAX_IMAGE = 20_000_000;

const pos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length <= MAX_LINES && v.every((t) => typeof t === "string" && t.length <= 1000);
export const isImage = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_IMAGE && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(v);

export const underlayBox = (u: Underlay): BBox => ({ minX: u.at.x, minY: u.at.y, maxX: u.at.x + u.w * u.size, maxY: u.at.y + u.h * u.size });

export function readSource(raw: unknown): PdfSource | null {
  const s = raw as Partial<PdfSource> | null;
  if (!s || typeof s !== "object" || typeof s.name !== "string" || !s.name || s.name.length > 500 || !Number.isInteger(s.page) || s.page! < 1 || !Number.isInteger(s.bytes) || !pos(s.bytes) || typeof s.print !== "string" || !/^[0-9a-f]{16}$/.test(s.print)) return null;
  return { name: s.name, ...(typeof s.path === "string" && s.path && s.path.length <= 4000 ? { path: s.path } : {}), page: s.page!, bytes: s.bytes, print: s.print };
}

/** A saved picture's place, checked again. Null when it is damaged. */
export function readUnderlay(raw: unknown): Underlay | null {
  const u = raw as Partial<Underlay> | null;
  if (!u || typeof u !== "object" || !Number.isFinite(u.at?.x) || !Number.isFinite(u.at?.y) || !pos(u.size) || !pos(u.w) || !pos(u.h)) return null;
  const lines = readPacked(u.lines);
  const words = readPacked(u.words);
  const pdf = pos(u.paper) ? readSource(u.pdf) : null;
  const fade = typeof u.fade === "number" && u.fade >= 0 ? Math.min(MAX_FADE, u.fade) : 0;
  return { at: { x: u.at!.x, y: u.at!.y }, size: u.size, w: u.w, h: u.h, fade, ...(pos(u.paper) ? { paper: u.paper } : {}), ...(pdf ? { pdf } : {}), ...(u.hidden ? { hidden: true } : {}), ...(lines ? { lines } : {}), ...(words ? { words } : {}), ...(words && isTexts(u.wordTexts) ? { wordTexts: u.wordTexts } : {}), ...(pos(u.dots) && u.dots < 10 ? { dots: u.dots } : {}), ...(u.noSnap ? { noSnap: true } : {}) };
}

/** The scale a PDF page was printed at: model mm per mm of paper. */
export const printedAt = (u: Underlay): number | undefined => u.paper && u.size / u.paper;

/** Width and height in pixels, from the first bytes of a PNG or JPEG. Null for anything else. */
export function imageSize(url: string): { w: number; h: number } | null {
  if (!isImage(url)) return null;
  const raw = atob(url.slice(url.indexOf(",") + 1));
  const at = (i: number) => raw.charCodeAt(i);
  const two = (i: number) => at(i) * 256 + at(i + 1);
  const ok = (w: number, h: number) => (w > 0 && h > 0 ? { w, h } : null);
  if (raw.startsWith("\x89PNG\r\n\x1a\n")) return ok(two(16) * 65536 + two(18), two(20) * 65536 + two(22));
  if (at(0) !== 0xff || at(1) !== 0xd8) return null;
  for (let i = 2; i + 9 < raw.length; ) {
    if (at(i) !== 0xff) return null;
    const m = at(i + 1);
    if (m === 0xff) i++;
    // The frame headers hold the size; C4, C8 and CC are other tables.
    else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok(two(i + 7), two(i + 5));
    else i += 2 + two(i + 2);
  }
  return null;
}

/** The same picture made larger or smaller so that `a` and `b` are `length` apart; `a` stays where it is. */
export function scaleUnderlay(u: Underlay, a: Vec2, b: Vec2, length: number): Underlay {
  const k = length / Math.hypot(b.x - a.x, b.y - a.y);
  return { ...u, size: u.size * k, at: { x: a.x + (u.at.x - a.x) * k, y: a.y + (u.at.y - a.y) * k } };
}
