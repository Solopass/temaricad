// Walls that aren't rectangles: a gable, a sloping parapet, a stepped roof line. The outline of the wall cuts the panels
// that reach it, so they get slanted edges. This file does that cutting, exactly and not from a picture, and puts the
// shapes into words. In mm from the lower left corner of the rectangle around the wall.
import type { Vec2 } from "./vec";

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
type Span = [number, number];
const EPS = 1e-6;
export const MAX_CORNERS = 60;

export const ringArea = (r: Vec2[]) => r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * p.y, 0) / 2;
const edges = (r: Vec2[]): [Vec2, Vec2][] => r.map((a, i) => [a, r[(i + 1) % r.length]]);
export const isLevel = (a: Vec2, b: Vec2) => Math.abs(a.y - b.y) < 1e-4;
export const isUpright = (a: Vec2, b: Vec2) => Math.abs(a.x - b.x) < 1e-4;
export const isSlanted = (a: Vec2, b: Vec2) => !isLevel(a, b) && !isUpright(a, b);

/** Without points that are there twice or lie on a straight edge. */
function corners(r: Vec2[]): Vec2[] {
  let out = r.filter((p, i) => Math.hypot(p.x - r[(i + r.length - 1) % r.length].x, p.y - r[(i + r.length - 1) % r.length].y) > 1e-5);
  for (;;) {
    const next = out.filter((p, i) => {
      const [a, b] = [out[(i + out.length - 1) % out.length], out[(i + 1) % out.length]];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      return l < EPS || Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / l > 1e-5;
    });
    if (next.length === out.length || next.length < 3) return next;
    out = next;
  }
}

/** Do two edges of the outline touch, other than neighbours at their corner? */
function tangled(r: Vec2[]): boolean {
  const side = (a: Vec2, b: Vec2, p: Vec2) => {
    const v = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    return Math.abs(v) < 1e-4 * Math.hypot(b.x - a.x, b.y - a.y) ? 0 : Math.sign(v);
  };
  const on = (a: Vec2, b: Vec2, p: Vec2) => p.x > Math.min(a.x, b.x) - 1e-4 && p.x < Math.max(a.x, b.x) + 1e-4 && p.y > Math.min(a.y, b.y) - 1e-4 && p.y < Math.max(a.y, b.y) + 1e-4;
  const all = edges(r);
  return all.some(([a, b], i) =>
    all.some(([c, d], j) => {
      if (j <= i + 1 || (i === 0 && j === all.length - 1)) return false;
      const [s, t, u, v] = [side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)];
      return (s * t < 0 && u * v < 0) || (!s && on(a, b, c)) || (!t && on(a, b, d)) || (!u && on(c, d, a)) || (!v && on(c, d, b));
    }),
  );
}

/** Puts an outline in order: counter-clockwise, from its lowest corner, the leftmost of those. Throws with what is wrong; null for a plain rectangle. */
export function readOutline(points: Vec2[]): { width: number; height: number; outline: Vec2[] | null } {
  if (points.length > MAX_CORNERS) throw new Error(`"outline" can have at most ${MAX_CORNERS} corners.`);
  let r = corners(points);
  if (r.length < 3) throw new Error('"outline" needs at least three corners that don\'t lie on one line.');
  if (tangled(r)) throw new Error('"outline" crosses or touches itself.');
  if (ringArea(r) < 0) r = [...r].reverse();
  const [x0, y0] = [Math.min(...r.map((p) => p.x)), Math.min(...r.map((p) => p.y))];
  if (Math.abs(x0) > 0.01 || Math.abs(y0) > 0.01) throw new Error('"outline" is measured from the left end and the bottom of the wall, so its smallest x and its smallest y must be 0.');
  // Edges that are level or upright but for rounding are made so, or the panels would get slants no one can see.
  const tidy = (v: number, all: number[]) => all.find((w) => Math.abs(w - v) < 1e-4)!;
  const [xs, ys] = [r.map((p) => Math.max(0, p.x - x0)), r.map((p) => Math.max(0, p.y - y0))];
  r = r.map((_, i) => ({ x: tidy(xs[i], xs), y: tidy(ys[i], ys) }));
  const [width, height] = [Math.max(...xs), Math.max(...ys)];
  const start = r.reduce((s, p, i) => (p.y < r[s].y || (p.y === r[s].y && p.x < r[s].x) ? i : s), 0);
  r = [...r.slice(start), ...r.slice(0, start)];
  return { width, height, outline: r.length === 4 && Math.abs(ringArea(r) - width * height) < 1e-6 * width * height ? null : r };
}

/** The outline moved inwards by d all around. */
export function inset(r: Vec2[], d: number): Vec2[] {
  if (d < EPS) return r;
  const lines = edges(r).map(([a, b]) => {
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    return { u, p: { x: a.x - u.y * d, y: a.y + u.x * d } };
  });
  const out = lines.map((n, i) => {
    const m = lines[(i + lines.length - 1) % lines.length];
    const t = ((n.p.x - m.p.x) * n.u.y - (n.p.y - m.p.y) * n.u.x) / (m.u.x * n.u.y - m.u.y * n.u.x);
    return { x: m.p.x + m.u.x * t, y: m.p.y + m.u.y * t };
  });
  if (edges(out).some(([a, b], i) => (b.x - a.x) * lines[i].u.x + (b.y - a.y) * lines[i].u.y < EPS) || tangled(out)) throw new Error('"edge" is too wide for the shape of this wall.');
  return out;
}

/** Does an edge of the outline run through the inside of this box? */
const runsThrough = (r: Vec2[], b: Box) =>
  edges(r).some(([a, c]) => {
    let [t0, t1] = [0, 1];
    const [dx, dy] = [c.x - a.x, c.y - a.y];
    for (const [p, q] of [[-dx, a.x - b.x0 - EPS], [dx, b.x1 - EPS - a.x], [-dy, a.y - b.y0 - EPS], [dy, b.y1 - EPS - a.y]]) {
      if (Math.abs(p) < 1e-12) {
        if (q <= 0) return false;
      } else if (p < 0) t0 = Math.max(t0, q / p);
      else t1 = Math.min(t1, q / p);
    }
    return t1 - t0 > 1e-9;
  });
const holds = (r: Vec2[], p: Vec2) => edges(r).reduce((odd, [a, b]) => (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) ? !odd : odd), false);
/** Where a box lies: all of it on the wall, none of it, or an edge of the wall cuts it. */
export const boxOn = (r: Vec2[], b: Box): "in" | "out" | "cut" => (runsThrough(r, b) ? "cut" : holds(r, { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }) ? "in" : "out");

/** The parts of an upright (or level) line that lie on the wall. A line along an edge counts as just inside or outside of it, whichever is more. */
export function outlineSpans(r: Vec2[], at: number, up: boolean): Span[] {
  const cut = (v: number): Span[] => {
    const hits = edges(r)
      .flatMap(([a, b]) => {
        const [s, t, m, n] = up ? [a.x, b.x, a.y, b.y] : [a.y, b.y, a.x, b.x];
        return s > v !== t > v ? [m + ((n - m) * (v - s)) / (t - s)] : [];
      })
      .sort((a, b) => a - b);
    return hits.flatMap((h, i): Span[] => (i % 2 && h - hits[i - 1] > EPS ? [[hits[i - 1], h]] : []));
  };
  const long = (s: Span[]) => s.reduce((v, [a, b]) => v + b - a, 0);
  const [below, above] = [cut(at - 1e-4), cut(at + 1e-4)];
  return long(below) > long(above) ? below : above;
}

/** How far a point is from the nearest edge; negative outside. */
export function depthIn(rings: Vec2[][], p: Vec2): number {
  const far = Math.min(...rings.flatMap((r) => edges(r).map(([a, b]) => {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  })));
  return rings.filter((r) => holds(r, p)).length % 2 ? far : -far;
}

export interface CutPiece {
  outer: Vec2[];
  holes: Vec2[][];
  area: number;
  /** A large rectangle inside it, for the number. */
  label: Box;
}

/** Part of a slab between two upright lines: its lower and its upper edge, each with the height at both lines. */
interface Trap {
  slab: number;
  lo: Span;
  hi: Span;
}

/** What is left of a cell on the wall, without the openings: one piece, several, or none. */
export function cutCell(cell: Box, outline: Vec2[], openings: Box[]): CutPiece[] {
  const hits = openings.map((h) => ({ x0: Math.max(h.x0, cell.x0), y0: Math.max(h.y0, cell.y0), x1: Math.min(h.x1, cell.x1), y1: Math.min(h.y1, cell.y1) })).filter((h) => h.x1 - h.x0 > EPS && h.y1 - h.y0 > EPS);
  const walls = edges(outline).filter(([a, b]) => Math.abs(a.x - b.x) > EPS).map(([a, b]) => (a.x < b.x ? [a, b] : [b, a]));
  const yAt = ([a, b]: Vec2[], x: number) => (Math.abs(x - a.x) < EPS ? a.y : Math.abs(x - b.x) < EPS ? b.y : a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x));
  const levels = [cell.y0, cell.y1, ...hits.flatMap((h) => [h.y0, h.y1])];
  const xs = [
    cell.x0, cell.x1, ...hits.flatMap((h) => [h.x0, h.x1]), ...outline.map((p) => p.x),
    // Where a slanted edge crosses the side of something.
    ...walls.flatMap(([a, b]) => (Math.abs(a.y - b.y) < EPS ? [] : levels.flatMap((y) => ((a.y - y) * (b.y - y) < 0 ? [a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)] : [])))),
  ].filter((x) => x > cell.x0 - EPS && x < cell.x1 + EPS).sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > EPS);

  const traps: Trap[] = [];
  const middle = (s: Span) => (s[0] + s[1]) / 2;
  for (let i = 0; i + 1 < xs.length; i++) {
    const [xa, xb] = [xs[i], xs[i + 1]];
    const mid = (xa + xb) / 2;
    const lines = walls.filter(([a, b]) => a.x < mid && b.x > mid).map((w): Span => [yAt(w, xa), yAt(w, xb)]).sort((a, b) => middle(a) - middle(b));
    const flat = (y: number): Span => [y, y];
    for (let n = 0; n + 1 < lines.length; n += 2) {
      let from = middle(lines[n]) < cell.y0 ? flat(cell.y0) : lines[n];
      const to = middle(lines[n + 1]) > cell.y1 ? flat(cell.y1) : lines[n + 1];
      for (const h of hits.filter((h) => h.x0 < mid && h.x1 > mid).sort((a, b) => a.y0 - b.y0)) {
        if (h.y1 <= middle(from) || h.y0 >= middle(to)) continue;
        if (h.y0 - middle(from) > EPS) traps.push({ slab: i, lo: from, hi: flat(h.y0) });
        from = flat(h.y1);
      }
      if (middle(to) - middle(from) > EPS) traps.push({ slab: i, lo: from, hi: to });
    }
  }

  // Heights that are the same but for rounding become one on every upright line.
  const onLine = xs.map((_, i) => traps.flatMap((t) => (t.slab === i ? [t.lo[0], t.hi[0]] : t.slab === i - 1 ? [t.lo[1], t.hi[1]] : [])).sort((a, b) => a - b).filter((y, n, all) => !n || y - all[n - 1] > EPS));
  const index = (line: number, y: number) => onLine[line].reduce((best, v, n) => (Math.abs(v - y) < Math.abs(onLine[line][best] - y) ? n : best), 0);

  // Pieces that share part of a side belong together.
  const owner = traps.map((_, i) => i);
  const root = (i: number): number => (owner[i] === i ? i : (owner[i] = root(owner[i])));
  for (const [i, a] of traps.entries()) for (const [j, b] of traps.entries()) if (b.slab === a.slab + 1 && Math.min(a.hi[1], b.hi[0]) - Math.max(a.lo[1], b.lo[0]) > EPS) owner[root(i)] = root(j);

  return [...new Set(traps.map((_, i) => root(i)))].flatMap((id): CutPiece[] => {
    const own = traps.filter((_, i) => root(i) === id);
    // Edges with the piece at their left.
    const next = new Map<string, [number, number][]>();
    const edge = (a: [number, number], b: [number, number]) => (a[0] !== b[0] || a[1] !== b[1]) && next.set(a.join(), [...(next.get(a.join()) ?? []), b]);
    for (const t of own) {
      const [l, r] = [t.slab, t.slab + 1];
      edge([l, index(l, t.lo[0])], [r, index(r, t.lo[1])]);
      edge([r, index(r, t.hi[1])], [l, index(l, t.hi[0])]);
    }
    xs.forEach((_, line) => {
      for (let n = 0; n + 1 < onLine[line].length; n++) {
        const y = (onLine[line][n] + onLine[line][n + 1]) / 2;
        const before = own.some((t) => t.slab === line - 1 && t.lo[1] < y && t.hi[1] > y);
        const after = own.some((t) => t.slab === line && t.lo[0] < y && t.hi[0] > y);
        if (before && !after) edge([line, n], [line, n + 1]);
        if (after && !before) edge([line, n + 1], [line, n]);
      }
    });
    const point = ([line, n]: [number, number]): Vec2 => ({ x: xs[line], y: onLine[line][n] });
    const rings: Vec2[][] = [];
    for (;;) {
      const first = [...next.entries()].find(([, to]) => to.length);
      if (!first) break;
      const start = first[0].split(",").map(Number) as [number, number];
      const ring: Vec2[] = [];
      let at = start;
      let back: Vec2 | null = null;
      do {
        const here = point(at);
        ring.push(here);
        const ways: [number, number][] = next.get(at.join())!;
        // Where two corners of the piece touch, the sharpest left turn keeps them apart.
        const turn = (to: [number, number]) => {
          const q = point(to);
          const [vx, vy] = [q.x - here.x, q.y - here.y];
          return Math.atan2(back!.x * vy - back!.y * vx, back!.x * vx + back!.y * vy);
        };
        const w = back && ways.length > 1 ? ways.reduce((best, to, i) => (turn(to) > turn(ways[best]) ? i : best), 0) : 0;
        const [to] = ways.splice(w, 1);
        const q = point(to);
        back = { x: q.x - here.x, y: q.y - here.y };
        at = to;
      } while (at[0] !== start[0] || at[1] !== start[1]);
      const clean = corners(ring);
      if (clean.length > 2) rings.push(clean);
    }
    const outer = rings.find((r) => ringArea(r) > 0);
    if (!outer) return [];
    const area = own.reduce((s, t) => s + (middle(t.hi) - middle(t.lo)) * (xs[t.slab + 1] - xs[t.slab]), 0);
    return [{ outer, holes: rings.filter((r) => r !== outer), area, label: roomIn(own, xs, outer) }];
  });
}

/** A large rectangle inside a piece, to within a sixteenth of its width. */
function roomIn(own: Trap[], xs: number[], outer: Vec2[]): Box {
  const [x0, x1] = [Math.min(...outer.map((p) => p.x)), Math.max(...outer.map((p) => p.x))];
  const at = [...xs.filter((x) => x > x0 - EPS && x < x1 + EPS), ...Array.from({ length: 15 }, (_, i) => x0 + ((x1 - x0) * (i + 1)) / 16)].sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > EPS);
  const free = at.slice(1).map((b, i): Span[] => {
    const a = at[i];
    return own.flatMap((t): Span[] => {
      const [xa, xb] = [xs[t.slab], xs[t.slab + 1]];
      if ((a + b) / 2 < xa || (a + b) / 2 > xb) return [];
      const y = (s: Span, x: number) => s[0] + ((s[1] - s[0]) * (x - xa)) / (xb - xa);
      const [lo, hi] = [Math.max(y(t.lo, a), y(t.lo, b)), Math.min(y(t.hi, a), y(t.hi, b))];
      return hi > lo ? [[lo, hi]] : [];
    });
  });
  let best = 0;
  let box: Box = { x0, x1, y0: Math.min(...outer.map((p) => p.y)), y1: Math.max(...outer.map((p) => p.y)) };
  free.forEach((first, i) => {
    let now = first;
    for (let j = i; j < free.length && now.length; j++) {
      if (j > i) now = now.flatMap(([a, b]) => free[j].flatMap(([c, d]): Span[] => (Math.min(b, d) > Math.max(a, c) ? [[Math.max(a, c), Math.min(b, d)]] : [])));
      for (const [a, b] of now) if ((b - a) * (at[j + 1] - at[i]) > best) [best, box] = [(b - a) * (at[j + 1] - at[i]), { x0: at[i], x1: at[j + 1], y0: a, y1: b }];
    }
  });
  return box;
}

/** The angle inside each corner, in degrees; more than 180 where the outline turns inwards. */
export const anglesOf = (r: Vec2[]): number[] =>
  r.map((p, i) => {
    const [a, b] = [r[(i + r.length - 1) % r.length], r[(i + 1) % r.length]];
    const [ux, uy, vx, vy] = [p.x - a.x, p.y - a.y, b.x - p.x, b.y - p.y];
    return 180 - (Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * 180) / Math.PI;
  });

/**
 * The outline of a cut panel in words: how high its two sides are, and where its peak is. Null for a shape that takes
 * a drawing. `text` writes a size.
 */
export function shapeWords(outer: Vec2[], text: (mm: number) => string): string | null {
  const [x0, x1, y0, y1] = [Math.min(...outer.map((p) => p.x)), Math.max(...outer.map((p) => p.x)), Math.min(...outer.map((p) => p.y)), Math.max(...outer.map((p) => p.y))];
  const all = edges(outer);
  const slants = all.filter(([a, b]) => isSlanted(a, b));
  const side = (x: number): number => {
    const ys = outer.filter((p) => Math.abs(p.x - x) < 1e-3).map((p) => p.y);
    return Math.max(...ys) - Math.min(...ys);
  };
  const sides = `left side ${text(side(x0))}, right side ${text(side(x1))}`;
  // Counter-clockwise: the edges at the top run to the left.
  const tops = slants.filter(([a, b]) => b.x < a.x);
  const under = slants.filter(([a, b]) => b.x > a.x);
  const flat = (y: number) => all.some(([a, b]) => isLevel(a, b) && Math.abs(a.y - y) < 1e-3 && Math.abs(Math.abs(a.x - b.x) - (x1 - x0)) < 1e-3);
  const upright = all.filter(([a, b]) => isUpright(a, b)).every(([a]) => Math.abs(a.x - x0) < 1e-3 || Math.abs(a.x - x1) < 1e-3);
  if (!upright) return null;
  const across = ([a, b]: [Vec2, Vec2]) => Math.abs(Math.abs(a.x - b.x) - (x1 - x0)) < 1e-3;
  if (tops.length === 1 && !under.length && flat(y0) && across(tops[0])) return `top slopes: ${sides}`;
  if (under.length === 1 && !tops.length && flat(y1) && across(under[0])) return `bottom slopes: ${sides}`;
  if (tops.length === 2 && !under.length && flat(y0) && all.length <= 5) {
    const peak = outer.filter((p) => Math.abs(p.y - y1) < 1e-3);
    if (peak.length === 1 && peak[0].x - x0 > 1e-3 && x1 - peak[0].x > 1e-3) return `peak ${text(peak[0].x - x0)} from left, ${sides}`;
  }
  if (tops.length === 1 && !under.length && flat(y0) && all.filter(([a, b]) => isLevel(a, b)).length === 2) {
    // Level for a part of its width, then down.
    const [a, b] = tops[0];
    const bend = a.y > b.y ? a : b;
    const low = bend === a ? b : a;
    if (Math.abs(bend.y - y1) < 1e-3 && (Math.abs(low.x - x0) < 1e-3 || Math.abs(low.x - x1) < 1e-3)) return `top level ${bend === b ? "from the left" : "from the right"} for ${text(bend === b ? bend.x - x0 : x1 - bend.x)}, then slopes: ${sides}`;
  }
  return null;
}

/** The top of a wall with a level bottom, from left to right: its heights. Null for other shapes. */
export function topOf(outline: Vec2[]): Vec2[] | null {
  const width = Math.max(...outline.map((p) => p.x));
  const [a, b] = outline;
  if (Math.abs(a.x) > EPS || Math.abs(a.y) > EPS || Math.abs(b.y) > EPS || Math.abs(b.x - width) > EPS) return null;
  const top = [...outline.slice(2)].reverse();
  // It starts and ends on the bottom where it comes down to a point there.
  if (!top.length) return null;
  const all = [...(top[0].x > EPS ? [a] : []), ...top, ...(width - top.at(-1)!.x > EPS ? [b] : [])];
  return all.every((p, i) => !i || p.x >= all[i - 1].x - EPS) ? all : null;
}
/** The outline of a wall with a level bottom and this top. */
export function outlineOfTop(top: Vec2[]): Vec2[] {
  return [{ x: 0, y: 0 }, { x: Math.max(...top.map((p) => p.x)), y: 0 }, ...[...top].reverse()];
}
