// What a CNC machine cuts, taken out of a drawing, and what a shop would send it back for.
//
// Shops and CAM programs want closed outlines of lines and arcs (Vectric, Xometry, SendCutSend), every line once, full
// circles as circles (so they can be drilled), and no text, dimensions or notes. So shapes are taken apart into lines
// and arcs, those that meet end to end are joined, curves become arcs, and what is not a shape to cut stays out.
import RBush from "rbush";
import { hasOutline } from "./cover";
import { intersectPrims } from "./intersections";
import { type CurvePrim, type EllPrim, type Prim, type PrimContext, bulgeArc, closestOnPrim, isFullEllipse, primBBox, primContains, primDeriv, primPoint, primsOf, unionBox } from "./prims";
import { withoutRelief } from "./cornerRelief";
import { FOLD_LINE_TAG, RELIEF_TAG, SLIT_TAG } from "./flatPattern";
import { interiorPoint, pointInRing } from "./regionOps";
import { circleOf } from "./roundBack";
import type { BBox, CadDocument, Entity, Id, Layer, LayerCut } from "./types";
import { type Vec2, TAU, add, cross, dist, dot, normAngle, normalize, scale, sub } from "./vec";

/** Ends closer than this always meet, mm. Files are written to a millionth, machines work to a tenth. */
export const JOIN = 0.01;
/** The widest gap that may be closed on request, mm. */
export const MAX_GAP = 5;
/** How far arcs may be off an ellipse or a free curve, mm. */
const CURVE_TOL = 0.01;
/** The cutter that is reckoned with when none is given, mm: room between two parts, a common 1/4" or 6 mm one. */
export const USUAL_CUTTER = 6;
/** Less material than this between two cuts breaks out easily, mm. Our own choice. */
const THIN = 1.5;
/** Corners that turn less than this, radians, are part of a curve drawn in short lines. */
export const SHARP = Math.PI / 9;
/** Layers that by their name are not cut through. */
const SHALLOW_NAME = /pocket|groove|dado|rabbet|rebate|engrav|score/i;
/** Does a layer say that it isn't cut through? */
const endsInside = (c: LayerCut | undefined) => c?.kind === "pocket" || c?.kind === "engrave" || (c?.kind === "drill" && !!c.depth);
/** An outline of short lines that all lie this near a circle, mm, was a circle once. */
const FACET_TOL = 0.26;

/** A line, or an arc when `bulge` is not 0 (tan of a quarter of its angle, counter-clockwise above 0). */
interface Piece {
  a: Vec2;
  b: Vec2;
  bulge: number;
  id: Id;
}
export interface CutPath {
  layerId: Id;
  closed: boolean;
  /** Set when the outline is a full circle. */
  circle?: { c: Vec2; r: number };
  /** `bulge` is the edge that starts at the point. */
  points: (Vec2 & { bulge?: number })[];
  ids: Id[];
  /** 0: the outside of a part, 1: a hole in it, 2: a part inside that hole. Open lines have none. */
  depth?: number;
  /** Not cut through: a pocket, an engraving or a hole that ends in the material. It is no part and no hole. */
  shallow?: true;
}
/** What the layers say about themselves. */
export interface CutWork extends LayerCut {
  layerId: Id;
  shapes: number;
}

export type CutProblemType = "open" | "doubled" | "crossing" | "dashed" | "text" | "drawing" | "facets" | "gap" | "empty";
export interface CutProblem {
  type: CutProblemType;
  /** The file is right without doing anything: the export takes care of it. */
  fixed?: true;
  message: string;
  ids: Id[];
  /** Where to look, in drawing mm. */
  at?: Vec2;
}
/** Something that may well be meant, but is worth a look: the outline is whole and the shape still odd. */
export interface CutNote {
  type: "units" | "outline" | "uncut" | "fold" | "slant" | "round" | "depth" | "slot" | "space" | "thin" | "drill" | "corner";
  message: string;
  ids: Id[];
  at: Vec2;
}
export interface CutResult {
  paths: CutPath[];
  problems: CutProblem[];
  notes: CutNote[];
  /** What is left of the parts after their holes, mm². */
  area: number;
  /** Nothing is left that a person has to look at. */
  ready: boolean;
  box: BBox | null;
  /** Closed outlines that are the outside of a part. */
  parts: number;
  holes: number;
  open: number;
  /** Layers that say what is done with them, bottom to top. */
  works: CutWork[];
}
export interface CutChoice {
  /** Only these shapes. */
  ids?: ReadonlySet<Id>;
  /** Only shapes on these layers. */
  layers?: ReadonlySet<Id>;
  /** Close gaps up to this wide, mm. */
  gap?: number;
  /** Width of the cutter, mm. 0: a beam, such as a laser. Missing: only the room between parts is looked at, for a usual one. */
  cutter?: number;
  /** How lengths and places are said. */
  say?: (mm: number) => string;
}

// ---------------------------------------------------------------- curves as arcs

const turnBetween = (a: Vec2, b: Vec2) => Math.atan2(cross(a, b), dot(a, b));
const pieceOf = (id: Id, a: Vec2, b: Vec2, bulge = 0): Piece => ({ a, b, bulge: Math.abs(bulge) < 1e-9 ? 0 : bulge, id });
const primOf = (p: Piece): Prim => (p.bulge ? bulgeArc(p.a, p.b, p.bulge) : { t: "seg", a: p.a, b: p.b });

/** How far the direction turns where one piece ends and the next one starts, counter-clockwise above 0, radians. */
export function cornerTurn(p: Omit<Piece, "id">, q: Omit<Piece, "id">): number {
  // An arc turns by twice the angle between its chord and its ends.
  const half = (o: Omit<Piece, "id">) => 2 * Math.atan(o.bulge);
  const turn = turnBetween(sub(p.b, p.a), sub(q.b, q.a)) - half(p) - half(q);
  return Math.atan2(Math.sin(turn), Math.cos(turn));
}

/** Two arcs from p to q that leave and arrive in the directions of the curve. */
function twoArcs(p: Vec2, tp: Vec2, q: Vec2, tq: Vec2, id: Id): Piece[] | null {
  const v = sub(q, p);
  const t = add(tp, tq);
  const k = 2 * (1 - dot(tp, tq));
  const vt = dot(v, t);
  const vv = dot(v, v);
  const d = Math.abs(k) < 1e-9 ? (Math.abs(vt) < 1e-12 ? NaN : vv / (2 * vt)) : (Math.sqrt(vt * vt + k * vv) - vt) / k;
  if (!(d > 0) || !Number.isFinite(d)) return null;
  const m = scale(add(add(p, q), scale(sub(tp, tq), d)), 0.5);
  if (dist(p, m) < 1e-9 || dist(m, q) < 1e-9) return null;
  return [pieceOf(id, p, m, Math.tan(turnBetween(tp, sub(m, p)) / 2)), pieceOf(id, m, q, Math.tan(turnBetween(sub(q, m), tq) / 2))];
}

function curvePieces(p: EllPrim | CurvePrim, id: Id): Piece[] {
  const out: Piece[] = [];
  const walk = (u0: number, u1: number, depth: number) => {
    const [a, b] = [primPoint(p, u0), primPoint(p, u1)];
    const mid = (u0 + u1) / 2;
    if (depth > 9) return void (dist(a, b) > 1e-9 && out.push(pieceOf(id, a, b)));
    const arcs = twoArcs(a, normalize(primDeriv(p, u0)), b, normalize(primDeriv(p, u1)), id);
    const near = (q: Vec2) => arcs!.some((x) => closestOnPrim(primOf(x), q).distance <= CURVE_TOL);
    if (arcs && arcs.every((x) => Math.abs(x.bulge) < 1) && [0.15, 0.3, 0.5, 0.7, 0.85].every((f) => near(primPoint(p, u0 + (u1 - u0) * f)))) out.push(...arcs);
    else {
      walk(u0, mid, depth + 1);
      walk(mid, u1, depth + 1);
    }
  };
  const [u0, u1] = p.t === "ell" ? [p.start, p.start + p.sweep] : [p.u0, p.u1];
  // A free curve can turn many times, so it starts in more parts.
  const parts = p.t === "ell" ? Math.max(1, Math.ceil(p.sweep / (Math.PI / 2) - 1e-9)) : Math.max(2, Math.min(64, Math.ceil(p.pts.length / 8)));
  for (let i = 0; i < parts; i++) walk(u0 + ((u1 - u0) * i) / parts, u0 + ((u1 - u0) * (i + 1)) / parts, 0);
  return out;
}

function piecesOf(prims: Prim[], id: Id): Piece[] {
  return prims.flatMap((p): Piece[] => {
    if (p.t === "seg") return dist(p.a, p.b) > 1e-6 ? [pieceOf(id, p.a, p.b)] : [];
    if (p.t === "xline") return [];
    if (p.t !== "arc") return curvePieces(p, id);
    if (p.r < 1e-6) return [];
    const n = Math.max(1, Math.ceil(p.sweep / Math.PI - 1e-9));
    const at = (i: number) => primPoint(p, p.start + (p.sweep * i) / n);
    // A full circle comes back to exactly the same point.
    return Array.from({ length: n }, (_, i) => pieceOf(id, at(i), p.sweep >= TAU - 1e-9 && i === n - 1 ? at(0) : at(i + 1), Math.tan(p.sweep / n / 4)));
  });
}

// ---------------------------------------------------------------- joining

const flip = (p: Piece): Piece => ({ ...p, a: p.b, b: p.a, bulge: -p.bulge });

/** A walk along pieces. Gives them back in order, each starting where the last one ended. */
interface Chain {
  pieces: Piece[];
  closed: boolean;
}

/** Which ends are the same place: a number for every end of every piece (2i is `a`, 2i+1 is `b`). */
function places(pieces: Piece[], tol: number): number[] {
  const ends = pieces.flatMap((p) => [p.a, p.b]);
  const up = ends.map((_, i) => i);
  const find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i])));
  const tree = new RBush<BBox & { i: number }>().load(ends.map((p, i) => ({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y, i })));
  const near = (p: Vec2, d: number) => tree.search({ minX: p.x - d, minY: p.y - d, maxX: p.x + d, maxY: p.y + d }).filter((o) => dist(ends[o.i], p) <= d);
  ends.forEach((p, i) => near(p, JOIN).forEach((o) => (up[find(o.i)] = find(i))));
  if (tol > JOIN) {
    // Only ends that meet nothing yet: the nearest other one, and never the two ends of one short piece.
    const count = new Map<number, number>();
    ends.forEach((_, i) => count.set(find(i), (count.get(find(i)) ?? 0) + 1));
    const loose = ends.map((_, i) => i).filter((i) => count.get(find(i)) === 1);
    const isLoose = new Set(loose);
    const pairs = loose.flatMap((i) => near(ends[i], tol).filter((o) => o.i > i && isLoose.has(o.i) && (o.i >> 1 !== i >> 1 || dist(pieces[i >> 1].a, pieces[i >> 1].b) > tol * 2 || pieces[i >> 1].bulge)).map((o) => ({ i, j: o.i, d: dist(ends[i], ends[o.i]) })));
    for (const { i, j } of pairs.sort((a, b) => a.d - b.d)) {
      if (!isLoose.has(i) || !isLoose.has(j)) continue;
      isLoose.delete(i);
      isLoose.delete(j);
      up[find(j)] = find(i);
    }
  }
  return ends.map((_, i) => find(i));
}

/**
 * The end of `p` and the start of `q` in one point, without turning a straight edge: a line gets longer or shorter in
 * its own direction. Where that can't be, a short line fills the gap.
 */
function meet(p: Piece, q: Piece): [Piece, ...Piece[]] {
  const gap = dist(p.b, q.a);
  if (gap <= JOIN) return [{ ...p, b: q.a }, q];
  /** The line still runs the same way and has some length. */
  const keeps = (o: Piece, a: Vec2, b: Vec2) => dot(sub(b, a), sub(o.b, o.a)) > 0 && dist(a, b) > JOIN;
  const off = (o: Piece, x: Vec2) => Math.abs(cross(normalize(sub(o.b, o.a)), sub(x, o.a)));
  // Two lines in line with each other, or a line that points at the end of an arc.
  if (!p.bulge && off(p, q.a) <= JOIN && keeps(p, p.a, q.a)) return [{ ...p, b: q.a }, q];
  if (!q.bulge && off(q, p.b) <= JOIN && keeps(q, p.b, q.b)) return [p, { ...q, a: p.b }];
  if (!p.bulge && !q.bulge) {
    const [d, e] = [normalize(sub(p.b, p.a)), normalize(sub(q.b, q.a))];
    const x = Math.abs(cross(d, e)) > 1e-6 ? add(p.b, scale(d, cross(sub(q.a, p.b), e) / cross(d, e))) : null;
    // A corner far from the gap would be one that nobody drew.
    if (x && dist(x, p.b) <= gap * 2 && dist(x, q.a) <= gap * 2 && keeps(p, p.a, x) && keeps(q, x, q.b)) return [{ ...p, b: x }, { ...q, a: x }];
  }
  return [p, pieceOf(p.id, p.b, q.a), q];
}

function chainsOf(pieces: Piece[], tol: number): { chains: Chain[]; forks: { at: Vec2; ids: Id[] }[] } {
  const place = places(pieces, tol);
  const at = new Map<number, number[]>();
  place.forEach((p, end) => at.set(p, [...(at.get(p) ?? []), end]));
  const used = new Uint8Array(pieces.length);
  const other = (end: number) => end ^ 1;
  const chains: Chain[] = [];
  /** From an end outwards, over places where just two ends meet. */
  const follow = (from: number): { list: Piece[]; last: number } => {
    const list: Piece[] = [];
    let end = from;
    for (;;) {
      const i = end >> 1;
      if (used[i]) break;
      used[i] = 1;
      list.push(end & 1 ? flip(pieces[i]) : pieces[i]);
      const there = at.get(place[other(end)])!;
      if (there.length !== 2) return { list, last: other(end) };
      end = there[0] === other(end) ? there[1] : there[0];
    }
    return { list, last: -1 };
  };
  const take = (start: number) => {
    const { list, last } = follow(start);
    if (!list.length) return;
    const closed = last < 0 || (list.length > 1 && place[last] === place[start]);
    // Ends that were a little apart now are one point.
    const out = [list[0]];
    for (const next of list.slice(1)) out.push(...meet(out.pop()!, next));
    if (closed && out.length === 1) {
      if (dist(out[0].a, out[0].b) > JOIN) out.push(pieceOf(out[0].id, out[0].b, out[0].a));
      else out[0] = { ...out[0], b: out[0].a };
    } else if (closed) {
      const [end, ...rest] = meet(out.pop()!, out[0]);
      out[0] = rest.pop()!;
      out.push(end, ...rest);
    }
    chains.push({ pieces: out, closed });
  };
  // First from every place that isn't a plain joint, then the rings that are left.
  for (const [, ends] of at) if (ends.length !== 2) for (const e of ends) take(e);
  pieces.forEach((_, i) => take(2 * i));
  const forks = [...at.values()].filter((l) => l.length > 2).map((l) => ({ at: l[0] & 1 ? pieces[l[0] >> 1].b : pieces[l[0] >> 1].a, ids: [...new Set(l.map((e) => pieces[e >> 1].id))] }));
  return { chains, forks };
}

// ---------------------------------------------------------------- what is not cut

/** Groups the program drew as a picture or a table: views of a thing, not the thing at full size. */
function pictureGroups(doc: CadDocument): Map<Id, "table" | "panels" | "view"> {
  const out = new Map<Id, "table" | "panels" | "view">();
  for (const e of doc.entities) {
    const g = e.groups?.at(-1);
    if (!g) continue;
    if (e.kind === "text" && e.table) out.set(g, "table");
    else if (e.kind === "polyline" && (e.panels || e.panelDetails || e.panelFlats || e.panelView)) out.set(g, "panels");
    else if (e.kind === "polyline" && e.view3d) out.set(g, "view");
  }
  return out;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The outlines of one shape, each a list of prims. Loose pieces of a symbol or a wall are one list that isn't closed. */
function outlinesOf(e: Entity, ctx?: PrimContext): { prims: Prim[]; closed: boolean; ring?: Vec2[] }[] {
  if (e.kind === "polyline") {
    const straight = (points: Vec2[], bulges?: number[]) => (bulges?.some((b) => b) ? undefined : points);
    const outer = { prims: primsOf({ ...e, holes: undefined }, ctx), closed: e.closed && e.points.length > 1, ring: e.closed ? straight(e.points, e.bulges) : undefined };
    const holes = e.closed ? (e.holes ?? []).map((h, i) => ({ prims: primsOf({ ...e, points: h, bulges: e.holeBulges?.[i], holes: undefined }, ctx), closed: true, ring: straight(h, e.holeBulges?.[i]) })) : [];
    return [outer, ...holes];
  }
  const closed = e.kind === "circle" || e.kind === "rect" || e.kind === "polygon" || (e.kind === "ellipse" && isFullEllipse(e)) || (e.kind === "spline" && e.closed);
  return [{ prims: primsOf(e, ctx), closed }];
}

/** The circle that an outline of many equal short lines stands for: what older booleans and other programs leave of a round hole. */
function facetedCircle(ring: Vec2[]): { c: Vec2; r: number } | null {
  const n = ring.length;
  if (n < 8) return null;
  const c = { x: ring.reduce((s, p) => s + p.x, 0) / n, y: ring.reduce((s, p) => s + p.y, 0) / n };
  const r = ring.reduce((s, p) => s + dist(p, c), 0) / n;
  const side = 2 * r * Math.sin(Math.PI / n);
  const near = Math.max(1e-3, r * 1e-4);
  if (ring.some((p, i) => Math.abs(dist(p, c) - r) > near || Math.abs(dist(p, ring[(i + 1) % n]) - side) > near)) return null;
  // Fewer and longer sides are meant as they are: an octagon.
  return n >= 24 || r * (1 - Math.cos(Math.PI / n)) <= FACET_TOL ? { c, r } : null;
}

// ---------------------------------------------------------------- doubled and crossing lines

interface Laid extends BBox {
  prim: Prim;
  piece: Piece;
  chain: number;
  i: number;
}

/** How long two pieces run along each other, mm, and where. */
function shared(a: Prim, b: Prim): { len: number; at: Vec2 } | null {
  if (a.t === "seg" && b.t === "seg") {
    const len = dist(a.a, a.b);
    const d = scale(sub(a.b, a.a), 1 / len);
    if (Math.abs(cross(d, sub(b.a, a.a))) > JOIN || Math.abs(cross(d, sub(b.b, a.a))) > JOIN) return null;
    const [s, t] = [dot(d, sub(b.a, a.a)), dot(d, sub(b.b, a.a))];
    const [lo, hi] = [Math.max(0, Math.min(s, t)), Math.min(len, Math.max(s, t))];
    return hi - lo > JOIN * 2 ? { len: hi - lo, at: add(a.a, scale(d, (lo + hi) / 2)) } : null;
  }
  if (a.t !== "arc" || b.t !== "arc" || dist(a.c, b.c) > JOIN || Math.abs(a.r - b.r) > JOIN) return null;
  // Pieces are half circles at most, so they share one stretch or, end to end, none.
  let best: { len: number; at: Vec2 } | null = null;
  for (const from of [a.start, b.start]) {
    const [u, v] = [normAngle(from - a.start), normAngle(from - b.start)];
    const [inA, inB] = [u > TAU - 1e-9 ? 0 : u, v > TAU - 1e-9 ? 0 : v];
    const sweep = Math.min(a.sweep - inA, b.sweep - inB);
    if (sweep * a.r > JOIN * 2 && (!best || sweep * a.r > best.len)) best = { len: sweep * a.r, at: primPoint(a, from + sweep / 2) };
  }
  return best;
}

const key = (p: Piece) => {
  const q = (v: number) => Math.round(v / JOIN);
  const m = primPoint(primOf(p), p.bulge ? bulgeArc(p.a, p.b, p.bulge).start + (2 * Math.abs(Math.atan(p.bulge))) : 0.5);
  return [[q(p.a.x), q(p.a.y)].join(), [q(p.b.x), q(p.b.y)].join()].sort().join("|") + `|${q(m.x)},${q(m.y)}`;
};

// ---------------------------------------------------------------- all together

export const flatPath = (p: CutPath): Vec2[] =>
  p.points.flatMap((a, i) => {
    const b = p.points[(i + 1) % p.points.length];
    if (!a.bulge) return [a];
    const arc = bulgeArc(a, b, a.bulge);
    const n = Math.max(2, Math.ceil(arc.sweep / 0.2));
    return Array.from({ length: n }, (_, k) => primPoint(arc, a.bulge! > 0 ? arc.start + (arc.sweep * k) / n : arc.start + arc.sweep * (1 - k / n)));
  });

/** Length and width over all of an outline with two straight sides and two half circles, or null. */
function slotSize(p: CutPath): { length: number; width: number } | null {
  if (!p.closed || p.circle) return null;
  const arcs = p.points.flatMap((a, i) => (a.bulge ? [bulgeArc(a, p.points[(i + 1) % p.points.length], a.bulge)] : []));
  const ends: { c: Vec2; r: number; sweep: number }[] = [];
  // A half circle may come in two quarters.
  for (const { c, r, sweep } of arcs) {
    const same = ends.find((e) => dist(e.c, c) <= JOIN && Math.abs(e.r - r) <= JOIN);
    if (same) same.sweep += sweep;
    else ends.push({ c, r, sweep });
  }
  if (ends.length !== 2 || Math.abs(ends[0].r - ends[1].r) > JOIN || ends.some((e) => Math.abs(e.sweep - Math.PI) > 0.01)) return null;
  const { r } = ends[0];
  const between = dist(ends[0].c, ends[1].c);
  return Math.abs(areaOf(p) - (Math.PI * r * r + between * 2 * r)) <= 0.01 * r * r ? { length: between + 2 * r, width: 2 * r } : null;
}

/** Every kind of closed shape with its size over all and where it lies, to compare with what was asked for. */
export function sizesOf(paths: CutPath[], layers: Layer[], say: (mm: number) => string): string[] {
  const kinds = new Map<string, Vec2[]>();
  for (const path of paths) {
    if (!path.closed) continue;
    // The size that was asked for is the one without the extra room in its corners.
    const { points, bulges, count: relieved } = path.circle ? { ...path, bulges: undefined, count: 0 } : withoutRelief({ points: path.points, bulges: path.points.map((q) => q.bulge ?? 0) });
    const p = relieved ? { ...path, points: points.map(({ x, y }, i) => ({ x, y, ...(bulges?.[i] ? { bulge: bulges[i] } : {}) })) } : path;
    const b = flatPath(p).concat(p.points).map((q) => ({ minX: q.x, minY: q.y, maxX: q.x, maxY: q.y })).reduce(unionBox);
    const cut = layers.find((l) => l.id === p.layerId)?.cut;
    const slot = slotSize(p);
    const shape = p.circle ? `round, ${say(p.circle.r * 2)} across` : slot ? `slot with round ends, ${say(slot.length)} long over all and ${say(slot.width)} wide` : `${say(b.maxX - b.minX)} x ${say(b.maxY - b.minY)}`;
    const what = p.shallow ? `${cut!.kind}${cut!.depth ? ` ${say(cut!.depth)} deep` : ""}` : p.depth! % 2 ? "hole" : "part";
    const key = `${what}: ${shape}${relieved ? `, with extra room in ${count(relieved, "corner")}` : ""}`;
    kinds.set(key, [...(kinds.get(key) ?? []), p.circle ? p.circle.c : { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }]);
  }
  return [...kinds].map(([key, at]) => `${at.length > 1 ? `${at.length} x ` : ""}${key}, middle at ${at.slice(0, 6).map((c) => `(${say(c.x)}, ${say(c.y)})`).join(", ")}${at.length > 6 ? " and more" : ""}`);
}

/** What an outline encloses, mm², arcs counted exactly. */
function areaOf(p: CutPath): number {
  if (p.circle) return Math.PI * p.circle.r ** 2;
  return Math.abs(
    p.points.reduce((sum, a, i) => {
      const b = p.points[(i + 1) % p.points.length];
      const turn = 4 * Math.atan(a.bulge ?? 0);
      const r = a.bulge ? dist(a, b) / 2 / Math.sin(turn / 2) : 0;
      return sum + cross(a, b) / 2 + (r * r * (turn - Math.sin(turn))) / 2;
    }, 0),
  );
}

/** How far from square an edge may be over its whole length, mm, before it is pointed out. */
const SQUARE = 0.02;
/** An edge that is off by no more than this was hardly meant to slant, degrees. */
const NEARLY = 2;

/**
 * Straight edges of an outline that aren't square to its other ones: a corner that was left out makes one, and the
 * outline is closed all the same. The outline may lie at any angle; most of its length says what is square.
 * `step` and `full` are the corners that a point between the two ends would make: cut out in a square step, or not cut.
 */
function slantsOf(p: CutPath): { a: Vec2; b: Vec2; off: number; step: Vec2; full: Vec2 }[] {
  if (!p.closed || p.circle) return [];
  const edges = p.points.map((a, i) => ({ a, b: p.points[(i + 1) % p.points.length], arc: !!a.bulge })).filter((e) => !e.arc).map((e) => ({ ...e, len: dist(e.a, e.b), dir: Math.atan2(e.b.y - e.a.y, e.b.x - e.a.x) }));
  /** Angle to the nearest square direction, radians. */
  const from = (dir: number, main: number) => dir - main - Math.round((dir - main) / (Math.PI / 2)) * (Math.PI / 2);
  const square = (e: (typeof edges)[number], main: number) => e.len * Math.abs(Math.sin(from(e.dir, main))) <= SQUARE;
  let best = { len: 0, main: 0 };
  // The long edges say it; short ones of a many-sided curve needn't be tried.
  for (const { dir } of [{ dir: 0 }, ...[...edges].sort((x, y) => y.len - x.len).slice(0, 12)]) {
    const len = edges.reduce((s, e) => s + (square(e, dir) ? e.len : 0), 0);
    if (len > best.len + JOIN) best = { len, main: dir };
  }
  const all = edges.reduce((s, e) => s + e.len, 0);
  // With hardly any square edges it is a shape of its own, such as a hexagon or a traced curve.
  if (best.len < all / 2) return [];
  const turn = turnOf(p);
  const along = { x: Math.cos(best.main), y: Math.sin(best.main) };
  return edges.filter((e) => e.len > 1 && !square(e, best.main)).map((e) => {
    const v = sub(e.b, e.a);
    const one = add(e.a, scale(along, dot(v, along)));
    const other = sub(add(e.a, e.b), one);
    const [step, full] = cross(v, sub(one, e.a)) * turn > 0 ? [one, other] : [other, one];
    return { a: e.a, b: e.b, off: Math.abs((from(e.dir, best.main) * 180) / Math.PI), step, full };
  });
}

/**
 * Outlines that hold other shapes, as the outside of a part does, but lie on a layer that isn't cut through, with no
 * part around them. The part would never come out of the sheet. An engraved frame around engraved shapes may be all
 * there is to do on a sheet that is cut already, so that one passes; a recess that reaches over the edge does, too.
 */
function uncutOutlines(paths: CutPath[], layers: Map<Id, Layer>, place: (p: Vec2) => string): CutNote[] {
  const shapes = paths.filter((p) => p.closed).map((p) => {
    const flat = flatPath(p);
    return { p, flat, area: areaOf(p), box: flat.map((q) => ({ minX: q.x, minY: q.y, maxX: q.x, maxY: q.y })).reduce(unionBox) };
  });
  type Shape = (typeof shapes)[number];
  const within = (o: Shape, s: Shape) => o !== s && o.area < s.area - JOIN && o.box.minX >= s.box.minX - JOIN && o.box.maxX <= s.box.maxX + JOIN && o.box.minY >= s.box.minY - JOIN && o.box.maxY <= s.box.maxY + JOIN && pointInRing(interiorPoint(o.flat), s.flat);
  const touch = (o: Shape, s: Shape) => o.box.minX < s.box.maxX && o.box.maxX > s.box.minX && o.box.minY < s.box.maxY && o.box.maxY > s.box.minY;
  return shapes.flatMap((s): CutNote[] => {
    if (!s.p.shallow) return [];
    const inside = shapes.filter((o) => within(o, s));
    const layer = layers.get(s.p.layerId)!;
    if (!inside.some((o) => !o.p.shallow || layer.cut?.kind !== "engrave")) return [];
    if (shapes.some((o) => !o.p.shallow && o !== s && touch(o, s) && !within(o, s))) return [];
    return [{ type: "outline", ids: s.p.ids, at: s.p.points[0], message: `The outline around ${count(inside.length, "other shape")}, near ${place(s.p.points[0])}, is on layer "${layer.name}", which is set to ${layer.cut!.kind}. It is not cut through, so the part never comes out of the sheet.` }];
  });
}

/** Shapes to engrave or recess, and nothing at all to cut out: right for a sheet that is cut already, else the part is missing. */
function nothingCut(paths: CutPath[], layers: Map<Id, Layer>): CutNote[] {
  if (!paths.length || paths.some((p) => !p.shallow)) return [];
  const names = [...new Set(paths.map((p) => p.layerId))].map((id) => layers.get(id)!).map((l) => `"${l.name}" (${l.cut!.kind})`);
  return [{ type: "uncut", ids: [], at: paths[0].points[0] ?? paths[0].circle!.c, message: `Nothing is cut through: every shape is on ${names.length === 1 ? "layer" : "the layers"} ${names.join(", ")}, so no part comes out of the sheet.` }];
}

/** An engraved line this short is no line to fold along, mm. */
const FOLD_LINE = 20;
/** Lines to fold along that lie on the edge of the part, where nothing is left to fold: the outline has the size of the face. */
function foldsOnEdge(paths: CutPath[], layers: Map<Id, Layer>, place: (p: Vec2) => string): CutNote[] {
  const edges = (p: CutPath) => (p.circle ? [] : p.points.flatMap((a, i) => { const b = p.points[i + 1] ?? (p.closed ? p.points[0] : null); return b && !a.bulge ? [{ a, b }] : []; }));
  const cut = paths.filter((p) => p.closed && !p.shallow).flatMap(edges);
  const on = paths.filter((p) => p.shallow && layers.get(p.layerId)?.cut?.kind === "engrave").flatMap((p) => edges(p).flatMap(({ a, b }) => {
    const l = dist(a, b);
    if (l < FOLD_LINE) return [];
    const u = scale(sub(b, a), 1 / l);
    const shared = cut.reduce((s, e) => {
      if (Math.abs(cross(u, sub(e.a, a))) > 0.1 || Math.abs(cross(u, sub(e.b, a))) > 0.1) return s;
      const [q, r] = [dot(u, sub(e.a, a)), dot(u, sub(e.b, a))];
      return s + Math.max(0, Math.min(l, Math.max(q, r)) - Math.max(0, Math.min(q, r)));
    }, 0);
    return shared > l / 2 ? [{ p, a, b }] : [];
  }));
  if (!on.length) return [];
  return [{ type: "fold", ids: [...new Set(on.flatMap((x) => x.p.ids))], at: on[0].a, message: `${count(on.length, "engraved line lies", "engraved lines lie")} on the edge that is cut, such as the one from ${place(on[0].a)} to ${place(on[0].b)}. Nothing is left there to fold: a panel that folds back has to be larger than its face on every side that folds.` }];
}

/** 1 when the points of an outline run counter-clockwise, else -1. */
export function turnOf(p: CutPath): 1 | -1 {
  const flat = flatPath(p);
  return flat.reduce((s, a, i) => s + cross(a, flat[(i + 1) % flat.length]), 0) > 0 ? 1 : -1;
}

/**
 * Round ends that go on as a straight edge: both ends of the edge lie on the circle of the arc beside it. The end of a
 * slot is that when only half of it was given as an arc. `via` is where the arc would have gone on. An edge with the
 * same circle on both sides is a flat on something round, such as a D-shaped hole.
 */
function halfRounds(p: CutPath): { a: Vec2; b: Vec2; via: Vec2 }[] {
  if (!p.closed || p.circle) return [];
  const n = p.points.length;
  const arcAt = (i: number) => {
    const a = p.points[(i + n) % n];
    return a.bulge ? { ...bulgeArc(a, p.points[(i + 1 + n) % n], a.bulge), left: a.bulge > 0 } : null;
  };
  return p.points.flatMap((a, i) => {
    const b = p.points[(i + 1) % n];
    if (a.bulge || dist(a, b) <= 1) return [];
    const [before, after] = [arcAt(i - 1), arcAt(i + 1)];
    const on = (c: typeof before) => !!c && Math.abs(dist(a, c.c) - c.r) <= SQUARE && Math.abs(dist(b, c.c) - c.r) <= SQUARE;
    if (on(before) === on(after)) return [];
    const { c, r, left } = (on(before) ? before : after)!;
    const start = Math.atan2(a.y - c.y, a.x - c.x);
    const end = Math.atan2(b.y - c.y, b.x - c.x);
    const middle = left ? start + normAngle(end - start) / 2 : start - normAngle(start - end) / 2;
    return [{ a, b, via: { x: c.x + r * Math.cos(middle), y: c.y + r * Math.sin(middle) } }];
  });
}

/**
 * What a round cutter would get wrong although every outline is whole. The cutter runs beside the line, on the side of
 * the waste: around a part on its outside, in a hole on its inside. So from points along every line it is measured
 * straight across how far the next line is: on the waste side the cutter must fit, on the other side material must stay.
 */
function cutterNotes(paths: CutPath[], laid: Laid[], tree: RBush<Laid>, layers: Map<Id, Layer>, cutter: number | undefined, say: (mm: number) => string): CutNote[] {
  const place = (p: Vec2) => `(${say(p.x)}, ${say(p.y)})`;
  const nameOf = (id: Id) => layers.get(id)?.name ?? "";
  const width = cutter ?? USUAL_CUTTER;
  const out: CutNote[] = [];
  const both = (a: number, b: number) => [...new Set([...paths[a].ids, ...paths[b].ids])];

  // A closed shape on another layer that lies over the edge of a part: a groove, if it isn't cut through.
  const depths = new Map<Id, { ids: Set<Id>; at: Vec2; over?: Id }>();
  const shallow = new Set<number>(paths.flatMap((p, i) => (p.shallow ? [i] : [])));
  const kindOf = (p: CutPath) => layers.get(p.layerId)?.cut?.kind;
  const sounds = (p: CutPath) => !kindOf(p) && SHALLOW_NAME.test(nameOf(p.layerId));
  for (const x of laid) {
    for (const y of tree.search({ minX: x.minX - JOIN, minY: x.minY - JOIN, maxX: x.maxX + JOIN, maxY: x.maxY + JOIN })) {
      const [p, q] = [paths[x.chain], paths[y.chain]];
      if (y.chain <= x.chain || p.layerId === q.layerId || !p.closed || !q.closed || p.shallow || q.shallow) continue;
      const over = shared(x.prim, y.prim);
      const at = over?.at ?? intersectPrims(x.prim, y.prim).find((h) => primContains(x.prim, h.u1) && primContains(y.prim, h.u2) && ![x.piece.a, x.piece.b, y.piece.a, y.piece.b].some((e) => dist(e, h.point) <= JOIN * 2))?.point;
      if (!at) continue;
      const [sp, sq] = [sounds(p), sounds(q)];
      const upper = sp !== sq ? (sp ? x.chain : y.chain) : areaOf(p) < areaOf(q) ? x.chain : y.chain;
      const layerId = paths[upper].layerId;
      shallow.add(upper);
      const d = depths.get(layerId) ?? { ids: new Set<Id>(), at, over: paths[upper === x.chain ? y.chain : x.chain].layerId };
      paths[upper].ids.forEach((id) => d.ids.add(id));
      depths.set(layerId, d);
    }
  }
  paths.forEach((p, i) => {
    if (!p.closed || !sounds(p)) return;
    shallow.add(i);
    const d = depths.get(p.layerId) ?? { ids: new Set<Id>(), at: p.points[0] };
    p.ids.forEach((id) => d.ids.add(id));
    depths.set(p.layerId, d);
  });
  for (const [layerId, d] of depths)
    out.push({
      type: "depth",
      ids: [...d.ids],
      at: d.at,
      message: `${d.over ? `What is on layer "${nameOf(layerId)}" lies over the edge of a part on layer "${nameOf(d.over)}" near ${place(d.at)}.` : `Layer "${nameOf(layerId)}" sounds like work that doesn't go all the way through.`} ${layers.get(layerId)?.cut?.kind ? "Both are cut all the way through, so it opens or splits the part." : "It counts as cut all the way through, which would open or split the part. For a groove, set the layer to pocket or engrave and give its depth."}`,
    });

  for (const l of layers.values()) {
    const on = paths.filter((p) => p.layerId === l.id);
    if (!on.length) continue;
    const ids = on.flatMap((p) => p.ids);
    if ((l.cut?.kind === "pocket" || l.cut?.kind === "engrave") && !l.cut.depth) out.push({ type: "depth", ids, at: on[0].points[0], message: `Layer "${l.name}" is set to ${l.cut.kind}, but not how deep. Give its depth.` });
    const odd = l.cut?.kind === "drill" ? on.filter((p) => !p.circle) : [];
    if (odd.length) out.push({ type: "drill", ids: odd.flatMap((p) => p.ids), at: odd[0].points[0], message: `Layer "${l.name}" is set to drill, but ${count(odd.length, "shape on it is", "shapes on it are")} not a round hole.` });
  }

  /** 1 when the waste lies to the left of an outline as its points run, -1 to the right. */
  const waste = paths.map((p) => {
    if (!p.closed || (p.shallow && kindOf(p) !== "pocket")) return 0;
    const turn = turnOf(p);
    return p.shallow || p.depth! % 2 ? turn : -turn;
  });
  const near = new Map<string, { type: "slot" | "space" | "thin"; d: number; at: Vec2; a: number; b: number }>();
  const look = (x: Laid, from: Vec2, dir: Vec2, side: "waste" | "material", reach: number) => {
    if (reach <= JOIN * 2) return;
    const ray: Prim = { t: "seg", a: from, b: add(from, scale(dir, reach)) };
    const b = primBBox(ray)!;
    let best: { d: number; y: Laid } | null = null;
    for (const y of tree.search(b)) {
      const last = paths[y.chain].points.length - 1;
      const step = Math.abs(x.i - y.i);
      if (!paths[y.chain].closed || (paths[x.chain].shallow ? y.chain !== x.chain : shallow.has(y.chain)) || (y.chain === x.chain && (step <= 1 || step === last))) continue;
      for (const h of intersectPrims(ray, y.prim)) {
        if (!primContains(ray, h.u1) || !primContains(y.prim, h.u2)) continue;
        const d = dist(from, h.point);
        if (d > JOIN * 2 && d < reach - JOIN && (!best || d < best.d)) best = { d, y };
      }
    }
    if (!best) return;
    const [a, c] = [x.chain, best.y.chain].sort((p, q) => p - q);
    const type = side === "material" ? "thin" : a === c ? "slot" : "space";
    const k = `${type} ${a} ${c}`;
    const old = near.get(k);
    if (!old || best.d < old.d) near.set(k, { type, d: best.d, at: add(from, scale(dir, best.d / 2)), a, b: c });
  };
  for (const x of laid) {
    const w = waste[x.chain];
    const pocket = !!paths[x.chain].shallow;
    if (!w || (shallow.has(x.chain) && !pocket)) continue;
    const arc = x.prim.t === "arc" ? x.prim : null;
    const length = arc ? arc.r * arc.sweep : dist(x.piece.a, x.piece.b);
    const reach = Math.max(width, THIN);
    // Most lines have nothing near them but their own neighbours.
    if (!tree.search({ minX: x.minX - reach, minY: x.minY - reach, maxX: x.maxX + reach, maxY: x.maxY + reach }).some((y) => y !== x)) continue;
    // Beside an arc the nearest place can be anywhere on it, so it is looked at every few degrees.
    const n = arc ? Math.max(4, Math.ceil(arc.sweep / 0.06)) : Math.max(1, Math.min(24, Math.ceil(length / Math.max(2, width))));
    for (let k = 0; k < n; k++) {
      const f = (k + 0.5) / n;
      const at = arc ? primPoint(arc, arc.start + arc.sweep * f) : add(x.piece.a, scale(sub(x.piece.b, x.piece.a), f));
      const along = arc ? scale({ x: arc.c.y - at.y, y: at.x - arc.c.x }, Math.sign(x.piece.bulge) / arc.r) : normalize(sub(x.piece.b, x.piece.a));
      const left = { x: -along.y, y: along.x };
      look(x, at, scale(left, w), "waste", width);
      if (!pocket) look(x, at, scale(left, -w), "material", THIN);
    }
  }
  const found = [...near.values()].sort((p, q) => p.d - q.d);
  for (const f of found) {
    if (f.type === "slot" && cutter) out.push({ type: "slot", ids: paths[f.a].ids, at: f.at, message: `A slot, notch or pocket is only ${say(f.d)} wide near ${place(f.at)}: a cutter of ${say(cutter)} doesn't fit in.` });
    if (f.type === "space") out.push({ type: "space", ids: both(f.a, f.b), at: f.at, message: `Two parts are only ${say(f.d)} apart near ${place(f.at)}: ${cutter ? `a cutter of ${say(cutter)}` : `a usual router cutter (${say(width)})`} would cut into one of them. Move them further apart.` });
    if (f.type === "thin") out.push({ type: "thin", ids: both(f.a, f.b), at: f.at, message: `Only ${say(f.d)} of material is left near ${place(f.at)}, which breaks out easily.` });
  }
  if (!cutter) return out;

  const small = paths.filter((p, i) => p.circle && kindOf(p) !== "drill" && (kindOf(p) === "pocket" || (p.depth! % 2 && !shallow.has(i))) && p.circle.r * 2 < cutter - JOIN);
  if (small.length) out.push({ type: "drill", ids: small.flatMap((p) => p.ids), at: small[0].circle!.c, message: `${count(small.length, "round hole is", "round holes are")} narrower than the cutter of ${say(cutter)}: ${small.length === 1 ? "it has" : "they have"} to be drilled.` });
  const corners: { at: Vec2; ids: Id[] }[] = [];
  // Where a groove runs out over the edge of its part, its corners lie in the open.
  const parts = paths.filter((p) => p.closed && !p.shallow && p.depth === 0).map(flatPath);
  const inPart = (q: Vec2) => !parts.length || (parts.some((ring) => pointInRing(q, ring)) && !tree.search({ minX: q.x - JOIN, minY: q.y - JOIN, maxX: q.x + JOIN, maxY: q.y + JOIN }).some((o) => !paths[o.chain].shallow && closestOnPrim(o.prim, q).distance <= JOIN));
  const pieces = new Map(laid.map((x) => [`${x.chain} ${x.i}`, x]));
  for (const x of laid) {
    const w = waste[x.chain];
    if (!w || (shallow.has(x.chain) && !paths[x.chain].shallow) || paths[x.chain].circle) continue;
    const y = pieces.get(`${x.chain} ${(x.i + 1) % paths[x.chain].points.length}`);
    if (!y) continue;
    const tight = x.prim.t === "arc" && x.piece.bulge * w > 0 && x.prim.r < cutter / 2 - JOIN;
    if (tight) corners.push({ at: primPoint(x.prim, (x.prim as { start: number; sweep: number }).start + (x.prim as { sweep: number }).sweep / 2), ids: [x.piece.id] });
    if (cornerTurn(x.piece, y.piece) * w > SHARP && (!paths[x.chain].shallow || inPart(x.piece.b))) corners.push({ at: x.piece.b, ids: [x.piece.id, y.piece.id] });
  }
  if (corners.length) out.push({ type: "corner", ids: [...new Set(corners.flatMap((c) => c.ids))], at: corners[0].at, message: `${count(corners.length, "inside corner is", "inside corners are")} sharper than a round cutter can cut, the first at ${place(corners[0].at)}. A cutter of ${say(cutter)} leaves them round, with a radius of ${say(cutter / 2)}. That matters only where another part has to fit in.` });
  return out;
}

export function cutPaths(doc: CadDocument, ctx: PrimContext | undefined, choice: CutChoice = {}): CutResult {
  const say = choice.say ?? ((mm: number) => `${+mm.toFixed(2)} mm`);
  const place = (p: Vec2) => `(${say(p.x)}, ${say(p.y)})`;
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  const tol = Math.max(JOIN, Math.min(choice.gap ?? 0, MAX_GAP));
  const problems: CutProblem[] = [];
  const pictures = pictureGroups(doc);
  const cutOf = (id: Id) => layers.get(id)?.cut;
  /** Engraving follows lines: they may be open, meet and cross. */
  const free = (id: Id) => cutOf(id)?.kind === "engrave";

  const goes = (e: Entity, l: Layer | undefined) => {
    if (e.bufferOf || e.kind === "guide" || !l) return false;
    if (choice.ids) return choice.ids.has(e.id);
    if (choice.layers) return choice.layers.has(l.id);
    return l.visible && !l.frozen && l.plot !== false;
  };
  const text: Id[] = [];
  const out: Record<"table" | "panels" | "view" | "look", Id[]> = { table: [], panels: [], view: [], look: [] };
  const dashed: Id[] = [];
  const reliefs = new Set<Id>();
  const slits = new Set<Id>();
  const faceted: Id[] = [];
  /** Shapes that are closed by themselves, and the rest, by layer. */
  const rings = new Map<Id, Chain[]>();
  const loose = new Map<Id, Piece[]>();
  for (const e of doc.entities) {
    const layer = layers.get(e.layerId);
    if (!goes(e, layer)) continue;
    const group = e.groups?.map((g) => pictures.get(g)).find((g) => g);
    if (group) {
      out[group].push(e.id);
      continue;
    }
    if (e.kind === "text" || e.kind === "dimension") {
      text.push(e.id);
      continue;
    }
    if (e.revision !== undefined || !hasOutline(e) || (e.kind === "polygon" && (e.mask || e.picture))) {
      out.look.push(e.id);
      continue;
    }
    if ((e.style?.dash ?? layer!.dash ?? "solid") !== "solid" && !(free(e.layerId) && e.tags?.includes(FOLD_LINE_TAG))) dashed.push(e.id);
    // Made for the inside corners of a folded panel: a hole over its edge, and a cut from there.
    if (e.tags?.includes(RELIEF_TAG)) reliefs.add(e.id);
    if (e.tags?.includes(SLIT_TAG)) slits.add(e.id);
    for (const { prims, closed, ring } of outlinesOf(e, ctx)) {
      const round = ring && facetedCircle(ring);
      if (round) faceted.push(e.id);
      const pieces = piecesOf(round ? [{ t: "arc", c: round.c, r: round.r, start: 0, sweep: TAU }] : prims, e.id);
      if (!pieces.length) continue;
      if (closed && pieces.length > 1) {
        const { chains } = chainsOf(pieces, JOIN);
        // An outline that touches itself comes apart here; the lines go with the loose ones then.
        if (chains.length === 1 && chains[0].closed) {
          rings.set(e.layerId, [...(rings.get(e.layerId) ?? []), chains[0]]);
          continue;
        }
      }
      loose.set(e.layerId, [...(loose.get(e.layerId) ?? []), ...pieces]);
    }
  }

  // Lines that are drawn twice on one layer go in once. On two layers it may be meant, so that is only said.
  const seen = new Map<string, { layer: Id; id: Id }>();
  const twice = new Set<Id>();
  const across = new Map<string, { a: Id; b: Id; at: Vec2 }>();
  const isNew = (p: Piece, layerId: Id) => {
    const old = seen.get(`${layerId} ${key(p)}`);
    if (old && old.id !== p.id) return false;
    const any = seen.get(key(p));
    if (any && any.layer !== layerId && !endsInside(cutOf(any.layer)) && !endsInside(cutOf(layerId))) across.set(`${any.id} ${p.id}`, { a: any.id, b: p.id, at: p.a });
    return !old;
  };
  const note = (p: Piece, layerId: Id) => {
    const at = { layer: layerId, id: p.id };
    seen.set(`${layerId} ${key(p)}`, at);
    if (!seen.has(key(p))) seen.set(key(p), at);
  };
  const chains: (Chain & { layerId: Id })[] = [];
  const forks: { at: Vec2; ids: Id[] }[] = [];
  const closedGaps: { at: Vec2; d: number; ids: Id[] }[] = [];
  for (const layer of doc.layers) {
    for (const c of rings.get(layer.id) ?? []) {
      const fresh = c.pieces.map((p) => isNew(p, layer.id));
      if (fresh.some((x) => x)) chains.push({ ...c, layerId: layer.id });
      else twice.add(c.pieces[0].id);
      for (const p of c.pieces) note(p, layer.id);
    }
    const pieces = (loose.get(layer.id) ?? []).filter((p) => {
      const fresh = isNew(p, layer.id);
      if (!fresh) twice.add(p.id);
      note(p, layer.id);
      return fresh;
    });
    const joined = chainsOf(pieces, tol);
    if (!free(layer.id)) forks.push(...joined.forks);
    if (tol > JOIN) {
      const now = places(pieces, tol);
      const before = places(pieces, JOIN);
      const byPlace = new Map<number, number[]>();
      now.forEach((p, i) => byPlace.set(p, [...(byPlace.get(p) ?? []), i]));
      for (const [i, j] of byPlace.values()) {
        if (j === undefined || before[i] === before[j]) continue;
        const end = (k: number) => (k & 1 ? pieces[k >> 1].b : pieces[k >> 1].a);
        closedGaps.push({ at: end(i), d: dist(end(i), end(j)), ids: [...new Set([pieces[i >> 1].id, pieces[j >> 1].id])] });
      }
    }
    chains.push(...joined.chains.map((c) => ({ ...c, layerId: layer.id })));
  }

  const paths = chains.map(({ pieces, closed, layerId }): CutPath => {
    const points = pieces.map((p) => ({ ...p.a, ...(p.bulge ? { bulge: p.bulge } : {}) }));
    const circle = closed ? circleOf(pieces.map((p) => p.a), pieces.map((p) => p.bulge)) : null;
    if (!closed) points.push({ ...pieces[pieces.length - 1].b });
    return { layerId, closed, points, ids: [...new Set(pieces.map((p) => p.id))], ...(circle ? { circle } : {}), ...(endsInside(cutOf(layerId)) ? { shallow: true as const } : {}) };
  });

  // Ends that meet nothing. Where three lines meet, it can't be told which of them is the outline.
  const forkIds = new Set(forks.flatMap((f) => f.ids));
  for (const f of forks) problems.push({ type: "open", ids: f.ids, at: f.at, message: `${f.ids.length > 2 ? count(f.ids.length, "shape") : "Several lines"} meet in one point at ${place(f.at)}, so it can't be told which lines are the outline. Every outline needs its own lines, and each end may meet only one other end.` });
  const ends = paths.flatMap((p, i) => (p.closed || free(p.layerId) ? [] : [p.points[0], p.points[p.points.length - 1]].map((at) => ({ i, at }))));
  const looseAt = new RBush<BBox & { i: number; at: Vec2 }>().load(ends.map(({ i, at }) => ({ minX: at.x, minY: at.y, maxX: at.x, maxY: at.y, i, at })));
  const size = (p: CutPath) => p.points.reduce((s, q) => Math.max(s, Math.abs(q.x - p.points[0].x), Math.abs(q.y - p.points[0].y)), 0);
  paths.forEach((p, i) => {
    if (p.closed || free(p.layerId) || p.ids.every((id) => slits.has(id)) || p.ids.some((id) => forkIds.has(id))) return;
    const [a, b] = [p.points[0], p.points[p.points.length - 1]];
    const reach = Math.max(1, size(p) / 10);
    const next = [a, b]
      .flatMap((end) => looseAt.search({ minX: end.x - reach, minY: end.y - reach, maxX: end.x + reach, maxY: end.y + reach }).filter((o) => o.at !== end).map((o) => ({ end, i: o.i, d: dist(o.at, end) })))
      .filter((o) => o.d <= reach)
      .sort((x, y) => x.d - y.d)[0];
    // The other side of the gap says the same again.
    if (next && next.i < i && !paths[next.i].closed && dist(a, b) > reach) {
      const back = problems.find((q) => q.type === "open" && q.at && dist(q.at, next.end) <= next.d + JOIN);
      if (back) return void (back.ids = [...new Set([...back.ids, ...p.ids])]);
    }
    problems.push({
      type: "open",
      ids: next ? [...new Set([...p.ids, ...paths[next.i].ids])] : p.ids,
      at: next?.end ?? a,
      message: next ? `An outline is open at ${place(next.end)}: the gap to the next end is ${say(next.d)}.` : `A line is not part of a closed outline: it starts at ${place(a)} and ends at ${place(b)}. That is right only if it is meant to be engraved, scored or cut as a single line.`,
    });
  });

  // Lines on top of each other for a part of their length, and outlines that cross.
  const laid: Laid[] = chains.flatMap((c, chain) =>
    c.pieces.flatMap((piece, i): Laid[] => {
      const prim = primOf(piece);
      const b = primBBox(prim);
      return b ? [{ ...b, prim, piece, chain, i }] : [];
    }),
  );
  const tree = new RBush<Laid>().load(laid);
  const told = new Set<string>();
  for (const x of laid) {
    for (const y of tree.search({ minX: x.minX - JOIN, minY: x.minY - JOIN, maxX: x.maxX + JOIN, maxY: x.maxY + JOIN })) {
      if (y.chain < x.chain || (y.chain === x.chain && y.i <= x.i) || chains[x.chain].layerId !== chains[y.chain].layerId || free(chains[x.chain].layerId)) continue;
      const ids = [...new Set([x.piece.id, y.piece.id])];
      const pair = `${x.chain} ${y.chain}`;
      const over = shared(x.prim, y.prim);
      if (over) {
        if (told.has(`d ${pair}`)) continue;
        told.add(`d ${pair}`);
        problems.push({ type: "doubled", ids, at: over.at, message: `Two lines run on top of each other for ${say(over.len)} near ${place(over.at)}, so the machine would cut there twice.${ids.length > 1 ? " If two parts share an edge, move them apart by more than the width of the cutter." : ""}` });
        continue;
      }
      if (told.has(`x ${pair}`)) continue;
      const tip = (p: Vec2) => [x.piece.a, x.piece.b].some((q) => dist(p, q) <= JOIN * 2) || [y.piece.a, y.piece.b].some((q) => dist(p, q) <= JOIN * 2);
      const hit = intersectPrims(x.prim, y.prim).find((h) => primContains(x.prim, h.u1) && primContains(y.prim, h.u2) && !tip(h.point));
      if (!hit) continue;
      told.add(`x ${pair}`);
      problems.push({ type: "crossing", ids, at: hit.point, message: x.chain === y.chain ? `An outline crosses itself at ${place(hit.point)}.` : `Two outlines cross at ${place(hit.point)}, so one would be cut through the other. Join them with Union, or cut one out of the other with Subtract.` });
    }
  }
  for (const { a, b, at } of [...across.values()].slice(0, 20)) problems.push({ type: "doubled", ids: [a, b], at, message: `The same line is on two layers, "${layers.get(doc.entities.find((e) => e.id === a)!.layerId)?.name}" and "${layers.get(doc.entities.find((e) => e.id === b)!.layerId)?.name}", near ${place(at)}, so it would be cut twice. Leave one of the layers out, or delete one of the lines.` });
  if (dashed.length) problems.push({ type: "dashed", ids: dashed, message: `${count(dashed.length, "shape is", "shapes are")} dashed or a center line. The machine cuts a dashed line like any other, so leave out what is only a guide.` });

  // What the file does by itself.
  if (twice.size) problems.push({ type: "doubled", fixed: true, ids: [...twice], message: `${count(twice.size, "shape was", "shapes were")} drawn exactly twice. The file has every line once.` });
  if (closedGaps.length) problems.push({ type: "gap", fixed: true, ids: [...new Set(closedGaps.flatMap((g) => g.ids))], at: closedGaps[0].at, message: `${count(closedGaps.length, "gap")} closed, the widest ${say(Math.max(...closedGaps.map((g) => g.d)))}.` });
  if (faceted.length) problems.push({ type: "facets", fixed: true, ids: [...new Set(faceted)], message: `${count(faceted.length, "outline")} made of short straight lines ${faceted.length === 1 ? "is a circle" : "are circles"} in the file.` });
  if (text.length) problems.push({ type: "text", fixed: true, ids: text, message: `${count(text.length, "text or dimension", "texts and dimensions")} left out. Words that have to be engraved must be drawn as shapes.` });
  if (out.table.length || out.view.length || out.look.length) problems.push({ type: "drawing", fixed: true, ids: [...out.table, ...out.view, ...out.look], message: `Left out, because they are not shapes to cut: ${[out.table.length && "tables", out.view.length && "3D views", out.look.length && "revision marks, pictures or fills without an outline"].filter(Boolean).join(", ")}.` });
  if (out.panels.length) problems.push({ type: "drawing", fixed: true, ids: out.panels, message: "Panel layouts and their details are left out, because they are pictures of the wall. Export Panel Cutting Files makes a file for every panel." });
  if (!paths.length) problems.unshift({ type: "empty", ids: [], message: "There is nothing to cut in what you chose." });

  // Which outline lies in which: an odd one is a hole.
  const closed = paths.filter((p) => p.closed && !p.shallow).map((p) => {
    const flat = flatPath(p);
    const xs = flat.map((q) => q.x);
    const ys = flat.map((q) => q.y);
    const b = xs.reduce((o, x, i) => ({ minX: Math.min(o.minX, x), maxX: Math.max(o.maxX, x), minY: Math.min(o.minY, ys[i]), maxY: Math.max(o.maxY, ys[i]) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    return { ...b, p, flat };
  });
  const around = new RBush<(typeof closed)[number]>().load(closed);
  for (const c of closed) {
    const q = interiorPoint(c.flat);
    c.p.depth = reliefs.has(c.p.ids[0]) ? 1 : around.search({ minX: q.x, minY: q.y, maxX: q.x, maxY: q.y }).filter((o) => o !== c && o.minX <= c.minX + JOIN && o.maxX >= c.maxX - JOIN && o.minY <= c.minY + JOIN && o.maxY >= c.maxY - JOIN && pointInRing(q, o.flat)).length;
  }
  const uncut = uncutOutlines(paths, layers, place);
  const slants = paths.flatMap((p): CutNote[] => {
    const halves = halfRounds(p);
    const all = slantsOf(p).filter((e) => !halves.some((h) => h.a === e.a));
    const line = (e: { a: Vec2; b: Vec2 }) => `from ${place(e.a)} to ${place(e.b)}`;
    const near = all.filter((e) => e.off <= NEARLY);
    const rest = all.filter((e) => e.off > NEARLY).sort((x, y) => dist(y.a, y.b) - dist(x.a, x.b));
    const middle = (e: { a: Vec2; b: Vec2 }) => scale(add(e.a, e.b), 0.5);
    // What the missing point would be is only worth the words for one or two.
    const corners = rest.length > 2 ? "" : rest.map((e) => ` Between ${place(e.a)} and ${place(e.b)}, the point ${place(e.step)} would make a square step, and ${place(e.full)} a full corner.`).join("");
    return [
      ...(halves.length ? [{ type: "round" as const, ids: p.ids, at: middle(halves[0]), message: `${halves.length === 1 ? "A round end is" : `${halves.length} round ends are`} only partly round. A straight edge runs ${halves.slice(0, 3).map((h) => `${line(h)}, where the arc would go on through ${place(h.via)}`).join("; ")}${halves.length > 3 ? "; and more" : ""}. A slot with round ends is easiest as a rectangle with a corner radius of half its width.` }] : []),
      ...(near.length ? [{ type: "slant" as const, ids: p.ids, at: middle(near[0]), message: `${near.length === 1 ? "An edge is" : `${near.length} edges are`} almost square to the others, but not quite: ${near.slice(0, 3).map((e) => `${line(e)}, ${+e.off.toFixed(2) || "less than 0.01"}° off`).join("; ")}.` }] : []),
      ...(rest.length ? [{ type: "slant" as const, ids: p.ids, at: middle(rest[0]), message: `${rest.length === 1 ? "An edge slants" : `${rest.length} edges slant`}: ${rest.slice(0, 3).map(line).join("; ")}${rest.length > 3 ? "; and more" : ""}. Is that meant, or is a corner missing?${corners}` }] : []),
    ];
  });
  // Those holes lie on the corners of the outline on purpose.
  const others = reliefs.size ? laid.filter((x) => !reliefs.has(paths[x.chain].ids[0])) : laid;
  const notes = [...uncut, ...nothingCut(paths, layers), ...foldsOnEdge(paths, layers, place), ...cutterNotes(paths, others, reliefs.size ? new RBush<Laid>().load(others) : tree, layers, choice.cutter, say), ...slants];
  // A groove may be drawn past the edges of its part; the part has the size and the corner.
  const through = paths.some((p) => p.closed && !p.shallow) ? laid.filter((x) => !paths[x.chain].shallow) : laid;
  const boxes = through.map(({ minX, minY, maxX, maxY }) => ({ minX, minY, maxX, maxY }));
  return {
    paths,
    problems,
    notes,
    area: closed.reduce((s, c) => s + (c.p.depth! % 2 ? -1 : 1) * areaOf(c.p), 0),
    ready: problems.every((p) => p.fixed),
    box: boxes.length ? boxes.reduce(unionBox) : null,
    parts: closed.filter((c) => c.p.depth! % 2 === 0).length,
    holes: closed.filter((c) => c.p.depth! % 2 === 1).length,
    open: paths.filter((p) => !p.closed && !free(p.layerId)).length,
    works: doc.layers.flatMap((l) => {
      const shapes = paths.filter((p) => p.layerId === l.id).length;
      return l.cut && shapes ? [{ layerId: l.id, ...l.cut, shapes }] : [];
    }),
  };
}
