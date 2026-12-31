// Panels at their places on full sheets of material: the DXF of a sheet, a check of the layout by the shapes themselves, and
// what is left over. Where the panels lie is worked out in kernel/stockSheets; how each is cut comes from io/cutFiles.
import type { Vec2 } from "../kernel/vec";
import { type CutPart, LAYERS, NOTE_LAYER, notesOn, plainDxf } from "./cutFiles";

export interface PlacedPart {
  mark: string;
  part: CutPart;
  /** Lower left corner on the sheet. */
  x: number;
  y: number;
  /** Turned by a quarter, counter-clockwise. */
  turned: boolean;
  /** What its material is called, under the number. */
  material?: string;
  /** A line under these. */
  note?: string;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface SheetRoom {
  width: number;
  height: number;
  gap: number;
  margin: number;
}

/** A part as it lies on the sheet. */
export function laidPart({ part, x, y, turned }: PlacedPart): CutPart {
  const at = <P extends Vec2>(p: P): P => ({ ...p, ...(turned ? { x: x + part.height - p.y, y: y + p.x } : { x: x + p.x, y: y + p.y }) });
  const lines = (all: [Vec2, Vec2][]) => all.map(([a, b]): [Vec2, Vec2] => [at(a), at(b)]);
  const dots = (all: { c: Vec2; r: number }[]) => all.map((h) => ({ c: at(h.c), r: h.r }));
  const [width, height] = turned ? [part.height, part.width] : [part.width, part.height];
  return { width, height, cut: part.cut.map((r) => r.map(at)), slits: lines(part.slits), grooves: lines(part.grooves), drill: dots(part.drill), fixed: dots(part.fixed), slide: dots(part.slide), ...(part.clips ? { clips: dots(part.clips) } : {}) };
}

/** One sheet as a file, with 0,0 at the corner of the sheet. Its own outline is left out, or it would be cut. */
export function sheetDxf(placed: PlacedPart[], unit: "in" | "mm"): string {
  const parts = placed.map(laidPart);
  const lists = (p: CutPart) => [p.cut, p.slits, p.grooves, p.drill, p.fixed, p.slide, p.clips ?? []];
  const used = LAYERS.filter((_, i) => parts.some((p) => lists(p)[i].length));
  return plainDxf(unit, [...used, NOTE_LAYER], (pen) => {
    // As in the file of one panel, but over the whole sheet: every piece stays held until all its other work is done.
    for (const [layer, of] of [["DRILL", "drill"], ["RIVET_FIXED", "fixed"], ["RIVET_SLIDE", "slide"], ["CLIP_HOLE", "clips"]] as const) for (const p of parts) for (const { c, r } of p[of] ?? []) pen.circle(layer, c, r);
    for (const p of parts) for (const [a, b] of p.grooves) pen.line("VGROOVE", a, b);
    for (const p of parts) for (const [a, b] of p.slits) pen.line("SLIT", a, b);
    for (const p of parts) for (const ring of p.cut.slice(1)) pen.outline("CUT", ring, true);
    for (const p of parts) pen.outline("CUT", p.cut[0], true);
    for (const [i, { mark, material, note, x, y }] of placed.entries()) notesOn(pen, [mark, ...(material ? [material] : []), ...(note ? [note] : [])], { x, y, w: parts[i].width, h: parts[i].height });
  });
}

const boxOf = (ps: Vec2[]) => ({ x0: Math.min(...ps.map((p) => p.x)), y0: Math.min(...ps.map((p) => p.y)), x1: Math.max(...ps.map((p) => p.x)), y1: Math.max(...ps.map((p) => p.y)) });
/** Lengths are rounded where rows are filled, mm. */
const LOOSE = 0.02;
/** What is wrong with a sheet, by what is really cut and not by the sizes that it was laid out with. Null when nothing is. */
export function sheetFault(placed: PlacedPart[], o: SheetRoom): string | null {
  const parts = placed.map(laidPart);
  const outer = parts.map((p) => boxOf(p.cut[0]));
  const all = parts.map((p) => boxOf([...p.cut.flat(), ...[...p.slits, ...p.grooves].flat(), ...[...p.drill, ...p.fixed, ...p.slide, ...(p.clips ?? [])].flatMap(({ c, r }) => [{ x: c.x - r, y: c.y - r }, { x: c.x + r, y: c.y + r }])]));
  const apart = (a: (typeof all)[number], b: (typeof all)[number], by: number) => a.x1 + by <= b.x0 + LOOSE || b.x1 + by <= a.x0 + LOOSE || a.y1 + by <= b.y0 + LOOSE || b.y1 + by <= a.y0 + LOOSE;
  for (const [i, b] of outer.entries()) {
    const m = o.margin - LOOSE;
    if (!(b.x0 >= m && b.y0 >= m && b.x1 <= o.width - m && b.y1 <= o.height - m)) return `${placed[i].mark} would run over the edge of the sheet`;
    for (let k = i + 1; k < placed.length; k++) if (!apart(b, outer[k], o.gap) || !apart(all[i], outer[k], 0) || !apart(outer[i], all[k], 0)) return `${placed[i].mark} and ${placed[k].mark} would be too close together`;
  }
  return null;
}

/** Rectangles of at least `least` that stay free, the largest first, the cutter's room beside every piece taken off. They don't overlap. */
export function leftOver(taken: Rect[], o: SheetRoom, least: [short: number, long: number]): Rect[] {
  const { margin: m, gap } = o;
  const out: Rect[] = [];
  const full = taken.map((p) => ({ x0: p.x - gap, y0: p.y - gap, x1: p.x + p.w + gap, y1: p.y + p.h + gap })).sort((a, b) => a.y0 - b.y0);
  const once = (all: number[]) => [...new Set(all.map((v) => Math.round(v * 100) / 100))];
  for (let more = true; more; ) {
    more = false;
    const lefts = once([m, ...full.map((p) => p.x1)]);
    const rights = once([o.width - m, ...full.map((p) => p.x0)]);
    let best: Rect | null = null;
    for (const x0 of lefts) for (const x1 of rights) {
      const w = x1 - x0;
      if (w < least[0]) continue;
      let y = m;
      const look = (to: number) => {
        const h = to - y;
        if (Math.min(w, h) >= least[0] && Math.max(w, h) >= least[1] && (!best || w * h > best.w * best.h + 1)) best = { x: x0, y, w, h };
      };
      for (const p of full) if (p.x0 < x1 - 0.01 && p.x1 > x0 + 0.01) {
        look(Math.min(p.y0, o.height - m));
        y = Math.max(y, p.y1);
      }
      look(o.height - m);
    }
    const found = best as Rect | null;
    if (found) {
      out.push(found);
      full.push({ x0: found.x - gap, y0: found.y - gap, x1: found.x + found.w + gap, y1: found.y + found.h + gap });
      full.sort((a, b) => a.y0 - b.y0);
      more = true;
    }
  }
  return out;
}
