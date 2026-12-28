// Which panel of a new version of a sheet is which one of the old version: by its place, also when a whole wall was moved on
// the page, and then by its size. Places are points of the new page.
import type { Box } from "../kernel/colorFaces";
import type { Vec2 } from "../kernel/vec";
import { shareOf } from "./panelJob";

export interface Placed {
  /** Page of the new version. */
  page: number;
  /** What moves together on the page: a wall. */
  wall: string;
  /** Its outline, for an old one already laid on the new page. */
  ring: Vec2[];
  box: Box;
}
/** Outlines closer than this are the same, in points: files are no more exact. */
export const SAME_LINE = 0.15;
/** Panels that share less of their place than this are two different ones. */
const LEAST_SHARED = 0.3;

const wide = (b: Box) => b.maxX - b.minX;
const high = (b: Box) => b.maxY - b.minY;
const middle = (b: Box): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const near = (a: Box, b: Box) => Math.abs(wide(a) - wide(b)) < 2 * SAME_LINE && Math.abs(high(a) - high(b)) < 2 * SAME_LINE;
const moved = (b: Box, d: Vec2): Box => ({ minX: b.minX + d.x, maxX: b.maxX + d.x, minY: b.minY + d.y, maxY: b.maxY + d.y });
const area = (ring: Vec2[]) => Math.abs(ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p.x * q.y - q.x * p.y; }, 0)) / 2;

/** Whether two outlines are alike, wherever they are. */
export function sameOutline(a: Pick<Placed, "ring" | "box">, b: Pick<Placed, "ring" | "box">): boolean {
  if (!near(a.box, b.box)) return false;
  const [p, q] = [a, b].map(({ ring, box }) => ring.map((v) => ({ x: v.x - box.minX, y: v.y - box.minY })));
  const all = Math.max(1, wide(a.box) * high(a.box));
  // The same outline can have a corner more in the middle of a side.
  if (p.length !== q.length) return Math.abs(area(p) - area(q)) / all < 0.002;
  const close = (u: Vec2, v: Vec2) => Math.hypot(u.x - v.x, u.y - v.y) < 3 * SAME_LINE;
  return [q, [...q].reverse()].some((r) => r.some((_, s) => p.every((u, i) => close(u, r[(i + s) % r.length]))));
}

/** How far a wall was moved on the page: what most of its panels agree on. Staying where it is goes before a guess. */
function shiftOf(old: Placed[], now: Placed[]): Vec2 {
  const bins = new Map<string, Vec2[]>();
  let still = 0;
  for (const a of old) {
    let here = false;
    for (const b of now) {
      if (!near(a.box, b.box)) continue;
      const [p, q] = [middle(a.box), middle(b.box)];
      const d = { x: q.x - p.x, y: q.y - p.y };
      if (Math.hypot(d.x, d.y) < 0.6) here = true;
      const k = `${Math.round(d.x)},${Math.round(d.y)}`;
      (bins.get(k) ?? bins.set(k, []).get(k)!).push(d);
    }
    if (here) still++;
  }
  // The nearest of those with as many: a wall of equal panels fits on itself one panel further as well.
  const best = [...bins.values()].sort((a, b) => b.length - a.length || Math.hypot(a[0].x, a[0].y) - Math.hypot(b[0].x, b[0].y))[0];
  if (!best || best.length < 2 || best.length < 0.5 * old.length || best.length <= 1.2 * still + 1) return { x: 0, y: 0 };
  return { x: best.reduce((s, d) => s + d.x, 0) / best.length, y: best.reduce((s, d) => s + d.y, 0) / best.length };
}

/** The partner of each old one among the new ones, each at most once. Null: there is none at its place. */
export function partnersOf<A extends Placed, B extends Placed>(old: A[], now: B[]): Map<A, B> {
  const pages = new Map<number, B[]>();
  for (const b of now) (pages.get(b.page) ?? pages.set(b.page, []).get(b.page)!).push(b);
  const walls = new Map<string, A[]>();
  for (const a of old) (walls.get(`${a.page} ${a.wall}`) ?? walls.set(`${a.page} ${a.wall}`, []).get(`${a.page} ${a.wall}`)!).push(a);
  const could: { a: A; b: B; same: boolean; share: number }[] = [];
  for (const mine of walls.values()) {
    const there = pages.get(mine[0].page) ?? [];
    const d = shiftOf(mine, there);
    for (const a of mine) {
      const box = moved(a.box, d);
      for (const b of there) {
        const share = shareOf(box, b.box);
        if (share > LEAST_SHARED) could.push({ a, b, share, same: share > 0.9 && near(a.box, b.box) });
      }
    }
  }
  could.sort((p, q) => Number(q.same) - Number(p.same) || q.share - p.share);
  const out = new Map<A, B>();
  const taken = new Set<B>();
  for (const { a, b } of could) if (!out.has(a) && !taken.has(b)) {
    out.set(a, b);
    taken.add(b);
  }
  return out;
}
