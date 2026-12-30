// File ▸ Compare Versions: two versions of a PDF or a drawing, what is gone in red and what is new in green over the new
// one, and a list to go through. Nothing in the open drawing changes unless clouds are asked for.
import { type PointerEvent as ReactPointerEvent, memo, useEffect, useMemo, useRef, useState } from "react";
import { isPdf } from "../io/pdfPage";
import type { PdfPicture } from "../io/pdfPage";
import type { Mark } from "../io/plot";
import { isTauri, openFile, readChosen } from "../io/platform";
import { POINT_MM } from "../kernel/sheetPage";
import { LINE_HEIGHT, textLines } from "../kernel/textMetrics";
import type { BBox, CadDocument } from "../kernel/types";
import { type ComparedPages, cloudChanges, comparePair, markedDrawing, markedPdf, pairPages, pale, readDrawings } from "../state/compareFiles";
import { type ComparedDrawing, type ComparedPage, type ComparedView, changeMarks, compareDrawings } from "../state/compareVersions";
import { saveNew } from "../state/fileCommands";
import { postNotice } from "../state/notices";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { PRINT_SCALES } from "../state/scales";
import { useDocumentStore } from "../state/useDocumentStore";
import { useEscape } from "./useEscape";

type Version = { name: string; bytes: Uint8Array } | { name: string; doc: CadDocument };
type Pair = ComparedPages;
type Shows = "changes" | "new" | "old";
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const same = (f: Version) => ("doc" in f ? f.doc : f);

/** Marks as SVG, with y down. Lines keep their width however far one zooms in. */
const Marks = memo(function Marks({ marks, wide }: { marks: Mark[]; wide: number }) {
  const at = (p: { x: number; y: number }) => `${+p.x.toFixed(3)} ${+(-p.y).toFixed(3)}`;
  const lines = new Map<string, string[]>();
  const fills = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, key: string, d: string) => (to.get(key) ?? to.set(key, []).get(key)!).push(d);
  for (const m of marks) {
    if (m.t === "stroke" && m.pts.length > 1) add(lines, m.color, `M${m.pts.map(at).join("L")}${m.closed ? "Z" : ""}`);
    if (m.t === "fill") add(fills, m.color, m.rings.map((r) => `M${r.map(at).join("L")}Z`).join(""));
  }
  return (
    <>
      {[...fills].map(([c, d]) => <path key={c} d={d.join("")} fill={c} fillRule="evenodd" />)}
      {[...lines].map(([c, d]) => <path key={c} d={d.join("")} fill="none" stroke={c} strokeWidth={wide} vectorEffect="non-scaling-stroke" />)}
      {marks.map((m, i) =>
        m.t !== "text" ? null : (
          <text key={i} transform={`translate(${at(m.pos)}) rotate(${(-m.angle * 180) / Math.PI}) scale(${m.widthFactor ?? 1} 1)`} fontSize={m.height} fill={m.color} fontWeight={m.look?.bold ? 700 : 400} fontFamily="Helvetica, Arial, sans-serif" textAnchor={m.align === "center" ? "middle" : m.align === "right" ? "end" : "start"}>
            {textLines(m.str).map((l, j) => <tspan key={j} x={0} dy={j ? LINE_HEIGHT * m.height : 0}>{l}</tspan>)}
          </text>
        ),
      )}
    </>
  );
});

export function CompareDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [old, setOld] = useState<Version | null>(null);
  const [now, setNow] = useState<Version | null>(null);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [drawings, setDrawings] = useState<{ r: ComparedDrawing; notes: string[] } | null>(null);
  const [pages, setPages] = useState<Pair[] | null>(null);
  const [which, setWhich] = useState(0);
  const [shows, setShows] = useState<Shows>("changes");
  const [picked, setPicked] = useState<number | null>(null);
  const [scale, setScale] = useState(0);
  const [pictures, setPictures] = useState<Record<string, PdfPicture>>({});
  const [cam, setCam] = useState({ k: 1, x: 0, y: 0 });
  const files = useRef<{ old: OpenPdf; now: OpenPdf } | null>(null);
  /** Counts up with every new comparison, so that an older one still running stops. */
  const run = useRef(0);
  const drag = useRef<{ x: number; y: number; from: typeof cam } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const viewSize = (): [number, number] => [Math.max(360, Math.min(1000, window.innerWidth - 420)), Math.max(260, Math.min(760, window.innerHeight - 260))];
  const [[W, H], setViewSize] = useState(viewSize);
  useEffect(() => {
    const onResize = () => setViewSize(viewSize());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const closeFiles = () => {
    files.current?.old.close();
    files.current?.now.close();
    files.current = null;
  };
  useEffect(() => () => {
    run.current++;
    closeFiles();
  }, []);

  const compare = async (a: Version, b: Version) => {
    const mine = ++run.current;
    const stopped = () => run.current !== mine;
    setProblem("");
    setDrawings(null);
    setPages(null);
    setPictures({});
    setWhich(0);
    setPicked(null);
    setScale(0);
    setBusy("Comparing\u2026");
    closeFiles();
    try {
      const [p, q] = [a, b].map((f) => "bytes" in f && isPdf(f.bytes));
      if (p !== q) throw new Error("One version is a PDF and the other is a drawing. Choose two PDFs, or two drawings (DXF or .tcad).");
      await new Promise((done) => setTimeout(done, 30)); // lets the window say so first
      if (!p) {
        const r = readDrawings(same(a), same(b));
        const made = compareDrawings(r.old, r.now);
        if (!stopped()) setDrawings({ r: made, notes: r.notes });
      } else {
        // Reading a PDF takes its bytes away.
        const open = async (f: Version) => openPdf((f as { bytes: Uint8Array }).bytes.slice());
        const first = await open(a);
        const second = await open(b).catch((e) => {
          first.close();
          throw e;
        });
        if (stopped()) {
          first.close();
          second.close();
          return;
        }
        files.current = { old: first, now: second };
        const list: Pair[] = (await pairPages(first, second)).map(([o, w]) => ({ old: o, now: w, view: null }));
        for (let i = 0; i < list.length && !stopped(); i++) {
          setPages([...list]);
          setBusy(list.length > 1 ? `Comparing page ${i + 1} of ${list.length}\u2026` : "Comparing\u2026");
          const { old: o, now: w } = list[i];
          if (o !== null && w !== null) list[i] = { ...list[i], view: await comparePair(first, second, [o, w]) };
        }
        if (!stopped()) setPages(list);
      }
    } catch (e) {
      if (!stopped()) setProblem((e as Error).message);
    }
    if (!stopped()) setBusy("");
  };
  const take = (side: "old" | "now", v: Version) => {
    side === "old" ? setOld(v) : setNow(v);
    const [a, b] = side === "old" ? [v, now] : [old, v];
    if (a && b) void compare(a, b);
  };
  const pick = async (side: "old" | "now") => {
    try {
      const f = await openFile([{ name: "PDF or drawing", extensions: ["pdf", "dxf", "tcad"] }]);
      if (f) take(side, { name: f.name, bytes: new Uint8Array(f.bytes) });
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  const pair = pages?.[which] ?? null;
  const view: ComparedView | ComparedPage | null = drawings ? drawings.r.views[which] : (pair?.view ?? null);
  // The page itself, under the changes.
  const wanted = pair ? (shows === "old" ? pair.old : (pair.now ?? pair.old)) : null;
  const side = shows === "old" || (pair && pair.now === null) ? "old" : "now";
  const picture = wanted === null ? null : (pictures[`${side}${wanted}`] ?? null);
  useEffect(() => {
    const f = files.current;
    if (!f || wanted === null || picture) return;
    const mine = run.current;
    f[side].read(wanted).then(
      // Only a few are kept: each is as large as a photo.
      (p) => run.current === mine && setPictures((all) => ({ ...Object.fromEntries(Object.entries(all).slice(-3)), [`${side}${wanted}`]: p })),
      (e) => run.current === mine && setProblem((e as Error).message),
    );
  }, [wanted, side, picture, pages]); // eslint-disable-line react-hooks/exhaustive-deps

  const fitTo = (b: BBox, room = 1.05, most = Infinity) => {
    const k = Math.min(W / Math.max(1e-9, (b.maxX - b.minX) * room), H / Math.max(1e-9, (b.maxY - b.minY) * room), most);
    setCam({ k, x: W / 2 - ((b.minX + b.maxX) / 2) * k, y: H / 2 + ((b.minY + b.maxY) / 2) * k });
  };
  const box: BBox | null = view?.box ?? (picture ? { minX: 0, minY: 0, maxX: (picture.w * picture.paper) / POINT_MM, maxY: (picture.h * picture.paper) / POINT_MM } : null);
  const boxKey = box ? `${which} ${run.current} ${Math.round(box.maxX - box.minX)}` : "";
  useEffect(() => {
    if (box) fitTo(box);
  }, [boxKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const show = (i: number) => {
    const c = view?.changes[i];
    if (!c) return;
    setPicked(i);
    // As large as reads well, with what is around it.
    if (c.box) fitTo(c.box, 2.2, 3 / view!.point);
  };
  const step = (by: number) => {
    const count = view?.changes.length ?? 0;
    if (count) show(picked === null ? (by > 0 ? 0 : count - 1) : (picked + by + count) % count);
  };
  const rescale = async (k: number) => {
    setScale(k);
    const f = files.current;
    if (!f || !pair || pair.old === null || pair.now === null) return;
    const mine = run.current;
    setBusy("Comparing\u2026");
    try {
      const made = await comparePair(f.old, f.now, [pair.old, pair.now], k || undefined);
      if (run.current === mine) setPages((all) => all && all.map((p, i) => (i === which ? { ...p, view: made } : p)));
    } catch (e) {
      if (run.current === mine) setProblem((e as Error).message);
    }
    if (run.current === mine) setBusy("");
  };

  const over = useMemo(() => (view ? changeMarks(view) : []), [view]);
  const base = useMemo(() => (drawings ? pale((shows === "old" ? drawings.r.old : drawings.r.now)[which] ?? { marks: [], bbox: null }) : []), [drawings, which, shows]);
  const total = drawings ? drawings.r.views.reduce((s, v) => s + v.changes.length, 0) : (pages ?? []).reduce((s, p) => s + (p.view?.changes.length ?? 0), 0);

  const save = async () => {
    if (!now) return;
    try {
      const made = drawings ? { pdf: markedDrawing(drawings.r, now.name), notes: [] } : markedPdf((now as { bytes: Uint8Array }).bytes, pages!);
      await saveNew({ suggestedName: `${now.name.replace(/\.(pdf|dxf|tcad)$/i, "")} changes marked.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: made.pdf }, ["The new version is saved with its changes marked. Both versions stay as they are.", ...made.notes].join(" "));
    } catch (e) {
      setProblem(`Not saved. ${(e as Error).message}`);
    }
  };
  const clouds = () => {
    const s = useDocumentStore.getState();
    if (!now || !("doc" in now) || !drawings) return;
    if (s.doc !== now.doc) return setProblem("The drawing was changed since it was compared. Press This Drawing again first.");
    try {
      const made = cloudChanges(s.doc, drawings.r.views[0].changes, `CHANGES SINCE ${old!.name.replace(/\.[^.]+$/, "").toUpperCase()}`);
      s.commit(made.patch);
      postNotice(`${n(made.clouds, "cloud")} for revision ${made.no}. Undo takes them away again.`);
      onClose();
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const f = Math.exp(-e.deltaY / 400);
    const [x, y] = [e.clientX - r.left, e.clientY - r.top];
    setCam((c) => ({ k: c.k * f, x: x - (x - c.x) * f, y: y - (y - c.y) * f }));
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (d) setCam({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };
  const chooser = (which: "old" | "now", v: Version | null) => (
    <div className="flex min-w-0 items-center gap-2">
      <b className="shrink-0">{which === "old" ? "Old version" : "New version"}</b>
      <label className="mac-btn shrink-0 cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); void pick(which); } }}>
        Choose{"\u2026"}
        <input type="file" accept=".pdf,.dxf,.tcad" aria-label={which === "old" ? "Old version" : "New version"} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void readChosen(f).then((b) => take(which, { name: f.name, bytes: b })).catch((x: Error) => setProblem(x.message)); e.target.value = ""; }} />
      </label>
      {which === "now" && (
        <button className="mac-btn shrink-0" onClick={() => { const s = useDocumentStore.getState(); take("now", { name: s.fileName, doc: s.doc }); }}>
          This Drawing
        </button>
      )}
      <span className="truncate" title={v?.name}>{v?.name ?? "not chosen"}</span>
    </div>
  );
  // The old one is shown where it lies on the new one, so that nothing jumps.
  const lies = shows === "old" && view ? view.fit : { scale: 1, dx: 0, dy: 0 };
  const pageBox = picture && { w: (picture.w * picture.paper) / POINT_MM, h: (picture.h * picture.paper) / POINT_MM };
  // The picture is a whole number of pixels high and starts at the top of the page.
  const top = view && shows !== "old" ? view.box.maxY : (pageBox?.h ?? 0);
  const listed = view?.changes ?? [];
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Compare Versions" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: W + 362 }}>
          <b>Compare Versions</b>
          <div className="grid grid-cols-2 gap-4">
            {chooser("old", old)}
            {chooser("now", now)}
          </div>
          {!old || !now ? <p>Shows what changed between two versions of a sheet or a drawing: holes that moved, new sizes, other words. Choose two PDFs, or two drawings (DXF or .tcad). Scans have no lines to compare, only a picture.</p> : null}
          {problem && <p role="alert" className="text-[#b00018]">{problem}</p>}
          {(drawings || pages) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {drawings && drawings.r.views.length > 1 && (
                <select className="mac-field" aria-label="Sheet" value={which} onChange={(e) => { setWhich(Number(e.target.value)); setPicked(null); }}>
                  {drawings.r.views.map((v, i) => <option key={i} value={i}>{v.name} ({v.changes.length})</option>)}
                </select>
              )}
              {pages && pages.length > 1 && (
                <select className="mac-field" aria-label="Page" value={which} onChange={(e) => { setWhich(Number(e.target.value)); setPicked(null); setScale(0); }}>
                  {pages.map((p, i) => (
                    <option key={i} value={i}>
                      {p.now === null ? `Old page ${p.old}: gone` : p.old === null ? `Page ${p.now}: new` : `Page ${p.now}${p.old === p.now ? "" : ` (was ${p.old})`}: ${p.view ? `${p.view.changes.length}${p.view.unsure ? ", unsure" : ""}` : "\u2026"}`}
                    </option>
                  ))}
                </select>
              )}
              {(["changes", "new", "old"] as const).map((s) => (
                <label key={s} className="flex items-center gap-1">
                  <input type="radio" name="compare-shows" checked={shows === s} onChange={() => setShows(s)} />
                  {s === "changes" ? "Changes" : s === "new" ? "New alone" : "Old alone"}
                </label>
              ))}
              {pages && pair?.view && (
                <label className="flex items-center gap-1">
                  Printed at
                  <select className="mac-field" aria-label="Printed at" disabled={!!busy} value={scale} onChange={(e) => void rescale(Number(e.target.value))}>
                    <option value={0}>what the page says</option>
                    {PRINT_SCALES.map(([label, k]) => <option key={label} value={k}>{label}</option>)}
                  </select>
                </label>
              )}
              <span><b style={{ color: "#d6001c" }}>Red</b> is gone, <b style={{ color: "#0a8f3c" }}>green</b> is new.</span>
            </div>
          )}
          <div className="flex gap-3">
            <svg ref={svg} width={W} height={H} aria-label="Both versions" className="shrink-0 border border-black" style={{ background: "#ddd", touchAction: "none", cursor: "grab" }} onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, from: cam }; svg.current?.setPointerCapture?.(e.pointerId); }} onPointerMove={onMove} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)} onWheel={onWheel}>
              <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.k})`}>
                {drawings && view && <rect x={view.box.minX - 1e3 * view.point} y={-view.box.maxY - 1e3 * view.point} width={view.box.maxX - view.box.minX + 2e3 * view.point} height={view.box.maxY - view.box.minY + 2e3 * view.point} fill="#fff" />}
                <g transform={`translate(${lies.dx} ${-lies.dy}) scale(${lies.scale})`}>
                  {picture && pageBox && (
                    <>
                      <rect x={0} y={-top} width={pageBox.w} height={pageBox.h} fill="#fff" />
                      <image href={picture.image} x={0} y={-top} width={pageBox.w} height={pageBox.h} preserveAspectRatio="none" opacity={shows === "changes" ? 0.45 : 1} />
                    </>
                  )}
                  {drawings && <Marks marks={base} wide={1} />}
                </g>
                {shows === "changes" && view && <Marks marks={over} wide={1.6} />}
                {picked !== null && listed[picked]?.box && (() => { const b = listed[picked].box!; const m = 8 * view!.point; return <rect x={b.minX - m} y={-b.maxY - m} width={b.maxX - b.minX + 2 * m} height={b.maxY - b.minY + 2 * m} fill="#ffd400" fillOpacity={0.15} stroke="#0057d9" strokeWidth={2} vectorEffect="non-scaling-stroke" />; })()}
              </g>
            </svg>
            <div className="flex min-w-0 flex-1 flex-col gap-2" style={{ height: H }}>
              <div className="flex items-center justify-between gap-2">
                <b role="status">{busy || (view ? (listed.length ? n(listed.length, "change") : view.unsure ? "Can't be compared" : "Nothing changed") : pair ? (pair.old === null ? "This page is new" : "This page is gone") : "")}</b>
                {listed.length > 0 && (
                  <span className="flex gap-1">
                    <button className="mac-btn px-2" aria-label="Previous change" onClick={() => step(-1)}>{"\u25c2"}</button>
                    <button className="mac-btn px-2" aria-label="Next change" onClick={() => step(1)}>{"\u25b8"}</button>
                    <button className="mac-btn px-2" onClick={() => { setPicked(null); if (box) fitTo(box); }}>All</button>
                  </span>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                {view?.unsure && <p className="pb-1 text-[#b00018]"><b>Don't rely on this.</b> {view.notes[0]}</p>}
                <ol className="flex flex-col">
                  {listed.map((c, i) => (
                    <li key={i}>
                      <button className="w-full border-b border-[#bbb] px-1 py-1 text-left" aria-current={picked === i} style={picked === i ? { background: "#cfe0ff" } : undefined} onClick={() => show(i)}>
                        <b>{c.no}</b>{c.panels.length > 0 && <b> {c.panels.slice(0, 4).join(", ")}{c.panels.length > 4 ? ` and ${c.panels.length - 4} more` : ""}</b>}
                        {c.text.map((t, j) => <span key={j} className="block">{t}.</span>)}
                      </button>
                    </li>
                  ))}
                </ol>
                {pair?.view && pair.view.panels.length > 0 && (
                  <div className="pt-2">
                    <b>Panels that differ</b>
                    <ul>{pair.view.panels.map((t, i) => <li key={i}>{t}.</li>)}</ul>
                  </div>
                )}
                {view && <ul className="flex flex-col gap-1 pt-2 text-[11px] text-[#444]">{[...(view.unsure ? view.notes.slice(1) : view.notes), ...(which === 0 ? (drawings?.notes ?? []) : [])].map((t, i) => <li key={i}>{t}</li>)}</ul>}
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            {drawings && now && "doc" in now && <button className="mac-btn" disabled={!drawings.r.views[0].changes.some((c) => c.box)} onClick={clouds}>Put Clouds on Drawing</button>}
            <button className="mac-btn" disabled={!!busy || !total} onClick={() => void save()}>Save Marked PDF{"\u2026"}</button>
            <button className="mac-btn" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
