// Holes for mounting clips in the folded edges of a panel drawn as it is cut. The user says how wide, how far apart and how
// far from the corners: this is a rule for where to drill, not an engineered fastening.
import { pointInRings } from "../kernel/regionOps";
import type { Vec2 } from "../kernel/vec";
import type { FlatPiece } from "./flatPiece";

export interface ClipRule {
  /** The width of each hole, mm. */
  d: number;
  /** The most from one hole to the next, mm. */
  spacing: number;
  /** From each end of a fold line to the first hole, mm. */
  corner: number;
}
/** What must stay of the folded edge beside a hole, mm. */
const AROUND = 1;

/**
 * Where the holes go: in the middle of the folded edge that lies against the face, on every outer side that folds. `missed`
 * says that a folded side got none. Windows and notches get none.
 */
export function clipSpots(f: FlatPiece, rule: ClipRule): { spots: Vec2[]; missed: boolean } {
  const spots: Vec2[] = [];
  let missed = false;
  for (const [x, y, size, face] of [["x", "y", f.width, f.face.width], ["y", "x", f.height, f.face.height]] as const) {
    const lines = f.folded.filter(([a, b]) => Math.abs(a[x] - b[x]) < 0.01);
    if (!lines.length) continue;
    const at = [...new Set([0, size, ...lines.map(([a]) => a[x])])].sort((a, b) => a - b);
    // The fold lines at the face are the two that stand furthest apart without being further apart than the face is wide.
    // What a fold takes off can bring them a little closer.
    let pair: [number, number] | null = null;
    for (const lo of at) for (const hi of at) if (hi > lo && hi - lo <= face + 0.5 && (!pair || hi - lo > pair[1] - pair[0] + 0.01)) pair = [lo, hi];
    if (!pair || pair[1] - pair[0] < face * 0.8) { missed = true; continue; }
    for (const [edge, away] of [[pair[0], -1], [pair[1], 1]] as const) {
      const here = lines.filter(([a]) => Math.abs(a[x] - edge) < 0.01);
      if (!here.length) continue;
      // The folded edge ends at the next fold line outward, or where the sheet ends.
      const next = away < 0 ? Math.max(...at.filter((v) => v < edge - 0.5), 0) : Math.min(...at.filter((v) => v > edge + 0.5), size);
      const deep = Math.abs(next - edge);
      if (deep < rule.d + 2 * AROUND) { missed = true; continue; }
      let placed = 0;
      for (const [a, b] of here) {
        const [from, to] = [Math.min(a[y], b[y]), Math.max(a[y], b[y])];
        const span = to - from - 2 * rule.corner;
        const steps = span > 0.01 ? Math.ceil(span / rule.spacing - 1e-6) : 0;
        // Too short for two: one in the middle, if it fits at all.
        const along = span > 0.01 ? Array.from({ length: steps + 1 }, (_, i) => from + rule.corner + (i * span) / steps) : to - from >= rule.d + 2 * AROUND ? [(from + to) / 2] : [];
        for (const v of along) {
          const p = { [x]: (edge + next) / 2, [y]: v } as unknown as Vec2;
          if (!pointInRings(p, f.rings) || spots.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < rule.d)) continue;
          spots.push(p);
          placed++;
        }
      }
      if (!placed) missed = true;
    }
  }
  return { spots, missed };
}
