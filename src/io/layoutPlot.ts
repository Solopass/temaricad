// Turn a paper-space layout into a display list in paper millimetres, one sheet.
// Each viewport shows the model at its own scale and clips to its rectangle.
import { movePaint } from "../kernel/materials";
import type { Layout, PaperViewport } from "../kernel/types";
import type { CadDocument } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import type { PrimContext } from "../kernel/prims";
import { LINE_HEIGHT, textLines, textWidth } from "../kernel/textMetrics";
import { hasLayerOverrides, layersForViewport } from "../kernel/viewportLayers";
import { buildDisplayList, type DisplayList, type Mark } from "./plot";
import { withScaleLines } from "../state/scaleLines";
import { layoutPaper, onSheet, paperLayers } from "../state/sheetModel";

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const toPaper = (vp: PaperViewport, p: Vec2): Vec2 => ({
  x: vp.x + vp.w / 2 + (p.x - vp.cx) / vp.scale,
  y: vp.y + vp.h / 2 + (p.y - vp.cy) / vp.scale,
});

/** toPaper as the last two numbers of a transform. */
const shift = (vp: PaperViewport) => {
  const o = toPaper(vp, { x: 0, y: 0 });
  return { e: o.x, f: o.y };
};

function clipSegment(a: Vec2, b: Vec2, r: Rect): [Vec2, Vec2] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [a.x - r.minX, r.maxX - a.x, a.y - r.minY, r.maxY - a.y];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return [
    { x: a.x + t0 * dx, y: a.y + t0 * dy },
    { x: a.x + t1 * dx, y: a.y + t1 * dy },
  ];
}

function clipPolyline(pts: Vec2[], r: Rect): Vec2[][] {
  const out: Vec2[][] = [];
  let cur: Vec2[] | null = null;
  const same = (a: Vec2, b: Vec2) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  for (let i = 1; i < pts.length; i++) {
    const seg = clipSegment(pts[i - 1], pts[i], r);
    if (!seg) {
      if (cur && cur.length > 1) out.push(cur);
      cur = null;
      continue;
    }
    if (!cur || !same(cur[cur.length - 1], seg[0])) {
      if (cur && cur.length > 1) out.push(cur);
      cur = [seg[0]];
    }
    cur.push(seg[1]);
  }
  if (cur && cur.length > 1) out.push(cur);
  return out;
}

function clipPolygon(pts: Vec2[], r: Rect): Vec2[] {
  const hitX = (x: number) => (s: Vec2, e: Vec2) => {
    const t = (x - s.x) / (e.x - s.x || 1e-12);
    return { x, y: s.y + t * (e.y - s.y) };
  };
  const hitY = (y: number) => (s: Vec2, e: Vec2) => {
    const t = (y - s.y) / (e.y - s.y || 1e-12);
    return { x: s.x + t * (e.x - s.x), y };
  };
  const edges: [(p: Vec2) => boolean, (s: Vec2, e: Vec2) => Vec2][] = [
    [(p) => p.x >= r.minX, hitX(r.minX)],
    [(p) => p.x <= r.maxX, hitX(r.maxX)],
    [(p) => p.y >= r.minY, hitY(r.minY)],
    [(p) => p.y <= r.maxY, hitY(r.maxY)],
  ];
  let input = pts;
  for (const [inside, inter] of edges) {
    const next: Vec2[] = [];
    for (let i = 0; i < input.length; i++) {
      const s = input[i];
      const e = input[(i + 1) % input.length];
      const sin = inside(s);
      const ein = inside(e);
      if (sin && ein) next.push(e);
      else if (sin && !ein) next.push(inter(s, e));
      else if (!sin && ein) {
        next.push(inter(s, e));
        next.push(e);
      }
    }
    input = next;
    if (input.length < 3) return [];
  }
  return input;
}

export function viewportMarks(marks: Mark[], vp: PaperViewport): Mark[] {
  const r: Rect = { minX: vp.x, minY: vp.y, maxX: vp.x + vp.w, maxY: vp.y + vp.h };
  const out: Mark[] = [];
  const inside = (p: Vec2) => p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
  for (const m of marks) {
    if (m.t === "stroke") {
      const paper = m.pts.map((p) => toPaper(vp, p));
      if (m.closed && paper.length > 1) paper.push(paper[0]);
      const pieces = clipPolyline(paper, r);
      // An unbroken whole ring stays closed; anything cut becomes open pieces.
      const whole = !!m.closed && pieces.length === 1 && pieces[0].length === paper.length && pieces[0].every((p, i) => Math.abs(p.x - paper[i].x) < 1e-6 && Math.abs(p.y - paper[i].y) < 1e-6);
      for (const pts of pieces) {
        if (whole) out.push({ ...m, pts: pts.slice(0, -1), closed: true });
        else out.push({ ...m, pts, closed: false });
      }
    } else if (m.t === "fill") {
      const rings = m.rings.map((ring) => clipPolygon(ring.map((p) => toPaper(vp, p)), r)).filter((ring) => ring.length >= 3);
      if (rings.length) out.push({ ...m, rings, ...(m.paint ? { paint: movePaint(m.paint, { a: 1 / vp.scale, b: 0, c: 0, d: 1 / vp.scale, ...shift(vp) }) } : {}) });
    } else if (m.t === "image") {
      const rings = m.rings.map((ring) => clipPolygon(ring.map((p) => toPaper(vp, p)), r)).filter((ring) => ring.length >= 3);
      if (rings.length) out.push({ ...m, rings, at: [toPaper(vp, m.at[0]), toPaper(vp, m.at[1]), toPaper(vp, m.at[2])] });
    } else if (m.t === "dot") {
      const p = toPaper(vp, m.p);
      if (inside(p)) out.push({ ...m, p });
    } else {
      const pos = toPaper(vp, m.pos);
      const height = m.height / vp.scale;
      // Keep text whose body reaches into the viewport even when its anchor is outside; the exporters cut it to `clip`.
      // By its own box, not by a circle: long words far away would crash the picture export, which can't cut them to nothing.
      const long = 1.1 * textWidth(m.str, height, m.look) * (m.widthFactor ?? 1) + height;
      const from = m.align === "left" ? -height : m.align === "right" ? height - long : -long / 2;
      const [low, high] = [-textLines(m.str).length * LINE_HEIGHT * height, textLines(m.str).length * LINE_HEIGHT * height + height];
      const [c, s] = [Math.cos(m.angle), Math.sin(m.angle)];
      const box = [[from, low], [from + long, low], [from + long, high], [from, high]].map(([x, y]) => ({ x: pos.x + x * c - y * s, y: pos.y + x * s + y * c }));
      const [xs, ys] = [box.map((q) => q.x), box.map((q) => q.y)];
      if (Math.max(...xs) < r.minX || Math.min(...xs) > r.maxX || Math.max(...ys) < r.minY || Math.min(...ys) > r.maxY) continue;
      out.push({ ...m, pos, height, clip: [vp.x, vp.y, vp.w, vp.h] });
    }
  }
  return out;
}

/** What the shapes on a sheet are built from: the symbols. Walls and scales are the model's. */
export const sheetContext = (ctx: PrimContext): PrimContext => ({ symbols: ctx.symbols });

/**
 * Model geometry mapped into one sheet of paper, clipped to each viewport, and what lies on the sheet itself. `tol` is the curve
 * flattening tolerance in paper mm; each viewport flattens at `tol` × its scale in model mm.
 */
export function layoutDisplayList(doc: CadDocument, ctx: PrimContext, layout: Layout, tol = 0.05): DisplayList {
  const cache = new Map<string, DisplayList>();
  const marks = layout.viewports.flatMap((vp) => {
    const modelTol = Math.max(1e-4, tol * vp.scale);
    // A viewport with layer overrides is drawn from its own layer table; the rest share one pass per scale.
    const overrides = hasLayerOverrides(vp);
    const key = `${overrides ? vp.id : "base"}:${vp.scale}`;
    let own = cache.get(key);
    if (!own) {
      own = buildDisplayList(withScaleLines(overrides ? { ...doc, layers: [...layersForViewport(doc.layers, vp)] } : doc, { scale: vp.scale }), ctx, modelTol);
      cache.set(key, own);
    }
    return viewportMarks(own.marks, vp);
  });
  const sheet = onSheet(layout);
  if (sheet.length) marks.push(...buildDisplayList({ ...doc, entities: sheet, layers: paperLayers(doc.layers) }, sheetContext(ctx), tol).marks);
  const paper = layoutPaper(doc, layout);
  return { marks, bbox: { minX: 0, minY: 0, maxX: paper.w, maxY: paper.h } };
}
