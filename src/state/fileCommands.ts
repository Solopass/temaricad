// File menu commands: New, Open, Save, Save As, DXF import/export, plotting.
import { useDocumentStore, newDocument, NEVER_SAVED } from "./useDocumentStore";
import { UNDO_LIMIT } from "../api/session";
import { FILE_EXT, parseDocument, serializeDocument } from "../io/nativeJson";
import { decodeDxf, exportDxf, importDxf, type DxfImportResult } from "../io/dxfCodec";
import { askDxfUnits } from "./dialogs";
import { mergeDxfPatch } from "./dxfMerge";
import { editingSymbol } from "./symbolEditOps";
import { buildDisplayList } from "../io/plot";
import { type Side, cuttingFiles, fileSafe } from "../io/cutFiles";
import { type CutCheck, cutShapesDxf } from "../io/cutShapes";
import { type CutSheets, cutSheetFiles } from "../io/cutSheets";
import { writeXlsx } from "../io/xlsx";
import { layoutPanels } from "../kernel/panels";
import { panelWorkbook } from "../kernel/panelList";
import { fullSheetsSoon, sheetsText } from "./fullSheets";
import type { ClipRule } from "./flatClips";
import { drawnParts, partFiles, renumber } from "./panelParts";
import { copiedHolesOf, fixingFor } from "./panelViews";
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
import { type PlottedAt, drawingTitle, layoutTitle, titleBlockLocal } from "./titleBlock";
import { pdfBytes } from "../io/pdfWriter";
import { isTauri, openFile, readPath, saveFile, type OpenedFile } from "../io/platform";
import { clearRecovery } from "../io/recovery";
import { host } from "../api/host";
import { agentKeepsDrawing } from "./agentBusy";
import type { Layout } from "../kernel/types";
import { asksWhere } from "./askWhere";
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

/**
 * Desktop: the file of a drawing that came in another way than File > Open (recovered, from the recent list, or saved
 * by an agent), so Save goes back there instead of making a second copy. `path` null: it has a file, but not known where.
 */
let place: { path: string | null; seq: number } | null = null;
export const rememberPlace = (path: string | null) => {
  place = { path, seq: store().loadSeq };
};
const currentPlace = () => (place && place.seq === store().loadSeq ? place : null);
/** The file of the open drawing, if it has one. */
export const drawingPlace = (): string | null => store().filePath ?? currentPlace()?.path ?? null;

const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");

/** Save an export or another new file without asking where, unless the user wants to be asked. Says where it went. */
export async function saveNew(opts: { suggestedName: string; filters: { name: string; extensions: string[] }[]; data: string | Uint8Array; keep?: Parameters<typeof saveFile>[0]["keep"] }, note?: string) {
  const r = await saveFile({ ...opts, ...(asksWhere() ? {} : { beside: drawingPlace() }) });
  if (!r) return null;
  const where = r.placed && r.path ? `Saved as "${r.name}" in ${folderOf(r.path)}.` : "";
  if (where || note) postNotice([note, where].filter(Boolean).join(" "));
  return r;
}

/** OK to throw away the current drawing? */
export async function confirmDiscard(action = "continue"): Promise<boolean> {
  if (agentKeepsDrawing(action)) return false;
  if (!store().isDirty()) return true;
  // An agent may have been started while the question was open.
  return (await host().confirm(`"${store().fileName}" has unsaved changes. Discard them and ${action}?`)) && !agentKeepsDrawing(action);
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

/** Opens a drawing that the app made, new and not saved yet. False when the user keeps the current one. */
export async function openMadeDrawing(doc: Parameters<ReturnType<typeof store>["load"]>[0], name: string): Promise<boolean> {
  if (!(await confirmDiscardCurrent("open the new one"))) return false;
  store().load(doc, { name: `${name}.${FILE_EXT}`, path: null, dirty: true });
  docHandle = null;
  void clearRecovery();
  return true;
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

function rememberOpenFile(name: string, text: string, path: string | null = null) {
  storeRecent({ name, savedAt: new Date().toISOString(), text, ...(path ? { path } : {}) });
}

/** Open a drawing kept in the recent list. False when the user keeps the current one. */
export async function reopenRecent(name: string, text: string, path: string | null = null): Promise<boolean> {
  // The file itself, when it may be read: it can be newer than the copy in the list.
  const file = path && isTauri() ? await readPath(path).catch(() => null) : null;
  if (!(await confirmDiscardCurrent("open another drawing"))) return false;
  try {
    if (file) return await loadDrawing(file, async () => true);
    const r = parseDocument(text);
    store().load(r.doc, { name });
    docHandle = null;
    rememberPlace(path);
    void clearRecovery();
    rememberOpenFile(name, text, path);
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
  rememberOpenFile(f.name, text, f.path);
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
    if (agentKeepsDrawing("open another drawing")) return false;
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

/** What to call the drawing's file. One nobody has named yet takes the title in its title block. */
function drawingFileName(): string {
  const { fileName, doc } = store();
  const title = /^untitled(\.tcad)?$/i.test(fileName) ? fileSafe(drawingTitle(doc).replace(/\s+/g, " ").slice(0, 80)) : "";
  if (title) return `${title}.${FILE_EXT}`;
  return /\.tcad$/i.test(fileName) ? fileName : `${stem(fileName)}.${FILE_EXT}`;
}

/** `ask`: open the file window. `new`: a new file without asking. Otherwise back to `path`, or the browser's handle. */
async function writeDrawing(how: "ask" | "new" | "back", path: string | null = store().filePath) {
  const s = store();
  const savedTop = s.undoStack.at(-1) ?? null;
  const startVersion = s.version;
  const savedDoc = s.doc;
  const seq = s.loadSeq;
  const text = serializeDocument(savedDoc);
  const r = await saveFile({
    // Starts the window in the folder of a file that is known but couldn't be written to.
    suggestedName: (how === "ask" && !s.filePath && currentPlace()?.path) || drawingFileName(),
    filters: [DRAWING],
    data: text,
    path: how === "back" ? path : null,
    handle: currentHandle(),
    ask: how === "ask",
    ...(how === "new" ? { beside: null } : {}),
  });
  if (!r) return false;
  rememberOpenFile(r.name, text, r.path);
  if (r.placed && r.path) postNotice(`Saved as "${r.name}" in ${folderOf(r.path)}. Use Save As to put it somewhere else.`);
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

async function saveInPlace(): Promise<boolean> {
  // Browser: only the picker gives a file that later saves can go back to, so the first save asks.
  if (!isTauri()) return writeDrawing(currentHandle() ? "back" : "ask");
  if (store().filePath) return writeDrawing("back");
  const known = currentPlace();
  if (!known) return writeDrawing(asksWhere() ? "ask" : "new");
  if (known.path) {
    try {
      return await writeDrawing("back", known.path);
    } catch (e) {
      // Not a file this run of the app may write to, or its folder is gone. The user has to point at it.
      console.warn(`cannot save to ${known.path}`, e);
    }
  }
  return writeDrawing("ask");
}

let saving: Promise<unknown> = Promise.resolve();
/**
 * Save to the drawing's own file. A new drawing gets one in Documents/TemariCAD without asking (see askWhere.ts).
 * One save at a time: a second Ctrl+S must find the file the first one made, not make another.
 */
export const saveDrawing = (): Promise<boolean> => {
  const next = saving.then(async () => (await reported("Save", saveInPlace)) ?? false);
  saving = next;
  return next;
};
export const saveDrawingAs = async (): Promise<boolean> => (await reported("Save As", () => writeDrawing("ask"))) ?? false;

export const exportDxfFile = () => reported("Export DXF", exportDxfFileRaw);
async function exportDxfFileRaw() {
  const s = store();
  await saveNew({ suggestedName: `${stem(drawingFileName())}.dxf`, filters: [DXF], data: exportDxf(s.doc, s.index.ctx ?? {}, { titleBlock: (l) => layoutTitle(s.doc, l) }) });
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
    await saveNew({
      suggestedName: `${layout.name ? layout.name.replace(/[\\/:*?"<>|]/g, " ") : stem(fileName)} panel list.xlsx`,
      filters: [{ name: "Excel", extensions: ["xlsx"] }],
      data: writeXlsx(panelWorkbook(layout, layoutPanels(layout, doc.units), doc.units)),
    });
  });

/** The same for panels that were read from a PDF or drawn by hand, with their holes. Those with one number and other holes get a letter first. */
async function cutDrawnPanels(opts?: { side?: Side; hole?: number }) {
  const first = renumber(store().doc, drawnParts(store().doc, store().index.ctx));
  if (first.ops.length) store().commit({ label: "Number Panels", ops: first.ops });
  const { doc, index, fileName } = store();
  const set = partFiles(doc, drawnParts(doc, index.ctx), opts);
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  const left = set.left.map((l) => ` No file for ${l.panels.slice(0, 8).join(", ")}${l.panels.length > 8 ? ` and ${l.panels.length - 8} more` : ""}: ${l.why}`).join("");
  if (!set.files.length) return postNotice(`There is nothing to cut.${left}`);
  const full = (await fullSheetsSoon(doc, set))!;
  const numbers = first.changed.length ? ` ${n(first.changed.length, "panel")} got ${first.changed.length === 1 ? "another number" : "other numbers"}, because panels with one number were not alike.` : "";
  await saveNew({ suggestedName: `${stem(fileName)} cutting files.zip`, filters: [{ name: "Zip", extensions: ["zip"] }], data: full.zip }, `${n(set.files.length, "cutting file")} saved for ${n(set.files.reduce((s, f) => s + f.count, 0), "panel")}, seen from the ${set.side === "back" ? "back" : "finished face"}.${numbers}${left}${full.sheets ? ` ${sheetsText(full.sheets).join(" ")}` : ""} Nobody has checked them: READ ME FIRST in the zip says what to look at before anyone cuts.`);
}

/** A full-size DXF of every panel for the shop that cuts them, in one zip. */
export const exportCuttingFiles = (opts?: { side?: Side; hole?: number; clips?: ClipRule }) =>
  reported("Cutting files", async () => {
    const drawn = store().doc.entities.some((e) => e.kind === "polyline" && e.panels) ? null : drawnParts(store().doc, store().index.ctx);
    if (drawn && (drawn.groups.length || drawn.flats.length)) return cutDrawnPanels(opts);
    const found = chosenPanels();
    if (!found) return;
    const { layout, carrier } = found;
    const { doc, fileName, index } = store();
    const pic = layoutPanels(layout, doc.units);
    const copiedHoles = copiedHolesOf(doc, index.ctx, carrier, pic);
    const set = cuttingFiles(layout, pic, doc.units, { ...opts, ...(copiedHoles.size ? { copiedHoles } : {}), fixing: fixingFor(doc, carrier.groups!.at(-1)!, layout) });
    const left = set.left.length ? ` Left out, because their folded edges run into each other: ${set.left.join(", ")}.` : "";
    const unlike = set.unlike.length ? ` No file for ${set.unlike.join(", ")}: the panels with that number have different holes.` : "";
    if (!set.files.length) return postNotice(`There is nothing to cut.${left}${unlike}`);
    const large = set.tooLarge.length ? ` Larger than the sheet: ${set.tooLarge.join(", ")}.` : "";
    const note = `${set.files.length} cutting ${set.files.length === 1 ? "file" : "files"} saved, seen from the ${set.side === "back" ? "back" : "finished face"}.${left}${unlike}${large}${layout.system === "phenolic" ? ` ${set.fasteners}` : ""}${layout.verified ? "" : ` The ${layout.face ?? "wall"} is not marked as measured on site, so the files say not to cut yet.`}`;
    await saveNew({
      suggestedName: `${layout.name ? fileSafe(layout.name) : stem(fileName)} cutting files.zip`,
      filters: [{ name: "Zip", extensions: ["zip"] }],
      data: set.zip,
    }, note);
  });

/** Shows the window for exporting what a CNC machine cuts. */
export const openCutting = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "cut.open" }));

/** The shapes to cut, as they were checked, and nothing else. */
export const exportCutShapes = (r: CutCheck, plainNames = false) =>
  reported("Export for CNC cutting", async () => {
    const { doc } = store();
    const left = r.problems.filter((p) => !p.fixed).length;
    await saveNew(
      { suggestedName: `${stem(drawingFileName())} cut.dxf`, filters: [DXF], data: cutShapesDxf(doc, r, { plainNames }) },
      left ? `Saved, but it is not ready to cut: there ${left === 1 ? "is 1 thing" : `are ${left} things`} to look at.` : `Ready to cut: ${r.width} x ${r.height} ${r.unit}, with the lower left corner at 0,0.`,
    );
  });

/** The same parts laid out on sheets of material: a file for every sheet. */
export const exportCutSheets = (r: CutCheck, sheets: CutSheets, plainNames = false) =>
  reported("Export of sheets", async () => {
    const n = sheets.sheets.length;
    await saveNew(
      { suggestedName: `${stem(drawingFileName())} sheets.zip`, filters: [{ name: "Zip", extensions: ["zip"] }], data: cutSheetFiles(store().doc, r, sheets, plainNames).zip },
      `${sheets.parts} ${sheets.parts === 1 ? "part" : "parts"} on ${n} ${n === 1 ? "sheet" : "sheets"} saved, a DXF for each, with 0,0 at the sheet's lower left corner.`,
    );
  });

export const exportPngFile = () => reported("Export PNG", exportPngFileRaw);
async function exportPngFileRaw() {
  const { doc } = store();
  const layout = activeLayout(doc);
  const png = layout ? await renderLayoutPng(layout) : ((await renderDrawingPng(3200))?.png ?? null);
  if (!png) return;
  await saveNew({
    suggestedName: `${stem(drawingFileName())}.png`,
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
  await saveNew({ suggestedName: `${stem(drawingFileName())}.svg`, filters: [{ name: "SVG", extensions: ["svg"] }], data });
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
  await saveNew({ suggestedName: `${stem(drawingFileName())}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: pdfBytes(r.pdf) });
  return r;
}
