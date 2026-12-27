// Planar region operations: area/perimeter, 2D polygon booleans (Union,
// Subtract, Intersect), and enclosed-region boundary detection for hatching.
import type { Entity } from "./types";
import { type PrimContext, bandOffsets, entityBBox, flattenPrim, flattenWalk, holeRings, isFullEllipse, primsOf } from "./prims";
import type { BBox } from "./types";
import { lineLine } from "./intersections";
import { outlineOf } from "./hatch";
import { type Vec2, dist, sub } from "./vec";

const SNAP = 1e-5;

export function ringArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function ringPerimeter(pts: Vec2[], closed = true): number {
  let len = 0;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) len += dist(pts[i], pts[(i + 1) % pts.length]);
  return len;
}

export function pointInRing(p: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function pointInRings(p: Vec2, rings: Vec2[][]): boolean {
  let inside = false;
  for (const r of rings) if (pointInRing(p, r)) inside = !inside;
  return inside;
}

/** `pointInRings` for many points: a ring whose height the point misses is passed over without walking it. */
function ringsTest(rings: Vec2[][]): (p: Vec2) => boolean {
  const spans = rings.map((ring) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (const p of ring) {
      if (p.y < lo) lo = p.y;
      if (p.y > hi) hi = p.y;
    }
    return { ring, lo, hi };
  });
  return (p) => {
    let inside = false;
    for (const s of spans) if (p.y >= s.lo && p.y < s.hi && pointInRing(p, s.ring)) inside = !inside;
    return inside;
  };
}

function cleanRing(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > SNAP) out.push(p);
  if (out.length > 1 && dist(out[0], out[out.length - 1]) <= SNAP) out.pop();
  return out;
}

/** Convert a closed entity to a CCW polygon ring (null if open or unsupported). */
export function entityToRing(e: Entity, ctx?: PrimContext, tol = 0.25): Vec2[] | null {
  if (e.kind === "line" || e.kind === "arc" || e.kind === "guide" || e.kind === "dimension" || e.kind === "text" || e.kind === "symbol" || e.kind === "doubleLine")
    return null;
  if (e.kind === "polyline" && !e.closed) return null;
  if (e.kind === "spline" && !e.closed) return null;
  if (e.kind === "wall") {
    const rings = outlineOf(e, ctx);
    const outline = rings?.[0] ? cleanRing(rings[0]) : [];
    if (outline.length < 3) return null;
    if (ringArea(outline) < 0) outline.reverse();
    return outline;
  }
  if (e.kind === "ellipse" && !isFullEllipse(e)) return null;
  const prims = primsOf(e, ctx);
  if (!prims.length) return null;
  const pts = flattenWalk(prims, tol);
  const ring = cleanRing(pts);
  if (ring.length < 3) return null;
  if (ringArea(ring) < 0) ring.reverse();
  return ring;
}

/** Outline of a closed entity plus any holes cut in it, as rings for the polygon booleans (null if open). */
export function entityToRings(e: Entity, ctx?: PrimContext, tol = 0.25): Vec2[][] | null {
  if (e.kind === "wall") {
    // An opening splits a wall into separate solid pieces: every piece is its own outline.
    const pieces = (outlineOf(e, ctx) ?? [])
      .map((r) => cleanRing(r))
      .filter((r) => r.length >= 3)
      .map((r) => (ringArea(r) < 0 ? r.reverse() : r));
    return pieces.length ? pieces : null;
  }
  const outer = entityToRing(e.kind === "polyline" && e.holes ? { ...e, holes: undefined } : e, ctx, tol);
  if (!outer) return null;
  const holes = e.kind === "polyline" ? holeRings(e, tol).map((h) => cleanRing(h)).filter((h) => h.length >= 3) : [];
  return [outer, ...holes];
}

/**
 * Sort boolean-result loops into solid outlines and the holes inside them.
 * Each hole goes to the smallest outline that contains it; a loop that is a hole
 * of nothing becomes an outline of its own. Loops that nest inside a hole come out
 * as separate shapes.
 */
export function groupLoops(loops: Vec2[][]): { outer: Vec2[]; holes: Vec2[][] }[] {
  const solids = loops.filter((l) => ringArea(l) > 0).map((l) => ({ outer: l, holes: [] as Vec2[][], area: ringArea(l) }));
  for (const l of loops) {
    if (ringArea(l) > 0) continue;
    // A vertex can sit on the outline's own edge; test a point just inside the hole instead.
    const probe = interiorPoint([...l].reverse());
    let home: (typeof solids)[number] | null = null;
    for (const s of solids) if (pointInRing(probe, s.outer) && (!home || s.area < home.area)) home = s;
    if (home) home.holes.push(l);
    else solids.push({ outer: [...l].reverse(), holes: [], area: -ringArea(l) });
  }
  return solids.map(({ outer, holes }) => ({ outer, holes }));
}

/** Area and perimeter of a closed entity (null for open/non-area entities). */
export function entityAreaAndPerimeter(e: Entity, ctx?: PrimContext): { area: number; perimeter: number } | null {
  if (e.kind === "circle") return { area: Math.PI * e.r * e.r, perimeter: 2 * Math.PI * e.r };
  if (e.kind === "ellipse" && isFullEllipse(e)) {
    const a = e.rx;
    const b = e.ry;
    const perim = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
    return { area: Math.PI * a * b, perimeter: perim };
  }
  const rings = entityToRings(e, ctx, 0.05);
  if (!rings) return null;
  if (e.kind === "wall") {
    let area = 0;
    let perimeter = 0;
    for (const r of rings) {
      area += Math.abs(ringArea(r));
      perimeter += ringPerimeter(r, true);
    }
    return { area, perimeter };
  }
  // Holes take their area out of the outline and add their edges to the perimeter.
  let area = Math.abs(ringArea(rings[0]));
  let perimeter = ringPerimeter(rings[0], true);
  for (const h of rings.slice(1)) {
    area -= Math.abs(ringArea(h));
    perimeter += ringPerimeter(h, true);
  }
  return { area, perimeter };
}

// ------------------------------------------------ planar segment arrangement

type Seg = [Vec2, Vec2];

function ringsToSegs(rings: Vec2[][]): Seg[] {
  const segs: Seg[] = [];
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      if (dist(a, b) > SNAP) segs.push([a, b]);
    }
  }
  return segs;
}

export function splitAllSegments(segs: Seg[]): Seg[] {
  const cuts: number[][] = segs.map(() => [0, 1]);
  const testPair = (i: number, j: number) => {
    const [a0, a1] = segs[i];
    const [b0, b1] = segs[j];
    const da = sub(a1, a0);
    if (Math.max(a0.x, a1.x) + SNAP < Math.min(b0.x, b1.x) || Math.max(b0.x, b1.x) < Math.min(a0.x, a1.x) - SNAP) return;
    if (Math.max(a0.y, a1.y) + SNAP < Math.min(b0.y, b1.y) || Math.max(b0.y, b1.y) < Math.min(a0.y, a1.y) - SNAP) return;
    const db = sub(b1, b0);
    const hit = lineLine(a0, da, b0, db);
    if (hit) {
      if (hit.t >= -1e-6 && hit.t <= 1 + 1e-6 && hit.u >= -1e-6 && hit.u <= 1 + 1e-6) {
        cuts[i].push(Math.min(1, Math.max(0, hit.t)));
        cuts[j].push(Math.min(1, Math.max(0, hit.u)));
      }
      return;
    }
    // Collinear overlap: project endpoints of each segment onto the other.
    const la2 = da.x * da.x + da.y * da.y;
    const lb2 = db.x * db.x + db.y * db.y;
    if (la2 > 0) {
      const cross0 = (b0.x - a0.x) * da.y - (b0.y - a0.y) * da.x;
      if (Math.abs(cross0) <= SNAP * Math.sqrt(la2)) {
        for (const q of [b0, b1]) {
          const t = ((q.x - a0.x) * da.x + (q.y - a0.y) * da.y) / la2;
          if (t > 1e-6 && t < 1 - 1e-6) cuts[i].push(t);
        }
      }
    }
    if (lb2 > 0) {
      const cross1 = (a0.x - b0.x) * db.y - (a0.y - b0.y) * db.x;
      if (Math.abs(cross1) <= SNAP * Math.sqrt(lb2)) {
        for (const q of [a0, a1]) {
          const u = ((q.x - b0.x) * db.x + (q.y - b0.y) * db.y) / lb2;
          if (u > 1e-6 && u < 1 - 1e-6) cuts[j].push(u);
        }
      }
    }
  };
  if (segs.length <= 24) {
    for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) testPair(i, j);
  } else {
    // Uniform-grid broadphase: only segments that share a cell are tested against each other.
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let total = 0;
    for (const [p, q] of segs) {
      minX = Math.min(minX, p.x, q.x);
      minY = Math.min(minY, p.y, q.y);
      maxX = Math.max(maxX, p.x, q.x);
      maxY = Math.max(maxY, p.y, q.y);
      total += dist(p, q);
    }
    const extent = Math.max(maxX - minX, maxY - minY, 1e-9);
    // About two average segment lengths per cell, but never more than ~1024 cells along a side.
    const cell = Math.max((2 * total) / segs.length, extent / 1024, SNAP);
    const cellOf = (v: number, o: number) => Math.floor((v - o) / cell);
    const grid = new Map<string, number[]>();
    // A segment spanning many cells (a long diagonal among many short ones) would flood the grid,
    // up to ~1M cells for one line: those are tested directly against every other segment instead.
    const big: number[] = [];
    const isBig = new Uint8Array(segs.length);
    for (let i = 0; i < segs.length; i++) {
      const [p, q] = segs[i];
      const x0 = cellOf(Math.min(p.x, q.x) - SNAP, minX);
      const x1 = cellOf(Math.max(p.x, q.x) + SNAP, minX);
      const y0 = cellOf(Math.min(p.y, q.y) - SNAP, minY);
      const y1 = cellOf(Math.max(p.y, q.y) + SNAP, minY);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) {
        big.push(i);
        isBig[i] = 1;
        continue;
      }
      for (let cx = x0; cx <= x1; cx++)
        for (let cy = y0; cy <= y1; cy++) {
          const key = `${cx},${cy}`;
          const l = grid.get(key);
          if (l) l.push(i);
          else grid.set(key, [i]);
        }
    }
    // A pair sharing several cells is tested once: only in the cell holding the lower-left corner of their overlap.
    for (const [key, list] of grid) {
      const [cx, cy] = key.split(",").map(Number);
      for (let a = 0; a < list.length; a++)
        for (let b = a + 1; b < list.length; b++) {
          const i = list[a];
          const j = list[b];
          const [ip, iq] = segs[i];
          const [jp, jq] = segs[j];
          const ox = Math.max(cellOf(Math.min(ip.x, iq.x) - SNAP, minX), cellOf(Math.min(jp.x, jq.x) - SNAP, minX));
          const oy = Math.max(cellOf(Math.min(ip.y, iq.y) - SNAP, minY), cellOf(Math.min(jp.y, jq.y) - SNAP, minY));
          if (ox !== cx || oy !== cy) continue;
          testPair(i, j);
        }
    }
    for (const i of big)
      for (let j = 0; j < segs.length; j++) {
        if (j === i || (isBig[j] && j < i)) continue; // big-big pairs once
        const [ip, iq] = segs[i];
        const [jp, jq] = segs[j];
        // Cheap box reject before the exact test.
        if (Math.max(ip.x, iq.x) + SNAP < Math.min(jp.x, jq.x) - SNAP || Math.max(jp.x, jq.x) + SNAP < Math.min(ip.x, iq.x) - SNAP) continue;
        if (Math.max(ip.y, iq.y) + SNAP < Math.min(jp.y, jq.y) - SNAP || Math.max(jp.y, jq.y) + SNAP < Math.min(ip.y, iq.y) - SNAP) continue;
        testPair(i, j);
      }
  }
  const out: Seg[] = [];
  for (let i = 0; i < segs.length; i++) {
    const [a0, a1] = segs[i];
    const ts = cuts[i].sort((x, y) => x - y);
    const at = (t: number): Vec2 => ({ x: a0.x + (a1.x - a0.x) * t, y: a0.y + (a1.y - a0.y) * t });
    // Each piece starts where the last emitted one ended, so a run of cuts closer than SNAP
    // is absorbed into the next piece instead of opening a gap in the chain.
    const first = out.length;
    let p = at(ts[0]);
    for (let k = 1; k < ts.length; k++) {
      const q = at(ts[k]);
      if (dist(p, q) > SNAP) {
        out.push([p, q]);
        p = q;
      }
    }
    // A sub-SNAP tail is folded into the last piece so the segment still ends exactly at a1.
    const end = at(ts[ts.length - 1]);
    if (out.length > first) out[out.length - 1] = [out[out.length - 1][0], end];
  }
  return out;
}

interface HalfEdge {
  id: number;
  u: number;
  v: number;
  twin: number;
  ang: number;
  next: number;
  used: boolean;
}

interface Arrangement {
  verts: Vec2[];
  edges: HalfEdge[];
  faces: number[][];
  /** Connected component of every vertex (separate drawn shapes have different components). */
  comp: number[];
}

/**
 * Split a face walk that passes through the same vertex twice (a pinch) into simple loops.
 * Each loop is a list of half-edge ids, still with the face on its left.
 */
function splitPinches(arr: Arrangement, face: number[]): number[][] {
  const out: number[][] = [];
  const stack: number[] = [];
  const at = new Map<number, number>(); // vertex -> index in stack of the edge leaving it
  for (const eid of face) {
    const u = arr.edges[eid].u;
    const prior = at.get(u);
    if (prior !== undefined) {
      const loop = stack.splice(prior);
      for (const e of loop) at.delete(arr.edges[e].u);
      if (loop.length >= 3) out.push(loop);
    }
    at.set(u, stack.length);
    stack.push(eid);
  }
  if (stack.length >= 3) out.push(stack);
  return out;
}

function buildArrangement(rawSegs: Seg[], pruneDeadEnds = false): Arrangement {
  const split = splitAllSegments(rawSegs);
  const verts: Vec2[] = [];
  // Spatial hash (cell = SNAP): only the 3x3 neighbouring cells can hold a vertex within SNAP.
  const grid = new Map<number, number[]>();
  const cellOf = (v: number) => Math.floor(v / SNAP);
  // Far cells may share a key; the distance check below keeps their points apart.
  const cellKey = (cx: number, cy: number) => cx * 1000003 + cy;
  const vertKey = (p: Vec2): number => {
    const cx = cellOf(p.x);
    const cy = cellOf(p.y);
    let best = -1;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(cellKey(cx + dx, cy + dy));
        if (list) for (const i of list) if ((best < 0 || i < best) && dist(verts[i], p) <= SNAP) best = i;
      }
    if (best >= 0) return best;
    verts.push(p);
    const key = cellKey(cx, cy);
    const l = grid.get(key);
    if (l) l.push(verts.length - 1);
    else grid.set(key, [verts.length - 1]);
    return verts.length - 1;
  };
  const edgeKeys = new Set<string>();
  let pairs: [number, number][] = [];
  for (const [a, b] of split) {
    const u = vertKey(a);
    const v = vertKey(b);
    if (u === v) continue;
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    if (edgeKeys.has(key)) continue;
    edgeKeys.add(key);
    pairs.push([u, v]);
  }
  if (pruneDeadEnds) {
    let changed = true;
    while (changed) {
      changed = false;
      const deg = new Map<number, number>();
      for (const [u, v] of pairs) {
        deg.set(u, (deg.get(u) ?? 0) + 1);
        deg.set(v, (deg.get(v) ?? 0) + 1);
      }
      const next = pairs.filter(([u, v]) => (deg.get(u) ?? 0) >= 2 && (deg.get(v) ?? 0) >= 2);
      if (next.length !== pairs.length) {
        pairs = next;
        changed = true;
      }
    }
  }
  const edges: HalfEdge[] = [];
  const outByVert = new Map<number, number[]>();
  const addOut = (u: number, eid: number) => {
    let list = outByVert.get(u);
    if (!list) {
      list = [];
      outByVert.set(u, list);
    }
    list.push(eid);
  };
  for (const [u, v] of pairs) {
    const e0 = edges.length;
    const e1 = e0 + 1;
    edges.push({ id: e0, u, v, twin: e1, ang: Math.atan2(verts[v].y - verts[u].y, verts[v].x - verts[u].x), next: -1, used: false });
    edges.push({ id: e1, u: v, v: u, twin: e0, ang: Math.atan2(verts[u].y - verts[v].y, verts[u].x - verts[v].x), next: -1, used: false });
    addOut(u, e0);
    addOut(v, e1);
  }
  for (const list of outByVert.values()) {
    list.sort((a, b) => edges[a].ang - edges[b].ang);
  }
  for (const e of edges) {
    const list = outByVert.get(e.v)!;
    const idx = list.indexOf(e.twin);
    // Previous in CCW order around e.v keeps the face on the left of e.
    e.next = list[(idx - 1 + list.length) % list.length];
  }
  const faces: number[][] = [];
  for (let i = 0; i < edges.length; i++) {
    if (edges[i].used) continue;
    const face: number[] = [];
    let cur = i;
    let guard = 0;
    while (!edges[cur].used && guard++ <= edges.length) {
      edges[cur].used = true;
      face.push(cur);
      cur = edges[cur].next;
    }
    if (face.length >= 3 && cur === i) faces.push(face);
  }
  const parent = verts.map((_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (const e of edges) parent[find(e.u)] = find(e.v);
  return { verts, edges, faces, comp: verts.map((_, i) => find(i)) };
}

/** A point strictly inside a simple ring, whatever its winding: the middle of the first inside span on a scanline. */
export function interiorPoint(pts: Vec2[]): Vec2 {
  // Find a horizontal scanline through the midpoint of two distinct y-values and take the midpoint of the first inside span.
  const ys = [...new Set(pts.map((p) => p.y))].sort((a, b) => a - b);
  for (let i = 0; i + 1 < ys.length; i++) {
    const y = (ys[i] + ys[i + 1]) / 2;
    const xs: number[] = [];
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k];
      const b = pts[(k + 1) % pts.length];
      if ((a.y > y) !== (b.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
    }
    xs.sort((a, b) => a - b);
    if (xs.length >= 2) return { x: (xs[0] + xs[1]) / 2, y };
  }
  const c = pts.reduce((acc, p) => ({ x: acc.x + p.x / pts.length, y: acc.y + p.y / pts.length }), { x: 0, y: 0 });
  return c;
}

export type BooleanOp = "union" | "subtract" | "intersect";

/** 2D polygon boolean operation on two ring sets. Returns resulting boundary loops. */
export function booleanPolygons(ringsA: Vec2[][], ringsB: Vec2[][], op: BooleanOp): Vec2[][] {
  const segs = [...ringsToSegs(ringsA), ...ringsToSegs(ringsB)];
  if (!segs.length) return [];
  const arr = buildArrangement(segs, true);
  const keptEdges = new Set<number>();
  const [insideA, insideB] = [ringsTest(ringsA), ringsTest(ringsB)];
  const keepAt = (pt: Vec2) => {
    const inA = insideA(pt);
    const inB = insideB(pt);
    return op === "union" ? inA || inB : op === "subtract" ? inA && !inB : inA && inB;
  };
  for (const f of arr.faces) {
    const pts = f.map((eid) => arr.verts[arr.edges[eid].u]);
    const area = ringArea(pts);
    if (Math.abs(area) <= 1e-6) continue;
    // Every face is on the left of its half-edges, so a point just left of its longest edge is in the face,
    // next to its own boundary. (A point deep inside could land in an island or hole that is a separate
    // piece, which is not part of this face's walk.) A thin wall or narrow gap beside the edge could put
    // one probe on the far side of it, so probe at three distances and take the majority.
    let best = f[0];
    for (const eid of f) if (dist(arr.verts[arr.edges[eid].u], arr.verts[arr.edges[eid].v]) > dist(arr.verts[arr.edges[best].u], arr.verts[arr.edges[best].v])) best = eid;
    const a = arr.verts[arr.edges[best].u];
    const b = arr.verts[arr.edges[best].v];
    const len = dist(a, b);
    const e0 = Math.max(1e-4, Math.min(len * 1e-3, 0.01));
    let votes = 0;
    let valid = 0;
    for (const eps of [e0 / 64, e0 / 8, e0]) {
      const probe = { x: (a.x + b.x) / 2 - ((b.y - a.y) / len) * eps, y: (a.y + b.y) / 2 + ((b.x - a.x) / len) * eps };
      // The probe must be on the face's side of its own outline: inside it for a solid face, outside it for an island's outside.
      if (pointInRing(probe, pts) !== area > 0) continue;
      valid++;
      if (keepAt(probe)) votes++;
    }
    const keep = valid ? votes * 2 > valid : area > 0 && keepAt(interiorPoint(pts));
    if (keep) for (const eid of f) keptEdges.add(eid);
  }
  // Cancel internal edges shared by two kept faces.
  const boundary = new Set<number>();
  for (const eid of keptEdges) {
    if (!keptEdges.has(arr.edges[eid].twin)) boundary.add(eid);
  }
  const outByVert = new Map<number, number[]>();
  for (const eid of boundary) {
    const u = arr.edges[eid].u;
    let list = outByVert.get(u);
    if (!list) {
      list = [];
      outByVert.set(u, list);
    }
    list.push(eid);
  }
  const visited = new Set<number>();
  const loops: Vec2[][] = [];
  // At a vertex where several boundary edges leave (a pinch), turn as far left as possible: take the
  // first outgoing edge clockwise from the way back. Each loop then hugs one face instead of
  // wandering between two that only touch at a point.
  const turnFrom = (cur: number): number | undefined => {
    const back = arr.edges[arr.edges[cur].twin].ang;
    let pick: number | undefined;
    let bestTurn = Infinity;
    for (const cand of outByVert.get(arr.edges[cur].v) ?? []) {
      let turn = back - arr.edges[cand].ang;
      while (turn <= 1e-12) turn += 2 * Math.PI;
      while (turn > 2 * Math.PI) turn -= 2 * Math.PI;
      if (turn < bestTurn) {
        bestTurn = turn;
        pick = cand;
      }
    }
    return pick;
  };
  for (const start of boundary) {
    if (visited.has(start)) continue;
    const loop: Vec2[] = [];
    let cur: number | undefined = start;
    let guard = 0;
    while (cur !== undefined && !visited.has(cur) && guard++ <= boundary.size) {
      visited.add(cur);
      loop.push(arr.verts[arr.edges[cur].u]);
      cur = turnFrom(cur);
    }
    const cleaned = cleanRing(loop);
    if (cleaned.length >= 3 && Math.abs(ringArea(cleaned)) > 1e-6) loops.push(cleaned);
  }
  return loops;
}

const NOT_REGION = new Set(["guide", "dimension", "text", "symbol"]);

/** Where a doorway or window is shut: across the middle of the wall (a floor finish), or along both faces (a room's size). */
export type OpeningEdge = "middle" | "faces";

function segsOf(e: Entity, ctx: PrimContext | undefined, out: Seg[], edge: OpeningEdge): void {
  if (e.kind === "wall") {
    // A wall bounds a region by its solid parts only. A door or window swing drawn in an opening is not
    // a boundary, and the opening itself is shut, so a room stays closed at its doorways.
    const rings = outlineOf(e, ctx);
    if (rings) {
      for (const r of rings) for (let i = 0; i < r.length; i++) if (dist(r[i], r[(i + 1) % r.length]) > SNAP) out.push([r[i], r[(i + 1) % r.length]]);
      const len = dist(e.a, e.b);
      if (e.openings?.length && len > SNAP) {
        const d = { x: (e.b.x - e.a.x) / len, y: (e.b.y - e.a.y) / len };
        const [lo, hi] = bandOffsets(e.thickness, e.justify);
        for (const off of edge === "faces" ? [lo, hi] : [(lo + hi) / 2]) {
          const o = { x: e.a.x - d.y * off, y: e.a.y + d.x * off };
          for (const op of e.openings) {
            if (op.width <= SNAP) continue;
            const s = op.at - op.width / 2;
            const t = op.at + op.width / 2;
            out.push([
              { x: o.x + d.x * s, y: o.y + d.y * s },
              { x: o.x + d.x * t, y: o.y + d.y * t },
            ]);
          }
        }
      }
      return;
    }
  }
  for (const pr of primsOf(e, ctx)) {
    if (pr.t === "xline") continue;
    const pts = flattenPrim(pr, 0.25).pts;
    for (let i = 0; i + 1 < pts.length; i++) if (dist(pts[i], pts[i + 1]) > SNAP) out.push([pts[i], pts[i + 1]]);
  }
}

const insideBox = (b: BBox, w: BBox) => b.minX >= w.minX && b.maxX <= w.maxX && b.minY >= w.minY && b.maxY <= w.maxY;

/**
 * Run `solve` on the segments of the entities near `p`, widening the window until the answer
 * lies entirely inside it (nothing outside the window can then cut it), so a click in a big
 * drawing doesn't flatten every far-away entity. Falls back to all entities.
 */
function solveNear<T>(p: Vec2, entities: Entity[], ctx: PrimContext | undefined, solve: (segs: Seg[]) => { value: T; box: BBox } | null, edge: OpeningEdge = "middle"): T | null {
  const cands = entities.filter((e) => !NOT_REGION.has(e.kind));
  const all = () => {
    const segs: Seg[] = [];
    for (const e of cands) segsOf(e, ctx, segs, edge);
    return solve(segs)?.value ?? null;
  };
  if (cands.length <= 64) return all();
  const boxes = cands.map((e) => entityBBox(e, ctx));
  let half = 500;
  for (let round = 0; round < 6; round++, half *= 4) {
    const win: BBox = { minX: p.x - half, minY: p.y - half, maxX: p.x + half, maxY: p.y + half };
    const segs: Seg[] = [];
    let skipped = false;
    cands.forEach((e, i) => {
      const b = boxes[i];
      if (!b || (b.maxX >= win.minX && b.minX <= win.maxX && b.maxY >= win.minY && b.minY <= win.maxY)) segsOf(e, ctx, segs, edge);
      else skipped = true;
    });
    if (!skipped) break;
    const r = solve(segs);
    if (r && insideBox(r.box, win)) return r.value;
  }
  return all();
}

const boxOfRing = (pts: Vec2[]): BBox => {
  const b: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const q of pts) {
    b.minX = Math.min(b.minX, q.x);
    b.minY = Math.min(b.minY, q.y);
    b.maxX = Math.max(b.maxX, q.x);
    b.maxY = Math.max(b.maxY, q.y);
  }
  return b;
};

interface FaceLoop {
  pts: Vec2[];
  area: number;
  face: number;
}

/** The simple positive-area loops of the arrangement's faces that contain `p`, smallest first. */
function loopsAround(p: Vec2, arr: Arrangement): { best: FaceLoop; faceOf: Map<number, number[][]> } | null {
  let best: FaceLoop | null = null;
  const faceOf = new Map<number, number[][]>();
  arr.faces.forEach((f, fi) => {
    const loops = splitPinches(arr, f);
    faceOf.set(fi, loops);
    for (const l of loops) {
      const pts = l.map((eid) => arr.verts[arr.edges[eid].u]);
      const area = ringArea(pts);
      if (area <= 1e-5 || !pointInRing(p, pts)) continue;
      if (!best || area < best.area) best = { pts, area, face: fi };
    }
  });
  return best ? { best, faceOf } : null;
}

/** Find the minimal closed boundary loop enclosing point `p` from visible entities. */
export function findEnclosedRegion(p: Vec2, entities: Entity[], ctx?: PrimContext): Vec2[] | null {
  return solveNear(p, entities, ctx, (segs) => {
    if (segs.length < 3) return null;
    const hit = loopsAround(p, buildArrangement(segs, true));
    if (!hit) return null;
    const value = cleanRing(hit.best.pts);
    return { value, box: boxOfRing(value) };
  });
}

/**
 * findEnclosedRegion for many points between the same shapes: the lines are cut at their crossings once for all of them.
 * On a sheet with thousands of lines that is most of the work.
 */
export function enclosedRegions(entities: Entity[], ctx?: PrimContext): (p: Vec2) => Vec2[] | null {
  let faces: { pts: Vec2[]; area: number; box: BBox }[] | null = null;
  const all = () => {
    const segs: Seg[] = [];
    for (const e of entities) if (!NOT_REGION.has(e.kind)) segsOf(e, ctx, segs, "middle");
    if (segs.length < 3) return [];
    const arr = buildArrangement(segs, true);
    return arr.faces.flatMap((f) => splitPinches(arr, f)).flatMap((l) => {
      const pts = l.map((eid) => arr.verts[arr.edges[eid].u]);
      const area = ringArea(pts);
      return area > 1e-5 ? [{ pts, area, box: boxOfRing(pts) }] : [];
    }).sort((a, b) => a.area - b.area);
  };
  return (p) => {
    faces ??= all();
    const hit = faces.find(({ box: b, pts }) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY && pointInRing(p, pts));
    return hit ? cleanRing(hit.pts) : null;
  };
}

/**
 * Like findEnclosedRegion, but when closed shapes sit inside the region they are
 * cut out of it: returns the outline followed by one ring per island (holes).
 */
export function findEnclosedRegionWithHoles(p: Vec2, entities: Entity[], ctx?: PrimContext, edge?: OpeningEdge): Vec2[][] | null {
  return solveNear(p, entities, ctx, (segs) => {
    if (segs.length < 3) return null;
    const arr = buildArrangement(segs, true);
    const hit = loopsAround(p, arr);
    if (!hit) return null;
    const outer = cleanRing(hit.best.pts);
    const outerComp = arr.comp[arr.edges[arr.faces[hit.best.face][0]].u];
    const islands: Vec2[][] = [];
    // An island that touches the outline at a single point is part of the same face walk: it comes out
    // of the pinch split as a clockwise loop of that face.
    for (const l of hit.faceOf.get(hit.best.face) ?? []) {
      const pts = l.map((eid) => arr.verts[arr.edges[eid].u]);
      if (ringArea(pts) < -1e-5) {
        const ring = cleanRing([...pts].reverse());
        if (ring.length >= 3) islands.push(ring);
      }
    }
    // The outer boundary of a separate drawn shape (traced clockwise) that lies inside this region is an island too.
    // Two shapes touching at a corner share one face walk: take its pinch-split loops.
    for (let fi = 0; fi < arr.faces.length; fi++) {
      const f = arr.faces[fi];
      if (arr.comp[arr.edges[f[0]].u] === outerComp) continue;
      for (const l of hit.faceOf.get(fi) ?? []) {
        const pts = l.map((eid) => arr.verts[arr.edges[eid].u]);
        if (ringArea(pts) >= -1e-5) continue;
        const ring = cleanRing([...pts].reverse());
        if (ring.length < 3) continue;
        // A shape that surrounds the region has a bigger outline; one inside it has a smaller one.
        if (Math.abs(ringArea(ring)) >= hit.best.area || !pointInRing(interiorPoint(ring), outer)) continue;
        islands.push(ring);
      }
    }
    // Islands inside other islands are their own shapes again, not holes.
    const holes = islands.filter((a) => {
      const ap = interiorPoint(a);
      return !islands.some((b) => b !== a && Math.abs(ringArea(b)) > Math.abs(ringArea(a)) && pointInRing(ap, b));
    });
    return { value: [outer, ...holes.map((h) => [...h].reverse())], box: boxOfRing(outer) };
  }, edge);
}
