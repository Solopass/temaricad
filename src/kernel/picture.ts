// Pictures placed in a drawing. A DXF only names their files: the bytes are in `CadDocument.pictures` once found, and until then
// a dashed box shows where a picture belongs and which file it is.
import type { PolygonEntity } from "./types";
import type { Vec2 } from "./vec";
import { isImage } from "./underlay";

/** What a placed picture shows. Its polygon has four corners: lower left, lower right, upper right, upper left, as the picture itself sees them. */
export interface Picture {
  /** The file as the drawing names it, path and all. */
  file: string;
  /** Pixels, as the drawing has them. */
  w: number;
  h: number;
  /** The part that shows, from 0,0 (lower left) to 1,1. */
  clip?: Vec2[];
  /** `clip` is what doesn't show. */
  outside?: true;
  /** How much of it is faded away: 0 as it is, 1 gone. */
  fade?: number;
  frame?: true;
  /** Switched off in the program that made it: only its frame shows. */
  off?: true;
  /** Set for something that can't be shown at all, such as a PDF laid under the drawing: what it is. */
  note?: string;
}
export type PictureEntity = PolygonEntity & { picture: Picture };

export const baseName = (file: string): string => file.split(/[\\/]/).pop() || file;
/** The words in the box that stands in for it. */
export const pictureLabel = (p: Picture): string => (p.note ? [p.note, baseName(p.file)].filter(Boolean).join(": ") : `Missing picture: ${baseName(p.file)}`);

const corner = (e: PictureEntity, p: Vec2): Vec2 => {
  const [o, u, , v] = e.points;
  return { x: o.x + (u.x - o.x) * p.x + (v.x - o.x) * p.y, y: o.y + (u.y - o.y) * p.x + (v.y - o.y) * p.y };
};
const WHOLE: Vec2[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

/** The outlines of the part that shows, to be filled even-odd. */
export function pictureRings(e: PictureEntity): Vec2[][] {
  const { clip, outside } = e.picture;
  const rings = clip ? (outside ? [WHOLE, clip] : [clip]) : [WHOLE];
  return rings.map((r) => r.map((p) => corner(e, p)));
}

/** The stand-in: its lines, and where its words go. */
export function pictureBox(e: PictureEntity): { lines: Vec2[][]; text: { pos: Vec2; angle: number; str: string; height: number } } {
  const [a, b, c, d] = WHOLE.map((p) => corner(e, p));
  const str = pictureLabel(e.picture);
  const [w, h] = [Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(d.x - a.x, d.y - a.y)];
  const height = Math.min(h / 5, (w * 0.9) / Math.max(1, str.length * 0.55));
  let angle = Math.atan2(b.y - a.y, b.x - a.x);
  if (Math.cos(angle) < -1e-9) angle += Math.PI;
  const down = 0.36 * height;
  // Above the crossing, so that the lines don't run through the words.
  const up = Math.min(h * 0.25, height * 1.2);
  const mid = corner(e, { x: 0.5, y: 0.5 });
  const lift = up - down;
  return { lines: [[a, b, c, d, a], [a, c], [b, d]], text: { pos: { x: mid.x - Math.sin(angle) * lift, y: mid.y + Math.cos(angle) * lift }, angle, str, height } };
}

const pos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
/** A saved picture, checked. Null when it is damaged. */
export function readPlaced(raw: unknown): Picture | null {
  const p = raw as Partial<Picture> | null;
  if (!p || typeof p !== "object" || typeof p.file !== "string" || !pos(p.w) || !pos(p.h)) return null;
  const clip = Array.isArray(p.clip) && p.clip.length >= 3 && p.clip.every((q) => Number.isFinite(q?.x) && Number.isFinite(q?.y)) ? p.clip.map((q) => ({ x: q.x, y: q.y })) : undefined;
  return {
    file: p.file,
    w: p.w,
    h: p.h,
    ...(clip ? { clip } : {}),
    ...(clip && p.outside ? { outside: true } : {}),
    ...(typeof p.fade === "number" && p.fade > 0 ? { fade: Math.min(1, p.fade) } : {}),
    ...(p.frame ? { frame: true } : {}),
    ...(p.off ? { off: true } : {}),
    ...(typeof p.note === "string" && p.note ? { note: p.note } : {}),
  };
}

/** The saved files, without damaged ones. */
export function readPictures(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const good = Object.entries(raw).filter((x): x is [string, string] => isImage(x[1]));
  return good.length ? Object.fromEntries(good) : undefined;
}
