// Agent tools for files and pictures, app side. The bridge owns the disk: for
// "read" tools it passes the file in `_file` ({name, base64}); for "write" tools
// it says whether the target exists (`_overwrite`) and writes the `__file` we
// return. Paths never reach the browser's own file APIs.
import { FILE_EXT, parseDocument, serializeDocument } from "../io/nativeJson";
import { decodeDxf, exportDxf, importDxf } from "../io/dxfCodec";
import { exportSvg } from "../io/svgExporter";
import { PAPER_SIZES } from "../io/plot";
import { clearRecovery } from "../io/recovery";
import { pdfBytes } from "../io/pdfWriter";
import { displayList, forgetFileHandle, previewPdf } from "../state/fileCommands";
import { newDocument, useDocumentStore } from "../state/useDocumentStore";
import type { Patch } from "../state/ops";
import { type Args, type Handler, fail, numArg, obj, onlyKeys, round, sizeWarnings, store } from "./common";
import type { UnitSystem } from "../kernel/types";
import { UNIT_NAMES } from "./toolDefs";

const MAX_OPEN_BYTES = 20 * 1024 * 1024;

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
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

/** Ask before throwing away unsaved work. */
async function okToDiscard(host: Parameters<Handler>[1], action: string) {
  const s = store();
  if (!s.isDirty()) return;
  const ok = await host.confirm(`The agent wants to ${action}. "${s.fileName}" has unsaved changes that will be lost (it can't be undone).`);
  if (!ok) fail("The user kept the current drawing.");
}

async function okToOverwrite(a: Args, host: Parameters<Handler>[1], path: string) {
  if (a._overwrite !== true) return;
  const ok = await host.confirm(`The agent wants to overwrite the existing file "${path}".`);
  if (!ok) fail("The user did not allow overwriting that file. Use another name.");
}

let saveSeq = 0;
const pendingSaves = new Map<string, { top: Patch | null; name: string }>();

export const FILE_HANDLERS: Record<string, Handler> = {
  async new_drawing(a, host) {
    onlyKeys(a, ["type", "units"], "new_drawing");
    if (a.type !== "part" && a.type !== "building") fail("'type' must be part or building");
    if (!UNIT_NAMES.includes(a.units as string)) fail(`'units' must be one of ${UNIT_NAMES.join(", ")}`);
    const units = a.units as UnitSystem;
    const metric = ["mm", "cm", "m"].includes(units);
    const scale = a.type === "part" ? 1 : metric ? 100 : 48;
    await okToDiscard(host, "start a new drawing");
    const doc = newDocument();
    store().load({ ...doc, units, standard: metric ? "ISO" : doc.standard, layers: doc.layers.map((l) => ({ ...l, scale })) });
    forgetFileHandle();
    return { ok: true, units, standard: store().doc.standard, scale: `1:${scale}`, layer: doc.layers[0].name };
  },

  async open_drawing(a, host) {
    onlyKeys(a, ["path", "_file"], "open_drawing");
    const path = pathArg(a, [FILE_EXT, "dxf"]);
    const f = obj(a._file, "file (the bridge didn't send it)");
    if (typeof f.base64 !== "string") fail("The bridge sent no file data");
    const bytes = fromBase64(f.base64 as string);
    if (bytes.length > MAX_OPEN_BYTES) fail("That file is too big (over 20 MB)");
    await okToDiscard(host, `open "${path}"`);
    const name = baseName(path);
    if (/\.dxf$/i.test(name)) {
      const r = importDxf(decodeDxf(bytes));
      store().load(r.doc, { name: `${stem(name)}.${FILE_EXT}`, path: null, dirty: true });
      forgetFileHandle();
      return { opened: name, imported: true, entities: r.doc.entities.length, warnings: r.warnings.slice(0, 20) };
    }
    let r;
    try {
      r = parseDocument(new TextDecoder("utf-8").decode(bytes));
    } catch (e) {
      return fail(`Not a TemariCad drawing: ${(e as Error).message}`);
    }
    store().load(r.doc, { name, path: null });
    forgetFileHandle();
    return { opened: name, entities: r.doc.entities.length, warnings: r.warnings.slice(0, 20) };
  },

  async save_drawing(a, host) {
    onlyKeys(a, ["path", "_overwrite"], "save_drawing");
    const path = pathArg(a, [FILE_EXT]);
    await okToOverwrite(a, host, path);
    const data = utf8(serializeDocument(store().doc));
    // Marked saved only when the bridge confirms the file is on disk (_mark_saved),
    // and only up to this undo step: edits made meanwhile stay unsaved.
    const token = `save-${++saveSeq}`;
    pendingSaves.set(token, { top: store().undoStack.at(-1) ?? null, name: baseName(path) });
    if (pendingSaves.size > 20) pendingSaves.delete(pendingSaves.keys().next().value!);
    return { saved: path, bytes: data.length, ...sizeWarnings(), __file: { base64: toBase64(data) }, __saved: token };
  },

  /** Internal (not offered to the model): the bridge wrote a save_drawing file. */
  _mark_saved(a) {
    const p = pendingSaves.get(String(a.token));
    if (!p) return fail("Unknown save");
    pendingSaves.delete(String(a.token));
    useDocumentStore.setState({ fileName: p.name, filePath: null, savedTop: p.top });
    forgetFileHandle();
    // Like File > Save: the autosaved copy is only needed for what is not on disk yet.
    if (!store().isDirty()) void clearRecovery();
    return { ok: true };
  },

  async export(a, host) {
    onlyKeys(a, ["path", "format", "paper", "landscape", "fit", "scale", "_overwrite"], "export");
    const format = a.format;
    if (!["dxf", "svg", "png", "pdf"].includes(format as string)) fail("'format' must be dxf, svg, png or pdf");
    const path = pathArg(a, [format as string]);
    const s = store();
    if (!s.doc.entities.some((e) => e.kind !== "guide")) fail("The drawing is empty: nothing to export");
    if (format !== "pdf") for (const k of ["paper", "landscape", "fit"]) if (a[k] !== undefined) fail(`'${k}' is only for pdf`);
    let data: Uint8Array;
    let extra: Record<string, unknown> = {};
    if (format === "dxf") data = utf8(exportDxf(s.doc, s.index.ctx ?? {}));
    else if (format === "svg") {
      const scale = numArg(a, "scale", { pos: true, def: 1 });
      data = utf8(exportSvg(displayList(scale), { scale }));
    } else if (format === "png") {
      if (a.scale !== undefined) fail("'scale' is not used for png");
      if (!host.renderPng) return fail("This app window can't render pictures");
      const r = await host.renderPng(3200);
      data = r.png;
    } else {
      const paper = PAPER_SIZES.find((p) => p.id === (a.paper ?? "letter"));
      if (!paper) return fail(`'paper' must be one of ${PAPER_SIZES.map((p) => p.id).join(", ")}`);
      if (a.landscape !== undefined && typeof a.landscape !== "boolean") fail("'landscape' must be true or false");
      if (a.fit !== undefined && typeof a.fit !== "boolean") fail("'fit' must be true or false");
      const fit = a.scale === undefined ? a.fit !== false : a.fit === true;
      const r = previewPdf({ paper, landscape: a.landscape !== false, fit, scale: numArg(a, "scale", { pos: true, def: 1 }) });
      data = pdfBytes(r.pdf);
      extra = { pages: r.pages, scale: `1:${round(r.scale)}` };
    }
    await okToOverwrite(a, host, path);
    return { exported: path, format, bytes: data.length, ...extra, ...sizeWarnings(), __file: { base64: toBase64(data) } };
  },

  async view_drawing(a, host) {
    onlyKeys(a, ["maxSize"], "view_drawing");
    const max = Math.floor(numArg(a, "maxSize", { def: 1024 }));
    if (max < 256 || max > 1600) fail("'maxSize' must be 256 to 1600");
    if (!host.renderPng) return fail("This app window can't render pictures");
    const r = await host.renderPng(max);
    const b = r.bbox;
    return {
      shows: b ? { minX: round(b.minX), minY: round(b.minY), maxX: round(b.maxX), maxY: round(b.maxY) } : "empty drawing (the sheet)",
      entities: store().doc.entities.length,
      ...sizeWarnings(),
      __image: { base64: toBase64(r.png), mimeType: "image/png" },
    };
  },

  list_files() {
    return fail("list_files runs in the bridge, not the app");
  },
};
