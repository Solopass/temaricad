// What can be measured on site for the panels of a job: rows of panels from end to end, the parts of them beside openings, and the
// openings, each across and up. Real walls are never quite what is drawn, and panels are cut to the wall.
//
// Rows are found by looking along a line across the wall, so it makes no difference whether joints line up from row to row.
import { type Box, boxOf } from "../kernel/colorFaces";
import { POINT_MM } from "../kernel/sheetPage";
import type { Vec2 } from "../kernel/vec";
import { type CutList, type CutPiece, together } from "./cutList";

export type SpanSide = "width" | "height";
/** Where a length on a page is, in points: its two ends along it, and a line across that it lies on. */
export interface SpanPlace {
  page: number;
  side: SpanSide;
  from: number;
  to: number;
  at: number;
  /** Between two panels instead of along them: a window, a door, or another material. */
  opening?: true;
}
/** One line across the panels. For an opening `keys` are the two panels beside it. */
export interface SpanRow {
  keys: string[];
  /** From where to where across. */
  lo: number;
  hi: number;
  /** Openings inside it. */
  gaps: { from: number; to: number; size: number }[];
  joints: number;
  /** What the sizes of the list and the drawn joints add up to, mm. */
  sum: number;
}
export interface Span extends SpanPlace {
  /** The title of the elevation, when the sheet has one. */
  wall?: string;
  rows: SpanRow[];
  /** What the panels, joints and openings come to by the list, mm. */
  drawn: number;
  /** The same by the lines of the sheet. */
  lines: number;
}

const wide = (b: Box) => b.maxX - b.minX;
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];
/** Ends closer than this are the same one, in points. */
const SAME = 0.8;
/** Panels nearer to each other than this belong to one wall, mm. */
const WALL = 900;
/** A space at least this wide is an opening. What is narrower is a joint, or a trim that stays as it is drawn, mm. */
const LEAST_OPENING = 150;

interface Hit {
  p: CutPiece;
  from: number;
  to: number;
}
/** Where a line at `v` across the panels cuts one. */
function hitAt(p: CutPiece, v: number, up: boolean): Hit | null {
  const at = p.ring.flatMap((a, i) => {
    const b = p.ring[(i + 1) % p.ring.length];
    const [s, t] = up ? [a.x, b.x] : [a.y, b.y];
    if (s > v === t > v) return [];
    const k = (v - s) / (t - s);
    return [up ? a.y + k * (b.y - a.y) : a.x + k * (b.x - a.x)];
  });
  return at.length ? { p, from: Math.min(...at), to: Math.max(...at) } : null;
}

/** Width and height of a panel without what a size measured on site changed. */
export const sizeBefore = (p: Pick<CutPiece, "width" | "height" | "drawnSize">): [number, number] => p.drawnSize ?? [p.width, p.height];

/** Everything on the pages that can be measured. The lists are those of all colors of a job, as a wall can have several. */
export function spansOf(lists: Pick<CutList, "pieces" | "areas" | "scales" | "joint" | "units">[]): Span[] {
  const out: Span[] = [];
  const step = lists[0]?.units === "in" ? 25.4 / 16 : 1;
  const joint = median(lists.flatMap((l) => (l.joint ? [l.joint] : []))) ?? 0;
  for (const { page, scale } of [...new Map(lists.flatMap((l) => l.scales).map((s) => [s.page, s])).values()].sort((a, b) => a.page - b.page)) {
    const K = scale * POINT_MM;
    // One on a slope is no part of a level row, and what stands beside it neither.
    const pieces = lists.flatMap((l) => l.pieces).filter((p) => p.page === page && !p.out);
    const of = together(pieces.map((p) => p.box), WALL / K);
    const walls = new Map<number, CutPiece[]>();
    pieces.forEach((p, i) => (walls.get(of[i]) ?? walls.set(of[i], []).get(of[i])!).push(p));
    const sorted = [...walls.values()].map((ps) => ({ ps, box: boxOf(ps.flatMap((p) => p.ring)) })).sort((a, b) => Math.round((b.box.maxY - a.box.maxY) / 60) || a.box.minX - b.box.minX);
    for (const { ps } of sorted) {
      const title = lists.flatMap((l) => l.areas).find((a) => a.page === page && a.title && ps.some((p) => p.area === a.letter))?.title;
      for (const side of ["width", "height"] as const) {
        const up = side === "height";
        const found: Span[] = [];
        const add = (from: number, to: number, row: SpanRow, opening?: true) => {
          const has = found.find((s) => !s.opening === !opening && Math.abs(s.from - from) < SAME && Math.abs(s.to - to) < SAME);
          if (!has) return void found.push({ page, side, from, to, at: (row.lo + row.hi) / 2, ...(opening ? { opening } : {}), ...(title ? { wall: title } : {}), rows: [row], drawn: 0, lines: (to - from) * K });
          const twin = has.rows.find((r) => r.keys.join() === row.keys.join());
          if (twin) [twin.lo, twin.hi] = [Math.min(twin.lo, row.lo), Math.max(twin.hi, row.hi)];
          else has.rows.push(row);
        };
        const cuts = [...new Set(ps.flatMap((p) => p.ring.map((q) => (up ? q.x : q.y))))].sort((a, b) => a - b);
        for (let i = 1; i < cuts.length; i++) {
          const [lo, hi] = [cuts[i - 1], cuts[i]];
          // Between two rows, or a hair of a corner that is drawn a little off.
          if (hi - lo < Math.max(0.3, 60 / K)) continue;
          const hits = ps.flatMap((p) => hitAt(p, (lo + hi) / 2, up) ?? []).sort((a, b) => a.from - b.from);
          if (!hits.length || hits.some((h) => h.p.angle)) continue;
          // Two panels at one place: the sheet contradicts itself, so nothing adds up there.
          if (hits.some((h, k) => k && h.from < hits[k - 1].to - 1)) continue;
          // Without what site sizes added, and only what is there at this line: beside a notch a panel is narrower.
          const size = (h: Hit) => {
            const notch = ((up ? h.p.box.maxY - h.p.box.minY : wide(h.p.box)) - (h.to - h.from)) * K;
            return sizeBefore(h.p)[up ? 1 : 0] - (notch < 3 ? 0 : Math.round(notch / step) * step);
          };
          const spaces = hits.slice(1).map((h, k) => ({ from: hits[k].to, to: h.from, mm: (h.from - hits[k].to) * K }));
          const known = (mm: number) => (joint && Math.abs(mm - joint) < 0.25 * joint + 0.2 * K ? joint : Math.max(0, Math.round(mm / step) * step));
          const row = (a: number, b: number): SpanRow => {
            const mine = spaces.slice(a, b);
            const gaps = mine.filter((g) => g.mm >= LEAST_OPENING).map((g) => ({ from: g.from, to: g.to, size: known(g.mm) }));
            return { keys: hits.slice(a, b + 1).map((h) => h.p.key), lo, hi, gaps, joints: mine.length - gaps.length, sum: hits.slice(a, b + 1).reduce((s, h) => s + size(h), 0) + mine.reduce((s, g) => s + known(g.mm), 0) };
          };
          const last = hits.length - 1;
          add(hits[0].from, hits[last].to, row(0, last));
          let start = 0;
          spaces.forEach((g, k) => {
            if (g.mm < LEAST_OPENING) return;
            add(hits[start].from, hits[k].to, row(start, k));
            add(g.from, g.to, { keys: [hits[k].p.key, hits[k + 1].p.key], lo, hi, gaps: [], joints: 0, sum: known(g.mm) }, true);
            start = k + 1;
          });
          if (start) add(hits[start].from, hits[last].to, row(start, last));
        }
        for (const s of found) s.drawn = median(s.rows.map((r) => r.sum));
        out.push(...found.sort((a, b) => Number(!!a.opening) - Number(!!b.opening) || b.to - b.from - (a.to - a.from) || a.from - b.from));
      }
    }
  }
  return out;
}

/** The one at a place that was noted before. The page can have been read a little differently since. */
export function spanAt(spans: Span[], p: SpanPlace): Span | undefined {
  const near = spans.filter((s) => s.page === p.page && s.side === p.side && !s.opening === !p.opening && Math.abs(s.from - p.from) < 2 * SAME && Math.abs(s.to - p.to) < 2 * SAME);
  // Two walls can stand above each other with the same ends.
  const off = (s: Span) => Math.min(...s.rows.map((r) => Math.max(0, r.lo - p.at, p.at - r.hi)));
  const best = near.sort((a, b) => off(a) - off(b))[0];
  return best && off(best) < 0.5 * wide({ minX: Math.min(...best.rows.map((r) => r.lo)), maxX: Math.max(...best.rows.map((r) => r.hi)), minY: 0, maxY: 0 }) + 2 ? best : undefined;
}
export const placeOfSpan = ({ page, side, from, to, at, opening }: SpanPlace): SpanPlace => ({ page, side, from: +from.toFixed(2), to: +to.toFixed(2), at: +at.toFixed(2), ...(opening ? { opening } : {}) });
/** A place on the page, for something along (`a`) and across (`b`) a length. */
export const spanPoint = (s: Pick<SpanPlace, "side">, a: number, b: number): Vec2 => (s.side === "width" ? { x: a, y: b } : { x: b, y: a });
