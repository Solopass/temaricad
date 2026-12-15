// Whole-drawing commands: undo history and file formats. Export commands return
// their file as `content` (text) so any front end can write it where it likes.
import { exportDxf, importDxf } from "../../io/dxfCodec";
import { layoutDisplayList } from "../../io/layoutPlot";
import { PAPER_SIZES, buildDisplayList, type DisplayList } from "../../io/plot";
import { plotPaper, plotPdf } from "../../io/pdfPlotter";
import { exportSvg } from "../../io/svgExporter";
import { entityBBox, unionBox } from "../../kernel/prims";
import type { BBox, CadDocument } from "../../kernel/types";
import { normalizeSheet, paperMm } from "../../state/sheetModel";
import { titleBlockLocal } from "../../state/titleBlock";
import { CommandError, getCommand, register } from "../registry";
import type { SessionLike } from "../session";

register({
  name: "undo",
  summary: "Undo the last change (within this session or batch).",
  mutates: true,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const top = s.state.undoStack.at(-1);
    if (!top) throw new CommandError("no_result", "Nothing to undo.");
    s.undo();
    return { undone: top.label };
  },
});

register({
  name: "redo",
  summary: "Redo the last undone change.",
  mutates: true,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const top = s.state.redoStack.at(-1);
    if (!top) throw new CommandError("no_result", "Nothing to redo.");
    s.redo();
    return { redone: top.label };
  },
});

register({
  name: "history",
  summary: "Labels of the undo steps, oldest first.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => ({ undo: s.state.undoStack.map((p) => p.label), redo: s.state.redoStack.map((p) => p.label).reverse() }),
});

/** Extent of what plots: visible, non-guide entities. */
export function plotExtent(s: SessionLike): BBox | null {
  const hidden = new Set(s.doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  let box: BBox | null = null;
  for (const e of s.doc.entities) {
    if (e.kind === "guide" || hidden.has(e.layerId)) continue;
    const b = entityBBox(e, s.index.ctx);
    if (b) box = box ? unionBox(box, b) : b;
  }
  return box;
}

/** Validate optional positive `scale` and non-negative `margin` args. */
function checkPlotArgs(a: Record<string, unknown>) {
  if (a.scale !== undefined && !(typeof a.scale === "number" && Number.isFinite(a.scale) && a.scale > 0)) throw new CommandError("bad_args", '"scale" must be a finite number greater than zero.', { argument: "scale" });
  if (a.margin !== undefined && !(typeof a.margin === "number" && Number.isFinite(a.margin) && a.margin >= 0)) throw new CommandError("bad_args", '"margin" must be a finite number of at least zero.', { argument: "margin" });
}

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

register({
  name: "export.dxf",
  summary: "The drawing as an AutoCAD-compatible ASCII DXF.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const content = exportDxf(s.doc, s.index.ctx ?? {});
    return { format: "dxf", bytes: bytesOf(content), content };
  },
});

register({
  name: "export.svg",
  summary: "True-size SVG (1 SVG unit = 1 paper mm). Fits the drawing to about 270 mm unless `scale` is given. With `layout`, exports that paper-space sheet.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      scale: { type: "number", exclusiveMinimum: 0, description: "Model mm per paper mm (48 = 1/4\" = 1'-0\"). Default: fit." },
      layout: { type: "string", description: "Layout id or name (paper space)." },
      monochrome: { type: "boolean" },
      margin: { type: "number", description: "Paper mm around the drawing. Default 10." },
      titleBlock: { type: "boolean", description: "Draw the title block. Default: on for a layout (framed on its sheet), off for model space." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    checkPlotArgs(a);
    const monochrome = a.monochrome === true;
    const margin = typeof a.margin === "number" ? a.margin : 10;
    let content: string;
    let scale = 1;
    if (a.layout !== undefined) {
      const layout = s.doc.layouts?.find((l) => l.id === a.layout || l.name === a.layout);
      if (!layout) throw new CommandError("not_found", `No layout "${String(a.layout)}".`, { layout: a.layout });
      const dl = layoutDisplayList(s.doc, s.index.ctx ?? {}, layout, 0.05);
      const sheet = paperMm(normalizeSheet(s.doc.sheet));
      content = exportSvg(dl, { scale: 1, monochrome, margin, sheet, ...(a.titleBlock !== false ? { titleBlock: titleBlockLocal(s.doc) } : {}) });
    } else {
      const ext = plotExtent(s);
      if (!ext) throw new CommandError("no_result", "The drawing has nothing visible to export.");
      const span = Math.max(ext.maxX - ext.minX, ext.maxY - ext.minY, 1e-6);
      scale = a.scale === undefined ? span / 270 : Number(a.scale);
      if (!(scale > 0)) throw new CommandError("bad_args", '"scale" must be greater than zero.', { argument: "scale" });
      const dl: DisplayList = buildDisplayList(s.doc, s.index.ctx ?? {}, Math.max(1e-4, 0.02 * scale));
      content = exportSvg(dl, { scale, monochrome, margin, ...(a.titleBlock === true ? { titleBlock: titleBlockLocal(s.doc) } : {}) });
    }
    return { format: "svg", scale, bytes: bytesOf(content), content };
  },
});

register({
  name: "render",
  summary: "Draw the drawing so it can be looked at: SVG by default, or PNG with as=png (CLI and MCP only).",
  mutates: false,
  args: { type: "object", properties: { as: { enum: ["svg", "png"] }, width: { type: "integer", description: "PNG pixels wide." }, scale: { type: "number" }, layout: { type: "string" }, monochrome: { type: "boolean" }, margin: { type: "number" }, titleBlock: { type: "boolean", description: "Draw the title block (default on for a layout, off for model space)." } }, additionalProperties: false },
  run: (s, a) => {
    const { as: format, ...rest } = a;
    if (format === undefined || format === "svg") {
      const { width: _w, ...svgArgs } = rest;
      return getCommand("export.svg")!.run(s, svgArgs);
    }
    if (format !== "png") throw new CommandError("bad_args", '"as" must be svg or png.', { argument: "as" });
    const png = getCommand("export.png");
    if (!png) throw new CommandError("unknown_command", "PNG output is only available from the command line (tcad render --as png).");
    return png.run(s, rest);
  },
});

register({
  name: "export.pdf",
  summary: "PDF plot. Returns base64 in `base64`. Fits to one sheet unless `scale` is given.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      paper: { enum: PAPER_SIZES.map((p) => p.id), description: "Default: the drawing's sheet paper." },
      landscape: { type: "boolean" },
      scale: { type: "number", exclusiveMinimum: 0 },
      monochrome: { type: "boolean" },
      layout: { type: "string", description: "Layout id or name (paper space): one page the size of the sheet." },
      titleBlock: { type: "boolean", description: "Draw the title block in the corner (default true, like the app)." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    checkPlotArgs(a);
    const titleBlock = a.titleBlock === false ? undefined : titleBlockLocal(s.doc);
    const sheet = paperMm(normalizeSheet(s.doc.sheet));
    const paper = a.paper === undefined ? (PAPER_SIZES.find((p) => Math.min(p.w, p.h) === Math.min(sheet.w, sheet.h) && Math.max(p.w, p.h) === Math.max(sheet.w, sheet.h)) ?? PAPER_SIZES[0]) : PAPER_SIZES.find((p) => p.id === a.paper);
    if (!paper) throw new CommandError("bad_args", `Unknown paper "${String(a.paper)}".`, { argument: "paper" });
    if (a.layout !== undefined) {
      const layout = s.doc.layouts?.find((l) => l.id === a.layout || l.name === a.layout);
      if (!layout) throw new CommandError("not_found", `No layout "${String(a.layout)}".`, { layout: a.layout });
      const dl = layoutDisplayList(s.doc, s.index.ctx ?? {}, layout, 0.05);
      const landscape = sheet.w >= sheet.h;
      const r = plotPaper(dl, sheet, { paper, landscape, scale: 1, monochrome: a.monochrome === true, title: layout.name, ...(titleBlock ? { titleBlock } : {}) });
      return { format: "pdf", pages: r.pages, scale: r.scale, bytes: r.pdf.length, base64: btoa(r.pdf) };
    }
    const ext = plotExtent(s);
    if (!ext) throw new CommandError("no_result", "The drawing has nothing visible to export.");
    const fit = a.scale === undefined;
    const scale = fit ? 1 : Number(a.scale);
    const landscape = typeof a.landscape === "boolean" ? a.landscape : sheet.w >= sheet.h;
    // Fit scale (mm of drawing per mm of paper) from the extent against the usable sheet area.
    const margin = 10;
    const areaW = (landscape ? paper.h : paper.w) - 2 * margin;
    const areaH = (landscape ? paper.w : paper.h) - 2 * margin - 6;
    const fitScale = Math.max((ext.maxX - ext.minX) / Math.max(areaW, 1), (ext.maxY - ext.minY) / Math.max(areaH, 1), 1e-6);
    const dl = buildDisplayList(s.doc, s.index.ctx ?? {}, Math.max(1e-4, 0.02 * (fit ? fitScale : scale)));
    const r = plotPdf(dl, { paper, landscape, fit, scale, monochrome: a.monochrome === true, title: "drawing", ...(titleBlock ? { titleBlock } : {}) });
    // pdfWriter emits 7-bit ASCII, so the string is already a binary string for btoa.
    const bytes = Uint8Array.from(r.pdf, (c) => c.charCodeAt(0));
    return { format: "pdf", pages: r.pages, scale: r.scale, bytes: bytes.length, base64: btoa(r.pdf) };
  },
});

register({
  name: "import.dxf",
  summary: "Replace the drawing with the contents of a DXF (text in `text`). Not undoable.",
  mutates: true,
  args: { type: "object", properties: { text: { type: "string" }, units: { type: "string" } }, required: ["text"], additionalProperties: false },
  run(s, a) {
    if (a.units !== undefined && !["architectural", "engineering", "inches", "feet", "mm", "cm", "m"].includes(String(a.units))) throw new CommandError("bad_args", `Unknown units "${String(a.units)}".`, { argument: "units" });
    const r = importDxf(String(a.text), a.units ? { units: a.units as CadDocument["units"] } : {});
    s.load(r.doc, { dirty: true });
    return { imported: r.counts, warnings: r.warnings, entityCount: r.doc.entities.length };
  },
});
