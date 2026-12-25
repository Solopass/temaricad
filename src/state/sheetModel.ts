// Pure sheet geometry. Kept out of the store module so documents can be
// normalised while the store is still loading.
import type { BBox, CadDocument, Entity, Id, Layer, Layout, PolylineEntity, Sheet } from "../kernel/types";
import { DEFAULT_SHEET } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { entityBBox } from "../kernel/prims";
import { PAPER_SIZES } from "../io/plot";

function clampCount(n: unknown): number {
  const v = typeof n === "number" && Number.isFinite(n) ? Math.round(n) : 1;
  return Math.max(1, Math.min(25, v));
}

/** A usable sheet. Unknown paper and out-of-range page counts fall back to the defaults. */
export function normalizeSheet(s: Partial<Sheet> | null | undefined): Sheet {
  const id = s?.paperId;
  const paperId = id && PAPER_SIZES.some((p) => p.id === id) ? id : DEFAULT_SHEET.paperId;
  return {
    paperId,
    landscape: s?.landscape !== false,
    pagesX: clampCount(s?.pagesX),
    pagesY: clampCount(s?.pagesY),
  };
}

/** Portrait width × height of the paper, in millimetres, swapped when landscape. */
export function paperMm(sheet: Sheet): { w: number; h: number } {
  const p = PAPER_SIZES.find((x) => x.id === sheet.paperId) ?? PAPER_SIZES[0];
  return sheet.landscape ? { w: Math.max(p.w, p.h), h: Math.min(p.w, p.h) } : { w: Math.min(p.w, p.h), h: Math.max(p.w, p.h) };
}

/** The paper of one layout, in millimetres. */
export const layoutPaper = (doc: CadDocument, layout: Layout): { w: number; h: number } => layout.paper ?? paperMm(normalizeSheet(doc.sheet));

/** The set of panel details, flat patterns or sections that this sheet was made for: its largest window is centred on it. */
export function setOnSheet(doc: CadDocument, layout: Layout): PolylineEntity | undefined {
  const main = [...layout.viewports].sort((a, b) => b.w * b.h - a.w * a.h)[0];
  if (!main?.scale) return undefined;
  return doc.entities.find((e): e is PolylineEntity => {
    if (e.kind !== "polyline" || !(e.panelDetails || e.panelFlats || e.panelView)) return false;
    const [a, , c] = e.points;
    return Math.hypot((a.x + c.x) / 2 - main.cx, (a.y + c.y) / 2 - main.cy) < 1e-3 * main.scale;
  });
}

/** What stands beside the drawing's own page because it has a sheet of its own. It doesn't plot with the model. */
export function besidePage(doc: CadDocument): (e: Entity) => boolean {
  const page = sheetBounds(doc);
  const groups = new Set<Id>();
  for (const l of doc.layouts ?? []) {
    const set = setOnSheet(doc, l);
    const group = set?.groups?.at(-1);
    if (group && !set!.points.some((q) => q.x > page.minX && q.x < page.maxX && q.y > page.minY && q.y < page.maxY)) groups.add(group);
  }
  // The revision marks on them stand there with them.
  if (groups.size && doc.entities.some((e) => e.revision !== undefined)) {
    const frames = doc.entities.filter((e): e is PolylineEntity => e.kind === "polyline" && !!(e.panelDetails || e.panelFlats || e.panelView) && groups.has(e.groups?.at(-1) ?? "")).map((e) => e.points);
    const within = (p: Vec2) => frames.some((f) => p.x >= Math.min(...f.map((q) => q.x)) && p.x <= Math.max(...f.map((q) => q.x)) && p.y >= Math.min(...f.map((q) => q.y)) && p.y <= Math.max(...f.map((q) => q.y)));
    for (const e of doc.entities) if (e.revision !== undefined && e.groups?.length && (e.kind === "polyline" || e.kind === "polygon") && e.points.some(within)) groups.add(e.groups.at(-1)!);
  }
  const beside = (e: Entity) => groups.has(e.groups?.at(-1) ?? "");
  // A drawing of nothing else plots them after all.
  return groups.size && doc.entities.some((e) => e.kind !== "guide" && !beside(e)) ? beside : () => false;
}
/** The drawing as it plots from the model. */
export function plottedModel(doc: CadDocument): CadDocument {
  const beside = besidePage(doc);
  const entities = doc.entities.filter((e) => !beside(e));
  return entities.length === doc.entities.length ? doc : { ...doc, entities };
}

/** The page itself, when a plot on this paper at this scale can show the drawing just as it stands on it. */
export function ownPage(doc: CadDocument, drawn: BBox, o: { paper: { id?: string }; landscape: boolean; scale: number }): BBox | undefined {
  const sheet = normalizeSheet(doc.sheet);
  if (sheet.pagesX * sheet.pagesY > 1 || o.paper.id !== sheet.paperId || o.landscape !== sheet.landscape || Math.abs(o.scale - activeScale(doc)) > 1e-6 * o.scale) return undefined;
  const page = sheetBounds(doc);
  const e = 1e-6 * page.maxX;
  return drawn.minX >= -e && drawn.minY >= -e && drawn.maxX <= page.maxX + e && drawn.maxY <= page.maxY + e ? page : undefined;
}

/** What lies on the sheet itself, the words typed on it last. */
export const onSheet = (layout: Layout): Entity[] => [...(layout.entities ?? []), ...(layout.notes ?? [])];

/** Everything that lies on sheets rather than in the model. */
export const sheetEntities = (doc: CadDocument): Entity[] => (doc.layouts ?? []).flatMap(onSheet);

/** The layers as they are on paper: at full size, whatever their scale in the model. */
export const paperLayers = (layers: Iterable<Layer>): Layer[] => [...layers].map((l) => (l.scale === 1 ? l : { ...l, scale: 1 }));

/** Model millimetres per paper millimetre for the layer new objects land on. */
export function activeScale(doc: CadDocument): number {
  const k = doc.layers.find((l) => l.id === doc.activeLayerId)?.scale;
  return k && k > 0 ? k : 1;
}

export interface PageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One rectangle per page, in model millimetres. Pages grow up and to the right from the origin. */
export function sheetPages(doc: CadDocument): PageRect[] {
  const sheet = normalizeSheet(doc.sheet);
  const paper = paperMm(sheet);
  const k = activeScale(doc);
  const w = paper.w * k;
  const h = paper.h * k;
  const pages: PageRect[] = [];
  for (let row = 0; row < sheet.pagesY; row++) for (let col = 0; col < sheet.pagesX; col++) pages.push({ x: col * w, y: row * h, w, h });
  return pages;
}

/** World box covering every page. */
export function sheetBounds(doc: CadDocument): BBox {
  const pages = sheetPages(doc);
  let maxX = 0;
  let maxY = 0;
  for (const p of pages) {
    maxX = Math.max(maxX, p.x + p.w);
    maxY = Math.max(maxY, p.y + p.h);
  }
  return { minX: 0, minY: 0, maxX, maxY };
}

/**
 * Screen pixels per model millimetre at which one paper inch is one CSS inch (96 px).
 * The HUD calls this 100%.
 */
export function zoomAtPaperSize(doc: CadDocument): number {
  return 96 / 25.4 / activeScale(doc);
}

const wordy = new WeakMap<CadDocument, Map<Id, boolean>>();
/** A sheet with only words, tables and 3D pictures, such as a cover or a sheet of schedules. Nothing on it is to scale, so it has none. */
export function withoutScale(doc: CadDocument, layout: Layout): boolean {
  let known = wordy.get(doc);
  if (!known) wordy.set(doc, (known = new Map()));
  if (!known.has(layout.id)) known.set(layout.id, onlyWords(doc, layout));
  return known.get(layout.id)!;
}
/** Paper mm. */
const SIGN = 15;
function onlyWords(doc: CadDocument, layout: Layout): boolean {
  if (!layout.viewports.length) return true;
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const free = new Set(doc.entities.flatMap((e) => ((e.kind === "text" && e.table) || (e.kind === "polyline" && e.view3d) ? (e.groups?.slice(-1) ?? []) : [])));
  let any = false;
  for (const e of doc.entities) {
    if (e.bufferOf || e.kind === "guide" || !shown.has(e.layerId)) continue;
    const b = e.kind === "symbol" ? { minX: e.position.x, minY: e.position.y, maxX: e.position.x, maxY: e.position.y } : entityBBox(e);
    if (!b) continue;
    const seen = layout.viewports.find((v) => !v.layerOverrides?.[e.layerId]?.frozen && b.maxX > v.cx - (v.w * v.scale) / 2 && b.minX < v.cx + (v.w * v.scale) / 2 && b.maxY > v.cy - (v.h * v.scale) / 2 && b.minY < v.cy + (v.h * v.scale) / 2);
    if (!seen) continue;
    if (e.kind === "text" || free.has(e.groups?.at(-1) ?? "")) any = true;
    // Small signs, as in a list of the symbols used, are no drawing at a scale either.
    else if (e.kind === "dimension" || Math.max(b.maxX - b.minX, b.maxY - b.minY) > SIGN * seen.scale) return false;
  }
  return any;
}
