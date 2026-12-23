// The whole set of sheets, ready to plot: every layout, and the model's own page first when the layouts only hold its details.
import { layoutDisplayList } from "../io/layoutPlot";
import type { PaperSheet } from "../io/pdfPlotter";
import type { PrimContext } from "../kernel/prims";
import type { CadDocument, Layout } from "../kernel/types";
import { activeScale, layoutPaper, normalizeSheet, paperMm } from "./sheetModel";
import { layoutTitle, sheetList, titleBlockLocal } from "./titleBlock";

export function drawingSet(doc: CadDocument, ctx: PrimContext, titles = true): PaperSheet[] {
  const sheet = (layout: Layout, titleBlock: PaperSheet["titleBlock"]): PaperSheet => ({ dl: layoutDisplayList(doc, ctx, layout, 0.05), paper: layoutPaper(doc, layout), ...(titles && titleBlock ? { titleBlock } : {}) });
  const layouts = doc.layouts ?? [];
  const out = layouts.map((l) => sheet(l, layoutTitle(doc, l)));
  if (!layouts.length || sheetList(doc).length === layouts.length) return out;
  const { w, h } = paperMm(normalizeSheet(doc.sheet));
  const scale = activeScale(doc);
  return [sheet({ id: "model", name: "Model", viewports: [{ id: "page", x: 0, y: 0, w, h, cx: (w * scale) / 2, cy: (h * scale) / 2, scale }] }, titleBlockLocal(doc)), ...out];
}
