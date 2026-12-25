// What changed between two versions of a sheet or a drawing: what is new, gone, moved, or says something else. Both sides
// come as lines, circles and words (io/comparePdf, state/compareDrawings), in any unit, x to the right and y up.
//
// People order, cut and drill by this, so a change that isn't listed is worse than one too many: whatever has no partner
// in the other version is listed, and moves smaller than what the files are exact to are said to be invisible.
import type { BBox } from "./types";
import { type Vec2, dist } from "./vec";

/** How something is drawn. Two that differ in any of these are not the same. */
export interface Look {
  /** Of the line, or of the words. Null: no line. */
  color: string | null;
  fill?: string | null;
  dash?: string;
  layer?: string;
}
export interface CompareLine {
  pts: Vec2[];
  closed: boolean;
  look: Look;
}
export interface CompareDot {
  c: Vec2;
  r: number;
  look: Look;
}
export interface CompareText {
  text: string;
  /** Its middle. */
  c: Vec2;
  w: number;
  h: number;
  angle: number;
  look: Look;
}
export interface CompareSide {
  /** The page, or what the drawing covers. */
  box: BBox;
  lines: CompareLine[];
  dots: CompareDot[];
  texts: CompareText[];
}

/** Where the old version lies on the new one: first its size, then the shift. */
export interface Fit {
  scale: number;
  dx: number;
  dy: number;
}
export type PartWhat = "text" | "circle" | "lines" | "picture";
/** One thing that changed. Everything is at its place in the new version. */
export interface ChangedPart {
  kind: "added" | "removed" | "moved" | "changed" | "look";
  what: PartWhat;
  /** How many texts, circles or lines. */
  n: number;
  box: BBox;
  /** Words, or for a circle nothing. */
  was?: string;
  now?: string;
  /** Radius of a circle before and after. For lines: 1 when there are more on top of each other now, at the second place. */
  r?: [number, number];
  /** How far it moved. */
  by?: Vec2;
  /** What is different about how it is drawn. */
  looks?: string[];
  /** It has a color inside, not only along its lines. */
  filled?: true;
  /** What to draw over the sheet: gone or before, and new or after. */
  old: Drawn;
  now_: Drawn;
}
export interface Drawn {
  lines: Vec2[][];
  dots: { c: Vec2; r: number }[];
  texts: CompareText[];
}
export interface SheetChange {
  parts: ChangedPart[];
  box: BBox;
}
export interface Comparison {
  fit: Fit;
  /** Smaller differences than this can't be seen, in the unit of the sides. */
  tolerance: number;
  /** How much of both versions has a partner in the other, 0 to 1. */
  same: number;
  /** From the top down, and from left to right. */
  changes: SheetChange[];
}
export interface CompareOptions {
  /** A length that is about a point on a printed sheet, in the unit of the sides. */
  point: number;
  /** The least that counts as a difference. More when the files are less exact than that. */
  tolerance: number;
  /** Also list lines that lie on top of each other more or fewer times than before. It can't be seen, but a machine would cut twice. */
  doubles?: true;
}

const noBox = (): BBox => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
const join = (a: BBox, b: BBox): BBox => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
export const boxOfPoints = (pts: Vec2[]): BBox => {
  const b = noBox();
  for (const p of pts) {
    if (p.x < b.minX) b.minX = p.x;
    if (p.x > b.maxX) b.maxX = p.x;
    if (p.y < b.minY) b.minY = p.y;
    if (p.y > b.maxY) b.maxY = p.y;
  }
  return b;
};
const apart = (a: BBox, b: BBox) => Math.max(a.minX - b.maxX, b.minX - a.maxX, a.minY - b.maxY, b.minY - a.maxY);
export function textBoxOf(t: Pick<CompareText, "c" | "w" | "h" | "angle">): BBox {
  const [c, s] = [Math.abs(Math.cos(t.angle)), Math.abs(Math.sin(t.angle))];
  const [x, y] = [(t.w * c + t.h * s) / 2, (t.w * s + t.h * c) / 2];
  return { minX: t.c.x - x, maxX: t.c.x + x, minY: t.c.y - y, maxY: t.c.y + y };
}
const dotBox = (d: { c: Vec2; r: number }): BBox => ({ minX: d.c.x - d.r, maxX: d.c.x + d.r, minY: d.c.y - d.r, maxY: d.c.y + d.r });
const quantile = (list: number[], q: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))];

const lookKey = (l: Look) => `${l.color}|${l.fill ?? ""}|${l.dash ?? ""}|${l.layer ?? ""}`;
/** Words are the same however they are spaced or their letters are stored. */
const plain = (s: string) => s.normalize("NFKC").replace(/[\u2018\u2019\u2032]/g, "'").replace(/[\u201c\u201d\u2033]/g, '"').replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, "");
const turnBetween = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

interface Seg {
  a: Vec2;
  b: Vec2;
  key: string;
  look: Look;
  /** On a piece: the line it is a part of. */
  whole?: Seg;
}
function segsOf(side: CompareSide): Seg[] {
  const out: Seg[] = [];
  for (const l of side.lines) {
    const key = lookKey(l.look);
    const n = l.pts.length;
    if (n === 1) out.push({ a: l.pts[0], b: l.pts[0], key, look: l.look });
    for (let i = 0; i + 1 < n; i++) out.push({ a: l.pts[i], b: l.pts[i + 1], key, look: l.look });
    if (l.closed && n > 2 && dist(l.pts[0], l.pts[n - 1]) > 0) out.push({ a: l.pts[n - 1], b: l.pts[0], key, look: l.look });
  }
  return out;
}

/** Finds lines near a line. */
class Grid {
  private cells = new Map<string, number[]>();
  private long: number[] = [];
  private seen: Int32Array;
  private round = 0;
  constructor(private segs: Seg[], private cell: number) {
    this.seen = new Int32Array(segs.length);
    segs.forEach((s, i) => {
      const at = this.along(s, 0);
      if (!at) this.long.push(i);
      else for (const k of at) (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(i);
    });
  }
  /** The cells a line goes through, and those `around`. Null when it is far too long for that. */
  private along(s: Seg, around: number): Set<string> | null {
    const n = Math.ceil((2 * dist(s.a, s.b)) / this.cell);
    if (!(n < 20_000)) return null;
    const out = new Set<string>();
    for (let i = 0; i <= n; i++) {
      const t = n ? i / n : 0;
      const [x, y] = [Math.floor((s.a.x + (s.b.x - s.a.x) * t) / this.cell), Math.floor((s.a.y + (s.b.y - s.a.y) * t) / this.cell)];
      for (let u = -around; u <= around; u++) for (let v = -around; v <= around; v++) out.add(`${x + u},${y + v}`);
    }
    return out;
  }
  near(s: Seg, on: (other: Seg) => void) {
    const at = this.along(s, 1);
    if (!at) return this.segs.forEach(on);
    this.round++;
    for (const k of at)
      for (const i of this.cells.get(k) ?? [])
        if (this.seen[i] !== this.round) {
          this.seen[i] = this.round;
          on(this.segs[i]);
        }
    for (const i of this.long) on(this.segs[i]);
  }
}

/** The pieces of a line that no line of the other version lies on. `sameLook`: only lines drawn the same way count. */
function bare(s: Seg, grid: Grid, tol: number, sameLook: boolean): [Vec2, Vec2][] {
  const long = dist(s.a, s.b);
  const u = long > 0 ? { x: (s.b.x - s.a.x) / long, y: (s.b.y - s.a.y) / long } : { x: 1, y: 0 };
  const on: [number, number][] = [];
  grid.near(s, (o) => {
    if (sameLook && o.key !== s.key) return;
    const [px, py, qx, qy] = [o.a.x - s.a.x, o.a.y - s.a.y, o.b.x - s.a.x, o.b.y - s.a.y];
    let [s0, d0, s1, d1] = [px * u.x + py * u.y, px * u.y - py * u.x, qx * u.x + qy * u.y, qx * u.y - qy * u.x];
    const other = dist(o.a, o.b);
    // A line that only crosses this one covers nothing of it.
    if (long > 6 * tol && other > 6 * tol && Math.abs(s1 - s0) < 0.97 * other) return;
    if (Math.min(d0, d1) > tol || Math.max(d0, d1) < -tol) return;
    if (d0 !== d1) {
      const at = (d: number) => Math.min(1, Math.max(0, (d - d0) / (d1 - d0)));
      const [k0, k1] = [at(-tol), at(tol)].sort((a, b) => a - b);
      [s0, s1] = [s0 + (s1 - s0) * k0, s0 + (s1 - s0) * k1];
    }
    on.push([Math.min(s0, s1) - tol, Math.max(s0, s1) + tol]);
  });
  if (long <= 2 * tol) return on.some(([p, q]) => p <= long / 2 && q >= long / 2) ? [] : [[s.a, s.b]];
  on.sort((a, b) => a[0] - b[0]);
  const out: [Vec2, Vec2][] = [];
  const at = (t: number): Vec2 => (t <= 0 ? s.a : t >= long ? s.b : { x: s.a.x + u.x * t, y: s.a.y + u.y * t });
  let end = 0;
  const gap = (to: number) => {
    if (to - end > 0.2 * tol) out.push([at(end), at(to)]);
  };
  for (const [p, q] of on) {
    if (p > end) gap(Math.min(p, long));
    end = Math.max(end, q);
    if (end >= long) break;
  }
  if (end < long) gap(long);
  return out;
}

// ------------------------------------------------------------------ where the old version lies on the new one

interface Feature {
  key: string;
  at: Vec2;
}
/** Things that can be told apart, for finding a shift. */
function features(side: CompareSide, segs: Seg[], P: number, most = 60_000): Feature[] {
  const out: Feature[] = side.texts.map((t) => ({ key: `t${plain(t.text)}|${Math.round((8 * t.angle) / Math.PI)}`, at: t.c }));
  for (const d of side.dots) out.push({ key: `d${Math.round(d.r / (0.2 * P))}|${d.look.color}|${d.look.fill}`, at: d.c });
  for (const s of segs) {
    if (out.length > most) break;
    let [dx, dy] = [s.b.x - s.a.x, s.b.y - s.a.y];
    if (Math.hypot(dx, dy) < 4 * P) continue;
    if (dx < -1e-6 * P || (Math.abs(dx) <= 1e-6 * P && dy < 0)) [dx, dy] = [-dx, -dy];
    out.push({ key: `s${Math.round(dx / P)}|${Math.round(dy / P)}`, at: { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 } });
  }
  return out;
}
function byKey(list: Feature[]): Map<string, Vec2[]> {
  const out = new Map<string, Vec2[]>();
  for (const f of list) (out.get(f.key) ?? out.set(f.key, []).get(f.key)!).push(f.at);
  return out;
}
/** The shift that most pairs of the same thing agree on. Things there are many of say little and are left out. */
function commonShift(a: Map<string, Vec2[]>, b: Map<string, Vec2[]>, scale: number, P: number): { d: Vec2; votes: number; still: number } {
  const bins = new Map<string, Vec2[]>();
  let still = 0;
  for (const [key, from] of a) {
    const to = b.get(key);
    if (!to || from.length > 6 || to.length > 6) continue;
    for (const p of from)
      for (const q of to) {
        const d = { x: q.x - p.x * scale, y: q.y - p.y * scale };
        if (Math.hypot(d.x, d.y) < 0.6 * P) still++;
        const k = `${Math.round(d.x / P)},${Math.round(d.y / P)}`;
        (bins.get(k) ?? bins.set(k, []).get(k)!).push(d);
      }
  }
  let best: Vec2[] = [];
  for (const list of bins.values()) if (list.length > best.length) best = list;
  if (!best.length) return { d: { x: 0, y: 0 }, votes: 0, still };
  const mid = { x: quantile(best.map((d) => d.x), 0.5), y: quantile(best.map((d) => d.y), 0.5) };
  const near: Vec2[] = [];
  for (const list of bins.values()) for (const d of list) if (dist(d, mid) < 0.6 * P) near.push(d);
  return { d: { x: quantile(near.map((d) => d.x), 0.5), y: quantile(near.map((d) => d.y), 0.5) }, votes: near.length, still };
}

function fitOf(old: CompareSide, now: CompareSide, P: number): Fit {
  const [a, b] = [old, now].map((s) => features(s, segsOf(s), P));
  const [oldTexts, newTexts] = [byKey(a.filter((f) => f.key[0] === "t")), byKey(b)];
  const scales = [1];
  const [w0, h0, w1, h1] = [old.box.maxX - old.box.minX, old.box.maxY - old.box.minY, now.box.maxX - now.box.minX, now.box.maxY - now.box.minY];
  const page = w1 / w0;
  if (page > 0 && Number.isFinite(page) && Math.abs(page - 1) > 1e-3 && Math.abs(h1 / h0 / page - 1) < 0.02) scales.push(page);
  // Words that are there once in each version: how far apart are they?
  const once = [...oldTexts].flatMap(([k, p]) => (p.length === 1 && newTexts.get(k)?.length === 1 ? [[p[0], newTexts.get(k)![0]]] : []));
  const ratios: number[] = [];
  for (let i = 0; i < once.length && ratios.length < 4000; i++)
    for (const j of [(i + 1) % once.length, (i + (once.length >> 1)) % once.length, (i + (once.length >> 2)) % once.length]) {
      const far = dist(once[i][0], once[j][0]);
      if (far > 40 * P) ratios.push(dist(once[i][1], once[j][1]) / far);
    }
  if (ratios.length >= 3) {
    const r = quantile(ratios, 0.5);
    if (Math.abs(r - 1) > 1e-3 && ratios.filter((x) => Math.abs(x / r - 1) < 2e-3).length > ratios.length * 0.4) scales.push(r);
  }
  const keysB = byKey(b);
  let best: { fit: Fit; votes: number } | null = null;
  for (const scale of scales) {
    // The keys hold lengths, so the old version is scaled before they are made.
    const keysA = byKey(scale === 1 ? a : features(moved(old, { scale, dx: 0, dy: 0 }), segsOf(moved(old, { scale, dx: 0, dy: 0 })), P));
    const { d, votes, still } = commonShift(keysA, keysB, 1, P);
    // Staying where it is wins unless another place explains clearly more.
    const stay = Math.hypot(d.x, d.y) < 0.6 * P ? false : votes <= 1.2 * still + 2;
    const found = { fit: { scale, dx: stay ? 0 : d.x, dy: stay ? 0 : d.y }, votes: stay ? still : votes };
    if (!best || found.votes > 1.2 * best.votes + 2) best = found;
  }
  // Rounding in the files is no shift.
  const f = best!.fit;
  return f.scale === 1 && Math.hypot(f.dx, f.dy) < 0.02 * P ? { scale: 1, dx: 0, dy: 0 } : f;
}

/** The old version, laid on the new one. */
export function moved(side: CompareSide, f: Fit): CompareSide {
  if (f.scale === 1 && !f.dx && !f.dy) return side;
  const to = (p: Vec2): Vec2 => ({ x: p.x * f.scale + f.dx, y: p.y * f.scale + f.dy });
  const [a, b] = [to({ x: side.box.minX, y: side.box.minY }), to({ x: side.box.maxX, y: side.box.maxY })];
  return {
    box: { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y },
    lines: side.lines.map((l) => ({ ...l, pts: l.pts.map(to) })),
    dots: side.dots.map((d) => ({ ...d, c: to(d.c), r: d.r * f.scale })),
    texts: side.texts.map((t) => ({ ...t, c: to(t.c), w: t.w * f.scale, h: t.h * f.scale })),
  };
}

/** How exact the two files are: most things have a partner at almost the same place. */
function exactness(old: CompareSide, now: CompareSide, P: number, least: number): number {
  const [a, b] = [old, now].map((s) => byKey(features(s, segsOf(s), P, 20_000)));
  const off: number[] = [];
  for (const [key, from] of a) {
    const to = b.get(key);
    if (!to || from.length > 6 || to.length > 6) continue;
    for (const p of from) {
      const d = Math.min(...to.map((q) => dist(p, q)));
      if (d < 0.5 * P) off.push(d);
    }
  }
  return off.length < 8 ? least : Math.min(0.4 * P, Math.max(least, 2.5 * quantile(off, 0.75)));
}

// ------------------------------------------------------------------ pairs

/** Pairs things of the two versions, nearest first, each used once. What is left stays in the lists. `by`: where the old ones are looked for. */
function pairUp<T>(old: T[], now: T[], at: (t: T) => Vec2, reach: (t: T) => number, fits: (a: T, b: T) => boolean, by: Vec2 = { x: 0, y: 0 }): { pairs: [T, T][]; old: T[]; now: T[] } {
  if (!old.length || !now.length) return { pairs: [], old, now };
  const cell = Math.max(...old.map(reach)) || 1;
  const cells = new Map<string, number[]>();
  now.forEach((t, i) => {
    const k = `${Math.floor(at(t).x / cell)},${Math.floor(at(t).y / cell)}`;
    (cells.get(k) ?? cells.set(k, []).get(k)!).push(i);
  });
  const found: { i: number; j: number; d: number }[] = [];
  old.forEach((t, i) => {
    const p = { x: at(t).x + by.x, y: at(t).y + by.y };
    const [x, y, far] = [Math.floor(p.x / cell), Math.floor(p.y / cell), reach(t)];
    const mine: { i: number; j: number; d: number }[] = [];
    for (let u = -1; u <= 1; u++)
      for (let v = -1; v <= 1; v++)
        for (const j of cells.get(`${x + u},${y + v}`) ?? []) {
          const d = dist(p, at(now[j]));
          if (d <= far && fits(t, now[j])) mine.push({ i, j, d });
        }
    found.push(...mine.sort((a, b) => a.d - b.d).slice(0, 24));
  });
  found.sort((a, b) => a.d - b.d);
  const [usedOld, usedNew] = [new Set<number>(), new Set<number>()];
  const pairs: [T, T][] = [];
  for (const { i, j } of found) {
    if (usedOld.has(i) || usedNew.has(j)) continue;
    usedOld.add(i);
    usedNew.add(j);
    pairs.push([old[i], now[j]]);
  }
  return { pairs, old: old.filter((_, i) => !usedOld.has(i)), now: now.filter((_, i) => !usedNew.has(i)) };
}

type Thing = { t: "text"; it: CompareText } | { t: "dot"; it: CompareDot } | { t: "seg"; it: Seg };
const placeOf = (x: Thing): Vec2 => (x.t === "seg" ? { x: (x.it.a.x + x.it.b.x) / 2, y: (x.it.a.y + x.it.b.y) / 2 } : x.it.c);
function thingKey(x: Thing, P: number): string {
  if (x.t === "text") return `t${plain(x.it.text)}|${lookKey(x.it.look)}`;
  if (x.t === "dot") return `d${lookKey(x.it.look)}`;
  let [dx, dy] = [x.it.b.x - x.it.a.x, x.it.b.y - x.it.a.y];
  if (dx < -1e-6 * P || (Math.abs(dx) <= 1e-6 * P && dy < 0)) [dx, dy] = [-dx, -dy];
  return `s${Math.round(dx / (2 * P))}|${Math.round(dy / (2 * P))}|${x.it.key}`;
}
/** The same thing at another place. */
function sameThing(a: Thing, b: Thing, tol: number): boolean {
  if (a.t === "text" && b.t === "text") return plain(a.it.text) === plain(b.it.text) && turnBetween(a.it.angle, b.it.angle) < 0.03 && Math.abs(a.it.h / b.it.h - 1) < 0.06;
  if (a.t === "dot" && b.t === "dot") return Math.abs(a.it.r - b.it.r) <= tol;
  if (a.t !== "seg" || b.t !== "seg") return false;
  const [u, v] = [a, b].map((s) => (s.t === "seg" ? { x: s.it.b.x - s.it.a.x, y: s.it.b.y - s.it.a.y } : { x: 0, y: 0 }));
  return Math.min(Math.hypot(u.x - v.x, u.y - v.y), Math.hypot(u.x + v.x, u.y + v.y)) <= 1.5 * tol;
}

const nothing = (): Drawn => ({ lines: [], dots: [], texts: [] });
const drawnOf = (list: Thing[]): Drawn => {
  const d = nothing();
  for (const x of list) x.t === "text" ? d.texts.push(x.it) : x.t === "dot" ? d.dots.push({ c: x.it.c, r: x.it.r }) : d.lines.push([x.it.a, x.it.b]);
  return d;
};
const boxOfThing = (x: Thing): BBox => (x.t === "text" ? textBoxOf(x.it) : x.t === "dot" ? dotBox(x.it) : boxOfPoints([x.it.a, x.it.b]));
const boxOfAll = (list: Thing[]): BBox => list.reduce((b, x) => join(b, boxOfThing(x)), noBox());
const isFilled = (list: Thing[]) => (list.some((x) => x.t === "seg" && x.it.look.fill) ? { filled: true as const } : {});
const WHAT = { text: "text", dot: "circle", seg: "lines" } as const;

/** What differs in how two things are drawn, in words. */
function lookWords(a: Look, b: Look, name: (c: string) => string): string[] {
  const out: string[] = [];
  const color = (c: string | null | undefined, none: string) => (c ? name(c) : none);
  if (a.color !== b.color) out.push(`color (${color(a.color, "no line")} to ${color(b.color, "no line")})`);
  if ((a.fill ?? null) !== (b.fill ?? null)) out.push(`fill (${color(a.fill, "none")} to ${color(b.fill, "none")})`);
  if ((a.dash ?? "") !== (b.dash ?? "")) out.push(`kind of line (${a.dash || "solid"} to ${b.dash || "solid"})`);
  if ((a.layer ?? "") !== (b.layer ?? "")) out.push(`layer ("${a.layer}" to "${b.layer}")`);
  return out;
}

/** Puts things in sets: those that `near` says belong together, directly or through others. */
function sets<T>(list: T[], cellsOf: (t: T) => Iterable<string>): T[][] {
  const up = list.map((_, i) => i);
  const root = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  const first = new Map<string, number>();
  list.forEach((t, i) => {
    for (const k of cellsOf(t)) {
      const j = first.get(k);
      if (j === undefined) first.set(k, i);
      else up[root(i)] = root(j);
    }
  });
  const out = new Map<number, T[]>();
  list.forEach((t, i) => (out.get(root(i)) ?? out.set(root(i), []).get(root(i))!).push(t));
  return [...out.values()];
}
/** Squares of `size` that a thing touches, two rows of them half apart, so that neighbours always share one. */
function* cellsOf(x: Thing, size: number, tag = ""): Generator<string> {
  const pts: Vec2[] = [];
  if (x.t === "seg") {
    const n = Math.min(2000, Math.ceil((2 * dist(x.it.a, x.it.b)) / size));
    for (let i = 0; i <= n; i++) pts.push({ x: x.it.a.x + ((x.it.b.x - x.it.a.x) * i) / Math.max(1, n), y: x.it.a.y + ((x.it.b.y - x.it.a.y) * i) / Math.max(1, n) });
  } else {
    const b = boxOfThing(x);
    const [nx, ny] = [Math.min(60, Math.ceil((2 * (b.maxX - b.minX)) / size)), Math.min(60, Math.ceil((2 * (b.maxY - b.minY)) / size))];
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) pts.push({ x: b.minX + ((b.maxX - b.minX) * i) / Math.max(1, nx), y: b.minY + ((b.maxY - b.minY) * j) / Math.max(1, ny) });
  }
  for (const p of pts) {
    yield `${tag}a${Math.floor(p.x / size)},${Math.floor(p.y / size)}`;
    yield `${tag}b${Math.floor(p.x / size + 0.5)},${Math.floor(p.y / size + 0.5)}`;
  }
}

/** Compares two versions. `colorName` says how a person calls a color. */
export function compareSheets(before: CompareSide, now: CompareSide, o: CompareOptions, colorName: (c: string) => string = (c) => c): Comparison {
  const P = o.point;
  const fit = fitOf(before, now, P);
  const old = moved(before, fit);
  const tol = exactness(old, now, P, o.tolerance);
  const parts: ChangedPart[] = [];

  // What is there in both, in the same place and drawn the same way.
  // Words are placed by the width of their letters, which programs measure a little differently.
  const reachOf = (t: CompareText) => Math.max(tol, 0.08 * t.h);
  const sameText = (a: CompareText, b: CompareText) => sameThing({ t: "text", it: a }, { t: "text", it: b }, tol);
  const texts = pairUp(old.texts, now.texts, (t) => t.c, reachOf, (a, b) => sameText(a, b) && lookKey(a.look) === lookKey(b.look));
  const dots = pairUp(old.dots, now.dots, (d) => d.c, () => tol, (a, b) => Math.abs(a.r - b.r) <= tol && lookKey(a.look) === lookKey(b.look));
  const [segsA, segsB] = [segsOf(old), segsOf(now)];
  const [gridA, gridB] = [new Grid(segsA, 12 * P), new Grid(segsB, 12 * P)];
  const long = (list: Seg[]) => list.reduce((n, s) => n + dist(s.a, s.b), 0);
  /** Lines without a partner: whole ones and pieces. */
  const left = (segs: Seg[], grid: Grid, others: Seg[]) => {
    // Most lines are the very same in both, which is quick to tell.
    const exact = new Set(others.map(sameEnds));
    return segs.flatMap((s) => (exact.has(sameEnds(s)) ? [] : bare(s, grid, tol, true).map(([a, b]): Seg => ({ ...s, a, b, whole: s }))));
  };
  const fine = 4 / tol;
  const sameEnds = (s: Seg) => {
    const [p, q] = [`${Math.round(s.a.x * fine)},${Math.round(s.a.y * fine)}`, `${Math.round(s.b.x * fine)},${Math.round(s.b.y * fine)}`];
    return p < q ? `${p} ${q} ${s.key}` : `${q} ${p} ${s.key}`;
  };
  let [goneSegs, newSegs] = [left(segsA, gridB, segsB), left(segsB, gridA, segsA)];

  if (o.doubles) {
    const count = (list: Seg[]) => list.reduce((m, s) => m.set(sameEnds(s), (m.get(sameEnds(s)) ?? 0) + 1), new Map<string, number>());
    const [a, b] = [count(segsA), count(segsB)];
    for (const more of [true, false]) {
      const list = new Map<string, Seg>();
      for (const s of segsB) {
        const [was, is] = [a.get(sameEnds(s)) ?? 0, b.get(sameEnds(s))!];
        if (was && (more ? is > was : is < was)) list.set(sameEnds(s), s);
      }
      for (const set of sets([...list.values()].map((it): Thing => ({ t: "seg", it })), (x) => cellsOf(x, 8 * P))) parts.push({ kind: "changed", what: "lines", n: set.length, box: boxOfAll(set), r: more ? [0, 1] : [1, 0], old: nothing(), now_: drawnOf(set) });
    }
  }

  const all = old.texts.length + now.texts.length + old.dots.length + now.dots.length;
  const paired = 2 * (texts.pairs.length + dots.pairs.length);
  const [allLong, bareLong] = [long(segsA) + long(segsB), long(goneSegs) + long(newSegs)];
  const shares = [...(all ? [paired / all] : []), ...(allLong > 0 ? [1 - Math.min(1, bareLong / allLong)] : [])];
  const same = shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 1;

  // The same place, drawn another way.
  const other = (what: PartWhat, b: Thing[], from: Look, to: Look) => parts.push({ kind: "look", what, n: b.length, box: boxOfAll(b), looks: lookWords(from, to, colorName), old: nothing(), now_: drawnOf(b) });
  const textLook = pairUp(texts.old, texts.now, (t) => t.c, reachOf, sameText);
  for (const [a, b] of textLook.pairs) other("text", [{ t: "text", it: b }], a.look, b.look);
  for (const p of parts) if (p.what === "text") p.now = p.now_.texts[0].text;
  const dotLook = pairUp(dots.old, dots.now, (d) => d.c, () => tol, (a, b) => Math.abs(a.r - b.r) <= tol);
  for (const [a, b] of dotLook.pairs) other("circle", [{ t: "dot", it: b }], a.look, b.look);
  {
    const [gone, fresh] = [new Set<Seg>(), new Set<Seg>()];
    const looks = new Map<string, { segs: Seg[]; from: Look; to: Look }>();
    const check = (list: Seg[], grid: Grid, into: Set<Seg>, isNew: boolean) => {
      for (const s of list) {
        if (bare(s, grid, tol, false).length) {
          into.add(s);
          continue;
        }
        let partner: Seg | null = null;
        grid.near(s, (x) => {
          if (!partner && x.key !== s.key && !bare({ ...s, a: mid(s), b: mid(s) }, new Grid([x], 12 * P), tol, false).length) partner = x;
        });
        const p = (partner as Seg | null)?.look ?? s.look;
        const [from, to] = isNew ? [p, s.look] : [s.look, p];
        const k = `${lookKey(from)}>${lookKey(to)}`;
        (looks.get(k) ?? looks.set(k, { segs: [], from, to }).get(k)!).segs.push(s);
      }
    };
    check(goneSegs, gridB, gone, false);
    check(newSegs, gridA, fresh, true);
    for (const { segs, from, to } of looks.values())
      for (const set of sets(segs.map((it): Thing => ({ t: "seg", it })), (x) => cellsOf(x, 8 * P))) {
        const words = lookWords(from, to, colorName);
        // Drawn twice in different ways, and now only once.
        parts.push({ kind: "look", what: "lines", n: set.length, box: boxOfAll(set), looks: words.length ? words : ["how it is drawn"], ...(from.fill || to.fill ? { filled: true as const } : {}), old: nothing(), now_: drawnOf(set) });
      }
    [goneSegs, newSegs] = [[...gone], [...fresh]];
  }

  // Other words, or another size, at the same place.
  const swap = (list: { old: CompareText[]; now: CompareText[] }, reach: (t: CompareText) => number, may: (a: CompareText, b: CompareText) => boolean, side = 0) => {
    const at = (t: CompareText): Vec2 => ({ x: t.c.x + (side * Math.cos(t.angle) * t.w) / 2, y: t.c.y + (side * Math.sin(t.angle) * t.w) / 2 });
    const r = pairUp(list.old, list.now, at, reach, (a, b) => turnBetween(a.angle, b.angle) < 0.03 && may(a, b));
    for (const [a, b] of r.pairs) {
      const box = join(textBoxOf(a), textBoxOf(b));
      const drawn = { old: { ...nothing(), texts: [a] }, now_: { ...nothing(), texts: [b] } };
      if (plain(a.text) !== plain(b.text)) parts.push({ kind: "changed", what: "text", n: 1, box, was: a.text, now: b.text, ...drawn });
      else parts.push({ kind: "look", what: "text", n: 1, box, now: b.text, looks: [a.h > b.h ? "size of the letters (smaller now)" : "size of the letters (larger now)"], ...drawn });
    }
    return r;
  };
  let words: { old: CompareText[]; now: CompareText[] } = textLook;
  // The same middle, or the same start or end where the words got longer.
  // Not where the same words went elsewhere: those moved, and others took their place.
  const [there, here] = [new Set(textLook.now.map((t) => plain(t.text))), new Set(textLook.old.map((t) => plain(t.text)))];
  for (const side of [0, -1, 1]) words = swap(words, (t) => 0.6 * t.h, (a, b) => !sameText(a, b) && (plain(a.text) === plain(b.text) || (!there.has(plain(a.text)) && !here.has(plain(b.text)))), side);
  const sized = pairUp(dotLook.old, dotLook.now, (d) => d.c, (d) => Math.max(tol, 0.1 * d.r), (a, b) => Math.abs(a.r - b.r) > tol);
  for (const [a, b] of sized.pairs) parts.push({ kind: "changed", what: "circle", n: 1, box: join(dotBox(a), dotBox(b)), r: [a.r, b.r], old: { ...nothing(), dots: [a] }, now_: { ...nothing(), dots: [b] } });

  // Lines move as a whole, also where the old and the new place overlap.
  const wholes = (list: Seg[]): Thing[] => [...new Set(list.map((s) => s.whole ?? s))].map((it) => ({ t: "seg", it }));

  // Things that moved together, such as a whole view: the shift that most of what is left agrees on, again and again.
  let gone: Thing[] = [...words.old.map((it): Thing => ({ t: "text", it })), ...sized.old.map((it): Thing => ({ t: "dot", it })), ...wholes(goneSegs)];
  let fresh: Thing[] = [...words.now.map((it): Thing => ({ t: "text", it })), ...sized.now.map((it): Thing => ({ t: "dot", it })), ...wholes(newSegs)];
  const tell = (x: Thing) => x.t !== "seg" || dist(x.it.a, x.it.b) > 4 * P;
  const pairs: { a: Thing; b: Thing; by: Vec2 }[] = [];
  for (let round = 0; round < 12; round++) {
    const at = new Map<string, Thing[]>();
    for (const x of fresh) if (tell(x)) (at.get(thingKey(x, P)) ?? at.set(thingKey(x, P), []).get(thingKey(x, P))!).push(x);
    const votes = new Map<string, Vec2[]>();
    const from = new Map<string, number>();
    for (const x of gone) if (tell(x)) from.set(thingKey(x, P), (from.get(thingKey(x, P)) ?? 0) + 1);
    for (const x of gone) {
      if (!tell(x)) continue;
      const key = thingKey(x, P);
      const to = at.get(key);
      if (!to || to.length * from.get(key)! > 4000) continue;
      const p = placeOf(x);
      for (const y of to) {
        if (!sameThing(x, y, tol)) continue;
        const q = placeOf(y);
        const d = { x: q.x - p.x, y: q.y - p.y };
        const k = `${Math.round(d.x / (0.5 * P))},${Math.round(d.y / (0.5 * P))}`;
        (votes.get(k) ?? votes.set(k, []).get(k)!).push(d);
      }
    }
    let best: Vec2[] = [];
    // Among equals the shortest way.
    const far = (l: Vec2[]) => Math.hypot(l[0].x, l[0].y);
    for (const l of votes.values()) if (l.length > best.length || (l.length === best.length && l.length && far(l) < far(best))) best = l;
    if (best.length < 4) break;
    const by = { x: quantile(best.map((d) => d.x), 0.5), y: quantile(best.map((d) => d.y), 0.5) };
    const r = pairUp(gone, fresh, placeOf, (x) => (x.t === "text" ? reachOf(x.it) : 0) + 2 * tol, (a, b) => thingLook(a) === thingLook(b) && sameThing(a, b, tol), by);
    if (r.pairs.length < 4) break;
    for (const [a, b] of r.pairs) pairs.push({ a, b, by });
    [gone, fresh] = [r.old, r.now];
  }
  // And single ones, not far away.
  const single = pairUp(gone, fresh, placeOf, () => 36 * P, (a, b) => tell(a) && tell(b) && thingLook(a) === thingLook(b) && sameThing(a, b, tol));
  for (const [a, b] of single.pairs) pairs.push({ a, b, by: { x: placeOf(b).x - placeOf(a).x, y: placeOf(b).y - placeOf(a).y } });
  // What stayed has only its pieces to show.
  const piecesOf = (list: Thing[], segs: Seg[]): Thing[] => {
    const stay = new Set(list.map((x) => x.it));
    return [...list.filter((x) => x.t !== "seg"), ...segs.filter((s) => stay.has(s.whole ?? s)).map((it): Thing => ({ t: "seg", it }))];
  };
  [gone, fresh] = [piecesOf(single.old, goneSegs), piecesOf(single.now, newSegs)];
  for (const set of sets(pairs, function* ({ a, b, by }) {
    const tag = `${Math.round(by.x / (4 * tol))},${Math.round(by.y / (4 * tol))}:`;
    yield* cellsOf(a, 24 * P, `o${tag}`);
    yield* cellsOf(b, 24 * P, `n${tag}`);
  })) {
    for (const t of ["text", "dot", "seg"] as const) {
      const mine = set.filter((p) => p.b.t === t);
      if (!mine.length) continue;
      const [a, b] = [mine.map((p) => p.a), mine.map((p) => p.b)];
      const by = { x: quantile(mine.map((p) => p.by.x), 0.5), y: quantile(mine.map((p) => p.by.y), 0.5) };
      parts.push({ kind: "moved", what: WHAT[t], n: mine.length, box: join(boxOfAll(a), boxOfAll(b)), by, ...(t === "text" ? { now: b.map((x) => (x.t === "text" ? x.it.text : "")).slice(0, 4).join("\u201d, \u201c") } : {}), old: drawnOf(a), now_: drawnOf(b) });
    }
  }

  // Words that changed and went a little aside at the same time, as those of a dimension do.
  const rest = (list: Thing[]) => list.flatMap((x) => (x.t === "text" ? [x.it] : []));
  words = { old: rest(gone), now: rest(fresh) };
  for (const side of [0, -1, 1]) words = swap(words, (t) => 0.6 * t.h, () => true, side);
  words = swap(words, (t) => 3 * t.h, (a, b) => /\d/.test(a.text) === /\d/.test(b.text) && Math.abs(a.h / b.h - 1) < 0.1);

  // Whatever is left is new or gone.
  for (const [kind, list, texts] of [["removed", gone, words.old], ["added", fresh, words.now]] as const) {
    const put = (what: PartWhat, set: Thing[], more: Partial<ChangedPart> = {}) =>
      parts.push({ kind, what, n: set.length, box: boxOfAll(set), ...more, ...isFilled(set), old: kind === "removed" ? drawnOf(set) : nothing(), now_: kind === "added" ? drawnOf(set) : nothing() });
    for (const it of texts) put("text", [{ t: "text", it }], kind === "removed" ? { was: it.text } : { now: it.text });
    for (const set of sets(list.filter((x) => x.t === "dot"), (x) => cellsOf(x, 9 * P))) put("circle", set);
    for (const set of sets(list.filter((x) => x.t === "seg"), (x) => cellsOf(x, 8 * P))) put("lines", set);
  }
  return { fit, tolerance: tol, same, changes: together(parts, now.box, P) };
}
const mid = (s: Seg): Vec2 => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
const thingLook = (x: Thing) => (x.t === "seg" ? x.it.key : lookKey(x.it.look));

/** Parts that lie together become one change, as one cloud would go around them, but never one for half the sheet. */
export function together(parts: ChangedPart[], page: BBox, P: number): SheetChange[] {
  const [w, h] = [0.1 * (page.maxX - page.minX), 0.1 * (page.maxY - page.minY)];
  const size = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
  let list: SheetChange[] = [...parts].sort((a, b) => size(b.box) - size(a.box)).map((p) => ({ parts: [p], box: p.box }));
  for (let again = true, round = 0; again && round < 6; round++) {
    again = false;
    const out: SheetChange[] = [];
    for (const c of list) {
      const to = out.find((x) => {
        if (apart(x.box, c.box) > 9 * P) return false;
        const b = join(x.box, c.box);
        // Beside a large one, or inside it, a small one adds nothing to its size.
        return (b.maxX - b.minX <= Math.max(w, 1.02 * (x.box.maxX - x.box.minX) + 20 * P) && b.maxY - b.minY <= Math.max(h, 1.02 * (x.box.maxY - x.box.minY) + 20 * P)) && (size(x.box) < 4 * w * h || c.box === x.box);
      });
      if (to) {
        to.parts.push(...c.parts);
        to.box = join(to.box, c.box);
        again = true;
      } else out.push({ parts: [...c.parts], box: c.box });
    }
    list = out;
  }
  const band = Math.max(1e-9, (page.maxY - page.minY) / 8);
  const row = (c: SheetChange) => Math.floor((page.maxY - c.box.maxY) / band);
  return list.sort((a, b) => row(a) - row(b) || a.box.minX - b.box.minX);
}
