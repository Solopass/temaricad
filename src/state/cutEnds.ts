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

// A page has tens of thousands of shapes, and every panel looks at them: what can be worked out once per page is.
const colors = new Map<string, number[] | null>();
const rgbOf = (c: string | null) => {
  if (!c) return null;
  let rgb = colors.get(c);
  if (rgb === undefined) colors.set(c, (rgb = /^#[0-9a-f]{6}$/i.test(c) ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : null));
  return rgb;
};
const perPage = <T>(make: (page: SheetPage) => T) => {
  const made = new WeakMap<SheetPage, T>();
  return (page: SheetPage): T => {
    let t = made.get(page);
    if (t === undefined) made.set(page, (t = make(page)));
    return t;
  };
};
/** The pieces of each shape's outline. */
const sides = (l: SheetShape) => l.pts.flatMap((a, i) => {
  const z = l.pts[i + 1] ?? (l.closed ? l.pts[0] : undefined);
  return z ? [[a, z] as const] : [];
});
/** Painted shapes that aren't white: a white one is a label or a window. */
const paintedShapes = perPage((page) => page.shapes.flatMap((s) => {
  const fill = rgbOf(s.fill);
  return !fill || fill.every((v) => v > 244) ? [] : [{ fill, box: boxIn(s) }];
}));
/** The level pieces of lines that aren't pale. */
const levelLines = perPage((page) => page.shapes.filter((l) => l.stroke !== null && !rgbOf(l.stroke)?.every((v) => v > 120)).flatMap((l) => sides(l).flatMap(([a, z]) => (Math.abs(a.y - z.y) < 0.06 ? [{ y: a.y, minX: Math.min(a.x, z.x), maxX: Math.max(a.x, z.x) }] : []))));
/** The level pieces of dark lines. */
const darkLevel = perPage((page) => page.shapes.filter((l) => l.stroke !== null && rgbOf(l.stroke)?.every((v) => v < 90)).flatMap((l) => sides(l).flatMap(([a, z]) => (Math.abs(a.y - z.y) > 0.06 ? [] : [{ y: a.y, minX: Math.min(a.x, z.x), maxX: Math.max(a.x, z.x), long: Math.abs(a.x - z.x) }]))));

/**
 * How far the lines of a level panel run on past the end of its color, up to where something else is painted, mm. Null when
 * the color ends where its lines do. `K`: mm of the building for a point of paper.
 */
export function linesRunOn(page: SheetPage, p: Ended, color: number[], K: number): number | null {
  const { box } = p;
  const mid = (box.minY + box.maxY) / 2;
  for (const way of [1, -1]) {
    const end = way > 0 ? box.maxX : box.minX;
    for (const { fill, box: b } of paintedShapes(page)) {
      const gap = (way > 0 ? b.minX - end : end - b.maxX) * K;
      // About the same color is the same panel type.
      if (gap < HAIR || gap > FAR || b.minY > mid || b.maxY < mid || fill.every((v, i) => Math.abs(v - color[i]) <= 40)) continue;
      const over = end + (way * (gap - 1)) / K;
      const runs = levelLines(page).some((g) => (Math.abs(g.y - box.minY) < 0.35 || Math.abs(g.y - box.maxY) < 0.35) && g.minX <= Math.min(over, end - way) && g.maxX >= Math.max(over, end - way));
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
  for (const way of [1, -1]) {
    const end = way > 0 ? box.maxX : box.minX;
    // Where lines along one long side stop, past the end.
    const stops = (y: number) => darkLevel(page).flatMap((g) => (Math.abs(g.y - y) > 0.12 || g.long < 0.9 * (box.maxX - box.minX) ? [] : [way * ((way > 0 ? g.maxX : g.minX) - end)]));
    const [low, high] = [stops(box.minY), stops(box.maxY)];
    if ([low, high].some((side) => side.some((v) => Math.abs(v) < 0.06))) continue;
    // One side can be a line that goes on under the next panel.
    const on = [[low, high], [high, low]].flatMap(([one, other]) => one.filter((v) => v * K >= HAIR && v * K <= 2 * HAIR && other.some((w) => w > v - 0.06)))[0];
    if (on !== undefined) return on * K;
  }
  return null;
}

/** The level and upright pieces of the lines on a sheet. */
const strokes = perPage((page) => page.shapes.filter((l) => l.stroke !== null).flatMap((l) => {
  const dark = !!rgbOf(l.stroke)?.every((v) => v < 90);
  return sides(l).map(([a, z]) => ({ minX: Math.min(a.x, z.x), maxX: Math.max(a.x, z.x), minY: Math.min(a.y, z.y), maxY: Math.max(a.y, z.y), dark }));
}));

const uprights = perPage((page) => strokes(page).filter((g) => g.dark && g.maxX - g.minX < 0.06));

/** How far the lines at both ends of a level panel run on above or below its color, mm. Null when they stop with it. */
export function linesRunDown(page: SheetPage, p: Ended, K: number): number | null {
  const { box } = p;
  const upright = uprights(page);
  for (const way of [1, -1]) {
    const edge = way > 0 ? box.maxY : box.minY;
    const [left, right] = [box.minX, box.maxX].map((x) => upright
      // A side of this panel: it runs along at least half of it.
      .filter((g) => Math.abs(g.minX - x) < 0.35 && Math.min(g.maxY, box.maxY) - Math.max(g.minY, box.minY) > 0.5 * (box.maxY - box.minY))
      .map((g) => way * ((way > 0 ? g.maxY : g.minY) - edge)));
    // Lines that stop with the color at one end settle it.
    if ([left, right].some((side) => !side.length || side.some((v) => Math.abs(v) * K < HAIR))) continue;
    const on = Math.min(Math.max(...left), Math.max(...right)) * K;
    if (on >= HAIR && on <= FAR) return on;
  }
  return null;
}

/**
 * The corner that a window or the like seems to cut out of a panel drawn whole: the panel beside it is cut out there, and the
 * lines of what does that run on into this one. Gives its width and height, mm.
 */
export function cornerCut(page: SheetPage, p: Ended, all: Ended[], K: number): [number, number] | null {
  const { box } = p;
  if (p.ring.length !== 4) return null;
  let lines: ReturnType<typeof strokes> | undefined;
  for (const q of all) {
    if (q === p || q.out || q.page !== p.page || q.ring.length < 6 || Math.abs(q.box.minY - box.minY) > 0.12 || Math.abs(q.box.maxY - box.maxY) > 0.12) continue;
    for (const [side, facing, way] of [[box.minX, q.box.maxX, 1], [box.maxX, q.box.minX, -1]] as const) {
      if (Math.abs(side - facing) * K > FAR) continue;
      // A step in the side of the neighbor that faces this one.
      for (const step of q.ring) {
        if (Math.abs(step.x - facing) > 0.06 || step.y - box.minY < HAIR / K || box.maxY - step.y < HAIR / K) continue;
        lines ??= strokes(page);
        for (const g of lines) {
          if (g.maxY - g.minY > 0.06 || Math.abs(g.minY - step.y) > 0.06 || g.minX > side + 0.3 || g.maxX < side - 0.3) continue;
          const end = way > 0 ? g.maxX : g.minX;
          const wide = way * (end - side);
          if (wide * K < FAR || end <= box.minX + HAIR / K || end >= box.maxX - HAIR / K) continue;
          // It turns there, toward the edge of the panel.
          for (const edge of [box.maxY, box.minY]) {
            const high = Math.abs(edge - step.y);
            if (lines.some((v) => v.maxX - v.minX < 0.06 && Math.abs(v.minX - end) < 0.12 && v.minY <= Math.min(edge, step.y) + 0.4 && v.maxY >= Math.max(edge, step.y) - 0.4) && q.ring.every((c) => Math.abs(c.x - facing) > 0.06 || Math.abs(c.y - edge) > 0.06)) return [wide * K, high * K];
          }
        }
      }
    }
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

