// Smart walls: clean junctions across the whole drawing.
//
//  L corner  – two walls share an endpoint: their faces run to where they meet (mitre), no caps.
//  Y joint   – three or more walls share an endpoint: each face mitres to its angular neighbour.
//  T join    – a wall's end lies inside another wall's band: its faces run to that wall's
//              near face, which gets a gap between them. No cap.
//  X cross   – walls pass through each other: each wall's faces are removed inside the other band.
//  Openings  – faces are removed over [at - w/2, at + w/2] and closed with jamb lines.
//
// Each face is a line a + d·u + n·o (u along the wall, o the face offset). We find each
// face's [u0, u1] from the end conditions, subtract the intervals that lie inside other
// walls' bands, and emit the remaining pieces plus caps and jambs as segments.
import { materialById } from "./materials";
import type { Entity, Id, WallEntity, WallOpening } from "./types";
import type { Transform2D } from "./transform";
import { type Prim, bandOffsets } from "./prims";
import { lineLine } from "./intersections";
import { type Vec2, add, cross, dist, dot, normalize, perp, scale, sub } from "./vec";

const EPS = 1e-6;
/** sin(φ/2) below which an L corner is capped instead of mitred (φ ≈ 29°). The mitre then reaches at most 2× the thickness. */
export const MITRE_LIMIT = 0.25;

interface W {
  e: WallEntity;
  a: Vec2;
  b: Vec2;
  d: Vec2;
  n: Vec2;
  len: number;
  off: [number, number];
}

const prep = (e: WallEntity): W | null => {
  const len = dist(e.a, e.b);
  if (len < EPS) return null;
  const d = normalize(sub(e.b, e.a));
  return { e, a: e.a, b: e.b, d, n: perp(d), len, off: bandOffsets(e.thickness, e.justify) };
};

const facePoint = (w: W, o: number, u: number) => add(add(w.a, scale(w.d, u)), scale(w.n, o));
/** Wall-local coordinates of a point: along (u) and across (o). */
const local = (w: W, p: Vec2) => ({ u: dot(sub(p, w.a), w.d), o: dot(sub(p, w.a), w.n) });

/** u on W's face (offset o) where it meets the line through q with direction dir. */
function faceMeet(w: W, o: number, q: Vec2, dir: Vec2): number | null {
  const hit = lineLine(facePoint(w, o, 0), w.d, q, dir);
  return hit ? hit.t : null;
}

type End = { cap: boolean; u: [number, number]; reach: number };

/** End condition of wall `w` at its start (atB = false) or end (atB = true). */
function endCondition(w: W, atB: boolean, all: W[]): End {
  const P = atB ? w.b : w.a;
  const uEnd = atB ? w.len : 0;
  const plain: End = { cap: true, u: [uEnd, uEnd], reach: uEnd };

  // A T into a wall this end lands on wins over an L with another wall that
  // ends at the same point. Otherwise two stems ending on a bar mitre through it.
  const tee = tJoin(w, atB, all, P, uEnd);
  if (tee) return tee;

  // L corner: exactly one other wall ends here.
  const sharers = all.filter((v) => v !== w && (dist(v.a, P) < EPS || dist(v.b, P) < EPS));
  if (sharers.length === 1) {
    const v = sharers[0];
    const vAtB = dist(v.b, P) < EPS;
    const dW = atB ? scale(w.d, -1) : w.d; // away from the joint
    const dV = vAtB ? scale(v.d, -1) : v.d;
    if (Math.abs(cross(dW, dV)) < 1e-9) return { cap: false, u: [uEnd, uEnd], reach: uEnd }; // collinear: butt joint
    // Very sharp corners would mitre far past the walls: cap them square instead.
    const phi = Math.acos(Math.max(-1, Math.min(1, dot(dW, dV))));
    if (Math.sin(phi / 2) < MITRE_LIMIT) return plain;
    // Side of each face relative to the away direction (left positive).
    const sideW = (o: number) => (atB ? -o : o);
    const sideV = (o: number) => (vAtB ? -o : o);
    const vFaces = [...v.off].sort((x, y) => sideV(x) - sideV(y)); // right → left
    const u: [number, number] = [uEnd, uEnd];
    for (let k = 0; k < 2; k++) {
      const o = w.off[k];
      // W's leftmost face meets V's rightmost and vice versa.
      const isLeft = sideW(o) >= sideW(w.off[1 - k]);
      const ov = isLeft ? vFaces[0] : vFaces[1];
      const t = faceMeet(w, o, facePoint(v, ov, 0), v.d);
      u[k] = t ?? uEnd;
    }
    return { cap: false, u, reach: uEnd };
  }
  // Three or more walls share this endpoint: each face mitres to its angular neighbour
  // (a Y junction). A grazing neighbour is left square so the mitre cannot run away.
  if (sharers.length > 1) return multiMitre(w, atB, sharers, P, uEnd);

  return plain;
}

/** End sits in another wall's band, not at that wall's own ends. */
function tJoin(w: W, atB: boolean, all: W[], P: Vec2, uEnd: number): End | null {
  for (const v of all) {
    if (v === w) continue;
    const { u: uv, o: ov } = local(v, P);
    const [lo, hi] = v.off;
    if (uv <= EPS || uv >= v.len - EPS || ov < lo - EPS || ov > hi + EPS) continue;
    if (Math.abs(cross(w.d, v.d)) < MITRE_LIMIT) continue; // grazing: a face meet would run away
    const far = atB ? w.a : w.b;
    const of = local(v, far).o;
    const near = of >= (lo + hi) / 2 ? hi : lo;
    const u: [number, number] = [uEnd, uEnd];
    const maxReach = Math.max(w.e.thickness, v.e.thickness) * 4;
    const bound = (t: number | null) => (t !== null && Math.abs(t - uEnd) <= maxReach ? t : uEnd);
    for (let k = 0; k < 2; k++) u[k] = bound(faceMeet(w, w.off[k], facePoint(v, near, 0), v.d));
    const reach = bound(faceMeet(w, (w.off[0] + w.off[1]) / 2, facePoint(v, (lo + hi) / 2, 0), v.d));
    return { cap: false, u, reach };
  }
  return null;
}

/** Interval of u on W's face line (offset o) strictly inside V's band [ua, ub] × [lo, hi]. */
function insideBand(w: W, o: number, v: W, ua: number, ub: number): [number, number] | null {
  const p0 = facePoint(w, o, 0);
  // Clip the line p0 + w.d·t against the 4 half-planes of V's band, shrunk by EPS.
  let t0 = -Infinity;
  let t1 = Infinity;
  const clip = (dirComp: number, posComp: number, min: number, max: number) => {
    if (Math.abs(dirComp) < 1e-12) return posComp > min + EPS && posComp < max - EPS;
    let a = (min - posComp) / dirComp;
    let b = (max - posComp) / dirComp;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    return true;
  };
  const lp = local(v, p0);
  if (!clip(dot(w.d, v.d), lp.u, ua, ub)) return null;
  if (!clip(dot(w.d, v.n), lp.o, v.off[0], v.off[1])) return null;
  return t1 > t0 ? [t0, t1] : null;
}

function subtract(ranges: [number, number][], cut: [number, number]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of ranges) {
    if (cut[1] <= a || cut[0] >= b) out.push([a, b]);
    else {
      if (cut[0] > a) out.push([a, cut[0]]);
      if (cut[1] < b) out.push([cut[1], b]);
    }
  }
  return out.filter(([a, b]) => b - a > EPS);
}

export interface WallSolve {
  prims: Prim[];
  /** Solid parts of the wall as closed outlines (openings left out), for fills. */
  fill: Vec2[][];
  /** Symbol frame per opening: x along the wall (hinge side flips it), y across (swing side flips it). */
  frames: { opening: WallOpening; T: Transform2D }[];
}

/** Solve every wall. */
export function solveWalls(walls: WallEntity[]): Map<Id, WallSolve> {
  const ws = walls.map(prep).filter((w): w is W => !!w);
  const ends = new Map<W, [End, End]>();
  for (const w of ws) ends.set(w, [endCondition(w, false, ws), endCondition(w, true, ws)]);
  const out = new Map<Id, WallSolve>();

  for (const w of ws) {
    const [s, e] = ends.get(w)!;
    const prims: Prim[] = [];
    for (let k = 0; k < 2; k++) {
      const o = w.off[k];
      // A face whose corners cross (very short wall between two mitres) has nothing to draw.
      let ranges: [number, number][] = e.u[k] - s.u[k] > EPS ? [[s.u[k], e.u[k]]] : [];
      for (const v of ws) {
        if (v === w) continue;
        const [vs, ve] = ends.get(v)!;
        const cut = insideBand(w, o, v, Math.min(vs.reach, 0), Math.max(ve.reach, v.len));
        if (cut) ranges = subtract(ranges, cut);
      }
      for (const op of w.e.openings ?? []) ranges = subtract(ranges, [op.at - op.width / 2, op.at + op.width / 2]);
      for (const [a, b] of ranges) prims.push({ t: "seg", a: facePoint(w, o, a), b: facePoint(w, o, b) });
    }
    if (s.cap) prims.push({ t: "seg", a: facePoint(w, w.off[0], 0), b: facePoint(w, w.off[1], 0) });
    if (e.cap) prims.push({ t: "seg", a: facePoint(w, w.off[0], w.len), b: facePoint(w, w.off[1], w.len) });
    for (const op of w.e.openings ?? [])
      for (const u of [op.at - op.width / 2, op.at + op.width / 2])
        if (u > 0 && u < w.len) prims.push({ t: "seg", a: facePoint(w, w.off[0], u), b: facePoint(w, w.off[1], u) });
    const fill = fillOutlines(w, s, e);
    // Assembly: a line between each pair of layers, along every solid piece.
    for (const f of layerFractions(w.e).slice(1, -1))
      for (const q of fill) {
        if (q.length !== 4) continue;
        const a = lerp(q[0], q[3], f);
        const b = lerp(q[1], q[2], f);
        if (dist(a, b) > EPS) prims.push({ t: "seg", a, b });
      }
    out.set(w.e.id, { prims, fill, frames: openingFrames(w) });
  }
  return out;
}

/** The band between the (mitred) faces, cut into pieces at openings. */
function fillOutlines(w: W, s: End, e: End): Vec2[][] {
  const gaps = (w.e.openings ?? []).map((o) => [o.at - o.width / 2, o.at + o.width / 2] as [number, number]).sort((x, y) => x[0] - y[0]);
  const bounds: [number, number][] = [];
  let from = -Infinity;
  for (const [g0, g1] of gaps) {
    if (g0 > from) bounds.push([from, g0]);
    from = Math.max(from, g1);
  }
  bounds.push([from, Infinity]);
  const out: Vec2[][] = [];
  for (const [lo, hi] of bounds) {
    let r0: [number, number] = [Math.max(s.u[0], lo), Math.min(e.u[0], hi)];
    let r1: [number, number] = [Math.max(s.u[1], lo), Math.min(e.u[1], hi)];
    const ok0 = r0[1] - r0[0] > EPS;
    const ok1 = r1[1] - r1[0] > EPS;
    if (!ok0 && !ok1) continue;
    // One face has no length here (a mitre ends inside this piece): pinch it to a point
    // so the outline stays a simple shape instead of crossing itself.
    if (!ok0) r0 = [clamp(r0[1], r1[0], r1[1]), clamp(r0[1], r1[0], r1[1])];
    if (!ok1) r1 = [clamp(r1[1], r0[0], r0[1]), clamp(r1[1], r0[0], r0[1])];
    out.push([facePoint(w, w.off[0], r0[0]), facePoint(w, w.off[0], r0[1]), facePoint(w, w.off[1], r1[1]), facePoint(w, w.off[1], r1[0])]);
  }
  return out;
}

function openingFrames(w: W): { opening: WallOpening; T: Transform2D }[] {
  const mid = (w.off[0] + w.off[1]) / 2;
  return (w.e.openings ?? [])
    .filter((o) => o.symbolId)
    .map((o) => {
      const c = facePoint(w, mid, o.at);
      const x = o.hingeFlip ? scale(w.d, -1) : w.d;
      const y = o.swingFlip ? scale(w.n, -1) : w.n;
      return { opening: o, T: { a: x.x, b: x.y, c: y.x, d: y.y, e: c.x, f: c.y } };
    });
}

/** Mitre every face of `w` to the wall that sits on that side of the joint. */
function multiMitre(w: W, atB: boolean, sharers: W[], P: Vec2, uEnd: number): End {
  const info = [w, ...sharers].map((v) => {
    const vAtB = v === w ? atB : dist(v.b, P) < EPS;
    const away = vAtB ? scale(v.d, -1) : v.d;
    return { v, vAtB, away, ang: Math.atan2(away.y, away.x) };
  });
  info.sort((a, b) => a.ang - b.ang);
  const i = info.findIndex((x) => x.v === w);
  const left = info[(i + 1) % info.length];
  const right = info[(i - 1 + info.length) % info.length];
  const sideOf = (vAtB: boolean, o: number) => (vAtB ? -o : o);
  const u: [number, number] = [uEnd, uEnd];
  for (let k = 0; k < 2; k++) {
    const o = w.off[k];
    const isLeft = sideOf(atB, o) >= sideOf(atB, w.off[1 - k]);
    const n = isLeft ? left : right;
    const nSide = (o2: number) => sideOf(n.vAtB, o2);
    const nFaces = [...n.v.off].sort((a, b) => nSide(a) - nSide(b));
    const ov = isLeft ? nFaces[0] : nFaces[nFaces.length - 1];
    const t = faceMeet(w, o, facePoint(n.v, ov, 0), n.v.d);
    if (t === null) continue;
    const reach = Math.abs(t - uEnd);
    const maxReach = Math.max(w.e.thickness, n.v.e.thickness) * 4;
    if (reach <= maxReach) u[k] = t;
  }
  return { cap: false, u, reach: uEnd };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Centre for a new opening of `width` near distance `along` on the wall: kept clear of
 * the wall ends by half the thickness (so it never runs into a corner joint) and of
 * other openings. Null if it does not fit.
 */
export function fitOpening(w: WallEntity, along: number, width: number): number | null {
  const len = dist(w.a, w.b);
  const lo = width / 2 + w.thickness / 2;
  const hi = len - width / 2 - w.thickness / 2;
  if (hi < lo) return null;
  const at = clamp(along, lo, hi);
  const clash = (w.openings ?? []).some((o) => Math.abs(o.at - at) < (o.width + width) / 2 - 1e-9);
  return clash ? null : at;
}

/** Distance along a wall to the point nearest `p`, clamped to the wall. */
export function wallParam(w: WallEntity, p: Vec2): number {
  const len = dist(w.a, w.b);
  if (len === 0) return 0;
  return Math.max(0, Math.min(len, dot(sub(p, w.a), normalize(sub(w.b, w.a)))));
}

/**
 * Openings after a wall end moves: each keeps its position in the world (projected
 * onto the new wall line); ones that no longer fit are dropped.
 */
export function reseatOpenings(before: WallEntity, after: WallEntity) {
  if (!before.openings?.length) return before.openings;
  const len0 = dist(before.a, before.b);
  const len1 = dist(after.a, after.b);
  if (len0 === 0 || len1 === 0) return [];
  const d0 = scale(sub(before.b, before.a), 1 / len0);
  const d1 = scale(sub(after.b, after.a), 1 / len1);
  return before.openings
    .map((o) => ({ ...o, at: dot(sub(add(before.a, scale(d0, o.at)), after.a), d1) }))
    .filter((o) => o.at - o.width / 2 >= 0 && o.at + o.width / 2 <= len1);
}

/**
 * Pull the end of `stem` nearest the crossing onto `bar`'s centre line, so a near-miss
 * becomes a T the solver can clean. Null when the lines miss the bar or already cross it.
 */
export function extendToBar(stem: WallEntity, bar: WallEntity): WallEntity | null {
  const dS = sub(stem.b, stem.a);
  const dB = sub(bar.b, bar.a);
  const hit = lineLine(stem.a, dS, bar.a, dB);
  if (!hit || hit.u < -0.02 || hit.u > 1.02) return null;
  const len = dist(stem.a, stem.b);
  if (len < EPS) return null;
  // Null when nothing would move (already on the bar) or the wall would collapse to zero length.
  const moveEnd = (end: "a" | "b"): WallEntity | null => {
    const moving = stem[end];
    const fixed = end === "a" ? stem.b : stem.a;
    if (dist(hit.point, moving) < EPS || dist(hit.point, fixed) <= EPS) return null;
    const next = { ...stem, [end]: hit.point };
    return stem.openings?.length ? { ...next, openings: reseatOpenings(stem, next) } : next;
  };
  if (hit.t > 1.02) return moveEnd("b");
  if (hit.t < -0.02) return moveEnd("a");
  const gap = Math.min(hit.t, 1 - hit.t) * len;
  if (gap > Math.max(stem.thickness, bar.thickness)) return null;
  return moveEnd(hit.t < 0.5 ? "a" : "b");
}

/**
 * Cut a doorway-sized break in `target` where `cutter` crosses it. The opening stays
 * if the cutter is later deleted (an X-join gap would not).
 */
export function breakForCrossing(target: WallEntity, cutter: WallEntity): WallEntity | null {
  const dT = sub(target.b, target.a);
  const dC = sub(cutter.b, cutter.a);
  const hit = lineLine(target.a, dT, cutter.a, dC);
  if (!hit) return null;
  const len = dist(target.a, target.b);
  const along = hit.t * len;
  const onCutter = hit.u >= -0.02 && hit.u <= 1.02;
  const onTarget = along > cutter.thickness && along < len - cutter.thickness;
  if (!onCutter || !onTarget) return null;
  const width = Math.max(cutter.thickness, 1);
  if ((target.openings ?? []).some((o) => Math.abs(o.at - along) < (o.width + width) / 2)) return target;
  // An opening moved by its grip keeps its id, so the one for this spot may already be taken.
  const used = new Set((target.openings ?? []).map((o) => o.id));
  const base = `op${Math.abs(Math.round(along * 1000)).toString(36)}`;
  let id = base;
  for (let k = 2; used.has(id); k++) id = `${base}_${k}`;
  return { ...target, openings: [...(target.openings ?? []), { id, at: along, width }] };
}

const lerp = (p: Vec2, q: Vec2, t: number): Vec2 => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });

/** Cumulative layer boundaries as fractions of the wall's thickness (0 … 1), or [] with no assembly. */
export function layerFractions(e: WallEntity): number[] {
  const layers = e.assembly?.layers;
  if (!layers?.length) return [];
  const total = layers.reduce((s, l) => s + l.thickness, 0);
  if (!(total > 0)) return [];
  const out = [0];
  let acc = 0;
  for (const l of layers) {
    acc += l.thickness;
    out.push(Math.min(1, acc / total));
  }
  out[out.length - 1] = 1;
  return out;
}


const layerFillCache = new WeakMap<Vec2[][], Entity[]>();

/**
 * The filled bands of a wall's assembly as closed polygons (one per layer with a fill, per solid
 * piece of the wall), cached against the solved outline so hatching is not recomputed every frame.
 */
export function wallLayerFills(e: WallEntity, outline: Vec2[][] | null): Entity[] {
  const fr = layerFractions(e);
  if (!outline || fr.length < 2) return [];
  const hit = layerFillCache.get(outline);
  if (hit) return hit;
  const out: Entity[] = [];
  e.assembly!.layers.forEach((l, k) => {
    if (!l.fill) return;
    outline.forEach((q, qi) => {
      if (q.length !== 4) return;
      const ring = [lerp(q[0], q[3], fr[k]), lerp(q[1], q[2], fr[k]), lerp(q[1], q[2], fr[k + 1]), lerp(q[0], q[3], fr[k + 1])];
      out.push({ id: `${e.id}#${k}.${qi}`, layerId: e.layerId, kind: "polygon", points: ring, style: { fill: l.fill, ...(materialById(l.fill) ? { fillAngle: (Math.atan2(e.b.y - e.a.y, e.b.x - e.a.x) * 180) / Math.PI } : {}), ...(e.style?.color ? { color: e.style.color } : {}) } });
    });
  });
  layerFillCache.set(outline, out);
  return out;
}
