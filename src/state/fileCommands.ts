// File menu commands: New, Open, Save, Save As, DXF import/export, plotting.
import { useDocumentStore, newDocument, NEVER_SAVED } from "./useDocumentStore";
import { UNDO_LIMIT } from "../api/session";
import { FILE_EXT, parseDocument, serializeDocument } from "../io/nativeJson";
import { decodeDxf, exportDxf, importDxf, type DxfImportResult } from "../io/dxfCodec";
import { askDxfUnits } from "./dialogs";
import { mergeDxfPatch } from "./dxfMerge";
import { editingSymbol } from "./symbolEditOps";
import { buildDisplayList } from "../io/plot";
import { cuttingFiles, fileSafe } from "../io/cutFiles";
import { writeXlsx } from "../io/xlsx";
import { layoutPanels } from "../kernel/panels";
import { panelWorkbook } from "../kernel/panelList";
import { fixingFor } from "./panelViews";
import { selectedPanels } from "./panels";
import { exportSvg, type PlotStyle } from "../io/svgExporter";
import { layoutDisplayList } from "../io/layoutPlot";
import { plotPaper, plotSheets, plotPdf, sheetLayout, type PdfOptions } from "../io/pdfPlotter";
import { entityBBox, unionBox } from "../kernel/prims";
import { dimStyleOf } from "../kernel/dimensions";
import { picturesRead, CLASSIC, drawEntities, drawPaperSpace } from "../canvas/render";
import { activeLayout } from "./layouts";
import { missingPictures } from "../io/pictureFiles";
import { missingNote, withPictures } from "./pictureLoad";
import { besidePage, layoutPaper, ownPage, plottedModel, sheetBounds } from "./sheetModel";
import { drawingSet } from "./drawingSet";
import { withScaleLines } from "./scaleLines";
import { type PlottedAt, layoutTitle, titleBlockLocal } from "./titleBlock";
import { pdfBytes } from "../io/pdfWriter";
import { isTauri, openFile, saveFile, type OpenedFile } from "../io/platform";
import { clearRecovery } from "../io/recovery";
import { host } from "../api/host";
import type { Layout } from "../kernel/types";
import { postNotice } from "./notices";
import { storeRecent } from "./recentFiles";
import { templateById } from "./templates";

const store = () => useDocumentStore.getState();
const DRAWING = { name: "TemariCad Drawing", extensions: [FILE_EXT] };
const DXF = { name: "DXF (AutoCAD R12)", extensions: ["dxf"] };

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

/** Browser: the open drawing's own file handle (null for new, imported or restored drawings). */
let docHandle: { handle: unknown; seq: number } | null = null;
/** The handle, only while the drawing it was opened for is still the one loaded. */
const currentHandle = () => (docHandle && docHandle.seq === store().loadSeq ? docHandle.handle : null);
export const forgetFileHandle = () => {
  docHandle = null;
};

/** OK to throw away the current drawing? */
export async function confirmDiscard(action = "continue"): Promise<boolean> {
  if (!store().isDirty()) return true;
  return host().confirm(`"${store().fileName}" has unsaved changes. Discard them and ${action}?`);
}

/**
 * confirmDiscard for commands that load right after it: when another drawing was loaded or the drawing
 * was edited (in the app or by tcad --live) while the prompt was open, the answer was about another state, so ask again.
 */
async function confirmDiscardCurrent(action: string): Promise<boolean> {
  for (;;) {
    const seq = store().loadSeq;
    const ver = store().version;
    if (!(await confirmDiscard(action))) return false;
    if (store().loadSeq === seq && store().version === ver) return true;
  }
}

export async function newDrawing() {
  if (!(await confirmDiscardCurrent("start a new drawing"))) return;
  store().load(newDocument());
  docHandle = null;
  void clearRecovery();
}

/** Replace the drawing with a template. False when the user keeps the current one. */
export async function startFromTemplate(id: string): Promise<boolean> {
  const t = templateById(id);
  if (!t) return false;
  if (!(await confirmDiscardCurrent("start a new drawing"))) return false;
  store().load(t.create(), { name: t.fileName });
  docHandle = null;
  void clearRecovery();
  postNotice(`Started “${t.label}”.`);
  return true;
}

function rememberOpenFile(name: string, text: string) {
  storeRecent({ name, savedAt: new Date().toISOString(), text });
}

/** Open a drawing kept in the recent list. False when the user keeps the current one. */
export async function reopenRecent(name: string, text: string): Promise<boolean> {
  if (!(await confirmDiscardCurrent("open another drawing"))) return false;
  try {
    const r = parseDocument(text);
    store().load(r.doc, { name });
    docHandle = null;
    void clearRecovery();
    rememberOpenFile(name, text);
    if (r.warnings.length) postNotice(r.warnings.join(" "), "error");
    return true;
  } catch (e) {
    postNotice((e as Error).message, "error");
    return false;
  }
}

/**
 * Parse a DXF for the UI. A file that doesn't state its units asks first (units and drawing scale), then reads again with the answer.
 * Null when the user cancels.
 */
async function readDxf(name: string, text: string, keep: boolean): Promise<DxfImportResult | null> {
  const r = importDxf(text, { keep });
  if (r.unitsDetected) return r;
  const choice = await askDxfUnits(name, r.measurement === 0 ? "inches" : "mm");
  return choice ? importDxf(text, { ...choice, keep }) : null;
}

/** File > Import DXF into Drawing…: add a DXF's layers, blocks and objects to the open drawing, as one undo step. */
export async function importDxfIntoDrawing() {
  // Anything added during an in-place symbol edit goes into the definition: never pull a whole DXF in there.
  const editRefusal = "Finish the in-place symbol edit before importing a DXF into the drawing.";
  if (editingSymbol(store().doc)) {
    postNotice(editRefusal, "error");
    return;
  }
  try {
    const seq = store().loadSeq;
    const f = await openFile([DXF, { name: "All files", extensions: ["*"] }]);
    if (!f) return;
    const r = await readDxf(f.name, decodeDxf(f.bytes), false);
    if (!r) return;
    r.doc = await withPictures(r.doc, f.path);
    // Another drawing was opened while the file picker or unit prompt was up: do not merge into it.
    if (store().loadSeq !== seq) return;
    if (editingSymbol(store().doc)) {
      postNotice(editRefusal, "error");
      return;
    }
    const m = mergeDxfPatch(store().doc, r.doc, stem(f.name));
    if (!m.entities && !m.symbols) {
      postNotice(`Nothing to import from ${f.name}.${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}`, "error");
      return;
    }
    store().commit(m.patch);
    store().setSelection(m.patch.ops.flatMap((o) => (o.op === "add" ? [o.entity.id] : [])));
    host().emit("fit");
    const note = missingNote(missingPictures(r.doc));
    if (note) r.warnings.push(note);
    const warn = r.warnings.length ? ` ${r.warnings.join(" ")}` : "";
    postNotice(`Imported ${m.entities} object(s), ${m.layers} layer(s) and ${m.symbols} block(s) from ${f.name}.${warn}`, r.warnings.length ? "error" : "info");
  } catch (e) {
    postNotice((e as Error).message, "error");
  }
}

/** Load a .tcad file, once it has been read without errors and `ok` agrees. */
export async function loadDrawing(f: OpenedFile, ok: () => Promise<boolean>): Promise<boolean> {
  const text = new TextDecoder("utf-8").decode(f.bytes);
  const r = parseDocument(text);
  if (!(await ok())) return false;
  store().load(r.doc, { name: f.name, path: f.path });
  docHandle = f.handle ? { handle: f.handle, seq: store().loadSeq } : null;
  rememberOpenFile(f.name, text);
  if (r.warnings.length) postNotice(r.warnings.join(" "), "error");
  void clearRecovery();
  return true;
}

export async function openDrawing() {
  if (!(await confirmDiscard("open another drawing"))) return;
  let seq = store().loadSeq;
  let ver = store().version;
  // The picker and the DXF units dialog are async: edits made meanwhile (in the app or by tcad --live) need their own say,
  // and so do edits made while that second question is up.
  const stillOk = async () => {
    while (store().loadSeq !== seq || store().version !== ver) {
      seq = store().loadSeq;
      ver = store().version;
      if (!(await confirmDiscard("open another drawing"))) return false;
    }
    return true;
  };
  try {
    const f = await openFile([DRAWING, DXF, { name: "All files", extensions: ["*"] }]);
    if (!f) return;
    if (/\.dxf$/i.test(f.name)) {
      const r = await readDxf(f.name, decodeDxf(f.bytes), true);
      if (!r) return;
      r.doc = await withPictures(r.doc, f.path);
      if (!(await stillOk())) return;
      // An imported DXF is a new, unsaved drawing.
      store().load(r.doc, { name: `${stem(f.name)}.${FILE_EXT}`, path: null, dirty: true });
      docHandle = null;
      const n = r.doc.entities.length;
      const note = missingNote(missingPictures(r.doc));
      if (note) r.warnings.push(note);
      const warn = r.warnings.length ? ` ${r.warnings.join(" ")}` : "";
      postNotice(`Imported ${n} object(s) and ${r.doc.symbols.length} block(s) from ${f.name}.${warn}`, r.warnings.length ? "error" : "info");
    } else {
      await loadDrawing(f, stillOk);
      return;
    }
    void clearRecovery();
  } catch (e) {
    postNotice((e as Error).message, "error");
  }
}

async function writeDrawing(ask: boolean) {
  const s = store();
  const name = /\.tcad$/i.test(s.fileName) ? s.fileName : `${stem(s.fileName)}.${FILE_EXT}`;
  const savedTop = s.undoStack.at(-1) ?? null;
  const startVersion = s.version;
  const savedDoc = s.doc;
  const seq = s.loadSeq;
  const text = serializeDocument(savedDoc);
  const r = await saveFile({ suggestedName: name, filters: [DRAWING], data: text, path: s.filePath, handle: currentHandle(), ask });
  if (!r) return false;
  rememberOpenFile(r.name, text);
  // Another drawing was loaded while the picker was open: the file was written, but it is not that drawing's file.
  if (store().loadSeq !== seq) return true;
  if (r.handle) docHandle = { handle: r.handle, seq };
  // Saved with an empty undo stack: that state is "undo everything". Over UNDO_LIMIT changes made while the
  // picker was open can push the first of them off the stack, and then undoing everything no longer gets back there.
  const evicted = savedTop === null && store().version - startVersion > UNDO_LIMIT;
  store().markSaved({ name: r.name, path: r.path ?? s.filePath }, evicted ? NEVER_SAVED : savedTop);
  // Edits made while the picker was open stay dirty and keep their recovery copy.
  if (store().doc === savedDoc) void clearRecovery();
  return true;
}

/** Run a file command; report a failure instead of dropping the rejection. */
async function reported<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    postNotice(`${what} failed: ${(e as Error)?.message ?? String(e)}`, "error");
    return undefined;
  }
}

/** Save to the current file (asks where the first time). */
export const saveDrawing = async (): Promise<boolean> => {
  const s = store();
  // Ask where unless this drawing has its own file (desktop: a path; browser: a handle).
  const ask = isTauri() ? !s.filePath : !currentHandle();
  return (await reported("Save", () => writeDrawing(ask))) ?? false;
};
export const saveDrawingAs = async (): Promise<boolean> => (await reported("Save As", () => writeDrawing(true))) ?? false;

export const exportDxfFile = () => reported("Export DXF", exportDxfFileRaw);
async function exportDxfFileRaw() {
  const s = store();
  await saveFile({ suggestedName: `${stem(s.fileName)}.dxf`, filters: [DXF], data: exportDxf(s.doc, s.index.ctx ?? {}, { titleBlock: (l) => layoutTitle(s.doc, l) }) });
}

/**
 * A picture of the drawing (white background, true pen weights), longest side at most `maxPx`.
 * Guides are left out. Returns the PNG and the model box it shows (null for an empty drawing).
 */
export async function renderDrawingPng(maxPx = 3200): Promise<{ png: Uint8Array; bbox: { minX: number; minY: number; maxX: number; maxY: number } | null } | null> {
  const s = store();
  const off = new Set(s.doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  const real = s.doc.entities.some((e) => e.kind !== "guide" && !e.bufferOf && !off.has(e.layerId));
  let box = real ? plotExtent(true) : sheetBounds(s.doc);
  const span = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1);
  const pad = span * 0.04;
  box = { minX: box.minX - pad, minY: box.minY - pad, maxX: box.maxX + pad, maxY: box.maxY + pad };
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  const zoom = Math.min(maxPx / w, maxPx / h);
  const width = Math.max(2, Math.round(w * zoom));
  const height = Math.max(2, Math.round(h * zoom));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  const picture = await picturesRead(s.doc);
  drawEntities(
    ctx,
    s.doc.entities.filter((e) => e.kind !== "guide" && !e.bufferOf && !off.has(e.layerId)),
    {
      cam: { cx: (box.minX + box.maxX) / 2, cy: (box.minY + box.maxY) / 2, zoom, width, height },
      theme: CLASSIC,
      layers: new Map(s.doc.layers.map((l) => [l.id, l])),
      symbols: s.index.ctx ?? {},
      showWeights: true,
      dimStyle: dimStyleOf(s.doc),
      units: s.doc.units,
      hideLocks: true,
      picture,
    },
  );
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) return null;
  return { png: new Uint8Array(await blob.arrayBuffer()), bbox: real ? box : null };
}

/** Paper space: the sheet with its viewports and title block, like the layout canvas. */
export async function renderLayoutPng(layout: Layout, maxPx = 3200): Promise<Uint8Array | null> {
  const s = store();
  const noPlot = new Set(s.doc.layers.filter((l) => l.plot === false).map((l) => l.id));
  const paper = layoutPaper(s.doc, layout);
  const lz = Math.min(maxPx / paper.w, maxPx / paper.h);
  const lw = Math.max(2, Math.round(paper.w * lz));
  const lh = Math.max(2, Math.round(paper.h * lz));
  const lcanvas = document.createElement("canvas");
  lcanvas.width = lw;
  lcanvas.height = lh;
  const lctx = lcanvas.getContext("2d");
  if (!lctx) return null;
  lctx.fillStyle = "#ffffff";
  lctx.fillRect(0, 0, lw, lh);
  const picture = await picturesRead(s.doc);
  drawPaperSpace(
    lctx,
    { cx: paper.w / 2, cy: paper.h / 2, zoom: lz, width: lw, height: lh },
    s.doc,
    layout,
    s.doc.entities.filter((e) => e.kind !== "guide" && !e.bufferOf && !noPlot.has(e.layerId)),
    {
      theme: CLASSIC,
      layers: new Map(s.doc.layers.map((l) => [l.id, l])),
      symbols: s.index.ctx ?? {},
      showWeights: true,
      dimStyle: dimStyleOf(s.doc),
      units: s.doc.units,
      hideLocks: true,
      picture,
    },
  );
  const lblob = await new Promise<Blob | null>((res) => lcanvas.toBlob(res, "image/png"));
  return lblob && new Uint8Array(await lblob.arrayBuffer());
}

/** The selected panel layout, or the only one there is. Says so when there is none. */
function chosenPanels() {
  const { doc, selection } = store();
  const all = doc.entities.filter((e) => e.kind === "polyline" && e.panels);
  const found = selectedPanels(doc, selection) ?? (all.length === 1 ? selectedPanels(doc, new Set([all[0].id])) : null);
  if (found && typeof found !== "string") return found;
  postNotice(found ?? (all.length ? "Select the panel layout first." : "There is no panel layout in this drawing. Make one with Arrange ▸ Panel Layout."));
  return null;
}

/** The list of a panel layout as an Excel workbook. */
export const exportPanelList = () =>
  reported("Panel list", async () => {
    const found = chosenPanels();
    if (!found) return;
    const { layout } = found;
    const { doc, fileName } = store();
    await saveFile({
      suggestedName: `${layout.name ? layout.name.replace(/[\\/:*?"<>|]/g, " ") : stem(fileName)} panel list.xlsx`,
      filters: [{ name: "Excel", extensions: ["xlsx"] }],
      data: writeXlsx(panelWorkbook(layout, layoutPanels(layout, doc.units), doc.units)),
    });
  });

/** A full-size DXF of every panel for the shop that cuts them, in one zip. */
export const exportCuttingFiles = () =>
  reported("Cutting files", async () => {
    const found = chosenPanels();
    if (!found) return;
    const { layout } = found;
    const { doc, fileName } = store();
    const set = cuttingFiles(layout, layoutPanels(layout, doc.units), doc.units, { fixing: fixingFor(doc, found.carrier.groups!.at(-1)!, layout) });
    const left = set.left.length ? ` Left out, because their folded edges run into each other: ${set.left.join(", ")}.` : "";
    if (!set.files.length) return postNotice(`There is nothing to cut.${left}`);
    const saved = await saveFile({
      suggestedName: `${layout.name ? fileSafe(layout.name) : stem(fileName)} cutting files.zip`,
      filters: [{ name: "Zip", extensions: ["zip"] }],
      data: set.zip,
    });
    if (!saved) return;
    const large = set.tooLarge.length ? ` Larger than the sheet: ${set.tooLarge.join(", ")}.` : "";
    postNotice(`${set.files.length} cutting ${set.files.length === 1 ? "file" : "files"} saved, seen from the ${set.side === "back" ? "back" : "finished face"}.${left}${large}${layout.system === "phenolic" ? ` ${set.fasteners}` : ""}${layout.verified ? "" : ` The ${layout.face ?? "wall"} is not marked as measured on site, so the files say not to cut yet.`}`);
  });

export const exportPngFile = () => reported("Export PNG", exportPngFileRaw);
async function exportPngFileRaw() {
  const { doc, fileName } = store();
  const layout = activeLayout(doc);
  const png = layout ? await renderLayoutPng(layout) : ((await renderDrawingPng(3200))?.png ?? null);
  if (!png) return;
  await saveFile({
    suggestedName: `${stem(fileName)}.png`,
    filters: [{ name: "PNG", extensions: ["png"] }],
    data: png,
  });
}

/** Plot: tolerance follows the plot scale so curves stay smooth on paper. */
export function displayList(scale: number, fit?: PlottedAt["fit"]) {
  const s = store();
  return buildDisplayList(withScaleLines(plottedModel(s.doc), { scale, fit }), s.index.ctx ?? {}, Math.max(1e-4, 0.02 * scale));
}

/** `fit`: the scale came from fitting the drawing to the paper. */
export async function exportSvgFile({ fit, ...st }: PlotStyle & { fit?: boolean }) {
  const s = store();
  const laid = layoutSheet();
  const data = laid
    ? exportSvg(laid.dl, { ...st, scale: 1, sheet: laid.paper, titleBlock: laid.title })
    : exportSvg(displayList(st.scale, fit), { ...st, titleBlock: titleBlockLocal(s.doc, null, true, { scale: st.scale, fit }) });
  await saveFile({ suggestedName: `${stem(s.fileName)}.svg`, filters: [{ name: "SVG", extensions: ["svg"] }], data });
}

/** Extent of what plots (visible, non-guide entities). Without `all`, details and flat patterns that have their own sheet are left out. */
export function plotExtent(all = false) {
  const s = store();
  const beside = all ? () => false : besidePage(s.doc);
  const hidden = new Set(s.doc.layers.filter((l) => !l.visible || l.frozen || l.plot === false).map((l) => l.id));
  let box: ReturnType<typeof entityBBox> = null;
  for (const e of s.doc.entities) {
    if (e.kind === "guide" || e.bufferOf || hidden.has(e.layerId) || beside(e)) continue;
    const b = entityBBox(e, s.index.ctx);
    if (b) box = box ? unionBox(box, b) : b;
  }
  return box ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
}

/** Sheets and scale for these options, without building any geometry. */
export function plotLayout(o: PdfOptions) {
  const drawn = plotExtent();
  return sheetLayout(drawn, { ...o, page: ownPage(store().doc, drawn, o) });
}

function layoutSheet(layout: Layout | null = activeLayout(store().doc)) {
  const s = store();
  if (!layout) return null;
  return { paper: layoutPaper(s.doc, layout), dl: layoutDisplayList(s.doc, s.index.ctx ?? {}, layout, 0.05), title: layoutTitle(s.doc, layout) };
}

/** `layout` null plots model space; left out, it is whatever tab is open. */
export function previewPdf(o: PdfOptions, layout: Layout | null = activeLayout(store().doc)) {
  const laid = layoutSheet(layout);
  if (laid) return plotPaper(laid.dl, laid.paper, { ...o, title: stem(store().fileName), titleBlock: laid.title });
  const used = plotLayout(o).scale;
  const page = o.fit ? undefined : ownPage(store().doc, plotExtent(), o);
  return plotPdf(displayList(used, o.fit), { ...o, page, title: stem(store().fileName), titleBlock: titleBlockLocal(store().doc, null, !page, { scale: used, fit: o.fit }) });
}

/** `all`: every sheet of the set in one file. */
export async function exportPdfFile(o: PdfOptions, all = false) {
  const { doc, index } = store();
  const r = all ? plotSheets(drawingSet(doc, index.ctx ?? {}), { ...o, title: stem(store().fileName), compress: true }) : previewPdf({ ...o, compress: true });
  await saveFile({ suggestedName: `${stem(store().fileName)}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: pdfBytes(r.pdf) });
  return r;
}
