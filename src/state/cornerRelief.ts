// Arrange ▸ Room in Inside Corners: finds the corners of holes, notches and pockets that a round cutter would leave
// round, and bites them out (kernel/cornerRelief), so that a part with square corners goes in. It changes the part, so
// it is only ever done when asked for. It changes the drawing and not just the file, so that it can be seen and undone.
import RBush from "rbush";
import { type Bite, NARROWEST, type Relief, type ReliefStyle, reliefAt, withRelief, withoutRelief } from "../kernel/cornerRelief";
import { type CutPath, JOIN, SHARP, cornerTurn, cutPaths, flatPath, turnOf } from "../kernel/cutPaths";
import { intersectPrims } from "../kernel/intersections";
import { type Prim, type PrimContext, bulgeArc, closestOnPrim, primBBox, primContains, primPoint, primsOf } from "../kernel/prims";
import { pointInRing } from "../kernel/regionOps";
import type { RoundRing } from "../kernel/roundBack";
import type { BBox, CadDocument, Entity, Id, PolylineEntity } from "../kernel/types";
import { type Vec2, add, dist, dot, normalize, scale, sub } from "../kernel/vec";
import { type Patch, editPatch } from "./ops";
import { canEditLayer } from "./selection";

/** What the window starts with, when it is opened from another one that knows the cutter. */
export const askedCorners: { cutter?: number } = {};
export function openCorners(cutter?: number) {
  askedCorners.cutter = cutter;
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "corners.open" }));
}

/** Straight line that has to stay between two bites on one side, mm. */
const LEFT_OVER = 0.1;
/** A point given for a corner may be this far off, mm. */
export const AT_CORNER = 0.5;

export interface ReliefChoice {
  cutter: number;
  style: ReliefStyle;
  /** Only corners of these shapes. What is around them is still looked at. */
  ids?: ReadonlySet<Id>;
  /** Only shapes on these layers count as something to cut. Missing: those that show and plot. */
  layers?: ReadonlySet<Id>;
  /** Only the corners at these places. */
  at?: Vec2[];
}
export interface Corner {
  at: Vec2;
  ids: Id[];
}
export interface ReliefPlan {
  done: (Corner & { bite: ReliefStyle })[];
  left: (Corner & { why: string })[];
  /** Dogbones that became T-bones, for want of room. */
  switched: number;
  /** Outlines of loose lines that became one shape. */
  joined: number;
  patch: Patch | null;
}

interface Edge extends BBox {
  prim: Prim;
  path: number;
  i: number;
}
interface Found extends Corner {
  path: number;
  /** Number of its point in the ring. */
  i: number;
  why?: string;
}

const at = <T>(list: T[], i: number) => list[(i + list.length) % list.length];
const same = (a: Vec2, b: Vec2) => dist(a, b) <= JOIN;

/** The points of an outline without those in the middle of a straight side. */
function ringOf(p: CutPath): RoundRing {
  const points = p.points.filter((q, i) => {
    const before = at(p.points, i - 1);
    return before.bulge || q.bulge || Math.abs(cornerTurn({ a: before, b: q, bulge: 0 }, { a: q, b: at(p.points, i + 1), bulge: 0 })) > 1e-6;
  });
  return { points: points.map(({ x, y }) => ({ x, y })), bulges: points.map((q) => q.bulge ?? 0) };
}

export function planRelief(doc: CadDocument, ctx: PrimContext | undefined, o: ReliefChoice): ReliefPlan {
  const { paths, problems } = cutPaths(doc, ctx, o.layers ? { layers: o.layers } : {});
  const kindOf = (p: CutPath) => doc.layers.find((l) => l.id === p.layerId)?.cut?.kind;
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const rings = paths.map((p) => (p.closed && !p.circle ? ringOf(p) : null));
  const edges = paths.flatMap((p, path): Edge[] => {
    if (!p.closed || kindOf(p) === "engrave") return [];
    const { points, bulges } = rings[path] ?? { points: p.points, bulges: p.points.map((q) => q.bulge ?? 0) };
    return points.map((a, i) => {
      const [b, bulge] = [at(points, i + 1), bulges![i]];
      const prim: Prim = bulge ? bulgeArc(a, b, bulge) : { t: "seg", a, b };
      return { ...primBBox(prim)!, prim, path, i };
    });
  });
  const tree = new RBush<Edge>().load(edges);
  /** Lines near a place that a cut in this outline has to keep clear of. What isn't cut through is no matter to one that is. */
  const near = (path: number, p: Vec2, d: number) => tree.search({ minX: p.x - d, minY: p.y - d, maxX: p.x + d, maxY: p.y + d }).filter((e) => e.path === path || paths[path].shallow || !paths[e.path].shallow);

  const parts = paths.filter((p) => p.closed && !p.shallow && p.depth === 0).map(flatPath);
  const inPart = (path: number, p: Vec2) => !parts.length || (parts.some((ring) => pointInRing(p, ring)) && !near(path, p, JOIN).some((e) => !paths[e.path].shallow && closestOnPrim(e.prim, p).distance <= JOIN));
  // A shape that is drawn twice would keep its square corners in the other copy.
  const copies = problems.filter((p) => p.type === "doubled").flatMap((p) => p.ids.flatMap((id) => (byId.has(id) ? primsOf(byId.get(id)!, ctx) : []).flatMap((x) => (x.t === "seg" ? [{ id, p: x.a }, { id, p: x.b }] : []))));

  const found: Found[] = [];
  paths.forEach((p, path) => {
    const ring = rings[path];
    if (!ring || (p.shallow && kindOf(p) !== "pocket") || (o.ids && !p.ids.some((id) => o.ids!.has(id)))) return;
    // The waste is inside a hole or pocket, and outside a part.
    const waste = turnOf(p) * (p.shallow || p.depth! % 2 ? 1 : -1);
    const { points, bulges } = ring;
    const shapes = p.ids.map((id) => byId.get(id)!);
    const cant = shapes.some((e) => e.locked || !canEditLayer(doc, e.layerId)) ? "it is locked" : shapes.every((e) => (shapes.length === 1 ? ["rect", "polygon", "polyline"] : ["line", "arc", "polyline"]).includes(e.kind)) ? undefined : shapes.length > 1 ? "its outline is made of several shapes: make them one with Join or Union first" : `it is part of a ${shapes[0].kind}: explode that first`;
    points.forEach((c, i) => {
      if (o.at && !o.at.some((q) => dist(q, c) <= AT_CORNER)) return;
      const [a, b] = [at(points, i - 1), at(points, i + 1)];
      const [before, after] = [at(bulges!, i - 1), bulges![i]];
      if (cornerTurn({ a, b: c, bulge: before }, { a: c, b, bulge: after }) * waste <= SHARP || (p.shallow && !inPart(path, c))) return;
      const [u, v] = [normalize(sub(a, c)), normalize(sub(b, c))];
      const angle = Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
      const why = () => {
        if (cant) return cant;
        if (before || after) return "one of its sides is curved";
        if (copies.some((x) => same(x.p, c) && !p.ids.includes(x.id))) return "another line lies on it, as when a shape is drawn twice: delete the one too many first";
        if (angle < NARROWEST - 1e-6) return "it is narrower than 45 degrees";
        // Where the cutter stands when it touches both sides.
        const stand = add(c, scale(normalize(add(u, v)), o.cutter / 2 / Math.sin(angle / 2)));
        return near(path, stand, o.cutter / 2).some((e) => closestOnPrim(e.prim, stand).distance < o.cutter / 2 - JOIN) ? "the cutter doesn't fit in there" : undefined;
      };
      found.push({ at: c, ids: p.ids, path, i, why: why() });
    });
    // Rounded, but not enough: a bite needs the square corner.
    bulges!.forEach((b, i) => {
      if (b * waste <= 0) return;
      const arc = bulgeArc(points[i], at(points, i + 1), b);
      const middle = primPoint(arc, arc.start + arc.sweep / 2);
      if (arc.r < o.cutter / 2 - JOIN && (!o.at || o.at.some((q) => dist(q, middle) <= AT_CORNER))) found.push({ at: middle, ids: p.ids, path, i, why: "it is already rounded or bitten out, for a narrower cutter" });
    });
  });

  // Every corner starts with what was asked for. Where that has no room, a T-bone goes into the longer side, then into
  // the other one. On the long side it is hidden behind the shoulder of the part that goes in.
  const open = found.filter((f) => !f.why).map((f) => {
    const { points } = rings[f.path]!;
    const [a, c, b] = [at(points, f.i - 1), points[f.i], at(points, f.i + 1)];
    const [first, second] = [dist(a, c), dist(c, b)];
    // Sides of the same length: the upright one, so that all corners of a square hole do the same.
    const before = Math.abs(first - second) > JOIN ? first > second : Math.abs(a.y - c.y) > Math.abs(a.x - c.x);
    const bites: Bite[] = [...(o.style === "dogbone" ? (["dogbone"] as const) : []), ...(before ? (["before", "after"] as const) : (["after", "before"] as const))];
    const tries = bites.flatMap((bite) => {
      const relief = reliefAt(a, c, b, o.cutter, bite);
      return relief ? [{ bite, relief }] : [];
    });
    // Only a dogbone suits a corner that isn't square.
    if (o.style === "tbone" && !tries.length) {
      const relief = reliefAt(a, c, b, o.cutter, "dogbone");
      if (relief) tries.push({ bite: "dogbone", relief });
    }
    return { f, tries };
  });
  type Open = (typeof open)[number];
  const cross = (p: Prim, q: Prim) => intersectPrims(p, q).some((h) => primContains(p, h.u1) && primContains(q, h.u2)) || (p.t === "arc" && Array.from({ length: 13 }, (_, k) => primPoint(p, p.start + (p.sweep * k) / 12)).some((x) => closestOnPrim(q, x).distance <= LEFT_OVER));
  const place = new Map(open.map((x) => [`${x.f.path} ${x.f.i}`, x]));
  const reach = Math.max(0, ...open.flatMap((x) => x.tries.map((t) => 2 * t.relief.r))) + LEFT_OVER;
  const around = new RBush<BBox & { x: Open }>().load(open.map((x) => ({ minX: x.f.at.x, minY: x.f.at.y, maxX: x.f.at.x, maxY: x.f.at.y, x })));
  /** Does the bite of this corner run into a line? */
  const hitsLine = ({ f, tries: [{ relief }] }: Open) => {
    const { points } = rings[f.path]!;
    const n = points.length;
    const before = (f.i - 1 + n) % n;
    const long = (p: Vec2 | undefined, end: Vec2) => !!p && dist(p, f.at) > dist(end, f.at) - LEFT_OVER;
    if (long(relief.from, points[before]) || long(relief.to, points[(f.i + 1) % n])) return true;
    return near(f.path, relief.center, relief.r + LEFT_OVER).some((e) => !(e.path === f.path && (e.i === f.i || e.i === before)) && relief.arcs.some((arc) => cross(arc, e.prim)));
  };
  /** The corners whose bites run into the one of this corner: on the same side, or from the other side of a narrow piece. */
  const clashes = (x: Open): Open[] => {
    const { f, tries: [{ relief }] } = x;
    const n = rings[f.path]!.points.length;
    const beside = ([["to", "from", 1], ["from", "to", n - 1]] as const).flatMap(([mine, other, step]) => {
      const y = place.get(`${f.path} ${(f.i + step) % n}`);
      const [p, q] = [relief[mine], y?.tries[0]?.relief[other]];
      return y && p && q && dist(p, f.at) + dist(q, y.f.at) > dist(f.at, y.f.at) - LEFT_OVER ? [y] : [];
    });
    const near = around.search({ minX: f.at.x - 2 * reach, minY: f.at.y - 2 * reach, maxX: f.at.x + 2 * reach, maxY: f.at.y + 2 * reach });
    return [...beside, ...near.filter(({ x: y }) => y !== x && y.tries.length && dist(relief.center, y.tries[0].relief.center) <= relief.r + y.tries[0].relief.r + LEFT_OVER && y.tries[0].relief.arcs.some((arc) => relief.arcs.some((own) => cross(own, arc)))).map((o) => o.x)];
  };
  const all = new Map(open.map((x) => [x, [...x.tries]]));
  for (;;) {
    // Both corners of a clash move on together, so that a slot looks the same at both ends.
    const now = open.filter((x) => x.tries.length);
    const bad = new Set(now.filter(hitsLine));
    for (const x of now) for (const y of clashes(x)) bad.add(x).add(y);
    if (!bad.size) break;
    for (const x of bad) x.tries.shift();
  }
  // One that gave up may have done so for another one that gave up as well.
  for (const x of open.filter((y) => !y.tries.length)) {
    x.tries = all.get(x)!.filter((t) => {
      x.tries = [t];
      return !hitsLine(x) && !clashes(x).length;
    });
  }

  const done = open.filter((x) => x.tries.length);
  const left = [...found.filter((f) => f.why).map((f) => ({ at: f.at, ids: f.ids, why: f.why! })), ...open.filter((x) => !x.tries.length).map(({ f }) => ({ at: f.at, ids: f.ids, why: "there is no room for it: it would run into another line" }))];

  const byPath = new Map<number, Map<number, Relief>>();
  for (const { f, tries } of done) byPath.set(f.path, (byPath.get(f.path) ?? new Map()).set(f.i, tries[0].relief));
  const changed = new Map<Id, Entity>();
  const remove: Id[] = [];
  let joined = 0;
  for (const [path, reliefs] of byPath) {
    const p = paths[path];
    const ring = withRelief(rings[path]!, reliefs);
    // Loose lines become one outline, in the place of the first one.
    const [first, ...others] = doc.entities.filter((e) => p.ids.includes(e.id));
    const e = changed.get(first.id) ?? first;
    remove.push(...others.map((x) => x.id));
    if (others.length) joined++;
    changed.set(first.id, outlineWith(e, ring, rings[path]!.points, others));
  }
  return {
    done: done.map(({ f, tries }) => ({ at: f.at, ids: f.ids, bite: tries[0].bite === "dogbone" ? "dogbone" : "tbone" })),
    left,
    switched: o.style === "dogbone" ? done.filter((x) => x.tries[0].bite !== "dogbone").length : 0,
    joined,
    patch: changed.size ? editPatch(doc, "Room in Corners", { replace: [...changed.values()], remove, add: [] }) : null,
  };
}

/** The shape with this outline in the place of the one that went through the `old` points. */
function outlineWith(e: Entity, ring: RoundRing, old: Vec2[], others: Entity[]): PolylineEntity {
  if (e.kind === "polyline" && e.closed && e.holes?.length && !others.length) {
    const h = e.holes.findIndex((hole) => old.every((p) => hole.some((q) => same(p, q))));
    if (h >= 0) {
      const holeBulges = e.holes.map((_, k) => (k === h ? (ring.bulges ?? []) : (e.holeBulges?.[k] ?? [])));
      return { ...e, holes: e.holes.map((hole, k) => (k === h ? ring.points : hole)), holeBulges };
    }
    return { ...e, points: ring.points, bulges: ring.bulges };
  }
  const { id, layerId, style, groups, locked } = e;
  const tags = [...new Set([e, ...others].flatMap((x) => x.tags ?? []))];
  return { id, layerId, ...(style ? { style } : {}), ...(groups ? { groups } : {}), ...(locked ? { locked } : {}), ...(tags.length ? { tags } : {}), kind: "polyline", points: ring.points, closed: true, ...(ring.bulges ? { bulges: ring.bulges } : {}) };
}

/** Takes the extra room out again: the corners are square as before. */
export function planSquare(doc: CadDocument, o: Pick<ReliefChoice, "ids" | "layers" | "at">): { count: number; locked: number; patch: Patch | null } {
  const which = (p: Vec2) => !o.at || o.at.some((q) => dist(q, p) <= AT_CORNER);
  const replace: Entity[] = [];
  let count = 0;
  let locked = 0;
  for (const e of doc.entities) {
    const layer = doc.layers.find((l) => l.id === e.layerId);
    if (e.kind !== "polyline" || !e.closed || e.bufferOf || (o.ids && !o.ids.has(e.id)) || (o.layers ? !o.layers.has(e.layerId) : !o.ids && !(layer?.visible && layer.plot !== false))) continue;
    const outer = withoutRelief(e, which);
    const holes = (e.holes ?? []).map((points, k) => withoutRelief({ points, bulges: e.holeBulges?.[k] }, which));
    const n = [outer, ...holes].reduce((s, r) => s + r.count, 0);
    if (!n) continue;
    if (e.locked || !canEditLayer(doc, e.layerId)) {
      locked += n;
      continue;
    }
    count += n;
    replace.push({ ...e, points: outer.points, bulges: outer.bulges, ...(e.holes ? { holes: holes.map((h) => h.points), holeBulges: holes.map((h) => h.bulges ?? []) } : {}) });
  }
  return { count, locked, patch: replace.length ? editPatch(doc, "Square Corners Again", { replace, remove: [], add: [] }) : null };
}
