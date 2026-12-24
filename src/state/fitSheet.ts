// Finds room on the sheet for something new and large: clear of the title block and of what is already drawn. In a
// drawing that is still empty the paper may grow, or the scale get smaller, until all of it fits.
import { PAPER_SIZES } from "../io/plot";
import type { BBox, CadDocument, Entity, Sheet } from "../kernel/types";
import { dimGeometry, dimStyleOf, geometryPrims } from "../kernel/dimensions";
import { type PrimContext, entityBBox } from "../kernel/prims";
import type { Vec2 } from "../kernel/vec";
import type { Op } from "./ops";
import { normalizeSheet, paperMm } from "./sheetModel";
import { SCALE_PRESETS } from "./scales";
import { TITLE_AT, scaleWords, titleBlockLocal } from "./titleBlock";

/** Paper mm kept free along the edges of the page and around the title block, which stands 8 mm from the edges. */
const MARGIN = 10;
const CLEAR = 4;

/** One way to set the pieces out: the boxes they cover, in model mm, from the same zero as the pieces. */
export interface Arrangement<T> {
  boxes: BBox[];
  made: T;
}
export interface SheetFit<T> {
  made: T;
  /** Where the zero of the pieces goes. */
  at: Vec2;
  sheet: Sheet;
  /** Scale of the layer. */
  k: number;
}

export const over = (a: BBox, b: BBox, gap: number) => a.minX < b.maxX + gap && b.minX < a.maxX + gap && a.minY < b.maxY + gap && b.minY < a.maxY + gap;
export const around = (boxes: BBox[]): BBox => ({ minX: Math.min(...boxes.map((b) => b.minX)), minY: Math.min(...boxes.map((b) => b.minY)), maxX: Math.max(...boxes.map((b) => b.maxX)), maxY: Math.max(...boxes.map((b) => b.maxY)) });
const moved = (b: BBox, by: Vec2): BBox => ({ minX: b.minX + by.x, minY: b.minY + by.y, maxX: b.maxX + by.x, maxY: b.maxY + by.y });

/** The usable area and the title blocks of a sheet, in model mm at scale k. */
function room(doc: CadDocument, sheet: Sheet, k: number): { area: BBox; blocks: BBox[] } {
  const paper = paperMm(sheet);
  const { w, h } = titleBlockLocal({ ...doc, sheet });
  const blocks: BBox[] = [];
  for (let row = 0; row < sheet.pagesY; row++)
    for (let col = 0; col < sheet.pagesX; col++) {
      const [right, bottom] = [((col + 1) * paper.w - TITLE_AT) * k, (row * paper.h + TITLE_AT) * k];
      blocks.push({ minX: right - w * k, maxX: right, minY: bottom, maxY: bottom + h * k });
    }
  return { area: { minX: MARGIN * k, minY: MARGIN * k, maxX: (sheet.pagesX * paper.w - MARGIN) * k, maxY: (sheet.pagesY * paper.h - MARGIN) * k }, blocks };
}

/** Do these boxes lie on the sheet, clear of its title block? */
export function onSheet(doc: CadDocument, boxes: BBox[], k: number, sheet = normalizeSheet(doc.sheet)): boolean {
  const { area, blocks } = room(doc, sheet, k);
  const b = around(boxes);
  const e = 1e-6 * (area.maxX + area.maxY);
  return b.minX >= area.minX - e && b.minY >= area.minY - e && b.maxX <= area.maxX + e && b.maxY <= area.maxY + e && !boxes.some((x) => blocks.some((t) => over(x, t, CLEAR * k)));
}

/** Does one of these boxes lie on a title block? */
export const onTitle = (doc: CadDocument, boxes: BBox[], k: number, sheet: Sheet): boolean => {
  const { blocks } = room(doc, sheet, k);
  return boxes.some((x) => blocks.some((t) => over(x, t, 0)));
};

/** A place for one arrangement on one sheet: in the middle when that is free, or towards the top and the left. */
export function seat(doc: CadDocument, sheet: Sheet, k: number, boxes: BBox[], taken: BBox[]): Vec2 | null {
  const { area } = room(doc, sheet, k);
  const b = around(boxes);
  const [freeX, freeY] = [area.maxX - area.minX - (b.maxX - b.minX), area.maxY - area.minY - (b.maxY - b.minY)];
  if (freeX < 0 || freeY < 0) return null;
  // Up from the middle first, then left, then the rest.
  const spots = [[0.5, 0.5], [0.5, 0.75], [0.5, 1], [0.25, 1], [0, 1], [0, 0.5], [1, 1], [0, 0], [1, 0.5], [0.5, 0], [1, 0]];
  for (const [x, y] of spots) {
    const at = { x: area.minX + freeX * x - b.minX, y: area.minY + freeY * y - b.minY };
    const there = boxes.map((q) => moved(q, at));
    if (onSheet(doc, there, k, sheet) && !there.some((q) => taken.some((t) => over(q, t, CLEAR * k)))) return at;
  }
  return null;
}

const SERIES = [["archB", "archC", "archD", "archE1", "archE"], ["tabloid", "ansiC", "ansiD", "ansiE"], ["a3", "a2", "a1", "a0"]];
const areaOf = (id: string) => PAPER_SIZES.filter((p) => p.id === id).map((p) => p.w * p.h)[0] ?? 0;

/** Larger paper of the same kind, smallest first. A letter sheet in feet and inches goes on to the ARCH sizes. */
export function larger(sheet: Sheet, imperial: boolean): Sheet[] {
  const own = SERIES.find((s) => s.includes(sheet.paperId)) ?? SERIES[imperial ? 0 : 2];
  return own.filter((id) => areaOf(id) > areaOf(sheet.paperId) + 1).map((paperId) => ({ ...sheet, paperId, landscape: true }));
}
/** The next smaller usual scales, as far as the numbers can still be read. */
const coarser = (k: number, imperial: boolean) => SCALE_PRESETS.filter(([label, v]) => v > k && v <= Math.min(4 * k, 200) && label.includes("'") === imperial).map(([, v]) => v).sort((a, b) => a - b);

/**
 * Sets something out on the sheet. `make` draws it at a layer scale, in every arrangement worth trying, best first.
 * With `may` the paper and the scale may change. Null: nothing fits.
 */
export function fitOnSheet<T>(doc: CadDocument, k: number, imperial: boolean, taken: BBox[], may: boolean, make: (k: number) => Arrangement<T>[]): SheetFit<T> | null {
  const sheet = normalizeSheet(doc.sheet);
  const tryOn = (s: Sheet, scale: number): SheetFit<T> | null => {
    for (const a of make(scale)) {
      const at = seat(doc, s, scale, a.boxes, taken);
      if (at) return { made: a.made, at, sheet: s, k: scale };
    }
    return null;
  };
  const here = tryOn(sheet, k);
  if (here || !may) return here;
  const paper = larger(sheet, imperial);
  const scales = coarser(k, imperial);
  const onePaper = (s: number) => paper.map((p): [Sheet, number] => [p, s]);
  // The small sheet every drawing starts with isn't a choice, so it grows first. Other paper was chosen: it stays when it can.
  const started = sheet.paperId === "letter" || sheet.paperId === "a4";
  // On chosen paper one step smaller is fine; past that larger paper reads better.
  const same = scales.filter((s) => s <= 2 * k + 5).map((s): [Sheet, number] => [sheet, s]);
  for (const [s, scale] of [...(started ? [] : same), ...onePaper(k), ...(started ? same : []), ...scales.flatMap(onePaper)]) {
    const r = tryOn(s, scale);
    if (r) return r;
  }
  return null;
}

/** For the size of shapes that may not be in the drawing yet, with the words of their dimensions. */
export const measuring = (doc: Pick<CadDocument, "units" | "standard" | "dimStyle">, scale: number | ((layerId: string) => number)): PrimContext => {
  const layerScale = typeof scale === "number" ? () => scale : scale;
  return { layerScale, dimPrims: (e) => geometryPrims(dimGeometry(e, layerScale(e.layerId), dimStyleOf(doc), doc.units)) };
};

/** What is drawn already, as boxes to stay clear of. */
export const takenBy = (ents: Entity[], ctx?: PrimContext): BBox[] => ents.flatMap((e) => (e.kind === "guide" ? [] : (entityBBox(e, ctx) ?? [])));

/** The changes of paper and layer scale that a fit asks for. */
export function sheetOps(doc: CadDocument, layerId: string, fit: Pick<SheetFit<unknown>, "sheet" | "k">): Op[] {
  const ops: Op[] = [];
  if (JSON.stringify(normalizeSheet(doc.sheet)) !== JSON.stringify(fit.sheet)) ops.push({ op: "docProps", before: { sheet: doc.sheet }, after: { sheet: fit.sheet } });
  const index = doc.layers.findIndex((l) => l.id === layerId);
  if (index >= 0 && doc.layers[index].scale !== fit.k) ops.push({ op: "layer", before: doc.layers[index], after: { ...doc.layers[index], scale: fit.k }, index });
  return ops;
}

/** Said when the paper or the scale was changed. */
export function sheetWords(doc: CadDocument, layerId: string, fit: Pick<SheetFit<unknown>, "sheet" | "k">): string | undefined {
  if (!sheetOps(doc, layerId, fit).length) return undefined;
  return `The sheet is now ${PAPER_SIZES.find((p) => p.id === fit.sheet.paperId)!.label} at ${scaleWords(doc, fit.k)}, so that all of it fits.`;
}
