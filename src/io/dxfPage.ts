// The page a drawing sits on, in a DXF. The format has no such thing: a tab has a paper size, but model space
// is endless. Our own exports note the page on the Model tab; for any other file it is worked out here.
import type { BBox, CadDocument, PaperViewport, Sheet } from "../kernel/types";
import { entityBBox, isUnbounded, unionBox } from "../kernel/prims";
import { EntityIndex } from "../kernel/spatialIndex";
import { activeScale, normalizeSheet, paperMm } from "../state/sheetModel";
import { syncContext } from "../state/ops";
import { PAPER_SIZES } from "./plot";

interface Size {
  w: number;
  h: number;
}

/** Most pages in a row that a drawing may take: as many as a sheet can have. */
const MOST_PAGES = 25;

/** The value of the Model tab's `page=` tag: the sheet, and the layer whose scale sizes it. */
export function pageTag(doc: CadDocument): string {
  const layer = doc.layers.find((l) => l.id === doc.activeLayerId)?.name;
  return JSON.stringify({ ...normalizeSheet(doc.sheet), ...(layer === undefined ? {} : { layer }) });
}

/** Undefined when the tag is missing, damaged, or names a paper this version doesn't have. */
export function readPageTag(tag: string | undefined): { sheet: Sheet; layer?: string } | undefined {
  if (!tag) return undefined;
  try {
    const v = JSON.parse(tag) as (Partial<Sheet> & { layer?: unknown }) | null;
    if (!v || !PAPER_SIZES.some((p) => p.id === v.paperId)) return undefined;
    return { sheet: normalizeSheet(v), ...(typeof v.layer === "string" ? { layer: v.layer } : {}) };
  } catch {
    return undefined;
  }
}

/** The sheet for a paper size in millimetres, when it is one we have. */
function exactly(paper: Size): Sheet | undefined {
  const near = (a: number, b: number) => Math.abs(a - b) < 1;
  const size = PAPER_SIZES.find((q) => near(Math.min(q.w, q.h), Math.min(paper.w, paper.h)) && near(Math.max(q.w, q.h), Math.max(paper.w, paper.h)));
  return size && normalizeSheet({ paperId: size.id, landscape: paper.w >= paper.h });
}

const isMetric = (paperId: string) => /^a\d$/.test(paperId);
const holds = (page: Size, need: Size) => need.w <= page.w + 0.5 && need.h <= page.h + 0.5;

/** Our papers, the smallest first, in inch or in A sizes. */
function papers(metric: boolean): Sheet[] {
  return PAPER_SIZES.filter((p) => isMetric(p.id) === metric)
    .sort((a, b) => a.w * a.h - b.w * b.h)
    .flatMap((p) => [true, false].map((landscape) => normalizeSheet({ paperId: p.id, landscape })));
}

/** The smallest single page that holds `need` (paper mm). */
const smallest = (need: Size, metric: boolean) => papers(metric).find((s) => holds(paperMm(s), need));

/** The page for a tab with windows: its own paper, or for a size we don't have, the next one up. */
export function pageOfTab(paper: Size, windows: PaperViewport[], metric: boolean): Sheet | undefined {
  const known = exactly(paper);
  if (known) return known;
  const need = paper.w > 0 && paper.h > 0 ? paper : { w: Math.max(0, ...windows.map((v) => v.x + v.w)), h: Math.max(0, ...windows.map((v) => v.y + v.h)) };
  return smallest(need, metric) ?? smallest(need, !metric);
}

/**
 * The page for a drawing without windows: the Model tab's own paper if everything fits on it (programs fill in a
 * default there, so it often means nothing), else the smallest that does. Pages start at the origin.
 */
export function pageOfModel(doc: CadDocument, paper: Size | undefined, metric: boolean): Sheet | undefined {
  const own = paper && exactly(paper);
  const box = extent(doc);
  if (!box) return own;
  const k = activeScale(doc);
  const size = { w: (box.maxX - box.minX) / k, h: (box.maxY - box.minY) / k };
  if (box.minX / k >= -0.5 && box.minY / k >= -0.5) {
    const need = { w: box.maxX / k, h: box.maxY / k };
    if (own && holds(paperMm(own), need)) return own;
    const one = smallest(need, metric);
    if (one) return one;
    // Too big for any paper at this scale: several of the largest.
    const largest = papers(metric).filter((s) => s.landscape === need.w >= need.h).pop()!;
    const page = paperMm(largest);
    const [pagesX, pagesY] = [Math.ceil((need.w - 0.5) / page.w), Math.ceil((need.h - 0.5) / page.h)];
    if (Math.max(pagesX, pagesY) <= MOST_PAGES) return normalizeSheet({ ...largest, pagesX, pagesY });
  }
  // It lies away from the origin, where no page is: at least one of the right size.
  return own && holds(paperMm(own), size) ? own : (smallest(size, metric) ?? own);
}

/** Box around what plots. */
function extent(doc: CadDocument): BBox | null {
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  const index = new EntityIndex([], {});
  syncContext(doc, index, { symbols: "all", walls: true, dims: true });
  let box: BBox | null = null;
  for (const e of doc.entities) {
    if (isUnbounded(e) || hidden.has(e.layerId)) continue;
    const b = entityBBox(e, index.ctx);
    if (b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) box = box ? unionBox(box, b) : b;
  }
  return box;
}
