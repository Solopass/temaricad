// The lines and arcs of a PDF page behind the drawing, so that the cursor can snap to them while tracing.
// They are saved packed, in pixels of the page's picture, and found again through a grid of squares.
import { unzlibSync, zlibSync } from "fflate";
import type { Prim } from "./prims";
import type { Underlay } from "./underlay";
import { type Vec2, TAU, cross, dist, sub } from "./vec";

/** `count` numbers, packed. */
export interface PackedLines {
  count: number;
  data: string;
}
/** A line of two points or an arc through three, in pixels from the top left. A curve is a run of short `soft` lines, whose ends are not corners. */
export interface PageLine {
  pts: Vec2[];
  soft?: true;
}

/** Steps per pixel: under 0.05 mm on a full sheet at 1/4" = 1'-0". */
const FINE = 256;
/** A busy sheet with every hatch line has fewer. */
export const MAX_LINES = 200_000;
const MAX_COUNT = MAX_LINES * 7;
/** Side of a square of the grid, pixels. */
const CELL = 48;
/** Lines looked at for one snap; the nearest ones when there are more. */
const MOST = 60;

const code = (l: PageLine) => (l.soft ? 2 : l.pts.length === 3 ? 1 : 0);

export function packLines(lines: PageLine[]): PackedLines | undefined {
  if (!lines.length) return undefined;
  const nums: number[] = [];
  let [x, y] = [0, 0];
  for (const l of lines.slice(0, MAX_LINES)) {
    nums.push(code(l));
    for (const p of l.pts) {
      const [px, py] = [Math.round(p.x * FINE), Math.round(p.y * FINE)];
      nums.push(px - x, py - y);
      [x, y] = [px, py];
    }
  }
  const bytes = zlibSync(new Uint8Array(Int32Array.from(nums).buffer));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { count: nums.length, data: btoa(bin) };
}

export function readPacked(raw: unknown): PackedLines | undefined {
  const r = raw as Partial<PackedLines> | null | undefined;
  return r && typeof r === "object" && Number.isInteger(r.count) && r.count! > 0 && r.count! <= MAX_COUNT && typeof r.data === "string" && /^[A-Za-z0-9+/]+=*$/.test(r.data) ? { count: r.count!, data: r.data } : undefined;
}

export function unpackLines(packed: PackedLines): PageLine[] {
  let nums: Int32Array;
  try {
    const zipped = Uint8Array.from(atob(packed.data), (c) => c.charCodeAt(0));
    // The size is fixed beforehand, so a damaged file can't fill the memory.
    const out = unzlibSync(zipped, { out: new Uint8Array(packed.count * 4) });
    nums = new Int32Array(out.slice(0, packed.count * 4).buffer);
  } catch {
    return [];
  }
  const lines: PageLine[] = [];
  let [x, y] = [0, 0];
  for (let i = 0; i < nums.length; ) {
    const kind = nums[i++];
    const n = kind === 1 ? 3 : 2;
    if (kind < 0 || kind > 2 || i + n * 2 > nums.length) break;
    const pts: Vec2[] = [];
    for (let k = 0; k < n; k++) {
      x += nums[i++];
      y += nums[i++];
      pts.push({ x: x / FINE, y: y / FINE });
    }
    lines.push(kind === 2 ? { pts, soft: true } : { pts });
  }
  return lines;
}

/** The centre of the circle through three points. Null when they lie on a line. */
export function centerOf([a, b, c]: Vec2[]): Vec2 | null {
  const [u, v] = [sub(b, a), sub(c, a)];
  const d = 2 * cross(u, v);
  if (Math.abs(d) < 1e-9) return null;
  const [uu, vv] = [u.x * u.x + u.y * u.y, v.x * v.x + v.y * v.y];
  return { x: a.x + (v.y * uu - u.y * vv) / d, y: a.y + (u.x * vv - v.x * uu) / d };
}

export interface NearLine {
  prim: Prim;
  soft?: true;
}
/** The lines within `tol` of a point, all in model mm. */
export type LinesNear = (p: Vec2, tol: number) => NearLine[];

interface Grid {
  lines: PageLine[];
  cells: Map<number, number[]>;
}
const grids = new WeakMap<PackedLines, Grid>();
const cellKey = (cx: number, cy: number) => cx * 100_000 + cy;

function gridOf(packed: PackedLines): Grid {
  const known = grids.get(packed);
  if (known) return known;
  const lines = unpackLines(packed);
  const cells = new Map<number, number[]>();
  const put = (x: number, y: number, i: number) => {
    const key = cellKey(Math.floor(x / CELL), Math.floor(y / CELL));
    const list = cells.get(key);
    if (!list) cells.set(key, [i]);
    else if (list[list.length - 1] !== i) list.push(i);
  };
  lines.forEach(({ pts }, i) => {
    // Points along it, at most half a square apart; looking one square around finds it from anywhere.
    for (let k = 1; k < pts.length; k++) {
      const [a, b] = [pts[k - 1], pts[k]];
      const n = Math.max(1, Math.ceil(dist(a, b) / (CELL / 2)));
      for (let s = 0; s <= n; s++) put(a.x + ((b.x - a.x) * s) / n, a.y + ((b.y - a.y) * s) / n, i);
    }
    if (pts.length === 3) {
      // An arc bulges past its two chords, and its centre is a snap point too.
      const c = centerOf(pts);
      if (!c) return;
      const r = dist(c, pts[0]);
      const [from, sweep] = arcAngles(c, pts);
      const n = Math.max(1, Math.ceil((r * sweep) / (CELL / 2)));
      for (let s = 0; s <= n; s++) put(c.x + r * Math.cos(from + (sweep * s) / n), c.y + r * Math.sin(from + (sweep * s) / n), i);
      put(c.x, c.y, i);
    }
  });
  const grid = { lines, cells };
  grids.set(packed, grid);
  return grid;
}

/** Start angle and sweep (> 0, growing angle) of the arc through three points. */
function arcAngles(c: Vec2, [a, m, b]: Vec2[]): [number, number] {
  const at = (p: Vec2) => Math.atan2(p.y - c.y, p.x - c.x);
  const turn = (from: number, to: number) => (((to - from) % TAU) + TAU) % TAU;
  return turn(at(a), at(m)) <= turn(at(a), at(b)) ? [at(a), turn(at(a), at(b))] : [at(b), turn(at(b), at(a))];
}

function away(p: Vec2, l: PageLine): number {
  if (l.pts.length === 3) {
    const c = centerOf(l.pts);
    if (c) return Math.min(dist(p, c), Math.abs(dist(p, c) - dist(c, l.pts[0])));
  }
  const [a, b] = [l.pts[0], l.pts[l.pts.length - 1]];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

/** Finds the page's lines near a point. Undefined when there are none, or they are not to be used. */
export function linesNear(u: Underlay | undefined): LinesNear | undefined {
  if (!u?.lines || u.hidden || u.noSnap) return undefined;
  const { at, size, h, lines: packed } = u;
  const model = (p: Vec2): Vec2 => ({ x: at.x + p.x * size, y: at.y + (h - p.y) * size });
  return (p, tol) => {
    const q = { x: (p.x - at.x) / size, y: h - (p.y - at.y) / size };
    const r = tol / size;
    // Seen from far away everything is near everything, and nothing can be aimed at.
    if (r > CELL * 12) return [];
    const { lines, cells } = gridOf(packed);
    const found = new Set<number>();
    for (let cx = Math.floor((q.x - r) / CELL) - 1; cx <= Math.floor((q.x + r) / CELL) + 1; cx++)
      for (let cy = Math.floor((q.y - r) / CELL) - 1; cy <= Math.floor((q.y + r) / CELL) + 1; cy++) for (const i of cells.get(cellKey(cx, cy)) ?? []) found.add(i);
    const close = [...found].map((i) => ({ l: lines[i], d: away(q, lines[i]) })).filter((x) => x.d <= r);
    if (close.length > MOST) close.sort((a, b) => a.d - b.d).length = MOST;
    return close.flatMap(({ l }): NearLine[] => {
      const pts = l.pts.map(model);
      if (pts.length === 3) {
        const c = centerOf(pts);
        if (!c) return [];
        const [start, sweep] = arcAngles(c, pts);
        return [{ prim: { t: "arc", c, r: dist(c, pts[0]), start, sweep } }];
      }
      return [{ prim: { t: "seg", a: pts[0], b: pts[1] }, ...(l.soft ? { soft: true } : {}) }];
    });
  };
}
