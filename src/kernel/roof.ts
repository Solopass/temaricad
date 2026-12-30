// Roofs over rectangles: every part (a wing, a porch) is a rectangle with a slope on some of its sides and a gable on
// the others. Where parts overlap the highest one shows, which gives the valleys. A hip roof over any building with
// square corners is the highest of the hip roofs over all rectangles that fit into it.
import { booleanPolygons, groupLoops, pointInRings, ringArea } from "./regionOps";
import type { Vec2 } from "./vec";

export const ROOF_SIDES = ["bottom", "right", "top", "left"] as const;
export type RoofSide = (typeof ROOF_SIDES)[number];
/** slope: an eave, the roof rises from here. gable: the wall goes up to the roof. joined: runs into another part of the roof. */
export type RoofEnd = "slope" | "gable" | "joined";

export interface RoofPart {
  name?: string;
  /** The outside of the walls or posts below it. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  sides: Record<RoofSide, RoofEnd>;
  /** Rise per run: 0.5 is 6 in 12. */
  slope: number;
  /** Top of the roof above the outside of the wall, over the floor. */
  height: number;
  /** How far it goes past the walls: at the slopes and at the gables. */
  eave: number;
  rake: number;
  /** Another overhang on one of its sides. */
  over?: Partial<Record<RoofSide, number>>;
}

/** z = a x + b y + c */
export interface Plane {
  a: number;
  b: number;
  c: number;
}
export const zOf = (p: Plane, at: Vec2) => p.a * at.x + p.b * at.y + p.c;
const samePlane = (p: Plane, q: Plane) => Math.abs(p.a - q.a) < 1e-9 && Math.abs(p.b - q.b) < 1e-9 && Math.abs(p.c - q.c) < 1e-3;

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
const past = (p: RoofPart, s: RoofSide) => p.over?.[s] ?? ({ slope: p.eave, gable: p.rake, joined: 0 })[p.sides[s]];
/** The part as it covers the plan, with what goes past the walls. */
export const coverOf = (p: RoofPart): Rect => ({ minX: p.minX - past(p, "left"), minY: p.minY - past(p, "bottom"), maxX: p.maxX + past(p, "right"), maxY: p.maxY + past(p, "top") });
export const ringOf = (r: Rect): Vec2[] => [{ x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY }, { x: r.maxX, y: r.maxY }, { x: r.minX, y: r.maxY }];

export function planesOf(p: RoofPart): Plane[] {
  const s = p.slope;
  const all: Record<RoofSide, Plane> = {
    bottom: { a: 0, b: s, c: p.height - s * p.minY },
    top: { a: 0, b: -s, c: p.height + s * p.maxY },
    left: { a: s, b: 0, c: p.height - s * p.minX },
    right: { a: -s, b: 0, c: p.height + s * p.maxX },
  };
  const own = s > 0 ? ROOF_SIDES.filter((k) => p.sides[k] === "slope").map((k) => all[k]) : [];
  return own.length ? own : [{ a: 0, b: 0, c: p.height }];
}

/** The side of a convex polygon where the plane is not below zero. */
function clip(ring: Vec2[], keep: Plane): Vec2[] {
  const out: Vec2[] = [];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    const [u, v] = [zOf(keep, p), zOf(keep, q)];
    if (u >= 0) out.push(p);
    if ((u > 0 && v < 0) || (u < 0 && v > 0)) out.push({ x: p.x + ((q.x - p.x) * u) / (u - v), y: p.y + ((q.y - p.y) * u) / (u - v) });
  });
  return out.length >= 3 && Math.abs(ringArea(out)) > 1 ? out : [];
}
const minus = (p: Plane, q: Plane): Plane => ({ a: p.a - q.a, b: p.b - q.b, c: p.c - q.c });

/** Height of the roof over a point, and the plane it lies on; the highest where parts overlap. */
export function roofAt(parts: RoofPart[], at: Vec2): { z: number; plane: Plane; part: RoofPart } | null {
  let best: { z: number; plane: Plane; part: RoofPart } | null = null;
  for (const part of parts) {
    const c = coverOf(part);
    if (at.x < c.minX || at.x > c.maxX || at.y < c.minY || at.y > c.maxY) continue;
    let low: { z: number; plane: Plane } | null = null;
    for (const plane of planesOf(part)) {
      const z = zOf(plane, at);
      if (!low || z < low.z) low = { z, plane };
    }
    if (low && (!best || low.z > best.z)) best = { ...low, part };
  }
  return best;
}

export interface RoofFace {
  plane: Plane;
  rings: Vec2[][];
}
/** The slopes that show from above. */
export function roofFaces(parts: RoofPart[]): RoofFace[] {
  const faces: RoofFace[] = [];
  parts.forEach((p) => {
    const own = planesOf(p);
    own.forEach((plane, i) => {
      let ring = ringOf(coverOf(p));
      own.forEach((other, j) => i !== j && ring.length && (ring = clip(ring, minus(other, plane))));
      let rings = ring.length ? [ring] : [];
      for (const q of parts) {
        if (q === p || !rings.length) continue;
        const theirs = planesOf(q);
        // On the very same plane neither is higher; the two faces become one below.
        if (theirs.some((t) => samePlane(t, plane) || (Math.abs(t.a - plane.a) < 1e-9 && Math.abs(t.b - plane.b) < 1e-9 && t.c < plane.c))) continue;
        let over = ringOf(coverOf(q));
        for (const t of theirs) if (over.length) over = clip(over, minus(t, plane));
        if (over.length) rings = booleanPolygons(rings, [over], "subtract");
      }
      if (!rings.length) return;
      const same = faces.find((f) => samePlane(f.plane, plane));
      if (same) same.rings = booleanPolygons(same.rings, rings, "union");
      else faces.push({ plane, rings });
    });
  });
  return faces.flatMap((f) => groupLoops(f.rings).map((g) => ({ plane: f.plane, rings: [g.outer, ...g.holes] })));
}

export type RoofEdgeKind = "ridge" | "hip" | "valley" | "eave" | "rake" | "high";
export interface RoofEdge {
  kind: RoofEdgeKind;
  a: Vec2;
  b: Vec2;
  za: number;
  zb: number;
  /** At the outside of the roof, and not over a lower part of it. */
  outer?: boolean;
  /** Open edges: which way is out, square to the edge. */
  out?: Vec2;
}
const far = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

export function roofEdges(parts: RoofPart[], faces = roofFaces(parts)): RoofEdge[] {
  const corners = faces.flatMap((f) => f.rings.flat());
  const pieces: { a: Vec2; b: Vec2; kind: RoofEdgeKind; plane: Plane; outer?: boolean; out?: Vec2 }[] = [];
  const seen = new Set<string>();
  const key = (p: Vec2) => `${Math.round(p.x)},${Math.round(p.y)}`;
  for (const f of faces)
    for (const ring of f.rings)
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length];
        const l = far(p, q);
        if (l < 1) return;
        const u = { x: (q.x - p.x) / l, y: (q.y - p.y) / l };
        // Corners of other faces on this side split it, so that every piece has one neighbour.
        const cuts = corners.flatMap((c) => {
          const t = (c.x - p.x) * u.x + (c.y - p.y) * u.y;
          return t > 1 && t < l - 1 && Math.abs((c.y - p.y) * u.x - (c.x - p.x) * u.y) < 0.5 ? [t] : [];
        });
        const at = [0, ...[...new Set(cuts.map((t) => Math.round(t * 10) / 10))].sort((x, y) => x - y), l];
        for (let n = 1; n < at.length; n++) {
          if (at[n] - at[n - 1] < 1) continue;
          const a = { x: p.x + u.x * at[n - 1], y: p.y + u.y * at[n - 1] };
          const b = { x: p.x + u.x * at[n], y: p.y + u.y * at[n] };
          const id = [key(a), key(b)].sort().join(" ");
          if (seen.has(id)) continue;
          seen.add(id);
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          const side = (d: number) => {
            const at = { x: mid.x - u.y * d, y: mid.y + u.x * d };
            const g = faces.find((x) => pointInRings(at, x.rings));
            return g ? { plane: g.plane, z: zOf(g.plane, mid), out: zOf(g.plane, at) } : null;
          };
          const [s, t] = [side(1), side(-1)];
          const up = !s ? t : !t ? s : Math.abs(s.z - t.z) > 1 ? (s.z > t.z ? s : t) : null;
          if (!s && !t) continue;
          const slopes = (plane: Plane) => Math.abs(plane.a * u.x + plane.b * u.y) > 1e-6;
          if (up) {
            // An open edge: the outside, or a step down to a lower roof.
            const falls = up.out < up.z - 1e-9;
            pieces.push({ a, b, plane: up.plane, kind: slopes(up.plane) ? "rake" : falls ? "high" : "eave", out: up === s ? { x: u.y, y: -u.x } : { x: -u.y, y: u.x }, ...(s && t ? {} : { outer: true }) });
          } else if (s && t && !samePlane(s.plane, t.plane)) {
            const tops = s.out + t.out < s.z + t.z;
            pieces.push({ a, b, plane: s.plane, kind: !tops ? "valley" : slopes(s.plane) ? "hip" : "ridge" });
          }
        }
      });
  // Pieces of one line become one again.
  const out: typeof pieces = [];
  for (const p of pieces) {
    let e = { ...p };
    for (let again = true; again; ) {
      again = false;
      for (let i = 0; i < out.length; i++) {
        const o = out[i];
        const l = far(o.a, o.b);
        const off = (c: Vec2) => Math.abs((c.x - o.a.x) * (o.b.y - o.a.y) - (c.y - o.a.y) * (o.b.x - o.a.x)) / l;
        if (o.kind !== e.kind || o.outer !== e.outer || off(e.a) > 0.5 || off(e.b) > 0.5 || [e.a, e.b].some((c) => Math.abs(zOf(o.plane, c) - zOf(e.plane, c)) > 1)) continue;
        const join = far(o.b, e.a) < 1 ? { a: o.a, b: e.b } : far(o.a, e.b) < 1 ? { a: e.a, b: o.b } : far(o.a, e.a) < 1 ? { a: e.b, b: o.b } : far(o.b, e.b) < 1 ? { a: o.a, b: e.a } : null;
        if (!join) continue;
        out.splice(i, 1);
        e = { ...e, ...join };
        again = true;
        break;
      }
    }
    out.push(e);
  }
  return out.map(({ a, b, kind, plane, outer, out }) => ({ kind, a, b, za: zOf(plane, a), zb: zOf(plane, b), ...(outer ? { outer } : {}), ...(out ? { out } : {}) }));
}

// From the outline of a building to the parts of its roof.

/** Closer than this, two walls stand in one line, mm. */
const LINE = 50;
const steps = (v: number[]) => [...v].sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > LINE);

/** The rectangles that fit into an outline with square corners and can't be made larger, the largest first. */
export function rectanglesIn(rings: Vec2[][]): Rect[] {
  const [xs, ys] = [steps(rings.flat().map((p) => p.x)), steps(rings.flat().map((p) => p.y))];
  const inside = xs.slice(1).map((x1, i) => ys.slice(1).map((y1, j) => pointInRings({ x: (xs[i] + x1) / 2, y: (ys[j] + y1) / 2 }, rings)));
  const full = (i0: number, i1: number, j0: number, j1: number) => {
    if (i0 < 0 || j0 < 0 || i1 > xs.length - 1 || j1 > ys.length - 1) return false;
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) if (!inside[i][j]) return false;
    return true;
  };
  const out: Rect[] = [];
  for (let i0 = 0; i0 < xs.length - 1; i0++)
    for (let i1 = i0 + 1; i1 < xs.length; i1++)
      for (let j0 = 0; j0 < ys.length - 1; j0++)
        for (let j1 = j0 + 1; j1 < ys.length; j1++)
          if (full(i0, i1, j0, j1) && !full(i0 - 1, i1, j0, j1) && !full(i0, i1 + 1, j0, j1) && !full(i0, i1, j0 - 1, j1) && !full(i0, i1, j0, j1 + 1)) out.push({ minX: xs[i0], maxX: xs[i1], minY: ys[j0], maxY: ys[j1] });
  const size = (r: Rect) => (r.maxX - r.minX) * (r.maxY - r.minY);
  return out.sort((a, b) => size(b) - size(a));
}
/** Whether an outline has only level and upright sides. */
export const squareCorners = (ring: Vec2[]) => ring.every((p, i) => { const q = ring[(i + 1) % ring.length]; return Math.min(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) < 5; });

const wide = (r: Rect) => r.maxX - r.minX;
const deep = (r: Rect) => r.maxY - r.minY;
const all = (e: RoofEnd): Record<RoofSide, RoofEnd> => ({ bottom: e, right: e, top: e, left: e });
/** Which side of `r` lies against `to`, and over what length. */
function against(r: Rect, to: Rect): RoofSide | null {
  const alongX = Math.min(r.maxX, to.maxX) - Math.max(r.minX, to.minX) > LINE;
  const alongY = Math.min(r.maxY, to.maxY) - Math.max(r.minY, to.minY) > LINE;
  if (alongX && Math.abs(r.minY - to.maxY) <= LINE) return "bottom";
  if (alongX && Math.abs(r.maxY - to.minY) <= LINE) return "top";
  if (alongY && Math.abs(r.minX - to.maxX) <= LINE) return "left";
  if (alongY && Math.abs(r.maxX - to.minX) <= LINE) return "right";
  return null;
}
export type RoofLook = Pick<RoofPart, "slope" | "height" | "eave" | "rake">;

/** Gables at the ends, the ridge along x or y. */
export const gableSides = (ridge: "x" | "y"): Record<RoofSide, RoofEnd> => (ridge === "x" ? { bottom: "slope", top: "slope", left: "gable", right: "gable" } : { bottom: "gable", top: "gable", left: "slope", right: "slope" });

/**
 * Let a part run into the one it stands against: a gable roof until its ridge is under the other's slope.
 * A part whose ridge is higher than the other goes through to its far side.
 */
export function joinTo(p: RoofPart, to: RoofPart): RoofPart {
  const side = against(p, to);
  if (!side) return p;
  const upright = side === "bottom" || side === "top";
  const sides = { ...p.sides, [side]: "joined" as const };
  const next = { ...p, sides };
  // Its own slope against the other's wall ends there.
  if (p.sides[side] === "slope" || p.slope <= 0) return p.sides[side] === "slope" ? p : next;
  const half = p.sides[upright ? "left" : "bottom"] === "slope" && p.sides[upright ? "right" : "top"] === "slope" ? (upright ? wide(p) : deep(p)) / 2 : 0;
  const top = p.height + half * p.slope;
  const depth = upright ? deep(to) : wide(to);
  // Over a slope that begins at this side; over a gable end there is nothing to climb.
  const faces = { bottom: "top", top: "bottom", left: "right", right: "left" } as const;
  if (to.sides[faces[side]] !== "slope") return next;
  const reach = to.slope > 0 ? (top - to.height) / to.slope : depth;
  const by = reach > depth / 2 ? depth : Math.max(0, reach);
  if (side === "bottom") next.minY = to.maxY - by;
  if (side === "top") next.maxY = to.minY + by;
  if (side === "left") next.minX = to.maxX - by;
  if (side === "right") next.maxX = to.minX + by;
  return next;
}

/**
 * A wing whose eave runs on along the gable of the roof it joins: beside that gable it goes no further out than the
 * gable's own edge, or a strip of it would hang in front of the gable wall. Two parts then, on the same slopes.
 */
function flushWith(p: RoofPart, to: RoofPart, side: RoofSide): RoofPart[] {
  const wall = { bottom: "minY", right: "maxX", top: "maxY", left: "minX" } as const;
  const flush = ROOF_SIDES.filter((s) => p.sides[s] === "slope" && to.sides[s] === "gable" && p.eave > to.rake && Math.abs(p[wall[s]] - to[wall[s]]) < LINE);
  if (!flush.length) return [p];
  const faces = { bottom: "top", top: "bottom", left: "right", right: "left" } as const;
  const far = faces[side];
  const seam = to[wall[far]] + (far === "top" || far === "right" ? 1 : -1) * past(to, far);
  return [
    { ...p, [wall[side]]: seam },
    { ...p, [wall[far]]: seam, sides: { ...p.sides, [far]: "joined" }, over: Object.fromEntries(flush.map((s) => [s, to.rake])) },
  ];
}

/** The parts of a roof over a building with square corners. Gables: the largest rectangle carries the main ridge, along its longer side, and the wings run into it. */
export function partsOver(rings: Vec2[][], form: RoofForm, look: RoofLook, ridge?: "x" | "y", high?: RoofSide): RoofPart[] {
  if (form === "hip") return rectanglesIn(rings).map((r) => ({ ...r, ...look, sides: all("slope") }));
  if (form === "flat") return rectanglesIn(rings).map((r) => ({ ...r, ...look, slope: 0, eave: look.rake, sides: all("gable") }));
  if (form === "shed") {
    const rects = rectanglesIn(rings);
    if (!rects.length) return [];
    const opp: Record<RoofSide, RoofSide> = { top: "bottom", bottom: "top", left: "right", right: "left" };
    const low = opp[high ?? "top"];
    const x0 = Math.min(...rects.map((r) => r.minX));
    const x1 = Math.max(...rects.map((r) => r.maxX));
    const y0 = Math.min(...rects.map((r) => r.minY));
    const y1 = Math.max(...rects.map((r) => r.maxY));
    return rects.map((r): RoofPart => {
      const rise =
        low === "bottom" ? r.minY - y0
        : low === "top" ? y1 - r.maxY
        : low === "left" ? r.minX - x0
        : x1 - r.maxX;
      return { ...r, ...look, height: look.height + look.slope * rise, sides: { ...all("gable"), [low]: "slope" } };
    });
  }
  const parts: RoofPart[] = [];
  const drawn: RoofPart[] = [];
  let rest = rings;
  for (let guard = 0; guard < 40 && rest.length; guard++) {
    const [r] = rectanglesIn(rest);
    if (!r) break;
    const base = { ...r, ...look };
    const to = parts.find((p) => against(r, p));
    const side = to && against(r, to);
    const along = side ? (side === "bottom" || side === "top" ? "y" : "x") : (ridge ?? (wide(r) >= deep(r) ? "x" : "y"));
    const part: RoofPart = { ...base, sides: gableSides(along) };
    const joined = to ? joinTo(part, to) : part;
    parts.push(joined);
    drawn.push(...(to && side ? flushWith(joined, to, side) : [joined]));
    rest = booleanPolygons(rest, [ringOf(r)], "subtract").filter((l) => Math.abs(ringArea(l)) > LINE * LINE);
  }
  return drawn;
}

// What a roof plan is made from, as the drawing keeps it.

export type RoofForm = "gable" | "hip" | "flat" | "shed";
export type ExtraForm = RoofForm;
/** A porch, a wing or a dormer that the outline of the walls doesn't show: the rectangle around its posts or walls. */
export interface RoofExtra extends Rect {
  name?: string;
  form: ExtraForm;
  ridge?: "x" | "y";
  /** shed: the side that is highest. */
  high?: RoofSide;
  slope?: number;
  /** Top of its beam or wall. */
  plate?: number;
  eave?: number;
  rake?: number;
}
export interface RoofSpec {
  form: RoofForm;
  ridge?: "x" | "y";
  /** shed: the side that is highest (default top). */
  high?: RoofSide;
  slope: number;
  /** Top of the walls above the floor. */
  plate: number;
  /** From there to the top of the roof, straight above the outside of the wall. */
  heel: number;
  eave: number;
  rake: number;
  /** Height of the board along its edges. */
  fascia: number;
  extras?: RoofExtra[];
  /** The outside of the buildings below it, and whether these came from the walls of the drawing. */
  rings: Vec2[][];
  walls: boolean;
}

/** Room between a shed roof and the edge of the roof above it, mm. */
const BELOW = 100;

export function roofParts(spec: RoofSpec): RoofPart[] {
  const look = { slope: spec.form === "flat" ? 0 : spec.slope, height: spec.plate + (spec.form === "flat" ? spec.fascia : spec.heel), eave: spec.eave, rake: spec.rake };
  const main = spec.rings.flatMap((r) => partsOver([r], spec.form, look, spec.ridge, spec.high));
  const extras = (spec.extras ?? []).map((x): RoofPart => {
    const rect = { minX: x.minX, minY: x.minY, maxX: x.maxX, maxY: x.maxY };
    const slope = x.form === "flat" ? 0 : (x.slope ?? (spec.slope || 0.5));
    const to = main.find((p) => against(rect, p));
    const side = to ? against(rect, to) : null;
    const base = { ...rect, ...(x.name ? { name: x.name } : {}), slope, height: (x.plate ?? spec.plate) + (slope ? spec.heel : spec.fascia), eave: x.eave ?? spec.eave, rake: x.rake ?? spec.rake };
    if (x.form === "shed") {
      const high = x.high ?? side ?? "top";
      const across = high === "top" || high === "bottom";
      const low = ({ bottom: "top", top: "bottom", left: "right", right: "left" } as const)[high];
      // Without a height of its own it ends just under the edge of the roof it stands against.
      const edge = look.height - look.slope * look.eave - spec.fascia - BELOW;
      const height = x.plate !== undefined ? base.height : side === high ? edge - slope * (across ? deep(rect) : wide(rect)) : base.height;
      return { ...base, height, sides: { ...all("gable"), [low]: "slope", [high]: side === high ? "joined" : "gable" } };
    }
    if (x.form === "flat") return { ...base, eave: base.rake, sides: { ...all("gable"), ...(side ? { [side]: "joined" } : {}) } };
    const ridge = x.ridge ?? (side ? (side === "bottom" || side === "top" ? "y" : "x") : wide(rect) >= deep(rect) ? "x" : "y");
    const part: RoofPart = { ...base, sides: x.form === "hip" ? { ...all("slope"), ...(side ? { [side]: "gable" } : {}) } : gableSides(ridge) };
    return to ? joinTo(part, to) : part;
  });
  return [...main, ...extras];
}

/** A saved roof, or null when it is damaged. */
export function readRoof(raw: unknown): RoofSpec | null {
  const r = raw as RoofSpec | null;
  const num = (v: unknown, least = 0): v is number => typeof v === "number" && Number.isFinite(v) && v >= least && v < 1e7;
  const pt = (p: unknown) => !!p && Number.isFinite((p as Vec2).x) && Number.isFinite((p as Vec2).y);
  if (!r || typeof r !== "object" || !["gable", "hip", "flat", "shed"].includes(r.form)) return null;
  if (![r.slope, r.plate, r.heel, r.eave, r.rake, r.fascia].every((v) => num(v)) || r.slope > 10) return null;
  if (!Array.isArray(r.rings) || r.rings.length > 50 || !r.rings.every((l) => Array.isArray(l) && l.length >= 3 && l.length <= 500 && l.every(pt))) return null;
  const extras = r.extras ?? [];
  const okExtra = (x: RoofExtra) =>
    !!x && ["gable", "hip", "flat", "shed"].includes(x.form) && [x.minX, x.minY, x.maxX, x.maxY].every(Number.isFinite) && x.maxX > x.minX && x.maxY > x.minY && [x.slope, x.plate, x.eave, x.rake].every((v) => v === undefined || num(v)) && (x.slope ?? 0) <= 10 && (x.high === undefined || ROOF_SIDES.includes(x.high)) && (x.ridge === undefined || x.ridge === "x" || x.ridge === "y") && (x.name === undefined || typeof x.name === "string");
  if (!Array.isArray(extras) || extras.length > 50 || !extras.every(okExtra)) return null;
  const { form, ridge, high, slope, plate, heel, eave, rake, fascia, rings } = r;
  return { form, ...(ridge === "x" || ridge === "y" ? { ridge } : {}), ...(high && ROOF_SIDES.includes(high) ? { high } : {}), slope, plate, heel, eave, rake, fascia, ...(extras.length ? { extras } : {}), rings, walls: r.walls === true };
}
