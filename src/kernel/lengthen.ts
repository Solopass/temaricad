// Lengthen a line or an arc from the end nearest the pick.
import type { ArcEntity, LineEntity } from "./types";
import { add, dist, normAngle, scale, sub } from "./vec";

export type LengthenMode = "delta" | "percent" | "total" | "dynamic";

function setLineEnd(e: LineEntity, which: "a" | "b", nextLen: number): LineEntity | null {
  const len = dist(e.a, e.b);
  if (len < 1e-9 || nextLen < 1e-6) return null;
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
export function lengthenArc(e: ArcEntity, which: "start" | "end", mode: LengthenMode, value: number): ArcEntity | null {
  const sweep = normAngle(e.end - e.start) || Math.PI * 2;
  const arcLen = sweep * e.r;
  const nextLen = mode === "delta" ? arcLen + value : mode === "percent" ? (arcLen * value) / 100 : mode === "total" ? value : arcLen;
  if (nextLen < 1e-6) return null;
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
