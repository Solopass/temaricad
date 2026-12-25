// Arrange ▸ Panels from PDF: reads panels and holes from a page of a PDF. First a window shows on the page what was read and
// what is not sure; nothing changes on the drawing until the button. Then a list stays at the side, to go through the doubts.
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { execute } from "../api/registry";
import { viewportRef } from "../canvas/controller";
import { isPdf } from "../io/pdfPage";
import type { PdfPicture } from "../io/pdfPage";
import { isTauri, openFile } from "../io/platform";
import { type PanelReading, type ReadDoubt, lengthText, readPanels } from "../kernel/readPanels";
import { POINT_MM, type SheetPage } from "../kernel/sheetPage";
import type { Id } from "../kernel/types";
import { type PdfSource, printedAt } from "../kernel/underlay";
import type { Vec2 } from "../kernel/vec";
import { isSamePdf, pdfSource } from "../state/ontoPdf";
import { findPdf, rememberPdf } from "../state/originalPdf";
import { openHoles } from "../state/panelHoles";
import { READ_TAG } from "../state/panelsFromPdf";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { PRINT_SCALES, printScaleLabel } from "../state/scales";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { parseLength } from "../kernel/units";
import { useEscape } from "./useEscape";
import { MAX_HOLE } from "../state/panelHoles";

const W = 720;
const H = 350;
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const some = (list: string[]) => {
  const names = [...new Set(list.map((x) => x || "no number"))];
  return names.length > 10 ? `${names.slice(0, 10).join(", ")} and ${names.length - 10} more` : names.join(", ");
};
type Told = { panels?: string[]; message: string; id?: Id; at?: Vec2 };

/** Length fields round to what the drawing shows, which turns 7/32" into 1/4". This one shows every width as it is. */
function HoleField({ label, mm, show, units, onChange }: { label: string; mm: number | null; show(mm: number): string; units: "in" | "mm"; onChange(mm: number | null): void }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (mm === null ? "" : show(mm));
  const commit = () => {
    if (text === null) return;
    setText(null);
    try {
      const v = text.trim() ? parseLength(text, units === "in" ? "inches" : "mm") : null;
      if (v === null || (v >= 1 && v <= MAX_HOLE)) onChange(v);
    } catch {
      /* the old width shows again */
    }
  };
  return (
    <label className="flex items-center gap-1">
      {label}
      <input className="mac-field w-[64px]" aria-label={label} value={shown} placeholder="not known" style={mm === null ? { borderColor: "#d6001c" } : undefined} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
    </label>
  );
}

export function PdfPanelsDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const under = useDocumentStore((s) => s.doc.underlay);
  const loadSeq = useDocumentStore((s) => s.loadSeq);
  const [pdf, setPdf] = useState<{ file: OpenPdf; bytes: Uint8Array; source: PdfSource } | null>(null);
  const [page, setPage] = useState<{ n: number; sheet: SheetPage; scales: number[]; picture: PdfPicture } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [begins, setBegins] = useState("");
  const [scale, setScale] = useState(0);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [drawn, setDrawn] = useState(false);
  const [replace, setReplace] = useState(false);
  const [cam, setCam] = useState({ k: 1, x: 0, y: 0 });
  /** After the button: what is left to look at. */
  const [done, setDone] = useState<{ panels: number; holes: number; doubts: Told[] } | null>(null);
  const gone = useRef(false);
  const open = useRef<OpenPdf | null>(null);
  const drag = useRef<{ x: number; y: number; from: typeof cam } | null>(null);
  const svg = useRef<SVGSVGElement>(null);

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
    const { sheet, scales } = await file.sheet(number);
    const picture = await file.read(number);
    if (gone.current) return;
    setPage({ n: number, sheet, scales, picture });
    setSizes({});
    setScale(0);
    const k = Math.min(W / sheet.width, H / sheet.height);
    setCam({ k, x: (W - sheet.width * k) / 2, y: (H - sheet.height * k) / 2 });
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
  // Another drawing: what was read is not in it.
  const first = useRef(loadSeq);
  useEffect(() => {
    if (first.current !== loadSeq) onClose();
  }, [loadSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Is this the page that lies behind the drawing? Then it stays as it is. */
  const isUnder = !!(under?.pdf && pdf && page && under.pdf.page === page.n && isSamePdf(pdf.bytes, under.pdf));
  const options = { named: page?.scales ?? [], ...(begins.trim() ? { numbers: begins.trim() } : {}), ...(Object.keys(sizes).length ? { holes: sizes } : {}), drawn };
  const read = useMemo((): { got: PanelReading } | { why: string } | null => {
    if (!page) return null;
    try {
      return { got: readPanels(page.sheet, { ...options, ...(scale ? { scale } : isUnder ? { scale: printedAt(under!)! } : {}) }) };
    } catch (e) {
      return { why: (e as Error).message };
    }
  }, [page, begins, scale, sizes, drawn, isUnder, under]); // eslint-disable-line react-hooks/exhaustive-deps
  const got = read && "got" in read ? read.got : null;
  const again = useMemo(() => useDocumentStore.getState().doc.entities.some((e) => e.tags?.includes(READ_TAG)), [page]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = () =>
    work(async () => {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (f && !gone.current) await take(new Uint8Array(f.bytes), f.name, f.path);
    });
  const choose = (file: File | undefined) => file && work(async () => take(new Uint8Array(await file.arrayBuffer()), file.name, null));

  const put = () => {
    if (!page || !pdf || !got) return;
    const { picture } = page;
    const r = execute(storeSession, "panels.read", {
      sheet: page.sheet,
      scales: page.scales,
      ...(options.numbers ? { numbers: options.numbers } : {}),
      ...(options.holes ? { holes: options.holes } : {}),
      ...(drawn ? { drawn } : {}),
      ...(replace ? { replace } : {}),
      ...(scale || isUnder ? { printed: got.scale } : {}),
      ...(isUnder ? {} : { picture: { image: picture.image, paper: picture.paper, ...(picture.lines ? { lines: picture.lines } : {}), pdf: { ...pdf.source, page: page.n } } }),
    });
    if (!r.ok) return setProblem(r.error.message);
    rememberPdf(pdf.bytes);
    const d = r.data as { panels: { holes: number }[]; doubts: Told[] };
    setDone({ panels: d.panels.length, holes: d.panels.reduce((s, p) => s + p.holes, 0), doubts: d.doubts });
    viewportRef.current?.zoomFit();
  };

  if (done)
    return (
      <div className="fixed right-4 top-16 z-[60]">
        <div className="mac-frame p-[3px]" role="dialog" aria-label="Panels from PDF" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
          <div className="flex max-h-[calc(100vh-96px)] w-[400px] flex-col gap-2 overflow-auto p-4 text-[12px] [&>*]:shrink-0">
            <b>
              {n(done.panels, "panel")} and {n(done.holes, "hole")} are in the drawing.
            </b>
            {done.doubts.length > 0 && <b style={{ color: "#d6001c" }}>Look at these before anyone cuts or drills:</b>}
            <ul className="flex flex-col gap-1">
              {done.doubts.map((d, i) => (
                <li key={i} className="flex items-start gap-1">
                  <span className="flex-1">
                    {d.panels && <b>{some(d.panels)}: </b>}
                    {d.message}
                  </span>
                  {(d.id || d.at) && (
                    <button className="mac-btn px-1" onClick={() => viewportRef.current?.showPlace(d.id ? [d.id] : [], d.id ? undefined : d.at)}>
                      Show
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-[#444]">Arrange ▸ Panel Holes copies hole patterns and checks them. File ▸ Save onto Copy of PDF adds what you draw to the PDF, without what was read from it.</p>
            <div className="flex justify-end gap-2">
              <button className="mac-btn" onClick={openHoles}>
                Panel Holes…
              </button>
              <button className="mac-btn" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    );

  const K = got ? got.scale * POINT_MM : 1;
  const at = (p: Vec2): Vec2 => ({ x: cam.x + (p.x / K) * cam.k, y: cam.y + (page!.sheet.height - p.y / K) * cam.k });
  const look = (d: ReadDoubt) => {
    if (!page || !d.at) return;
    const k = 1.6;
    setCam({ k, x: W / 2 - (d.at.x / K) * k, y: H / 2 - (page.sheet.height - d.at.y / K) * k });
  };
  const onWheel = (e: React.WheelEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const f = Math.exp(-e.deltaY / 400);
    const [x, y] = [e.clientX - r.left, e.clientY - r.top];
    setCam((c) => (c.k * f < 0.02 || c.k * f > 30 ? c : { k: c.k * f, x: x - (x - c.x) * f, y: y - (y - c.y) * f }));
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (d) setCam({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };
  const holes = got ? got.panels.reduce((s, p) => s + p.holes.length, 0) : 0;
  const colors = got ? [...new Set(got.kinds.map((k) => k.color))] : [];
  const doubted = new Set(got?.doubts.flatMap((d) => (d.panel === undefined ? [] : [d.panel])));
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Panels from PDF" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: W + 34 }}>
          <div className="flex items-center justify-between gap-2">
            <b>Panels from PDF</b>
            <span className="flex gap-2">
              {pdf && pdf.file.pages > 1 && (
                <select className="mac-field" aria-label="Page" disabled={busy} value={page?.n ?? 1} onChange={(e) => { const k = Number(e.target.value); void work(() => show(pdf.file, k)); }}>
                  {Array.from({ length: pdf.file.pages }, (_, i) => (
                    <option key={i} value={i + 1}>
                      Page {i + 1} of {pdf.file.pages}
                    </option>
                  ))}
                </select>
              )}
              <label className="mac-btn cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); if (!busy) void pick(); } }}>
                {busy ? "Reading…" : pdf ? "Other PDF…" : "Choose PDF…"}
                <input type="file" accept="application/pdf,.pdf" aria-label="PDF file" disabled={busy} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
            </span>
          </div>
          {!page && <p>Reads the panels, their numbers and their holes from a sheet that a drawing program made, at true size. A scan can't be read, because it is a picture without lines.</p>}
          {page && (
            <svg ref={svg} width={W} height={H} aria-label="What was read" className="border border-black" style={{ background: "#ddd", touchAction: "none", cursor: "grab" }} onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, from: cam }; svg.current?.setPointerCapture?.(e.pointerId); }} onPointerMove={onMove} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)} onWheel={onWheel}>
              <image href={page.picture.image} x={cam.x} y={cam.y} width={(page.picture.w * page.picture.paper) / POINT_MM * cam.k} height={(page.picture.h * page.picture.paper) / POINT_MM * cam.k} preserveAspectRatio="none" />
              {got?.panels.map((p, i) => (
                <path key={i} d={`M${p.ring.map((v) => { const q = at(v); return `${q.x.toFixed(1)} ${q.y.toFixed(1)}`; }).join("L")}Z`} fill={doubted.has(i) ? "#d6001c" : "#00a03c"} fillOpacity={0.15} stroke={doubted.has(i) ? "#d6001c" : "#00a03c"} strokeWidth={1.5} />
              ))}
              {got?.panels.flatMap((p, i) => p.holes.map((h, j) => { const q = at(h.at); return <circle key={`${i}-${j}`} cx={q.x} cy={q.y} r={Math.max(1.2, 3 * cam.k)} fill="none" stroke={got.kinds[h.kind].fixed ? "#0057d9" : "#e0007a"} />; }))}
              {got?.doubts.filter((d) => d.at && d.panel === undefined).map((d, i) => { const q = at(d.at!); return <circle key={`d${i}`} cx={q.x} cy={q.y} r={8} fill="none" stroke="#d6001c" strokeWidth={2} />; })}
            </svg>
          )}
          {read && "why" in read && <p role="status" className="text-[#b00018]">{read.why}</p>}
          {got && (
            <div role="status">
              <b>
                {n(got.panels.length, "panel")} and {n(holes, "hole")} read
              </b>{" "}
              at {printScaleLabel(got.scale)}. {got.dims.found ? `${n(got.dims.agree, "written size")} fit${got.dims.agree === 1 ? "s" : ""} the lines of the page${got.dims.found > got.dims.agree ? `, ${got.dims.found - got.dims.agree} ${got.dims.found - got.dims.agree === 1 ? "doesn't" : "don't"}` : ""}.` : "No written sizes were found that belong to its lines."}
            </div>
          )}
          {page && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-1" title="Only needed when other things are taken for panels.">
                Panel numbers begin with
                <input className="mac-field w-[56px]" aria-label="Panel numbers begin with" value={begins} placeholder="any" onChange={(e) => setBegins(e.target.value)} />
              </label>
              <label className="flex items-center gap-1">
                Printed at
                <select className="mac-field" aria-label="Printed at" disabled={isUnder} value={scale} onChange={(e) => setScale(Number(e.target.value))}>
                  <option value={0}>{isUnder ? "as it lies behind the drawing" : "what the page says"}</option>
                  {PRINT_SCALES.map(([label, k]) => (
                    <option key={label} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              {colors.map((c) => (
                <HoleField key={c} label={`Holes, ${c}`} mm={sizes[c] ?? got!.kinds.find((k) => k.color === c)!.size} show={(v) => lengthText(v, got!.units)} units={got!.units} onChange={(v) => setSizes((s) => { const { [c]: _old, ...rest } = s; return v ? { ...rest, [c]: v } : rest; })} />
              ))}
              <label className="flex items-center gap-1" title="Programs round lines when they print, so the written sizes are the better ones.">
                <input type="checkbox" checked={!drawn} onChange={(e) => setDrawn(!e.target.checked)} />
                Use the written sizes
              </label>
              {again && isUnder && (
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                  Replace the panels read before
                </label>
              )}
            </div>
          )}
          {got && got.doubts.length > 0 && (
            <div>
              <b style={{ color: "#d6001c" }}>Not sure about</b>
              <ul className="flex max-h-[110px] flex-col gap-1 overflow-auto">
                {got.doubts.map((d, i) => (
                  <li key={i} className="flex items-start gap-1">
                    <span className="flex-1">
                      {d.panels.length > 0 && <b>{some(d.panels)}: </b>}
                      {d.text}
                    </span>
                    {d.at && (
                      <button className="mac-btn px-1" onClick={() => look(d)}>
                        Show
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {got && (
            <details>
              <summary>All panels</summary>
              <ul className="max-h-[110px] overflow-auto">
                {got.panels.map((p, i) => (
                  <li key={i}>
                    <b>{p.mark ?? "no number"}</b>: {lengthText(p.width, got.units)} x {lengthText(p.height, got.units)}, {n(p.holes.length, "hole")}
                    {p.written.every(Boolean) ? "" : " (size from its lines)"}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {page && under && !isUnder && <p className="text-[11px] text-[#444]">What lies behind the drawing now is replaced by this page.</p>}
          <div className="flex items-center justify-end gap-2">
            <p role="alert" className="flex-1 text-[#b00018]">
              {problem}
            </p>
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={busy || !got} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={put}>
              Put in Drawing
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
