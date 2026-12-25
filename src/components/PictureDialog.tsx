// View ▸ Picture or PDF Behind Drawing. Choose a picture or a PDF page to trace over, set its true size from one known
// length, and turn the selected 3D view until its box lies on the box in the picture.
// Nothing changes on the drawing until OK, which is one undo step.
import { type PointerEvent as ReactPointerEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { cameraFor } from "../kernel/camera3d";
import { type CornerAt, type ViewMatch, boxCorners, matchView } from "../kernel/matchView";
import { pictureOf, viewSpace } from "../kernel/solidItems";
import { type OrbitView, PERSPECTIVE_VIEWS } from "../kernel/solidViews";
import { MAX_FADE, type PdfSource, type Underlay, printedAt, scaleUnderlay } from "../kernel/underlay";
import { EntityIndex } from "../kernel/spatialIndex";
import { snap } from "../kernel/snapEngine";
import { type PackedLines, linesNear } from "../kernel/underlayLines";
import type { Vec2 } from "../kernel/vec";
import { isPdf } from "../io/pdfPage";
import { isTauri, openFile } from "../io/platform";
import type { Op } from "../state/ops";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { pdfSource } from "../state/ontoPdf";
import { rememberPdf } from "../state/originalPdf";
import { readPicture } from "../state/picture";
import { PRINT_SCALES, printScaleLabel } from "../state/scales";
import { type FoundView, redrawPatch } from "../state/solidViews";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { LengthField } from "./LengthField";
import { useEscape } from "./useEscape";

const W = 720;
const H = 440;
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const FRONT = [0, 1, 5, 4];
const NOTHING = new EntityIndex([]);

export function PictureDialog({ view, onClose }: { view: FoundView | null; onClose(): void }) {
  useEscape(onClose);
  const doc = useDocumentStore((s) => s.doc);
  const [image, setImage] = useState(doc.underlayImage);
  const [u, setU] = useState<Underlay | undefined>(doc.underlay);
  const [problem, setProblem] = useState("");
  /** Two clicked points, model mm. */
  const [ends, setEnds] = useState<Vec2[]>([]);
  const [length, setLength] = useState(1000);
  const [mode, setMode] = useState<"look" | "scale" | "match">("look");
  /** The picture on screen: pixels of the window per pixel of the picture, and where its top left corner is. */
  const fit = (p: { w: number; h: number }) => {
    const k = Math.min(W / p.w, H / p.h);
    return { k, x: (W - p.w * k) / 2, y: (H - p.h * k) / 2 };
  };
  const [cam, setCam] = useState(() => (u ? fit(u) : { k: 1, x: 0, y: 0 }));

  const space = useMemo(() => (view ? viewSpace(view.recipe) : null), [view]);
  /** The piece whose corners are dragged; "" is the whole view. */
  const [part, setPart] = useState("");
  const corners = useMemo(() => (space ? boxCorners(space.parts.get(part) ?? space.all).map((c) => ({ ...c, key: `${part}/${c.name}` })) : []), [space, part]);
  const [match, setMatch] = useState<ViewMatch | null>(null);
  const [pins, setPins] = useState<Record<string, CornerAt>>({});
  const drag = useRef<{ x: number; y: number; moved: boolean; corner?: number; from: typeof cam } | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  const toScreen = (p: Vec2): Vec2 => ({ x: cam.x + ((p.x - u!.at.x) / u!.size) * cam.k, y: cam.y + (u!.h - (p.y - u!.at.y) / u!.size) * cam.k });
  const toModel = (e: { clientX: number; clientY: number }): Vec2 => {
    const r = svg.current!.getBoundingClientRect();
    return { x: u!.at.x + ((e.clientX - r.left - cam.x) / cam.k) * u!.size, y: u!.at.y + (u!.h - (e.clientY - r.top - cam.y) / cam.k) * u!.size };
  };
  const spots = (m: ViewMatch): Vec2[] => {
    const c = cameraFor(m.view, space!.all);
    return corners.map(({ p }) => {
      const q = c.project(p);
      return { x: q.x * m.k + m.dx, y: q.y * m.k + m.dy };
    });
  };
  const at = match && u ? spots(match) : [];
  const seen = useMemo(() => {
    if (!match || !space) return [];
    const c = cameraFor(match.view, space.all);
    return corners.map(({ name, p }) => {
      const n = (a: string, k: "x" | "y" | "z") => ({ x: 0, y: 0, z: 0, [k]: name.includes(a) ? -1 : 1 });
      return [n("left", "x"), n("front", "y"), n("bottom", "z")].some((d) => c.facing(d, p) > 0);
    });
  }, [match, space, corners]);

  /** The PDF that is open, the page that shows, and the scales written on it. */
  const [pdf, setPdf] = useState<{ file: OpenPdf; source: PdfSource; page: number; scales: number[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const open = useRef<OpenPdf | null>(null);
  const gone = useRef(false);
  /** What shows now, for work that takes a moment. */
  const now = useRef(u);
  now.current = u;
  /** The scale of the PDF was chosen or measured by hand, so other pages keep it. */
  const sized = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      open.current?.close();
      open.current = null;
    };
  }, []);

  const putIn = (p: { image: string; w: number; h: number; paper?: number; lines?: PackedLines; pdf?: PdfSource }, printed?: number) => {
    const u = now.current;
    const drawn = doc.layers.find((l) => l.id === doc.activeLayerId)?.scale || 1;
    const wide = viewportRef.current?.currentView();
    // A page of a PDF has a size on paper, so its scale gives its true size. Turning pages keeps the scale and the place.
    const size = p.paper ? p.paper * (printed ?? (u && printedAt(u)) ?? drawn) : (u ? u.w * u.size : 280 * drawn) / p.w;
    const mm = p.w * size;
    // Until a place or size has been settled, it lies in the middle of the view.
    const kept = doc.underlay || sized.current ? u?.at : undefined;
    setU({ at: kept ?? { x: (wide?.cx ?? 0) - mm / 2, y: (wide?.cy ?? 0) - (p.h * size) / 2 }, size, w: p.w, h: p.h, ...(p.paper ? { paper: p.paper } : {}), ...(p.pdf ? { pdf: p.pdf } : {}), ...(p.lines ? { lines: p.lines } : {}), ...(u?.noSnap ? { noSnap: true as const } : {}), fade: u?.fade ?? 0.5 });
    setImage(p.image);
    setCam(fit(p));
    setEnds([]);
    setMatch(null);
    setPins({});
    setMode("look");
    setProblem("");
  };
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
  const showPage = async (file: OpenPdf, from: PdfSource, page: number, first: boolean) => {
    const p = await file.read(page);
    if (gone.current) return;
    // The scale the page names is used, until another one was chosen or measured.
    if (first) sized.current = false;
    const source = { ...from, page };
    putIn({ ...p, pdf: source }, !sized.current && p.scales.length === 1 ? p.scales[0] : undefined);
    setPdf({ file, source, page, scales: p.scales });
  };
  /** The PDF of the page that shows, for saving the drawing onto a copy of it. */
  const chosen = useRef<Uint8Array | null>(null);
  /** The desktop app's own file window says where the file is, so that it is found again later. */
  const pick = () =>
    work(async () => {
      const f = await openFile([{ name: "Pictures and PDF", extensions: ["pdf", "png", "jpg", "jpeg", "webp", "gif", "bmp"] }]);
      const type = { 0x89: "image/png", 0xff: "image/jpeg" }[f?.bytes[0] ?? 0]; // these are kept as they are
      if (f && !gone.current) await take(new Blob([f.bytes as BlobPart], { type }), f.name, f.path);
    });
  const choose = (file: File | undefined) => file && work(() => take(file, file.name, null));
  const take = async (file: Blob, name: string, path: string | null) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Reading a PDF takes its bytes away, so what is kept is taken first.
    const source = isPdf(bytes) ? pdfSource(bytes, name, path, 1) : null;
    const copy = source && bytes.slice();
    const next = source ? await openPdf(bytes) : null;
    if (gone.current) return next?.close();
    try {
      if (next) await showPage(next, source!, 1, true);
      else {
        const p = await readPicture(file);
        if (gone.current) return;
        putIn(p);
        setPdf(null);
      }
    } catch (e) {
      next?.close();
      throw e;
    }
    if (gone.current) return next?.close();
    open.current?.close();
    open.current = next;
    chosen.current = copy;
  };

  const startMatch = () => {
    setMode("match");
    if (match || !u || !space || !view) return;
    const look: OrbitView = typeof view.recipe.view === "string" ? PERSPECTIVE_VIEWS[view.recipe.view.endsWith("left") ? "perspective-left" : "perspective-right"] : view.recipe.view;
    // The box starts in the middle of what is shown, half as large.
    const q = spots({ view: look, k: 1, dx: 0, dy: 0, off: 0 });
    const [xs, ys] = [q.map((p) => p.x), q.map((p) => p.y)];
    const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    const k = (0.5 * Math.min((W / cam.k) * u.size / w, (H / cam.k) * u.size / h));
    const mid = { x: u.at.x + ((W / 2 - cam.x) / cam.k) * u.size, y: u.at.y + (u.h - (H / 2 - cam.y) / cam.k) * u.size };
    setMatch({ view: look, k, dx: mid.x - (k * (Math.max(...xs) + Math.min(...xs))) / 2, dy: mid.y - (k * (Math.max(...ys) + Math.min(...ys))) / 2, off: 0 });
    setPins({});
  };
  /** Turns the box so that the corners put down lie where they were put; the others hold back a little. */
  const follow = (next: Record<string, CornerAt>, done: boolean) => {
    const set = Object.keys(next).length;
    const pts = [...Object.values(next), ...(set < 5 ? corners.flatMap(({ key, p }, i) => (next[key] ? [] : [{ p, at: at[i], w: 0.02 }])) : [])];
    try {
      setMatch(matchView(space!.all, pts, match!.view, !done || set < 5));
    } catch {
      /* keep the last one */
    }
  };

  const onDown = (e: ReactPointerEvent, corner?: number) => {
    if (!u) return;
    e.stopPropagation();
    drag.current = { x: e.clientX, y: e.clientY, moved: false, corner, from: cam };
    svg.current?.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !u) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3) return;
    d.moved = true;
    if (d.corner === undefined) return setCam({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
    const next = { ...pins, [corners[d.corner].key]: { p: corners[d.corner].p, at: toModel(e) } };
    setPins(next);
    follow(next, false);
  };
  /** A click beside a corner of the PDF's lines means the corner. */
  const onLine = (p: Vec2): Vec2 => snap(p, NOTHING, { modifiers: { endpoint: true, intersection: true }, tolerance: (8 / cam.k) * u!.size }, { under: linesNear({ ...u!, hidden: undefined, noSnap: undefined }) }).point;
  const onUp = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || !u) return;
    if (d.corner !== undefined && d.moved) follow(pins, true);
    else if (!d.moved && mode === "scale") setEnds((old) => [...(old.length > 1 ? [] : old), onLine(toModel(e))]);
  };
  const onWheel = (e: React.WheelEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const f = Math.exp(-e.deltaY / 400);
    const [x, y] = [e.clientX - r.left, e.clientY - r.top];
    setCam((c) => (c.k * f < 0.02 || c.k * f > 60 ? c : { k: c.k * f, x: x - (x - c.x) * f, y: y - (y - c.y) * f }));
  };

  const setScale = () => {
    if (!u || ends.length < 2 || !(length > 0)) return;
    setU(scaleUnderlay(u, ends[0], ends[1], length));
    sized.current = true;
    setEnds([]);
    setMatch(null);
    setPins({});
    setMode("look");
  };

  /** A PDF page printed at this scale. Its middle stays where it is. */
  const setScaleOf = (k: number) => {
    if (!u?.paper) return;
    sized.current = true;
    const size = u.paper * k;
    const d = (u.size - size) / 2;
    setU({ ...u, size, at: { x: u.at.x + u.w * d, y: u.at.y + u.h * d } });
    setMatch(null);
    setPins({});
  };

  // The lines of the view itself over the picture, a moment behind the hand.
  const shown = useDeferredValue(match);
  const lines = useMemo(() => {
    if (!view || !shown) return null;
    try {
      return pictureOf({ ...view.recipe, view: shown.view }).edges;
    } catch {
      return null;
    }
  }, [view, shown]);
  const down = Object.keys(pins).length;
  const used = mode === "match" && down > 0;

  const ok = () => {
    const { commit, setSelection } = useDocumentStore.getState();
    const ops: Op[] = [];
    if (JSON.stringify(u) !== JSON.stringify(doc.underlay) || image !== doc.underlayImage) {
      const swap = image !== doc.underlayImage;
      ops.push({ op: "docProps", before: { underlay: doc.underlay, ...(swap ? { underlayImage: doc.underlayImage } : {}) }, after: { underlay: u, ...(swap ? { underlayImage: image } : {}) } });
    }
    let turned: string[] | null = null;
    if (view && match && used) {
      try {
        const { patch, shapes } = redrawPatch(doc, { ...view, placement: { a: match.k, b: 0, c: 0, d: match.k, e: match.dx, f: match.dy } }, { ...view.recipe, view: match.view }, newId);
        ops.push(...patch.ops);
        turned = shapes.map((s) => s.id);
      } catch (e) {
        return setProblem((e as Error).message);
      }
    }
    if (chosen.current && u?.pdf) rememberPdf(chosen.current);
    if (ops.length) commit({ label: turned ? "Match 3D View to Picture" : "Picture Behind Drawing", ops });
    if (turned) setSelection(turned);
    onClose();
  };

  const hint = !u
    ? "Choose a photo, a scan, or a PDF of a plan someone sent you."
    : mode === "scale"
      ? "Click two points whose real distance you know, then type the distance. The wheel zooms, dragging moves the picture."
      : mode === "match"
        ? `Drag the corners of the blue box onto the same corners in the picture. ${down < 5 ? `Put down at least 5 (now ${down}); the shaded side is the front. Pick another piece when its corners are easier to see.` : `They are off by ${match!.off < 0.05 ? "nothing" : `${(match!.off / u.size).toFixed(1)} pixels`} on average.`}`
        : u.paper
          ? `${!pdf ? "" : !pdf.scales.length ? "Choose the scale the page was printed at. " : pdf.scales.length === 1 ? `The page says ${printScaleLabel(pdf.scales[0])}. ` : `The page names several scales: ${pdf.scales.map(printScaleLabel).join(", ")}. Choose the one of the plan. `}PDFs are often shrunk to fit other paper, so check it: Set True Size… with one dimension you know. It is saved with the drawing and never plotted.`
          : "It lies behind the drawing on screen, is saved with it, and is never plotted. The wheel zooms, dragging moves it here.";
  const line = (a: Vec2, b: Vec2, key: string | number, color: string, width = 1.5) => {
    const [p, q] = [toScreen(a), toScreen(b)];
    return <line key={key} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={color} strokeWidth={width} />;
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Picture behind the drawing" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: W + 34 }}>
          <div className="flex items-center justify-between gap-2">
            <b>Picture or PDF Behind Drawing</b>
            <span className="flex gap-2">
              {pdf && pdf.file.pages > 1 && (
                <span className="flex items-center gap-1">
                  <button className="mac-btn" aria-label="Page before" disabled={busy || pdf.page <= 1} onClick={() => void work(() => showPage(pdf.file, pdf.source, pdf.page - 1, false))}>
                    ◀
                  </button>
                  <select className="mac-field" aria-label="Page" disabled={busy} value={pdf.page} onChange={(e) => { const n = Number(e.target.value); void work(() => showPage(pdf.file, pdf.source, n, false)); }}>
                    {Array.from({ length: pdf.file.pages }, (_, i) => (
                      <option key={i} value={i + 1}>
                        Page {i + 1} of {pdf.file.pages}
                      </option>
                    ))}
                  </select>
                  <button className="mac-btn" aria-label="Page after" disabled={busy || pdf.page >= pdf.file.pages} onClick={() => void work(() => showPage(pdf.file, pdf.source, pdf.page + 1, false))}>
                    ▶
                  </button>
                </span>
              )}
              <label className="mac-btn cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); if (!busy) void pick(); } }}>
                {busy ? "Reading…" : u ? "Other File…" : "Choose File…"}
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,application/pdf,.pdf" aria-label="Picture file" disabled={busy} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
              {u && (
                <button className="mac-btn" disabled={busy} onClick={() => { setU(undefined); setImage(undefined); setPdf(null); setMode("look"); setMatch(null); setPins({}); }}>
                  Take Away
                </button>
              )}
            </span>
          </div>
          <svg ref={svg} width={W} height={H} aria-label="Picture" className="border border-black" style={{ background: "#ddd", touchAction: "none", cursor: mode === "scale" ? "crosshair" : "grab" }} onPointerDown={(e) => onDown(e)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => (drag.current = null)} onWheel={onWheel}>
            {u && image && <image href={image} x={cam.x} y={cam.y} width={u.w * cam.k} height={u.h * cam.k} preserveAspectRatio="none" />}
            {u && mode === "scale" && (
              <g>
                {ends.length > 1 && line(ends[0], ends[1], "l", "#d6001c")}
                {ends.map((p, i) => {
                  const q = toScreen(p);
                  return <path key={i} d={`M${q.x - 7} ${q.y}h14M${q.x} ${q.y - 7}v14`} stroke="#d6001c" strokeWidth={1.5} />;
                })}
              </g>
            )}
            {u && mode === "match" && match && (
              <g>
                {shown && lines?.map((r, i) => <path key={`v${i}`} fill="none" stroke="#e0007a" strokeWidth={0.7} d={[r.outer, ...r.holes].map((ring) => `M${ring.map((p) => { const q = toScreen({ x: p.x * shown.k + shown.dx, y: p.y * shown.k + shown.dy }); return `${q.x.toFixed(1)} ${q.y.toFixed(1)}`; }).join("L")}Z`).join("")} />)}
                <path d={`M${FRONT.map((i) => { const q = toScreen(at[i]); return `${q.x} ${q.y}`; }).join("L")}Z`} fill="#0057d9" fillOpacity={0.1} />
                {EDGES.filter(([a, b]) => seen[a] && seen[b]).map(([a, b]) => line(at[a], at[b], `${a}-${b}`, "#0057d9"))}
                {Object.entries(pins).map(([key, c]) => {
                  const q = toScreen(c.at);
                  return !corners.some((x) => x.key === key) && <circle key={key} cx={q.x} cy={q.y} r={4} fill="#0057d9" fillOpacity={0.5} />;
                })}
                {corners.map(({ name, key }, i) => {
                  const pin = pins[key];
                  if (!seen[i] && !pin) return null;
                  const q = toScreen(pin?.at ?? at[i]);
                  return <circle key={name} aria-label={name} cx={q.x} cy={q.y} r={6} fill={pin ? "#0057d9" : "#fff"} fillOpacity={0.7} stroke="#0057d9" strokeWidth={1.5} style={{ cursor: "move" }} onPointerDown={(e) => onDown(e, i)} />;
                })}
              </g>
            )}
          </svg>
          <p className="min-h-[32px] text-[11px] text-[#444]">{hint}</p>
          {u && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-1">
                Faded
                <input type="range" aria-label="Faded" min={0} max={MAX_FADE} step={0.05} style={{ width: 90 }} value={u.fade} onChange={(e) => setU({ ...u, fade: Number(e.target.value) })} />
              </label>
              <label className="flex items-center gap-1">
                <input type="checkbox" aria-label="Show it" checked={!u.hidden} onChange={(e) => { const { hidden: _h, ...rest } = u; setU(e.target.checked ? rest : { ...rest, hidden: true }); }} />
                Show it
              </label>
              {u.lines && (
                <label className="flex items-center gap-1">
                  <input type="checkbox" aria-label="Snap to its lines" checked={!u.noSnap} onChange={(e) => { const { noSnap: _n, ...rest } = u; setU(e.target.checked ? rest : { ...rest, noSnap: true }); }} />
                  Snap to its lines
                </label>
              )}
              {mode === "scale" ? (
                <span className="flex items-center gap-2">
                  <LengthField label="Real distance" value={length} min={0.001} onChange={setLength} />
                  <button className="mac-btn" disabled={ends.length < 2} onClick={setScale}>
                    Set Size
                  </button>
                </span>
              ) : (
                <button className="mac-btn" onClick={() => { setMode("scale"); setEnds([]); }}>
                  Set True Size…
                </button>
              )}
              {u.paper && mode === "look" && (
                <label className="flex items-center gap-1">
                  Printed at
                  <select className="mac-field" aria-label="Printed at" value={printScaleLabel(printedAt(u)!)} onChange={(e) => { const k = PRINT_SCALES.find(([label]) => label === e.target.value)?.[1]; if (k) setScaleOf(k); }}>
                    {!PRINT_SCALES.some(([label]) => label === printScaleLabel(printedAt(u)!)) && <option>{printScaleLabel(printedAt(u)!)}</option>}
                    {PRINT_SCALES.map(([label]) => (
                      <option key={label}>{label}</option>
                    ))}
                  </select>
                </label>
              )}
              {view && mode !== "match" && (
                <button className="mac-btn" onClick={startMatch}>
                  Match 3D View…
                </button>
              )}
              {view && mode === "match" && (
                <label className="flex items-center gap-1">
                  Corners of
                  <select className="mac-field w-[150px]" aria-label="Corners of" value={part} onChange={(e) => setPart(e.target.value)}>
                    <option value="">the whole view</option>
                    {[...space!.parts.keys()].map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!view && <span className="text-[11px] text-[#444]">Select a 3D view first to match its angle.</span>}
            </div>
          )}
          <div className="flex items-center justify-end gap-2">
            <p role="alert" className="flex-1 text-[#b00018]">
              {problem}
            </p>
            <button className="mac-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="mac-btn" disabled={busy} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={ok}>
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
