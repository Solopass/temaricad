// What carries the roof of a house, seen from above: trusses, rafters or joists at even distances, ridges, hips and valleys,
// the beams of porches, beams where no wall stands below, and headers over openings. At real size, by the floor plan.
import type { ElevationOpening } from "./elevation";
import { grownRings } from "./foundation";
import { booleanPolygons, pointInRing, pointInRings, ringArea } from "./regionOps";
import { type Rect, type RoofFace, type RoofPart, type RoofSide, coverOf, planesOf, rectanglesIn, ringOf } from "./roof";
import { spansAt } from "./section";
import type { Vec2 } from "./vec";

export type Frame = "trusses" | "rafters";
/** end: over a gable wall. valley: lies on the roof below it. porch: rafters of a porch. */
export type MemberKind = "truss" | "rafter" | "joist" | "end" | "valley" | "porch";
export interface Member {
  kind: MemberKind;
  a: Vec2;
  b: Vec2;
}
export interface FramingSpec {
  form: "gable" | "hip" | "flat" | "shed";
  frame: Frame;
  spacing: number;
  /** The building's own roof, and that of every porch. */
  main: RoofPart[];
  porches: RoofPart[];
  faces: RoofFace[];
  outline: Vec2[][];
  /** Outside of the walls, and the walls themselves. */
  rings: Vec2[][];
  bands: Vec2[][];
  openings: ElevationOpening[];
  overhang: number;
}
/** A stretch of building that one row of trusses, rafters or joists goes across. */
export interface Bay {
  rect: Rect;
  /** Which way they run. */
  run: "x" | "y";
  span: number;
}
export interface FramingPlan {
  members: Member[];
  bays: Bay[];
  /** Where a row ends over no wall. */
  beams: [Vec2, Vec2][];
  /** Openings in walls that carry something, or stand outside; `span`: how wide the roof over them is. */
  headers: { opening: ElevationOpening; span: number; outside: boolean }[];
}

/** Half of a member, so that the outer ones stand on the wall. */
const HALF = 19;
/** Closer than this two of them are one. */
const CLOSE = 100;
const flip = (p: Vec2): Vec2 => ({ x: p.y, y: p.x });
type Span = [number, number];

/** From one end to the other: the ends themselves, and between them every `by` from the first. */
export function placesAlong(lo: number, hi: number, by: number, ends: [boolean, boolean] = [true, true]): number[] {
  const at: number[] = [];
  // From an end that has a wall; the other end only when the first has none.
  const [from, way] = !ends[0] && ends[1] ? [hi, -1] : [lo, 1];
  for (let i = 1; ; i++) {
    const v = from + way * i * by;
    if (v <= lo + CLOSE || v >= hi - CLOSE) break;
    at.push(v);
  }
  if (ends[0]) at.push(lo + HALF);
  if (ends[1]) at.push(hi - HALF);
  return at.sort((a, b) => a - b);
}

const and = (a: Span[], b: Span[]): Span[] => a.flatMap(([p, q]) => b.flatMap(([r, s]): Span[] => (Math.min(q, s) - Math.max(p, r) > 1 ? [[Math.max(p, r), Math.min(q, s)]] : [])));
/** What is left of a stretch without others. */
function without(whole: Span, taken: Span[]): Span[] {
  let left: Span[] = [whole];
  for (const [r, s] of taken) left = left.flatMap(([p, q]): Span[] => (s <= p || r >= q ? [[p, q]] : ([[p, r], [s, q]] as Span[]).filter(([u, v]) => v - u > 1)));
  return left;
}

/** Everything below works on rows whose members run along x; the others are turned over the diagonal first. */
const turned = (run: "x" | "y") => (run === "x" ? (p: Vec2) => p : flip);
/** Where a line at t, along the members, goes through shapes. */
const cross = (rings: Vec2[][], run: "x" | "y", t: number): Span[] => {
  const list = rings.flatMap((r) => spansAt(run === "x" ? r : r.map(flip), t + 0.013)).sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const [a, b] of list) {
    const last = out.at(-1);
    if (last && a - last[1] < 1) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
};
/** The same through one face with holes. */
const throughFace = (f: RoofFace, run: "x" | "y", t: number): Span[] => cross([f.rings[0]], run, t).flatMap((s) => without(s, cross(f.rings.slice(1), run, t)));

const has = (r: Rect, p: Vec2) => p.x > r.minX && p.x < r.maxX && p.y > r.minY && p.y < r.maxY;
/** Members go across the ridge. */
const runOf = (p: RoofPart): "x" | "y" => (p.sides.left === "slope" || p.sides.right === "slope" ? "x" : "y");

/** Parts that are one roof in two pieces, put together again. */
function whole(parts: RoofPart[]): RoofPart[] {
  const out: RoofPart[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < 1;
  for (const p of parts) {
    const i = out.findIndex((q) => runOf(q) === runOf(p) && near(q.height, p.height) && (runOf(p) === "x" ? near(q.minX, p.minX) && near(q.maxX, p.maxX) && p.minY < q.maxY + 1 && p.maxY > q.minY - 1 : near(q.minY, p.minY) && near(q.maxY, p.maxY) && p.minX < q.maxX + 1 && p.maxX > q.minX - 1));
    if (i < 0) {
      out.push(p);
      continue;
    }
    const q = out[i];
    const [lowX, lowY, highX, highY] = [p.minX < q.minX ? p : q, p.minY < q.minY ? p : q, p.maxX > q.maxX ? p : q, p.maxY > q.maxY ? p : q];
    out[i] = { ...q, minX: lowX.minX, minY: lowY.minY, maxX: highX.maxX, maxY: highY.maxY, eave: Math.max(p.eave, q.eave), sides: { bottom: lowY.sides.bottom, left: lowX.sides.left, top: highY.sides.top, right: highX.sides.right } };
  }
  return out;
}

/** Rectangles side by side that make up an outline, the largest first. */
function tiles(rings: Vec2[][]): Rect[] {
  const out: Rect[] = [];
  let rest = rings;
  for (let guard = 0; guard < 40 && rest.length; guard++) {
    const [r] = rectanglesIn(rest);
    if (!r) break;
    out.push(r);
    rest = booleanPolygons(rest, [ringOf(r)], "subtract").filter((l) => Math.abs(ringArea(l)) > 2500);
  }
  return out;
}

export function framingPlan(s: FramingSpec): FramingPlan {
  const members: Member[] = [];
  const bays: Bay[] = [];
  const beams: [Vec2, Vec2][] = [];
  const add = (kind: MemberKind, run: "x" | "y", t: number, [a, b]: Span) => {
    const T = turned(run);
    if (b - a > 50) members.push({ kind, a: T({ x: a, y: t }), b: T({ x: b, y: t }) });
  };
  /** Extents of a rectangle along the members and across them. */
  const along = (r: Rect, run: "x" | "y"): [Span, Span] => (run === "x" ? [[r.minX, r.maxX], [r.minY, r.maxY]] : [[r.minY, r.maxY], [r.minX, r.maxX]]);
  const facesOf = (p: RoofPart) => s.faces.filter((f) => planesOf(p).some((q) => Math.abs(q.a - f.plane.a) < 1e-9 && Math.abs(q.b - f.plane.b) < 1e-9 && Math.abs(q.c - f.plane.c) < 1e-3));

  /** The lines that carry a row, and beams where there is no wall below them. */
  const carriers: { run: "x" | "y"; at: number; t: Span; span: number }[] = [];
  const total = (l: Span[]) => l.reduce((n, [p, q]) => n + q - p, 0);
  /** The parts of such a line, at one end of a row, that no wall stands below. The wall may stand a little to this or that side of it. */
  const unwalled = (run: "x" | "y", at: number, way: number, t: Span): Span[] =>
    [-60, 0, 30, 60, 100, 150].map((d) => without(t, cross(s.bands, run === "x" ? "y" : "x", at + way * d))).sort((a, b) => total(a) - total(b))[0].filter(([p, q]) => q - p > 300);
  const carry = (run: "x" | "y", [lo, hi]: Span, t: Span, span: number) => {
    const T = turned(run);
    for (const [at, way] of [[lo, 1], [hi, -1]] as const) {
      carriers.push({ run, at, t, span });
      for (const [p, q] of unwalled(run, at, way, t)) {
        const line: [Vec2, Vec2] = [T({ x: at, y: p }), T({ x: at, y: q })];
        // Two rows may end on the same line.
        if (!beams.some((b) => b.every((c, i) => Math.hypot(c.x - line[i].x, c.y - line[i].y) < 300))) beams.push(line);
      }
    }
  };

  if (s.form === "flat") {
    for (const r of tiles(s.rings)) {
      // Across the shorter way, unless a somewhat longer one ends on walls where this one doesn't.
      const short = r.maxX - r.minX <= r.maxY - r.minY ? "x" : "y";
      const long = short === "x" ? "y" : "x";
      const need = (run: "x" | "y") => { const [[lo, hi], t] = along(r, run); return [...unwalled(run, lo, 1, t), ...unwalled(run, hi, -1, t)].length; };
      const far = (run: "x" | "y") => { const [[lo, hi]] = along(r, run); return hi - lo; };
      const run = need(short) && !need(long) && far(long) <= far(short) * 1.5 ? long : short;
      const [[lo, hi], t] = along(r, run);
      const T = turned(run);
      const past = (at: number, way: number, y: number) => (s.rings.some((o) => pointInRing(T({ x: at + way * 50, y }), o)) ? at : at + way * s.overhang);
      for (const y of placesAlong(t[0], t[1], s.spacing)) for (const span of and([[past(lo, -1, y), past(hi, 1, y)]], cross(s.outline, run, y))) add("joist", run, y, span);
      bays.push({ rect: r, run, span: hi - lo });
      carry(run, [lo, hi], t, hi - lo);
    }
  } else if (s.form === "gable") {
    const parts = whole(s.main);
    parts.forEach((p, i) => {
      const before = parts.slice(0, i);
      const run = runOf(p);
      const [[lo, hi], [t0, t1]] = along(p, run);
      const [first, last] = run === "x" ? [p.sides.bottom, p.sides.top] : [p.sides.left, p.sides.right];
      const T = turned(run);
      const own = facesOf(p);
      const free: number[] = [];
      for (const y of placesAlong(t0, t1, s.spacing, [first === "gable", last === "gable"])) {
        const end = (first === "gable" && y < t0 + CLOSE) || (last === "gable" && y > t1 - CLOSE);
        if (before.some((q) => has(q, T({ x: (lo + hi) / 2, y })))) {
          for (const f of own) for (const span of throughFace(f, run, y)) add(s.frame === "trusses" ? "valley" : "rafter", run, y, span);
          continue;
        }
        free.push(y);
        if (s.frame === "trusses") for (const span of and([[lo - p.eave, hi + p.eave]], cross(s.outline, run, y))) add(end ? "end" : "truss", run, y, span);
        else for (const f of own) for (const span of throughFace(f, run, y)) add(end ? "end" : "rafter", run, y, span);
      }
      // Without the length that lies on the roof of a larger part.
      const [mid, other] = [(lo + hi) / 2, before.map((q) => along(q, run))];
      const [t] = without([t0, t1], other.filter(([[u0, u1]]) => mid > u0 && mid < u1).map(([, v]) => v));
      if (!t || !free.length) return;
      const [a, b] = [T({ x: lo, y: t[0] }), T({ x: hi, y: t[1] })];
      bays.push({ rect: { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) }, run, span: hi - lo });
      carry(run, [lo, hi], t, hi - lo);
    });
  } else {
    // A hip roof: rafters go up every slope, from the wall to the ridge or to a hip.
    const all = s.rings.flat();
    for (const run of ["x", "y"] as const) {
      const v = all.map((p) => (run === "x" ? p.y : p.x));
      for (const f of s.faces.filter((g) => s.main.some((p) => facesOf(p).includes(g)) && (run === "x" ? Math.abs(g.plane.a) > 1e-9 : Math.abs(g.plane.b) > 1e-9)))
        for (const y of placesAlong(Math.min(...v), Math.max(...v), s.spacing)) for (const span of throughFace(f, run, y)) add("rafter", run, y, span);
    }
    const shedRun = s.form === "shed" && s.main.length ? (s.main[0].sides.left === "slope" || s.main[0].sides.right === "slope" ? "x" : "y") : null;
    for (const r of tiles(s.rings)) {
      // A wing is a piece of a longer rectangle, which says which way its ridge runs.
      const q = rectanglesIn(s.rings).find((x) => x.minX < r.minX + 1 && x.maxX > r.maxX - 1 && x.minY < r.minY + 1 && x.maxY > r.maxY - 1) ?? r;
      const run = shedRun ?? (q.maxX - q.minX <= q.maxY - q.minY ? "x" : "y");
      bays.push({ rect: r, run, span: run === "x" ? r.maxX - r.minX : r.maxY - r.minY });
    }
  }

  for (const p of s.porches) {
    const sloped = p.slope > 0 && Object.values(p.sides).includes("slope");
    const joined = (Object.keys(p.sides) as RoofSide[]).find((k) => p.sides[k] === "joined");
    const run = sloped ? runOf(p) : joined ? (joined === "left" || joined === "right" ? "x" : "y") : p.maxX - p.minX <= p.maxY - p.minY ? "x" : "y";
    const [, [t0, t1]] = along(p, run);
    const [first, last] = run === "x" ? [p.sides.bottom, p.sides.top] : [p.sides.left, p.sides.right];
    const cover = ringOf(coverOf(p));
    for (const y of placesAlong(t0, t1, s.spacing, [first !== "joined", last !== "joined"])) for (const f of facesOf(p)) for (const span of and(throughFace(f, run, y), cross([cover], run, y))) add("porch", run, y, span);
  }

  // Openings in the outside walls, and inside where a row ends on the wall.
  const inner = s.rings.flatMap((r) => grownRings([r], -400));
  const headers = s.openings.flatMap((opening) => {
    const outside = !pointInRings(opening.mid, inner);
    const { x, y } = opening.mid;
    const c = carriers
      .filter((l) => {
        const [u, t] = l.run === "x" ? [x, y] : [y, x];
        const parallel = l.run === "x" ? Math.abs(opening.along.x) < 0.02 : Math.abs(opening.along.y) < 0.02;
        return parallel && Math.abs(u - l.at) < Math.max(200, opening.deep) && t > l.t[0] && t < l.t[1];
      })
      .sort((a, b) => b.span - a.span)[0];
    if (!outside && !c) return [];
    return [{ opening, outside, span: c?.span ?? Math.max(...bays.map((b) => b.span)) }];
  });
  return { members, bays, beams, headers };
}

/** A header of a wall that carries a roof with its ceiling: its widest opening in inches for buildings 12, 24 and 36 feet wide, with the jack studs at each end. */
interface HeaderSize {
  imperial: string;
  metric: string;
  spans: [number, number, number];
  jacks: [number, number, number];
}
/** Table R602.7(1) of the International Residential Code 2018, roof and ceiling, ground snow up to 30 pounds per square foot. */
const HEADERS: HeaderSize[] = [
  { imperial: "2 - 2x6", metric: "2 - 45x145", spans: [72, 55, 46], jacks: [1, 1, 1] },
  { imperial: "2 - 2x8", metric: "2 - 45x195", spans: [91, 69, 58], jacks: [1, 1, 2] },
  { imperial: "2 - 2x10", metric: "2 - 45x245", spans: [108, 82, 68], jacks: [1, 2, 2] },
  { imperial: "2 - 2x12", metric: "2 - 45x295", spans: [127, 97, 82], jacks: [2, 2, 2] },
  { imperial: "3 - 2x12", metric: "3 - 45x295", spans: [158, 121, 102], jacks: [1, 2, 2] },
];
const IN = 25.4;
/** The smallest header for an opening below a roof that spans so far; null when it takes an engineer. */
export function headerFor(width: number, span: number): { size: HeaderSize; index: number; jacks: number } | null {
  const feet = Math.max(12, span / IN / 12);
  if (feet > 36.01) return null;
  const n = feet <= 24 ? 0 : 1;
  const t = Math.min(1, (feet - 12 - 12 * n) / 12);
  const index = HEADERS.findIndex((h) => width / IN <= h.spans[n] + (h.spans[n + 1] - h.spans[n]) * t + 0.01);
  return index < 0 ? null : { size: HEADERS[index], index, jacks: t > 0 ? Math.max(HEADERS[index].jacks[n], HEADERS[index].jacks[n + 1]) : HEADERS[index].jacks[n] };
}
