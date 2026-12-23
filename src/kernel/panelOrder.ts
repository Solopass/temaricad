// How many sheets a panel layout needs: every flat piece is placed on a sheet, the way a saw or router would cut it.
// It is a good arrangement, not proven to be the very best one, so it never promises fewer sheets than it can show.
import type { PanelLayout, PanelPicture } from "./panels";
import { edgeExtra } from "./panels";

export interface PlacedPiece {
  mark: string;
  /** On the sheet, from the corner of what is left after trimming. `along` runs with its length. */
  across: number;
  along: number;
  /** Size of the piece in those directions, mm. */
  width: number;
  length: number;
}
export interface SheetOrder {
  sheet: [number, number];
  /** What is cut from each sheet. */
  sheets: PlacedPiece[][];
  /** Part of the sheets that ends up in panels, 0 to 1, by the outside of the flat pieces. */
  used: number;
  /** Numbers of panels that fit on no sheet; they aren't counted. */
  tooLarge: string[];
}

/** Between two pieces: the width of the cutter. */
export const CUTTER = 6.35;
const EPS = 1e-6;

interface Item {
  mark: string;
  /** Ways to lay it: across and along the sheet. */
  ways: [number, number][];
}
interface Room {
  x: number;
  y: number;
  w: number;
  h: number;
}

function pack(items: Item[], W: number, L: number, kerf: number, split: "short" | "long"): PlacedPiece[][] {
  const sheets: { pieces: PlacedPiece[]; rooms: Room[] }[] = [];
  for (const it of items) {
    let best: { s: number; r: number; way: [number, number]; score: number } | null = null;
    // The first sheet with room, so that whole sheets stay free at the end.
    for (let s = 0; s < sheets.length && !best; s++)
      sheets[s].rooms.forEach((q, r) => {
        for (const way of it.ways) {
          const [dw, dh] = [q.w - way[0], q.h - way[1]];
          if (dw < -EPS || dh < -EPS) continue;
          const score = Math.min(dw, dh);
          if (!best || score < best.score - EPS) best = { s, r, way, score };
        }
      });
    if (!best) {
      sheets.push({ pieces: [], rooms: [{ x: 0, y: 0, w: W, h: L }] });
      const way = [...it.ways].sort((a, b) => a[0] - b[0]).find(([a, b]) => a <= W + EPS && b <= L + EPS)!;
      best = { s: sheets.length - 1, r: 0, way, score: 0 };
    }
    const { s, r, way } = best as { s: number; r: number; way: [number, number] };
    const { pieces, rooms } = sheets[s];
    const [q] = rooms.splice(r, 1);
    pieces.push({ mark: it.mark, across: q.x, along: q.y, width: way[0], length: way[1] });
    // Straight cuts right through what is left, so it can be made with a saw too.
    const [dw, dh] = [q.w - way[0] - kerf, q.h - way[1] - kerf];
    const through = split === "short" ? dw < dh : dw >= dh;
    const beside = { x: q.x + way[0] + kerf, y: q.y, w: dw, h: through ? way[1] : q.h };
    const above = { x: q.x, y: q.y + way[1] + kerf, w: through ? q.w : way[0], h: dh };
    for (const n of [beside, above]) if (n.w > EPS && n.h > EPS) rooms.push(n);
  }
  return sheets.map((s) => s.pieces);
}

/** The sheets to order for this layout, without spares. Null when it has no sheet size. */
export function sheetOrder(p: PanelLayout, pic: PanelPicture): SheetOrder | null {
  if (!p.sheet) return null;
  const trim = p.trim ?? 0;
  const [W, L] = p.sheet.map((v) => v - 2 * trim);
  const more = 2 * edgeExtra(p);
  const tooLarge: string[] = [];
  const items = pic.panels.flatMap((q): Item[] => {
    const [w, h] = [q.width + more, q.height + more];
    // The finish runs along the sheet.
    const ways = ([...(p.direction !== "across" ? [[w, h]] : []), ...(p.direction !== "up" ? [[h, w]] : [])] as [number, number][]).filter(([a, b]) => a <= W + EPS && b <= L + EPS);
    if (!ways.length) tooLarge.push(q.mark);
    return ways.length ? [{ mark: q.mark, ways }] : [];
  });
  const by: ((i: Item) => number)[] = [(i) => i.ways[0][0] * i.ways[0][1], (i) => i.ways[0][1], (i) => i.ways[0][0], (i) => Math.max(...i.ways[0])];
  let best: PlacedPiece[][] = [];
  if (items.length)
    for (const size of by) {
      const sorted = [...items].sort((a, b) => size(b) - size(a) || b.ways[0][1] - a.ways[0][1]);
      for (const split of ["short", "long"] as const) {
        const made = pack(sorted, W, L, CUTTER, split);
        if (!best.length || made.length < best.length) best = made;
      }
    }
  const cut = best.flat().reduce((s, q) => s + q.width * q.length, 0);
  return { sheet: p.sheet, sheets: best, used: best.length ? cut / (best.length * p.sheet[0] * p.sheet[1]) : 0, tooLarge };
}
