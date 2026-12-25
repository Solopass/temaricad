// Numbers for panels too thin to hold one that can be read: the number stands beside the panel, and a thin
// line runs from it to a dot on the panel. A line that ends on a face ends in a dot, one that ends at an edge
// in an arrow (ISO 128, ASME Y14.5), and it is slanted so that it isn't taken for a joint.
import type { Box } from "./panelShape";
import type { BBox } from "./types";
import type { Vec2 } from "./vec";

type Seg = [Vec2, Vec2];
export interface LeaderAsk {
  /** The largest rectangle in the panel. */
  room: Box;
  /** Width of the number, paper mm. */
  wide: number;
}
export interface LeaderScene {
  /** Words and symbols: neither numbers nor their lines may touch them. */
  words: BBox[];
  /** Edges of the wall, panels and openings: a line may cross them, a number may not. */
  edges: Seg[];
  /** Dimensions, gridlines, floors: the same, but a line should rather not cross them. */
  lines: Seg[];
  /** What the number would seem to belong to. */
  panels: BBox[];
  openings: BBox[];
}
export interface NumberLeader {
  /** From the dot to the end next to the number. */
  points: [Vec2, Vec2, Vec2];
  /** The number is to the right (1) or left (-1) of that end. */
  side: 1 | -1;
  /** Middle of the end of the number that faces the line. */
  at: Vec2;
}

/** Paper mm. */
const LANDING = 1.5;
const GAP = 0.6;
const CLEAR = 0.5;
const SHORTEST = 3;
const LONGEST = 18;
/** Edges a line may cross: its own and those of two panels beside it. Further away, nobody could follow it. */
const ACROSS = 6;
/** Closer than this to other words, two numbers read as one. */
const APART = 3;
const SLOPES = [45, 60, 30].map((d) => (d * Math.PI) / 180);

/** Whether a line touches a box. */
export function hitsBox([a, b]: Seg, r: BBox): boolean {
  let [from, to] = [0, 1];
  for (const [p, d, lo, hi] of [[a.x, b.x - a.x, r.minX, r.maxX], [a.y, b.y - a.y, r.minY, r.maxY]]) {
    if (Math.abs(d) < 1e-9) {
      if (p < lo || p > hi) return false;
      continue;
    }
    const [s, t] = [(lo - p) / d, (hi - p) / d];
    from = Math.max(from, Math.min(s, t));
    to = Math.min(to, Math.max(s, t));
    if (from > to) return false;
  }
  return true;
}
const side = (a: Vec2, b: Vec2, p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
const boxOf = ([a, b]: Seg): BBox => ({ minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
const meet = (a: BBox, b: BBox) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
/** A line with the box around it. A large wall has thousands of them, and most are ruled out by their box alone. */
interface Boxed {
  seg: Seg;
  box: BBox;
}
const boxed = (seg: Seg): Boxed => ({ seg, box: boxOf(seg) });
const touches = (s: Boxed, r: BBox) => meet(s.box, r) && hitsBox(s.seg, r);
// The boxes too: two lines on one straight line would count as crossing however far apart they are.
const crosses = ({ seg: [a, b], box }: Boxed, { seg: [c, d], box: other }: Boxed) => meet(box, other) && side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
const holds = (b: BBox, p: Vec2) => p.x > b.minX && p.x < b.maxX && p.y > b.minY && p.y < b.maxY;

/** A place for each number, `height` paper mm high at scale `k`; null where there is none that leaves everything else free. */
export function placeLeaders(asks: LeaderAsk[], scene: LeaderScene, height: number, k: number): (NumberLeader | null)[] {
  const words = [...scene.words];
  const [allEdges, allLines] = [scene.edges.map(boxed), scene.lines.map(boxed)];
  const leaders: Boxed[] = [];
  return asks.map(({ room, wide }) => {
    // Only what is within reach.
    const far = (LONGEST + LANDING + GAP + wide + CLEAR) * k;
    const reach = { minX: room.x0 - far, maxX: room.x1 + far, minY: room.y0 - far, maxY: room.y1 + far };
    const near = (list: Boxed[], r: BBox) => list.filter((s) => meet(s.box, r));
    const [edgesNear, linesNear, leadersNear, wordsNear] = [near(allEdges, reach), near(allLines, reach), near(leaders, reach), words.filter((b) => meet(b, reach))];
    const upright = room.y1 - room.y0 > room.x1 - room.x0;
    let best: { cost: number; to: NumberLeader; box: BBox } | null = null;
    for (const [i, t] of [0.5, 0.35, 0.65, 0.2, 0.8].entries()) {
      const dot = upright ? { x: (room.x0 + room.x1) / 2, y: room.y0 + t * (room.y1 - room.y0) } : { x: room.x0 + t * (room.x1 - room.x0), y: (room.y0 + room.y1) / 2 };
      const spot = { minX: dot.x - 0.8 * k, maxX: dot.x + 0.8 * k, minY: dot.y - 0.8 * k, maxY: dot.y + 0.8 * k };
      if (wordsNear.some((b) => meet(b, spot)) || leadersNear.some((s) => touches(s, spot))) continue;
      const onLine = linesNear.some((s) => touches(s, spot)) ? 3 : 0;
      for (const [j, slope] of SLOPES.entries()) for (const sx of [1, -1] as const) for (const sy of [1, -1]) {
        // All that the longest line this way and its number can touch.
        const [out, up, half] = [dot.x + sx * ((LONGEST * Math.cos(slope) + LANDING + GAP + wide + CLEAR) * k), dot.y + sy * LONGEST * k * Math.sin(slope), (height / 2 + CLEAR) * k];
        const way = { minX: Math.min(dot.x, out) - (APART + 1) * k, maxX: Math.max(dot.x, out) + (APART + 1) * k, minY: Math.min(dot.y, up) - half - k, maxY: Math.max(dot.y, up) + half + k };
        const [edges, lines, others, taken] = [near(edgesNear, way), near(linesNear, way), near(leadersNear, way), wordsNear.filter((b) => meet(b, way))];
        for (let long = SHORTEST; long <= LONGEST; long++) {
          let cost = long + i + 0.5 * j + onLine + (sx < 0 ? 0.2 : 0) + (sy < 0 ? 0.1 : 0);
          if (best && cost >= best.cost) break;
          const elbow = { x: dot.x + sx * long * k * Math.cos(slope), y: dot.y + sy * long * k * Math.sin(slope) };
          const end = { x: elbow.x + sx * LANDING * k, y: elbow.y };
          const at = { x: end.x + sx * GAP * k, y: end.y };
          const [near, away] = [at.x - sx * CLEAR * k, at.x + sx * (wide + CLEAR) * k];
          const box = { minX: Math.min(near, away), maxX: Math.max(near, away), minY: at.y - (height / 2 + CLEAR) * k, maxY: at.y + (height / 2 + CLEAR) * k };
          const run = [boxed([dot, elbow]), boxed([elbow, end])];
          if (taken.some((b) => meet(b, box) || run.some((s) => touches(s, b)))) continue;
          if (others.some((s) => touches(s, box) || run.some((r) => crosses(r, s)))) continue;
          if (edges.some((s) => touches(s, box)) || lines.some((s) => touches(s, box))) continue;
          // Best off the wall, where it can't be taken for the number of another panel; next in an opening.
          const mid = { x: at.x + (sx * wide * k) / 2, y: at.y };
          cost += scene.openings.some((b) => holds(b, mid)) ? 3 : scene.panels.some((b) => holds(b, mid)) ? 6 : 0;
          const across = edges.filter((s) => run.some((r) => crosses(r, s))).length;
          if (across > ACROSS) break;
          const wider = { ...box, minX: box.minX - APART * k, maxX: box.maxX + APART * k };
          if (taken.some((b) => meet(b, wider))) cost += 3;
          cost += across + 4 * lines.filter((s) => run.some((r) => crosses(r, s))).length;
          if (!best || cost < best.cost) best = { cost, to: { points: [dot, elbow, end], side: sx, at }, box };
        }
      }
    }
    if (!best) return null;
    words.push(best.box);
    leaders.push(boxed([best.to.points[0], best.to.points[1]]), boxed([best.to.points[1], best.to.points[2]]));
    return best.to;
  });
}
