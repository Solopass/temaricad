// Whole-drawing commands: undo history and file formats. Export commands return
// their file as `content` (text) so any front end can write it where it likes.
import { noteColor } from "../../kernel/aiNotes";
import { placedNotes } from "../../state/aiNotes";
import { baseName } from "../../kernel/picture";
import { isImage, underlayBox } from "../../kernel/underlay";
import { missingPictures, wantedBy } from "../../io/pictureFiles";
import { DxfFormatError, exportDxf, importDxf } from "../../io/dxfCodec";
import { mergeDxfPatch } from "../../state/dxfMerge";
import { editingSymbol } from "../../state/symbolEditOps";
import { layoutDisplayList } from "../../io/layoutPlot";
import { PAPER_SIZES, buildDisplayList, type DisplayList } from "../../io/plot";
import { plotSheets, plotPdf } from "../../io/pdfPlotter";
import { exportSvg } from "../../io/svgExporter";
import { entityBBox, unionBox } from "../../kernel/prims";
import type { BBox, CadDocument } from "../../kernel/types";
import { besidePage, layoutPaper, activeScale, ownPage, plottedModel, normalizeSheet, paperMm } from "../../state/sheetModel";
import { newId } from "../session";
import { assertLayerWritable, layerByRef, pointArg } from "../registry";
import { withScaleLines } from "../../state/scaleLines";
import { layoutTitle, sheetList, sheetNumber, sheetRoom, sheetTitle, titleBlockLocal } from "../../state/titleBlock";
import { drawingSet } from "../../state/drawingSet";
import { boxOf, indexRows, sheetRefs } from "../../state/sheetIndex";
import { addPatch } from "../../state/ops";
import { tableShapes } from "../../state/tables";
import { readTable } from "../../kernel/table";
import { reading } from "./solids";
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
      notes: { type: "boolean", description: "Show the notes for the AI (note.list) with their numbers. Default false. Model space only." },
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
      const notes = a.notes === true ? placedNotes(s.doc, s.index.ctx).map(({ note, box }) => ({ no: note.no, box, color: noteColor(note) })) : [];
      const ext = [...(under ? [under.box] : []), ...notes.map((n) => n.box)].reduce<BBox | null>((all, b) => (all ? unionBox(all, b) : b), drawn);
      if (!ext) throw new CommandError("no_result", "The drawing has nothing visible to export.");
      const span = Math.max(ext.maxX - ext.minX, ext.maxY - ext.minY, 1e-6);
      scale = a.scale === undefined ? span / 270 : Number(a.scale);
      if (!(scale > 0)) throw new CommandError("bad_args", '"scale" must be greater than zero.', { argument: "scale" });
      const dl: DisplayList = buildDisplayList(withScaleLines(s.doc, { scale, fit: a.scale === undefined }), s.index.ctx ?? {}, Math.max(1e-4, 0.02 * scale));
      if (under || notes.length) dl.bbox = ext;
      content = exportSvg(dl, { scale, monochrome, margin, ...bgOpt, ...(under ? { underlay: under } : {}), ...(notes.length ? { notes } : {}), ...(a.titleBlock === true ? { titleBlock: titleBlockLocal(s.doc, null, true, { scale, fit: a.scale === undefined }) } : {}) });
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
  summary: "PDF plot. Returns base64 in `base64`. Fits to one sheet unless `scale` is given; the title block then says Not to scale. At the scale and on the paper of the drawing's own page it plots as it stands there. Panel details and flat patterns with a sheet of their own are left out: plot them with `layout`.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      paper: { enum: PAPER_SIZES.map((p) => p.id), description: "Default: the drawing's sheet paper." },
      landscape: { type: "boolean" },
      scale: { type: "number", exclusiveMinimum: 0 },
      monochrome: { type: "boolean" },
      layout: { type: "string", description: "Layout id or name (paper space): one page the size of the sheet." },
      all: { type: "boolean", description: "Every layout, a page each in their order: the whole set in one file." },
      titleBlock: { type: "boolean", description: "Draw the title block in the corner (default true, like the app)." },
      compress: { type: "boolean", description: "Default true. false leaves the page contents as readable text, about ten times as large." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    checkPlotArgs(a);
    const compress = a.compress !== false;
    const titleBlock = a.titleBlock !== false;
    const sheet = paperMm(normalizeSheet(s.doc.sheet));
    const paper = a.paper === undefined ? (PAPER_SIZES.find((p) => Math.min(p.w, p.h) === Math.min(sheet.w, sheet.h) && Math.max(p.w, p.h) === Math.max(sheet.w, sheet.h)) ?? PAPER_SIZES[0]) : PAPER_SIZES.find((p) => p.id === a.paper);
    if (!paper) throw new CommandError("bad_args", `Unknown paper "${String(a.paper)}".`, { argument: "paper" });
    if (a.all === true && a.layout !== undefined) throw new CommandError("bad_args", "Give layout or all, not both.", { argument: "all" });
    if (a.layout !== undefined || a.all === true) {
      if (a.all === true && !s.doc.layouts?.length) throw new CommandError("no_result", "The drawing has no layouts. Make them with layout.add.");
      const layout = a.all === true ? null : layoutRef(s, a.layout);
      const sheets = layout ? [{ dl: layoutDisplayList(s.doc, s.index.ctx ?? {}, layout, 0.05), paper: layoutPaper(s.doc, layout), titleBlock: titleBlock ? layoutTitle(s.doc, layout) : undefined }] : drawingSet(s.doc, s.index.ctx ?? {}, titleBlock);
      const r = plotSheets(sheets, { paper, landscape: true, scale: 1, monochrome: a.monochrome === true, title: layout?.name ?? (s.doc.titleBlock?.project || s.doc.titleBlock?.title || "Drawing set"), compress });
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
    const dl = buildDisplayList(withScaleLines(plottedModel(s.doc), { scale: fit ? fitScale : scale, fit }), s.index.ctx ?? {}, Math.max(1e-4, 0.02 * (fit ? fitScale : scale)));
    let r: ReturnType<typeof plotPdf>;
    try {
      const page = fit ? undefined : ownPage(s.doc, ext, { paper, landscape, scale });
      r = plotPdf(dl, { paper, landscape, fit, scale, ...(page ? { page } : {}), monochrome: a.monochrome === true, title: "drawing", compress, ...(titleBlock ? { titleBlock: titleBlockLocal(s.doc, null, !page, { scale: fit ? fitScale : scale, fit }) } : {}) });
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
  run: (s) => ({ layouts: (s.doc.layouts ?? []).map((l) => ({ id: l.id, name: l.name, title: sheetTitle(s.doc, l), number: sheetNumber(s.doc, l), ...(l.notes ? { notes: l.notes.length } : {}), viewports: l.viewports.map((v) => ({ id: v.id, x: v.x, y: v.y, w: v.w, h: v.h, cx: v.cx, cy: v.cy, scale: v.scale })) })) }),
});

const NAMING = {
  title: { type: "string", description: "What the sheet shows, for its title block and the sheet index. Default: its name." },
  number: { type: "string", description: "Its sheet number. Default: counted on from the title block's." },
};
const SHOW = { type: "array", minItems: 1, items: { type: "string" }, description: "Group ids or ids of what to show, instead of center: the window goes to their middle and takes the scale of their layer. A panel layout brings its table." };

/** The box and the layer scale of what a window should show. */
function shown(s: SessionLike, ids: unknown): { box: BBox; scale: number } | undefined {
  if (ids === undefined) return undefined;
  const list = (ids as unknown[]).map(String);
  const missing = list.find((id) => !s.doc.entities.some((e) => e.id === id || e.groups?.includes(id)));
  if (missing !== undefined) throw new CommandError("not_found", `No group or object "${missing}".`, { argument: "show" });
  const box = boxOf(s.doc, s.index.ctx, list);
  if (!box) throw new CommandError("no_result", "There is nothing there to show.", { argument: "show" });
  const first = s.doc.entities.find((e) => e.id === list[0] || e.groups?.includes(list[0]))!;
  return { box, scale: s.doc.layers.find((l) => l.id === first.layerId)?.scale || 1 };
}
/** Said when the window is too small for what it should show. */
const tooSmall = (v: PaperViewport, b: BBox | undefined) => {
  if (!b) return {};
  const [w, h] = [(b.maxX - b.minX) / v.scale, (b.maxY - b.minY) / v.scale];
  return w <= v.w + 0.01 && h <= v.h + 0.01 ? {} : { warnings: [`It takes ${w.toFixed(0)} x ${h.toFixed(0)} mm on paper, but the window is ${v.w.toFixed(0)} x ${v.h.toFixed(0)} mm. Use a smaller scale, larger paper or a larger window.`] };
};
const naming = (a: Record<string, unknown>) => Object.fromEntries((["title", "number"] as const).flatMap((k) => (typeof a[k] === "string" && (a[k] as string).trim() ? [[k, (a[k] as string).trim()]] : [])));

const ONLY = { type: "array", minItems: 1, items: { type: "string" }, description: "Layer ids or names: this window shows these and hides all others, so that one drawing serves several sheets. Layers made later show again until you say it again." };

/** The window with every other layer hidden in it. Colours a layer has there stay. */
function withOnly(s: SessionLike, vp: PaperViewport, only: unknown): PaperViewport {
  if (only === undefined) return vp;
  const keep = new Set((only as unknown[]).map((ref) => {
    const layer = s.doc.layers.find((x) => x.id === ref) ?? s.doc.layers.find((x) => x.name === ref);
    if (!layer) throw new CommandError("not_found", `No layer "${String(ref)}".`, { layer: ref });
    return layer.id;
  }));
  const { layerOverrides, ...out } = vp;
  const next = Object.fromEntries(
    s.doc.layers.flatMap(({ id }) => {
      const color = layerOverrides?.[id]?.color;
      return color || !keep.has(id) ? [[id, { ...(keep.has(id) ? {} : { frozen: true }), ...(color ? { color } : {}) }]] : [];
    }),
  );
  return { ...out, ...(Object.keys(next).length ? { layerOverrides: next } : {}) };
}

/** The window that is meant: the only one of the sheet when none is named. */
function viewportRef(l: Layout, id: unknown): PaperViewport {
  if (id === undefined && l.viewports.length === 1) return l.viewports[0];
  if (id === undefined) throw new CommandError("bad_args", `Layout "${l.name}" has ${l.viewports.length} viewports. Give "viewport": ${l.viewports.map((v) => v.id).join(", ")}.`, { argument: "viewport" });
  const vp = l.viewports.find((v) => v.id === id);
  if (!vp) throw new CommandError("not_found", `No viewport "${String(id)}" in layout "${l.name}".`, { viewport: id });
  return vp;
}

register({
  name: "layout.add",
  summary: "Add a paper-space layout with one viewport on the drawing, leaving room for the title block. `scale` is model mm per paper mm (default: the active layer's); `center` is the model point at the middle of the viewport (default: the middle of the drawing), or `show` names what it should show. Plot it with export.svg / export.pdf / render using `layout`.",
  mutates: true,
  args: { type: "object", properties: { name: { type: "string" }, ...NAMING, show: SHOW, scale: { type: "number", exclusiveMinimum: 0 }, center: { description: "[x, y], \"x,y\" or {x, y}; mm or unit text." }, only: ONLY }, additionalProperties: false },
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
    const show = shown(s, a.show);
    const ext = show?.box ?? plotExtent(s);
    const c = a.center !== undefined ? pointArg(a.center, s.doc.units, "center") : ext ? { x: (ext.minX + ext.maxX) / 2, y: (ext.minY + ext.maxY) / 2 } : { x: 0, y: 0 };
    const paper = paperMm(normalizeSheet(s.doc.sheet));
    const vp = withOnly(s, { id: newId("vp"), ...sheetRoom(s.doc, paper), cx: c.x, cy: c.y, scale: a.scale === undefined ? (show?.scale ?? activeScale(s.doc)) : (a.scale as number) }, a.only);
    const layout = { id: newId("layout"), name, ...naming(a), viewports: [vp] };
    docProps(s, "New Layout", { layouts: s.doc.layouts }, { layouts: [...prev, layout] });
    return { layout: layout.id, name, number: sheetNumber(s.doc, layout), viewport: vp, ...tooSmall(vp, show?.box) };
  },
});

register({
  name: "layout.set",
  summary: "Change a layout: its name, its title and number in the title block (an empty text takes them off), or its place among the sheets.",
  mutates: true,
  args: { type: "object", properties: { layout: { type: "string", description: "Layout id or name." }, name: { type: "string" }, ...NAMING, place: { type: "integer", minimum: 1, description: "1 makes it the first sheet." } }, required: ["layout"], additionalProperties: false },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const prev = s.doc.layouts ?? [];
    const next: Layout = { ...l };
    if (a.name !== undefined) {
      next.name = String(a.name).trim();
      if (!next.name) throw new CommandError("bad_args", '"name" must not be empty.', { argument: "name" });
      if (prev.some((x) => x !== l && x.name === next.name)) throw new CommandError("bad_args", `A layout named "${next.name}" already exists.`, { name: next.name });
    }
    for (const k of ["title", "number"] as const) {
      if (a[k] === undefined) continue;
      delete next[k];
      Object.assign(next, naming({ [k]: a[k] }));
    }
    const rest = prev.filter((x) => x !== l);
    const at = a.place === undefined ? prev.indexOf(l) : Math.min((a.place as number) - 1, rest.length);
    const layouts = [...rest.slice(0, at), next, ...rest.slice(at)];
    if (JSON.stringify(layouts) !== JSON.stringify(prev)) docProps(s, "Change Layout", { layouts: s.doc.layouts }, { layouts });
    return { layout: l.id, name: next.name, title: sheetTitle(s.doc, next), number: sheetNumber(s.doc, next) };
  },
});

register({
  name: "sheets.index",
  summary: "The sheet index of the set: a table with the number and title of every layout, for the cover sheet. at: its top left corner. Bring it up to date with sheets.update.",
  mutates: true,
  args: {
    type: "object",
    properties: { at: { description: "[x, y], \"x,y\" or {x, y}." }, widths: { type: "array", items: { type: "number" }, description: "Widths of the two columns, paper mm. Default 28 and 110." }, height: { type: "number", exclusiveMinimum: 0, description: "Text height, paper mm. Default 3." }, title: { type: "string", description: "Default \"Sheet index\"." }, group: { type: "string" }, layer: { type: "string" } },
    required: ["at"],
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    if (s.doc.entities.some((e) => e.groups?.includes(group))) throw new CommandError("bad_args", `A group with id "${group}" already exists.`, { id: group });
    const rows = indexRows(s.doc);
    const spec = reading("sheets.index", () => readTable({ rows, header: true, lines: "grid", widths: a.widths ?? [28, 110], height: a.height ?? 3, title: a.title ?? "SHEET INDEX", sheets: true }));
    const shapes = tableShapes(spec, pointArg(a.at, s.doc.units, "at"), { newId, layerId: layer.id, k: layer.scale || 1, groups: [group] });
    s.commit(addPatch(s.doc, "Sheet Index", shapes));
    return { group, sheets: rows.length - 1 };
  },
});

register({
  name: "sheets.update",
  summary: "Bring the set up to date after sheets were added, renamed or moved: the rows of the sheet index, and the sheet numbers under the letters that point from a panel layout to its details.",
  mutates: true,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const r = sheetRefs(s.doc, s.index.ctx, newId);
    if (r) s.commit(r.patch);
    return { sheets: sheetList(s.doc).map(({ number, title }) => ({ number, title })), indexes: r?.indexes ?? 0, layouts: r?.layouts ?? 0 };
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
  summary: "Add a viewport (a window on the model) to a layout. Sizes are paper mm; `scale` is model mm per paper mm. With `show` the center, scale and size are worked out.",
  mutates: true,
  args: { type: "object", properties: { layout: { type: "string" }, show: SHOW, ...VP_PROPS, only: ONLY }, required: ["layout", "x", "y"], additionalProperties: false },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const show = shown(s, a.show);
    const need = show ? [] : (["w", "h", "center", "scale"] as const).filter((k) => a[k] === undefined);
    if (need.length) throw new CommandError("bad_args", `Give ${need.join(", ")}, or show.`, { argument: need[0] });
    const own = viewportFields(s, a);
    const scale = own.scale ?? show!.scale;
    const b = show?.box;
    // A little larger, so that the lines at its edges show whole.
    const f = { ...(b ? { w: (b.maxX - b.minX) / scale + 2, h: (b.maxY - b.minY) / scale + 2, cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 } : {}), ...own };
    const vp = withOnly(s, { id: newId("vp"), x: f.x!, y: f.y!, w: f.w!, h: f.h!, cx: f.cx!, cy: f.cy!, scale, ...(f.locked ? { locked: true } : {}) } as PaperViewport, a.only);
    saveLayout(s, "Add Viewport", l, [...l.viewports, vp]);
    return { viewport: vp, ...tooSmall(vp, b) };
  },
});

register({
  name: "viewport.set",
  summary: "Change a viewport's position, size, model center, scale or lock, or which layers it shows (only). A locked viewport must be unlocked in the same call to move or resize it.",
  mutates: true,
  args: { type: "object", properties: { layout: { type: "string" }, viewport: { type: "string", description: "Viewport id (viewport.list). Not needed when the sheet has only one." }, ...VP_PROPS, only: ONLY }, required: ["layout"], additionalProperties: false },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const vp = viewportRef(l, a.viewport);
    const f = viewportFields(s, a);
    if (!Object.keys(f).length && a.only === undefined) throw new CommandError("bad_args", "Give at least one property to change.");
    if (vp.locked && f.locked !== false && ["x", "y", "w", "h"].some((k) => k in f)) throw new CommandError("locked", `Viewport "${vp.id}" is locked.`, { viewport: vp.id });
    const next = withOnly(s, { ...vp, ...f } as PaperViewport, a.only);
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
    properties: { layout: { type: "string" }, viewport: { type: "string", description: "Viewport id (viewport.list). Not needed when the sheet has only one." }, layer: { type: "string", description: "Layer id or name." }, frozen: { type: "boolean" }, color: { type: "string" }, reset: { type: "boolean" } },
    required: ["layout"],
    additionalProperties: false,
  },
  run(s, a) {
    const l = layoutRef(s, a.layout);
    const vp = viewportRef(l, a.viewport);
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
