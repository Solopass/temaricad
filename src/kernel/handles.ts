// Named key points of entities. Used for grip editing (drag a handle), for
// associative dimension refs ("b", "vertex:2", "center", ...), and to
// re-attach refs by position after an edit.
import { reseatOpenings } from "./wallSolver";
import type { DimSettings, DraftingStandard, Entity, TextEntity, UnitSystem, WallEntity } from "./types";
import { textWidth } from "./textMetrics";
import { bandOffsets, rectCorners } from "./prims";
import { dimStyleOf, dimGeometry, slideSlant, textShiftFor } from "./dimensions";
import { type Vec2, add, angleOf, dist, dot, fromAngle, mid, normAngle, perp, rotate, scale, sub } from "./vec";

export interface Handle {
  name: string;
  p: Vec2;
}

const ellPoint = (c: Vec2, rx: number, ry: number, rot: number, u: number) => add(c, rotate({ x: rx * Math.cos(u), y: ry * Math.sin(u) }, rot));

/** What a dimension text grip and a wall opening grip need from the drawing. */
export interface GripCtx {
  scale: number;
  units: UnitSystem;
  standard: DraftingStandard;
  dimStyle?: DimSettings;
}

export function handlesOf(e: Entity): Handle[] {
  switch (e.kind) {
    case "line":
      return [
        { name: "a", p: e.a },
        { name: "b", p: e.b },
        { name: "mid", p: mid(e.a, e.b) },
      ];
    case "doubleLine":
    case "wall":
      return [
        { name: "a", p: e.a },
        { name: "b", p: e.b },
        { name: "mid", p: mid(e.a, e.b) },
      ];
    case "polyline":
    case "polygon":
    case "spline":
      return e.points.map((p, i) => ({ name: `vertex:${i}`, p }));
    case "rect":
      return [...rectCorners(e.center, e.width, e.height, e.rotation).map((p, i) => ({ name: `corner:${i}`, p })), { name: "center", p: e.center }];
    case "circle":
      return [{ name: "center", p: e.center }, ...[0, 1, 2, 3].map((k) => ({ name: `quad:${k}`, p: add(e.center, fromAngle((k * Math.PI) / 2, e.r)) }))];
    case "arc": {
      const sweep = normAngle(e.end - e.start) || 2 * Math.PI;
      return [
        { name: "center", p: e.center },
        { name: "start", p: add(e.center, fromAngle(e.start, e.r)) },
        { name: "end", p: add(e.center, fromAngle(e.end, e.r)) },
        { name: "mid", p: add(e.center, fromAngle(e.start + sweep / 2, e.r)) },
      ];
    }
    case "ellipse":
      return [{ name: "center", p: e.center }, ...[0, 1, 2, 3].map((k) => ({ name: `quad:${k}`, p: ellPoint(e.center, e.rx, e.ry, e.rotation, (k * Math.PI) / 2) }))];
    case "guide":
      return [{ name: "point", p: e.point }];
    case "symbol":
      return [{ name: "insert", p: e.position }];
    case "dimension":
      return [{ name: "line", p: e.linePoint }];
    case "text":
      return [{ name: "insert", p: e.position }, ...(e.callout?.points ?? []).map((p, i) => ({ name: i ? `bend:${i}` : "tip", p }))];
  }
}

/**
 * Points a dimension can follow: the handles, plus the four face corners of a wall or double line
 * (`corner:a1`, `corner:a2` at the first end, `corner:b1`, `corner:b2` at the second; 1 is the left
 * face of a→b, 2 the right). Corners are the nominal ones, ahead of any mitring at junctions.
 * The openings of a wall have them on both faces as well: `open:<id>:at1` in the middle, `open:<id>:a1` and `open:<id>:b1`
 * at the edges.
 */
export function attachPointsOf(e: Entity): Handle[] {
  const hs = handlesOf(e);
  if (e.kind !== "wall" && e.kind !== "doubleLine") return hs;
  const len = dist(e.a, e.b);
  if (len < 1e-9) return hs;
  const n = perp(scale(sub(e.b, e.a), 1 / len));
  const [o1, o2] = bandOffsets(e.kind === "wall" ? e.thickness : e.width, e.justify);
  return [
    ...hs,
    { name: "corner:a1", p: add(e.a, scale(n, o1)) },
    { name: "corner:a2", p: add(e.a, scale(n, o2)) },
    { name: "corner:b1", p: add(e.b, scale(n, o1)) },
    { name: "corner:b2", p: add(e.b, scale(n, o2)) },
    ...(e.kind === "wall" ? e.openings ?? [] : []).flatMap((o) =>
      ([["at", o.at], ["a", o.at - o.width / 2], ["b", o.at + o.width / 2]] as const).flatMap(([part, u]) =>
        [o1, o2].map((off, i) => ({ name: `open:${o.id}:${part}${i + 1}`, p: add(add(e.a, scale(n, off)), scale(sub(e.b, e.a), u / len)) })),
      ),
    ),
  ];
}

/** Handles a user can drag. Adds the dimension text and the wall-opening grips. */
export function gripsOf(e: Entity, ctx?: GripCtx): Handle[] {
  const hs = handlesOf(e);
  if (e.kind === "dimension" && ctx) {
    const g = dimGeometry(e, ctx.scale, dimStyleOf(ctx), ctx.units);
    if (g.text) hs.push({ name: "text", p: g.text.pos });
  }
  if (e.kind === "wall") hs.push(...openingGrips(e, ctx?.scale ?? 1));
  // Where the lines of a text break. A room's name and the words of a table are laid out by the program.
  if (e.kind === "text" && ctx && canWrap(e)) {
    const wide = e.wrap ?? textWidth(e.text, e.height, e.style) * (e.widthFactor ?? 1);
    const x = (e.align === "left" ? wide : e.align === "center" ? wide / 2 : -wide) * ctx.scale;
    hs.push({ name: "wrap", p: add(e.position, rotate({ x, y: 0.36 * e.height * ctx.scale }, e.rotation)) });
  }
  return hs;
}

export const canWrap = (e: TextEntity) => !e.room && !e.table;

/** The text broken to another width, paper mm. Not narrower than a few letters. 0 takes the width off. */
export function withWrap(e: TextEntity, wide: number): TextEntity {
  const { wrap: _w, hang: _h, ...rest } = e;
  return wide > 0 ? { ...rest, wrap: Math.max(wide, 2 * e.height), ...(!e.wrap || e.hang ? { hang: true as const } : {}) } : rest;
}

/** Centre, two jambs, and a swing grip for each opening. */
function openingGrips(e: WallEntity, scaleK: number): Handle[] {
  const len = dist(e.a, e.b);
  if (len < 1e-9 || !e.openings?.length) return [];
  const d = scale(sub(e.b, e.a), 1 / len);
  const n = perp(d);
  const out: Handle[] = [];
  const reach = e.thickness / 2 + 8 * scaleK;
  const [o1, o2] = bandOffsets(e.thickness, e.justify);
  const base = add(e.a, scale(n, (o1 + o2) / 2));
  for (const o of e.openings) {
    const c = add(base, scale(d, o.at));
    out.push({ name: `open:${o.id}:at`, p: c });
    out.push({ name: `open:${o.id}:a`, p: add(base, scale(d, o.at - o.width / 2)) });
    out.push({ name: `open:${o.id}:b`, p: add(base, scale(d, o.at + o.width / 2)) });
    out.push({ name: `open:${o.id}:swing`, p: add(c, scale(n, (o.swingFlip ? -1 : 1) * reach)) });
  }
  return out;
}

function alongWall(e: WallEntity, p: Vec2): number {
  const len = dist(e.a, e.b);
  if (len < 1e-9) return 0;
  const d = scale(sub(e.b, e.a), 1 / len);
  return dot(sub(p, e.a), d);
}

/** Keep an opening on the wall, clear of the ends and of the other openings. */
function placeOpening(e: WallEntity, id: string, at: number, width: number): { at: number; width: number } | null {
  const len = dist(e.a, e.b);
  width = Math.max(width, 10);
  const margin = e.thickness / 2;
  const lo = width / 2 + margin;
  const hi = len - width / 2 - margin;
  if (hi < lo - 1e-6) return null;
  let c = Math.min(hi, Math.max(lo, at));
  const others = (e.openings ?? []).filter((o) => o.id !== id);
  for (let pass = 0; pass < others.length + 1; pass++) {
    let moved = false;
    for (const o of others) {
      const gap = (o.width + width) / 2;
      if (Math.abs(o.at - c) < gap - 1e-6) {
        const left = o.at - gap;
        const right = o.at + gap;
        c = Math.abs(c - left) <= Math.abs(right - c) ? left : right;
        c = Math.min(hi, Math.max(lo, c));
        moved = true;
      }
    }
    if (!moved) break;
  }
  if (others.some((o) => Math.abs(o.at - c) < (o.width + width) / 2 - 1e-6)) return null;
  return { at: c, width };
}

export function resolveHandle(e: Entity, name: string): Vec2 | null {
  return attachPointsOf(e).find((h) => h.name === name)?.p ?? null;
}

/** Name of the handle at `p` (within tol), preferring exact key points over "mid". */
export function handleAt(e: Entity, p: Vec2, tol = 1e-6): string | null {
  let best: Handle | null = null;
  let bd = Infinity;
  for (const h of attachPointsOf(e)) {
    const d = dist(h.p, p);
    if (d <= tol && d < bd) {
      best = h;
      bd = d;
    }
  }
  return best?.name ?? null;
}

/** Entity with handle `name` dragged to `p` (same id). Returns the entity unchanged for unknown handles. */
export function moveHandle(e: Entity, name: string, p: Vec2, ctx?: GripCtx): Entity {
  const vi = name.startsWith("vertex:") ? +name.slice(7) : -1;
  switch (e.kind) {
    case "line":
      // Dragging an end onto the other end would collapse it to zero length.
      if (name === "a") return dist(p, e.b) > 1e-6 ? { ...e, a: p } : e;
      if (name === "b") return dist(e.a, p) > 1e-6 ? { ...e, b: p } : e;
      if (name === "mid") {
        const d = sub(p, mid(e.a, e.b));
        return { ...e, a: add(e.a, d), b: add(e.b, d) };
      }
      return e;
    case "doubleLine":
      // Dragging an end onto the other end would collapse it to zero length.
      if (name === "a") return dist(p, e.b) > 1e-6 ? { ...e, a: p } : e;
      if (name === "b") return dist(e.a, p) > 1e-6 ? { ...e, b: p } : e;
      if (name === "mid") {
        const d = sub(p, mid(e.a, e.b));
        return { ...e, a: add(e.a, d), b: add(e.b, d) };
      }
      return e;
    case "wall": {
      if (name.startsWith("open:")) return moveOpening(e, name, p);
      let next: typeof e;
      if (name === "a") {
        if (dist(p, e.b) <= 1e-6) return e;
        next = { ...e, a: p };
      } else if (name === "b") {
        if (dist(e.a, p) <= 1e-6) return e;
        next = { ...e, b: p };
      } else if (name === "mid") {
        const d = sub(p, mid(e.a, e.b));
        return { ...e, a: add(e.a, d), b: add(e.b, d) };
      } else return e;
      return { ...next, openings: reseatOpenings(e, next) };
    }
    case "polyline":
    case "spline":
      if (vi < 0 || vi >= e.points.length) return e;
      return { ...e, points: e.points.map((q, i) => (i === vi ? p : q)) };
    case "polygon":
      if (vi < 0 || vi >= e.points.length) return e;
      return { ...e, points: e.points.map((q, i) => (i === vi ? p : q)), regular: undefined };
    case "rect": {
      if (name === "center") return { ...e, center: p };
      if (!name.startsWith("corner:")) return e;
      const k = +name.slice(7);
      if (!Number.isInteger(k) || k < 0 || k > 3) return e;
      const corners = rectCorners(e.center, e.width, e.height, e.rotation);
      const opp = corners[(k + 2) % 4];
      // Resize in the rectangle's own frame with the opposite corner fixed.
      const l = rotate(sub(p, opp), -e.rotation);
      if (Math.abs(l.x) < 1e-9 || Math.abs(l.y) < 1e-9) return e;
      return { ...e, width: Math.abs(l.x), height: Math.abs(l.y), center: mid(opp, p) };
    }
    case "circle":
      if (name === "center") return { ...e, center: p };
      if (name.startsWith("quad:")) return dist(p, e.center) > 1e-9 ? { ...e, r: dist(p, e.center) } : e;
      return e;
    case "arc":
      if (name === "center") return { ...e, center: p };
      // On the centre the angle is undefined: leave the arc alone rather than snap the end to 0°.
      if (name === "start" || name === "end") {
        if (dist(p, e.center) <= 1e-9) return e;
        const a = normAngle(angleOf(sub(p, e.center)));
        const nextStart = name === "start" ? a : e.start;
        const nextEnd = name === "end" ? a : e.end;
        // start === end reads as a full 2π sweep: dropping one grip on the other would flip the arc into a circle.
        const sweep = normAngle(nextEnd - nextStart);
        if (sweep < 1e-6 || sweep > 2 * Math.PI - 1e-6) return e;
        return name === "start" ? { ...e, start: a } : { ...e, end: a };
      }
      if (name === "mid") return dist(p, e.center) > 1e-9 ? { ...e, r: dist(p, e.center) } : e;
      return e;
    case "ellipse": {
      if (name === "center") return { ...e, center: p };
      if (!name.startsWith("quad:")) return e;
      const k = +name.slice(5);
      if (!Number.isInteger(k) || k < 0 || k > 3) return e;
      const axis = rotate({ x: 1, y: 0 }, e.rotation);
      const v = sub(p, e.center);
      if (k % 2 === 0) {
        const rx = Math.abs(dot(v, axis));
        return rx > 1e-9 ? { ...e, rx } : e;
      }
      const ry = Math.abs(dot(v, rotate(axis, Math.PI / 2)));
      return ry > 1e-9 ? { ...e, ry } : e;
    }
    case "guide":
      return name === "point" ? { ...e, point: p } : e;
    case "symbol":
      return name === "insert" ? { ...e, position: p } : e;
    case "dimension": {
      if (name === "line") return e.slant ? slideSlant(e, p) : { ...e, linePoint: p };
      if (name === "text" && ctx) {
        const shift = textShiftFor(e, p, ctx.scale, dimStyleOf(ctx), ctx.units);
        const next = { ...e };
        if (shift) next.textShift = shift;
        else delete next.textShift;
        return next;
      }
      return e;
    }
    case "text": {
      if (name === "insert") return { ...e, position: p };
      if (name === "wrap" && ctx) {
        const x = rotate(sub(p, e.position), -e.rotation).x / ctx.scale;
        return withWrap(e, Math.max(e.align === "left" ? x : e.align === "center" ? 2 * Math.abs(x) : -x, 2 * e.height));
      }
      const at = name === "tip" ? 0 : name.startsWith("bend:") ? +name.slice(5) : -1;
      if (!e.callout?.points[at]) return e;
      return { ...e, callout: { ...e.callout, points: e.callout.points.map((q, i) => (i === at ? p : q)) } };
    }
  }
}

function moveOpening(e: WallEntity, name: string, p: Vec2): WallEntity {
  const [, id, which] = name.split(":");
  const op = e.openings?.find((o) => o.id === id);
  if (!op || !e.openings) return e;
  const len = dist(e.a, e.b);
  if (len < 1e-9) return e;
  const d = scale(sub(e.b, e.a), 1 / len);
  const n = perp(d);
  if (which === "swing") {
    const [o1, o2] = bandOffsets(e.thickness, e.justify);
    const c = add(add(e.a, scale(n, (o1 + o2) / 2)), scale(d, op.at));
    const swingFlip = dot(sub(p, c), n) < 0;
    if (swingFlip === !!op.swingFlip) return e;
    return { ...e, openings: e.openings.map((o) => (o.id === id ? { ...o, swingFlip } : o)) };
  }
  const u = alongWall(e, p);
  let at = op.at;
  let width = op.width;
  if (which === "at") at = u;
  else if (which === "a" || which === "b") {
    const fixed = which === "a" ? op.at + op.width / 2 : op.at - op.width / 2;
    const lo = Math.min(fixed, u);
    const hi = Math.max(fixed, u);
    width = hi - lo;
    at = (lo + hi) / 2;
  } else return e;
  const placed = placeOpening(e, id, at, width);
  if (!placed) return e;
  return { ...e, openings: e.openings.map((o) => (o.id === id ? { ...o, at: placed.at, width: placed.width } : o)) };
}
