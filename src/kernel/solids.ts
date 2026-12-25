// Simple solids drawn as a flat 3D-looking picture. The visible part of every face is worked out
// exactly, so the result is plain closed shapes that don't cover each other and hidden edges are never
// drawn. Solids may stand in any order, touch, or pass through one another.
//
// Space: x to the right, y away from the viewer, z up (mm).
import { type Box3, type Camera, type Vec3, cameraFor, dot3 } from "./camera3d";
import type { ViewSpec } from "./solidViews";
import { type Vec2, cross, dist, sub } from "./vec";
import { tint } from "./materials";
import type { Transform2D } from "./transform";
import { booleanPolygons, groupLoops, ringArea } from "./regionOps";

export type { Vec3 } from "./camera3d";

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
  /** Which way the grain of its material runs. Given: every area tells where the material lands in the picture. */
  grain?: "x" | "y" | "z";
}

interface Region {
  outer: Vec2[];
  holes: Vec2[][];
  /** Which solid it belongs to: its place in the list. */
  solid: number;
}

export interface SolidPicture {
  /** Coloured areas. None of them overlap. */
  areas: (Region & { color: string; /** mm of material to the picture, for solids with a grain */ map?: Transform2D })[];
  /** Visible edges, as closed outlines. */
  edges: Region[];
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
  map?: Transform2D;
}

/** The box around all solids. */
export function solidsBox(solids: Sweep[]): Box3 {
  const pts = solids.flatMap((s) => s.outline.flatMap((p) => [at(s.axis, p, s.from), at(s.axis, p, s.from + s.length)]));
  const all = (k: keyof Vec3, f: (a: number, b: number) => number, start: number) => pts.reduce((m, p) => f(m, p[k]), start);
  return {
    min: { x: all("x", Math.min, Infinity), y: all("y", Math.min, Infinity), z: all("z", Math.min, Infinity) },
    max: { x: all("x", Math.max, -Infinity), y: all("y", Math.max, -Infinity), z: all("z", Math.max, -Infinity) },
  };
}

/** Light from above and the front: tops are lighter, the visible side and undersides are darker. In steps, so round bodies show bands. */
function shade(side: number, n: Vec3): number {
  const turned = side ? Math.max(0, n.x * side) : Math.abs(n.x);
  const t = n.z > 0 ? 0.45 * n.z * n.z : -0.35 * n.z * n.z;
  return Math.round((t - 0.22 * turned) / 0.055) * 0.055;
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

/**
 * How a flat sheet of material on a face lands in the picture: its x axis runs with the grain. Measured from
 * the origin of space, so it runs on across pieces that lie flush. In perspective it is exact at the middle of the face.
 */
function materialMap(ring: Vec3[], n: Vec3, grain: "x" | "y" | "z", cam: Camera): Transform2D {
  const unit = (k: string): Vec3 => ({ x: k === "x" ? 1 : 0, y: k === "y" ? 1 : 0, z: k === "z" ? 1 : 0 });
  // On an end face, where the grain points at you, take the most level direction there is.
  const along = [grain, "x", "y", "z"].map((k) => ({ d: unit(k), lean: dot3(unit(k), n) })).find((c) => Math.abs(c.lean) < 0.9)!;
  const flat: Vec3 = { x: along.d.x - n.x * along.lean, y: along.d.y - n.y * along.lean, z: along.d.z - n.z * along.lean };
  const l = Math.hypot(flat.x, flat.y, flat.z);
  const u: Vec3 = { x: flat.x / l, y: flat.y / l, z: flat.z / l };
  const v: Vec3 = { x: n.y * u.z - n.z * u.y, y: n.z * u.x - n.x * u.z, z: n.x * u.y - n.y * u.x };
  const mid = (k: keyof Vec3) => ring.reduce((s, p) => s + p[k], 0) / ring.length;
  const c: Vec3 = { x: mid("x"), y: mid("y"), z: mid("z") };
  const step = (d: Vec3): Vec2 => {
    const q = (k: number) => cam.project({ x: c.x + d.x * k, y: c.y + d.y * k, z: c.z + d.z * k });
    const [a, b] = [q(0.5), q(-0.5)];
    return sub(a, b);
  };
  const [p, du, dv] = [cam.project(c), step(u), step(v)];
  const [cu, cv] = [dot3(c, u), dot3(c, v)];
  return { a: du.x, b: du.y, c: dv.x, d: dv.y, e: p.x - du.x * cu - dv.x * cv, f: p.y - du.y * cu - dv.y * cv };
}

function facesOf(s: Sweep, solid: number, cam: Camera): Face[] {
  const out: Face[] = [];
  const add = (rings3: Vec3[][], n: Vec3, surface: number) => {
    const ring3 = rings3[0];
    if (cam.facing(n, ring3[0]) < 1e-9) return;
    const flat = rings3.map((r) => r.map((p) => cam.project(p)));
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
    const d0 = cam.depth(ring3[0]);
    const du = cam.depth(ring3[i1]) - d0;
    const dv = cam.depth(ring3[i2]) - d0;
    const a = (du * v.y - dv * u.y) / det;
    const b = (dv * u.x - du * v.x) / det;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    out.push({ rings, depth: [a, b, d0 - a * pts[0].x - b * pts[0].y], color: tint(s.color, shade(cam.side, n)), solid, surface, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], convex: convex(rings), ...(s.grain ? { map: materialMap(ring3, n, s.grain, cam) } : {}) });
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

/** Whether `g` lies behind `f` wherever they could overlap, seen from their boxes alone: then it can't cover any of it. */
function surelyBehind(g: Face, f: Face): boolean {
  const [a, b, c] = [0, 1, 2].map((i) => g.depth[i] - f.depth[i]);
  // A little wider, for the rounding of the cut. The gap in depth is linear, so it is largest at a corner.
  const [x0, y0, x1, y1] = [Math.max(f.box[0], g.box[0]) - TOUCH, Math.max(f.box[1], g.box[1]) - TOUCH, Math.min(f.box[2], g.box[2]) + TOUCH, Math.min(f.box[3], g.box[3]) + TOUCH];
  return (a > 0 ? a * x1 : a * x0) + (b > 0 ? b * y1 : b * y0) + c < -TOUCH;
}

/** The same rings in fewer lists: those whose boxes are clear of each other go together, so they can be cut away in one go. */
function apart(covers: Rings[]): Rings[] {
  const lists: { rings: Rings; boxes: Face["box"][] }[] = [];
  for (const rings of covers) {
    const box: Face["box"] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rings) for (const p of r) {
      box[0] = Math.min(box[0], p.x);
      box[1] = Math.min(box[1], p.y);
      box[2] = Math.max(box[2], p.x);
      box[3] = Math.max(box[3], p.y);
    }
    const home = lists.find((l) => l.boxes.every((b) => box[0] > b[2] + TOUCH || box[2] < b[0] - TOUCH || box[1] > b[3] + TOUCH || box[3] < b[1] - TOUCH));
    if (home) {
      home.rings.push(...rings);
      home.boxes.push(box);
    } else lists.push({ rings: [...rings], boxes: [box] });
  }
  return lists.map((l) => l.rings);
}

export function drawSolids(solids: Sweep[], view: ViewSpec): SolidPicture {
  const cam = cameraFor(view, solidsBox(solids));
  const faces = solids.flatMap((s, i) => facesOf(s, i, cam));
  const seen = faces.map((f, i) => {
    const covers: { rings: Rings; area: number }[] = [];
    const whole = areaOf(f.rings);
    for (let j = 0; j < faces.length; j++) {
      const g = faces[j];
      if (i === j || g.box[0] >= f.box[2] || g.box[2] <= f.box[0] || g.box[1] >= f.box[3] || g.box[3] <= f.box[1]) continue;
      if (surelyBehind(g, f)) continue;
      const both = overlap(f, g);
      const area = areaOf(both);
      if (area < SPECK) continue;
      const gaps = both.flat().map((p) => depthAt(g, p) - depthAt(f, p));
      const min = Math.min(...gaps);
      const max = Math.max(...gaps);
      // In the same plane the later solid wins, as with shapes on paper.
      if (max < TOUCH && (min < -TOUCH || j < i)) continue;
      if (min > -TOUCH) {
        if (area > whole - SPECK / 2) return []; // all of it is behind this one
        covers.push({ rings: both, area });
      } else {
        const rings = nearerPart(both, f, g);
        if (rings.length) covers.push({ rings, area: areaOf(rings) });
      }
    }
    // The biggest first: what they leave is often nothing, and then the rest needn't be cut away.
    covers.sort((a, b) => b.area - a.area);
    let left: Rings = f.rings;
    for (const rings of apart(covers.map((c) => c.rings))) {
      left = booleanPolygons(left, rings, "subtract");
      if (areaOf(left) < SPECK) return [];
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
        .map((g) => ({ outer: tidy(g.outer), holes: g.holes.filter((h) => Math.abs(ringArea(h)) >= SPECK).map(tidy), color: f.color, solid: f.solid, ...(f.map ? { map: f.map } : {}) })),
    );
  };
  return { areas: merged((f) => (f.map ? `${f.color}${Object.values(f.map).map((v) => v.toFixed(6))}` : f.color)), edges: merged(() => "").map(({ outer, holes, solid }) => ({ outer, holes, solid })) };
}
