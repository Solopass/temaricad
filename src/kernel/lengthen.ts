// Lengthen a line, arc, open polyline end, or open spline from the end nearest the pick.
import type { ArcEntity, LineEntity, PolylineEntity, SplineEntity } from "./types";
import { bulgeArc, splinePrim } from "./prims";
import type { Vec2 } from "./vec";
import { add, dist, normAngle, scale, sub } from "./vec";

export type LengthenMode = "delta" | "percent" | "total" | "dynamic";

function setLineEnd(e: LineEntity, which: "a" | "b", nextLen: number): LineEntity | null {
  const len = dist(e.a, e.b);
  if (len < 1e-9 || !Number.isFinite(nextLen) || nextLen < 1e-6) return null;
  const fixed = which === "a" ? e.b : e.a;
  const moving = which === "a" ? e.a : e.b;
  const dir = scale(sub(moving, fixed), 1 / len);
  const p = add(fixed, scale(dir, nextLen));
  return which === "a" ? { ...e, a: p } : { ...e, b: p };
}

/** `value` is millimetres (delta, total), a percent, or ignored for dynamic (the cursor is `at`). */
export function lengthenLine(e: LineEntity, which: "a" | "b", mode: LengthenMode, value: number, at = { x: 0, y: 0 }): LineEntity | null {
  const len = dist(e.a, e.b);
  if (len < 1e-9) return null;
  if (mode === "dynamic") {
    const fixed = which === "a" ? e.b : e.a;
    const dir = scale(sub(which === "a" ? e.a : e.b, fixed), 1 / len);
    const t = Math.max(1e-6, (at.x - fixed.x) * dir.x + (at.y - fixed.y) * dir.y);
    return setLineEnd(e, which, t);
  }
  const next = mode === "delta" ? len + value : mode === "percent" ? (len * value) / 100 : value;
  return setLineEnd(e, which, next);
}

/** Change an arc's length by moving the end nearest the pick, keeping the radius. */
export function lengthenArc(e: ArcEntity, which: "start" | "end", mode: LengthenMode, value: number, at?: Vec2): ArcEntity | null {
  if (mode === "dynamic") {
    // The picked end follows the cursor's angle; the opposite end stays put.
    // A click on the centre has no angle (atan2(0, 0) is 0), so it would snap the end to 0°.
    if (!at || dist(at, e.center) <= 1e-9) return null;
    const ang = normAngle(Math.atan2(at.y - e.center.y, at.x - e.center.x));
    const nextSweep = which === "end" ? normAngle(ang - e.start) : normAngle(e.end - ang);
    if (nextSweep < 1e-6 || nextSweep > Math.PI * 2 - 1e-6) return null;
    return which === "end" ? { ...e, end: ang } : { ...e, start: ang };
  }
  const sweep = normAngle(e.end - e.start) || Math.PI * 2;
  const arcLen = sweep * e.r;
  const nextLen = mode === "delta" ? arcLen + value : mode === "percent" ? (arcLen * value) / 100 : mode === "total" ? value : arcLen;
  if (!Number.isFinite(nextLen) || nextLen < 1e-6) return null;
  const nextSweep = Math.min(Math.PI * 2 - 1e-6, nextLen / e.r);
  if (which === "end") return { ...e, end: normAngle(e.start + nextSweep) };
  return { ...e, start: normAngle(e.end - nextSweep) };
}

export function nearestLineEnd(e: LineEntity, p: { x: number; y: number }): "a" | "b" {
  return dist(p, e.a) <= dist(p, e.b) ? "a" : "b";
}

export function nearestArcEnd(e: ArcEntity, p: { x: number; y: number }): "start" | "end" {
  const s = { x: e.center.x + e.r * Math.cos(e.start), y: e.center.y + e.r * Math.sin(e.start) };
  const end = { x: e.center.x + e.r * Math.cos(e.end), y: e.center.y + e.r * Math.sin(e.end) };
  return dist(p, s) <= dist(p, end) ? "start" : "end";
}

export type CurveEnd = "start" | "end";

function chainLength(pts: Vec2[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

function targetLength(current: number, mode: LengthenMode, value: number): number | null {
  const next = mode === "delta" ? current + value : mode === "percent" ? (current * value) / 100 : mode === "total" ? value : current;
  return next > 1e-6 ? next : null;
}

/** Open polyline: grow or shrink only the end segment nearest the pick. Closed polylines are refused. */
export function lengthenPolyline(e: PolylineEntity, which: CurveEnd, mode: LengthenMode, value: number, at: Vec2 = { x: 0, y: 0 }): PolylineEntity | null {
  if (e.closed || e.points.length < 2) return null;
  const n = e.points.length;
  const seg = which === "start" ? 0 : n - 2;
  const fixedI = which === "start" ? 1 : n - 2;
  const moveI = which === "start" ? 0 : n - 1;
  const fixed = e.points[fixedI];
  const moving = e.points[moveI];
  const bulge = e.bulges?.[seg] ?? 0;
  const points = e.points.slice();
  if (Math.abs(bulge) < 1e-9) {
    const line: LineEntity = { id: e.id, layerId: e.layerId, kind: "line", a: which === "start" ? moving : fixed, b: which === "start" ? fixed : moving };
    const next = lengthenLine(line, which === "start" ? "a" : "b", mode, value, at);
    if (!next) return null;
    points[moveI] = which === "start" ? next.a : next.b;
    return { ...e, points };
  }
  const arc = bulgeArc(e.points[seg], e.points[seg + 1], bulge);
  const center = arc.c;
  const r = arc.r;
  if (!Number.isFinite(r) || r <= 1e-9) return null;
  const arcLen = arc.sweep * r;
  const sign = Math.sign(bulge) || 1;
  const ang = (p: Vec2) => Math.atan2(p.y - center.y, p.x - center.x);
  let sweep: number;
  if (mode === "dynamic") {
    if (dist(at, center) <= 1e-9) return null;
    const fixedAng = ang(fixed);
    const dirSign = which === "end" ? sign : -sign;
    const TAU = Math.PI * 2;
    let raw = (ang(at) - fixedAng) % TAU;
    if (dirSign > 0) {
      if (raw <= 0) raw += TAU;
    } else if (raw >= 0) raw -= TAU;
    const mag = Math.min(TAU - 1e-4, Math.max(1e-4, Math.abs(raw)));
    // raw is the swept angle seen from `fixed` toward the moving end; convert to the arc's own sweep sign.
    sweep = sign * mag;
  } else {
    const next = targetLength(arcLen, mode, value);
    if (next === null) return null;
    sweep = sign * Math.min(Math.PI * 2 - 1e-4, next / r);
  }
  if (Math.abs(sweep) < 1e-4) return null;
  const base = which === "end" ? ang(fixed) : ang(fixed);
  const nextAng = which === "end" ? base + sweep : base - sweep;
  points[moveI] = { x: center.x + r * Math.cos(nextAng), y: center.y + r * Math.sin(nextAng) };
  const bulges = e.points.map((_, i) => e.bulges?.[i] ?? 0);
  bulges[seg] = Math.tan(sweep / 4);
  return { ...e, points, bulges };
}

export function nearestPolylineEnd(e: PolylineEntity, p: Vec2): CurveEnd {
  return dist(p, e.points[0]) <= dist(p, e.points[e.points.length - 1]) ? "start" : "end";
}

function splineSamples(e: SplineEntity): Vec2[] | null {
  const prim = splinePrim(e);
  return prim && prim.pts.length >= 2 ? prim.pts : null;
}

function splineLen(e: SplineEntity): number | null {
  const pts = splineSamples(e);
  return pts ? chainLength(pts) : null;
}

function withEnd(e: SplineEntity, which: CurveEnd, p: Vec2): SplineEntity {
  const points = e.points.slice();
  points[which === "end" ? points.length - 1 : 0] = p;
  return { ...e, points };
}

/** Open spline: slide the nearest end control along the end tangent until the curve is the requested length. */
export function lengthenSpline(e: SplineEntity, which: CurveEnd, mode: LengthenMode, value: number, at: Vec2 = { x: 0, y: 0 }): SplineEntity | null {
  if (e.closed || e.points.length < 2) return null;
  const samples = splineSamples(e);
  const current = samples ? chainLength(samples) : null;
  if (!samples || current === null || current < 1e-6) return null;
  const outward = which === "end" ? sub(samples[samples.length - 1], samples[samples.length - 2]) : sub(samples[0], samples[1]);
  const n = Math.hypot(outward.x, outward.y);
  if (n < 1e-9) return null;
  const dir = { x: outward.x / n, y: outward.y / n };
  const end = which === "end" ? e.points[e.points.length - 1] : e.points[0];
  const moved = (extra: number) => withEnd(e, which, add(end, scale(dir, extra)));
  // Never slide the end past its neighbouring point: the curve would fold back and length stops being monotonic.
  const adj = which === "end" ? e.points[e.points.length - 2] : e.points[1];
  const segProj = (end.x - adj.x) * dir.x + (end.y - adj.y) * dir.y;
  const lo0 = segProj > 1e-3 ? Math.max(1e-3 - current, -(segProj - 1e-3)) : 0;
  if (mode === "dynamic") {
    const t = (at.x - end.x) * dir.x + (at.y - end.y) * dir.y;
    return moved(Math.max(t, lo0));
  }
  const target = targetLength(current, mode, value);
  if (target === null) return null;
  let lo = lo0;
  const minLen = splineLen(moved(lo));
  if (minLen === null || minLen > target + 1e-6) return null;
  let hi = Math.max(1, Math.abs(target - current) * 2);
  let reached = false;
  for (let i = 0; i < 10; i++) {
    const len = splineLen(moved(hi));
    if (len !== null && len >= target) {
      reached = true;
      break;
    }
    hi *= 2;
    if (hi > 1e7) return null;
  }
  if (!reached) return null;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    const len = splineLen(moved(mid)) ?? 0;
    if (len < target) lo = mid;
    else hi = mid;
  }
  return moved((lo + hi) / 2);
}

export function nearestSplineEnd(e: SplineEntity, p: Vec2): CurveEnd {
  const samples = splineSamples(e);
  const a = samples?.[0] ?? e.points[0];
  const b = samples?.[samples.length - 1] ?? e.points[e.points.length - 1];
  return dist(p, a) <= dist(p, b) ? "start" : "end";
}
