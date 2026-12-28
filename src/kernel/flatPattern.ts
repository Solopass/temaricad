// The flat piece a panel is cut from: its outline with the edges still unfolded, the notches that let them fold, and
// the lines to fold along. Rules from makers' fabrication guides: the corners are taken out, inside corners are cut at
// 45 degrees from a drilled hole, and every fold takes a little off the length. In mm from the lower left corner of the face.
import { type CutFold, firstOf, secondOf } from "./cutFixes";
import type { Panel, PanelLayout } from "./panels";
import { edgeExtra } from "./panels";
import type { Vec2 } from "./vec";

/**
 * The panel as someone sees it who looks at its finished face. A wall is drawn that way; a soffit is drawn as in a mirror
 * on the floor, so its panels are turned over, or every one with a cut-out would come out the wrong way round.
 */
export function fromFace<T extends Pick<Panel, "x" | "width" | "outer" | "holes" | "wrap">>(p: Pick<PanelLayout, "face">, q: T): T {
  if (!p.face) return q;
  const over = (r: Vec2[]) => r.map((v) => ({ x: 2 * q.x + q.width - v.x, y: v.y })).reverse();
  const label = "label" in q ? (q.label as Panel["label"]) : null;
  return { ...q, outer: over(q.outer), holes: q.holes.map(over), ...(q.wrap ? { wrap: { left: q.wrap.right, right: q.wrap.left } } : {}), ...(label ? { label: { ...label, x0: 2 * q.x + q.width - label.x1, x1: 2 * q.x + q.width - label.x0 } } : {}) };
}

/** Composite sheet. The edges at the top and bottom stop this much short, so that those at the sides fit behind them. */
export const SKIN = 4;

/** What the shapes of a flat piece are called, so that what cuts them knows them. */
export const FOLD_LINE_TAG = "fold line";
export const SLIT_TAG = "corner slit";
/** A hole in the inside corner of a folded edge. */
export const RELIEF_TAG = "corner hole";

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
  /** Corners of the face that aren't square: the angle inside, and how far short of the corner both folded edges stop, along their folds. */
  odd: { at: Vec2; angle: number; stop: number }[];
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

export function flatPattern(p: PanelLayout, drawn: Pick<Panel, "x" | "y" | "width" | "outer" | "holes" | "wrap">): FlatPattern {
  const q = fromFace(p, drawn);
  const returns = p.returns ?? [];
  const D = p.fold ?? 0;
  // A corner takes the same off as any other fold; half of it falls on each side of the groove.
  const [left, right] = [q.wrap?.left, q.wrap?.right].map((w) => (w ? w - D : 0));
  const face = (r: Vec2[]) => r.map((v) => ({ x: v.x - q.x + (left && Math.abs(v.x - q.x) < EPS ? -left : right && Math.abs(v.x - q.x - q.width) < EPS ? right : 0), y: v.y - q.y }));
  const corners = [...(left ? [D / 2] : []), ...(right ? [q.width - D / 2] : [])];
  const e = edgeExtra(p);
  return unfold([q.outer, ...q.holes].map(face), { depth: () => e, D, second: () => (returns[1] ? returns[0] - 1.5 * D : Infinity), corners });
}

/**
 * A single panel whose edges fold back, by its outline seen from the face: the outside counter-clockwise, windows
 * clockwise. `fold`: what each side adds to the sheet, as somebody gave it, so the blank is the face and that. `bend`: what
 * one fold takes off, when that is known: half of it lies inside the edge of the face, and so does the groove. An edge in a
 * notch or a window folds like the side it faces, unless `inner` says how deep, and only once. An edge with a second fold
 * goes on behind the face, with its ends cut at a slant so that it doesn't run into the one beside it. `clear`: how far the edges at the top and
 * bottom stop short of the corners.
 */
export function foldedPattern(rings: Vec2[][], fold: CutFold, bend = 0, { inner, clear }: { inner?: number; clear?: number } = {}): FlatPattern {
  const side = (n: Vec2) => (Math.abs(n.x) > Math.abs(n.y) ? (n.x > 0 ? "right" : "left") : n.y > 0 ? "top" : "bottom");
  const twice = (n: Vec2, r: number, i: number) => secondOf(fold, side(n)) > 0 && !isInner(rings, r, i);
  const f = unfold(rings, {
    depth: (n, r, i) => (inner !== undefined && isInner(rings, r, i) ? inner : twice(n, r, i) ? fold[side(n)] : firstOf(fold, side(n))),
    // Between two grooves half of what a fold takes off is gone at both, so they lie as far apart as the first fold adds.
    D: bend, second: (n, r, i) => (twice(n, r, i) ? firstOf(fold, side(n)) - bend / 2 : Infinity), corners: [], ...(clear === undefined ? {} : { clear }),
  });
  const clash = f.clash || meetBehind(rings, fold, bend);
  // Beside a side without a fold, points lie in the middle of a straight cut.
  const straight = (r: Vec2[]) => r.filter((b, i) => {
    const [a, c] = [r[(i + r.length - 1) % r.length], r[(i + 1) % r.length]];
    return Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) > 1e-6 * Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y);
  });
  return { ...f, outer: straight(f.outer), holes: f.holes.map(straight), ...(clash ? { clash: true as const } : {}) };
}
/** Do the parts that lie behind the face after the second fold reach each other, a notch or a window? */
function meetBehind(rings: Vec2[][], fold: CutFold, bend: number): boolean {
  if (!fold.second) return false;
  const [ring] = rings;
  const legs = ring.flatMap((a, i) => {
    if (isInner(rings, 0, i)) return [];
    const b = ring[(i + 1) % ring.length];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    const second = secondOf(fold, Math.abs(u.y) > Math.abs(u.x) ? (u.y > 0 ? "right" : "left") : u.x < 0 ? "top" : "bottom");
    // A fold gives back what it took off, so on the finished panel this part is that much wider.
    return second ? [{ a, u, l, deep: second + bend }] : [];
  });
  /** How far along an edge a point lies, and how far behind it from there. */
  const from = (g: (typeof legs)[number], p: Vec2) => ({ along: (p.x - g.a.x) * g.u.x + (p.y - g.a.y) * g.u.y, in: (p.y - g.a.y) * g.u.x - (p.x - g.a.x) * g.u.y });
  return legs.some((g, m) => {
    // The slanted ends leave out what lies nearer to the end than to the edge.
    if (rings.some((r) => r.some((p, i) => {
      const q = r[(i + 1) % r.length];
      return [0, 0.25, 0.5, 0.75].some((t) => { const s = from(g, { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }); return s.in > EPS && s.in < g.deep - EPS && s.along > s.in + EPS && s.along < g.l - s.in - EPS; });
    }))) return true;
    return legs.slice(m + 1).some((h) => {
      if (g.u.x * h.u.x + g.u.y * h.u.y > -1 + 1e-6) return false;
      const [s, t] = [from(g, h.a), from(g, { x: h.a.x + h.u.x * h.l, y: h.a.y + h.u.y * h.l })];
      return s.in < g.deep + h.deep - EPS && Math.min(s.along, g.l) > Math.max(t.along, 0) + EPS;
    });
  });
}

/** Is this edge one of a window or a notch, and not of the outside of the panel? Edge `i` of ring `r` starts at point `i`. */
export function isInner(rings: Vec2[][], r: number, i: number): boolean {
  if (r) return true;
  const ring = rings[0];
  const n = ring.length;
  const at = (k: number) => ring[(k + n) % n];
  const [a, b] = [at(i), at(i + 1)];
  for (const k of ["x", "y"] as const) {
    const all = ring.map((p) => p[k]);
    if (Math.abs(a[k] - b[k]) < EPS && (Math.abs(a[k] - Math.min(...all)) < EPS || Math.abs(a[k] - Math.max(...all)) < EPS)) return false;
  }
  // A slanted side has only corners that point out; a notch has at least one that points in.
  const inward = (k: number) => (at(k).x - at(k - 1).x) * (at(k + 1).y - at(k).y) - (at(k).y - at(k - 1).y) * (at(k + 1).x - at(k).x) < -EPS;
  return inward(i) || inward(i + 1);
}

interface Unfold {
  /** What an edge adds to the sheet, by the direction it faces, its outline and its number there. */
  depth: (normal: Vec2, ring: number, edge: number) => number;
  /** What a fold takes off. */
  D: number;
  /** Where the second fold of an edge lies, from the edge of the face. Infinity: it folds once. */
  second: (normal: Vec2, ring: number, edge: number) => number;
  /** Folds around corners of the building. */
  corners: number[];
  /** How far short of a corner the edges at the top and bottom stop. Missing: the thickness of the sheet. */
  clear?: number;
}
function unfold(rings: Vec2[][], { depth, D, second, corners, clear = SKIN }: Unfold): FlatPattern {
  const out: Omit<FlatPattern, "outer" | "holes" | "box" | "area"> = { slits: [], reliefs: [], folds: [], cuts: { x: [], y: [] }, odd: [] };
  let clash = false;
  let folded = false;

  const cut = rings.map((ring, r) => {
    const n = ring.length;
    const dirs = ring.map((a, i) => {
      const b = ring[(i + 1) % n];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, l };
    });
    // The piece lies at the left of its outline; its edges fold out to the right.
    const convex = ring.map((_, i) => dirs[(i + n - 1) % n].x * dirs[i].y - dirs[(i + n - 1) % n].y * dirs[i].x > 0);
    // How far along both edges a line lies that runs beside them at a distance of 1: the tangent of half the turn. 1 at a square corner.
    const lean = ring.map((_, i) => {
      const [a, b] = [dirs[(i + n - 1) % n], dirs[i]];
      return Math.abs(a.x * b.y - a.y * b.x) / (1 + a.x * b.x + a.y * b.y);
    });
    /** How deep each edge folds. */
    const deeps = dirs.map((u, i) => depth({ x: u.y, y: -u.x }, r, i));
    const seconds = dirs.map((u, i) => second({ x: u.y, y: -u.x }, r, i));
    folded ||= deeps.some(Boolean);
    const square = (i: number) => Math.abs(lean[i] - 1) < 1e-6;
    ring.forEach((a, i) => {
      const e = deeps[i];
      if (Math.abs(dirs[i].y) < 1e-6) out.cuts.y.push(a.y - dirs[i].x * e);
      else if (Math.abs(dirs[i].x) < 1e-6) out.cuts.x.push(a.x + dirs[i].y * e);
    });
    const slanted = (u: Vec2) => Math.min(Math.abs(u.x), Math.abs(u.y)) > 1e-6;
    ring.forEach((a, i) => {
      if (square(i)) return;
      const turn = (2 * Math.atan(lean[i]) * 180) / Math.PI;
      out.odd.push({ at: a, angle: convex[i] ? 180 - turn : 180 + turn, stop: convex[i] && deeps[i] && deeps[(i + n - 1) % n] ? Math.max(clear, D / 2) * lean[i] : 0 });
    });
    if (!deeps.some(Boolean)) {
      ring.forEach((a, i) => slanted(dirs[i]) && [a, ring[(i + 1) % n]].forEach((q) => (out.cuts.x.push(q.x), out.cuts.y.push(q.y))));
      ring.forEach((v, i) => !convex[i] && out.reliefs.push(v));
      return ring;
    }
    const deep = D / 2;
    return ring.flatMap((a, i) => {
      const u = dirs[i];
      const normal = { x: u.y, y: -u.x };
      const j = (i + 1) % n;
      const b = ring[j];
      const e = deeps[i];
      const again = seconds[i];
      /** Depth of the other edge at a corner of this one. */
      const beside = (v: number) => deeps[v === i ? (i + n - 1) % n : j];
      /** Where the lines beside this edge and the next one, both at depth d, meet. */
      const both = (d: number) => add(b, normal, d, u, (convex[j] ? 1 : -1) * d * lean[j]);
      if (!convex[j]) {
        if (deeps[j] === e && e) {
          out.reliefs.push(both(-deep));
          out.slits.push([both(-deep), both(e)]);
        } else {
          // From the corner to where the outsides of the two folded edges meet; none when neither folds. At another angle that is not worked out.
          const next = { x: dirs[j].y, y: -dirs[j].x };
          const c = add(b, normal, e ? -deep : 0, next, deeps[j] ? -deep : 0);
          out.reliefs.push(c);
          if (e || deeps[j]) out.slits.push([c, add(b, normal, e, next, deeps[j])]);
          if (deeps[j] !== e && !square(j)) clash = true;
        }
      }
      if (!e) return [...(!beside(i) || convex[i] ? [a] : []), ...(beside(j) && convex[j] ? [b] : [])];
      const short = Math.abs(u.x) > 0.5 ? Math.max(clear, deep) : deep;
      /** What the end of a folded edge stops short of its corner, at depth d. */
      const trim = (v: number) => (d: number) => {
        if (!convex[v]) return beside(v) === e ? d * lean[v] : d > 0 ? (d * beside(v)) / e : beside(v) ? d : 0;
        // An edge that doesn't fold needs no room.
        if (!beside(v)) return 0;
        // At other angles both edges stop where their backs would touch.
        return (square(v) ? short : Math.max(clear, deep) * lean[v]) + Math.max(0, d - again) * lean[v];
      };
      // An edge that goes around the corner of the building is two edges, with a 90 degree notch between them.
      const across = Math.abs(u.x) > 0.5 && ring === rings[0] ? corners.map((x) => (x - a.x) * u.x).filter((s) => s > EPS && s < u.l - EPS).sort((s, t) => s - t) : [];
      const stops = [0, ...across, u.l];
      const pts: Vec2[] = [];
      stops.slice(1).forEach((to, m) => {
        const from = stops[m];
        const start = m ? (d: number) => d + deep : trim(i);
        const end = m < stops.length - 2 ? (d: number) => d + deep : trim(j);
        const at = (s: number, d: number) => add(a, u, s, normal, d);
        if (to - from - start(e) - end(e) < 5) clash = true;
        // Not beyond the fold of the next edge: that is where the slit or the notch ends.
        const bend = again < e ? [again] : [];
        for (const d of [-deep, ...bend]) out.folds.push({ a: at(from + start(d), d), b: at(to - end(d), d) });
        // The ends of a slanted edge, which no straight cut gives.
        if (slanted(u)) for (const q of [at(from + start(e), e), at(to - end(e), e)]) (out.cuts.x.push(q.x), out.cuts.y.push(q.y));
        pts.push(...(m || (convex[i] && beside(i)) ? [at(from + start(-deep), -deep), ...bend.map((d) => at(from + start(d), d))] : []), at(from + start(e), e), at(to - end(e), e), ...(m < stops.length - 2 ? [] : convex[j] && beside(j) ? [...bend.map((d) => at(to - end(d), d)), at(to - end(-deep), -deep)] : []));
      });
      if (convex[j] && beside(j) && !square(j)) pts.push(both(-deep));
      return pts;
    });
  });
  // The same point twice, where a notch ends on the fold or two edges meet.
  const clean = cut.map((r) => r.filter((v, i) => Math.hypot(v.x - r[(i + r.length - 1) % r.length].x, v.y - r[(i + r.length - 1) % r.length].y) > EPS));
  const [outer, ...holes] = clean;
  const [y0, y1] = [Math.min(...rings[0].map((v) => v.y)), Math.max(...rings[0].map((v) => v.y))];
  for (const x of corners) out.folds.push({ a: { x, y: y0 + D / 2 }, b: { x, y: y1 - D / 2 }, corner: true });
  if (folded && (crosses(clean) || clean.some((r, i) => Math.sign(areaOf(r)) !== Math.sign(areaOf(rings[i]))))) clash = true;
  return {
    outer, holes, ...out,
    box: { x0: Math.min(...outer.map((v) => v.x)), y0: Math.min(...outer.map((v) => v.y)), x1: Math.max(...outer.map((v) => v.x)), y1: Math.max(...outer.map((v) => v.y)) },
    area: areaOf(outer) + holes.reduce((s, r) => s + areaOf(r), 0),
    ...(clash ? { clash: true as const } : {}),
  };
}
