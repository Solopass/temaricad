// A building cut through from the ground to the roof: what the cut goes through (walls, roof, floor, foundation), and
// behind it the rooms and whatever else can be seen. Made of the same flat pieces with a depth as the outside views.
import { type ElevationOpening, type Elevation, type Piece, type PieceRole, type Surface, TURN, box, corners, openingPieces, porches, profiler, turnPlane, visible } from "./elevation";
import { booleanPolygons, pointInRing, ringArea } from "./regionOps";
import { type RoofSide, type RoofSpec, coverOf, planesOf, ringOf, roofAt, roofEdges, roofFaces, roofParts, zOf } from "./roof";
import type { Vec2 } from "./vec";

export interface SectionBuilding {
  outer: Vec2[];
  holes: Vec2[][];
  /** Its walls as closed shapes, without their openings. */
  bands: Vec2[][];
}
export interface SectionSpec {
  roof: RoofSpec;
  buildings: SectionBuilding[];
  /** In all walls, the inner ones too. */
  openings: ElevationOpening[];
  ground: number;
  trim: number;
  post: number;
  beam: number;
  /** Depth of the roof, square to its slope: rafters or top chords with what lies on them. */
  deep: number;
  /** Bottom of the footings below the ground; 0 draws no foundation. */
  footing: number;
  /** Whether a level ceiling hangs at the top of the walls, or the rooms go up to the roof. */
  ceiling: "flat" | "open";
  /** Insulation over a level ceiling; 0 for none. */
  insulation: number;
}
export type Look = "up" | "down" | "left" | "right";
/** Somebody who looks up the page stands at the bottom of it. */
export const STANDS: Record<Look, RoofSide> = { up: "bottom", down: "top", left: "right", right: "left" };
const BACK: Record<RoofSide, (p: Vec2) => Vec2> = { bottom: (p) => p, top: (p) => ({ x: -p.x, y: -p.y }), left: (p) => ({ x: p.y, y: -p.x }), right: (p) => ({ x: -p.y, y: p.x }) };
const DEEP = { bottom: 1, top: -1, left: 1, right: -1 } as const;

const BOARD = 16;
const SLAB = 100;
const GRAVEL = 100;
const STEM = 200;
const FOOT = { wide: 500, high: 200 };
/** A wall this wide in the cut is cut along and not across. */
const ALONG = 600;
/** From just before the cut to a step behind it, closer together than a wall is thick. */
const NEAR = Array.from({ length: 16 }, (_, i) => -150 + 50 * i);
const HUGE = 1e7;

/** Where a level line at y goes through a closed shape. */
export function spansAt(ring: Vec2[], y: number): [number, number][] {
  const xs = ring
    .flatMap((p, i) => {
      const q = ring[(i + 1) % ring.length];
      return p.y > y !== q.y > y ? [p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y)] : [];
    })
    .sort((a, b) => a - b);
  return Array.from({ length: Math.floor(xs.length / 2) }, (_, i) => [xs[2 * i], xs[2 * i + 1]]);
}

/** Whether the cut goes through a building at all. */
export const cutsThrough = (spec: Pick<SectionSpec, "buildings">, look: Look, cut: number) => spec.buildings.some((b) => spansAt(b.outer.map(TURN[STANDS[look]]), cutPoint(look, cut) + 0.37).length > 0);

export interface SectionView extends Elevation {
  /** The spaces that are cut: their ends, and a point of each on the plan. */
  rooms: { u0: number; u1: number; at: Vec2 }[];
  /** Ends of the cut line on the plan, a little outside of the building, from left to right in the picture. */
  line: [Vec2, Vec2];
  attic?: Vec2;
  footing: number;
  /** Where the ground outside begins, at the left and at the right. */
  soil: [number, number];
}

/** The coordinate of the cut across the way one looks: y for up and down, x for left and right. */
export const cutPoint = (look: Look, cut: number): number => DEEP[STANDS[look]] * cut;

/** A good place to cut: not along a wall, through windows of outside walls where it can, near the middle. */
export function bestCut(spec: Pick<SectionSpec, "buildings" | "openings">, look: Look): number {
  const T = TURN[STANDS[look]];
  const b = spec.buildings[0];
  const ys = b.outer.map((p) => T(p).y);
  const [from, to] = [Math.min(...ys), Math.max(...ys)];
  const bands = spec.buildings.flatMap((x) => x.bands.map((r) => r.map(T)));
  const outer = corners(b.outer).map(T);
  const windows = spec.openings.filter((o) => Math.abs(T(o.along).x) < 0.02);
  let best = { at: (from + to) / 2, score: -Infinity };
  const N = 200;
  for (let i = 10; i <= N - 10; i++) {
    const v = from + ((to - from) * i) / N;
    let score = -Math.abs(i / N - 0.5) * 6;
    if (bands.some((r) => spansAt(r, v).some(([a, c]) => c - a > ALONG))) score -= 100;
    // Right beside such a wall there is nothing to see.
    else if (NEAR.some((d) => bands.some((r) => spansAt(r, v + d).some(([a, c]) => c - a > ALONG)))) score -= 2;
    for (const o of windows) {
      const m = T(o.mid);
      if (Math.abs(m.y - v) > o.width / 2 - 100) continue;
      const outside = outer.some((p, j) => { const q = outer[(j + 1) % outer.length]; return Math.abs(p.x - q.x) < 5 && Math.abs(p.x - m.x) < o.deep && v > Math.min(p.y, q.y) && v < Math.max(p.y, q.y); });
      score += outside && o.kind === "window" ? 1.5 : 0.3;
    }
    if (score > best.score + 1e-9) best = { at: v, score };
  }
  return Math.round(best.at * DEEP[STANDS[look]]);
}

export function sectionOf(spec: SectionSpec, look: Look, cut: number): SectionView {
  const { roof } = spec;
  const side = STANDS[look];
  const [T, back] = [TURN[side], BACK[side]];
  // A hair off, so that the line never runs exactly on the face of a wall.
  const v0 = cutPoint(look, cut) + 0.37;
  const parts = roofParts(roof);
  const faces = roofFaces(parts);
  const edges = roofEdges(parts, faces);
  const profile = profiler(T, roof, parts, edges);
  const all: Surface[] = [];
  const add = (role: PieceRole, rings: Vec2[][], depth: number, more: Partial<Surface> = {}) => {
    if (rings.length) all.push({ role, rings, p: 0, q: 0, r: depth, ...more });
  };
  const beyond = (role: PieceRole, rings: Vec2[][], depth: number, more: Partial<Surface> = {}) => {
    if (depth >= v0) add(role, rings, depth, more);
  };
  /** What is cut lies in front of everything; a later one here lies behind an earlier one. */
  let layer = 0;
  const sliced = (role: PieceRole, rings: Vec2[][], more: Partial<Surface> = {}) => add(role, rings, v0 - 1000 + 2 * layer++, more);

  // The roof along the cut: pieces of it that hang together, each with its top and its underside.
  const covers: { top: Vec2[]; under: Vec2[] }[] = [];
  const us = new Set<number>();
  for (const e of edges) {
    const [a, b] = [T(e.a), T(e.b)];
    if ((a.y - v0) * (b.y - v0) <= 0 && Math.abs(a.y - b.y) > 1e-6) us.add(a.x + ((b.x - a.x) * (v0 - a.y)) / (b.y - a.y));
  }
  const slopes: Elevation["slopes"] = [];
  const stops = [...us].sort((a, b) => a - b);
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1], stops[i]];
    if (b - a < 1) continue;
    const [p, q] = [roofAt(parts, back({ x: a + 0.01, y: v0 })), roofAt(parts, back({ x: b - 0.01, y: v0 }))];
    if (!p || !q) continue;
    const steep = Math.hypot(p.plane.a, p.plane.b);
    const down = steep ? Math.min(spec.deep * Math.hypot(1, steep), roof.heel || spec.deep) : Math.min(spec.deep, roof.fascia);
    const [l, r] = [{ x: a, y: p.z }, { x: b, y: q.z }];
    if (Math.abs(q.z - p.z) > 1) slopes.push({ low: p.z < q.z ? l : r, high: p.z < q.z ? r : l, slope: Math.abs(q.z - p.z) / (b - a) });
    const last = covers.at(-1);
    const end = last?.top.at(-1);
    if (last && end && Math.abs(end.x - l.x) < 1 && Math.abs(end.y - l.y) < 5) {
      last.top.push(r);
      last.under.push({ x: r.x, y: r.y - down });
    } else covers.push({ top: [l, r], under: [{ x: l.x, y: l.y - down }, { x: r.x, y: r.y - down }] });
  }
  const spans = spec.buildings.flatMap((b) => spansAt(b.outer.map(T), v0)).sort((a, b) => a[0] - b[0]);
  // A shed roof goes on under the edge of the roof above it, up to the wall.
  const low: typeof covers = [];
  (roof.extras ?? []).forEach((_x, i, list) => {
    const part = parts[parts.length - list.length + i];
    const [plane, more] = planesOf(part);
    if (more) return;
    const steep = Math.hypot(plane.a, plane.b);
    const down = steep ? spec.deep * Math.hypot(1, steep) : Math.min(spec.deep, roof.fascia);
    for (const [a, b] of spansAt(ringOf(coverOf(part)).map(T), v0)) {
      const cuts = [...new Set([a, b, ...stops, ...spans.flat()])].filter((u) => u >= a && u <= b).sort((p, q) => p - q);
      for (let n = 1; n < cuts.length; n++) {
        const [u0, u1] = [cuts[n - 1], cuts[n]];
        const mid = back({ x: (u0 + u1) / 2, y: v0 });
        const over = roofAt(parts, mid);
        if (u1 - u0 < 1 || !over || over.part === part || over.z - zOf(plane, mid) < down + 20 || spans.some(([p, q]) => (u0 + u1) / 2 > p && (u0 + u1) / 2 < q)) continue;
        const top = [u0, u1].map((u) => ({ x: u, y: zOf(plane, back({ x: u, y: v0 })) }));
        // One piece with the part of it that nothing covers.
        const own = covers.find((c) => Math.abs(c.top[0].x - u1) < 1 && Math.abs(c.top[0].y - top[1].y) < 5) ?? covers.find((c) => Math.abs(c.top.at(-1)!.x - u0) < 1 && Math.abs(c.top.at(-1)!.y - top[0].y) < 5);
        const under = top.map((p) => ({ x: p.x, y: p.y - down }));
        if (!own) low.push({ top, under });
        else if (Math.abs(own.top[0].x - u1) < 1) low.push({ top: [top[0], ...own.top], under: [under[0], ...own.under] }), covers.splice(covers.indexOf(own), 1);
        else low.push({ top: [...own.top, top[1]], under: [...own.under, under[1]] }), covers.splice(covers.indexOf(own), 1);
      }
    }
  });
  // Everything under the roof, to cut other things to it.
  const below = covers.map((c) => [{ x: c.under[0].x, y: -HUGE }, { x: c.under.at(-1)!.x, y: -HUGE }, ...[...c.under].reverse()]);
  const underRoof = (ring: Vec2[]) => below.flatMap((r) => booleanPolygons([ring], [r], "intersect"));
  const underAt = (u: number) => {
    for (const c of covers)
      for (let i = 1; i < c.under.length; i++) {
        const [a, b] = [c.under[i - 1], c.under[i]];
        if (u >= a.x - 1 && u <= b.x + 1) return a.y + ((b.y - a.y) * (u - a.x)) / (b.x - a.x);
      }
    return roof.plate;
  };

  const wallEnds: [number, number] = [spans[0][0], spans.at(-1)![1]];
  const outside = (u: number) => spans.some(([a, b]) => Math.abs(u - a) < 5 || Math.abs(u - b) < 5);

  // Walls that are cut, with the windows and doors that the cut goes through.
  let solid: Vec2[][] = [];
  const crossed: [number, number][] = [];
  const leaves: { role: PieceRole; ring: Vec2[] }[] = [];
  for (const band of spec.buildings.flatMap((b) => b.bands)) {
    for (const [a, b] of spansAt(band.map(T), v0)) {
      if (b - a < 5) continue;
      crossed.push([a, b]);
      const mid = (a + b) / 2;
      const high = spec.ceiling === "open" || ((outside(a) || outside(b)) && underAt(mid) > roof.plate + 300);
      let shape = high ? underRoof(box(a, 0, b, HUGE)) : [box(a, 0, b, roof.plate)];
      const hit = b - a > ALONG ? undefined : spec.openings.find((o) => {
        const m = T(o.mid);
        return Math.abs(T(o.along).x) < 0.02 && Math.abs(m.y - v0) < o.width / 2 && Math.abs(m.x - mid) < o.deep;
      });
      if (hit) {
        const [z0, z1] = [hit.sill, hit.sill + hit.height];
        shape = booleanPolygons(shape, [box(a - 1, z0, b + 1, z1)], "subtract");
        // The side of the opening, behind the cut.
        beyond("inside", [box(a, z0, b, z1)], T(hit.mid).y + hit.width / 2);
        if (hit.kind === "window") {
          leaves.push({ role: "trim", ring: box(mid - 35, z0, mid + 35, z0 + 50) }, { role: "trim", ring: box(mid - 35, z1 - 50, mid + 35, z1) }, { role: "glass", ring: box(mid - 12, z0 + 50, mid + 12, z1 - 50) });
        } else if (hit.kind === "door" && !/OVERHEAD|GARAGE/i.test(hit.type)) leaves.push({ role: "door", ring: box(mid - 22, z0, mid + 22, z1) });
      }
      for (const r of shape) solid = solid.length ? booleanPolygons(solid, [r], "union") : [r];
    }
  }
  for (const c of [...covers, ...low]) sliced("cut", [[...c.top, ...[...c.under].reverse()]]);
  if (solid.length) sliced("cut", solid);
  for (const l of leaves) sliced(l.role, [l.ring]);

  // The rooms between them.
  const walls: [number, number][] = [];
  for (const [a, b] of crossed.sort((p, q) => p[0] - q[0])) {
    const last = walls.at(-1);
    if (last && a <= last[1] + 5) last[1] = Math.max(last[1], b);
    else walls.push([a, b]);
  }
  const rooms: SectionView["rooms"] = [];
  for (let i = 1; i < walls.length; i++) {
    const [u0, u1] = [walls[i - 1][1], walls[i][0]];
    const at = back({ x: (u0 + u1) / 2, y: v0 });
    if (u1 - u0 > 100 && spec.buildings.some((b) => pointInRing(at, b.outer))) rooms.push({ u0, u1, at });
  }
  let attic: Vec2 | undefined;
  if (spec.ceiling === "flat") {
    for (const r of rooms) sliced("cut", [box(r.u0, roof.plate - BOARD, r.u1, roof.plate)]);
    for (const [a, b] of spans) {
      const space = underRoof(box(a, roof.plate, b, HUGE));
      if (spec.insulation) for (const r of space) {
        const ring = booleanPolygons([r], [box(a, roof.plate, b, roof.plate + spec.insulation)], "intersect");
        sliced("insulation", solid.length ? booleanPolygons(ring, solid, "subtract") : ring);
      }
      if (space.length) sliced("void", space);
      const peak = Math.max(-Infinity, ...space.flat().map((p) => p.y));
      const peaks = space.flat().filter((p) => p.y > peak - 5).map((p) => p.x);
      const top = { x: (Math.min(...peaks) + Math.max(...peaks)) / 2, y: peak };
      if (top.y > roof.plate + 1200) attic = { x: top.x, y: roof.plate + Math.max(spec.insulation, 0) + (top.y - roof.plate - spec.insulation) * 0.35 };
    }
  }

  // The floor, on the ground, and the foundation under the outside walls.
  const foot = -spec.ground - spec.footing;
  for (const [a, b] of spans) {
    const edge = Math.min(STEM, (b - a) / 4);
    let conc: Vec2[][] = [box(a, -SLAB, b, 0)];
    if (spec.footing) {
      const deep = Math.max(foot, -HUGE);
      for (const [x, y] of [[a, a + edge], [b - edge, b]]) {
        const mid = (x + y) / 2;
        for (const r of [box(x, deep + FOOT.high, y, 0), box(mid - FOOT.wide / 2, deep, mid + FOOT.wide / 2, deep + FOOT.high)]) conc = booleanPolygons(conc, [r], "union");
      }
    }
    sliced("concrete", conc);
    const bed = box(a, Math.min(-spec.ground, -SLAB - GRAVEL), b, -SLAB);
    sliced("gravel", spec.footing ? booleanPolygons([bed], conc, "subtract") : [bed]);
  }
  const soil: [number, number] = [...wallEnds];
  // Porches that are cut: floor and beams.
  (roof.extras ?? []).forEach((x, i, list) => {
    const part = parts[parts.length - list.length + i];
    const c = [{ x: x.minX, y: x.minY }, { x: x.maxX, y: x.minY }, { x: x.maxX, y: x.maxY }, { x: x.minX, y: x.maxY }];
    for (const [a, b] of spansAt(c.map(T), v0)) {
      soil[0] = Math.min(soil[0], a);
      soil[1] = Math.max(soil[1], b);
      const free = [a, b].filter((u) => !outside(u));
      const thick = Math.min(STEM, (b - a) / 4);
      let conc: Vec2[][] = [box(a, -SLAB, b, 0)];
      for (const u of free) conc = booleanPolygons(conc, [box(u === a ? a : b - thick, -spec.ground - 2 * SLAB, u === a ? a + thick : b, 0)], "union");
      sliced("concrete", conc);
      sliced("gravel", booleanPolygons([box(a, Math.min(-spec.ground, -SLAB - GRAVEL), b, -SLAB)], conc, "subtract"));
      const plate = part.height - (part.slope ? roof.heel : roof.fascia);
      for (const u of free) sliced("cut", [box(u === a ? a : b - spec.post, plate - spec.beam, u === a ? a + spec.post : b, plate)]);
    }
  });

  // Behind the cut: the faces of walls, with their doors and windows. Inside they end at the ceiling, outside at the roof.
  const doors: { o: ElevationOpening; u: number; v: number }[] = [];
  for (const b of spec.buildings)
    [b.outer, ...b.holes].forEach((raw, n) => {
      const ring = corners(raw);
      // The wall lies above an edge that runs to the right when its solid side is at the left hand.
      const way = (ringArea(ring) > 0 ? 1 : -1) * (n ? -1 : 1);
      ring.forEach((a, i) => {
        const c = ring[(i + 1) % ring.length];
        const [s, e] = [T(a), T(c)];
        if ((e.x - s.x) * way < 1) return;
        const [l, r, pl, pr] = s.x < e.x ? [a, c, s, e] : [c, a, e, s];
        if (pl.y < v0 && pr.y < v0) return;
        const tilt = (pr.y - pl.y) / (pr.x - pl.x);
        const level = Math.abs(pr.y - pl.y) < 5;
        // A slanted wall that crosses the cut shows only from there on.
        const meet = pl.x + (v0 - pl.y) / (tilt || 1);
        const [u0, u1] = level ? [pl.x, pr.x] : [pl.y < v0 ? meet : pl.x, pr.y < v0 ? meet : pr.x];
        if (u1 - u0 < 1) return;
        const depth = level ? { p: 0, r: pl.y } : { p: tilt, r: pl.y - tilt * pl.x };
        const ceil = roof.plate - BOARD;
        const top = n && spec.ceiling === "flat" ? [{ x: u0, y: ceil }, { x: u1, y: ceil }] : level ? profile(l, r, parts, u0, u1).map((p) => (n ? { x: p.x, y: p.y - spec.deep } : p)) : [{ x: u0, y: roof.plate }, { x: u1, y: roof.plate }];
        const role = n ? "inside" : "outside";
        add(role, [[{ x: u0, y: 0 }, { x: u1, y: 0 }, ...top.reverse()]], depth.r, { p: depth.p });
        if (!n) add("base", [box(u0, -spec.ground, u1, 0)], depth.r, { p: depth.p });
        if (level)
          for (const o of spec.openings) {
            const m = T(o.mid);
            if (Math.abs(T(o.along).y) < 0.02 && Math.abs(m.y - pl.y) < o.deep && m.x > u0 && m.x < u1) doors.push({ o, u: m.x, v: pl.y });
          }
      });
    });
  for (const { o, u, v } of doors) for (const x of openingPieces(o, u, spec.trim, T(o.along).x * o.hinge > 0)) beyond(x.role, [x.ring], v, { on: true, ...(x.open ? { open: true } : {}) });
  porches(spec, T, parts, profile, (role, rings, depth, more) => beyond(role === "wall" ? "outside" : role, rings, depth, more));

  // The roof behind it.
  const far = [[{ x: -HUGE, y: v0 }, { x: HUGE, y: v0 }, { x: HUGE, y: HUGE }, { x: -HUGE, y: HUGE }]];
  for (const f of faces) {
    const g = turnPlane(side, f.plane);
    if (g.b < 1e-6) continue;
    const rings = booleanPolygons(f.rings.map((r) => r.map(T)), far, "intersect");
    if (rings.length) all.push({ role: "roof", rings: rings.map((r) => r.map((p) => ({ x: p.x, y: zOf(g, p) }))), p: -g.a / g.b, q: 1 / g.b, r: -g.c / g.b });
  }
  for (const e of edges) {
    if (!e.out) continue;
    const [a, b] = [T(e.a), T(e.b)];
    if (T(e.out).y > -1e-6 || Math.abs(a.x - b.x) < 1) continue;
    beyond("board", [[{ x: a.x, y: e.za - roof.fascia }, { x: b.x, y: e.zb - roof.fascia }, { x: b.x, y: e.zb }, { x: a.x, y: e.za }]], Math.min(a.y, b.y));
  }

  const pieces: Piece[] = visible(all);
  const xs = pieces.flatMap((p) => p.rings.flat().map((q) => q.x));
  const ends: [number, number] = [Math.min(...xs), Math.max(...xs)];
  return { pieces, walls: wallEnds, ends, top: Math.max(...pieces.flatMap((p) => p.rings.flat().map((q) => q.y))), slopes, rooms, line: [back({ x: ends[0], y: v0 - 0.37 }), back({ x: ends[1], y: v0 - 0.37 })], ...(attic ? { attic } : {}), footing: foot, soil };
}
