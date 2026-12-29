// File ▸ Import PDF as Drawing: a whole page of a PDF becomes lines, shapes and texts that can be edited. The window shows
// the page and which layers it gives; nothing changes on the drawing until the button.
import { useEffect, useMemo, useRef, useState } from "react";
import { execute } from "../api/registry";
import { viewportRef } from "../canvas/controller";
import { isPdf, type PdfPicture } from "../io/pdfPage";
import { EVERY_LINE } from "../io/pdfSheet";
import { isTauri, openFile, readChosen } from "../io/platform";
import type { SheetPage } from "../kernel/sheetPage";
import { type PdfSource, printedAt } from "../kernel/underlay";
import { type Imported, PDF_TAG, drawingFromPdf } from "../state/drawingFromPdf";
import { isSamePdf, pdfSource } from "../state/ontoPdf";
import { findPdf } from "../state/originalPdf";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { PRINT_SCALES, printScaleLabel } from "../state/scales";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

export function PdfImportDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const under = useDocumentStore((s) => s.doc.underlay);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  const [pdf, setPdf] = useState<{ file: OpenPdf; bytes: Uint8Array; source: PdfSource } | null>(null);
  const [page, setPage] = useState<{ n: number; sheet: SheetPage; scales: number[]; picture: PdfPicture } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [scale, setScale] = useState(0);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState(false);
  const [done, setDone] = useState<{ created: number; notes: string[] } | null>(null);
  const gone = useRef(false);
  const open = useRef<OpenPdf | null>(null);

  const work = async (job: () => Promise<void>) => {
    setBusy(true);
    setProblem("");
    try {
      await job();
    } catch (e) {
      if (!gone.current) setProblem((e as Error).message);
    }
    if (!gone.current) setBusy(false);
  };
  const show = async (file: OpenPdf, number: number) => {
    const { sheet, scales } = await file.sheet(number, EVERY_LINE);
    const picture = await file.read(number);
    if (gone.current) return;
    setPage({ n: number, sheet, scales, picture });
    setScale(0);
    setOff(new Set());
  };
  const take = async (bytes: Uint8Array, name: string, path: string | null, number = 1) => {
    if (!isPdf(bytes)) throw new Error(`"${name}" is not a PDF.`);
    const source = pdfSource(bytes, name, path, 1);
    // Reading a PDF takes its bytes away.
    const kept = bytes.slice();
    const file = await openPdf(bytes);
    if (gone.current) return file.close();
    open.current?.close();
    open.current = file;
    setPage(null);
    setPdf({ file, bytes: kept, source });
    await show(file, Math.min(number, file.pages));
  };
  useEffect(() => {
    gone.current = false;
    // The PDF behind the drawing is the one that is meant.
    const source = useDocumentStore.getState().doc.underlay?.pdf;
    if (source)
      void work(async () => {
        const bytes = await findPdf(source);
        if (bytes && !gone.current) await take(bytes.slice(), source.name, source.path ?? null, source.page);
      });
    return () => {
      gone.current = true;
      open.current?.close();
      open.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const first = useRef(loadSeq);
  useEffect(() => {
    if (first.current !== loadSeq) onClose();
  }, [loadSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  const isUnder = !!(under?.pdf && pdf && page && under.pdf.page === page.n && isSamePdf(pdf.bytes, under.pdf));
  const printed = scale || (isUnder ? printedAt(under!) : undefined);
  const again = useMemo(() => useDocumentStore.getState().doc.entities.some((e) => e.tags?.includes(PDF_TAG)), [page]);
  // What it would give, worked out without touching the drawing.
  const read = useMemo((): { got: Imported } | { why: string } | null => {
    if (!page) return null;
    try {
      let k = 0;
      const { doc, index } = storeSession;
      return { got: drawingFromPdf(doc, index.ctx ?? {}, page.sheet, { named: page.scales, ...(printed ? { scale: printed } : {}), replace: true, onUnder: isUnder }, (kind) => `${kind}${k++}`) };
    } catch (e) {
      return { why: (e as Error).message };
    }
  }, [page, printed, isUnder]);
  const got = read && "got" in read ? read.got : null;
  const wanted = got?.layers.filter((l) => !off.has(l.name)) ?? [];
  const total = wanted.reduce((s, l) => s + l.count, 0);

  const pick = () =>
    work(async () => {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (f && !gone.current) await take(new Uint8Array(f.bytes), f.name, f.path);
    });
  const choose = (file: File | undefined) => file && work(async () => take(await readChosen(file), file.name, null));

  const put = () => {
    if (!page || !got) return;
    const r = execute(storeSession, "pdf.import", {
      sheet: page.sheet,
      scales: page.scales,
      ...(printed ? { printed } : {}),
      ...(off.size ? { only: wanted.map((l) => l.name) } : {}),
      ...(replace ? { replace } : {}),
      ...(isUnder ? { under: true } : {}),
    });
    if (!r.ok) return setProblem(r.error.message);
    const d = r.data as { created: number; notes?: string[] };
    setDone({ created: d.created, notes: d.notes ?? [] });
    viewportRef.current?.zoomFit();
  };

  const toggle = (name: string) => setOff((s) => { const next = new Set(s); if (!next.delete(name)) next.add(name); return next; });
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Import PDF as Drawing" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex w-[640px] flex-col gap-2 p-4 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <b>Import PDF as Drawing</b>
            <span className="flex gap-2">
              {!done && pdf && pdf.file.pages > 1 && (
                <select className="mac-field" aria-label="Page" disabled={busy} value={page?.n ?? 1} onChange={(e) => { const k = Number(e.target.value); void work(() => show(pdf.file, k)); }}>
                  {Array.from({ length: pdf.file.pages }, (_, i) => (
                    <option key={i} value={i + 1}>
                      Page {i + 1} of {pdf.file.pages}
                    </option>
                  ))}
                </select>
              )}
              {!done && (
                <label className="mac-btn cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); if (!busy) void pick(); } }}>
                  {busy ? "Reading…" : pdf ? "Other PDF…" : "Choose PDF…"}
                  <input type="file" accept="application/pdf,.pdf" aria-label="PDF file" disabled={busy} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
                </label>
              )}
            </span>
          </div>
          {done ? (
            <>
              <p role="status">{done.created} objects are in the drawing. One undo takes them all away.</p>
              {done.notes.map((t) => (
                <p key={t}>{t}</p>
              ))}
              <div className="flex justify-end">
                <button className="mac-btn" onClick={onClose}>
                  Close
                </button>
              </div>
            </>
          ) : (
            <>
              {!page && <p>Turns a page that a drawing program made into lines, shapes and texts you can edit, at true size. A scan can't be imported, because it is a picture without lines.</p>}
              {page && <img src={page.picture.image} alt="The page" className="max-h-[260px] w-full border border-black object-contain" />}
              {read && "why" in read && <p role="status" className="text-[#b00018]">{read.why}</p>}
              {page && (
                <label className="flex items-center gap-1">
                  Printed at
                  <select className="mac-field" aria-label="Printed at" disabled={isUnder} value={scale} onChange={(e) => setScale(Number(e.target.value))}>
                    <option value={0}>{isUnder ? "as it lies behind the drawing" : got ? `what the page says (${printScaleLabel(got.scale)})` : "what the page says"}</option>
                    {PRINT_SCALES.map(([label, k]) => (
                      <option key={label} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {got && (
                <fieldset>
                  <legend>Layers</legend>
                  <ul className="max-h-[180px] overflow-auto">
                    {got.layers.map((l) => (
                      <li key={l.name}>
                        <label className="flex items-center gap-1">
                          <input type="checkbox" checked={!off.has(l.name)} onChange={() => toggle(l.name)} />
                          <span className="flex-1">{l.name}</span>
                          <span>{l.count}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )}
              {got?.notes.map((t) => (
                <p key={t} className="text-[11px] text-[#444]">{t}</p>
              ))}
              {again && (
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                  Replace what was imported into this place before
                </label>
              )}
              <div className="flex items-center justify-end gap-2">
                <p role="alert" className="flex-1 text-[#b00018]">
                  {problem}
                </p>
                <button className="mac-btn" onClick={onClose}>
                  Cancel
                </button>
                <button className="mac-btn" disabled={busy || !got || !total} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={put}>
                  Import {total ? `${total} objects` : ""}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
