// Changing the title block. The full one down the side takes room that the drawing may already use: the drawing then moves
// clear of it, on larger paper when it has to, in the same undo step. Where that can't be done, words say so.
import { PAPER_SIZES } from "../io/plot";
import { translateEntity } from "../kernel/edit";
import { isImperial } from "../kernel/panels";
import { type PrimContext, entityBBox } from "../kernel/prims";
import { translation } from "../kernel/transform";
import type { BBox, CadDocument, Entity, Layout, Sheet, TitleBlock } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { larger, onSheet, onTitle, seat } from "./fitSheet";
import { postNotice } from "./notices";
import type { Op, Patch } from "./ops";
import { refitWindow } from "./panelDetails";
import { activeScale, besidePage, layoutPaper, normalizeSheet, setOnSheet, sheetBounds } from "./sheetModel";
import { editingSymbol } from "./symbolEditOps";
import { TITLE_AT, titleBlockLocal, titleBlockOf } from "./titleBlock";
import { useDocumentStore } from "./useDocumentStore";

export interface TitleChange {
  patch: Patch;
  /** What was moved or enlarged. */
  sheet?: string;
  /** What the block still covers. */
  covers?: string;
}

const MORE_ROOM = "Larger paper or a smaller scale makes room: Layout ▸ Rulers & Drawing Size.";
const movable = (doc: CadDocument, list: Entity[]) => {
  const fixed = new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
  return !editingSymbol(doc) && !doc.underlay && !list.some((e) => e.locked || fixed.has(e.layerId));
};

export function changeTitleBlock(doc: CadDocument, ctx: PrimContext | undefined, next: TitleBlock): TitleChange {
  const props = (after: { sheet?: Sheet; layouts?: Layout[] } = {}): Op => ({
    op: "docProps",
    before: { titleBlock: doc.titleBlock, ...(after.sheet ? { sheet: doc.sheet } : {}), ...(after.layouts ? { layouts: doc.layouts } : {}) },
    after: { titleBlock: next, ...after },
  });
  const step = (ops: Op[]): Patch => ({ label: "Title Block", ops });
  if ((doc.titleBlock?.form ?? "corner") === (next.form ?? "corner")) return { patch: step([props()]) };

  const then: CadDocument = { ...doc, titleBlock: next };
  const k = activeScale(doc);
  const now = normalizeSheet(doc.sheet);
  const beside = besidePage(doc);
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  const page = doc.entities.filter((e) => !beside(e));
  const boxes = page.flatMap((e): BBox[] => (e.kind === "guide" || e.bufferOf || hidden.has(e.layerId) ? [] : [entityBBox(e, ctx) ?? []].flat()));
  // Sheets that show the model lose their place when it moves, and their paper when it grows.
  const layouts = doc.layouts ?? [];
  const sets = layouts.every((l) => l.paper && l.viewports.length === 1 && setOnSheet(doc, l) && beside(setOnSheet(doc, l)!));

  let sheet = now;
  let by: Vec2 | null = null;
  let covered = false;
  if (boxes.length && onTitle(then, boxes, k, now)) {
    covered = true;
    if (sets && now.pagesX * now.pagesY === 1 && movable(doc, doc.entities)) {
      for (const s of [now, ...larger(now, isImperial(doc.units))]) {
        by = onSheet(then, boxes, k, s) ? { x: 0, y: 0 } : seat(then, s, k, boxes, []);
        if (by) {
          [sheet, covered] = [s, false];
          break;
        }
      }
    }
  }

  // What stands beside the page keeps its distance from it when the page grows.
  const grown = sheetBounds({ ...doc, sheet }).maxX - sheetBounds(doc).maxX;
  const ops: Op[] = [];
  for (const e of doc.entities) {
    const d = beside(e) ? { x: grown, y: 0 } : (by ?? { x: 0, y: 0 });
    if (d.x || d.y) ops.push({ op: "replace", before: e, after: translateEntity(e, d), transform: translation(d.x, d.y) });
  }
  const after: CadDocument = { ...then, sheet };
  const under: string[] = [];
  const fitted = layouts.map((l): Layout => {
    const paper = layoutPaper(after, l);
    const mark = titleBlockLocal(after, l);
    const [left, top] = [paper.w - TITLE_AT - mark.w, TITLE_AT + mark.h];
    const hits = (l.entities?.length ? [] : l.viewports).some((v) => v.x + v.w > left + 1e-6 && v.y < top - 1e-6 && v.x < paper.w - TITLE_AT && v.y + v.h > TITLE_AT);
    const set = setOnSheet(doc, l);
    const [vp] = l.viewports;
    const shifted = grown && set && beside(set) ? { ...l, viewports: l.viewports.map((v) => ({ ...v, cx: v.cx + grown })) } : l;
    if (!hits) return shifted;
    if (set && l.paper && l.viewports.length === 1 && !vp.locked) return refitWindow(after, shifted);
    under.push(l.title || l.name);
    return shifted;
  });
  const moved = fitted.some((l, i) => l !== layouts[i]);
  ops.push(props({ ...(sheet !== now ? { sheet } : {}), ...(moved ? { layouts: fitted } : {}) }));

  const label = PAPER_SIZES.find((p) => p.id === sheet.paperId)!.label;
  const did = sheet !== now ? `The sheet is now ${label}, so that the title block clears the drawing.` : by ? "The drawing was moved, so that the title block clears it." : undefined;
  const covers = [
    ...(covered ? [`The title block lies over part of the drawing. ${MORE_ROOM}`] : []),
    ...(under.length ? [`On ${under.length > 1 ? "these sheets" : "this sheet"} the title block lies over a window: ${under.join(", ")}. Make the window smaller there.`] : []),
  ].join(" ");
  return { patch: step(ops), ...(did ? { sheet: did } : {}), ...(covers ? { covers } : {}) };
}

export function setTitleBlock(next: TitleBlock) {
  const { doc, index, commit } = useDocumentStore.getState();
  const normalized = { ...next, sheetNo: next.sheetNo || "1" };
  if (JSON.stringify(titleBlockOf(doc)) === JSON.stringify(normalized)) return;
  const { patch, sheet, covers } = changeTitleBlock(doc, index.ctx, normalized);
  commit(patch);
  const words = [sheet, covers].filter(Boolean).join(" ");
  if (words) postNotice(words);
}

/** Returns a warning when a full title block overlaps visible drawing content after a paper or scale change. */
export function checkTitleBlockRoom(doc: CadDocument, ctx?: PrimContext): string | undefined {
  if ((doc.titleBlock?.form ?? "corner") !== "strip") return undefined;
  const k = activeScale(doc);
  const now = normalizeSheet(doc.sheet);
  const beside = besidePage(doc);
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  const boxes = doc.entities
    .filter((e) => !beside(e))
    .flatMap((e): BBox[] => (e.kind === "guide" || e.bufferOf || hidden.has(e.layerId) ? [] : [entityBBox(e, ctx) ?? []].flat()));
  return boxes.length && onTitle(doc, boxes, k, now) ? `The title block lies over part of the drawing. ${MORE_ROOM}` : undefined;
}
