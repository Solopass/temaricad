// The title block drawn in the corner of every sheet. One layout, used by the
// on-screen page, the Plot dialog's preview, and the PDF.
import type { CadDocument, Layout, TitleBlock } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { isImperial } from "../kernel/panels";
import { activeScale, setOnSheet } from "./sheetModel";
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
  return setOnSheet(doc, layout) ? "As noted" : scaleWords(doc, main.scale);
}

/** A scale as the drawing's units have it: 1/4" = 1'-0" says little in a drawing in millimeters. */
export const scaleWords = (doc: CadDocument, k: number) => (isImperial(doc.units) || k === 1 ? scaleLabel(k) : `1:${+k.toFixed(4)}`);

/**
 * The number of a sheet. The one filled in is that of the first sheet, and the next ones count on from it: 1, 2, 3 or
 * A-101, A-102. The model is the first sheet when the others were made for its details and flat patterns.
 */
export function sheetNumber(doc: CadDocument, layout?: Layout | null): string {
  const first = titleBlockOf(doc).sheetNo;
  const layouts = doc.layouts ?? [];
  const at = layout ? layouts.findIndex((l) => l.id === layout.id) : -1;
  if (at < 0) return first;
  const n = at + (layouts.every((l) => setOnSheet(doc, l)) ? 1 : 0);
  if (!n) return first;
  const digits = /\d+$/.exec(first)?.[0];
  if (!digits || digits.length > 9) return `${first}-${n + 1}`;
  return first.slice(0, -digits.length) + String(+digits + n).padStart(digits.length, "0");
}

/** The block's lines and words, independent of where on the page it sits. `layout` is the sheet it is drawn on, if any. */
export function titleBlockLocal(doc: CadDocument, layout?: Layout | null): TitleMark {
  const tb = titleBlockOf(doc);
  const scale = tb.scale || (layout && layoutScale(doc, layout)) || scaleWords(doc, activeScale(doc));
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
      { pos: { x: w - 14, y: 8 }, str: sheetNumber(doc, layout), h: 4, align: "center" },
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
