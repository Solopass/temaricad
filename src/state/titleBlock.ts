// The title block drawn in the corner of every sheet. One layout, used by the
// on-screen page, the Plot dialog's preview, and the PDF.
import type { CadDocument, Layout, TitleBlock } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { activeScale } from "./sheetModel";
import { scaleLabel } from "./scales";
import { useDocumentStore } from "./useDocumentStore";

export interface TitleMark {
  /** Paper millimetres, origin at the block's lower left. */
  w: number;
  h: number;
  lines: [Vec2, Vec2][];
  texts: { pos: Vec2; str: string; h: number; align: "left" | "center" }[];
}

export function titleBlockOf(doc: CadDocument): TitleBlock {
  const t = doc.titleBlock;
  return {
    title: t?.title ?? "",
    drawnBy: t?.drawnBy ?? "",
    date: t?.date ?? "",
    scale: t?.scale ?? "",
    sheetNo: t?.sheetNo || "1",
  };
}

/** A sheet with viewports at several scales is labelled with its main one: the largest. */
function layoutScale(doc: CadDocument, layout: Layout): string | undefined {
  const main = [...layout.viewports].sort((a, b) => b.w * b.h - a.w * a.h)[0];
  if (!main?.scale) return undefined;
  // Panel details are enlarged, and each has its own scale under its title.
  const details = doc.entities.some((e) => {
    if (e.kind !== "polyline" || !(e.panelDetails || e.panelFlats)) return false;
    const [a, , c] = e.points;
    return Math.hypot((a.x + c.x) / 2 - main.cx, (a.y + c.y) / 2 - main.cy) < 1e-3 * main.scale;
  });
  return details ? "As noted" : scaleLabel(main.scale);
}

/** The block's lines and words, independent of where on the page it sits. `layout` is the sheet it is drawn on, if any. */
export function titleBlockLocal(doc: CadDocument, layout?: Layout | null): TitleMark {
  const tb = titleBlockOf(doc);
  const scale = tb.scale || (layout && layoutScale(doc, layout)) || scaleLabel(activeScale(doc));
  const w = 168;
  const h = 22;
  const lines: [Vec2, Vec2][] = [
    [{ x: 0, y: 0 }, { x: w, y: 0 }],
    [{ x: w, y: 0 }, { x: w, y: h }],
    [{ x: w, y: h }, { x: 0, y: h }],
    [{ x: 0, y: h }, { x: 0, y: 0 }],
    [{ x: 0, y: 11 }, { x: w - 28, y: 11 }],
    [{ x: w - 28, y: 0 }, { x: w - 28, y: h }],
    [{ x: 56, y: 0 }, { x: 56, y: 11 }],
    [{ x: 112, y: 0 }, { x: 112, y: 11 }],
  ];
  return {
    w,
    h,
    lines,
    texts: [
      { pos: { x: 3, y: 14.2 }, str: tb.title || "Untitled", h: 4.2, align: "left" },
      { pos: { x: 2, y: 3.4 }, str: tb.drawnBy || "Drawn by", h: 2.6, align: "left" },
      { pos: { x: 58, y: 3.4 }, str: tb.date || "Date", h: 2.6, align: "left" },
      { pos: { x: 114, y: 3.4 }, str: scale, h: 2.6, align: "left" },
      { pos: { x: w - 14, y: 8 }, str: tb.sheetNo, h: 4, align: "center" },
    ],
  };
}

/** The title block to draw on a sheet. One from another program's file brings its own, or has none unless this drawing's was filled in. */
export function layoutTitle(doc: CadDocument, layout: Layout): TitleMark | undefined {
  if (layout.entities && (layout.entities.length || !doc.titleBlock)) return undefined;
  return titleBlockLocal(doc, layout);
}

export function setTitleBlock(next: TitleBlock) {
  const { doc, commit } = useDocumentStore.getState();
  const normalized = { ...next, sheetNo: next.sheetNo || "1" };
  if (JSON.stringify(titleBlockOf(doc)) === JSON.stringify(normalized)) return;
  commit({ label: "Title Block", ops: [{ op: "docProps", before: { titleBlock: doc.titleBlock }, after: { titleBlock: normalized } }] });
}
