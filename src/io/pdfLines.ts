// The lines and arcs that a PDF page draws, read from what pdf.js would paint. Text, pictures and hatch patterns are left out.
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { MAX_LINES, type PageLine, centerOf } from "../kernel/underlayLines";
import { type Vec2, TAU, cross, dist, dot, sub } from "../kernel/vec";

export type Matrix = [number, number, number, number, number, number];
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** The operations of pdf.js that matter here, by name. */
export type Ops = Record<string, number>;

export const by = (m: Matrix, n: ArrayLike<number>): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
export const to = (m: Matrix, x: number, y: number): Vec2 => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

/** The part of a line inside a box. Null when there is none. */
function cut(a: Vec2, b: Vec2, c: Box): [Vec2, Vec2] | null {
  let [t0, t1] = [0, 1];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  for (const [d, q] of [[-dx, a.x - c.x0], [dx, c.x1 - a.x], [-dy, a.y - c.y0], [dy, c.y1 - a.y]]) {
    if (d === 0) {
      if (q < 0) return null;
    } else if (d < 0) t0 = Math.max(t0, q / d);
    else t1 = Math.min(t1, q / d);
  }
  if (t0 > t1) return null;
  const at = (t: number, end: Vec2): Vec2 => (t === 0 || t === 1 ? end : { x: a.x + dx * t, y: a.y + dy * t });
  return [at(t0, a), at(t1, b)];
}

/** Where the arc ends that starts at point `i` of a row of short lines, or 0 when there is none: 6 pieces or more, all as long and turning as much. */
export function arcEnd(pts: Vec2[], i: number): number {
  const turn = (k: number) => {
    const [a, b] = [sub(pts[k], pts[k - 1]), sub(pts[k + 1], pts[k])];
    return Math.atan2(cross(a, b), dot(a, b));
  };
  if (i + 6 >= pts.length) return 0;
  const [long, first] = [dist(pts[i], pts[i + 1]), turn(i + 1)];
  if (Math.abs(first) < 0.004 || Math.abs(first) > 0.7) return 0;
  let j = i + 1;
  let all = 0;
  while (j + 1 < pts.length && Math.abs(turn(j) / first - 1) < 0.25 && Math.abs(dist(pts[j], pts[j + 1]) / long - 1) < 0.1 && all < TAU) all += Math.abs(turn(j++));
  if (j - i < 6) return 0;
  const third = Math.floor((j - i) / 3);
  const c = centerOf([pts[i], pts[i + third], pts[i + 2 * third]]);
  if (!c) return 0;
  const r = dist(c, pts[i]);
  for (let k = i; k <= j; k++) if (Math.abs(dist(c, pts[k]) - r) > Math.max(0.1, r * 2e-3)) return 0;
  return j;
}

/** How a path is painted, and what may be seen of it. */
export interface Paint {
  m: Matrix;
  clip: Box;
  closes: boolean;
  /** The colors, null where it isn't filled or has no line. */
  fill: string | null;
  stroke: string | null;
  /** Width of the line in PDF units, before `m`. */
  width: number;
  dashed: boolean;
  /** The innermost layer it is in, as pdf.js tells it. */
  group?: unknown;
}

/** Goes through everything a page paints. `page` turns PDF units into those of the result, which is `w` by `h`. `shows` says if a layer is on. */
export function walkPage(
  ops: { fnArray: ArrayLike<number>; argsArray: ArrayLike<any> },
  OPS: Ops,
  page: number[],
  w: number,
  h: number,
  shows: (group: unknown) => boolean,
  on: { path?: (data: ArrayLike<number>, paint: Paint) => void; picture?: (m: Matrix, clip: Box) => void; more?: () => boolean; text?: (start: Vec2, group: unknown) => void },
): void {
  let m = page as Matrix;
  let clip: Box = { x0: 0, y0: 0, x1: w, y1: h };
  let look = { fill: "#000000", stroke: "#000000", width: 1, dashed: false };
  const saved: { m: Matrix; clip: Box; look: typeof look }[] = [];
  const marks: boolean[] = [];
  const groups: unknown[] = [];
  const layer = () => {
    for (let i = groups.length - 1; i >= 0; i--) if (groups[i] !== undefined) return groups[i];
    return undefined;
  };
  let clips = false;
  // Where the next letters start, told only right after they were placed.
  let line: Matrix = [1, 0, 0, 1, 0, 0];
  let leading = 0;
  let placed = false;
  const move = (x: number, y: number) => {
    line = by(line, [1, 0, 0, 1, x, y]);
    placed = true;
  };
  const named = (...names: string[]) => new Set(names.map((n) => OPS[n]).filter((n) => n !== undefined));
  const strokes = named("stroke", "closeStroke", "fillStroke", "eoFillStroke", "closeFillStroke", "closeEOFillStroke");
  const fills = named("fill", "eoFill", "fillStroke", "eoFillStroke", "closeFillStroke", "closeEOFillStroke");
  const closes = named("closeStroke", "closeFillStroke", "closeEOFillStroke");
  const pictures = named("paintImageXObject", "paintInlineImageXObject", "paintImageMaskXObject", "paintJpegXObject");
  // Hatch patterns and shadings have no color of their own.
  const color = (args: any): string => (typeof args?.[0] === "string" && /^#[0-9a-f]{6}$/i.test(args[0]) ? args[0].toLowerCase() : "pattern");
  const clipTo = (n: Matrix, [x0, y0, x1, y1]: ArrayLike<number> & Iterable<number>) => {
    const c = [to(n, x0, y0), to(n, x1, y0), to(n, x1, y1), to(n, x0, y1)];
    const [xs, ys] = [c.map((p) => p.x), c.map((p) => p.y)];
    clip = { x0: Math.max(clip.x0, Math.min(...xs)), y0: Math.max(clip.y0, Math.min(...ys)), x1: Math.min(clip.x1, Math.max(...xs)), y1: Math.min(clip.y1, Math.max(...ys)) };
  };
  const save = () => void saved.push({ m, clip, look });

  for (let i = 0; i < ops.fnArray.length && (!on.more || on.more()); i++) {
    const [fn, args] = [ops.fnArray[i], ops.argsArray[i]];
    if (on.text) {
      if (fn === OPS.beginText) [line, placed] = [[1, 0, 0, 1, 0, 0], true];
      else if (fn === OPS.setTextMatrix) [line, placed] = [Array.from(args[0] as ArrayLike<number>) as Matrix, true];
      else if (fn === OPS.moveText) move(args[0], args[1]);
      else if (fn === OPS.setLeadingMoveText) [leading] = [-args[1], move(args[0], args[1])];
      else if (fn === OPS.setLeading) leading = args[0];
      else if (fn === OPS.nextLine) move(0, -leading);
      else if (fn === OPS.showText || fn === OPS.showSpacedText) {
        if (placed) on.text(to(by(m, line), 0, 0), layer());
        placed = false;
      }
    }
    if (fn === OPS.beginMarkedContentProps) {
      marks.push(args[0] !== "OC" || shows(args[1]));
      groups.push(args[0] === "OC" ? args[1] : undefined);
    } else if (fn === OPS.beginMarkedContent) {
      marks.push(true);
      groups.push(undefined);
    } else if (fn === OPS.endMarkedContent) {
      marks.pop();
      groups.pop();
    } else if (fn === OPS.save) save();
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd || fn === OPS.endGroup) ({ m, clip, look } = saved.pop() ?? { m, clip, look });
    else if (fn === OPS.transform) m = by(m, args);
    else if (fn === OPS.setLineWidth) look = { ...look, width: Number(args[0]) || 0 };
    else if (fn === OPS.setDash) look = { ...look, dashed: !!args[0]?.length && Array.from(args[0] as ArrayLike<number>).some((v) => v > 0) };
    else if (fn === OPS.setGState) {
      for (const [key, v] of args?.[0] ?? []) {
        if (key === "LW") look = { ...look, width: Number(v) || 0 };
        else if (key === "D") look = { ...look, dashed: !!v?.[0]?.length };
      }
    } else if (fn === OPS.setFillRGBColor || fn === OPS.setFillColorN) look = { ...look, fill: color(args) };
    else if (fn === OPS.setStrokeRGBColor || fn === OPS.setStrokeColorN) look = { ...look, stroke: color(args) };
    else if (fn === OPS.beginGroup) {
      // The form that follows brings the same matrix.
      save();
      if (args[0]?.bbox) clipTo(args[0].matrix ? by(m, args[0].matrix) : m, args[0].bbox);
    } else if (fn === OPS.paintFormXObjectBegin) {
      save();
      if (args?.[0]) m = by(m, args[0]);
      if (args?.[1]) clipTo(m, args[1]);
    } else if (fn === OPS.clip || fn === OPS.eoClip) clips = true;
    else if (fn === OPS.constructPath) {
      const [paint, data, box] = args;
      const [fill, stroke] = [fills.has(paint) ? look.fill : null, strokes.has(paint) ? look.stroke : null];
      if (data?.[0]?.length && marks.every(Boolean) && (fill || stroke)) on.path?.(data[0], { m, clip, closes: closes.has(paint), fill, stroke, width: look.width, dashed: look.dashed, group: layer() });
      if (clips && box) clipTo(m, box);
      clips = false;
    } else if (pictures.has(fn) && marks.every(Boolean)) on.picture?.(m, clip);
  }
}

/** `page` turns PDF units into pixels of the picture, which is `w` by `h`. `shows` says if a layer is on. */
export function linesOf(ops: { fnArray: ArrayLike<number>; argsArray: ArrayLike<any> }, OPS: Ops, page: number[], w: number, h: number, shows: (group: unknown) => boolean): PageLine[] {
  const out: PageLine[] = [];
  const seen = new Set<string>();
  /** Shorter ones are dots and the strokes of letters. */
  const SHORT = 1.5;
  let m = page as Matrix;
  let clip: Box = { x0: 0, y0: 0, x1: w, y1: h };

  const add = (pts: Vec2[], soft?: true) => {
    const flat = pts.map((p) => `${Math.round(p.x * 8)},${Math.round(p.y * 8)}`);
    // The same line is often drawn twice, by neighbours that share an edge.
    const key = (flat[0] < flat[flat.length - 1] ? flat : flat.reverse()).join(" ");
    if (seen.has(key)) return;
    seen.add(key);
    out.push(soft ? { pts, soft } : { pts });
  };
  const line = (a: Vec2, b: Vec2, soft?: true) => {
    if (!soft && dist(a, b) < SHORT) return;
    const part = cut(a, b, clip);
    if (part && dist(...part) > 1e-6) add(part, soft);
  };
  const inside = (p: Vec2) => p.x >= clip.x0 && p.x <= clip.x1 && p.y >= clip.y0 && p.y <= clip.y1;
  const curve = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => {
    const at = (t: number): Vec2 => {
      const [s, k] = [1 - t, (i: "x" | "y") => (1 - t) ** 3 * a[i] + 3 * (1 - t) ** 2 * t * b[i] + 3 * (1 - t) * t * t * c[i] + t ** 3 * d[i]];
      return s === 0 ? d : { x: k("x"), y: k("y") };
    };
    const pts = [a, at(0.5), d];
    const o = centerOf(pts);
    const r = o ? dist(o, a) : 0;
    if (r < 1 && dist(a, d) < SHORT) return;
    // PDFs have no arcs: a curve that keeps its distance from one point was one.
    if (o && r < 50_000 && [0.15, 0.3, 0.7, 0.85].every((t) => Math.abs(dist(o, at(t)) - r) < Math.max(0.05, r * 1e-3)) && pts.every(inside)) return add(pts);
    let last = a;
    for (let i = 1; i <= 8; i++) {
      const next = at(i / 8);
      line(last, next, true);
      last = next;
    }
  };

  /** Straight pieces in a row. Many programs write circles and arcs as short lines: those become arcs again. */
  const run = (pts: Vec2[]) => {
    for (let i = 0; i + 1 < pts.length; ) {
      const j = arcEnd(pts, i);
      if (j) {
        // A whole circle has no three points as start, middle and end, so arcs come in halves.
        const mid = (i + j) >> 1;
        for (const [a, b] of [[i, mid], [mid, j]]) {
          const part = [pts[a], pts[(a + b) >> 1], pts[b]];
          if (part.every(inside)) add(part);
          else for (let k = a; k < b; k++) line(pts[k], pts[k + 1], true);
        }
        i = j;
      } else {
        line(pts[i], pts[i + 1]);
        i++;
      }
    }
  };

  const draw = (data: ArrayLike<number>, close: boolean) => {
    let [start, at] = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
    let row: Vec2[] = [];
    const go = (q: Vec2) => {
      if (!row.length) row = [at];
      if (dist(q, row[row.length - 1]) > 1e-6) row.push(q);
      at = q;
    };
    const end = () => {
      run(row);
      row = [];
    };
    const p = (i: number) => to(m, data[i], data[i + 1]);
    for (let i = 0; i < data.length && out.length < MAX_LINES; ) {
      const op = data[i++];
      if (op === 0) {
        if (close) go(start);
        end();
        start = at = p(i);
        i += 2;
      } else if (op === 1) {
        go(p(i));
        i += 2;
      } else if (op === 2) {
        end();
        curve(at, p(i), p(i + 2), p(i + 4));
        at = p(i + 4);
        i += 6;
      } else if (op === 3) {
        end();
        const [c, d] = [p(i), p(i + 2)];
        curve(at, { x: at.x + (2 / 3) * (c.x - at.x), y: at.y + (2 / 3) * (c.y - at.y) }, { x: d.x + (2 / 3) * (c.x - d.x), y: d.y + (2 / 3) * (c.y - d.y) }, d);
        at = d;
        i += 4;
      } else if (op === 4) {
        go(start);
        end();
      } else break;
    }
    if (close) go(start);
    end();
  };
  walkPage(ops, OPS, page, w, h, shows, {
    path: (data, paint) => {
      ({ m, clip } = paint);
      draw(data, paint.closes);
    },
    more: () => out.length < MAX_LINES,
  });
  return out;
}

/** Lines of a page. A page that can't be read this way can still be traced by eye. */
export async function pageLines(pdf: PDFDocumentProxy, page: PDFPageProxy, OPS: Ops, k: number, w: number, h: number): Promise<PageLine[]> {
  try {
    const [ops, layers] = [await page.getOperatorList({ annotationMode: 0 }), await pdf.getOptionalContentConfig()];
    return linesOf(ops, OPS, page.getViewport({ scale: k }).transform, w, h, (g) => layers.isVisible(g));
  } catch {
    return [];
  }
}
