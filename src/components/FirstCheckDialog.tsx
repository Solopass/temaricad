// Arrange ▸ First Check of a PDF: what to know about a new set of sheets, where it is, and the questions to send.
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { type PdfPicture, isPdf } from "../io/pdfPage";
import { isTauri, openFile, readChosen } from "../io/platform";
import type { Box } from "../kernel/colorFaces";
import { type CutPage, readCutPage } from "../state/cutList";
import { saveNew } from "../state/fileCommands";
import { CHECK_WARNING, type Finding, type FirstCheck, USUAL_QUESTIONS, firstCheck, questionsText } from "../state/firstCheck";
import { firstCheckPdf, paintOf, tagsOn } from "../state/firstCheckFiles";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { useEscape } from "./useEscape";

/** Room for the message to show before the work starts. */
const breathe = () => new Promise((done) => setTimeout(done, 30));

export function FirstCheckDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array; pages: number } | null>(null);
  const [pages, setPages] = useState<CutPage[]>([]);
  const [asked, setAsked] = useState("");
  const [usual, setUsual] = useState(false);
  const [result, setResult] = useState<FirstCheck | null>(null);
  /** The questions once they were changed by hand. */
  const [own, setOwn] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(1);
  const [pictures, setPictures] = useState<Record<number, PdfPicture>>({});
  const [picked, setPicked] = useState<{ no: number; place: number } | null>(null);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [cam, setCam] = useState({ k: 1, x: 0, y: 0 });
  const open = useRef<OpenPdf | null>(null);
  /** Counts up with every new file, so that reading an older one stops. */
  const run = useRef(0);
  const drag = useRef<{ x: number; y: number; from: typeof cam } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [[W, H], setBox] = useState<[number, number]>(() => [Math.max(360, Math.min(1000, window.innerWidth - 480)), Math.max(260, Math.min(760, window.innerHeight - 230))]);
  useEffect(() => {
    const onResize = () => setBox([Math.max(360, Math.min(1000, window.innerWidth - 480)), Math.max(260, Math.min(760, window.innerHeight - 230))]);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => () => {
    run.current++;
    open.current?.close();
    open.current = null;
  }, []);

  const check = async (all: CutPage[], total: number, mine: number) => {
    setBusy("Checking\u2026");
    await breathe();
    if (run.current !== mine) return;
    setResult(firstCheck(all, asked, total));
    setOwn(null);
    setCopied(false);
    setPicked(null);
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
      setResult(null);
      setPicked(null);
      setShown(1);
      const all: CutPage[] = [];
      for (let k = 1; k <= pdf.pages; k++) {
        setBusy(`Reading page ${k} of ${pdf.pages}\u2026`);
        await breathe();
        const p = await readCutPage(pdf, k);
        if (run.current !== mine) return;
        all.push(p);
        setPages([...all]);
      }
      await check(all, pdf.pages, mine);
    } catch (e) {
      if (run.current === mine) setProblem((e as Error).message);
    }
    if (run.current === mine) setBusy("");
  };
  const again = async () => {
    const mine = run.current;
    setProblem("");
    try {
      await check(pages, file!.pages, mine);
    } catch (e) {
      setProblem((e as Error).message);
    }
    if (run.current === mine) setBusy("");
  };
  const pick = async () => {
    try {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (f) await take(new Uint8Array(f.bytes), f.name);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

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
    if (jump.current) fitTo(jump.current, 3, 3);
    else whole();
    jump.current = null;
  }, [shown, paper]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Goes to the finding, and at the next click to its next place. */
  const show = (f: Finding) => {
    if (!f.places.length) return setPicked({ no: f.no, place: 0 });
    const place = picked?.no === f.no ? (picked.place + 1) % f.places.length : 0;
    setPicked({ no: f.no, place });
    const { page, box } = f.places[place];
    const all = pages.find((p) => p.page === page)!.sheet;
    const target = box.maxX - box.minX > 0.95 * all.width ? null : box;
    if (page !== shown) {
      jump.current = target;
      setShown(page);
    } else if (target) fitTo(target, 3, 3);
    else whole();
  };
  const onWheel = (e: React.WheelEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const f = Math.exp(-e.deltaY / 400);
    const [x, y] = [e.clientX - r.left, e.clientY - r.top];
    setCam((c) => ({ k: c.k * f, x: x - (x - c.x) * f, y: y - (y - c.y) * f }));
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (d && e.buttons) setCam({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };

  const message = own ?? (result && file ? questionsText(result.findings, file.name, usual ? USUAL_QUESTIONS : []) : "");
  /** What was changed by hand stays. */
  const askUsual = (on: boolean) => {
    setUsual(on);
    setCopied(false);
    if (own !== null) setOwn(on ? [own.trimEnd(), ...USUAL_QUESTIONS].join("\n") : own.split("\n").filter((l) => !USUAL_QUESTIONS.some((q) => l.endsWith(q))).join("\n"));
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      setProblem("The questions could not be copied. Select the text and press Ctrl+C.");
    }
  };
  const save = async () => {
    if (!file || !result) return;
    try {
      const made = firstCheckPdf(file.bytes, result.findings);
      await saveNew({ suggestedName: `${file.name.replace(/\.pdf$/i, "")} first check.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: made.pdf }, ["A copy with the places marked is saved. The PDF itself stays as it is.", ...made.notes].join(" "));
    } catch (e) {
      setProblem(`Not saved. ${(e as Error).message}`);
    }
  };

  const group = (title: string, fs: Finding[]) => fs.length > 0 && (
    <div className="pb-2">
      <b>{title}</b>
      <ul className="flex flex-col gap-1">
        {fs.map((f) => (
          <li key={f.no}>
            <button className="flex w-full gap-2 p-1 text-left" aria-pressed={picked?.no === f.no} style={picked?.no === f.no ? { background: "#cfe0ff" } : undefined} onClick={() => show(f)}>
              <span className="h-fit shrink-0 px-1 font-bold text-white" style={{ background: paintOf(f) }}>{f.no}</span>
              <span>{f.text}{picked?.no === f.no && f.places.length > 1 ? <i> Place {picked.place + 1} of {f.places.length}, click for the next.</i> : null}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="First Check of a PDF" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: W + 432 }}>
          <b>First Check of a PDF</b>
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <label className="mac-btn shrink-0 cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); void pick(); } }}>
              Choose PDF{"\u2026"}
              <input type="file" accept=".pdf" aria-label="PDF" style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void readChosen(f).then((b) => take(b, f.name)).catch((x: Error) => setProblem(x.message)); e.target.value = ""; }} />
            </label>
            <span className="max-w-[320px] truncate" title={file?.name}>{file?.name ?? "not chosen"}</span>
            {file && file.pages > 1 && (
              <label className="flex items-center gap-1">
                Show page
                <select className="mac-field" aria-label="Show page" value={shown} onChange={(e) => setShown(Number(e.target.value))}>
                  {Array.from({ length: file.pages }, (_, i) => { const sheet = result?.pages.find((p) => p.page === i + 1)?.sheet; return <option key={i} value={i + 1}>{i + 1}{sheet ? ` (${sheet})` : ""}</option>; })}
                </select>
              </label>
            )}
            <b role="status">{busy || (result ? (result.findings.length ? `${result.findings.filter((f) => f.ask).length} to ask, ${result.findings.filter((f) => !f.ask).length} to know` : "Nothing found") : "")}</b>
          </div>
          {!file && <p>Run this first on a new set of sheets. It says what to know before you count or cut anything, and writes the questions for whoever gave you the job.</p>}
          {problem && <p role="alert" className="text-[#b00018]">{problem}</p>}
          <div className="flex gap-3">
            <svg ref={svg} width={W} height={H} aria-label="The page" className="shrink-0 border border-black" style={{ background: "#ddd", touchAction: "none", cursor: "grab" }} onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, from: cam }; }} onPointerUp={() => { drag.current = null; }} onPointerMove={onMove} onWheel={onWheel}>
              <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.k})`}>
                {paper && <rect x={0} y={-paper.height} width={paper.width} height={paper.height} fill="#fff" />}
                {paper && picture && <image href={picture.image} x={0} y={-paper.height} width={paper.width} height={paper.height} preserveAspectRatio="none" />}
                {paper && result && tagsOn(result.findings, shown, paper).map((t, i) => (
                  <g key={i} opacity={picked && picked.no !== t.no ? 0.45 : 1}>
                    {t.box && <rect x={t.box.minX} y={-t.box.maxY} width={t.box.maxX - t.box.minX} height={t.box.maxY - t.box.minY} fill="none" stroke={t.color} strokeWidth={picked?.no === t.no ? 4 : 2} vectorEffect="non-scaling-stroke" />}
                    {/* Large enough to read however small the page is shown. */}
                    <g transform={`translate(${t.at.x} ${-t.at.y}) scale(${Math.max(1, 14 / t.h / cam.k)})`}>
                      <rect x={0} y={-t.h} width={t.w} height={t.h} fill={t.color} />
                      <text x={t.w / 2} y={-0.243 * t.h} fontSize={0.714 * t.h} fontWeight={700} fontFamily="Helvetica, Arial, sans-serif" textAnchor="middle" fill="#fff">{t.no}</text>
                    </g>
                  </g>
                ))}
              </g>
            </svg>
            <div className="flex min-w-0 flex-1 flex-col gap-2" style={{ height: H }}>
              <label className="flex shrink-0 flex-col gap-1">
                <b>What the job giver wrote</b>
                <textarea className="mac-field resize-none" style={{ height: 60 }} aria-label="What the job giver wrote" value={asked} placeholder={'Paste it here, such as: Oak panels 48" x 24", start with M-12'} onChange={(e) => setAsked(e.target.value)} />
              </label>
              <button className="mac-btn shrink-0 self-start" disabled={!!busy || !result} onClick={() => void again()}>Check Again</button>
              {result && (
                <>
                  <div className="min-h-0 flex-1 overflow-auto border border-[#bbb] p-2">
                    {group("To ask", result.findings.filter((f) => f.ask))}
                    {group("To know", result.findings.filter((f) => !f.ask))}
                    <p className="text-[11px] text-[#444]">{CHECK_WARNING}</p>
                  </div>
                  <div className="flex shrink-0 flex-col gap-1">
                    <span className="flex items-center justify-between gap-2">
                      <b>Questions to send</b>
                      <label className="flex items-center gap-1"><input type="checkbox" aria-label="Also ask the usual questions" checked={usual} onChange={(e) => askUsual(e.target.checked)} />Also ask the usual questions</label>
                    </span>
                    <textarea className="mac-field resize-none" style={{ height: 130 }} aria-label="Questions to send" value={message} placeholder="Nothing to ask." onChange={(e) => { setOwn(e.target.value); setCopied(false); }} />
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button className="mac-btn" disabled={!paper} onClick={() => void whole()}>Whole Page</button>
            <button className="mac-btn" disabled={!result?.findings.some((f) => f.places.length)} onClick={() => void save()}>Save Marked PDF{"\u2026"}</button>
            <button className="mac-btn" disabled={!message.trim()} onClick={() => void copy()}>{copied ? "Copied" : "Copy Questions"}</button>
            <button className="mac-btn" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
