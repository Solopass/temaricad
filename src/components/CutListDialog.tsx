// Arrange ▸ Cut List from PDF: every panel of one type and color on the pages of a PDF, counted by size and numbered on the
// sheet. Nothing in the open drawing changes; what comes out is a spreadsheet and a marked copy of the PDF.
import { type PointerEvent as ReactPointerEvent, memo, useEffect, useMemo, useRef, useState } from "react";
import { type PdfPicture, isPdf } from "../io/pdfPage";
import { isTauri, openFile } from "../io/platform";
import type { Box } from "../kernel/colorFaces";
import { lengthText } from "../kernel/readPanels";
import type { Vec2 } from "../kernel/vec";
import { type CutList, type CutPage, type CutPiece, type SheetColor, areaText, colorAt, hexOf, makeCutList, readCutPage, sheetColors } from "../state/cutList";
import { CUT_WARNING, UNSURE, cutMarkedPdf, cutWorkbook, numberAt, sizePaint } from "../state/cutListFiles";
import { saveNew } from "../state/fileCommands";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { PRINT_SCALES } from "../state/scales";
import { useEscape } from "./useEscape";

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const pathOf = (ring: Vec2[]) => `M${ring.map((p) => `${+p.x.toFixed(2)} ${+(-p.y).toFixed(2)}`).join("L")}Z`;
/** Room for the message to show before the work starts. */
const breathe = () => new Promise((done) => setTimeout(done, 30));

/** The panels of a page, y down. Pointing at one leaves it out, or counts it again. */
const Panels = memo(function Panels({ list, page, picked, onPanel }: { list: CutList; page: number; picked: string | null; onPanel(p: CutPiece): void }) {
  return (
    <>
      {list.pieces.filter((p) => p.page === page).map((p) => {
        const { at, h, angle } = numberAt(p);
        const chosen = !p.out && p.id === picked;
        return (
          <g key={p.key} role="button" aria-label={`${p.out ? "Not counted" : p.id} on page ${page}`} style={{ cursor: "pointer" }} onClick={() => onPanel(p)}>
            <path d={pathOf(p.ring)} fill={p.out ? "#888" : sizePaint(list, p.id)} fillOpacity={p.out ? 0.35 : chosen ? 0.85 : 0.5} stroke={p.doubt && !p.out ? UNSURE : "#0b2e83"} strokeWidth={chosen ? 4 : p.doubt && !p.out ? 2.5 : 1} vectorEffect="non-scaling-stroke">{p.doubt && <title>{p.doubt}</title>}</path>
            {!p.out && <text transform={`translate(${at.x} ${-at.y}) rotate(${(-angle * 180) / Math.PI})`} dy={0.36 * h} fontSize={h} fontWeight={700} fontFamily="Helvetica, Arial, sans-serif" textAnchor="middle" fill="#0b2e83">{p.id}</text>}
          </g>
        );
      })}
    </>
  );
});

export function CutListDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array; pages: number } | null>(null);
  const [pages, setPages] = useState<CutPage[]>([]);
  const [wanted, setWanted] = useState<number[]>([]);
  const [shown, setShown] = useState(1);
  const [pictures, setPictures] = useState<Record<number, PdfPicture>>({});
  const [color, setColor] = useState<SheetColor | null>(null);
  const [pointed, setPointed] = useState<SheetColor[]>([]);
  const [name, setName] = useState("");
  const [scale, setScale] = useState(0);
  /** Areas switched by hand, by their letter, and panels left out, by their key. */
  const [areas, setAreas] = useState<Record<string, boolean>>({});
  const [without, setWithout] = useState<string[]>([]);
  const [also, setAlso] = useState<string[]>([]);
  const [list, setList] = useState<CutList | null>(null);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [cam, setCam] = useState({ k: 1, x: 0, y: 0 });
  const open = useRef<OpenPdf | null>(null);
  /** Counts up with every new file, so that reading an older one stops. */
  const run = useRef(0);
  const drag = useRef<{ x: number; y: number; from: typeof cam; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [W, H] = useMemo(() => [Math.max(360, Math.min(1000, window.innerWidth - 480)), Math.max(260, Math.min(760, window.innerHeight - 270))], []);

  useEffect(() => () => {
    run.current++;
    open.current?.close();
    open.current = null;
  }, []);

  const read = async (pdf: OpenPdf, numbers: number[], have: CutPage[], mine: number) => {
    const all = [...have];
    try {
      for (const k of numbers) {
        if (all.some((p) => p.page === k)) continue;
        setBusy(`Reading page ${k}\u2026`);
        await breathe();
        const p = await readCutPage(pdf, k);
        if (run.current !== mine) return;
        all.push(p);
        all.sort((a, b) => a.page - b.page);
        setPages([...all]);
      }
    } catch (e) {
      if (run.current === mine) setProblem((e as Error).message);
    }
    if (run.current === mine) setBusy("");
  };
  const take = async (bytes: Uint8Array, title: string) => {
    const mine = ++run.current;
    setProblem("");
    setBusy("Opening\u2026");
    try {
      if (!isPdf(bytes)) throw new Error(`"${title}" is not a PDF.`);
      // Reading a PDF takes its bytes away.
      const kept = bytes.slice();
      const pdf = await openPdf(bytes);
      if (run.current !== mine) return pdf.close();
      open.current?.close();
      open.current = pdf;
      setFile({ name: title, bytes: kept, pages: pdf.pages });
      setPages([]);
      setPictures({});
      setColor(null);
      setPointed([]);
      setList(null);
      setName("");
      setScale(0);
      setShown(1);
      // A long set takes a while, so it starts with the first page.
      const first = pdf.pages <= 6 ? Array.from({ length: pdf.pages }, (_, i) => i + 1) : [1];
      setWanted(first);
      await read(pdf, first, [], mine);
    } catch (e) {
      if (run.current === mine) {
        setProblem((e as Error).message);
        setBusy("");
      }
    }
  };
  const pick = async () => {
    try {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (f) await take(new Uint8Array(f.bytes), f.name);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  const use = (k: number, on: boolean) => {
    const next = on ? [...wanted, k].sort((a, b) => a - b) : wanted.filter((q) => q !== k);
    setWanted(next);
    // Letters of areas count through all pages, so they start over.
    setAreas({});
    setPicked(null);
    if (on && open.current && !busy) void read(open.current, next, pages, run.current);
  };

  const used = useMemo(() => pages.filter((p) => wanted.includes(p.page)), [pages, wanted]);
  const reading = !!busy && !busy.startsWith("Counting");
  const colors = useMemo(() => (reading ? [] : sheetColors(used)), [used, reading]);
  const same = (a: SheetColor | null, b: SheetColor) => !!a && a.name === b.name && hexOf(a.rgb) === hexOf(b.rgb);
  const choices = [...colors, ...pointed.filter((p) => !colors.some((c) => same(p, c)))];
  const choose = (c: SheetColor) => {
    setColor(c);
    setName(c.name ?? "");
    setAreas({});
    setWithout([]);
    setAlso([]);
    setPicked(null);
  };
  useEffect(() => {
    if (!color || !used.length || reading) return;
    let old = false;
    setBusy("Counting\u2026");
    setProblem("");
    void breathe().then(() => {
      if (old) return;
      try {
        const off = Object.keys(areas).filter((a) => !areas[a]);
        const on = Object.keys(areas).filter((a) => areas[a]);
        setList(makeCutList(used, color, { ...(scale ? { scale } : {}), skip: off, keep: on, without, also }));
      } catch (e) {
        setList(null);
        setProblem((e as Error).message);
      }
      setBusy("");
    });
    return () => {
      old = true;
      setBusy((b) => (b.startsWith("Counting") ? "" : b));
    };
  }, [color, used, scale, areas, without, also, reading]); // eslint-disable-line react-hooks/exhaustive-deps

  const picture = pictures[shown];
  useEffect(() => {
    const pdf = open.current;
    if (!pdf || !file || picture) return;
    const mine = run.current;
    pdf.read(shown).then(
      // Only a few are kept: each is as large as a photo.
      (p) => run.current === mine && setPictures((all) => ({ ...Object.fromEntries(Object.entries(all).slice(-3)), [shown]: p })),
      (e) => run.current === mine && setProblem((e as Error).message),
    );
  }, [shown, file, picture]);
  const paper = pages.find((p) => p.page === shown)?.sheet;
  const fitTo = (b: Box, room = 1.03, most = Infinity) => {
    const k = Math.min(W / Math.max(1, (b.maxX - b.minX) * room), H / Math.max(1, (b.maxY - b.minY) * room), most);
    setCam({ k, x: W / 2 - ((b.minX + b.maxX) / 2) * k, y: H / 2 + ((b.minY + b.maxY) / 2) * k });
  };
  const whole = () => paper && fitTo({ minX: 0, minY: 0, maxX: paper.width, maxY: paper.height });
  const jump = useRef<Box | null>(null);
  useEffect(() => {
    if (jump.current) fitTo(jump.current, 3, 6);
    else whole();
    jump.current = null;
  }, [shown, paper]); // eslint-disable-line react-hooks/exhaustive-deps
  const lookAt = (page: number, box: Box) => {
    if (page === shown) return fitTo(box, 3, 6);
    jump.current = box;
    setShown(page);
  };

  const showSize = (id: string) => {
    setPicked(id);
    const mine = list!.pieces.filter((p) => !p.out && p.id === id);
    if (mine.length && !mine.some((p) => p.page === shown)) setShown(mine[0].page);
  };
  const toggle = (p: CutPiece) => {
    if (drag.current?.moved || busy) return;
    const area = list!.areas.find((a) => a.letter === p.area)!;
    // One panel of an area that is left out: count the area.
    if (area.out) setAreas((a) => ({ ...a, [p.area]: true }));
    else if (p.out && !without.includes(p.key)) setAlso((w) => [...w, p.key]);
    else setWithout((w) => (w.includes(p.key) ? w.filter((k) => k !== p.key) : [...w, p.key]));
  };
  /** Pointing at the page chooses the color there, as long as none is chosen. */
  const pointAt = (e: React.MouseEvent) => {
    if (drag.current?.moved || color || busy) return;
    const p = used.find((q) => q.page === shown);
    if (!p) return;
    const r = svg.current!.getBoundingClientRect();
    const c = colorAt(p, { x: (e.clientX - r.left - cam.x) / cam.k, y: -(e.clientY - r.top - cam.y) / cam.k });
    if (!c) return setProblem("There is no color at that place.");
    setPointed([c]);
    choose(c);
  };
  const onWheel = (e: React.WheelEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const f = Math.exp(-e.deltaY / 400);
    const [x, y] = [e.clientX - r.left, e.clientY - r.top];
    setCam((c) => ({ k: c.k * f, x: x - (x - c.x) * f, y: y - (y - c.y) * f }));
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !e.buttons) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moved = true;
    setCam({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };

  const title = name.trim() || (color ? (color.name ?? hexOf(color.rgb)) : "");
  const save = async (what: "list" | "pdf") => {
    if (!file || !list) return;
    const stem = `${file.name.replace(/\.pdf$/i, "")} ${title}`.replace(/[\\/:*?"<>|#]+/g, " ").replace(/\s+/g, " ").trim();
    try {
      if (what === "list") await saveNew({ suggestedName: `${stem} cut list.xlsx`, filters: [{ name: "Excel", extensions: ["xlsx"] }], data: cutWorkbook(list, title) });
      else {
        const made = cutMarkedPdf(file.bytes, list, title);
        await saveNew({ suggestedName: `${stem} marked up.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: made.pdf }, ["A copy with the panels numbered is saved. The PDF itself stays as it is.", ...made.notes].join(" "));
      }
    } catch (e) {
      setProblem(`Not saved. ${(e as Error).message}`);
    }
  };

  const say = (mm: number) => (list ? lengthText(mm, list.units) : "");
  const gone = list?.pieces.filter((p) => without.includes(p.key)).length ?? 0;
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Cut List from PDF" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: W + 432 }}>
          <b>Cut List from PDF</b>
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <label className="mac-btn shrink-0 cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); void pick(); } }}>
              Choose PDF{"\u2026"}
              <input type="file" accept=".pdf" aria-label="PDF" style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.arrayBuffer().then((b) => take(new Uint8Array(b), f.name)); e.target.value = ""; }} />
            </label>
            <span className="max-w-[320px] truncate" title={file?.name}>{file?.name ?? "not chosen"}</span>
            {file && file.pages > 1 && (
              <>
                <label className="flex items-center gap-1">
                  Show page
                  <select className="mac-field" aria-label="Show page" value={shown} onChange={(e) => setShown(Number(e.target.value))}>
                    {Array.from({ length: file.pages }, (_, i) => <option key={i} value={i + 1}>{i + 1}{wanted.includes(i + 1) ? "" : " (not counted)"}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={wanted.includes(shown)} disabled={!!busy} onChange={(e) => use(shown, e.target.checked)} />
                  Count this page
                </label>
              </>
            )}
            {file && (
              <label className="flex items-center gap-1">
                Scale
                <select className="mac-field" aria-label="Scale" disabled={!!busy} value={scale} onChange={(e) => setScale(Number(e.target.value))}>
                  <option value={0}>what the sizes say</option>
                  {PRINT_SCALES.map(([label, k]) => <option key={label} value={k}>{label}</option>)}
                </select>
              </label>
            )}
          </div>
          {!file && <p>Counts the panels of one type and color on a panel sheet and makes a list to cut or order from: one number for each size, how many, and their area. Works with PDFs from a drawing program. A scan has no lines to measure.</p>}
          {problem && <p role="alert" className="text-[#b00018]">{problem}</p>}
          <div className="flex gap-3">
            <svg ref={svg} width={W} height={H} aria-label="The page" className="shrink-0 border border-black" style={{ background: "#ddd", touchAction: "none", cursor: color ? "grab" : "crosshair" }} onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, from: cam, moved: false }; }} onPointerMove={onMove} onClick={pointAt} onWheel={onWheel}>
              <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.k})`}>
                {paper && <rect x={0} y={-paper.height} width={paper.width} height={paper.height} fill="#fff" />}
                {paper && picture && <image href={picture.image} x={0} y={-paper.height} width={paper.width} height={paper.height} preserveAspectRatio="none" />}
                {list && <Panels list={list} page={shown} picked={picked} onPanel={toggle} />}
                {list?.areas.filter((a) => a.page === shown && a.pieces).map((a) => <text key={a.letter} x={(a.box.minX + a.box.maxX) / 2} y={-a.box.maxY - 6 / cam.k} fontSize={14 / cam.k} fontWeight={700} textAnchor="middle" fill="#b00018" stroke="#fff" strokeWidth={4 / cam.k} paintOrder="stroke">{a.letter}{a.out ? " (not counted)" : ""}</text>)}
              </g>
            </svg>
            <div className="flex min-w-0 flex-1 flex-col gap-2" style={{ height: H }}>
              {file && (
                <div className="flex shrink-0 flex-col gap-1">
                  <b>Type and color</b>
                  <div className="max-h-[132px] overflow-auto border border-[#bbb] p-1">
                    {choices.map((c, i) => (
                      <label key={i} className="flex items-center gap-2">
                        <input type="radio" name="cut-color" disabled={!!busy} checked={same(color, c)} onChange={() => choose(c)} />
                        <span className="inline-block h-3 w-5 shrink-0 border border-black" style={{ background: hexOf(c.rgb) }} />
                        <span className="truncate" title={c.name ?? ""}>{c.name ?? "a color without a name"}</span>
                      </label>
                    ))}
                    {!busy && !color && <p className="text-[11px] text-[#444]">{choices.length ? "Or click a panel on the page." : "No color key was found. Click a panel on the page to choose its color."}</p>}
                  </div>
                  {color && (
                    <span className="flex items-center gap-2">
                      <label className="flex min-w-0 flex-1 items-center gap-1">Name <input className="mac-field min-w-0 flex-1" aria-label="Name" value={name} placeholder={hexOf(color.rgb)} onChange={(e) => setName(e.target.value)} /></label>
                      <button className="mac-btn px-2" disabled={!!busy} onClick={() => { setColor(null); setList(null); setPointed([]); setPicked(null); }}>Other Color</button>
                    </span>
                  )}
                </div>
              )}
              <b role="status">{busy || (list ? `${n(list.count, "panel")}, ${n(list.sizes.length, "size")}, ${areaText(list.face, list.units)}${list.joint ? ` (${areaText(list.cover, list.units)} of wall with joints)` : ""}` : "")}</b>
              {list && (
                <div className="min-h-0 flex-1 overflow-auto">
                  {list.areas.filter((a) => a.pieces).length > 1 && (
                    <div className="pb-2">
                      <b>Areas to count</b>
                      {list.areas.filter((a) => a.pieces).map((a) => (
                        <span key={a.letter} className="flex items-center gap-1">
                          <input type="checkbox" aria-label={`Area ${a.letter}`} disabled={!!busy} checked={!a.out} onChange={(e) => setAreas((all) => ({ ...all, [a.letter]: e.target.checked }))} />
                          <button className="text-left underline" onClick={() => lookAt(a.page, a.box)}>{a.letter}, page {a.page}: {n(a.pieces, "panel")}, {areaText(a.face, list.units)}</button>
                        </span>
                      ))}
                    </div>
                  )}
                  <table className="w-full text-left">
                    <thead><tr><th>Panel</th><th>Width</th><th>Height</th><th className="text-right">Count</th><th className="text-right">Area</th></tr></thead>
                    <tbody>
                      {list.sizes.map((s) => (
                        <tr key={s.id} className="cursor-pointer border-b border-[#ddd]" aria-selected={picked === s.id} title={[s.words, s.written === "written" ? "Both sizes are written on the sheet." : "Measured from the lines, where no size is written."].filter(Boolean).join(". ")} style={picked === s.id ? { background: "#cfe0ff" } : undefined} onClick={() => showSize(s.id)}>
                          <td><b>{s.id}</b>{s.rect ? "" : " *"}{s.unsure ? <span style={{ color: UNSURE }} title={`Not sure about ${n(s.unsure, "panel")}`}> ?</span> : null}</td><td>{say(s.width)}</td><td>{say(s.height)}</td><td className="text-right">{s.count}</td><td className="text-right">{areaText(s.face * s.count, list.units)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {list.sizes.some((s) => !s.rect) && <p className="pt-1 text-[11px] text-[#444]">* notched or slanted. The spreadsheet says how.</p>}
                  <p className="pt-1 text-[11px] text-[#444]">{list.sizes.some((s) => s.unsure) ? "Red outline and ?: not sure, see below. " : ""}Click a panel on the page to leave it out, or to count it again.{gone ? ` ${n(gone, "panel")} left out.` : ""}</p>
                  <div className="pt-2">
                    <b>To check</b>
                    <ul className="flex flex-col gap-1">
                      <li>{CUT_WARNING}</li>
                      {list.checks.map((c, i) => <li key={i}>{c.box && c.page ? <button className="text-left underline" onClick={() => lookAt(c.page!, c.box!)}>{c.text}</button> : c.text}</li>)}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button className="mac-btn" disabled={!paper} onClick={() => void whole()}>Whole Page</button>
            <button className="mac-btn" disabled={!!busy || !list?.count} onClick={() => void save("list")}>Save Spreadsheet{"\u2026"}</button>
            <button className="mac-btn" disabled={!!busy || !list?.count} onClick={() => void save("pdf")}>Save Marked PDF{"\u2026"}</button>
            <button className="mac-btn" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
