// How two versions of a page look, compared dot by dot. It finds what has no lines or words of its own to compare: hatches,
// pictures, shades, notes added in a PDF program, words in another color. kernel/compareSheets says what it can name itself.
import type { ChangedPart, Drawn, Fit } from "../kernel/compareSheets";
import type { BBox } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import type { PagePixels } from "./pdfPage";

/** Pixels per point: thin lines still show, and a large sheet stays quick. */
export const pixelsPerPoint = (width: number, height: number): number => Math.min(2, 5000 / Math.max(width, height));
/** Difference in the average of 3 x 3 pixels, 0 to 255, that an eye can see. Averages don't mind lines that fall between pixels. */
const SEEN = 24;
/** Squares that differing pixels are counted in. */
const CELL = 4;

/** The average of each pixel and its eight neighbours, three colors. */
function soft({ w, h, rgba }: PagePixels): Uint8Array {
  const out = new Uint8Array(w * h * 3);
  const sums = new Uint16Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [l, m, r] = [4 * (y * w + Math.max(0, x - 1)), 4 * (y * w + x), 4 * (y * w + Math.min(w - 1, x + 1))];
      const at = 3 * (y * w + x);
      sums[at] = rgba[l] + rgba[m] + rgba[r];
      sums[at + 1] = rgba[l + 1] + rgba[m + 1] + rgba[r + 1];
      sums[at + 2] = rgba[l + 2] + rgba[m + 2] + rgba[r + 2];
    }
  const row = 3 * w;
  for (let y = 0; y < h; y++) {
    const [up, on, down] = [Math.max(0, y - 1) * row, y * row, Math.min(h - 1, y + 1) * row];
    for (let i = 0; i < row; i++) out[on + i] = (sums[up + i] + sums[on + i] + sums[down + i]) / 9;
  }
  return out;
}

export interface SoftPage {
  w: number;
  h: number;
  k: number;
  px: Uint8Array;
}
export const softPage = (p: PagePixels): SoftPage => ({ w: p.w, h: p.h, k: p.k, px: soft(p) });

/** Squares of the new page, in rows from the top. */
class Cells {
  readonly nx: number;
  readonly ny: number;
  readonly on: Uint8Array;
  constructor(private page: SoftPage) {
    this.nx = Math.ceil(page.w / CELL);
    this.ny = Math.ceil(page.h / CELL);
    this.on = new Uint8Array(this.nx * this.ny);
  }
  /** Marks a box in points of the new page, and one square around it. */
  box(b: BBox) {
    const { k, h } = this.page;
    const at = (v: number) => Math.floor((v * k) / CELL);
    const [x0, x1] = [Math.max(0, at(b.minX) - 1), Math.min(this.nx - 1, at(b.maxX) + 1)];
    const [y0, y1] = [Math.max(0, at(h / k - b.maxY) - 1), Math.min(this.ny - 1, at(h / k - b.minY) + 1)];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.on[y * this.nx + x] = 1;
  }
  line(a: Vec2, b: Vec2) {
    const n = Math.min(20_000, Math.ceil((Math.hypot(b.x - a.x, b.y - a.y) * this.page.k) / CELL));
    for (let i = 0; i <= n; i++) {
      const [x, y] = [a.x + ((b.x - a.x) * i) / Math.max(1, n), a.y + ((b.y - a.y) * i) / Math.max(1, n)];
      this.box({ minX: x, maxX: x, minY: y, maxY: y });
    }
  }
  drawn(d: Drawn, textBox: (t: Drawn["texts"][number]) => BBox) {
    for (const l of d.lines) for (let i = 0; i + 1 < l.length; i++) this.line(l[i], l[i + 1]);
    for (const c of d.dots) this.box({ minX: c.c.x - c.r, maxX: c.c.x + c.r, minY: c.c.y - c.r, maxY: c.c.y + c.r });
    for (const t of d.texts) this.box(textBox(t));
  }
}

export interface PixelDiff {
  /** Places that look different, in points of the new page. */
  places: BBox[];
  /** How much of what is drawn looks different, 0 to 1. */
  share: number;
}

/** `region` and `by`: only this part of the new page, which the old one has `by` before it. */
function differing(old: SoftPage, now: SoftPage, fit: Fit, known: Cells, region?: BBox, by: Vec2 = { x: 0, y: 0 }): PixelDiff {
  const k = now.k;
  // From a pixel of the new page to the same place on the old one, which was drawn at the scale of the new one.
  const ox = -Math.round((fit.dx + by.x) * k);
  const oy = -Math.round(now.h - old.h - (fit.dy + by.y) * k);
  const { nx, ny } = known;
  const counts = new Uint16Array(nx * ny);
  const ink = new Uint8Array(nx * ny);
  const [x0, x1, y0, y1] = region ? [Math.max(0, Math.floor(region.minX * k)), Math.min(now.w, Math.ceil(region.maxX * k)), Math.max(0, Math.floor(now.h - region.maxY * k)), Math.min(now.h, Math.ceil(now.h - region.minY * k))] : [0, now.w, 0, now.h];
  const [A, B] = [old.px, now.px];
  const off = (i: number, j: number) => Math.max(Math.abs(A[i] - B[j]), Math.abs(A[i + 1] - B[j + 1]), Math.abs(A[i + 2] - B[j + 2]));
  /** Lighter or darker than everything in the other version there and one pixel around it: a line between two pixels isn't. */
  const strange = (l: Uint8Array, at: number, other: Uint8Array, w: number, h: number, x: number, y: number) => {
    const [xa, xb, ya, yb] = [Math.max(0, x - 1), Math.min(w - 1, x + 1), Math.max(0, y - 1), Math.min(h - 1, y + 1)];
    for (let c = 0; c < 3; c++) {
      let [lo, hi] = [255, 0];
      for (let q = ya; q <= yb; q++)
        for (let p = xa; p <= xb; p++) {
          const v = other[3 * (q * w + p) + c];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      if (l[at + c] < lo - SEEN || l[at + c] > hi + SEEN) return true;
    }
    return false;
  };
  const dark = (l: Uint8Array, i: number) => Math.min(l[i], l[i + 1], l[i + 2]) < 255 - SEEN;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const [u, v] = [x + ox, y + oy];
      const j = 3 * (y * now.w + x);
      const cell = Math.floor(y / CELL) * nx + Math.floor(x / CELL);
      const newInk = dark(B, j);
      if (u < 0 || v < 0 || u >= old.w || v >= old.h) {
        // Beyond the old page: only what is drawn there counts.
        if (newInk) {
          ink[cell] = 1;
          counts[cell]++;
        }
        continue;
      }
      const i = 3 * (v * old.w + u);
      if (newInk || dark(A, i)) ink[cell] = 1;
      if (off(i, j) <= SEEN) continue;
      if (strange(B, j, A, old.w, old.h, u, v) || strange(A, i, B, now.w, now.h, x, y)) counts[cell]++;
    }
  let [inked, differ] = [0, 0];
  const hit: number[] = [];
  for (let c = 0; c < counts.length; c++) {
    if (ink[c]) inked++;
    if (counts[c] < 2) continue;
    differ++;
    if (!known.on[c]) hit.push(c);
  }
  // Squares with only a small gap between them are one place.
  const REACH = 5;
  const left = new Set(hit);
  const places: BBox[] = [];
  for (const start of hit) {
    if (!left.delete(start)) continue;
    const queue = [start];
    let [a, b, c, d, n] = [Infinity, -Infinity, Infinity, -Infinity, 0];
    while (queue.length) {
      const at = queue.pop()!;
      const [x, y] = [at % nx, Math.floor(at / nx)];
      n += counts[at];
      [a, b, c, d] = [Math.min(a, x), Math.max(b, x), Math.min(c, y), Math.max(d, y)];
      for (let v = Math.max(0, y - REACH); v <= Math.min(ny - 1, y + REACH); v++)
        for (let u = Math.max(0, x - REACH); u <= Math.min(nx - 1, x + REACH); u++) if (left.delete(v * nx + u)) queue.push(v * nx + u);
    }
    if (n >= 5) places.push({ minX: (a * CELL) / k, maxX: ((b + 1) * CELL) / k, minY: (now.h - (d + 1) * CELL) / k, maxY: (now.h - c * CELL) / k });
  }
  return { places, share: inked ? differ / inked : 0 };
}

/** What looks different and isn't among the changes known already. */
export function lookDifferent(old: SoftPage, now: SoftPage, fit: Fit, parts: ChangedPart[], textBox: (t: Drawn["texts"][number]) => BBox): PixelDiff {
  const page = (now.w * now.h) / now.k ** 2;
  const area = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
  const known = new Cells(now);
  // Views that moved are left out here, at the old place and the new one, and looked at by themselves.
  const views = parts.filter((p) => p.kind === "moved" && p.what === "lines" && p.n >= 4);
  const newBox = (p: ChangedPart) => p.now_.lines.reduce((b, l) => l.reduce((c, q) => ({ minX: Math.min(c.minX, q.x), maxX: Math.max(c.maxX, q.x), minY: Math.min(c.minY, q.y), maxY: Math.max(c.maxY, q.y) }), b), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
  const shifted = (b: BBox, by: Vec2) => ({ minX: b.minX - by.x, maxX: b.maxX - by.x, minY: b.minY - by.y, maxY: b.maxY - by.y });
  const mark = (to: Cells, not?: ChangedPart) => {
    for (const p of parts) {
      if (p === not) continue;
      to.drawn(p.old, textBox);
      to.drawn(p.now_, textBox);
      if (p.filled && area(p.box) < 0.25 * page) to.box(p.box);
    }
  };
  mark(known);
  const found: BBox[] = [];
  for (const v of views) {
    const b = newBox(v);
    known.box(b);
    known.box(shifted(b, v.by!));
    const others = new Cells(now);
    mark(others, v);
    found.push(...differing(old, now, fit, others, b, v.by).places);
  }
  const all = differing(old, now, fit, known);
  return { places: [...all.places, ...found], share: all.share };
}
