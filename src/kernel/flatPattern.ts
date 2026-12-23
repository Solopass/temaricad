// The flat piece a panel is cut from: its outline with the edges still unfolded, the notches that let them fold, and
// the lines to fold along. Rules from makers' fabrication guides: the corners are taken out, inside corners are cut at
// 45 degrees from a drilled hole, and every fold takes a little off the length. In mm from the lower left corner of the face.
import type { Panel, PanelLayout } from "./panels";
import { edgeExtra } from "./panels";
import type { Vec2 } from "./vec";

/** Composite sheet. The edges at the top and bottom stop this much short, so that those at the sides fit behind them. */
export const SKIN = 4;

export interface FlatPattern {
  /** What the router cuts: around the outside, and around windows. */
  outer: Vec2[];
  holes: Vec2[][];
  /** Cuts of no width in inside corners, from the drilled hole to the edge. */
  slits: [Vec2, Vec2][];
  /** Middle of the holes drilled in inside corners. */
  reliefs: Vec2[];
  /** Middle of the grooves, all folded back. `corner`: the fold around the corner of the building. */
  folds: { a: Vec2; b: Vec2; corner?: true }[];
  /** Where the straight cuts lie, however short: around the outside and around windows. The notches in the corners are left out. */
  cuts: { x: number[]; y: number[] };
  box: { x0: number; y0: number; x1: number; y1: number };
  /** mm², holes taken off. */
  area: number;
  /** Folded edges would run into each other: a cut-out that is too narrow, or a corner too close to another. */
  clash?: true;
}

const EPS = 1e-6;
const add = (p: Vec2, a: Vec2, s: number, b: Vec2 = { x: 0, y: 0 }, t = 0): Vec2 => ({ x: p.x + a.x * s + b.x * t, y: p.y + a.y * s + b.y * t });
const areaOf = (r: Vec2[]) => r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * p.y, 0) / 2;

/** Do two outlines cross, or one cross itself? Only true crossings count. */
function crosses(rings: Vec2[][]): boolean {
  const segs = rings.flatMap((r, n) => r.map((a, i) => ({ a, b: r[(i + 1) % r.length], n, i, of: r.length })));
  const side = (a: Vec2, b: Vec2, p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  return segs.some((s, m) =>
    segs.slice(m + 1).some((t) => {
      if (s.n === t.n && (Math.abs(s.i - t.i) === 1 || Math.abs(s.i - t.i) === s.of - 1)) return false;
      return side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < -EPS && side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < -EPS;
    }),
  );
}

export function flatPattern(p: PanelLayout, q: Pick<Panel, "x" | "y" | "width" | "outer" | "holes" | "wrap">): FlatPattern {
  const returns = p.returns ?? [];
  const D = p.fold ?? 0;
  const e = edgeExtra(p);
  // A corner takes the same off as any other fold; half of it falls on each side of the groove.
  const [left, right] = [q.wrap?.left, q.wrap?.right].map((w) => (w ? w - D : 0));
  const face = (r: Vec2[]) => r.map((v) => ({ x: v.x - q.x + (left && Math.abs(v.x - q.x) < EPS ? -left : right && Math.abs(v.x - q.x - q.width) < EPS ? right : 0), y: v.y - q.y }));
  const corners = [...(left ? [D / 2] : []), ...(right ? [q.width - D / 2] : [])];
  const rings = [q.outer, ...q.holes].map(face);
  const out: Omit<FlatPattern, "outer" | "holes" | "box" | "area"> = { slits: [], reliefs: [], folds: [], cuts: { x: [], y: [] } };
  let clash = false;

  const cut = rings.map((ring) => {
    const n = ring.length;
    const dirs = ring.map((a, i) => {
      const b = ring[(i + 1) % n];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, l };
    });
    // The piece lies at the left of its outline; its edges fold out to the right.
    const convex = ring.map((_, i) => dirs[(i + n - 1) % n].x * dirs[i].y - dirs[(i + n - 1) % n].y * dirs[i].x > 0);
    ring.forEach((a, i) => (Math.abs(dirs[i].x) > 0.5 ? out.cuts.y.push(a.y - dirs[i].x * e) : out.cuts.x.push(a.x + dirs[i].y * e)));
    if (!e) {
      ring.forEach((v, i) => !convex[i] && out.reliefs.push(v));
      return ring;
    }
    const second = returns[1] ? returns[0] - 1.5 * D : Infinity;
    const deep = D / 2;
    return ring.flatMap((a, i) => {
      const u = dirs[i];
      const normal = { x: u.y, y: -u.x };
      const j = (i + 1) % n;
      const b = ring[j];
      const short = Math.abs(u.x) > 0.5 ? Math.max(SKIN, deep) : deep;
      /** What the end of a folded edge stops short of its corner, at depth d. */
      const trim = (outside: boolean) => (d: number) => (outside ? short + Math.max(0, d - second) : d);
      // An edge that goes around the corner of the building is two edges, with a 90 degree notch between them.
      const across = Math.abs(u.x) > 0.5 && ring === rings[0] ? corners.map((x) => (x - a.x) * u.x).filter((s) => s > EPS && s < u.l - EPS).sort((s, t) => s - t) : [];
      const stops = [0, ...across, u.l];
      const pts: Vec2[] = [];
      stops.slice(1).forEach((to, m) => {
        const from = stops[m];
        const start = m ? (d: number) => d + deep : trim(convex[i]);
        const end = m < stops.length - 2 ? (d: number) => d + deep : trim(convex[j]);
        const at = (s: number, d: number) => add(a, u, s, normal, d);
        if (to - from - start(e) - end(e) < 5) clash = true;
        // Not beyond the fold of the next edge: that is where the slit or the notch ends.
        const bend = second < e ? [second] : [];
        for (const d of [-deep, ...bend]) out.folds.push({ a: at(from + start(d), d), b: at(to - end(d), d) });
        pts.push(...(m || convex[i] ? [at(from + start(-deep), -deep), ...bend.map((d) => at(from + start(d), d))] : []), at(from + start(e), e), at(to - end(e), e), ...(m < stops.length - 2 ? [] : convex[j] ? [...bend.map((d) => at(to - end(d), d)), at(to - end(-deep), -deep)] : []));
      });
      if (!convex[j]) {
        const next = dirs[j];
        const inner = add(b, normal, -deep, { x: next.y, y: -next.x }, -deep);
        out.reliefs.push(inner);
        out.slits.push([inner, add(b, normal, e, { x: next.y, y: -next.x }, e)]);
      }
      return pts;
    });
  });
  // The same point twice, where a notch ends on the fold or two edges meet.
  const clean = cut.map((r) => r.filter((v, i) => Math.hypot(v.x - r[(i + r.length - 1) % r.length].x, v.y - r[(i + r.length - 1) % r.length].y) > EPS));
  const [outer, ...holes] = clean;
  const [y0, y1] = [Math.min(...rings[0].map((v) => v.y)), Math.max(...rings[0].map((v) => v.y))];
  for (const x of corners) out.folds.push({ a: { x, y: y0 + D / 2 }, b: { x, y: y1 - D / 2 }, corner: true });
  if (e && (crosses(clean) || clean.some((r, i) => Math.sign(areaOf(r)) !== Math.sign(areaOf(rings[i]))))) clash = true;
  return {
    outer, holes, ...out,
    box: { x0: Math.min(...outer.map((v) => v.x)), y0: Math.min(...outer.map((v) => v.y)), x1: Math.max(...outer.map((v) => v.x)), y1: Math.max(...outer.map((v) => v.y)) },
    area: areaOf(outer) + holes.reduce((s, r) => s + areaOf(r), 0),
    ...(clash ? { clash: true as const } : {}),
  };
}
