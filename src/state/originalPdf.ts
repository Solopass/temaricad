// File > Save onto Copy of PDF: finds the PDF behind the drawing again, and saves a copy of it with the drawing on it.
import { host } from "../api/host";
import { picturePlaces } from "../io/pictureFiles";
import { isTauri, openFile } from "../io/platform";
import { isPdf } from "../io/pdfPage";
import type { PdfSource } from "../kernel/underlay";
import { drawingPlace, saveNew } from "./fileCommands";
import { postNotice } from "./notices";
import { KEEP_ORIGINAL, drawingOntoPdf, isOriginalOf, isSamePdf, noPdfBehind } from "./ontoPdf";
import { useDocumentStore } from "./useDocumentStore";

const PDF = [{ name: "PDF", extensions: ["pdf"] }];

/** The PDF chosen last. A browser can't open a file again by itself, and one that was moved needn't be asked for twice. */
let last: Uint8Array | null = null;
export const rememberPdf = (bytes: Uint8Array | null) => void (last = bytes);

/** The file where the drawing says it is, or beside the drawing. */
async function onDisk(source: PdfSource): Promise<Uint8Array | null> {
  if (!isTauri()) return null;
  const drawing = drawingPlace();
  const places = drawing ? picturePlaces(source.path ?? source.name, drawing) : source.path ? [source.path] : [];
  if (!places.length) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return new Uint8Array(await invoke<ArrayBuffer>("read_pdf", { drawing, places }));
  } catch {
    return null; // not there any more
  }
}

/** The PDF behind the drawing when it can be had without a question and wasn't changed. */
export async function findPdf(source: PdfSource): Promise<Uint8Array | null> {
  const found = await onDisk(source);
  if (found && isSamePdf(found, source)) return found;
  return last && isSamePdf(last, source) ? last : null;
}

/** The PDF behind the drawing, and its name. Null when the person decides against it. */
async function original(source: PdfSource | undefined): Promise<{ bytes: Uint8Array; name: string } | null> {
  const found = source && (await onDisk(source));
  if (found && isSamePdf(found, source)) return { bytes: found, name: source.name };
  if (found) return (await host().confirm(`"${source.name}" was changed since you put it behind the drawing. Save your drawing onto the file as it is now? Check afterwards that everything still lies in the right place.`)) ? { bytes: found, name: source.name } : null;
  if (source && last && isSamePdf(last, source)) return { bytes: last, name: source.name };
  if (!(await host().confirm(`The drawing keeps only a picture of the PDF, so the PDF itself is needed.${source ? ` "${source.name}" was not found.` : ""} Choose it now?`))) return null;
  const f = await openFile(PDF);
  if (!f) return null;
  if (!isPdf(f.bytes)) throw new Error(`"${f.name}" is not a PDF.`);
  if (source && !isSamePdf(f.bytes, source) && !(await host().confirm(`"${f.name}" is not the same file as the one behind the drawing: it is another PDF, or another version. Save your drawing onto it anyway?`))) return null;
  rememberPdf(f.bytes);
  return { bytes: f.bytes, name: f.name };
}

let busy = false;
export async function saveOntoPdf() {
  if (busy) return;
  busy = true;
  try {
    const store = () => useDocumentStore.getState();
    const none = noPdfBehind(store().doc);
    if (none) return postNotice(`${none} View ▸ Picture or PDF Behind Drawing… does that.`, "error");
    const seq = store().loadSeq;
    const from = await original(store().doc.underlay!.pdf);
    // Another drawing was opened while a question was up.
    if (!from || store().loadSeq !== seq) return;
    const r = drawingOntoPdf(store().doc, store().index.ctx ?? {}, from.bytes);
    await saveNew(
      { suggestedName: `${from.name.replace(/\.pdf$/i, "")} with changes.pdf`, filters: PDF, data: r.pdf, keep: { is: (file) => isOriginalOf(file, r.pdf), why: KEEP_ORIGINAL } },
      ["Your drawing is on a copy of the PDF. The original stays as it is.", ...r.notes].join(" "),
    );
  } catch (e) {
    postNotice(`Not saved onto the PDF. ${(e as Error).message}`, "error");
  } finally {
    busy = false;
  }
}
