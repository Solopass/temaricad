// The outside of a building seen from one side: walls up to the roof, the roof, porches, doors and windows, with what
// stands behind something else left out. Everything is flat pieces with a depth; a piece shows where no other is nearer.
import { booleanPolygons, groupLoops, ringArea } from "./regionOps";
import { type Plane, type RoofEdge, type RoofFace, type RoofPart, type RoofSide, type RoofSpec, roofAt, roofEdges, roofFaces, roofParts, zOf } from "./roof";
import type { Vec2 } from "./vec";

/** One side of the outside, in a picture of its own: x to the right as somebody stands before it, y the height above the floor. */
export type PieceRole = "wall" | "base" | "trim" | "glass" | "door" | "line" | "dash" | "post" | "roof" | "board" | SectionRole;
/** What only a building that is cut through shows. `void` hides what is behind it and isn't drawn. */
export type SectionRole = "cut" | "concrete" | "gravel" | "insulation" | "inside" | "outside" | "void";
export interface Piece {
  role: PieceRole;
  /** Closed outlines, the first outside, the others holes; for line and dash an open one. */
  rings: Vec2[][];
}
export interface ElevationOpening {
  kind: "window" | "door" | "gap";
  /** How it opens: CASEMENT, SLIDING, OVERHEAD and so on. */
  type: string;
  /** The middle of the opening on the plan, a unit vector along the wall, and its size. */
  mid: Vec2;
  along: Vec2;
  width: number;
  height: number;
  sill: number;
  /** Thickness of its wall. */
  deep: number;
  /** Which end the hinges are at, along `along`. */
  hinge: 1 | -1;
}
export interface ElevationSpec {
  roof: RoofSpec;
  openings: ElevationOpening[];
  /** The ground outside, below the floor. */
  ground: number;
  /** Boards around doors and windows; 0 for none. */
  trim: number;
  /** Side of a porch post, and height of the beam on it. */
  post: number;
  beam: number;
}

export interface Surface {
  role: PieceRole;
  /** What is drawn of it, when that is less than what it hides. */
  show?: Vec2[][];
  rings: Vec2[][];
  /** Depth = p u + q z + r, smaller is nearer. */
  p: number;
  q: number;
  r: number;
  /** Lines are clipped, and hide nothing. */
  open?: boolean;
  /** Parts of doors and windows lie on the wall. They hide nothing either. */
  on?: boolean;
}

/** The plan turned so that the viewer stands at the bottom of it. */
export const TURN: Record<RoofSide, (p: Vec2) => Vec2> = {
  bottom: (p) => ({ x: p.x, y: p.y }),
  top: (p) => ({ x: -p.x, y: -p.y }),
  left: (p) => ({ x: -p.y, y: p.x }),
  right: (p) => ({ x: p.y, y: -p.x }),
};
export const turnPlane = (side: RoofSide, g: Plane): Plane => ({ bottom: g, top: { a: -g.a, b: -g.b, c: g.c }, left: { a: -g.b, b: g.a, c: g.c }, right: { a: g.b, b: -g.a, c: g.c } })[side];

const HUGE = 1e7;
const hides = (a: Surface, b: Surface): Vec2[][][] => {
  const h = nearer(a, b);
  return h ? [h] : [];
};
/** Where one piece is nearer than another by more than a millimetre. */
function nearer(a: Surface, b: Surface): Vec2[][] | null {
  // b.depth - a.depth - 1 > 0
  const [p, q, r] = [b.p - a.p, b.q - a.q, b.r - a.r - 1];
  if (Math.abs(p) < 1e-9 && Math.abs(q) < 1e-9) return r > 0 ? a.rings : null;
  const l = Math.hypot(p, q);
  const n = { x: p / l, y: q / l };
  const o = { x: (-r / l) * n.x, y: (-r / l) * n.y };
  const t = { x: -n.y, y: n.x };
  const at = (s: number, d: number) => ({ x: o.x + t.x * s + n.x * d, y: o.y + t.y * s + n.y * d });
  const cut = booleanPolygons(a.rings, [[at(-HUGE, 0), at(HUGE, 0), at(HUGE, HUGE), at(-HUGE, HUGE)]], "intersect");
  return cut.length ? cut : null;
}
const boxOf = (rings: Vec2[][]) => {
  const all = rings.flat();
  return { x0: Math.min(...all.map((p) => p.x)), x1: Math.max(...all.map((p) => p.x)), y0: Math.min(...all.map((p) => p.y)), y1: Math.max(...all.map((p) => p.y)) };
};
type Box = ReturnType<typeof boxOf>;
const apart = (a: Box, b: Box) => a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0;
/** Thin leftovers of a millimetre are no shapes. */
const real = (r: Vec2[]) => {
  const around = r.reduce((s, p, i) => s + Math.hypot(p.x - r[(i + 1) % r.length].x, p.y - r[(i + 1) % r.length].y), 0);
  return Math.abs(ringArea(r)) > around * 1.5;
};

/** The parts of a line outside some polygons. */
function lineOutside(a: Vec2, b: Vec2, hidden: Vec2[][][]): [Vec2, Vec2][] {
  let spans: [number, number][] = [[0, 1]];
  const d = { x: b.x - a.x, y: b.y - a.y };
  for (const rings of hidden) {
    const cuts = [0, 1];
    for (const r of rings)
      r.forEach((p, i) => {
        const q = r[(i + 1) % r.length];
        const e = { x: q.x - p.x, y: q.y - p.y };
        const det = d.x * e.y - d.y * e.x;
        if (Math.abs(det) < 1e-9) return;
        const t = ((p.x - a.x) * e.y - (p.y - a.y) * e.x) / det;
        const s = ((p.x - a.x) * d.y - (p.y - a.y) * d.x) / det;
        if (t > 0 && t < 1 && s >= -1e-9 && s <= 1 + 1e-9) cuts.push(t);
      });
    cuts.sort((x, y) => x - y);
    const inside = (t: number) => {
      const m = { x: a.x + d.x * t, y: a.y + d.y * t };
      let odd = false;
      for (const r of rings) r.forEach((p, i) => { const q = r[(i + 1) % r.length]; if (p.y > m.y !== q.y > m.y && m.x < ((q.x - p.x) * (m.y - p.y)) / (q.y - p.y) + p.x) odd = !odd; });
      return odd;
    };
    for (let i = 1; i < cuts.length; i++) {
      const [c0, c1] = [cuts[i - 1], cuts[i]];
      if (c1 - c0 < 1e-6 || !inside((c0 + c1) / 2)) continue;
      spans = spans.flatMap(([s0, s1]): [number, number][] => (c1 <= s0 || c0 >= s1 ? [[s0, s1]] : ([[s0, c0], [c1, s1]] as [number, number][]).filter(([x, y]) => y - x > 1e-6)));
    }
  }
  const at = (t: number) => ({ x: a.x + d.x * t, y: a.y + d.y * t });
  return spans.map(([s, t]) => [at(s), at(t)]);
}

export const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** Doors and windows as they look from outside. */
export function openingPieces(o: ElevationOpening, u: number, trim: number, hingeRight: boolean): { role: PieceRole; ring: Vec2[]; open?: boolean }[] {
  const [x0, x1, y0, y1] = [u - o.width / 2, u + o.width / 2, o.sill, o.sill + o.height];
  const out: { role: PieceRole; ring: Vec2[]; open?: boolean }[] = [];
  if (trim) out.push({ role: "trim", ring: box(x0 - trim, y0 - (o.sill > 1 ? trim : 0), x1 + trim, y1 + trim) });
  if (o.kind !== "door" || /SLID|FRENCH|GLASS|PATIO/i.test(o.type)) out.push({ role: "trim", ring: box(x0, y0, x1, y1) });
  if (o.kind === "gap") return out;
  const type = o.type.toUpperCase();
  const f = Math.min(50, o.width / 8, o.height / 8);
  const line = (role: PieceRole, ...ring: Vec2[]) => out.push({ role, ring, open: true });
  const p = (x: number, y: number) => ({ x, y });
  if (o.kind === "window" || /SLID|FRENCH|GLASS|PATIO/.test(type)) {
    // A wide window that swings is seldom one pane.
    const n = /SLID|FRENCH/.test(type) || (/CASEMENT/.test(type) && o.width > 1.1 * o.height) ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const [a, b] = [x0 + ((x1 - x0) * i) / n, x0 + ((x1 - x0) * (i + 1)) / n];
      const m = (y0 + y1) / 2;
      if (n > 1) out.push({ role: "trim", ring: box(a, y0, b, y1) });
      if (/HUNG/.test(type)) out.push({ role: "glass", ring: box(a + f, y0 + f, b - f, m - f / 2) }, { role: "glass", ring: box(a + f, m + f / 2, b - f, y1 - f) });
      else out.push({ role: "glass", ring: box(a + f, y0 + f, b - f, y1 - f) });
      // Dashed lines meet at the side with the hinges.
      if (/CASEMENT/.test(type)) { const [h, g] = (n > 1 ? i === 1 : hingeRight) ? [b - f, a + f] : [a + f, b - f]; line("dash", p(g, y1 - f), p(h, m), p(g, y0 + f)); }
      if (/AWNING/.test(type)) line("dash", p(a + f, y0 + f), p((a + b) / 2, y1 - f), p(b - f, y0 + f));
      if (/HOPPER/.test(type)) line("dash", p(a + f, y1 - f), p((a + b) / 2, y0 + f), p(b - f, y1 - f));
    }
    return out;
  }
  if (/OVERHEAD|GARAGE|SECTIONAL|ROLL/.test(type)) {
    out.push({ role: "door", ring: box(x0, y0, x1, y1) });
    for (let i = 1; i < 4; i++) line("line", p(x0, y0 + (o.height * i) / 4), p(x1, y0 + (o.height * i) / 4));
    return out;
  }
  const n = /DOUBLE|BIFOLD/.test(type) ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const [a, b] = [x0 + ((x1 - x0) * i) / n, x0 + ((x1 - x0) * (i + 1)) / n];
    const s = Math.min(130, (b - a) / 5);
    out.push({ role: "door", ring: box(a, y0, b, y1) });
    out.push({ role: "line", ring: box(a + s, y0 + 1.5 * s, b - s, y0 + 0.42 * o.height) }, { role: "line", ring: box(a + s, y0 + 0.5 * o.height, b - s, y1 - s) });
    // The knob, across from the hinges; those of a pair are at the outer ends.
    const k = (n > 1 ? i === 1 : hingeRight) ? a + s / 2 : b - s / 2;
    out.push({ role: "line", ring: Array.from({ length: 12 }, (_, j) => p(k + 28 * Math.cos((j * Math.PI) / 6), y0 + 950 + 28 * Math.sin((j * Math.PI) / 6))) });
  }
  return out;
}

/** Draws the line where a wall between two points meets the roof above it, from left to right. */
export const profiler =
  (T: (p: Vec2) => Vec2, roof: RoofSpec, parts: RoofPart[], edges: RoofEdge[]) =>
  (a: Vec2, b: Vec2, under: RoofPart[], from: number, to: number): Vec2[] => {
    const at = (u: number) => {
      const t = (u - from) / (to - from);
      return roofAt(under, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })?.z ?? roof.plate;
    };
    const cuts = new Set([from, to]);
    const v = T(a).y;
    const add = (p: Vec2, q: Vec2) => {
      const [s, e] = [T(p), T(q)];
      const [d0, d1] = [s.y - v, e.y - v];
      if (Math.abs(d0) < 1) cuts.add(s.x);
      if (Math.abs(d1) < 1) cuts.add(e.x);
      if (d0 * d1 < 0) cuts.add(s.x + ((e.x - s.x) * d0) / (d0 - d1));
    };
    for (const e of under === parts ? edges : roofEdges(under)) add(e.a, e.b);
    const us = [...cuts].filter((u) => u >= from && u <= to).sort((x, y) => x - y);
    const out: Vec2[] = [];
    for (let i = 1; i < us.length; i++) {
      if (us[i] - us[i - 1] < 1) continue;
      for (const u of [us[i - 1] + 0.01, us[i] - 0.01]) {
        const p = { x: Math.round(u), y: at(u) };
        const last = out.at(-1);
        if (!last || Math.abs(last.x - p.x) > 0.5 || Math.abs(last.y - p.y) > 0.5) out.push(p);
      }
    }
    return out;
  };

type Upright = (role: PieceRole, rings: Vec2[][], depth: number, more?: Partial<Surface>) => unknown;
/** The posts of every porch: the corners of its rectangle that don't stand at the house. */
export function porchPosts(roof: RoofSpec, parts: RoofPart[], post: number) {
  return (roof.extras ?? []).map((x, i) => {
    const part = parts[parts.length - roof.extras!.length + i];
    const corners = [{ x: x.minX, y: x.minY }, { x: x.maxX, y: x.minY }, { x: x.maxX, y: x.maxY }, { x: x.minX, y: x.maxY }];
    // The side at the house has no posts.
    const sides = { bottom: corners.slice(0, 2), right: corners.slice(1, 3), top: corners.slice(2, 4), left: [corners[3], corners[0]] } as Record<RoofSide, Vec2[]>;
    const joined = (Object.keys(sides) as RoofSide[]).filter((k) => part.sides[k] === "joined" || touches(sides[k], roof.rings));
    return { x, part, corners, joined, post: Math.min(post, (x.maxX - x.minX) / 4, (x.maxY - x.minY) / 4), posts: corners.filter((c) => !joined.some((k) => sides[k].includes(c))) };
  });
}

/** Every porch: floor, posts at the corners, a beam, and what closes the gable above it. */
export function porches(spec: Pick<ElevationSpec, "roof" | "ground" | "post" | "beam">, T: (p: Vec2) => Vec2, parts: RoofPart[], profile: ReturnType<typeof profiler>, upright: Upright) {
  const { roof } = spec;
  for (const { part, corners: posts, posts: free, post: s } of porchPosts(roof, parts, spec.post)) {
    const plate = part.height - (part.slope ? roof.heel : roof.fascia);
    const [us, vs] = [posts.map((c) => T(c).x), posts.map((c) => T(c).y)];
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    upright("base", [box(u0, -spec.ground, u1, 0)], v0);
    for (const c of free) {
      const t = T(c);
      const [a, front] = [Math.abs(t.x - u0) < 1 ? u0 : u1 - s, Math.abs(t.y - v0) < 1 ? v0 : v1 - s];
      upright("post", [box(a, 0, a + s, plate - spec.beam)], front);
    }
    const front = posts.map(T).filter((c) => Math.abs(c.y - v0) < 1).sort((a, b) => a.x - b.x);
    if (front.length < 2) continue;
    const back = (u: number) => posts.find((c) => Math.abs(T(c).x - u) < 1 && Math.abs(T(c).y - v0) < 1)!;
    const line = profile(back(u0), back(u1), [part], u0, u1);
    upright("post", [box(u0, plate - spec.beam, u1, plate)], v0);
    if (line.some((p) => p.y > plate + roof.heel + 5)) upright("wall", [[{ x: u0, y: plate }, { x: u1, y: plate }, ...line.reverse()]], v0);
  }
}

/** What shows of each surface, with what is nearer taken off. */
export function visible(all: Surface[]): Piece[] {
  const boxes = all.map((s) => boxOf(s.rings));
  const pieces: Piece[] = [];
  all.forEach((s, i) => {
    const hidden = all.flatMap((o, j) => (j === i || o.on || apart(boxes[i], boxes[j]) ? [] : hides(o, s)));
    if (s.open) {
      const pts = s.rings[0];
      for (let n = 1; n < pts.length; n++) for (const [a, b] of lineOutside(pts[n - 1], pts[n], hidden)) pieces.push({ role: s.role, rings: [[a, b]] });
      return;
    }
    if (s.role === "void") return;
    let left = s.show ?? s.rings;
    for (const h of hidden) if (left.length) left = booleanPolygons(left, h, "subtract");
    left = left.filter(real);
    for (const g of groupLoops(left)) pieces.push({ role: s.role, rings: [g.outer, ...g.holes] });
  });
  return pieces;
}

export interface Elevation {
  pieces: Piece[];
  /** Left and right end of the walls, posts included, and of everything. */
  walls: [number, number];
  ends: [number, number];
  top: number;
  /** Sloping edges seen square on, for the sign with the slope: the lower and the upper end. */
  slopes: { low: Vec2; high: Vec2; slope: number }[];
}

export function elevationOf(spec: ElevationSpec, side: RoofSide): Elevation {
  const { roof } = spec;
  const T = TURN[side];
  const parts = roofParts(roof);
  const faces = roofFaces(parts);
  const edges = roofEdges(parts, faces);
  const all: Surface[] = [];
  const upright: Upright = (role, rings, depth, more = {}) => rings.length && all.push({ role, rings, p: 0, q: 0, r: depth, ...more });

  const profile = profiler(T, roof, parts, edges);

  // Walls, and the openings in them.
  const openings: { o: ElevationOpening; u: number; v: number }[] = [];
  for (const ring of roof.rings.map(corners)) {
    const outward = ringArea(ring) > 0 ? 1 : -1;
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const [p, q] = [T(a), T(b)];
      // Going around with the house at the left, a wall that runs to the right faces the viewer.
      if (Math.abs(q.y - p.y) > 5 || (q.x - p.x) * outward < 1) return;
      const [l, r, from, to] = p.x < q.x ? [a, b, p.x, q.x] : [b, a, q.x, p.x];
      const v = p.y;
      const own = spec.openings.filter((o) => {
        const m = T(o.mid);
        const along = T(o.along);
        return Math.abs(along.y) < 0.02 && Math.abs(m.y - v) < o.deep && m.x > from && m.x < to;
      });
      const holes = own.map((o) => {
        const u = T(o.mid).x;
        openings.push({ o, u, v });
        const t = spec.trim;
        return box(u - o.width / 2 - t, o.sill - (o.sill > 1 ? t : 0), u + o.width / 2 + t, o.sill + o.height + t);
      });
      let face = [[{ x: from, y: 0 }, { x: to, y: 0 }, ...profile(l, r, parts, from, to).reverse()]];
      // The siding stops at the boards around doors and windows; but the wall is there, and hides what is behind.
      upright("wall", face, v);
      if (holes.length) face = booleanPolygons(face, holes.length > 1 ? holes.reduce<Vec2[][]>((s, h) => (s.length ? booleanPolygons(s, [h], "union") : [h]), []) : holes, "subtract");
      all.at(-1)!.show = face;
      upright("base", [box(from, -spec.ground, to, 0)], v);
    });
  }
  for (const { o, u, v } of openings) for (const x of openingPieces(o, u, spec.trim, T(o.along).x * o.hinge > 0)) upright(x.role, [x.ring], v, { on: true, ...(x.open ? { open: true } : {}) });

  porches(spec, T, parts, profile, upright);

  // Slopes that face the viewer.
  const seen = (f: RoofFace) => ({ g: turnPlane(side, f.plane), rings: f.rings.map((r) => r.map(T)) });
  for (const f of faces.map(seen)) {
    if (f.g.b < 1e-6) continue;
    all.push({ role: "roof", rings: f.rings.map((r) => r.map((p) => ({ x: p.x, y: zOf(f.g, p) }))), p: -f.g.a / f.g.b, q: 1 / f.g.b, r: -f.g.c / f.g.b });
  }
  // Boards along the edges.
  const slopes: Elevation["slopes"] = [];
  for (const e of edges) {
    if (!e.out) continue;
    const [a, b, out] = [T(e.a), T(e.b), T(e.out)];
    if (out.y > -1e-6 || Math.abs(a.x - b.x) < 1) continue;
    upright("board", [[{ x: a.x, y: e.za - roof.fascia }, { x: b.x, y: e.zb - roof.fascia }, { x: b.x, y: e.zb }, { x: a.x, y: e.za }]], Math.min(a.y, b.y));
    if (Math.abs(e.za - e.zb) > 1) {
      const [low, high] = e.za < e.zb ? [{ x: a.x, y: e.za }, { x: b.x, y: e.zb }] : [{ x: b.x, y: e.zb }, { x: a.x, y: e.za }];
      slopes.push({ low, high, slope: (high.y - low.y) / Math.abs(high.x - low.x) });
    }
  }

  const pieces = visible(all);
  const wallEnds = all.filter((s) => s.role === "wall" || s.role === "base").flatMap((s) => s.rings.flat().map((p) => p.x));
  const everything = all.flatMap((s) => s.rings.flat());
  return { pieces, walls: [Math.min(...wallEnds), Math.max(...wallEnds)], ends: [Math.min(...everything.map((p) => p.x)), Math.max(...everything.map((p) => p.x))], top: Math.max(...everything.map((p) => p.y)), slopes };
}

/** An outline without the points that lie on a straight wall, which would be drawn as corners. */
export const corners = (ring: Vec2[]): Vec2[] =>
  ring.filter((p, i) => {
    const [a, b] = [ring[(i + ring.length - 1) % ring.length], ring[(i + 1) % ring.length]];
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    return long < 1 || Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / long > 1;
  });

/** Whether a side of a porch lies at a wall of the house. */
function touches([a, b]: Vec2[], rings: Vec2[][]): boolean {
  return rings.some((r) =>
    r.some((p, i) => {
      const q = r[(i + 1) % r.length];
      const level = Math.abs(a.y - b.y) < 1 && Math.abs(p.y - q.y) < 5;
      const upright = Math.abs(a.x - b.x) < 1 && Math.abs(p.x - q.x) < 5;
      if (level) return Math.abs(a.y - p.y) <= 60 && Math.min(Math.max(a.x, b.x), Math.max(p.x, q.x)) - Math.max(Math.min(a.x, b.x), Math.min(p.x, q.x)) > 60;
      if (upright) return Math.abs(a.x - p.x) <= 60 && Math.min(Math.max(a.y, b.y), Math.max(p.y, q.y)) - Math.max(Math.min(a.y, b.y), Math.min(p.y, q.y)) > 60;
      return false;
    }),
  );
}
