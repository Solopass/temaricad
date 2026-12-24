// A picture that lies behind the drawing to trace over. It is saved in the drawing, but never plotted.
import type { BBox } from "./types";
import { type PackedLines, readPacked } from "./underlayLines";
import type { Vec2 } from "./vec";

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
  /** How much of it is faded away: 0 as it is, 1 gone. */
  fade: number;
  hidden?: true;
  /** The lines of a PDF page, to snap to. */
  lines?: PackedLines;
  /** Don't snap to them. */
  noSnap?: true;
}

export const MAX_FADE = 0.95;
/** Characters of the picture's data URL: about 15 MB of picture. */
export const MAX_IMAGE = 20_000_000;

const pos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
export const isImage = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_IMAGE && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(v);

export const underlayBox = (u: Underlay): BBox => ({ minX: u.at.x, minY: u.at.y, maxX: u.at.x + u.w * u.size, maxY: u.at.y + u.h * u.size });

/** A saved picture's place, checked again. Null when it is damaged. */
export function readUnderlay(raw: unknown): Underlay | null {
  const u = raw as Partial<Underlay> | null;
  if (!u || typeof u !== "object" || !Number.isFinite(u.at?.x) || !Number.isFinite(u.at?.y) || !pos(u.size) || !pos(u.w) || !pos(u.h)) return null;
  const lines = readPacked(u.lines);
  const fade = typeof u.fade === "number" && u.fade >= 0 ? Math.min(MAX_FADE, u.fade) : 0;
  return { at: { x: u.at!.x, y: u.at!.y }, size: u.size, w: u.w, h: u.h, fade, ...(pos(u.paper) ? { paper: u.paper } : {}), ...(u.hidden ? { hidden: true } : {}), ...(lines ? { lines } : {}), ...(u.noSnap ? { noSnap: true } : {}) };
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
