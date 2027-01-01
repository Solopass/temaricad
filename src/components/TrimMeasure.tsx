// Measuring the runs of a trim estimate on a page of the PDF: click both ends of a run, then its joints. Points snap to the
// lines of the page. Every measured run stays on the page in the color of its profile, so that nothing is counted twice.
import { useEffect, useRef, useState } from "react";
import type { PdfPicture } from "../io/pdfPage";
import type { SheetUnits } from "../kernel/sheetDims";
import { ENDS, type TrimEnd, type TrimRunTyped, type TrimTyped, trimLength } from "../kernel/trim";
import { type MarkPoint, POINT_MM, type TrimMark, applyMark, measured, measuredText, riseFactor, snapOn } from "../kernel/trimMeasure";
import { type PageLine, unpackLines } from "../kernel/underlayLines";
import type { OpenPdf } from "../state/pdfFile";
import { PRINT_SCALES } from "../state/scales";
import { profileColor, runLabel, scaleName } from "../state/trimMarks";

interface Props {
  pdf: OpenPdf;
  trim: TrimTyped;
  units: SheetUnits;
  /** The run to measure first. Null: the next one without a length, or a new one. */
  start: number | null;
  onRuns(runs: TrimRunTyped[]): void;
  onClose(): void;
}
/** How near a click has to be to a line or corner to take it, and how near to a run to be its joint, in screen pixels. */
const SNAP = 9;
const ON_RUN = 16;

export function TrimMeasure({ pdf, trim, units, start, onRuns, onClose }: Props) {
  const first = start !== null ? trim.runs[start] : undefined;
  const [page, setPage] = useState(first?.at?.page ?? trim.runs.find((r) => r.at)?.at?.page ?? 1);
  const [shown, setShown] = useState<{ n: number; picture: PdfPicture; lines: PageLine[] } | null>(null);
  const [problem, setProblem] = useState("");
  const [chosen, setChosen] = useState<Record<number, number>>({});
  const [current, setCurrent] = useState<number | null>(start);
  /** The first end, while the second is not clicked yet. */
  const [pending, setPending] = useState<MarkPoint | null>(null);
  const [scaling, setScaling] = useState<MarkPoint[] | null>(null);
  const [real, setReal] = useState("");
  const [zoom, setZoom] = useState(0);
  const [mouse, setMouse] = useState<MarkPoint | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const reading = useRef(0);

  useEffect(() => {
    const mine = ++reading.current;
    setShown(null);
    setProblem("");
    setPending(null);
    setScaling(null);
    pdf.read(page).then(
      (picture) => {
        if (reading.current !== mine) return;
        setShown({ n: page, picture, lines: picture.lines ? unpackLines(picture.lines) : [] });
        setZoom((z) => z || Math.min(1, ((box.current?.clientWidth || 900) - 20) / picture.w));
      },
      (x: Error) => reading.current === mine && setProblem(x.message),
    );
  }, [pdf, page]);

  const named = shown?.picture.scales ?? [];
  const onPage = trim.runs.map((r, i) => ({ r, i })).filter((q) => q.r.at?.page === page);
  const scale = chosen[page] ?? onPage.at(-1)?.r.at!.scale ?? (named.length === 1 ? named[0] : undefined);
  /** Points of the PDF for one pixel of the picture. */
  const perPixel = shown ? shown.picture.paper / POINT_MM : 1;
  const toPixel = ([x, y]: MarkPoint) => [x / perPixel, y / perPixel] as const;
  const run = current === null ? undefined : trim.runs[current];
  const mark = run?.at?.page === page ? run.at : undefined;
  const others = scale === undefined ? [] : onPage.filter((q) => Math.abs(q.r.at!.scale - scale) > 1e-6);

  const put = (i: number, next: TrimRunTyped) => onRuns(trim.runs.map((q, k) => (k === i ? next : q)));
  const setRun = (part: Partial<TrimRunTyped>) => current !== null && put(current, { ...run!, ...part });
  const setMark = (next: TrimMark) => {
    if (current !== null) put(current, applyMark(run!, next, units, true));
  };

  /** A new run after the ones there are, or the first that has nothing yet. */
  const blankRun = () => {
    const at = trim.runs.findIndex((r) => !r.length.trim() && !r.at);
    return at >= 0 ? at : trim.runs.length;
  };
  const newName = () => {
    let k = 1;
    while (trim.runs.some((r) => r.name === `Run ${k}`)) k++;
    return `Run ${k}`;
  };
  const measureRun = (a: MarkPoint, b: MarkPoint) => {
    const i = current ?? blankRun();
    const last = trim.runs.at(-1);
    const base: TrimRunTyped = trim.runs[i] ?? { building: last?.building ?? trim.buildings[0].name, name: newName(), profile: last?.profile ?? trim.profiles[0].name, length: "", ends: ["", ""] };
    const next = applyMark(base, { page, ends: [a, b], scale: scale!, ...(base.at?.rise ? { rise: base.at.rise } : {}) }, units, true);
    onRuns(i < trim.runs.length ? trim.runs.map((q, k) => (k === i ? next : q)) : [...trim.runs, next]);
    setCurrent(i);
  };

  /** The point of the PDF under the pointer, on a line of the page where one is near. */
  const pointAt = (x: React.MouseEvent): MarkPoint => {
    const r = (x.currentTarget as Element).getBoundingClientRect();
    const raw = { x: (x.clientX - r.left) / zoom, y: (x.clientY - r.top) / zoom };
    const p = x.shiftKey ? raw : snapOn(shown!.lines, raw, SNAP / zoom);
    return [+(p.x * perPixel).toFixed(2), +(p.y * perPixel).toFixed(2)];
  };
  const click = (x: React.MouseEvent) => {
    if (!shown) return;
    setProblem("");
    const p = pointAt(x);
    if (scaling) return setScaling(scaling.length === 1 ? [scaling[0], p] : [p]);
    if (scale === undefined) return setProblem(named.length > 1 ? "This page names several scales. Choose the one of this view, or measure it." : "Set the scale of this page first: choose it, or press Measure the Scale.");
    if (!mark) {
      if (!pending) return setPending(p);
      if (Math.hypot(p[0] - pending[0], p[1] - pending[1]) < 2) return;
      setPending(null);
      return measureRun(pending, p);
    }
    // A joint has to lie on the run, or it is meant for something else.
    const [a, b] = mark.ends.map(toPixel);
    const [px, py] = toPixel(p);
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const long = Math.hypot(dx, dy) || 1;
    const t = ((px - a[0]) * dx + (py - a[1]) * dy) / long;
    if (Math.abs((px - a[0]) * dy - (py - a[1]) * dx) / long > ON_RUN / zoom || t <= 0 || t >= long) return setProblem("That is not on this run. For another run, press Next Run first.");
    setMark({ ...mark, joints: [...(mark.joints ?? []), p] });
  };

  const undo = () => {
    setProblem("");
    if (scaling) return setScaling(scaling.length > 1 ? scaling.slice(0, 1) : null);
    if (pending) return setPending(null);
    if (!mark || current === null) return;
    if (mark.joints?.length) return setMark({ ...mark, joints: mark.joints.slice(0, -1) });
    const { at: _gone, ...rest } = run!;
    put(current, { ...rest, length: "", pieces: mark.typed ? rest.pieces : "" });
    setPending(mark.ends[0]);
  };
  const next = () => {
    setCurrent(null);
    setPending(null);
    setProblem("");
  };
  const applyScale = () => {
    const [a, b] = scaling!;
    let mm: number;
    try {
      mm = trimLength(real, units, "Real length");
    } catch (x) {
      return setProblem((x as Error).message);
    }
    const drawn = Math.hypot(b[0] - a[0], b[1] - a[1]) * POINT_MM;
    if (!(mm > 0 && drawn > 0)) return setProblem("Type the real length between the two points.");
    setChosen({ ...chosen, [page]: +(mm / drawn).toFixed(4) });
    setScaling(null);
    setReal("");
  };
  const rise = run?.at?.rise ?? "";
  const setRise = (text: string) => {
    if (!mark || current === null) return;
    const { rise: _old, ...rest } = mark;
    const with_: TrimMark = text ? { ...rest, rise: text } : rest;
    try {
      riseFactor(text);
    } catch {
      // Kept as typed until it can be read.
      return put(current, { ...run!, at: with_ });
    }
    setMark(with_);
  };

  const live = (() => {
    const from = scaling?.length === 1 ? scaling[0] : pending;
    if (!from || !mouse) return "";
    const drawn = Math.hypot(mouse[0] - from[0], mouse[1] - from[1]) * POINT_MM;
    return scaling || scale === undefined ? "" : measuredText(drawn * scale, units);
  })();
  const todo = scaling
    ? scaling.length < 2 ? `Click ${scaling.length ? "the other end" : "one end"} of a length that is written on the page.` : "Type the length that is written there."
    : scale === undefined ? "First set the scale of this page."
      : mark ? "Click each joint on this run. When it has them all, press Next Run."
        : pending ? "Click the right end of the run." : "Click the left end of a run.";

  const dot = (p: MarkPoint, color: string, key: string) => {
    const [x, y] = toPixel(p);
    return <circle key={key} cx={x} cy={y} r={4 / zoom} fill={color} />;
  };
  return (
    <div className="flex h-full flex-col gap-2" aria-label="Measure on the PDF">
      <span className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1">Page
          <select className="mac-field" aria-label="Page" value={page} onChange={(x) => { setPage(Number(x.target.value)); setCurrent(null); }}>
            {Array.from({ length: pdf.pages }, (_, i) => <option key={i} value={i + 1}>{i + 1} of {pdf.pages}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1">Scale
          <select className="mac-field" aria-label="Scale" value={scale ?? ""} onChange={(x) => { const v = Number(x.target.value); if (v) setChosen({ ...chosen, [page]: v }); }}>
            <option value="">not set</option>
            {scale !== undefined && !PRINT_SCALES.some(([, k]) => Math.abs(k - scale) < 1e-6) && <option value={scale}>{scaleName(scale)} (measured)</option>}
            {PRINT_SCALES.map(([name, k]) => <option key={name} value={k}>{name}{named.some((s) => Math.abs(s - k) < 1e-6) ? " (on this page)" : ""}</option>)}
          </select>
        </label>
        <button className="mac-btn px-2" onClick={() => { setPending(null); setScaling(scaling ? null : []); }}>{scaling ? "Stop Measuring the Scale" : "Measure the Scale"}</button>
        <button className="mac-btn px-2" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.05, z / 1.4))}>{"\u2212"}</button>
        <button className="mac-btn px-2" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(4, z * 1.4))}>+</button>
        <button className="mac-btn px-2" onClick={undo}>Take Back Last Point</button>
        <button className="mac-btn px-2" onClick={next}>Next Run</button>
        <button className="mac-btn px-2" onClick={onClose}>Done Measuring</button>
      </span>
      {others.length > 0 && <span><button className="mac-btn px-2" onClick={() => onRuns(trim.runs.map((r) => (r.at?.page === page ? applyMark(r, { ...r.at, scale: scale! }, units) : r)))}>Use this scale for all {onPage.length} runs on this page</button></span>}
      {scaling?.length === 2 && (
        <span className="flex items-center gap-2">
          <label className="flex items-center gap-1">Real length <input className="mac-field" style={{ width: 90 }} aria-label="Real length" value={real} onChange={(x) => setReal(x.target.value)} onKeyDown={(x) => { if (x.key === "Enter") applyScale(); }} /></label>
          <button className="mac-btn px-2" onClick={applyScale}>Set Scale</button>
        </span>
      )}
      {run && (
        <span className="flex flex-wrap items-center gap-2">
          <b>This run:</b>
          <select className="mac-field" aria-label="Building of this run" value={run.building} onChange={(x) => setRun({ building: x.target.value })}>{trim.buildings.map((b) => <option key={b.name}>{b.name}</option>)}</select>
          <input className="mac-field" style={{ width: 100 }} aria-label="Name of this run" value={run.name} onChange={(x) => setRun({ name: x.target.value })} />
          <select className="mac-field" aria-label="Profile of this run" value={run.profile} onChange={(x) => setRun({ profile: x.target.value })}>{trim.profiles.map((p) => <option key={p.name}>{p.name}</option>)}</select>
          {[0, 1].map((side) => (
            <label key={side} className="flex items-center gap-1">{side ? "Right end" : "Left end"}
              <select className="mac-field" aria-label={`${side ? "Right" : "Left"} end of this run`} value={run.ends?.[side] ?? ""} onChange={(x) => setRun({ ends: [0, 1].map((k) => (k === side ? (x.target.value as TrimEnd | "") : (run.ends?.[k] ?? ""))) })}><option value="">not said</option>{ENDS.map((end) => <option key={end} value={end}>{end}</option>)}</select>
            </label>
          ))}
          <label className="flex items-center gap-1" title="Only for a sloped edge that the drawing shows straight on, so that it looks shorter than it is">Rise in 12 <input className="mac-field" style={{ width: 46 }} aria-label="Rise of this run" value={rise} disabled={!mark} placeholder="none" onChange={(x) => setRise(x.target.value)} /></label>
          <b>{run.length}</b>
          {mark && measured({ ...mark, rise: undefined }).joints.length > 0 && <span>panels: {run.pieces}</span>}
        </span>
      )}
      <span role="status" className="flex flex-wrap gap-3"><b>{todo}</b>{live && <span>{live}</span>}<span className="text-[#444]">Hold Shift to click beside a line.</span></span>
      {problem && <b role="alert" style={{ color: "#d6001c" }}>{problem}</b>}
      {shown && !shown.lines.length && <span className="text-[#444]">This page has no lines to snap to (a scan or a picture), so click carefully.</span>}
      <div ref={box} className="min-h-[240px] flex-1 overflow-auto border border-[#888] bg-[#ddd]">
        {!shown && !problem && <b className="p-2" role="status">Drawing the page{"\u2026"}</b>}
        {shown && (
          <div className="relative" style={{ width: shown.picture.w * zoom, height: shown.picture.h * zoom }}>
            <img src={shown.picture.image} alt={`Page ${shown.n}`} draggable={false} style={{ width: "100%", height: "100%", maxWidth: "none" }} />
            <svg className="absolute left-0 top-0 cursor-crosshair select-none" aria-label="Runs on the page" width={shown.picture.w * zoom} height={shown.picture.h * zoom} viewBox={`0 0 ${shown.picture.w} ${shown.picture.h}`} onClick={click} onMouseMove={(x) => (pending || scaling?.length === 1 ? setMouse(pointAt(x)) : undefined)}>
              {onPage.map(({ r, i }) => {
                const [a, b] = r.at!.ends.map(toPixel);
                const color = profileColor(trim, r.profile);
                const on = i === current;
                return (
                  <g key={i}>
                    <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={color} strokeWidth={(on ? 5 : 3) / zoom} opacity={0.75} />
                    {r.at!.ends.map((p, k) => dot(p, color, `e${k}`))}
                    {r.at!.joints?.map((p, k) => dot(p, "#000", `j${k}`))}
                    <text x={(a[0] + b[0]) / 2} y={(a[1] + b[1]) / 2 - 6 / zoom} textAnchor="middle" fontSize={12 / zoom} fontWeight={on ? 700 : 400} fill={color} stroke="#fff" strokeWidth={3 / zoom} paintOrder="stroke">{r.building}: {runLabel(r)}</text>
                  </g>
                );
              })}
              {[...(scaling ?? []), ...(pending ? [pending] : [])].map((p, k) => dot(p, "#000", `p${k}`))}
              {mouse && (pending || scaling?.length === 1) && <line x1={toPixel(scaling?.[0] ?? pending!)[0]} y1={toPixel(scaling?.[0] ?? pending!)[1]} x2={toPixel(mouse)[0]} y2={toPixel(mouse)[1]} stroke="#000" strokeWidth={1 / zoom} strokeDasharray={`${6 / zoom}`} />}
            </svg>
          </div>
        )}
      </div>
      <span className="text-[11px] text-[#444]">{trim.profiles.map((p) => <span key={p.name} className="mr-3" style={{ color: profileColor(trim, p.name) }}>{"\u25a0"} {p.name}</span>)}{scale !== undefined && `Scale ${scaleName(scale)}.`}</span>
    </div>
  );
}
