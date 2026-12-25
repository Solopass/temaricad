// Lays parts out on sheets of material, so that less is wasted.
//
// Two ways are used together, and for every part the lower place wins:
// - by the box around a part, exact to the last hundredth, so that rectangles fill a sheet to its edge;
// - by its real shape on a fine grid, so that parts reach into each other's notches and lie in large holes.
// The grid always errs to the safe side: parts never come nearer to each other than the gap.
// It is a good arrangement, not proven to be the best one.
import type { BBox } from "./types";
import type { Vec2 } from "./vec";

/** Quarter turns, counter-clockwise. */
export type Turn = 0 | 1 | 2 | 3;
/** `any`: quarter turns too. `half`: only end for end, so that the grain keeps its direction. `none`: as drawn. */
export const TURNS = ["half", "any", "none"] as const;
export type TurnChoice = (typeof TURNS)[number];

/** How far the straight lines of `rings` and `extra` may be off the real curves, mm. */
export const FLAT = 0.05;

export interface NestPart {
  /** The outside of the part and its holes. */
  rings: Vec2[][];
  /** Lines and outlines that are cut with it and may reach past its edge, such as grooves. */
  extra: Vec2[][];
  /** Around all of it, curves counted exactly. */
  box: BBox;
}
export interface NestChoice {
  /** The sheet, left to right and bottom to top, mm. */
  width: number;
  height: number;
  /** Room left free along the edge of the sheet. */
  margin: number;
  /** Room between two parts. */
  gap: number;
  turn: TurnChoice;
  /** How many of every part. */
  copies: number;
}
export interface Placed {
  part: number;
  turn: Turn;
  /** Added to every point after it was turned about 0,0. */
  dx: number;
  dy: number;
}
export interface Nest {
  sheets: Placed[][];
  /** Parts that fit on no sheet, and whether a quarter turn would make them fit. */
  tooLarge: { part: number; turned: boolean }[];
}

const EPS = 1e-6;
/** Cells of the grid on one sheet, about. */
const CELLS = 250_000;
/** Parts that fill their box at least this far gain nothing from their real shape. */
const FULL = 0.97;
/** More sequences are tried while there are few parts. */
const TRIES = 24;
const WORK = 400;

export const turned = (p: Vec2, t: Turn): Vec2 => (t === 0 ? { x: p.x, y: p.y } : t === 1 ? { x: -p.y, y: p.x } : t === 2 ? { x: -p.x, y: -p.y } : { x: p.y, y: -p.x });
const turnedBox = (b: BBox, t: Turn): BBox => {
  const [p, q] = [turned({ x: b.minX, y: b.minY }, t), turned({ x: b.maxX, y: b.maxY }, t)];
  return { minX: Math.min(p.x, q.x), minY: Math.min(p.y, q.y), maxX: Math.max(p.x, q.x), maxY: Math.max(p.y, q.y) };
};
const ringArea = (r: Vec2[]) => Math.abs(r.reduce((s, a, i) => s + a.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * a.y, 0)) / 2;

/** Cells [from, to] of a row. */
type Span = [row: number, from: number, to: number];

/** Every cell that a shape touches once it has grown by `grow`; never too few. */
function cellsOf(rings: Vec2[][], extra: Vec2[][], cell: number, grow: number): Span[] {
  const reach = grow + (cell * Math.SQRT2) / 2 + EPS;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of [...rings, ...extra])
    for (const p of r) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  const [c0, r0] = [Math.floor((x0 - reach) / cell), Math.floor((y0 - reach) / cell)];
  const [nc, nr] = [Math.floor((x1 + reach) / cell) - c0 + 1, Math.floor((y1 + reach) / cell) - r0 + 1];
  const on = new Uint8Array(nc * nr);
  const edge = (a: Vec2, b: Vec2) => {
    const [ux, uy] = [b.x - a.x, b.y - a.y];
    const len2 = ux * ux + uy * uy;
    const [lo, hi] = [Math.min(a.y, b.y) - reach, Math.max(a.y, b.y) + reach];
    for (let r = Math.max(0, Math.floor(lo / cell) - r0); r < nr; r++) {
      const y = (r + r0 + 0.5) * cell;
      if (y > hi) break;
      if (y < lo) continue;
      // The stretch of the edge that can be near this row.
      let [s, t] = [0, 1];
      if (Math.abs(uy) > EPS) {
        const [p, q] = [(y - reach - a.y) / uy, (y + reach - a.y) / uy];
        s = Math.max(0, Math.min(p, q));
        t = Math.min(1, Math.max(p, q));
      }
      const [p, q] = [a.x + ux * s, a.x + ux * t];
      const last = Math.min(nc - 1, Math.floor((Math.max(p, q) + reach) / cell) - c0);
      for (let c = Math.max(0, Math.floor((Math.min(p, q) - reach) / cell) - c0); c <= last; c++) {
        const x = (c + c0 + 0.5) * cell;
        const f = len2 ? Math.max(0, Math.min(1, ((x - a.x) * ux + (y - a.y) * uy) / len2)) : 0;
        if ((x - a.x - ux * f) ** 2 + (y - a.y - uy * f) ** 2 <= reach * reach) on[r * nc + c] = 1;
      }
    }
  };
  for (const ring of rings) ring.forEach((p, i) => edge(p, ring[(i + 1) % ring.length]));
  for (const line of extra) line.forEach((p, i) => i + 1 < line.length && edge(p, line[i + 1]));
  const spans: Span[] = [];
  for (let r = 0; r < nr; r++) {
    // The inside, holes left out.
    const y = (r + r0 + 0.5) * cell;
    const xs: number[] = [];
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [a, b] = [ring[i], ring[j]];
        if (a.y > y !== b.y > y) xs.push(((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x);
      }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.max(0, Math.ceil(xs[i] / cell - 0.5) - c0); c < nc && (c + c0 + 0.5) * cell < xs[i + 1]; c++) on[r * nc + c] = 1;
    for (let c = 0; c < nc; c++) {
      if (!on[r * nc + c]) continue;
      const from = c;
      while (c + 1 < nc && on[r * nc + c + 1]) c++;
      spans.push([r + r0, from + c0, c + c0]);
    }
  }
  return spans;
}

/** One way to lay a part, in the packing directions: u across the sheet, v along it. Its corner is at 0,0. */
interface Way {
  turn: Turn;
  u: number;
  v: number;
  rings: Vec2[][];
  extra: Vec2[][];
  /** The spans it covers, three numbers each, those first that tell the most. */
  cells: Int32Array | null;
  key: string;
}
interface Room {
  u: number;
  v: number;
  w: number;
  h: number;
}
interface Sheet {
  placed: { piece: number; way: Way; u: number; v: number }[];
  rooms: Room[];
  /** For every cell the last taken one up to it in its row, or -1. */
  taken: Int16Array | null;
  /** Where the search for a shape goes on: below, it was looked for before and didn't fit. */
  from: Map<string, number>;
}

export function nestParts(parts: NestPart[], o: NestChoice): Nest {
  const [W, H] = [o.width - 2 * o.margin, o.height - 2 * o.margin];
  // Sheets are filled from one short side, so that what is left over is one piece as wide as the sheet.
  const flip = W > H;
  const [U, V] = flip ? [H, W] : [W, H];
  const to = (p: Vec2): Vec2 => (flip ? { x: p.y, y: p.x } : p);
  const cell = Math.max(0.25, Math.sqrt(Math.max(1, U * V) / CELLS));
  const [cols, rows] = [Math.ceil(U / cell) + 2, Math.ceil(V / cell) + 2];
  const fits = (u: number, v: number) => u <= U + EPS && v <= V + EPS;
  const turns: Turn[] = o.turn === "any" ? [0, 1, 2, 3] : o.turn === "half" ? [0, 2] : [0];
  const shaped = parts.some((p) => ringArea(p.rings[0]) - p.rings.slice(1).reduce((s, r) => s + ringArea(r), 0) < FULL * (p.box.maxX - p.box.minX) * (p.box.maxY - p.box.minY));

  const names = new Map<string, number>();
  const wayOf = (p: NestPart, turn: Turn): Way => {
    const box = turnedBox(p.box, turn);
    const lay = (q: Vec2) => {
      const t = turned(q, turn);
      return to({ x: t.x - box.minX, y: t.y - box.minY });
    };
    const size = to({ x: box.maxX - box.minX, y: box.maxY - box.minY });
    const [rings, extra] = [p.rings.map((r) => r.map(lay)), p.extra.map((r) => r.map(lay))];
    const say = [...rings, ...extra].map((r) => r.map((q) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`).join(" ")).join("|");
    if (!names.has(say)) names.set(say, names.size);
    return { turn, u: size.x, v: size.y, rings, extra, cells: null, key: String(names.get(say)) };
  };
  const tooLarge: Nest["tooLarge"] = [];
  const ways = parts.map((p, i) => {
    const [w, h] = [p.box.maxX - p.box.minX, p.box.maxY - p.box.minY];
    const all = turns.map((t) => wayOf(p, t)).filter((x) => fits(x.u, x.v));
    if (!all.length) tooLarge.push({ part: i, turned: o.turn !== "any" && h <= W + EPS && w <= H + EPS });
    return all.filter((x, k) => all.findIndex((y) => y.key === x.key) === k);
  });
  const cellsFor = new Map<string, Int32Array>();
  for (const w of ways.flat()) {
    if (!shaped) break;
    if (!cellsFor.has(w.key)) {
      const all = cellsOf(w.rings, w.extra, cell, FLAT);
      // Far apart first: a place that is taken shows after a few looks.
      const spread: Span[] = [];
      for (let step = Math.max(1, 2 ** Math.floor(Math.log2(all.length))), seen = new Set<number>(); step >= 1; step /= 2) for (let i = 0; i < all.length; i += step) if (!seen.has(i)) spread.push(all[(seen.add(i), i)]);
      cellsFor.set(w.key, Int32Array.from(spread.flat()));
    }
    w.cells = cellsFor.get(w.key)!;
  }

  const search = (s: Sheet, w: Way, below: number): { u: number; v: number } | null => {
    const taken = s.taken!;
    const cells = w.cells!;
    const lastU = Math.floor((U - w.u) / cell + EPS);
    const lastV = Math.min(Math.floor((V - w.v) / cell + EPS), Math.ceil(below / cell));
    for (let v = s.from.get(w.key) ?? 0; v <= lastV; v++) {
      let u = 0;
      // Round and round through the rows of the part, until all of them are free at one place. The one that was in the way stays the first to ask.
      for (let k = 0, free = 0; u <= lastU; k = k + 3 === cells.length ? 0 : k + 3) {
        const r = cells[k] + v;
        const at = r < 0 || r >= rows ? -1 : taken[r * cols + Math.min(cols - 1, cells[k + 2] + u)];
        if (at >= cells[k + 1] + u) {
          u = at - cells[k + 1] + 1;
          free = 0;
        }
        if ((free += 3) < cells.length) continue;
        if (u > lastU) break;
        s.from.set(w.key, v);
        return { u: u * cell, v: v * cell };
      }
      s.from.set(w.key, v + 1);
    }
    return null;
  };

  const put = (s: Sheet, piece: number, way: Way, u: number, v: number) => {
    s.placed.push({ piece, way, u, v });
    // Whatever is left keeps the gap to this part.
    const [a, b, c, d] = [u - o.gap, v - o.gap, u + way.u + o.gap, v + way.v + o.gap];
    const cut: Room[] = [];
    for (const q of s.rooms) {
      if (q.u >= c - EPS || q.v >= d - EPS || q.u + q.w <= a + EPS || q.v + q.h <= b + EPS) {
        cut.push(q);
        continue;
      }
      if (a > q.u + EPS) cut.push({ ...q, w: a - q.u });
      if (b > q.v + EPS) cut.push({ ...q, h: b - q.v });
      if (c < q.u + q.w - EPS) cut.push({ ...q, u: c, w: q.u + q.w - c });
      if (d < q.v + q.h - EPS) cut.push({ ...q, v: d, h: q.v + q.h - d });
    }
    const within = (x: Room, y: Room) => x.u >= y.u - EPS && x.v >= y.v - EPS && x.u + x.w <= y.u + y.w + EPS && x.v + x.h <= y.v + y.h + EPS;
    s.rooms = cut.filter((x, i) => !cut.some((y, k) => k !== i && within(x, y) && (k < i || !within(y, x))));
    if (!s.taken) return;
    const move = (r: Vec2[]) => r.map((q) => ({ x: q.x + u, y: q.y + v }));
    for (const [r, from, till] of cellsOf(way.rings.map(move), way.extra.map(move), cell, o.gap + FLAT)) {
      if (r < 0 || r >= rows) continue;
      const row = r * cols;
      const [f, t] = [Math.max(0, from), Math.min(cols - 1, till)];
      for (let i = f; i <= t; i++) s.taken[row + i] = i;
      for (let i = t + 1; i < cols && t >= f && s.taken[row + i] < t; i++) s.taken[row + i] = t;
    }
  };

  const pack = (order: number[], ways: Way[][]): Sheet[] => {
    const sheets: Sheet[] = [];
    for (const piece of order) {
      for (let k = 0; ; k++) {
        if (k === sheets.length) sheets.push({ placed: [], rooms: [{ u: 0, v: 0, w: U, h: V }], taken: shaped ? new Int16Array(cols * rows).fill(-1) : null, from: new Map() });
        const s = sheets[k];
        let best: { way: Way; u: number; v: number } | null = null;
        const better = (w: Way, u: number, v: number) => {
          if (!best) return true;
          const [now, old] = [v + w.v, best.v + best.way.v];
          return now < old - EPS || (now < old + EPS && (v < best.v - EPS || (v < best.v + EPS && u < best.u - EPS)));
        };
        for (const w of ways[piece]) for (const q of s.rooms) if (w.u <= q.w + EPS && w.v <= q.h + EPS && better(w, q.u, q.v)) best = { way: w, u: q.u, v: q.v };
        if (s.taken && s.placed.length)
          for (const w of ways[piece]) {
            const b = best as { way: Way; v: number } | null;
            const at = search(s, w, b ? b.v + b.way.v - w.v : Infinity);
            if (at && better(w, at.u, at.v)) best = { way: w, ...at };
          }
        if (!best) continue;
        const b = best as { way: Way; u: number; v: number };
        put(s, piece, b.way, b.u, b.v);
        break;
      }
    }
    return sheets;
  };

  const pieces = parts.flatMap((_, i) => (ways[i].length ? Array.from({ length: o.copies }, () => i) : []));
  if (!pieces.length) return { sheets: [], tooLarge };
  const score = (s: Sheet[]) => s.length + Math.max(...s[s.length - 1].placed.map((p) => p.v + p.way.v)) / (V * 2);
  const by: ((w: Way) => number)[] = [(w) => w.u * w.v, (w) => w.v, (w) => w.u, (w) => Math.max(w.u, w.v), (w) => w.u + w.v];
  // The lowest place for each part isn't always the best for all, so with quarter turns the parts are also laid as drawn, and all lying or all upright.
  const only = (keep: (w: Way) => boolean) => ways.map((all) => (all.some(keep) ? all.filter(keep) : all));
  const choices = o.turn === "any" ? [ways, only((w) => w.turn % 2 === 0), only((w) => w.u <= w.v), only((w) => w.u >= w.v)] : [ways];
  let best: { made: Sheet[]; order: number[]; choice: Way[][]; score: number } | null = null;
  const attempt = (order: number[], choice: Way[][]) => {
    const made = pack(order, choice);
    const now = score(made);
    if (!best || now < best.score - EPS) best = { made, order, choice, score: now };
  };
  const orders = new Set<string>();
  const tries = Math.max(1, Math.min(TRIES, Math.floor(WORK / pieces.length)));
  for (const size of by.slice(0, tries)) {
    const order = [...pieces].sort((a, b) => size(ways[b][0]) - size(ways[a][0]) || a - b);
    if (orders.has(order.join())) continue;
    orders.add(order.join());
    // As drawn always gets its turn, so that allowing more never makes it worse.
    for (const c of choices) if (orders.size === 1 || c === choices[0] || c === choices[1]) attempt(order, c);
  }
  // The best sequence so far with a few parts exchanged. The numbers are always the same, so the answer is too.
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = by.length; i < tries && pieces.length > 2; i++) {
    const order = [...best!.order];
    for (let k = 0; k < 1 + (i % 3); k++) order.splice(random(order.length), 0, order.splice(random(order.length), 1)[0]);
    if (orders.has(order.join())) continue;
    orders.add(order.join());
    attempt(order, best!.choice);
  }
  return {
    tooLarge,
    sheets: best!.made.map((s) =>
      s.placed.map(({ piece, way, u, v }) => {
        const box = turnedBox(parts[piece].box, way.turn);
        const at = to({ x: u, y: v });
        return { part: piece, turn: way.turn, dx: o.margin + at.x - box.minX, dy: o.margin + at.y - box.minY };
      }),
    ),
  };
}
