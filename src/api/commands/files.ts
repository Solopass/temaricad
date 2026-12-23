// Whole-drawing commands: undo history and file formats. Export commands return
// their file as `content` (text) so any front end can write it where it likes.
import { baseName } from "../../kernel/picture";
import { isImage, underlayBox } from "../../kernel/underlay";
import { missingPictures, wantedBy } from "../../io/pictureFiles";
import { DxfFormatError, exportDxf, importDxf } from "../../io/dxfCodec";
import { mergeDxfPatch } from "../../state/dxfMerge";
import { editingSymbol } from "../../state/symbolEditOps";
import { layoutDisplayList } from "../../io/layoutPlot";
import { PAPER_SIZES, buildDisplayList, type DisplayList } from "../../io/plot";
import { plotPaper, plotPdf } from "../../io/pdfPlotter";
import { exportSvg } from "../../io/svgExporter";
import { entityBBox, unionBox } from "../../kernel/prims";
import type { BBox, CadDocument } from "../../kernel/types";
import { besidePage, layoutPaper, activeScale, ownPage, plottedModel, normalizeSheet, paperMm } from "../../state/sheetModel";
import { newId } from "../session";
import { pointArg } from "../registry";
import { layoutTitle, titleBlockLocal } from "../../state/titleBlock";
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

/** Extent of what plots: visible, non-guide entities. Without `all`, details and flat patterns that have their own sheet are left out. */
export function plotExtent(s: SessionLike, all = false): BBox | null {
  const beside = all ? () => false : besidePage(s.doc);
  const hidden = new Set(s.doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  let box: BBox | null = null;
  for (const e of s.doc.entities) {
    if (e.kind === "guide" || e.bufferOf || hidden.has(e.layerId) || beside(e)) continue;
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
  summary: "The drawing as an AutoCAD-compatible ASCII DXF, with every layout as a paper-space sheet (viewports, title block).",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const content = exportDxf(s.doc, s.index.ctx ?? {}, { titleBlock: (l) => layoutTitle(s.doc, l) });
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
      background: { type: "string", description: 'CSS color behind the drawing, or "none" for transparent. Default "#ffffff".' },
      underlay: { type: "boolean", description: "Show the picture behind the drawing too (underlay.set). Default false. Model space only." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    checkPlotArgs(a);
    if (a.background !== undefined && typeof a.background !== "string") throw new CommandError("bad_args", '"background" must be a string.', { argument: "background" });
    const bgOpt = typeof a.background === "string" ? { background: a.background } : {};
    const monochrome = a.monochrome === true;
    const margin = typeof a.margin === "number" ? a.margin : 10;
    let content: string;
    let scale = 1;
    if (a.layout !== undefined) {
      const layout = s.doc.layouts?.find((l) => l.id === a.layout || l.name === a.layout);
      if (!layout) throw new CommandError("not_found", `No layout "${String(a.layout)}".`, { layout: a.layout });
      const dl = layoutDisplayList(s.doc, s.index.ctx ?? {}, layout, 0.05);
      content = exportSvg(dl, { scale: 1, monochrome, margin, sheet: layoutPaper(s.doc, layout), ...bgOpt, ...(a.titleBlock !== false ? { titleBlock: layoutTitle(s.doc, layout) } : {}) });
    } else {
      const { underlay: u, underlayImage: href } = s.doc;
      const under = a.underlay === true && u && href ? { href, box: underlayBox(u), opacity: 1 - u.fade } : undefined;
      const drawn = plotExtent(s, true);
      const ext = under ? (drawn ? unionBox(drawn, under.box) : under.box) : drawn;
      if (!ext) throw new CommandError("no_result", "The drawing has nothing visible to export.");
      const span = Math.max(ext.maxX - ext.minX, ext.maxY - ext.minY, 1e-6);
      scale = a.scale === undefined ? span / 270 : Number(a.scale);
      if (!(scale > 0)) throw new CommandError("bad_args", '"scale" must be greater than zero.', { argument: "scale" });
      const dl: DisplayList = buildDisplayList(s.doc, s.index.ctx ?? {}, Math.max(1e-4, 0.02 * scale));
      if (under) dl.bbox = ext;
      content = exportSvg(dl, { scale, monochrome, margin, ...bgOpt, ...(under ? { underlay: under } : {}), ...(a.titleBlock === true ? { titleBlock: titleBlockLocal(s.doc) } : {}) });
    }
    return { format: "svg", scale, bytes: bytesOf(content), content };
  },
});

register({
  name: "render",
  summary: "Draw the drawing so it can be looked at: SVG by default, or PNG with as=png (CLI and MCP only).",
  mutates: false,
  args: { type: "object", properties: { as: { enum: ["svg", "png"] }, width: { type: "integer", description: "PNG pixels wide." }, scale: { type: "number" }, layout: { type: "string" }, monochrome: { type: "boolean" }, margin: { type: "number" }, titleBlock: { type: "boolean", description: "Draw the title block (default on for a layout, off for model space)." }, background: { type: "string", description: 'Background color behind the drawing, or "none" for transparent. Default white.' } }, additionalProperties: false },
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
  summary: "PDF plot. Returns base64 in `base64`. Fits to one sheet unless `scale` is given. At the scale and on the paper of the drawing's own page it plots as it stands there. Panel details and flat patterns with a sheet of their own are left out: plot them with `layout`.",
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
      compress: { type: "boolean", description: "Default true. false leaves the page contents as readable text, about ten times as large." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    checkPlotArgs(a);
    const compress = a.compress !== false;
    const titleBlock = a.titleBlock === false ? undefined : titleBlockLocal(s.doc);
    const sheet = paperMm(normalizeSheet(s.doc.sheet));
    const paper = a.paper === undefined ? (PAPER_SIZES.find((p) => Math.min(p.w, p.h) === Math.min(sheet.w, sheet.h) && Math.max(p.w, p.h) === Math.max(sheet.w, sheet.h)) ?? PAPER_SIZES[0]) : PAPER_SIZES.find((p) => p.id === a.paper);
    if (!paper) throw new CommandError("bad_args", `Unknown paper "${String(a.paper)}".`, { argument: "paper" });
    if (a.layout !== undefined) {
      const layout = s.doc.layouts?.find((l) => l.id === a.layout || l.name === a.layout);
      if (!layout) throw new CommandError("not_found", `No layout "${String(a.layout)}".`, { layout: a.layout });
      const dl = layoutDisplayList(s.doc, s.index.ctx ?? {}, layout, 0.05);
      const own = layoutPaper(s.doc, layout);
      const r = plotPaper(dl, own, { paper, landscape: own.w >= own.h, scale: 1, monochrome: a.monochrome === true, title: layout.name, compress, ...(titleBlock ? { titleBlock: layoutTitle(s.doc, layout) } : {}) });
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
    const dl = buildDisplayList(plottedModel(s.doc), s.index.ctx ?? {}, Math.max(1e-4, 0.02 * (fit ? fitScale : scale)));
    let r: ReturnType<typeof plotPdf>;
    try {
      const page = fit ? undefined : ownPage(s.doc, ext, { paper, landscape, scale });
      r = plotPdf(dl, { paper, landscape, fit, scale, ...(page ? { page } : {}), monochrome: a.monochrome === true, title: "drawing", compress, ...(titleBlock ? { titleBlock } : {}) });
    } catch (e) {
      throw new CommandError("bad_args", (e as Error).message);
    }
    // pdfWriter gives one character per byte, so the string is already a binary string for btoa.
    return { format: "pdf", pages: r.pages, scale: r.scale, bytes: r.pdf.length, base64: btoa(r.pdf) };
  },
});

register({
  name: "import.dxf",
  summary:
    "Import a DXF (text in `text`). By default it replaces the drawing (not undoable). With merge: true it adds the DXF's layers (named `<prefix> / <layer>`), blocks and objects to the drawing as one undoable step. `units` and `scale` (model mm per paper mm) apply when the file doesn't state its units. A DXF only names its picture files: the result lists them in `missingPictures`, and `pictures` gives them, as {file name: PNG or JPEG data URL} (on the command line also a file to read).",
  mutates: true,
  args: {
    type: "object",
    properties: { text: { type: "string" }, units: { type: "string" }, scale: { type: "number", exclusiveMinimum: 0 }, merge: { type: "boolean" }, pictures: { type: "object" }, prefix: { type: "string", description: "Layer-name prefix when merging. Default \"DXF\"." } },
    required: ["text"],
    additionalProperties: false,
  },
  run(s, a) {
    if (a.units !== undefined && !["architectural", "engineering", "inches", "feet", "mm", "cm", "m"].includes(String(a.units))) throw new CommandError("bad_args", `Unknown units "${String(a.units)}".`, { argument: "units" });
    if (a.scale !== undefined && !(typeof a.scale === "number" && a.scale > 0)) throw new CommandError("bad_args", '"scale" must be a number above zero.', { argument: "scale" });
    if (a.merge !== undefined && typeof a.merge !== "boolean") throw new CommandError("bad_args", '"merge" must be true or false.', { argument: "merge" });
    if (a.prefix !== undefined && typeof a.prefix !== "string") throw new CommandError("bad_args", '"prefix" must be text.', { argument: "prefix" });
    // Anything added during an in-place symbol edit goes into the definition: never pull a whole DXF in there.
    if (a.merge && editingSymbol(s.doc)) throw new CommandError("bad_args", "Finish the in-place symbol edit before merging a DXF into the drawing.", { argument: "merge" });
    const pictures = Object.entries((a.pictures as Record<string, unknown> | undefined) ?? {});
    for (const [name, image] of pictures) if (!isImage(image)) throw new CommandError("bad_args", `The picture "${name}" is not a PNG or JPEG data URL.`, { argument: "pictures" });
    let r: ReturnType<typeof importDxf>;
    try {
      r = importDxf(String(a.text), { keep: !a.merge, ...(a.units ? { units: a.units as CadDocument["units"] } : {}), ...(a.scale !== undefined ? { scale: a.scale as number } : {}) });
    } catch (e) {
      if (e instanceof DxfFormatError) throw new CommandError("bad_args", e.message);
      throw e;
    }
    const used = pictures.flatMap(([name, image]) => wantedBy(baseName(name), missingPictures(r.doc)).map((f) => [f, image as string]));
    if (used.length) r.doc.pictures = Object.fromEntries(used);
    const missing = missingPictures(r.doc);
    const extra = { ...(missing.length ? { missingPictures: missing } : {}), unitsDetected: r.unitsDetected, ...(r.measurement !== undefined ? { measurement: r.measurement } : {}) };
    if (a.merge) {
      const m = mergeDxfPatch(s.doc, r.doc, a.prefix === undefined ? "DXF" : a.prefix);
      if (m.patch.ops.length) s.commit(m.patch);
      return { imported: r.counts, warnings: r.warnings, merged: { layers: m.layers, symbols: m.symbols, entities: m.entities }, entityCount: s.doc.entities.length, ...extra };
    }
    s.load(r.doc, { dirty: true });
    return { imported: r.counts, warnings: r.warnings, entityCount: r.doc.entities.length, ...extra };
  },
});

const docProps = (s: SessionLike, label: string, before: Record<string, unknown>, after: Record<string, unknown>) => s.commit({ label, ops: [{ op: "docProps", before, after }] });

register({
  name: "doc.sheet",
  summary: "Set the drawing's paper: a size id (letter, a4, ...) and/or landscape. Layouts and PDF export use it.",
  mutates: true,
  args: { type: "object", properties: { paper: { enum: PAPER_SIZES.map((p) => p.id) }, landscape: { type: "boolean" } }, additionalProperties: false },
  run(s, a) {
    if (a.paper === undefined && a.landscape === undefined) throw new CommandError("bad_args", "Give paper, landscape or both.");
    if (a.paper !== undefined && !PAPER_SIZES.some((p) => p.id === a.paper)) throw new CommandError("bad_args", `Unknown paper "${String(a.paper)}".`, { argument: "paper" });
    if (a.landscape !== undefined && typeof a.landscape !== "boolean") throw new CommandError("bad_args", '"landscape" must be true or false.', { argument: "landscape" });
    const before = normalizeSheet(s.doc.sheet);
    const after = { ...before, ...(a.paper !== undefined ? { paperId: String(a.paper) } : {}), ...(a.landscape !== undefined ? { landscape: a.landscape as boolean } : {}) };
    if (JSON.stringify(before) !== JSON.stringify(after)) docProps(s, "Sheet", { sheet: s.doc.sheet }, { sheet: after });
    return { sheet: after, mm: paperMm(after) };
  },
});

register({
  name: "layout.list",
  summary: "Paper-space layouts and their viewports.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => ({ layouts: (s.doc.layouts ?? []).map((l) => ({ id: l.id, name: l.name, viewports: l.viewports.map((v) => ({ id: v.id, x: v.x, y: v.y, w: v.w, h: v.h, cx: v.cx, cy: v.cy, scale: v.scale })) })) }),
});

register({
  name: "layout.add",
  summary: "Add a paper-space layout with one viewport on the drawing, leaving room for the title block. `scale` is model mm per paper mm (default: the active layer's); `center` is the model point at the middle of the viewport (default: the middle of the drawing). Plot it with export.svg / export.pdf / render using `layout`.",
  mutates: true,
  args: { type: "object", properties: { name: { type: "string" }, scale: { type: "number", exclusiveMinimum: 0 }, center: { description: "[x, y], \"x,y\" or {x, y}; mm or unit text." } }, additionalProperties: false },
  run(s, a) {
    if (a.scale !== undefined && !(typeof a.scale === "number" && Number.isFinite(a.scale) && a.scale > 0)) throw new CommandError("bad_args", '"scale" must be a finite number greater than zero.', { argument: "scale" });
    const prev = s.doc.layouts ?? [];
    let name: string;
    if (a.name === undefined) {
      let n = prev.length + 1;
      while (prev.some((x) => x.name === `Layout ${n}`)) n++;
      name = `Layout ${n}`;
    } else name = String(a.name).trim();
    if (!name) throw new CommandError("bad_args", '"name" must not be empty.', { argument: "name" });
    if (prev.some((l) => l.name === name)) throw new CommandError("bad_args", `A layout named "${name}" already exists.`, { name });
    const ext = plotExtent(s);
    const c = a.center !== undefined ? pointArg(a.center, s.doc.units, "center") : ext ? { x: (ext.minX + ext.maxX) / 2, y: (ext.minY + ext.maxY) / 2 } : { x: 0, y: 0 };
    const paper = paperMm(normalizeSheet(s.doc.sheet));
    const margin = 10;
    const bottom = 36;
    const vp = { id: newId("vp"), x: margin, y: bottom, w: Math.max(40, paper.w - 2 * margin), h: Math.max(40, paper.h - bottom - margin), cx: c.x, cy: c.y, scale: a.scale === undefined ? activeScale(s.doc) : (a.scale as number) };
    const layout = { id: newId("layout"), name, viewports: [vp] };
    docProps(s, "New Layout", { layouts: s.doc.layouts }, { layouts: [...prev, layout] });
    return { layout: layout.id, name, viewport: vp };
  },
});

register({
  name: "layout.delete",
  summary: "Delete a layout (id or name).",
  mutates: true,
  args: { type: "object", properties: { layout: { type: "string" } }, required: ["layout"], additionalProperties: false },
  run(s, a) {
    const prev = s.doc.layouts ?? [];
    const l = prev.find((x) => x.id === a.layout || x.name === a.layout);
    if (!l) throw new CommandError("not_found", `No layout "${String(a.layout)}".`, { layout: a.layout });
    const next = prev.filter((x) => x !== l);
    docProps(s, "Delete Layout", { layouts: s.doc.layouts }, { layouts: next.length ? next : undefined });
    return { removed: l.id };
  },
});

// ---------------------------------------------------------------- viewports

import type { Layout, PaperViewport } from "../../kernel/types";
import { withLayerOverride } from "../../kernel/viewportLayers";

function layoutRef(s: SessionLike, ref: unknown): Layout {
  const l = (s.doc.layouts ?? []).find((x) => x.id === ref || x.name === ref);
  if (!l) throw new CommandError("not_found", `No layout "${String(ref)}". Try layout.list.`, { layout: ref });
  return l;
}

function num(v: unknown, name: string, positive = false): number {
  if (typeof v !== "number" || !Number.isFinite(v) || (positive && !(v > 0))) throw new CommandError("bad_args", `"${name}" must be a finite number${positive ? " greater than zero" : ""}.`, { argument: name });
  return v;
}

function viewportFields(s: SessionLike, a: Record<string, unknown>): Partial<PaperViewport> {
  const out: Partial<PaperViewport> = {};
  for (const k of ["x", "y"] as const) if (a[k] !== undefined) out[k] = num(a[k], k);
  for (const k of ["w", "h", "scale"] as const) if (a[k] !== undefined) out[k] = num(a[k], k, true);
  if (a.center !== undefined) {
    const c = pointArg(a.center, s.doc.units, "center");
    out.cx = c.x;
    out.cy = c.y;
  }
  if (a.locked !== undefined) {
    if (typeof a.locked !== "boolean") throw new CommandError("bad_args", '"locked" must be true or false.', { argument: "locked" });
    out.locked = a.locked;
  }
  return out;
}

const VP_PROPS = {
  x: { type: "number", description: "Left edge on the sheet, paper mm." },
  y: { type: "number", description: "Bottom edge on the sheet, paper mm." },
  w: { type: "number", description: "Width, paper mm." },
  h: { type: "number", description: "Height, paper mm." },
  center: { description: "Model point at the middle of the window: [x, y], \"x,y\" or {x, y}." },
  scale: { type: "number", description: "Model mm per paper mm." },
  locked: { type: "boolean" },
};

function saveLayout(s: SessionLike, label: string, layout: Layout, viewports: PaperViewport[]) {
  const prev = s.doc.layouts ?? [];
  docProps(s, label, { layouts: s.doc.layouts }, { layouts: prev.map((l) => (l === layout ? { ...l, viewports } : l)) });
}

register({
  name: "viewport.list",
  summary: "Viewports of one layout (id or name).",
  mutates: false,
  args: { type: "object", properties: { layout: { type: "string" } }, required: ["layout"], additionalProperties: false },
  run: (s, a) => ({ viewports: layoutRef(s, a.layout).viewports }),
});

register({
  name: "viewport.add",
  summary: "Add a viewport (a window on the model) to a layout. Sizes are paper mm; `scale` is model mm per paper mm.",
  mutates: true,
  args: { type: "object", properties: { layout: { type: "string" }, ...VP_PROPS }, required: ["layout", "x", "y", "w", "h", "center", "scale"], additionalProperties: false },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const f = viewportFields(s, a);
    const vp = { id: newId("vp"), x: f.x!, y: f.y!, w: f.w!, h: f.h!, cx: f.cx!, cy: f.cy!, scale: f.scale!, ...(f.locked ? { locked: true } : {}) } as PaperViewport;
    saveLayout(s, "Add Viewport", l, [...l.viewports, vp]);
    return { viewport: vp };
  },
});

register({
  name: "viewport.set",
  summary: "Change a viewport's position, size, model center, scale or lock. A locked viewport must be unlocked in the same call to move or resize it.",
  mutates: true,
  args: { type: "object", properties: { layout: { type: "string" }, viewport: { type: "string" }, ...VP_PROPS }, required: ["layout", "viewport"], additionalProperties: false },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const vp = l.viewports.find((v) => v.id === a.viewport);
    if (!vp) throw new CommandError("not_found", `No viewport "${String(a.viewport)}" in layout "${l.name}".`, { viewport: a.viewport });
    const f = viewportFields(s, a);
    if (!Object.keys(f).length) throw new CommandError("bad_args", "Give at least one property to change.");
    if (vp.locked && f.locked !== false && ["x", "y", "w", "h"].some((k) => k in f)) throw new CommandError("locked", `Viewport "${vp.id}" is locked.`, { viewport: vp.id });
    const next = { ...vp, ...f } as PaperViewport;
    if (!next.locked) delete next.locked;
    saveLayout(s, "Edit Viewport", l, l.viewports.map((v) => (v === vp ? next : v)));
    return { viewport: next };
  },
});

register({
  name: "viewport.delete",
  summary: "Remove a viewport from a layout.",
  mutates: true,
  args: { type: "object", properties: { layout: { type: "string" }, viewport: { type: "string" } }, required: ["layout", "viewport"], additionalProperties: false },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const vp = l.viewports.find((v) => v.id === a.viewport);
    if (!vp) throw new CommandError("not_found", `No viewport "${String(a.viewport)}" in layout "${l.name}".`, { viewport: a.viewport });
    if (vp.locked) throw new CommandError("locked", `Viewport "${vp.id}" is locked.`, { viewport: vp.id });
    if (l.viewports.length < 2) throw new CommandError("bad_args", "The last viewport in a layout cannot be deleted. Delete the layout instead.", { layout: l.id });
    saveLayout(s, "Delete Viewport", l, l.viewports.filter((v) => v !== vp));
    return { removed: vp.id };
  },
});

register({
  name: "viewport.layer",
  summary:
    "Override a layer in one layout viewport: `frozen` hides it there only, `color` (e.g. \"#cc0000\") recolours the layer there only (objects with their own colour keep it). Respected by render, plot and exports. `reset: true` removes the override. With no layer, lists the viewport's overrides.",
  mutates: true,
  args: {
    type: "object",
    properties: { layout: { type: "string" }, viewport: { type: "string" }, layer: { type: "string", description: "Layer id or name." }, frozen: { type: "boolean" }, color: { type: "string" }, reset: { type: "boolean" } },
    required: ["layout", "viewport"],
    additionalProperties: false,
  },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const vp = l.viewports.find((v) => v.id === a.viewport);
    if (!vp) throw new CommandError("not_found", `No viewport "${String(a.viewport)}" in layout "${l.name}".`, { viewport: a.viewport });
    if (a.layer === undefined) return { overrides: vp.layerOverrides ?? {} };
    const layer = s.doc.layers.find((x) => x.id === a.layer || x.name === a.layer);
    if (!layer) throw new CommandError("not_found", `No layer "${String(a.layer)}".`, { layer: a.layer });
    if (a.frozen !== undefined && typeof a.frozen !== "boolean") throw new CommandError("bad_args", '"frozen" must be true or false.', { argument: "frozen" });
    if (a.color !== undefined && (typeof a.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(a.color))) throw new CommandError("bad_args", '"color" must be a hex colour like "#cc0000".', { argument: "color" });
    if (a.reset !== true && a.frozen === undefined && a.color === undefined) throw new CommandError("bad_args", 'Give "frozen", "color" or "reset".');
    const prev = vp.layerOverrides?.[layer.id];
    const next = a.reset === true ? undefined : { ...(a.frozen === undefined ? (prev?.frozen ? { frozen: true } : {}) : a.frozen ? { frozen: true } : {}), ...((a.color ?? prev?.color) ? { color: (a.color as string | undefined) ?? prev?.color } : {}) };
    const overrides = withLayerOverride(vp, layer.id, next);
    // Nothing to change (e.g. a reset where there is no override): succeed without an undo step.
    if (JSON.stringify(vp.layerOverrides ?? {}) === JSON.stringify(overrides ?? {})) return { viewport: vp.id, layer: layer.id, override: overrides?.[layer.id] ?? null };
    const out = { ...vp };
    if (overrides) out.layerOverrides = overrides;
    else delete out.layerOverrides;
    saveLayout(s, "Viewport Layer", l, l.viewports.map((v) => (v === vp ? out : v)));
    return { viewport: vp.id, layer: layer.id, override: overrides?.[layer.id] ?? null };
  },
});
