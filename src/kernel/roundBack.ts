// Union, Subtract and Intersect work on outlines of short straight lines. This puts the arcs back into their result:
// every short line that lies on a chord of an arc of the shapes that went in becomes part of that arc again. So a round
// hole stays round, for the diameter you can dimension and for the CNC machine that cuts it.
import { intersectPrims } from "./intersections";
import { type ArcPrim, type Prim, type PrimContext, bulgeArc, flattenPrim, primPoint, primsOf } from "./prims";
import { groupLoops } from "./regionOps";
import type { Entity, PolylineEntity } from "./types";
import { type Vec2, TAU, dist, normAngle } from "./vec";

/** How far the short lines may be off the curve while a boolean works, mm. */
export const BOOLEAN_TOL = 0.01;
/** How far a corner may lie from the chord it was cut out of. */
const ON = 1e-4;

/** An outline: `bulges[i]` is the edge that starts at point i, as in a polyline. */
export interface RoundRing {
  points: Vec2[];
  bulges?: number[];
}

interface Source {
  arc: ArcPrim;
  /** Angle of one chord. */
  step: number;
  chords: number;
}

/** A full circle as an outline of four quarter arcs, counter-clockwise unless `clockwise`. */
export function circleRing(c: Vec2, r: number, start = 0, clockwise = false): RoundRing {
  const turn = (clockwise ? -1 : 1) * (Math.PI / 2);
  const b = Math.tan(turn / 4);
  return { points: [0, 1, 2, 3].map((i) => ({ x: c.x + r * Math.cos(start + i * turn), y: c.y + r * Math.sin(start + i * turn) })), bulges: [b, b, b, b] };
}

function sourcesOf(shapes: Entity[], ctx: PrimContext | undefined, tol: number): Source[] {
  const out: Source[] = [];
  for (const e of shapes) {
    // A wall is cut by its faces; the arc of a door's swing is not one of them.
    if (e.kind === "wall") continue;
    for (const p of primsOf(e, ctx)) {
      if (p.t !== "arc") continue;
      if (out.some((s) => dist(s.arc.c, p.c) < 1e-9 && Math.abs(s.arc.r - p.r) < 1e-9 && s.arc.start === p.start && s.arc.sweep === p.sweep)) continue;
      const chords = flattenPrim(p, tol).pts.length - 1;
      out.push({ arc: p, step: p.sweep / chords, chords });
    }
  }
  return out;
}

/** Does the edge a→b lie on one chord of this arc? */
function onChord({ arc, step, chords }: Source, a: Vec2, b: Vec2): boolean {
  const { c, r } = arc;
  const m = { x: (a.x + b.x) / 2 - c.x, y: (a.y + b.y) / 2 - c.y };
  const d = Math.hypot(m.x, m.y);
  if (d > r + ON || d < r * Math.cos(step / 2) - ON) return false;
  const u = normAngle(Math.atan2(m.y, m.x) - arc.start);
  if (u > arc.sweep) return false;
  const k = Math.min(chords - 1, Math.floor(u / step));
  const [p, q] = [primPoint(arc, arc.start + k * step), primPoint(arc, arc.start + (k + 1) * step)];
  const len = dist(p, q);
  const off = (v: Vec2) => Math.abs((q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x)) / len;
  const along = (v: Vec2) => ((v.x - p.x) * (q.x - p.x) + (v.y - p.y) * (q.y - p.y)) / len;
  return [a, b].every((v) => off(v) < ON && along(v) > -ON && along(v) < len + ON);
}

function ringBack(ring: Vec2[], sources: Source[]): RoundRing {
  const n = ring.length;
  const same = (a: number, b: number) => a === b || (a >= 0 && b >= 0 && dist(sources[a].arc.c, sources[b].arc.c) < 1e-6 && Math.abs(sources[a].arc.r - sources[b].arc.r) < 1e-6);
  const own = ring.map((p, i) => sources.findIndex((s) => onChord(s, p, ring[(i + 1) % n])));
  if (own.every((s) => s < 0)) return { points: ring };
  const ccw = (i: number) => {
    const { c } = sources[own[i]].arc;
    const [a, b] = [ring[i], ring[(i + 1) % n]];
    return (a.x - c.x) * (b.y - c.y) - (a.y - c.y) * (b.x - c.x) > 0;
  };
  const joins = (i: number, j: number) => own[i] >= 0 && same(own[i], own[j]) && ccw(i) === ccw(j);
  // Edges in runs that are one arc, or one straight line each.
  let first = 0;
  while (first < n && joins((first + n - 1) % n, first)) first++;
  if (first === n) {
    const { c, r } = sources[own[0]].arc;
    return circleRing(c, r, Math.atan2(ring[0].y - c.y, ring[0].x - c.x), !ccw(0));
  }
  const runs: { from: number; edges: number; src: number; ccw: boolean; prim: Prim }[] = [];
  for (let k = 0; k < n; k++) {
    const i = (first + k) % n;
    if (runs.length && joins((i + n - 1) % n, i)) runs[runs.length - 1].edges++;
    else {
      const arc = own[i] >= 0 ? sources[own[i]].arc : null;
      runs.push({ from: i, edges: 1, src: own[i], ccw: arc ? ccw(i) : true, prim: arc ? { ...arc, start: 0, sweep: TAU } : { t: "seg", a: ring[i], b: ring[(i + 1) % n] } });
    }
  }
  // Where an arc meets its neighbour, the short lines crossed a little beside the place where the curves do.
  const corners = runs.map((run, k) => {
    const prev = runs[(k + runs.length - 1) % runs.length];
    const p = ring[run.from];
    const arcs = [run, prev].filter((x) => x.src >= 0);
    if (!arcs.length || same(run.src, prev.src)) return p;
    if (arcs.every(({ src }) => Math.abs(dist(p, sources[src].arc.c) - sources[src].arc.r) < 1e-7)) return p;
    const reach = Math.max(...arcs.map(({ src }) => 2 * sources[src].arc.r * Math.sin(sources[src].step / 2)));
    const hits = intersectPrims(run.prim, prev.prim, { extend: true }).map((h) => h.point);
    const best = hits.sort((a, b) => dist(a, p) - dist(b, p))[0];
    return best && dist(best, p) <= reach ? best : p;
  });
  const points: Vec2[] = [];
  const bulges: number[] = [];
  runs.forEach((run, k) => {
    const [a, b] = [corners[k], corners[(k + 1) % runs.length]];
    if (run.src < 0) {
      points.push(a);
      bulges.push(0);
      return;
    }
    const { c, r } = sources[run.src].arc;
    const [s, e] = [Math.atan2(a.y - c.y, a.x - c.x), Math.atan2(b.y - c.y, b.x - c.x)];
    let sweep = run.ccw ? normAngle(e - s) : normAngle(s - e);
    // One arc all the way round, back to a corner that is only on this ring.
    if (sweep < 1e-9 && run.edges > 1) sweep = TAU;
    // In pieces of at most half a circle, which every program reads well.
    const parts = Math.max(1, Math.ceil(sweep / Math.PI - 1e-9));
    const turn = ((run.ccw ? 1 : -1) * sweep) / parts;
    for (let i = 0; i < parts; i++) {
      points.push(i ? { x: c.x + r * Math.cos(s + i * turn), y: c.y + r * Math.sin(s + i * turn) } : a);
      bulges.push(Math.tan(turn / 4));
    }
  });
  // Two half circles, say: too few corners for an outline with straight sides, so each arc gets one more.
  while (points.length < 3) {
    const i = bulges.findIndex((b) => b !== 0);
    if (i < 0) return { points: ring };
    const [a, b] = [points[i], points[(i + 1) % points.length]];
    const half = Math.atan(bulges[i]) * 2;
    const h = (Math.tan(half / 2) * dist(a, b)) / 2;
    const len = dist(a, b) || 1;
    points.splice(i + 1, 0, { x: (a.x + b.x) / 2 + ((b.y - a.y) / len) * h, y: (a.y + b.y) / 2 - ((b.x - a.x) / len) * h });
    bulges.splice(i, 1, Math.tan(half / 4), Math.tan(half / 4));
  }
  return { points, bulges };
}

/** What a polyline takes from the result of a boolean, for each piece of it. `shapes`: what went in, flattened with `tol`. */
export function roundBack(loops: Vec2[][], shapes: Entity[], ctx?: PrimContext, tol = BOOLEAN_TOL): Pick<PolylineEntity, "points" | "bulges" | "closed" | "holes" | "holeBulges">[] {
  const sources = sourcesOf(shapes, ctx, tol);
  return groupLoops(loops).map(({ outer, holes }) => {
    const o = ringBack(outer, sources);
    const hs = holes.map((h) => ringBack(h, sources));
    return {
      points: o.points,
      ...(o.bulges ? { bulges: o.bulges } : {}),
      closed: true,
      ...(hs.length ? { holes: hs.map((h) => h.points) } : {}),
      ...(hs.some((h) => h.bulges) ? { holeBulges: hs.map((h) => h.bulges ?? []) } : {}),
    };
  });
}

/** The circle an outline of arcs makes, when it is one. */
export function circleOf(points: Vec2[], bulges?: number[]): { c: Vec2; r: number } | null {
  if (points.length < 2 || !bulges || bulges.length < points.length || bulges.some((b) => !b || b > 0 !== bulges[0] > 0)) return null;
  const arcs = points.map((p, i) => bulgeArc(p, points[(i + 1) % points.length], bulges[i]));
  const { c, r } = arcs[0];
  const near = Math.max(1e-6, r * 1e-7);
  if (Math.abs(arcs.reduce((s, a) => s + a.sweep, 0) - TAU) > 1e-5 || arcs.some((a) => dist(a.c, c) > near || Math.abs(a.r - r) > near)) return null;
  return { c, r };
}
