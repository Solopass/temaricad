// Agent tools for files and pictures, app side. The bridge owns the disk: for
// "read" tools it passes the file in `_file` ({name, base64}); for "write" tools
// it says whether the target exists (`_overwrite`) and writes the `__file` we
// return. Paths never reach the browser's own file APIs.
import { FILE_EXT, parseDocument, serializeDocument } from "../io/nativeJson";
import { missingPictures } from "../io/pictureFiles";
import { DxfFormatError, decodeDxf, exportDxf, importDxf } from "../io/dxfCodec";
import { layoutTitle } from "../state/titleBlock";
import { fromBase64, toBase64 } from "../io/base64";
import { exportSvg } from "../io/svgExporter";
import { PAPER_SIZES } from "../io/plot";
import { clearRecovery } from "../io/recovery";
import { pdfBytes } from "../io/pdfWriter";
import { displayList, forgetFileHandle, previewPdf, rememberPlace } from "../state/fileCommands";
import { NEVER_SAVED, newDocument, useDocumentStore } from "../state/useDocumentStore";
import type { Patch } from "../state/ops";
import type { readReport } from "../api/commands/readPanels";
import { ownObjects, type AgentHost, type Args, type Handler, fail, layoutArg, numArg, obj, onlyKeys, round, sheetInfo, drawingWarnings, store, viewportInfo } from "./common";
import { cutOff } from "./guards";
import { execute } from "../api/commands";
import { checkDrawing } from "../api/commands/check";
import { snapshotStore, storeSession } from "../state/storeSession";
import { plotDefaults, untitled } from "./sheetFill";
import { buildSpatialReport, pairKey } from "./spatialReport";
import { okToRemove, oneStep, panelsId, toolWords } from "./commands";
import { isPdf } from "../io/pdfPage";
import { isSamePdf, pdfSource } from "../state/ontoPdf";
import { findPdf, rememberPdf } from "../state/originalPdf";
import { READ_TAG } from "../state/panelsFromPdf";
import { openPdf } from "../state/pdfFile";
import { compareFiles, markedDrawing, markedPdf, readDrawings } from "../state/compareFiles";
import { compareDrawings } from "../state/compareVersions";
import type { CadDocument, UnitSystem } from "../kernel/types";
import { choseUnits } from "./lengths";
import { UNIT_NAMES } from "./toolDefs";
import { brief, cutListFile, short } from "./cutTools";
import { namedColors, readCutPage } from "../state/cutList";
import { doubtfulHoles, drawnParts } from "../state/panelParts";
import { numbersOf, togetherPanels } from "./panelLists";

const MAX_OPEN_BYTES = 20 * 1024 * 1024;

/** A paper layout as PDF or SVG, from the `tcad` export command. */
function exportLayout(format: "pdf" | "svg", layout: string) {
  const r = execute(storeSession, `export.${format}`, { layout });
  return r.ok ? (r.data as { base64?: string; content?: string; pages?: number }) : fail(r.error.message);
}

export { fromBase64, toBase64 };
const utf8 = (s: string) => new TextEncoder().encode(s);
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const stem = (n: string) => n.replace(/\.[^.]+$/, "");

function pathArg(a: Args, ext: string[]): string {
  const p = a.path;
  if (typeof p !== "string" || !p.trim() || p.length > 260) fail("'path' must be a file name in the agent folder");
  const e = (p as string).toLowerCase().split(".").pop() ?? "";
  if (!ext.includes(e)) fail(`'path' must end in ${ext.map((x) => "." + x).join(" or ")}`);
  return p as string;
}

const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
/**
 * Files that did not exist before the agent wrote them, since the app was opened, each with the bridge's
 * stamp (time and size) of what the agent wrote. Once anything else changes the file it is the user's.
 */
const made = new Map<string, string>();
/** The agent-folder file the open drawing was opened from or saved to by the agent. */
let current: { path: string; stamp: string; loads: number } | null = null;

/** Only for tests: forget which files are the agent's. */
export function forgetAgentFiles() {
  made.clear();
  current = null;
}

const isMade = (path: string, a: Args) => typeof a._stamp === "string" && made.get(norm(path)) === a._stamp;

/** Is this the file of the open drawing? Also when the user opened it with File > Open. */
function isOpenFile(path: string, a: Args): boolean {
  const s = store();
  if (s.filePath) return typeof a._full === "string" && norm(a._full) === norm(s.filePath);
  return current !== null && current.loads === s.loadSeq && current.path === norm(path) && current.stamp === a._stamp;
}

/** No shapes, and nothing else someone would have to make again: title block, layouts, views, own symbols. */
/** A copy of the drawing as it is now, for the bridge to keep: nobody is asked, and undo ends when another drawing is opened. */
export const keepUnsaved = () => ({ __keep: { name: `${store().fileName.replace(/\.[^.]+$/, "")} before delete`, base64: toBase64(new TextEncoder().encode(serializeDocument(store().doc))) } });

const nothingToLose = (d: CadDocument) => !d.entities.length && !d.symbols.length && !d.titleBlock && !d.layouts?.length && !d.views?.length;

/** Ask before throwing away unsaved work. */
async function okToDiscard(host: Parameters<Handler>[1], action: string) {
  const s = store();
  if (!s.isDirty()) return;
  if (host.unattended) {
    if (nothingToLose(s.doc)) return;
    fail(`"${s.fileName}" has unsaved changes. Save it first with save_drawing, then ${action}.`);
  }
  const ok = await host.confirm(`The agent wants to ${action}. "${s.fileName}" has unsaved changes that will be lost (it can't be undone).`);
  if (!ok) fail("The user kept the current drawing.");
  if (store().version !== s.version || store().loadSeq !== s.loadSeq) fail("The drawing changed while the user was being asked, so nothing was done. Look at it again first.");
}

/**
 * Opens a drawing that a job made and wrote to `path`. When the open one has unsaved work that has to stay, it says why it
 * didn't. The token is for the bridge, which reports the file as written.
 */
export async function openMade(doc: CadDocument, path: string, host: AgentHost): Promise<{ token: string } | { why: string }> {
  try {
    await okToDiscard(host, `open the drawing of the job, "${path}"`);
  } catch (e) {
    return { why: (e as Error).message };
  }
  store().load(doc, { name: baseName(path), path: null, dirty: true });
  forgetFileHandle();
  return { token: handOver("save", path, {}) };
}

async function okToOverwrite(a: Args, host: Parameters<Handler>[1], path: string) {
  if (a._overwrite !== true) return;
  if (host.unattended) {
    if (isMade(path, a) || isOpenFile(path, a)) return;
    fail(`"${path}" already exists and is not a file you are working on. Use another name. (To replace it, the user can untick "Allow save & delete" and is then asked.)`);
  }
  const { loadSeq } = store();
  const ok = await host.confirm(`The agent wants to overwrite the existing file "${path}".`);
  if (!ok) fail("The user did not allow overwriting that file. Use another name.");
  // The answer was about the drawing that was open when the question came up.
  if (store().loadSeq !== loadSeq) fail("Another drawing was opened while the user was being asked, so nothing was written. Look at it again first.");
}

interface PendingFile {
  what: "save" | "export" | "delete";
  path: string;
  /** The agent's own file: new, or made by it before. */
  own: boolean;
  /** The open drawing and its last undo step at that moment. */
  loads: number;
  top: Patch | null;
  wasOpen: boolean;
}
let fileSeq = 0;
/** File work handed to the bridge. It counts only when the bridge reports it done (_mark_done). */
const pending = new Map<string, PendingFile>();

function handOver(what: PendingFile["what"], path: string, a: Args): string {
  const token = `file-${++fileSeq}`;
  const own = isMade(path, a) || (what !== "delete" && a._overwrite !== true);
  pending.set(token, { what, path: norm(path), own, loads: store().loadSeq, top: store().undoStack.at(-1) ?? null, wasOpen: isOpenFile(path, a) });
  if (pending.size > 20) pending.delete(pending.keys().next().value!);
  return token;
}

/** Inside corners stay out of the answer: a model would round corners that were asked for square. */
const withoutCorners = <T extends object>(r: T): T => {
  const { notes, ...rest } = r as { notes?: { type: string }[] };
  const kept = notes?.filter((n) => n.type !== "corner");
  return { ...rest, ...(kept?.length ? { notes: kept } : {}) } as T;
};

/** Models write the unit as the user does. */
const cutUnits = (a: Args): Args => (typeof a.units === "string" && /^inch(es)?$/i.test(a.units) ? { ...a, units: "in" } : a);
/** A size that looks 25.4 times off, if there is one. A person decides about that; a model has passed it by, so it stops here. */
const wrongUnits = (r: object) => (r as { notes?: { type: string; message: string; ids: string[] }[] }).notes?.find((n) => n.type === "units");
const REDRAW = 'Delete these shapes and draw them again with the unit in every size and position, such as "8 in". Only if the user gave these sizes in mm, use units "mm".';


type Note = { type: string; message: string; ids: string[] };
/** The outline of a part that isn't cut through. That is never right, so no `meant` lets it pass, and it is looked for in the whole drawing. */
function uncutOutlines(a: Args, r: object): Note[] {
  let from = r;
  if (a.ids !== undefined || a.layers !== undefined) {
    const all = execute(storeSession, "cut.check", {});
    if (all.ok) from = all.data as object;
  }
  const notes = (from as { notes?: Note[] }).notes ?? [];
  const folds = notes.filter((n) => n.type === "fold").map((n) => ({ ...n, message: `${n.message} For one folded panel use draw_folded_panel, which makes the whole piece from the size of the face and the folds. Otherwise draw the outline again with the folded sides added.` }));
  return [...folds, ...paperLayers(), ...notes.filter((n) => n.type === "outline").map((n) => ({ ...n, message: `${n.message} Only what is not cut through may be on such a layer. Move this outline: set_layer {"name": "CUT", "work": "through", "ids": ${JSON.stringify(n.ids.slice(0, 5))}}.` }))];
}
/** Shapes to cut on a layer that says it is for words: whoever runs the machine leaves such a layer out. */
function paperLayers(): Note[] {
  const { doc } = store();
  return doc.layers.filter((l) => PAPER_LAYER.test(l.name) && l.visible && !l.frozen && l.cut?.kind !== "through").flatMap((l) => {
    const ids = doc.entities.filter((e) => e.layerId === l.id && !e.bufferOf && CUT_SHAPES.includes(e.kind) && !e.groups?.length).map((e) => e.id);
    return ids.length ? [{ type: "outline", ids, message: `${ids.length} shape${ids.length === 1 ? " is" : "s are"} on layer "${l.name}". Its name says it is for words, so a shop would leave it out. Move what is cut: set_layer {"name": "CUT", "work": "through", "ids": ${JSON.stringify(ids.slice(0, 5))}}.` }] : [];
  });
}
const PAPER_LAYER = /^(texts?|notes?|dim(ension)?s?|labels?|title ?block)$/i;
const CUT_SHAPES = ["rect", "polyline", "circle", "polygon", "ellipse", "arc", "line"];
/** Shapes that may be meant but seldom are. A model talks itself past a note, so it has to say that it is meant. */
const DOUBTS = ["slant", "round", "layer", "blank"] as const;
const AS_ASKED: Record<(typeof DOUBTS)[number], string> = {
  slant: `Read the task again: a notch, a step or a rectangle has only square corners, and so has a corner that is cut away or cut out by a size across and a size down, so draw the shape again with the missing point. Only if the task asks for a slanted edge, a bevel or a chamfer there, call this again with meant: ["slant"].`,
  round: `Draw it again: shape slot has round ends, and its length is the size over all. Only if the task asks for this shape, call this again with meant: ["round"].`,
  layer: `Only if nothing has to go there, call this again with meant: ["layer"].`,
  blank: `Move the outline of the part: set_layer {"name": "CUT", "work": "through", "ids": [its id or name]}. Only if the user says that the piece is cut already, call this again with meant: ["blank"].`,
};

/** What the user has to hear about the shapes and depths of a file to cut. */
function tellOfCut(r: object, meant: Note[]): string[] {
  const shapes = meant.filter((n) => n.type === "slant" || n.type === "round");
  const deep = ((r as { work?: { layer: string; work: string; depth?: number }[] }).work ?? []).filter((w) => w.depth);
  return [
    ...(shapes.length ? [`Say in your answer where the outline ${shapes.some((n) => n.type === "slant") ? "is cut at a slant, with both ends of the slanted edge" : "goes from round to straight"}, so that the user can see whether that is right.`] : []),
    ...(deep.length ? [`Say how deep each layer is cut: ${deep.map((w) => `${w.layer} ${w.depth} ${(r as { units?: string }).units}`).join(", ")}. If the user didn't give a depth, say that it is your guess and that the shop has to set it.`] : []),
  ];
}

function meantArg(a: Args): string[] {
  const m = a.meant ?? [];
  if (!Array.isArray(m) || m.some((x) => !DOUBTS.includes(x as (typeof DOUBTS)[number]))) return fail(`'meant' must be a list of ${DOUBTS.join(", ")}`);
  return m as string[];
}

/** Layers made for a groove, an engraving or holes that have nothing on them: the shapes were left on another layer and would be cut through. */
function emptyWork(a: Args): Note[] {
  if (a.layers !== undefined) return [];
  const { doc } = store();
  const used = new Set(doc.entities.filter((e) => e.kind !== "text" && e.kind !== "dimension" && e.kind !== "guide").map((e) => e.layerId));
  return doc.layers.filter((l) => l.cut && l.cut.kind !== "through" && l.visible && !l.frozen && !used.has(l.id)).map((l) => ({
    type: "layer",
    ids: [],
    message: `Layer "${l.name}" is set to ${l.cut!.kind}, but nothing is on it. If what belongs there is on another layer, it gets the wrong work: move it with set_layer {"name": ${JSON.stringify(l.name)}, "ids": [its ids or names]}. If it isn't drawn yet, use add_shapes with layer ${JSON.stringify(l.name)}.`,
  }));
}

/** What is told apart from the check itself: what stops the file, and slants and round ends that the model says are meant. */
function doubtsIn(a: Args, r: object): { stops: Note[]; meant: Note[] } {
  const said = meantArg(a);
  const uncut = ((r as { notes?: Note[] }).notes ?? []).filter((n) => n.type === "uncut").map((n) => ({ ...n, type: "blank" }));
  const all = [...((r as { notes?: Note[] }).notes ?? []).filter((n) => n.type === "slant" || n.type === "round"), ...uncut, ...emptyWork(a)];
  const open = all.filter((n) => !said.includes(n.type));
  // The way out is told once for every kind.
  const stops = open.map((n, i) => (open.findIndex((o) => o.type === n.type) === i ? { ...n, message: `${n.message} ${AS_ASKED[n.type as (typeof DOUBTS)[number]]}` } : n));
  return { stops: [...uncutOutlines(a, r), ...stops], meant: all.filter((n) => said.includes(n.type)) };
}

/** The warnings of every tool, plus the check of the drawing: a local model often can't see the picture. */
function allWarnings(): { warnings: { warnings?: string[] }; told: Set<string> } {
  const { problems, skipped } = checkDrawing(storeSession);
  const shown = problems.slice(0, 12);
  const found = shown.map((p) => p.message);
  if (problems.length > found.length) found.push(`... and ${problems.length - found.length} more`);
  if (skipped) found.push(skipped);
  const all = [...(drawingWarnings().warnings ?? []), ...found];
  // Overlaps that these warnings name are left out of the spatial report.
  const told = new Set(shown.flatMap((p) => (p.type === "text-overlap" ? [pairKey(p.ids[0], p.ids[1])] : [])));
  return { warnings: all.length ? { warnings: all } : {}, told };
}

/** Fewer than one numbered panel in so many, and the numbers on a page are not those of its panels. */
const FEW_NUMBERED = 4;
/** What the color key of a page names. */
async function keyNames(bytes: Uint8Array, page: number): Promise<string[]> {
  const file = await openPdf(bytes.slice()).catch(() => null);
  try {
    return file ? namedColors([await readCutPage(file, page)]).flatMap((c) => c.name ?? []) : [];
  } catch {
    // Without colors the panels stay as they were read.
    return [];
  } finally {
    file?.close();
  }
}

/** Cutting files of panels that are drawn: read from a PDF, put there from a cut list, or drawn by hand. */
async function drawnCuts(a: Args, host: AgentHost, path: string) {
  const { side, units, hole } = a;
  const options = { ...(side !== undefined ? { side } : {}), ...(units !== undefined ? { units } : {}), ...(hole !== undefined ? { hole } : {}) };
  const { groups, unnumbered, flats } = drawnParts(store().doc, store().index.ctx);
  const numbered = groups.reduce((s, g) => s + g.parts.length, 0);
  if (!flats.length && numbered * FEW_NUMBERED < unnumbered.length) fail(`No file was made. Of ${numbered + unnumbered.length} outlines read from the PDF only ${numbered} ${numbered === 1 ? "has" : "have"} a number${numbered ? ` (${numbersOf(groups.map((g) => g.mark), 12)})` : ""}, so these are probably marks of windows or details and not panels. For the panels of one material or color use new_drawing, then read_cut_list with that color, then place_cut_list.`);
  // Refused before anything changes.
  const first = execute(storeSession, "panels.cut", options);
  if (!first.ok) fail(toolWords(first.error.message));
  await okToOverwrite(a, host, path);
  const { changed } = oneStep("number panels", (run) => run("panels.number", {})) as { changed: { from: string; to: string }[] };
  const res = execute(storeSession, "panels.cut", options);
  if (!res.ok) return fail(toolWords(res.error.message));
  const r = res.data as { side: string; panels: number; inFiles: number; holes: number; layers: string[]; files: { name: string; count: number }[]; left?: { panels: string[]; why: string }[]; check: string[]; fullSheets?: { sheets: number; files: number; notToCutYet: number; notes?: string[]; onNoSheet?: { panels: string[]; why: string }[] }; bytes: number; base64: string };
  const missing = r.panels - r.inFiles;
  const d = drawnParts(store().doc, store().index.ctx);
  const doubtful = doubtfulHoles(d.groups.flatMap((g) => g.parts));
  // Short, for a model with little memory: the zip has every file name, and its list every point in full.
  return {
    status: `NOT CHECKED: ${r.files.length} files for ${r.inFiles} of ${r.panels} panels.${doubtful.length ? ` DOUBTFUL holes on ${doubtful.slice(0, 20).join(", ")}.` : ""}`,
    exported: path,
    format: "zip",
    side: r.side,
    layers: r.layers,
    holes: r.holes,
    files: short(r.files.map((f) => `${f.name} x ${f.count}`), 8),
    ...(r.left ? { withoutFile: r.left.map((l) => ({ panels: short(l.panels, 20), why: brief(l.why) })) } : {}),
    ...(changed.length ? { newNumbers: changed.slice(0, 20).map((c) => `${c.from} is now ${c.to}`), why: "Panels with one number were not alike, so each kind got its own." } : {}),
    check: short(r.check.map((c) => brief(c, 200)), 10),
    ...(r.fullSheets ? { fullSheets: { sheets: r.fullSheets.sheets, files: r.fullSheets.files, notToCutYet: r.fullSheets.notToCutYet, ...(r.fullSheets.notes ? { notes: r.fullSheets.notes } : {}), ...(r.fullSheets.onNoSheet ? { onNoSheet: r.fullSheets.onNoSheet } : {}) } } : {}),
    tellUser: `Tell the user ${missing ? `that ${missing} panels have no file and why, and ` : ""}every point of check${doubtful.length ? `, and by their numbers that the holes of ${doubtful.slice(0, 20).join(", ")} are doubtful` : ""}${r.fullSheets ? ", and what fullSheets says" : ""}. Say that nobody has checked the files. Never call them ready to cut.`,
    bytes: r.bytes,
    __file: { base64: r.base64 },
    __token: handOver("export", path, a),
  };
}

export const FILE_HANDLERS: Record<string, Handler> = {
  async new_drawing(a, host) {
    onlyKeys(a, ["type", "units"], "new_drawing");
    if (a.type !== "part" && a.type !== "building") fail("'type' must be part or building");
    const names: Record<string, UnitSystem> = { imperial: "architectural", "feet and inches": "architectural", metric: "mm", millimeters: "mm", millimetres: "mm" };
    if (typeof a.units === "string" && Object.hasOwn(names, a.units)) a = { ...a, units: names[a.units] };
    // A building in feet is drawn in feet and inches, not as 12.50 ft.
    const plain = a.type === "building" && (a.units === "feet" || a.units === "inches");
    if (plain) a = { ...a, units: "architectural" };
    if (!UNIT_NAMES.includes(a.units as string)) fail(`'units' must be one of ${UNIT_NAMES.join(", ")}`);
    const units = a.units as UnitSystem;
    const metric = ["mm", "cm", "m"].includes(units);
    const scale = a.type === "part" ? 1 : metric ? 100 : 48;
    await okToDiscard(host, "start a new drawing");
    const doc = newDocument();
    store().load({ ...doc, units, standard: metric ? "ISO" : doc.standard, layers: doc.layers.map((l) => ({ ...l, scale })) });
    forgetFileHandle();
    choseUnits();
    return { ok: true, units, standard: store().doc.standard, scale: `1:${scale}`, layer: doc.layers[0].name, ...(plain ? { note: "Buildings show feet and inches (architectural). Only if the user asked for decimals: set_document {\"units\": \"feet\"}." } : {}), ...(metric ? {} : { sizes: 'A number without a unit is still mm. Write every size and position with its unit, such as "8 in" or "1 1/2 in".' }) };
  },

  async open_drawing(a, host) {
    onlyKeys(a, ["path", "_file", "_full", "_stamp"], "open_drawing");
    const path = pathArg(a, [FILE_EXT, "dxf"]);
    const f = obj(a._file, "file (the bridge didn't send it)");
    if (typeof f.base64 !== "string") fail("The bridge sent no file data");
    const bytes = fromBase64(f.base64 as string);
    if (bytes.length > MAX_OPEN_BYTES) fail("That file is too big (over 20 MB)");
    const name = baseName(path);
    if (/\.dxf$/i.test(name)) {
      let r;
      try {
        r = importDxf(decodeDxf(bytes), { keep: true });
      } catch (e) {
        if (e instanceof DxfFormatError) return fail(e.message);
        throw e;
      }
      await okToDiscard(host, `open "${path}"`);
      store().load(r.doc, { name: `${stem(name)}.${FILE_EXT}`, path: null, dirty: true });
      forgetFileHandle();
      const missing = missingPictures(r.doc);
      return { opened: name, imported: true, entities: r.doc.entities.length, warnings: r.warnings.slice(0, 20), ...(missing.length ? { missingPictures: missing.slice(0, 20) } : {}) };
    }
    let r;
    try {
      r = parseDocument(new TextDecoder("utf-8").decode(bytes));
    } catch (e) {
      return fail(`Not a TemariCad drawing: ${(e as Error).message}`);
    }
    await okToDiscard(host, `open "${path}"`);
    store().load(r.doc, { name, path: null });
    forgetFileHandle();
    if (typeof a._full === "string") rememberPlace(a._full);
    current = { path: norm(path), stamp: String(a._stamp ?? ""), loads: store().loadSeq };
    return { opened: name, entities: r.doc.entities.length, warnings: r.warnings.slice(0, 20) };
  },

  async save_drawing(a, host) {
    onlyKeys(a, ["path", "_overwrite", "_full", "_stamp"], "save_drawing");
    const path = pathArg(a, [FILE_EXT]);
    await okToOverwrite(a, host, path);
    const data = utf8(serializeDocument(store().doc));
    // Marked saved only when the bridge confirms the file is on disk, and only up to
    // this undo step: edits made meanwhile stay unsaved.
    return { saved: path, bytes: data.length, ...drawingWarnings(), __file: { base64: toBase64(data) }, __token: handOver("save", path, a) };
  },

  /** Internal (not offered to the model): the bridge wrote, or moved away, the file. */
  _mark_done(a) {
    const p = pending.get(String(a.token));
    if (!p) return fail("Unknown file step");
    pending.delete(String(a.token));
    const stamp = String(a.stamp ?? "");
    if (p.what === "delete") made.delete(p.path);
    else if (p.own) made.set(p.path, stamp);
    if (p.loads !== store().loadSeq) return { ok: true }; // another drawing was opened meanwhile
    if (p.what === "save") {
      const filePath = p.wasOpen ? store().filePath : null;
      useDocumentStore.setState({ fileName: baseName(String(a.name ?? p.path)), filePath, savedTop: p.top });
      forgetFileHandle();
      // File > Save goes on in the same file.
      if (!filePath && typeof a.full === "string") rememberPlace(a.full);
      current = { path: p.path, stamp, loads: p.loads };
      // Like File > Save: the autosaved copy is only needed for what is not on disk yet.
      if (!store().isDirty()) void clearRecovery();
    }
    // The open drawing's file is gone, so the drawing counts as unsaved.
    if (p.what === "delete" && p.wasOpen) useDocumentStore.setState({ savedTop: NEVER_SAVED });
    return { ok: true };
  },

  /** Decides only; the bridge then moves the file to the .old folder. */
  async read_panels(a, host) {
    onlyKeys(a, ["path", "page", "numbers", "only", "printed", "hole", "replace", "_file", "_full", "_stamp"], "read_panels");
    if (a.page !== undefined && !(Number.isInteger(a.page) && (a.page as number) >= 1)) fail("'page' must be a whole number from 1");
    const { version, loadSeq } = store();
    const behind = store().doc.underlay;
    let bytes: Uint8Array;
    let page = a.page as number | undefined;
    if (a.path === undefined) {
      if (!behind?.pdf) return fail("There is no PDF behind the drawing. Give path: the name of a PDF in the agent folder (see list_files).");
      const found = await findPdf(behind.pdf);
      if (!found) return fail(`"${behind.pdf.name}" was moved or changed since it was put behind the drawing. The user can choose it with Arrange > Panels from PDF, or put it in the agent folder.`);
      if (page !== undefined && page !== behind.pdf.page) return fail(`Page ${behind.pdf.page} is the one behind the drawing. Give path to read another page.`);
      page = behind.pdf.page;
      bytes = found;
    } else {
      pathArg(a, ["pdf"]);
      const f = obj(a._file, "file (the bridge didn't send it)");
      if (typeof f.base64 !== "string") fail("The bridge sent no file data");
      bytes = fromBase64(f.base64 as string);
    }
    if (!isPdf(bytes)) fail("That file is not a PDF.");
    // Opening a PDF takes its bytes away.
    const file = await openPdf(bytes.slice()).catch((e: Error) => fail(e.message));
    let read;
    try {
      if (page === undefined && file.pages > 1) fail(`The PDF has ${file.pages} pages. Say which with page.`);
      page ??= 1;
      if (page > file.pages) fail(`The PDF has only ${file.pages} page${file.pages === 1 ? "" : "s"}.`);
      const under = !!behind?.pdf && behind.pdf.page === page && isSamePdf(bytes, behind.pdf);
      if (behind && !under) fail("Another page or picture lies behind this drawing. Use new_drawing first.");
      const picture = under ? null : await file.read(page).catch((e: Error) => fail(e.message));
      read = {
        ...(await file.sheet(page).catch((e: Error) => fail(e.message))),
        ...(picture ? { picture: { image: picture.image, paper: picture.paper, ...(picture.lines ? { lines: picture.lines } : {}), pdf: pdfSource(bytes, baseName(a.path as string), typeof a._full === "string" ? a._full : null, page) } } : {}),
      };
    } finally {
      file.close();
    }
    if (store().version !== version || store().loadSeq !== loadSeq) fail("The drawing changed while the PDF was being read, so nothing was done. Try again.");
    let kept = {};
    if (a.replace === true) {
      const own = ownObjects();
      const others = store().doc.entities.filter((e) => e.tags?.includes(READ_TAG) && !own.has(e.id)).length;
      if (others) kept = await okToRemove(host, `replace ${others} object${others === 1 ? "" : "s"} that the user had read from a PDF`);
    }
    const { path: _p, page: _n, hole, _file, _full, _stamp, ...rest } = a;
    const restore = snapshotStore();
    let r: ReturnType<typeof readReport>;
    try {
      r = oneStep("panels from PDF", (run) => run("panels.read", { ...rest, ...read, ...(hole === undefined ? {} : { holes: hole }) })) as ReturnType<typeof readReport>;
    } catch (e) {
      const asked = [a.numbers, ...(Array.isArray(a.only) ? a.only : [])].filter((s) => typeof s === "string");
      const colors = await keyNames(bytes, page);
      if (colors.length > 1) return fail(`${(e as Error).message} This sheet tells its panels apart by color: use read_cut_list with "pages": [${page}] and one of these as color: ${colors.slice(0, 20).join("; ")}.`);
      return fail(`${(e as Error).message}${asked.length ? ` This tool finds panels only by the number written on them. If ${JSON.stringify(asked[0])} stands for a material or color, use read_cut_list with that color.` : ""}`);
    }
    // On a sheet that tells its panels apart by color, the few numbers are those of windows and details, and the dots are not holes.
    if (r.panels.filter((p) => p.panel).length * FEW_NUMBERED < r.panels.length) {
      const { version: made } = store();
      const colors = await keyNames(bytes, page);
      // Whatever the user did meanwhile stays.
      if (colors.length > 1 && store().version === made) {
        restore();
        fail(`Nothing was drawn. ${r.panels.length} outlines are on this page, but hardly any has a panel number: the sheet tells its panels apart by color. Use read_cut_list with "pages": [${page}] and one of these as color, then place_cut_list puts those panels on the drawing with numbers: ${colors.slice(0, 20).join("; ")}.`);
      }
    }
    rememberPdf(bytes);
    host.zoomFit();
    // A sheet can have hundreds of panels: a small model needs the counts, the doubts and enough names to go on with.
    const short = <T,>(list: T[], most: number) => (list.length > most ? { first: list.slice(0, most), more: list.length - most } : list);
    return {
      read: { panels: r.panels.length, holes: r.panels.reduce((s, p) => s + p.holes, 0) },
      scale: r.scale,
      holeKinds: r.holes,
      panels: short(togetherPanels(r.panels.map((p) => ({ mark: p.panel ?? `no number (${p.id})`, says: `${p.size}, ${p.holes} hole${p.holes === 1 ? "" : "s"}` }))), 60),
      ...(r.panels.some((p) => p.holes) && r.panels.some((p) => !p.holes) ? { withoutHoles: numbersOf(r.panels.filter((p) => !p.holes).map((p) => p.panel)) } : {}),
      next: 'copy_holes, dimension_holes and check_holes take panel numbers as they are. For the size and holes of some panels: list_entities {"panels": ["M-12", "M-14"]}. Never list all shapes.',
      doubts: short(r.doubts.map((d) => ({ ...("panels" in d ? { panels: (d.panels as string[]).length > 12 ? `${(d.panels as string[]).slice(0, 12).join(", ")} and ${(d.panels as string[]).length - 12} more` : (d.panels as string[]).join(", ") } : {}), message: d.message })), 25),
      ...(r.notes ? { notes: r.notes } : {}),
      ...(r.doubts.length ? { tellUser: "Tell the user every doubt, with its panel numbers, before anyone cuts or drills." } : {}),
      ...kept,
    };
  },

  async delete_file(a, host) {
    onlyKeys(a, ["path", "_full", "_stamp"], "delete_file");
    const path = pathArg(a, ["tcad", "dxf", "svg", "png", "pdf", "xlsx", "zip"]);
    if (host.unattended) {
      if (!isMade(path, a))
        fail(`"${path}" is not a file you made since TemariCAD was opened (or it was changed since), so it stays. (To delete it, the user can untick "Allow save & delete" and is then asked.)`);
    } else if (!(await host.confirm(`The agent wants to delete the file "${path}". It is moved to the .old folder.`))) fail("The user did not allow deleting that file.");
    return { deleted: path, __token: handOver("delete", path, a) };
  },

  async export(a, host) {
    onlyKeys(a, ["path", "format", "paper", "landscape", "fit", "scale", "layout", "whole", "_overwrite", "_full", "_stamp"], "export");
    const format = a.format;
    if (!["dxf", "svg", "png", "pdf"].includes(format as string)) fail("'format' must be dxf, svg, png or pdf");
    const path = pathArg(a, [format as string]);
    const s = store();
    if (!s.doc.entities.some((e) => e.kind !== "guide")) fail("The drawing is empty: nothing to export");
    const layout = a.layout === undefined ? null : layoutArg(s.doc, a.layout);
    if (layout) {
      if (format === "dxf") fail("'layout' is not for dxf, which always holds the drawing and every sheet");
      for (const k of ["paper", "landscape", "fit", "scale"]) if (a[k] !== undefined) fail(`'${k}' can't be used with 'layout': the sheet decides it (see set_sheet)`);
    }
    if (format !== "pdf") for (const k of ["paper", "landscape", "fit"]) if (a[k] !== undefined) fail(`'${k}' is only for pdf`);
    if (a.whole !== undefined && (format !== "dxf" || typeof a.whole !== "boolean")) fail("'whole' is true or false, and only for dxf");
    let data: Uint8Array;
    let extra: Record<string, unknown> = {};
    if (format === "dxf") {
      const words = s.doc.entities.filter((e) => e.kind === "text" || e.kind === "dimension").length;
      const holds = words ? `, with ${words} text${words === 1 ? " or dimension" : "s and dimensions"}` : "";
      const forMachine = new Set(s.doc.layers.filter((l) => l.cut).map((l) => l.id));
      if (a.whole !== true && s.doc.entities.some((e) => forMachine.has(e.layerId)))
        return fail(`No file was made. This drawing has layers for a CNC machine, and this DXF would hold the whole drawing${holds}. For the machine use export_cutting {"path": ${JSON.stringify(path)}}: it writes only the shapes to cut. Only if the user wants the whole drawing for another CAD program, call this again with whole: true.`);
      extra = { note: `This DXF holds the whole drawing${holds}. A file for a CNC machine is made with export_cutting.` };
    }
    let split: string[] = [];
    if (format === "dxf") data = utf8(exportDxf(s.doc, s.index.ctx ?? {}, { titleBlock: (l) => layoutTitle(s.doc, l) }));
    else if (format === "png") {
      if (a.scale !== undefined) fail("'scale' is not used for png");
      if (!host.renderPng) return fail("This app window can't render pictures");
      const r = await host.renderPng(3200, ...(layout ? [layout] : []));
      data = r.png;
    } else if (layout) {
      const r = exportLayout(format as "pdf" | "svg", layout.id);
      data = format === "svg" ? utf8(r.content!) : fromBase64(r.base64!);
      if (format === "pdf") extra = { pages: r.pages };
    } else if (format === "svg") {
      const scale = numArg(a, "scale", { pos: true, def: 1 });
      data = utf8(exportSvg(displayList(scale), { scale }));
    } else {
      const open = plotDefaults(a);
      const paper = PAPER_SIZES.find((p) => p.id === open.paper);
      if (!paper) return fail(`'paper' must be one of ${PAPER_SIZES.map((p) => p.id).join(", ")}`);
      if (a.landscape !== undefined && typeof a.landscape !== "boolean") fail("'landscape' must be true or false");
      if (a.fit !== undefined && typeof a.fit !== "boolean") fail("'fit' must be true or false");
      const scale = numArg(a, "scale", { pos: true, def: open.scale ?? 1 });
      const fit = a.scale === undefined && open.scale === undefined ? a.fit !== false : a.fit === true;
      const r = previewPdf({ compress: true, paper, landscape: open.landscape, fit, scale }, null);
      data = pdfBytes(r.pdf);
      extra = { pages: r.pages, paper: paper.id, scale: `1:${round(r.scale)}` };
      if (r.pages > 1) split = [`At 1:${round(r.scale)} the drawing doesn't fit on ${paper.id} paper, so it is cut into ${r.pages} pages. Leave out scale to fit it on one page, or use larger paper.`];
    }
    await okToOverwrite(a, host, path);
    return { exported: path, format, ...(layout ? { layout: layout.name } : {}), bytes: data.length, ...extra, ...drawingWarnings(true, [...(layout ? cutOff(layout) : []), ...split, ...(format === "pdf" ? untitled(layout) : [])]), __file: { base64: toBase64(data) }, __token: handOver("export", path, a) };
  },

  async export_panel_list(a, host) {
    onlyKeys(a, ["panels", "path", "_overwrite", "_full", "_stamp"], "export_panel_list");
    if (typeof a.panels !== "string" || !a.panels) return fail("'panels' must be the name of a panel layout");
    const path = pathArg(a, ["xlsx"]);
    const id = panelsId(a.panels);
    const res = execute(storeSession, "panels.export", { id });
    if (!res.ok) return fail(toolWords(res.error.message));
    const r = res.data as { format: string; sheets: string[]; bytes: number; base64: string };
    await okToOverwrite(a, host, path);
    return { exported: path, format: "xlsx", panels: a.panels, sheets: r.sheets, bytes: r.bytes, __file: { base64: r.base64 }, __token: handOver("export", path, a) };
  },

  async export_cut_list(a, host) {
    onlyKeys(a, ["path", "sheets", "_overwrite", "_full", "_stamp"], "export_cut_list");
    const path = pathArg(a, ["xlsx", "pdf"]);
    const { bytes, told } = await cutListFile(/\.pdf$/i.test(path) ? "pdf" : "xlsx", a.sheets === true);
    await okToOverwrite(a, host, path);
    return { exported: path, bytes: bytes.length, ...told, __file: { base64: toBase64(bytes) }, __token: handOver("export", path, a) };
  },

  async export_panel_cuts(a, host) {
    onlyKeys(a, ["panels", "path", "side", "units", "hole", "_overwrite", "_full", "_stamp"], "export_panel_cuts");
    if (a.panels !== undefined && (typeof a.panels !== "string" || !a.panels)) return fail("'panels' must be the name of a panel layout. Leave it out for panels from a PDF or drawn by hand");
    const path = pathArg(a, ["zip"]);
    if (a.panels === undefined) return drawnCuts(a, host, path);
    const id = panelsId(a.panels as string);
    const { side, units, hole } = a;
    const res = execute(storeSession, "panels.cut", {
      id,
      ...(side !== undefined ? { side } : {}),
      ...(units !== undefined ? { units } : {}),
      ...(hole !== undefined ? { hole } : {}),
    });
    if (!res.ok) return fail(toolWords(res.error.message));
    const r = res.data as {
      format: string;
      side: string;
      layers: string[];
      rivetHoles?: number;
      files: { name: string; width: number; height: number }[];
      warnings?: string[];
      bytes: number;
      base64: string;
    };
    await okToOverwrite(a, host, path);
    return {
      exported: path,
      format: "zip",
      panels: a.panels,
      side: r.side,
      ...(r.rivetHoles !== undefined ? { rivetHoles: r.rivetHoles } : {}),
      layers: r.layers,
      files: r.files,
      tellUser: `The files have only these layers: ${r.layers.join(", ")}. Name no others.`,
      ...(r.warnings ? { warnings: r.warnings } : {}),
      bytes: r.bytes,
      __file: { base64: r.base64 },
      __token: handOver("export", path, a),
    };
  },

  check_cutting(a) {
    onlyKeys(a, ["ids", "layers", "units", "gap", "cutter", "meant"], "check_cutting");
    const { meant: _m, ...choice } = cutUnits(a);
    const res = execute(storeSession, "cut.check", choice);
    if (!res.ok) return fail(toolWords(res.error.message));
    const r = withoutCorners(res.data as Record<string, unknown>);
    const wrong = wrongUnits(r);
    const { stops } = doubtsIn(a, r);
    if (!wrong && !stops.length) return r;
    const { ready: _, notes, problems, ...rest } = r;
    const kinds = new Set(["units", "uncut", ...stops.map((n) => n.type)]);
    const others = ((notes ?? []) as Note[]).filter((n) => !kinds.has(n.type));
    return { ready: false, problems: [...(wrong ? [{ ...wrong, message: `${wrong.message} ${REDRAW}` }] : []), ...stops, ...(problems as object[])], ...rest, ...(others.length ? { notes: others } : {}) };
  },

  async export_cutting(a, host) {
    onlyKeys(a, ["ids", "layers", "units", "gap", "cutter", "meant", "path", "_overwrite", "_full", "_stamp"], "export_cutting");
    const path = pathArg(a, ["dxf"]);
    const { ids, layers, units, gap, cutter } = cutUnits(a);
    const given = Object.fromEntries(Object.entries({ ids, layers, units, gap, cutter }).filter(([, v]) => v !== undefined));
    const res = execute(storeSession, "export.cut", given);
    if (!res.ok) return fail(toolWords(res.error.message));
    const { content, ...r } = res.data as { content: string; ready: boolean };
    const wrong = wrongUnits(r);
    if (wrong) return fail(`No file was made. ${wrong.message} ${REDRAW}`);
    const { stops, meant } = doubtsIn(a, r);
    if (stops.length) return fail(`No file was made. ${stops.map((n) => n.message).join(" ")}`);
    const tell = tellOfCut(r, meant);
    await okToOverwrite(a, host, path);
    return { exported: path, ...withoutCorners(r), ...(tell.length ? { tellUser: tell.join(" ") } : {}), ...(r.ready ? {} : { note: "Not ready to cut. Repair the problems without fixed: true and export again, or tell the user what is left." }), __file: { base64: toBase64(utf8(content)) }, __token: handOver("export", path, a) };
  },

  async export_cut_sheets(a, host) {
    onlyKeys(a, ["ids", "layers", "units", "gap", "cutter", "width", "height", "space", "margin", "turn", "copies", "plainNames", "meant", "path", "_overwrite", "_full", "_stamp"], "export_cut_sheets");
    const path = pathArg(a, ["zip"]);
    const { ids, layers, units, gap, cutter } = cutUnits(a);
    const given = Object.fromEntries(
      Object.entries({
        ids, layers, units, gap, cutter,
        width: a.width, height: a.height, space: a.space, margin: a.margin,
        turn: a.turn, copies: a.copies, plainNames: a.plainNames,
      }).filter(([, v]) => v !== undefined),
    );
    // The same stops as for export_cutting: a wrong file is no better for lying on a full sheet.
    const looked = execute(storeSession, "cut.check", Object.fromEntries(Object.entries({ ids, layers, units, gap, cutter }).filter(([, v]) => v !== undefined)));
    if (!looked.ok) return fail(toolWords(looked.error.message));
    const wrong = wrongUnits(looked.data as object);
    if (wrong) return fail(`No file was made. ${wrong.message} ${REDRAW}`);
    const { stops, meant } = doubtsIn(a, looked.data as Record<string, unknown>);
    if (stops.length) return fail(`No file was made. ${stops.map((n) => n.message).join(" ")}`);
    const tell = tellOfCut(looked.data as object, meant);
    const res = execute(storeSession, "export.cutsheets", given);
    if (!res.ok) return fail(toolWords(res.error.message));
    const { base64, ...r } = res.data as { base64: string; units: string; parts: number; sheets: { file: string; parts: number }[]; used: number; warnings?: string[] };
    await okToOverwrite(a, host, path);
    return {
      exported: path,
      ...r,
      ...(tell.length ? { tellUser: tell.join(" ") } : {}),
      note: "Parts are laid out on full sheets with one DXF per sheet and a picture of all sheets. Tell the user how many sheets were used and any warnings; the layout is good, not proven optimal.",
      __file: { base64 },
      __token: handOver("export", path, a),
    };
  },

  async compare_versions(a) {
    onlyKeys(a, ["oldPath", "newPath", "out", "scale", "_oldFile", "_newFile", "_overwrite"], "compare_versions");
    const rawOld = obj(a._oldFile, "old file (the bridge didn't send it)");
    const rawNew = obj(a._newFile, "new file (the bridge didn't send it)");
    if (typeof rawOld.base64 !== "string" || typeof rawOld.name !== "string" || typeof rawNew.base64 !== "string" || typeof rawNew.name !== "string") {
      fail("The bridge didn't send both files to compare.");
    }
    const oldBytes = fromBase64(rawOld.base64 as string);
    const newBytes = fromBase64(rawNew.base64 as string);
    const oldName = rawOld.name as string;
    const newName = rawNew.name as string;
    const wantOut = a.out !== undefined;
    const scale = a.scale !== undefined ? numArg(a, "scale") : undefined;
    if (scale !== undefined && !(scale > 0)) fail("'scale' must be above zero.");
    if (/\.pdf$/i.test(oldName) && /\.pdf$/i.test(newName)) {
      const oldPdf = await openPdf(oldBytes.slice()).catch((e: Error) => fail(e.message));
      try {
        const newPdf = await openPdf(newBytes.slice()).catch((e: Error) => fail(e.message));
        try {
          const pages = await compareFiles(oldPdf, newPdf, scale ? { scale } : {});
          const allChanges = pages.flatMap((p) => {
            if (p.now === null) return [`Page ${p.old} was removed.`];
            if (p.old === null) return [`Page ${p.now} was added.`];
            return (p.view?.changes ?? []).map((c) => `Page ${p.now} #${c.no}: ${c.text.join(" ")}`);
          });
          const notes = pages.flatMap((p) => p.view?.notes ?? []);
          const unsure = pages.some((p) => p.view?.unsure);
          const marked = wantOut ? markedPdf(newBytes, pages) : null;
          return {
            old: oldName,
            new: newName,
            pages: pages.length,
            same: allChanges.length === 0 && !unsure,
            changeCount: allChanges.length,
            changes: allChanges.slice(0, 25),
            ...(notes.length ? { notes: [...new Set(notes)].slice(0, 10) } : {}),
            ...(unsure ? { unsure: true } : {}),
            ...(marked?.notes.length ? { warnings: marked.notes } : {}),
            ...(marked ? { __file: { base64: toBase64(marked.pdf) } } : {}),
          };
        } finally {
          newPdf.close();
        }
      } finally {
        oldPdf.close();
      }
    }
    const read = readDrawings({ name: oldName, bytes: oldBytes }, { name: newName, bytes: newBytes });
    const cmp = compareDrawings(read.old, read.now);
    const allChanges = cmp.views.flatMap((v) => v.changes.map((c) => `${v.name} #${c.no}: ${c.text.join(" ")}`));
    const notes = [...read.notes, ...cmp.views.flatMap((v) => v.notes)];
    const unsure = cmp.views.some((v) => v.unsure);
    const pdf = wantOut ? markedDrawing(cmp, newName) : null;
    return {
      old: oldName,
      new: newName,
      views: cmp.views.length,
      same: allChanges.length === 0 && !unsure,
      changeCount: allChanges.length,
      changes: allChanges.slice(0, 25),
      ...(notes.length ? { notes: [...new Set(notes)].slice(0, 10) } : {}),
      ...(unsure ? { unsure: true } : {}),
      ...(pdf ? { __file: { base64: toBase64(pdf) } } : {}),
    };
  },

  async view_drawing(a, host) {
    onlyKeys(a, ["maxSize", "layout"], "view_drawing");
    const max = Math.floor(numArg(a, "maxSize", { def: 1024 }));
    if (max < 256 || max > 1600) fail("'maxSize' must be 256 to 1600");
    const layout = a.layout === undefined ? null : layoutArg(store().doc, a.layout);
    if (!host.renderPng) return fail("This app window can't render pictures");
    if (layout) {
      const { png } = await host.renderPng(max, layout);
      const { doc, index } = store();
      const spatial = buildSpatialReport(doc, index.ctx, layout);
      return {
        layout: layout.name,
        sheet: sheetInfo(doc, layout),
        viewports: layout.viewports.map((v) => viewportInfo(doc, v)),
        ...(spatial ? { spatial } : {}),
        ...drawingWarnings(true, cutOff(layout)),
        __image: { base64: toBase64(png), mimeType: "image/png" },
      };
    }
    const r = await host.renderPng(max);
    const b = r.bbox;
    const { doc, index } = store();
    const { warnings, told } = allWarnings();
    const spatial = buildSpatialReport(doc, index.ctx, null, told);
    return {
      shows: b ? { minX: round(b.minX), minY: round(b.minY), maxX: round(b.maxX), maxY: round(b.maxY) } : "empty drawing (the sheet)",
      entities: doc.entities.length,
      ...(spatial ? { spatial } : {}),
      ...warnings,
      __image: { base64: toBase64(r.png), mimeType: "image/png" },
    };
  },

  list_files() {
    return fail("list_files runs in the bridge, not the app");
  },
};
