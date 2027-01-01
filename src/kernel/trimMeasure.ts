// Lengths of trim runs measured on a page of a PDF. A point is kept in PDF points from the top left of the page as it is seen,
// so it does not hang on how large the page was drawn. The measured length is written into the run like a typed one.
import type { PageLine } from "./underlayLines";
import { lengthText } from "./readPanels";
import type { SheetUnits } from "./sheetDims";
import type { TrimRunTyped } from "./trim";
import { type Vec2, cross, dist, dot, sub } from "./vec";

export const POINT_MM = 25.4 / 72;
export type MarkPoint = [x: number, y: number];
export interface TrimMark {
  page: number;
  /** Left end, then right end. */
  ends: [MarkPoint, MarkPoint];
  joints?: MarkPoint[];
  /** Model mm per paper mm. */
  scale: number;
  /** For a slope seen straight on: "6:12" or "6" (in 12). */
  rise?: string;
  /** The length was changed by hand after it was measured, so measuring rules don't touch it. */
  typed?: boolean;
}

/** What a sloped run is longer than it looks. Throws where the rise can't be read. */
export function riseFactor(rise: string | undefined): number {
  const text = rise?.trim();
  if (!text) return 1;
  const m = /^(\d+(?:\.\d+)?)(?:\s*[:/]\s*(\d+(?:\.\d+)?))?$/.exec(text);
  const run = m?.[2] === undefined ? 12 : Number(m[2]);
  if (!m || !(run > 0)) throw new Error(`"${text}" is not a rise. Write it like 6:12.`);
  return Math.hypot(1, Number(m[1]) / run);
}

const pt = (p: MarkPoint): Vec2 => ({ x: p[0], y: p[1] });
/** The whole length, and where the joints stand along it from the left end, mm. */
export function measured(m: TrimMark): { length: number; joints: number[] } {
  const [a, b] = [pt(m.ends[0]), pt(m.ends[1])];
  const long = dist(a, b);
  const k = POINT_MM * m.scale * riseFactor(m.rise);
  const along = (m.joints ?? []).map((j) => (long ? dot(sub(pt(j), a), sub(b, a)) / long : 0));
  return { length: long * k, joints: along.filter((t) => t > 1e-6 && t < long - 1e-6).sort((x, y) => x - y).map((t) => t * k) };
}

/** To the nearest 1/8 inch, or mm. */
const rounded = (mm: number, units: SheetUnits) => (units === "in" ? Math.round(mm / 3.175) * 3.175 : Math.round(mm));
export const measuredText = (mm: number, units: SheetUnits) => lengthText(rounded(mm, units), units);

/** The run with what was measured on it. A length that was typed over stays; `again` measures it anew. */
export function applyMark(run: TrimRunTyped, mark: TrimMark, units: SheetUnits, again = false): TrimRunTyped {
  if (mark.typed && !again) return { ...run, at: mark };
  const { typed: _typed, ...at } = mark;
  const { length, joints } = measured(at);
  const hadJoints = !!run.at?.joints?.length;
  // Panels from joint to joint, the last one takes what is left.
  const pieces = joints.length ? [...joints.map((j, i) => measuredText(j - (joints[i - 1] ?? 0), units)), "rest"].join("; ") : hadJoints ? "" : run.pieces;
  return { ...run, at, length: measuredText(length, units), ...(pieces === undefined ? {} : { pieces }) };
}

/** Throws where a kept mark of a job file is damaged. */
export function checkMark(m: unknown, what: string): void {
  const q = m as TrimMark;
  const point = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v));
  if (!q || !Number.isInteger(q.page) || q.page < 1 || !(q.scale > 0) || !Number.isFinite(q.scale) || !Array.isArray(q.ends) || q.ends.length !== 2 || !q.ends.every(point) || (q.joints !== undefined && !(Array.isArray(q.joints) && q.joints.every(point)))) throw new Error(`the measured points of ${what} are damaged`);
  riseFactor(q.rise);
}

/** The point to take for a click: a corner, an end or a crossing within `tol`, else a spot on the nearest line, else the click. All in one system of coordinates. */
export function snapOn(lines: PageLine[], p: Vec2, tol: number): Vec2 {
  let best: Vec2 | null = null;
  let far = tol;
  const take = (q: Vec2) => {
    const d = dist(p, q);
    if (d <= far) [best, far] = [q, d];
  };
  const foot = (a: Vec2, b: Vec2): Vec2 => {
    const r = sub(b, a);
    const t = Math.min(1, Math.max(0, dot(sub(p, a), r) / (dot(r, r) || 1)));
    return { x: a.x + r.x * t, y: a.y + r.y * t };
  };
  // Only what passes near the click. An arc has its ends only.
  const near: { seg: [Vec2, Vec2]; d: number }[] = [];
  for (const l of lines) {
    if (l.soft) continue;
    take(l.pts[0]);
    take(l.pts[l.pts.length - 1]);
    if (l.pts.length !== 2) continue;
    const d = dist(p, foot(l.pts[0], l.pts[1]));
    if (d <= tol) near.push({ seg: [l.pts[0], l.pts[1]], d });
  }
  const segs = near.sort((a, b) => a.d - b.d).slice(0, 80).map((q) => q.seg);
  for (let i = 0; i < segs.length; i++) {
    const [a, b] = segs[i];
    const r = sub(b, a);
    for (let k = i + 1; k < segs.length; k++) {
      const [c, d] = segs[k];
      const s = sub(d, c);
      const den = cross(r, s);
      if (Math.abs(den) < 1e-9) continue;
      const t = cross(sub(c, a), s) / den;
      const u = cross(sub(c, a), r) / den;
      if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) take({ x: a.x + r.x * t, y: a.y + r.y * t });
    }
  }
  if (best) return best;
  far = tol;
  for (const [a, b] of segs) take(foot(a, b));
  return best ?? p;
}
