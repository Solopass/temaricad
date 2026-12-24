// How large a drawing comes out on its sheet. A local model guesses the scale and the middle of a sheet, and often
// leaves the drawing as a speck on a large page, so the tools choose a usual scale that fills it.
import { plotExtent } from "../api/commands/files";
import { entityBBox } from "../kernel/prims";
import type { BBox, CadDocument, PaperViewport } from "../kernel/types";
import { PAPER_SIZES } from "../io/plot";
import { onTitle, takenBy } from "../state/fitSheet";
import { ownPage, activeScale, normalizeSheet, paperMm, plottedModel, setOnSheet } from "../state/sheetModel";
import { drawingTitle, scaleWords, sheetRoom } from "../state/titleBlock";
import { type Args, bboxOf, isImperial, store } from "./common";
import { setsAmong } from "./madeSets";
import { storeSession } from "../state/storeSession";

const q = (s: string) => JSON.stringify(s);
/** Scales that printed sheets have: those of an architect's ruler, or ISO 5455 with 1:25. */
const SHEET_SCALES = { imperial: [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 384], metric: [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000] };
/** Paper mm between the drawing and the edge of its window. */
const EDGE = 2;
/** A drawing that takes less than this of its window, both ways, is small. */
const SMALL = 0.5;

type View = Pick<PaperViewport, "w" | "h" | "cx" | "cy" | "scale">;
export const share = (v: Pick<View, "w" | "h">, b: BBox, k: number) => Math.max((b.maxX - b.minX) / k / v.w, (b.maxY - b.minY) / k / v.h);
const holds = (v: View, b: BBox) => {
  const [w, h] = [(v.w / 2 + 0.01) * v.scale, (v.h / 2 + 0.01) * v.scale];
  return b.minX >= v.cx - w && b.maxX <= v.cx + w && b.minY >= v.cy - h && b.maxY <= v.cy + h;
};

/** The largest usual scale that shows all of the box in the window. Words come out at most twice as large as they were drawn. */
export function bestScale(v: Pick<View, "w" | "h">, b: BBox): number | undefined {
  const { doc } = store();
  const least = doc.entities.some((e) => e.kind === "text" || e.kind === "dimension") ? activeScale(doc) / 2 : 0;
  const inner = { w: v.w - 2 * EDGE, h: v.h - 2 * EDGE };
  return SHEET_SCALES[isImperial(doc) ? "imperial" : "metric"].find((k) => k >= least - 1e-6 && share(inner, b, k) <= 1);
}

/** What a sheet of the drawing is for: all of it but the details, flat patterns and sections that have sheets of their own. */
export function mainExtent(): BBox | null {
  const { doc, index } = store();
  const own = new Set((doc.layouts ?? []).flatMap((l) => setOnSheet(doc, l)?.groups?.at(-1) ?? []));
  if (!own.size) return plotExtent(storeSession);
  const entities = doc.entities.filter((e) => !own.has(e.groups?.at(-1) ?? ""));
  return plotExtent({ ...storeSession, doc: { ...doc, entities }, index }) ?? plotExtent(storeSession);
}

const middle = (b: BBox) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
/** What to change so that the drawing fills a window that shows all of it, but small. Null when it is fine, or when the window looks at a part. */
export function fuller(v: View, box = mainExtent()): { scale: number; center: { x: number; y: number } } | null {
  if (!box || !holds(v, box) || share(v, box, v.scale) >= SMALL) return null;
  const scale = bestScale(v, box);
  return scale !== undefined && scale < v.scale - 1e-6 ? { scale, center: middle(box) } : null;
}

/** A part is shown on purpose when the sheet shows less of the drawing than this; a guessed scale is off by less. */
const PART = 2;
/** Off the middle of the drawing by this much of its size is still a guess at the middle. */
const NEAR = 0.1;

/**
 * What to change so that a window that cuts the drawing off shows all of it. Null when nothing is cut off, when the
 * window looks at a part on purpose, or when no usual scale is small enough. `aimed`: the call says where to look.
 */
export function uncut(v: View, box: BBox | null, aimed: boolean): { scale?: number; center: { x: number; y: number } } | null {
  if (!box || holds(v, box)) return null;
  const center = middle(box);
  const over = share(v, box, v.scale);
  // All of it fits at this scale: from the middle it shows whatever it showed before, and the rest.
  if (over <= 1) return { center };
  const near = Math.abs(v.cx - center.x) <= NEAR * (box.maxX - box.minX) && Math.abs(v.cy - center.y) <= NEAR * (box.maxY - box.minY);
  if (aimed && !(near && over <= PART)) return null;
  const scale = bestScale(v, box);
  return scale === undefined ? null : { scale, center };
}

/** Is this the middle of one panel layout, 3D view or table, which the window then is for? */
export function onOneThing(v: View): boolean {
  const { doc } = store();
  return setsAmong(doc, doc.entities).some((s) => {
    const b = bboxOf(doc.entities.filter((e) => e.groups?.at(-1) === s.group));
    return !!b && Math.hypot(v.cx - (b.minX + b.maxX) / 2, v.cy - (b.minY + b.maxY) / 2) <= Math.max(v.scale, 0.02 * Math.max(b.maxX - b.minX, b.maxY - b.minY)) && holds(v, b);
  });
}

/** What to change so that a window that filled the old paper and showed the whole drawing does so on the new one. */
export function refilled(was: View, now: Pick<View, "w" | "h">): { scale: number; center: { x: number; y: number } } | null {
  const box = mainExtent();
  if (!box || !holds(was, box)) return null;
  const v = { ...was, ...now };
  if (holds(v, box)) return fuller(v, box);
  const scale = bestScale(v, box);
  return scale === undefined ? null : { scale, center: middle(box) };
}

/**
 * A smaller window around the box, in the middle of the old one, when something else would show beside the box, often
 * cut in half: another wall, or details that have a sheet of their own. Null when nothing else shows.
 */
export function windowAround(v: PaperViewport, box: BBox): Pick<PaperViewport, "x" | "y" | "w" | "h"> | null {
  if (!holds(v, box)) return null;
  const { doc, index } = store();
  const [w, h] = [(v.w * v.scale) / 2, (v.h * v.scale) / 2];
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  const e = v.scale / 100;
  const other = doc.entities.some((x) => {
    if (x.kind === "guide" || x.bufferOf || hidden.has(x.layerId)) return false;
    const b = entityBBox(x, index.ctx);
    if (!b || (b.minX >= box.minX - e && b.maxX <= box.maxX + e && b.minY >= box.minY - e && b.maxY <= box.maxY + e)) return false;
    return b.maxX > v.cx - w && b.minX < v.cx + w && b.maxY > v.cy - h && b.minY < v.cy + h;
  });
  if (!other) return null;
  const size = { w: Math.min(v.w, (box.maxX - box.minX) / v.scale + 2 * EDGE), h: Math.min(v.h, (box.maxY - box.minY) / v.scale + 2 * EDGE) };
  return { x: v.x + (v.w - size.w) / 2, y: v.y + (v.h - size.h) / 2, ...size };
}

/** The layouts with one window that takes all the room of the paper, which a change of the paper should take along. */
export function fillingWindows(doc: CadDocument): { layout: string; v: PaperViewport }[] {
  const room = sheetRoom(doc, paperMm(normalizeSheet(doc.sheet)));
  return (doc.layouts ?? []).flatMap((l) => {
    const [v] = l.viewports;
    const fills = l.viewports.length === 1 && !v.locked && !l.paper && (["x", "y", "w", "h"] as const).every((k) => Math.abs(v[k] - room[k]) < 0.01);
    return fills && !setOnSheet(doc, l) ? [{ layout: l.id, v }] : [];
  });
}

/** A warning when the window shows all of the drawing, but small. */
export function smallWarning(layout: { name: string; viewports: PaperViewport[] }): string[] {
  const [v] = layout.viewports;
  const better = layout.viewports.length === 1 && !v.locked ? fuller(v) : null;
  if (!better) return [];
  return [`The drawing is small on the sheet ${q(layout.name)}. ${scaleWords(store().doc, better.scale)} fills it better: edit_viewports {"layout": ${q(layout.name)}, "viewports": [{"id": ${q(v.id)}, "scale": ${better.scale}, "center": {"x": ${Math.round(better.center.x)}, "y": ${Math.round(better.center.y)}}}]}.`];
}

/** A warning when the title block of what is printed has no title. */
export const untitled = (layout?: Parameters<typeof drawingTitle>[1]): string[] =>
  drawingTitle(store().doc, layout) ? [] : ['The title block says "Untitled". Give the drawing a title: set_sheet {"titleBlock": {"title": "..."}}.'];

/**
 * How to plot the model when the call leaves it open: on the drawing's own page at its own scale when it stands there
 * and takes a good part of it, and otherwise as large as the paper allows.
 */
export function plotDefaults(a: Args): { paper: string; landscape: boolean; scale?: number } {
  const { doc } = store();
  const sheet = normalizeSheet(doc.sheet);
  const paper = (a.paper as string | undefined) ?? sheet.paperId;
  const landscape = (a.landscape as boolean | undefined) ?? (a.paper === undefined ? sheet.landscape : true);
  const box = plotExtent(storeSession);
  const at = { paper: PAPER_SIZES.find((p) => p.id === paper) ?? {}, landscape, scale: activeScale(doc) };
  const page = box && a.scale === undefined && a.fit !== true ? ownPage(doc, box, at) : undefined;
  const own = page && share({ w: page.maxX - page.minX, h: page.maxY - page.minY }, box!, 1) >= SMALL && !onTitle(doc, takenBy(plottedModel(doc).entities, store().index.ctx), at.scale, sheet);
  return { paper, landscape, ...(own ? { scale: at.scale } : {}) };
}
