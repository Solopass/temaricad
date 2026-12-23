// Simple solids drawn as a flat 3D-looking picture. The visible part of every face is worked out
// exactly, so the result is plain closed shapes that don't cover each other and hidden edges are never
// drawn. Solids may stand in any order, touch, or pass through one another.
//
// Space: x to the right, y away from the viewer, z up (mm).
import type { SolidView } from "./solidViews";
import { type Vec2, cross, dist, sub } from "./vec";
import { booleanPolygons, groupLoops, ringArea } from "./regionOps";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}


/**
 * A straight-sided body: `outline` (and holes in it) swept along an axis.
 * "y": the outline is what you see from the front (x, z), swept back. "z": seen from above (x, y), swept up.
 * "x": seen from the right (y, z), swept to the right.
 */
export interface Sweep {
  axis: "x" | "y" | "z";
  outline: Vec2[];
  holes?: Vec2[][];
  from: number;
  length: number;
  color: string;
}

export interface SolidPicture {
  /** Coloured areas. None of them overlap. */
  areas: { outer: Vec2[]; holes: Vec2[][]; color: string }[];
  /** Visible edges, as closed outlines. */
  edges: { outer: Vec2[]; holes: Vec2[][] }[];
}

type Rings = Vec2[][];
interface Face {
  rings: Rings;
  /** Depth towards the viewer at a point of the picture: a*x + b*y + c. */
  depth: [number, number, number];
  color: string;
  solid: number;
  /** Faces of one solid with the same number make one smooth surface: no line between them. */
  surface: number;
  box: [number, number, number, number];
  /** One counter-clockwise outline that only bends one way. */
  convex: boolean;
}

const C30 = Math.sqrt(3) / 2;
const HALF45 = Math.SQRT1_2 / 2;
/** Where one mm along x, y and z goes in the picture, and the direction towards the viewer. */
const VIEWS: Record<SolidView, { x: Vec2; y: Vec2; eye: Vec3 }> = {
  "iso-right": { x: { x: C30, y: -0.5 }, y: { x: C30, y: 0.5 }, eye: { x: 1, y: -1, z: 1 } },
  "iso-left": { x: { x: C30, y: 0.5 }, y: { x: -C30, y: 0.5 }, eye: { x: -1, y: -1, z: 1 } },
  "front-right": { x: { x: 1, y: 0 }, y: { x: HALF45, y: HALF45 }, eye: { x: HALF45, y: -1, z: HALF45 } },
  "front-left": { x: { x: 1, y: 0 }, y: { x: -HALF45, y: HALF45 }, eye: { x: -HALF45, y: -1, z: HALF45 } },
};
const dot3 = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;

/** Where a point in space lands in the picture. */
export function projectPoint(view: SolidView, p: Vec3): Vec2 {
  const v = VIEWS[view];
  return { x: p.x * v.x.x + p.y * v.y.x, y: p.x * v.x.y + p.y * v.y.y + p.z };
}

/** Mix towards white (t > 0) or black (t < 0). */
function tint(hex: string, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  const to = t > 0 ? 255 : 0;
  const k = Math.min(1, Math.abs(t));
  return `#${[16, 8, 0].map((s) => Math.round(((n >> s) & 255) * (1 - k) + to * k).toString(16).padStart(2, "0")).join("")}`;
}

/** Light from above and the front: tops are lighter, the visible side is darker. In steps, so round bodies show bands. */
function shade(view: SolidView, n: Vec3): number {
  const side = Math.max(0, n.x * Math.sign(VIEWS[view].eye.x));
  const t = n.z > 0 ? 0.45 * n.z * n.z : 0;
  return Math.round((t - 0.22 * side) / 0.055) * 0.055;
}

const at = (axis: Sweep["axis"], p: Vec2, w: number): Vec3 => (axis === "x" ? { x: w, y: p.x, z: p.y } : axis === "y" ? { x: p.x, y: w, z: p.y } : { x: p.x, y: p.y, z: w });

/** The outline moved inwards by t all round, or null when it gets too small for that. */
export function insetOutline(pts: Vec2[], t: number): Vec2[] | null {
  const ring = ringArea(pts) < 0 ? [...pts].reverse() : pts;
  const n = ring.length;
  const lines = ring.map((a, i) => {
    const b = ring[(i + 1) % n];
    const d = sub(b, a);
    const l = Math.hypot(d.x, d.y);
    return { p: { x: a.x - (d.y / l) * t, y: a.y + (d.x / l) * t }, d: { x: d.x / l, y: d.y / l } };
  });
  const out = lines.map((l, i) => {
    const k = lines[(i + n - 1) % n];
    const c = cross(k.d, l.d);
    if (Math.abs(c) < 1e-9) return l.p;
    const s = cross(sub(l.p, k.p), l.d) / c;
    return { x: k.p.x + k.d.x * s, y: k.p.y + k.d.y * s };
  });
  // Every side must still run the same way; one that turned round means the inside has closed up.
  const ok = out.every((a, i) => {
    const d = sub(out[(i + 1) % n], a);
    return d.x * lines[i].d.x + d.y * lines[i].d.y > 1e-6;
  });
  return ok ? out : null;
}

function facesOf(s: Sweep, solid: number, view: SolidView): Face[] {
  const eye = VIEWS[view].eye;
  const out: Face[] = [];
  const add = (rings3: Vec3[][], n: Vec3, surface: number) => {
    if (dot3(n, eye) < 1e-9) return;
    const ring3 = rings3[0];
    const flat = rings3.map((r) => r.map((p) => projectPoint(view, p)));
    const rings = flat.length === 1 && ringArea(flat[0]) < 0 ? [[...flat[0]].reverse()] : flat;
    const pts = flat[0];
    // Depth is linear over a flat face: take it from three corners that are well apart.
    const far = (score: (p: Vec2) => number) => pts.reduce((best, p, i) => (score(p) > score(pts[best]) ? i : best), 0);
    const i1 = far((p) => dist(p, pts[0]));
    const i2 = far((p) => Math.abs(cross(sub(pts[i1], pts[0]), sub(p, pts[0]))));
    const u = sub(pts[i1], pts[0]);
    const v = sub(pts[i2], pts[0]);
    const det = cross(u, v);
    if (Math.abs(det) < 1e-9) return;
    const d0 = dot3(ring3[0], eye);
    const du = dot3(ring3[i1], eye) - d0;
    const dv = dot3(ring3[i2], eye) - d0;
    const a = (du * v.y - dv * u.y) / det;
    const b = (dv * u.x - du * v.x) / det;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    out.push({ rings, depth: [a, b, d0 - a * pts[0].x - b * pts[0].y], color: tint(s.color, shade(view, n)), solid, surface, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], convex: convex(rings) });
  };
  const outer = ringArea(s.outline) < 0 ? [...s.outline].reverse() : s.outline;
  const holes = (s.holes ?? []).map((h) => (ringArea(h) > 0 ? [...h].reverse() : h));
  const end = s.from + s.length;
  const along: Vec3 = at(s.axis, { x: 0, y: 0 }, 1);
  const back: Vec3 = { x: -along.x, y: -along.y, z: -along.z };
  for (const [w, n, surface] of [[s.from, back, -1], [end, along, -2]] as const) add([outer, ...holes].map((r) => r.map((p) => at(s.axis, p, w))), n, surface);
  let surface = 0;
  for (const ring of [outer, ...holes]) {
    const n = ring.length;
    // Material is on the left of every side, so its outward direction is to the right.
    const normals = ring.map((a, i) => {
      const d = sub(ring[(i + 1) % n], a);
      const l = Math.hypot(d.x, d.y) || 1;
      return { x: d.y / l, y: -d.x / l };
    });
    // Neighbours that turn less than 25 degrees belong to one curve.
    const smooth = (i: number) => {
      const p = normals[(i + n - 1) % n];
      return p.x * normals[i].x + p.y * normals[i].y > 0.906;
    };
    const start = Math.max(0, ring.findIndex((_, i) => !smooth(i)));
    surface++;
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n;
      if (k > 0 && !smooth(i)) surface++;
      const a = ring[i];
      const b = ring[(i + 1) % n];
      add([[at(s.axis, a, s.from), at(s.axis, b, s.from), at(s.axis, b, end), at(s.axis, a, end)]], at(s.axis, normals[i], 0), surface);
    }
  }
  return out;
}

const depthAt = (f: Face, p: Vec2) => f.depth[0] * p.x + f.depth[1] * p.y + f.depth[2];

/** Outlines that only bend one way can be cut to each other directly, which is much quicker than the general way. */
function convex(r: Rings): boolean {
  return r.length === 1 && r[0].every((p, i, a) => cross(sub(a[(i + 1) % a.length], p), sub(a[(i + 2) % a.length], a[(i + 1) % a.length])) > -1e-9);
}

/** The area two faces share in the picture. */
function overlap(f: Face, g: Face): Rings {
  if (!f.convex || !g.convex) return booleanPolygons(f.rings, g.rings, "intersect");
  let out = f.rings[0];
  const by = g.rings[0];
  for (let i = 0; i < by.length && out.length; i++) {
    const d = sub(by[(i + 1) % by.length], by[i]);
    const l = Math.hypot(d.x, d.y);
    const side = out.map((q) => cross(d, sub(q, by[i])) / l);
    out = out.flatMap((q, k) => {
      const n = (k + 1) % out.length;
      const [s, t] = [side[k], side[n]];
      const crosses = (s > 1e-7 && t < -1e-7) || (s < -1e-7 && t > 1e-7);
      const cut = { x: q.x + ((out[n].x - q.x) * s) / (s - t), y: q.y + ((out[n].y - q.y) * s) / (s - t) };
      return [...(s >= -1e-7 ? [q] : []), ...(crosses ? [cut] : [])];
    });
  }
  return out.length >= 3 ? [out] : [];
}

/** The part of `r` where g - f > 0, both linear. */
function nearerPart(r: Rings, f: Face, g: Face): Rings {
  const [a, b, c] = [0, 1, 2].map((i) => g.depth[i] - f.depth[i]);
  const l = Math.hypot(a, b);
  const n = { x: a / l, y: b / l };
  const pts = r.flat();
  const size = Math.max(...pts.map((p) => Math.abs(p.x)), ...pts.map((p) => Math.abs(p.y))) * 4 + 10;
  const o = { x: (-c * n.x) / l, y: (-c * n.y) / l };
  const t = { x: -n.y * size, y: n.x * size };
  const far = { x: n.x * size, y: n.y * size };
  const half = [o, { x: o.x + far.x, y: o.y + far.y }].flatMap((p, i) => (i ? [{ x: p.x + t.x, y: p.y + t.y }, { x: p.x - t.x, y: p.y - t.y }] : [{ x: p.x - t.x, y: p.y - t.y }, { x: p.x + t.x, y: p.y + t.y }]));
  return booleanPolygons(r, [half], "intersect");
}

const areaOf = (rs: Rings) => groupLoops(rs).reduce((n, g) => n + Math.abs(ringArea(g.outer)) - g.holes.reduce((m, h) => m + Math.abs(ringArea(h)), 0), 0);

/** Drop corners that lie on a straight side. */
function tidy(r: Vec2[]): Vec2[] {
  const out = r.filter((p, i) => {
    const a = r[(i + r.length - 1) % r.length];
    const b = r[(i + 1) % r.length];
    const l = dist(a, b);
    return l < 1e-9 || Math.abs(cross(sub(b, a), sub(p, a))) / l > 1e-4;
  });
  return out.length >= 3 ? out : r;
}

/** Depths closer than this count as touching, mm. */
const TOUCH = 0.01;
/** Smaller specks are left out, mm². */
const SPECK = 0.01;

export function drawSolids(solids: Sweep[], view: SolidView): SolidPicture {
  const faces = solids.flatMap((s, i) => facesOf(s, i, view));
  const seen = faces.map((f, i) => {
    let left: Rings = f.rings;
    for (let j = 0; j < faces.length && left.length; j++) {
      const g = faces[j];
      if (i === j || g.box[0] >= f.box[2] || g.box[2] <= f.box[0] || g.box[1] >= f.box[3] || g.box[3] <= f.box[1]) continue;
      const both = overlap(f, g);
      if (areaOf(both) < SPECK) continue;
      const gaps = both.flat().map((p) => depthAt(g, p) - depthAt(f, p));
      const min = Math.min(...gaps);
      const max = Math.max(...gaps);
      // In the same plane the later solid wins, as with shapes on paper.
      if (max < TOUCH && (min < -TOUCH || j < i)) continue;
      const hidden = min > -TOUCH ? both : nearerPart(both, f, g);
      if (hidden.length) left = booleanPolygons(left, hidden, "subtract");
    }
    return left;
  });

  const merged = (key: (f: Face) => string) => {
    const parts = new Map<string, { f: Face; rings: Rings }>();
    faces.forEach((f, i) => {
      if (areaOf(seen[i]) < SPECK) return;
      const k = `${f.solid}/${f.surface}/${key(f)}`;
      const had = parts.get(k);
      parts.set(k, { f, rings: had ? booleanPolygons(had.rings, seen[i], "union") : seen[i] });
    });
    return [...parts.values()].flatMap(({ f, rings }) =>
      groupLoops(rings)
        .filter((g) => Math.abs(ringArea(g.outer)) >= SPECK)
        .map((g) => ({ outer: tidy(g.outer), holes: g.holes.filter((h) => Math.abs(ringArea(h)) >= SPECK).map(tidy), color: f.color })),
    );
  };
  return { areas: merged((f) => f.color), edges: merged(() => "").map(({ outer, holes }) => ({ outer, holes })) };
}
