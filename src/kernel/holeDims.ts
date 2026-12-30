// What to measure on a panel with holes: from one edge to the first hole, from hole to hole, and to the other edge.
// Rows with the same places are measured once. Knows nothing of the drawing; state/holeDims says where the dimensions go.
import type { Vec2 } from "./vec";

export type Along = "x" | "y";
export interface HoleChain {
  /** Places along the axis, mm: an edge, the holes and the other edge, growing. */
  at: number[];
  /** The rows (for x) or columns (for y) of holes it stands for, as places across. */
  rows: number[];
}

/** Holes that differ by less than this stand in one row, mm. Places read from a PDF are not more exact than that. */
export const SAME_ROW = 1.5;
/** More different rows than this are given as one string over the whole panel. Our own choice. */
const MOST = 4;

export const other = (a: Along): Along => (a === "x" ? "y" : "x");

/** Where a line across the panel lies on it: pairs of from and to. */
export function inside(rings: Vec2[][], along: Along, level: number): [number, number][] {
  const across = other(along);
  const cuts: number[] = [];
  for (const r of rings)
    r.forEach((a, i) => {
      const b = r[(i + 1) % r.length];
      if (a[across] <= level === b[across] <= level) return;
      cuts.push(a[along] + ((level - a[across]) / (b[across] - a[across])) * (b[along] - a[along]));
    });
  cuts.sort((a, b) => a - b);
  return cuts.flatMap((c, i) => (i % 2 || i + 1 >= cuts.length ? [] : [[c, cuts[i + 1]] as [number, number]]));
}

/** Growing, without those that stand for the same place. */
const places = (vs: number[]) => [...vs].sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > SAME_ROW);

/** `most`: with more different strings than this, one string takes every place. */
export function holeChains(rings: Vec2[][], holes: Vec2[], along: Along, most = MOST): HoleChain[] {
  if (!holes.length) return [];
  const across = other(along);
  const rows: Vec2[][] = [];
  for (const h of [...holes].sort((a, b) => a[across] - b[across])) {
    const last = rows.at(-1);
    if (last && h[across] - last[0][across] <= SAME_ROW) last.push(h);
    else rows.push([h]);
  }
  const all: HoleChain[] = rows.flatMap((row) => {
    const level = row[0][across];
    return inside(rings, along, level).flatMap(([from, to]) => {
      const on = places(row.map((h) => h[along]).filter((v) => v > from && v < to));
      return on.length ? [{ at: [from, ...on, to], rows: [level] }] : [];
    });
  });
  // A row whose places are all in the string of another row needs none of its own.
  const kept: HoleChain[] = [];
  for (const c of all.sort((a, b) => b.at.length - a.at.length)) {
    const home = kept.find((k) => c.at.every((v) => k.at.some((w) => Math.abs(v - w) <= SAME_ROW)));
    if (home) home.rows.push(...c.rows);
    else kept.push({ at: c.at, rows: [...c.rows] });
  }
  if (kept.length <= most) return kept;
  const edge = rings[0].map((p) => p[along]);
  return [{ at: [Math.min(...edge), ...places(holes.map((h) => h[along])), Math.max(...edge)], rows: rows.map((r) => r[0][across]) }];
}
