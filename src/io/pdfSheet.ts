// The shapes, circles and texts of a PDF page, for reading panels and holes from it (kernel/readPanels).
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { SheetDot, SheetPage, SheetShape, SheetText } from "../kernel/sheetPage";
import { centerOf } from "../kernel/underlayLines";
import { type Vec2, dist } from "../kernel/vec";
import { type Box, type Matrix, type Ops, type Paint, by, to, walkPage } from "./pdfLines";

/** More than this is a picture made of lines, not a drawing of panels. */
const MOST = 400_000;
/** For cut lists, where a wall can be colored with tens of thousands of small triangles. */
export const EVERY_LINE = 3_000_000;
/** Circles larger than this on paper are no holes; they stay shapes. */
const DOT = 20;

/** The middle and size of a ring of points that stand for a circle. */
function circleOf(pts: Vec2[]): { c: Vec2; r: number } | null {
  if (pts.length < 8) return null;
  const n = pts.length;
  const c = centerOf([pts[0], pts[Math.floor(n / 3)], pts[Math.floor((2 * n) / 3)]]);
  if (!c) return null;
  const r = dist(c, pts[0]);
  if (!(r > 0.05 && r < DOT) || pts.some((p) => Math.abs(dist(c, p) - r) > Math.max(0.12, r * 0.06))) return null;
  // All the way round, not an arc closed by a line.
  const turns = pts.map((p) => Math.atan2(p.y - c.y, p.x - c.x)).sort((a, b) => a - b);
  const gap = Math.max(turns[0] + 2 * Math.PI - turns[n - 1], ...turns.slice(1).map((t, i) => t - turns[i]));
  return gap < 1.2 ? { c, r } : null;
}

export function sheetShapes(ops: { fnArray: ArrayLike<number>; argsArray: ArrayLike<any> }, OPS: Ops, page: number[], w: number, h: number, shows: (group: unknown) => boolean, most = MOST, named?: (group: unknown) => string | undefined, text?: (start: Vec2, layer: string) => void): Pick<SheetPage, "shapes" | "dots" | "pictured" | "pictures" | "more"> {
  const shapes: SheetShape[] = [];
  const dots: SheetDot[] = [];
  let size = 0;
  let pictured = 0;
  const pictures: Vec2[][] = [];

  const add = (raw: Vec2[], ends: boolean, curved: boolean, p: Paint) => {
    const pts = raw.filter((q, i) => !i || dist(q, raw[i - 1]) > 1e-4);
    const back = pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-3;
    if (back) pts.pop();
    if (pts.length < 2) return;
    const closed = ends || back;
    const xs = pts.map((q) => q.x);
    const ys = pts.map((q) => q.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const { clip } = p;
    if (x1 < clip.x0 || x0 > clip.x1 || y1 < clip.y0 || y0 > clip.y1) return;
    const out = x0 < clip.x0 - 0.5 || x1 > clip.x1 + 0.5 || y0 < clip.y0 - 0.5 || y1 > clip.y1 + 0.5;
    const layer = named?.(p.group);
    const look = { fill: p.fill, stroke: p.stroke, ...(layer ? { layer } : {}) };
    const round = closed && !out ? circleOf(pts) : null;
    size += pts.length;
    const edge = p.stroke === null ? 0 : p.width * Math.sqrt(Math.abs(p.m[0] * p.m[3] - p.m[1] * p.m[2]));
    if (round) dots.push({ ...round, ...(edge > 0 ? { edge } : {}), ...look });
    else shapes.push({ pts, closed: closed && pts.length > 2, ...look, ...(edge > 0 ? { width: edge } : {}), ...(p.dashed ? { dashed: true as const } : {}), ...(out ? { cut: true as const } : {}), ...(curved ? { curved: true as const } : {}) });
  };

  const path = (data: ArrayLike<number>, p: Paint) => {
    let row: Vec2[] = [];
    let curved = false;
    const at = (i: number) => to(p.m, data[i], data[i + 1]);
    const end = (closed: boolean) => {
      add(row, closed, curved, p);
      // After closing, a path goes on from where it started.
      row = closed && row.length ? [row[0]] : [];
      curved = false;
    };
    const curve = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => {
      curved = true;
      for (let k = 1; k <= 8; k++) {
        const [t, s] = [k / 8, 1 - k / 8];
        const on = (i: "x" | "y") => s ** 3 * a[i] + 3 * s * s * t * b[i] + 3 * s * t * t * c[i] + t ** 3 * d[i];
        row.push(k === 8 ? d : { x: on("x"), y: on("y") });
      }
    };
    // Filling closes a path by itself.
    const filled = p.closes || (p.fill !== null && p.stroke === null);
    for (let i = 0; i < data.length; ) {
      const op = data[i++];
      if (op === 0) {
        end(filled);
        row = [at(i)];
        i += 2;
      } else if (op === 1) {
        row.push(at(i));
        i += 2;
      } else if (op === 2) {
        curve(row[row.length - 1] ?? at(i), at(i), at(i + 2), at(i + 4));
        i += 6;
      } else if (op === 3) {
        const [a, c, d] = [row[row.length - 1] ?? at(i), at(i), at(i + 2)];
        curve(a, { x: a.x + (2 / 3) * (c.x - a.x), y: a.y + (2 / 3) * (c.y - a.y) }, { x: d.x + (2 / 3) * (c.x - d.x), y: d.y + (2 / 3) * (c.y - d.y) }, d);
        i += 4;
      } else if (op === 4) end(true);
      else break;
    }
    end(filled);
  };
  const picture = (m: Matrix, clip: Box) => {
    // A picture fills the unit square.
    const c = [to(m, 0, 0), to(m, 1, 0), to(m, 1, 1), to(m, 0, 1)];
    const wide = Math.min(clip.x1, Math.max(...c.map((p) => p.x))) - Math.max(clip.x0, Math.min(...c.map((p) => p.x)));
    const high = Math.min(clip.y1, Math.max(...c.map((p) => p.y))) - Math.max(clip.y0, Math.min(...c.map((p) => p.y)));
    if (!(wide > 0 && high > 0)) return;
    pictured += (wide * high) / (w * h);
    pictures.push(c);
  };
  walkPage(ops, OPS, page, w, h, shows, {
    path,
    picture,
    more: () => size < most,
    ...(named && text ? { text: (start: Vec2, group: unknown) => { const name = named(group); if (name) text(start, name); } } : {}),
  });
  return { shapes, dots, pictured: Math.min(1, pictured), ...(pictures.length ? { pictures } : {}), ...(size >= most ? { more: true as const } : {}) };
}

/** Reads a page. Throws when pdf.js can't. */
export async function readSheet(pdf: PDFDocumentProxy, n: number, OPS: Ops, most?: number): Promise<SheetPage> {
  const page = await pdf.getPage(n);
  try {
    const { width, height, transform } = page.getViewport({ scale: 1 });
    const m = by([1, 0, 0, -1, 0, height], transform);
    const [ops, layers] = [await page.getOperatorList({ annotationMode: 0 }), await pdf.getOptionalContentConfig()];
    // A layer's group is named by its own id, or by the first one it depends on.
    const named = (g: unknown) => {
      const { id, ids } = (g ?? {}) as { id?: string; ids?: string[] };
      const key = id ?? ids?.[0];
      return key === undefined ? undefined : layers.getGroup(key)?.name || undefined;
    };
    const starts: { at: Vec2; layer: string }[] = [];
    const drawn = sheetShapes(ops, OPS, m, width, height, (g) => layers.isVisible(g), most, named, (at, layer) => starts.push({ at, layer }));
    return { width, height, ...drawn, texts: await sheetTexts(page, m, width, height, starts) };
  } finally {
    page.cleanup();
  }
}

async function sheetTexts(page: PDFPageProxy, m: Matrix, width: number, height: number, starts: { at: Vec2; layer: string }[]): Promise<SheetText[]> {
  const { items } = await page.getTextContent();
  // pdf.js doesn't say which layer a text is on: the one that was begun at the same place does.
  const key = (p: Vec2, dx = 0, dy = 0) => `${Math.round(p.x) + dx},${Math.round(p.y) + dy}`;
  const begun = new Map(starts.map((s) => [key(s.at), s.layer]));
  const layerAt = (p: Vec2) => {
    for (const dx of [0, -1, 1]) for (const dy of [0, -1, 1]) {
      const found = begun.get(key(p, dx, dy));
      if (found) return found;
    }
    return undefined;
  };
  return items.flatMap((i) => {
    if (!("str" in i) || !i.str.trim()) return [];
    const t = by(m, i.transform);
    const size = Math.hypot(t[2], t[3]);
    const angle = Math.atan2(t[1], t[0]);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    // From the start of the baseline to the middle of the capitals.
    const [along, up] = [i.width / 2, size * 0.36];
    const c = { x: t[4] + cos * along - sin * up, y: t[5] + sin * along + cos * up };
    if (!(size > 0.5) || c.x < 0 || c.y < 0 || c.x > width || c.y > height) return [];
    const layer = begun.size ? layerAt({ x: t[4], y: t[5] }) : undefined;
    return [{ text: i.str, c, w: i.width, h: size, angle, ...(layer ? { layer } : {}) }];
  });
}
