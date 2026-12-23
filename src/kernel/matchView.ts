// Finds the viewpoint a picture was taken from, given where corners of a box of known size lie in it.
import { type Box3, type Vec3, cameraFor } from "./camera3d";
import { MAX_PERSPECTIVE, MAX_SHIFT, type OrbitView } from "./solidViews";
import type { Vec2 } from "./vec";

export interface CornerAt {
  p: Vec3;
  at: Vec2;
  /** How much it counts; 1 when missing. */
  w?: number;
}
export interface ViewMatch {
  view: OrbitView;
  /** From the view's own picture to the drawing: scale, then move. */
  k: number;
  dx: number;
  dy: number;
  /** How far the corners are off on average, mm in the drawing. */
  off: number;
}

/** Corners in a fixed order: left before right, front before back, bottom before top. */
export const boxCorners = (b: Box3): { name: string; p: Vec3 }[] =>
  (["bottom", "top"] as const).flatMap((z) =>
    (["front", "back"] as const).flatMap((y) =>
      (["left", "right"] as const).map((x) => ({ name: `${x} ${y} ${z}`, p: { x: x === "left" ? b.min.x : b.max.x, y: y === "front" ? b.min.y : b.max.y, z: z === "bottom" ? b.min.z : b.max.z } })),
    ),
  );

const LO = [-180, -89, 0.5, -MAX_SHIFT, -MAX_SHIFT];
const HI = [180, 89, MAX_PERSPECTIVE, MAX_SHIFT, MAX_SHIFT];
const viewOf = (v: number[]): OrbitView => ({ turn: v[0], tilt: v[1], perspective: v[2], ...(v[3] || v[4] ? { shiftX: v[3], shiftY: v[4] } : {}) });

/** The best size and place for a viewpoint, and what is left over at each corner. */
function settle(v: number[], box: Box3, pts: CornerAt[]) {
  const cam = cameraFor(viewOf(v), box);
  const q = pts.map((c) => cam.project(c.p));
  const w = pts.map((c) => c.w ?? 1);
  const total = w.reduce((s, x) => s + x, 0);
  const mean = (list: Vec2[]) => ({ x: list.reduce((s, p, i) => s + p.x * w[i], 0) / total, y: list.reduce((s, p, i) => s + p.y * w[i], 0) / total });
  const [mq, mp] = [mean(q), mean(pts.map((c) => c.at))];
  let [up, down] = [0, 0];
  q.forEach((p, i) => {
    up += w[i] * ((p.x - mq.x) * (pts[i].at.x - mp.x) + (p.y - mq.y) * (pts[i].at.y - mp.y));
    down += w[i] * ((p.x - mq.x) ** 2 + (p.y - mq.y) ** 2);
  });
  // A mirrored match would need a negative size: keep it above zero so that it scores badly instead.
  const k = Math.max(up / Math.max(down, 1e-12), 1e-9);
  const [dx, dy] = [mp.x - k * mq.x, mp.y - k * mq.y];
  return { k, dx, dy, rest: q.flatMap((p, i) => [k * p.x + dx - pts[i].at.x, k * p.y + dy - pts[i].at.y]) };
}

/** Solve a small set of linear equations, or null when they don't settle it. */
function solve(A: number[][], b: number[]): number[] | null {
  const m = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < m.length; c++) {
    const p = m.reduce((best, _, r) => (r >= c && Math.abs(m[r][c]) > Math.abs(m[best][c]) ? r : best), c);
    if (Math.abs(m[p][c]) < 1e-14) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < m.length; r++) if (r !== c) {
      const f = m[r][c] / m[c][c];
      for (let j = c; j <= m.length; j++) m[r][j] -= f * m[c][j];
    }
  }
  return m.map((row, i) => row[m.length] / row[i]);
}

/**
 * At least 4 corners. With 4 the viewer is taken to look straight at the box; from 5 on it may also
 * stand off to a side, as in one of several pictures on a sheet. `near`: a viewpoint to try first, and with `only` the one to start from (quick enough to follow a hand).
 */
export function matchView(box: Box3, pts: CornerAt[], near?: OrbitView, only = false): ViewMatch {
  if (pts.length < 4) throw new Error("Give at least 4 corners.");
  const spread = Math.max(...pts.map((c) => Math.hypot(c.at.x - pts[0].at.x, c.at.y - pts[0].at.y)));
  if (!(spread > 0)) throw new Error("The corners all lie on one point.");
  const free = pts.length > 4 ? 5 : 3;
  // A slight pull towards looking straight on, for corners that hardly tell: it moves nothing by more than a hair.
  const errors = (v: number[]) => {
    const s = settle(v, box, pts);
    return [...s.rest.map((r, i) => (r * Math.sqrt(pts[i >> 1].w ?? 1)) / spread), v[3] * 1e-4, v[4] * 1e-4];
  };
  const sum = (r: number[]) => r.reduce((s, x) => s + x * x, 0);
  const starts = [...(near ? [[near.turn, near.tilt, Math.max(near.perspective, 5), near.shiftX ?? 0, near.shiftY ?? 0]] : []), ...(only && near ? [] : [-120, -60, -25, 25, 60, 120, 170].flatMap((t) => [-20, 15, 50].map((e) => [t, e, 25, 0, 0])))];
  let best: { v: number[]; s: number } | null = null;
  for (const start of starts) {
    let v = start.map((x, i) => Math.min(HI[i], Math.max(LO[i], i < free ? x : 0)));
    let r = errors(v);
    let s = sum(r);
    let damp = 1e-2;
    for (let n = 0; n < 80 && damp < 1e8; n++) {
      const J = Array.from({ length: free }, (_, i) => {
        const h = i < 3 ? 1e-3 : 1e-5;
        const step = v[i] + h > HI[i] ? -h : h;
        return errors(v.map((x, j) => (j === i ? x + step : x))).map((x, j) => (x - r[j]) / step);
      });
      const A = J.map((a, i) => J.map((b, j) => a.reduce((t, x, q) => t + x * b[q], 0) * (i === j ? 1 + damp : 1) + (i === j ? 1e-18 : 0)));
      const d = solve(A, J.map((a) => -a.reduce((t, x, q) => t + x * r[q], 0)));
      if (!d) break;
      const w = v.map((x, i) => {
        const y = x + (d[i] ?? 0);
        // The turn goes round; the others stop at their ends.
        return i === 0 ? ((((y + 180) % 360) + 360) % 360) - 180 : Math.min(HI[i], Math.max(LO[i], y));
      });
      const q = errors(w);
      const t = sum(q);
      if (t < s) {
        const small = s - t < 1e-14;
        [v, r, s] = [w, q, t];
        damp = Math.max(1e-9, damp / 5);
        if (small) break;
      } else damp *= 4;
    }
    if (!best || s < best.s * (1 - 1e-9)) best = { v, s };
    if (best.s < 1e-10) break;
  }
  const v = best!.v.map((x, i) => (i < 3 ? Math.round(x * 1e4) / 1e4 : Math.round(x * 1e6) / 1e6));
  const { k, dx, dy, rest } = settle(v, box, pts);
  return { view: viewOf(v), k, dx, dy, off: pts.reduce((t, _, i) => t + Math.hypot(rest[2 * i], rest[2 * i + 1]), 0) / pts.length };
}
