// Where a panel ends, when the sheet's lines and its color don't quite say the same. Used by state/cutList.
import type { Box } from "../kernel/colorFaces";
import type { SheetPage, SheetShape } from "../kernel/sheetPage";
import type { Vec2 } from "../kernel/vec";

export interface Ended {
  page: number;
  box: Box;
  ring: Vec2[];
  out: boolean;
  doubt?: string;
  /** Drawn as the boards of its wall are. */
  board?: boolean;
}

/** Less than this is the same line, mm. More than `FAR` is another joint. */
const HAIR = 5;
const FAR = 25.4;

const boxes = new WeakMap<SheetShape, Box>();
const boxIn = (s: SheetShape): Box => boxes.get(s) ?? boxes.set(s, { minX: Math.min(...s.pts.map((p) => p.x)), maxX: Math.max(...s.pts.map((p) => p.x)), minY: Math.min(...s.pts.map((p) => p.y)), maxY: Math.max(...s.pts.map((p) => p.y)) }).get(s)!;

const rgbOf = (c: string | null) => (c && /^#[0-9a-f]{6}$/i.test(c) ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : null);

/**
 * How far the lines of a level panel run on past the end of its color, up to where something else is painted, mm. Null when
 * the color ends where its lines do. `K`: mm of the building for a point of paper.
 */
export function linesRunOn(page: SheetPage, p: Ended, color: number[], K: number): number | null {
  const { box } = p;
  const mid = (box.minY + box.maxY) / 2;
  for (const way of [1, -1]) {
    const end = way > 0 ? box.maxX : box.minX;
    for (const s of page.shapes) {
      const fill = rgbOf(s.fill);
      // White is a label or a window, and about the same color is the same panel type.
      if (!fill || fill.every((v) => v > 244) || fill.every((v, i) => Math.abs(v - color[i]) <= 40)) continue;
      const b = boxIn(s);
      const gap = (way > 0 ? b.minX - end : end - b.maxX) * K;
      if (gap < HAIR || gap > FAR || b.minY > mid || b.maxY < mid) continue;
      const over = end + (way * (gap - 1)) / K;
      const runs = page.shapes.some((l) => l.stroke !== null && !rgbOf(l.stroke)?.every((v) => v > 120) && l.pts.some((a, i) => {
        const z = l.pts[i + 1] ?? (l.closed ? l.pts[0] : undefined);
        return !!z && Math.abs(a.y - z.y) < 0.06 && [box.minY, box.maxY].some((y) => Math.abs(a.y - y) < 0.35) && Math.min(a.x, z.x) <= Math.min(over, end - way) && Math.max(a.x, z.x) >= Math.max(over, end - way);
      }));
      if (runs) return gap;
    }
  }
  return null;
}

/**
 * How far both long lines of a level panel end past where it is counted, when that is about the width of a line, mm. Null when
 * they stop where it does. Further on they are lines of the next panel.
 */
export function linesEndPast(page: SheetPage, p: Ended, K: number): number | null {
  const { box } = p;
  const dark = page.shapes.filter((l) => l.stroke !== null && rgbOf(l.stroke)?.every((v) => v < 90));
  for (const way of [1, -1]) {
    const end = way > 0 ? box.maxX : box.minX;
    // Where lines along one long side stop, past the end.
    const stops = (y: number) => dark.flatMap((l) => l.pts.flatMap((a, i) => {
      const z = l.pts[i + 1] ?? (l.closed ? l.pts[0] : undefined);
      if (!z || Math.abs(a.y - z.y) > 0.06 || Math.abs(a.y - y) > 0.12 || Math.abs(a.x - z.x) < 0.9 * (box.maxX - box.minX)) return [];
      return [way * ((way > 0 ? Math.max(a.x, z.x) : Math.min(a.x, z.x)) - end)];
    }));
    const [low, high] = [stops(box.minY), stops(box.maxY)];
    if ([low, high].some((side) => side.some((v) => Math.abs(v) < 0.06))) continue;
    // One side can be a line that goes on under the next panel.
    const on = [[low, high], [high, low]].flatMap(([one, other]) => one.filter((v) => v * K >= HAIR && v * K <= 2 * HAIR && other.some((w) => w > v - 0.06)))[0];
    if (on !== undefined) return on * K;
  }
  return null;
}

/** Boards right above each other that start and end at about the same places, and yet are not as long: the one at each end of a
 * true joint would be much shorter. Gives for each the width of the other. `K` as above. */
export function unevenStacks<P extends Ended>(ps: P[], K: number): Map<P, number> {
  const out = new Map<P, number>();
  const boards = ps.filter((p) => p.board && !p.out && p.ring.length === 4).sort((a, b) => a.box.minY - b.box.minY);
  boards.forEach((p, i) => {
    for (let j = i + 1; j < boards.length && boards[j].box.minY < p.box.maxY + 1; j++) {
      const q = boards[j];
      if (q.box.minY < p.box.maxY - 1) continue;
      const [left, right] = [Math.abs(p.box.minX - q.box.minX) * K, Math.abs(p.box.maxX - q.box.maxX) * K];
      const [a, b] = [p.box.maxX - p.box.minX, q.box.maxX - q.box.minX];
      if (left > FAR || right > FAR || Math.abs(a - b) * K < HAIR) continue;
      out.set(p, b * K).set(q, a * K);
    }
  });
  return out;
}

/**
 * Boards that something is drawn over show what the others of their row show, when theirs is a line off, and the last one of a
 * row goes as far as the one right above or below it, when that is less than `FAR` further. Gives the new box of those.
 */
export function evened<P extends Ended>(covered: P[], all: P[], K: number): Map<P, Box> {
  const out = new Map<P, Box>();
  for (const p of covered) {
    const box = { ...p.box };
    const others = all.filter((q) => q !== p && !q.out && q.board);
    for (const [side, level] of [["minY", "maxY"], ["maxY", "minY"]] as const) {
      const row = others.filter((q) => Math.abs(q.box[level] - box[level]) < 0.12 && Math.abs(q.box[side] - box[side]) * K < FAR / 2.5);
      const at = row.map((q) => q.box[side]).filter((v, _, every) => every.filter((w) => Math.abs(w - v) < 0.12).length > 1)[0];
      if (at !== undefined && Math.abs(at - box[side]) > 0.12 && row.filter((q) => Math.abs(q.box[side] - at) < 0.12).length > row.filter((q) => Math.abs(q.box[side] - box[side]) < 0.12).length) box[side] = at;
    }
    for (const [side, way] of [["maxX", 1], ["minX", -1]] as const) {
      // Nothing of the color beside it in its row: it is the end of the row.
      if (others.some((q) => Math.abs(q.box.minY - p.box.minY) < 0.6 && way * (q.box[side] - p.box[side]) > FAR / K)) continue;
      const q = others.find((q) => (Math.abs(q.box.minY - p.box.maxY) < 1 || Math.abs(q.box.maxY - p.box.minY) < 1) && Math.min(q.box.maxX, p.box.maxX) > Math.max(q.box.minX, p.box.minX) && way * (q.box[side] - box[side]) * K > HAIR && way * (q.box[side] - box[side]) * K <= FAR + 1);
      if (q) box[side] = q.box[side];
    }
    if ((["minX", "maxX", "minY", "maxY"] as const).some((k) => box[k] !== p.box[k])) out.set(p, box);
  }
  return out;
}

