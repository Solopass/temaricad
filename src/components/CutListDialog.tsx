// Arrange ▸ Cut List from PDF: every panel of one type and color on the pages of a PDF, counted by size and numbered on the
// sheet. What comes out is a spreadsheet and a marked copy of the PDF. Sizes and panels that were read wrong are corrected
// here by clicking them; the corrections are the commands cutlist.*, and the open drawing keeps them.
//
// File ▸ Panel Job is the same window with `guided`: the parts come step by step (state/jobSteps), from the PDF through the
// questions to the cutting files, and its questions are shown before anything is saved.
import { type MutableRefObject, type PointerEvent as ReactPointerEvent, memo, useEffect, useMemo, useRef, useState } from "react";
import { type PdfPicture, isPdf } from "../io/pdfPage";
import { isTauri, openFile, readChosen } from "../io/platform";
import type { Box } from "../kernel/colorFaces";
import { lengthText, unreadable } from "../kernel/readPanels";
import type { Vec2 } from "../kernel/vec";
import { execute } from "../api/commands";
import { type CutFixes, type CutFold, type CutHardware, type CutStock, type Side, type SiteSize, SECOND, SIDES, firstOf, fixesOf, middleOf, panelAt, samePanel, secondOf, trimOf } from "../kernel/cutFixes";
import { parseLength } from "../kernel/units";
import { pdfPrint } from "../io/pdfStamp";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import { type ColorList, type CutList, type CutLists, type CutListOptions, type CutPage, type CutPiece, NO_KEY, type SheetColor, areaText, colorAt, colorNamed, foldText, hexOf, makeCutList, namedColors, oneOfAll, readCutPage, sheetColors, togetherLists, wordsOf } from "../state/cutList";
import { CUT_WARNING, UNSURE, allWorkbook, cutMarkedPdf, cutWorkbook, fileStem, numberAt, sizePaint } from "../state/cutListFiles";
import { edgeLines, sidesText } from "../state/edgeParts";
import { type StockCount, stockSoon } from "../state/cutStock";
import { stockPdf } from "../state/cutStockFiles";
import { type JobDone, SUMMARY_FILE, bendIn } from "../state/panelJob";
import { type PanelState, STATES } from "../state/openQuestions";
import { STEPS, type StepId, releaseText, rowKey, rowsNow, stepsNow, unsettled } from "../state/jobSteps";
import { type JobFile, CUTS_FILE, type JobInput, type ListRun, type SavedJob, countJob, jobZip, readJobZip, rulesOf, runJob } from "../state/jobFile";
import { type Recut, recutJob, recutZip } from "../state/recut";
import { type JobInHand, type OpenedJob, goingOn, inHand, newVersion, numbersOf, type HandedPdf, openJobFolder, openSavedJob, rulesToFixes, switchJob, today } from "../state/savedJob";
import { host } from "../api/host";
import { JobAnswers } from "./JobAnswers";
import { CutSheets, LeftoverPieces } from "./ShopStock";
import type { CutSheet, Leftover } from "../state/fullSheets";
import { ApprovalAnswers, type SignedCopy } from "./ApprovalAnswers";
import { type Approval, tidy, withSet } from "../state/approval";
import { ApprovalStep, filledIn, rememberCompany, rememberedCompany } from "./ApprovalStep";
import { JobKind, JobQuestions, JobSteps, ReleasePanels, StateLegend, statePaint, stepTodo } from "./JobGuide";
import { RecutPanels } from "./RecutPanels";
import { PdfButton } from "./PdfButton";
import { SiteSizes } from "./SiteSizes";
import { spanPlace } from "../state/siteFiles";
import { spanPoint } from "../state/siteSpans";
import { MEASURE_FILE, type NumberedSpan, type SpanNumber } from "../state/siteSizes";
import { addReport } from "../state/carryJob";
import { drawArgs, numbersOn } from "../state/cutPanels";
import { saveNew } from "../state/fileCommands";
import { APPROVAL_FILE, type ApprovalInfo } from "../state/approvalSet";
import { detailPages } from "../state/approvalDetails";
import { postNotice } from "../state/notices";
import { viewportRef } from "../canvas/controller";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { PRINT_SCALES } from "../state/scales";
import { useEscape } from "./useEscape";

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const pathOf = (ring: Vec2[]) => `M${ring.map((p) => `${+p.x.toFixed(2)} ${+(-p.y).toFixed(2)}`).join("L")}Z`;
/** Room for the message to show before the work starts. */
const breathe = () => new Promise((done) => setTimeout(done, 30));

const NO_SPANS: SpanNumber[] = [];
const NO_SITES: SiteSize[] = [];
const NO_ROWS: ReadonlySet<string> = new Set();
/** The panels of a page, y down. */
const Panels = memo(function Panels({ list, page, picked, chosen: one, states, onPanel }: { list: CutList; page: number; picked: string | null; chosen: string | null; /** Then the colors say what waits, not which size it is. */ states: Map<string, PanelState> | null; onPanel(p: CutPiece): void }) {
  return (
    <>
      {list.pieces.filter((p) => p.page === page).map((p) => {
        const { at, h, angle } = numberAt(p);
        const chosen = one ? p.key === one : !p.out && p.id === picked;
        return (
          <g key={p.key} role="button" aria-label={`${p.out ? "Not counted" : p.id} on page ${page}`} style={{ cursor: "pointer" }} onClick={() => onPanel(p)}>
            <path d={pathOf(p.ring)} fill={p.out ? "#888" : states ? statePaint(states.get(p.key)) : sizePaint(list, p.id)} fillOpacity={p.out ? 0.35 : chosen ? 0.85 : 0.5} stroke={p.doubt && !p.out ? UNSURE : p.hand && !p.out ? "#007a33" : "#0b2e83"} strokeWidth={chosen ? 4 : (p.doubt || p.hand) && !p.out ? 2.5 : 1} vectorEffect="non-scaling-stroke">{p.doubt && <title>{p.doubt}</title>}</path>
            {!p.out && <text transform={`translate(${at.x} ${-at.y}) rotate(${(-angle * 180) / Math.PI})`} dy={0.36 * h} fontSize={h} fontWeight={700} fontFamily="Helvetica, Arial, sans-serif" textAnchor="middle" fill="#0b2e83">{p.id}</text>}
          </g>
        );
      })}
    </>
  );
});

/** Edges in the words of the command. Empty: nobody said. */
const edgesWord = (v?: Side[] | "shared") => (v === undefined ? "" : v === "shared" ? v : !v.length ? "none" : v.length === SIDES.length ? "all" : v.join(","));
/** Folded edges, waste, the full sheets, profile and fasteners, as whoever gave the job said. Left empty they are not known, and the list says so. */
function Extras({ fold, bend, waste, stock, hardware, units, all, busy, onSet, onProblem, flush }: { /** In the Panel Job window: sets what is typed before another step is shown. False: it can't be read. */ flush?: MutableRefObject<(() => boolean) | null>; fold: CutFold | null; bend?: number; waste: number | null; stock: CutStock | null; hardware: CutHardware; units: "in" | "mm"; all: boolean; busy: boolean; onSet(args: Record<string, unknown>): boolean; onProblem(text: string): void }) {
  const small = (v?: number) => (v === undefined ? "" : v ? lengthText(v, units) : "0");
  const show = () => ({ ...Object.fromEntries(SIDES.map((k) => [k, fold ? small(firstOf(fold, k)) : ""])), ...Object.fromEntries(SIDES.map((k) => [SECOND[k], small(secondOf(fold, k) || undefined)])), bend: small(bend), waste: waste === null ? "" : String(waste), wide: stock ? lengthText(stock.width, units) : "", long: stock ? lengthText(stock.height, units) : "", gap: small(stock?.gap), margin: stock?.margins ? SIDES.map((k) => `${k}=${small(stock.margins![k])}`).join(", ") : small(stock?.margin), profile: edgesWord(hardware.profile), fasteners: edgesWord(hardware.fasteners), stick: small(hardware.stick), spacing: small(hardware.spacing), end: small(hardware.end), notches: hardware.noNotches === undefined ? "" : hardware.noNotches ? "out" : "in" }) as Record<(typeof SIDES)[number] | (typeof SECOND)[(typeof SIDES)[number]] | "bend" | "waste" | "wide" | "long" | "gap" | "margin" | "profile" | "fasteners" | "stick" | "spacing" | "end" | "notches", string>;
  const [typed, setTyped] = useState(show);
  const [turn, setTurn] = useState(stock?.turn);
  const [trimBySide, setTrimBySide] = useState(() => !!stock?.margins);
  useEffect(() => {
    setTyped(show());
    setTurn(stock?.turn);
    setTrimBySide(!!stock?.margins);
  }, [fold && JSON.stringify(fold), bend, waste, stock && JSON.stringify(stock), JSON.stringify(hardware), units]); // eslint-disable-line react-hooks/exhaustive-deps
  const trimSides = (): Record<Side, string> => {
    const out = { left: "", right: "", top: "", bottom: "" } as Record<Side, string>;
    if (!typed.margin.includes("=")) {
      const v = typed.margin.trim();
      return { left: v, right: v, top: v, bottom: v };
    }
    for (const part of typed.margin.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
      const at = part.indexOf("=");
      if (at < 0) continue;
      const k = part.slice(0, at).trim().toLowerCase() as Side;
      if (SIDES.includes(k)) out[k] = part.slice(at + 1).trim();
    }
    return out;
  };
  const setTrimSide = (side: Side, value: string) => {
    const next = { ...trimSides(), [side]: value };
    const filled = SIDES.filter((k) => next[k].trim());
    setTyped({ ...typed, margin: filled.length ? filled.map((k) => `${k}=${next[k].trim()}`).join(", ") : "" });
  };
  /** A second fold is only asked about where something folds. */
  const again = SIDES.some((k) => /[1-9]/.test(typed[k]));
  const wrong = (text: string) => {
    onProblem(text);
    return false;
  };
  const set = (): boolean => {
    const args: Record<string, unknown> = { clear: true };
    try {
      for (const k of [...SIDES, ...(again ? [...SIDES.map((q) => SECOND[q]), "bend" as const] : [])]) if (typed[k].trim()) {
        const v = parseLength(typed[k], units === "in" ? "architectural" : "mm");
        args[k] = v ? `${+v.toFixed(4)}mm` : 0;
      }
    } catch {
      return wrong(`Type what a folded edge adds like ${units === "in" ? '1" or 3/4' : "25"}, or 0 for none.`);
    }
    if (typed.waste.trim()) args.waste = typed.waste;
    if (typed.wide.trim() || typed.long.trim()) {
      try {
        const size = [typed.wide, typed.long].map((v) => parseLength(v, units === "in" ? "architectural" : "mm"));
        if (!size.every((v) => v > 0)) throw new Error();
        args.sheet = size.map((v) => `${+v.toFixed(4)}mm`);
        const mm = (s: string) => `${+parseLength(s, units === "in" ? "architectural" : "mm").toFixed(4)}mm`;
        if (typed.gap.trim()) args.gap = mm(typed.gap);
        // The trim by side: `1/4", top=1/2"`.
        if (typed.margin.trim()) args.margin = typed.margin.split(/[,;]/).filter((s) => s.trim()).map((s) => (s.includes("=") ? `${s.slice(0, s.indexOf("=")).trim()}=${mm(s.slice(s.indexOf("=") + 1).trim())}` : mm(s.trim()))).join(", ");
      } catch {
        return wrong(`Type both sides of a full sheet like ${units === "in" ? '48" and 96"' : "1220 and 2440"}, and the cutter and the trimmed edge like ${units === "in" ? '1/4"' : "6"}.`);
      }
      if (turn !== undefined) args.turn = turn;
    } else if (typed.gap.trim() || typed.margin.trim()) return wrong("Type the size of a full sheet too.");
    // Lengths stay with a choice that has no use for them now, so that nothing typed is lost.
    for (const k of ["profile", "fasteners", "notches"] as const) if (typed[k]) args[k] = typed[k];
    try {
      for (const [k, name] of [["stick", "profileLength"], ["spacing", "fastenerSpacing"], ["end", "fastenerEnd"]] as const) if (typed[k].trim()) args[name] = `${+parseLength(typed[k], units === "in" ? "architectural" : "mm").toFixed(4)}mm`;
    } catch {
      return wrong(`Type the lengths for the profile and the fasteners like ${units === "in" ? "24' and 16\"" : "6000 and 400"}.`);
    }
    if (Object.keys(args).length === 1 && !fold && waste === null && !stock && !Object.keys(hardware).length) return wrong("Type what each folded edge adds, the waste, the size of a full sheet, or what goes on the edges. Only whoever gave the job knows them.");
    return onSet(args);
  };
  if (flush) flush.current = () => (JSON.stringify(typed) === JSON.stringify(show()) && turn === stock?.turn ? true : set());
  useEffect(() => () => {
    if (flush) flush.current = null;
  }, [flush]);
  const along = (k: "profile" | "fasteners", label: string) => (
    <label className="flex items-center gap-1">{label} <select className="mac-field" aria-label={label} value={typed[k]} onChange={(e) => setTyped({ ...typed, [k]: e.target.value })}>
      {[...new Set(["", "all", "left,right", "top,bottom", "none", ...(k === "profile" ? ["shared"] : []), typed[k]])].map((v) => <option key={v} value={v}>{v === "" ? "not given" : v === "none" ? "none" : v === "shared" ? "one for two panels" : v === "all" ? "all edges" : sidesText(v.split(",") as Side[])}</option>)}
    </select></label>
  );
  return (
    <form className="flex shrink-0 flex-col gap-1 border border-[#bbb] p-2" aria-label="Folded edges, waste and sheets" onSubmit={(e) => { e.preventDefault(); set(); }}>
      <span><b>Folded edges, waste, sheets, profile and fasteners</b>{all ? " for every color without its own" : ""}</span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {SIDES.map((k) => <label key={k} className="flex items-center gap-1 capitalize">{k} <input className="mac-field w-[46px]" aria-label={`Folded edge ${k}`} value={typed[k]} onChange={(e) => setTyped({ ...typed, [k]: e.target.value })} /></label>)}
        <label className="flex items-center gap-1">Waste <input className="mac-field w-[36px]" aria-label="Waste" value={typed.waste} onChange={(e) => setTyped({ ...typed, waste: e.target.value })} /> %</label>
      </span>
      {again && (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title="Only when the edges fold twice: what the part adds that lies behind the face">
          <span>Second fold, inward:</span>
          {SIDES.map((k) => <label key={k} className="flex items-center gap-1 capitalize">{k} <input className="mac-field w-[46px]" aria-label={`Second fold ${k}`} value={typed[SECOND[k]]} placeholder="none" onChange={(e) => setTyped({ ...typed, [SECOND[k]]: e.target.value })} /></label>)}
          <label className="flex items-center gap-1" title="Only for the cutting files: a test bend at the shop shows it. 0 when the grooves lie on the edges of the face.">One fold takes off <input className="mac-field w-[46px]" aria-label="One fold takes off" value={typed.bend} placeholder="ask" onChange={(e) => setTyped({ ...typed, bend: e.target.value })} /></label>
        </span>
      )}
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <label className="flex items-center gap-1">Full sheet <input className="mac-field w-[50px]" aria-label="Full sheet width" value={typed.wide} onChange={(e) => setTyped({ ...typed, wide: e.target.value })} /></label>
        <label className="flex items-center gap-1">x <input className="mac-field w-[50px]" aria-label="Full sheet height" value={typed.long} onChange={(e) => setTyped({ ...typed, long: e.target.value })} /></label>
        <label className="flex items-center gap-1" title="Room for the cutter between two pieces">Cutter <input className="mac-field w-[42px]" aria-label="Room for the cutter" value={typed.gap} placeholder={units === "in" ? '1/4"' : "6"} onChange={(e) => setTyped({ ...typed, gap: e.target.value })} /></label>
        {!trimBySide && <label className="flex items-center gap-1" title={'What is trimmed off each edge of a full sheet, or kept free there. Edges that differ: type them like 1/4", top=1/2". Left and right are the short ends of the sheet, top and bottom the long edges. Type 0 only when the job giver says nothing is trimmed.'}>Trim each edge <input className={`mac-field ${typed.margin.includes("=") ? "w-[220px]" : "w-[42px]"}`} aria-label="Trimmed off each edge of the sheet" value={typed.margin} placeholder="ask" onChange={(e) => setTyped({ ...typed, margin: e.target.value })} /></label>}
        <button type="button" className="mac-btn px-2" aria-pressed={trimBySide} onClick={() => {
          const next = !trimBySide;
          if (next) {
            const s = trimSides();
            const filled = SIDES.filter((k) => s[k].trim());
            if (filled.length) setTyped({ ...typed, margin: filled.map((k) => `${k}=${s[k].trim()}`).join(", ") });
          } else {
            const s = trimSides();
            setTyped({ ...typed, margin: s.left || s.right || s.top || s.bottom || "" });
          }
          setTrimBySide(next);
        }}>{trimBySide ? "One trim" : "Trim by side"}</button>
        <label className="flex items-center gap-1" title="Only when the finish has no direction"><input type="checkbox" checked={!!turn} onChange={(e) => setTurn(e.target.checked)} />Pieces may be turned</label>
      </span>
      {trimBySide && (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title="Left and right are the short ends of the sheet, top and bottom the long edges.">
          <span>Trim by side:</span>
          {SIDES.map((k) => <label key={k} className="flex items-center gap-1 capitalize">{k} <input className="mac-field w-[46px]" aria-label={`Trim ${k}`} value={trimSides()[k]} placeholder="0" onChange={(e) => setTrimSide(k, e.target.value)} /></label>)}
          <span className="text-[11px] text-[#444]">(left/right: short ends; top/bottom: long edges)</span>
        </span>
      )}
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title="A metal profile along the edges, measured on the visible face">
        {along("profile", "Profile")}
        {typed.profile !== "none" && typed.profile && <label className="flex items-center gap-1">Bought in lengths of <input className="mac-field w-[50px]" aria-label="Length of a profile" value={typed.stick} placeholder="ask" onChange={(e) => setTyped({ ...typed, stick: e.target.value })} /></label>}
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title="Clips, screws or rivets. Where they sit comes from the maker of the panel system or the engineer.">
        {along("fasteners", "Fasteners")}
        {typed.fasteners && typed.fasteners !== "none" && (
          <>
            <label className="flex items-center gap-1">At most <input className="mac-field w-[42px]" aria-label="Fasteners at most apart" value={typed.spacing} placeholder="ask" onChange={(e) => setTyped({ ...typed, spacing: e.target.value })} /> apart</label>
            <label className="flex items-center gap-1"><input className="mac-field w-[42px]" aria-label="Fasteners from a corner" value={typed.end} placeholder="ask" onChange={(e) => setTyped({ ...typed, end: e.target.value })} /> from a corner</label>
          </>
        )}
        {[typed.profile, typed.fasteners].some((v) => v && v !== "none") && <label className="flex items-center gap-1" title="Whether profile and fasteners run along notches and slanted edges too"><input type="checkbox" checked={typed.notches === "out"} onChange={(e) => setTyped({ ...typed, notches: e.target.checked ? "out" : "in" })} />Leave out notches and slanted edges</label>}
        <button type="submit" className="mac-btn px-2" disabled={busy}>Set</button>
      </span>
      <span className="text-[11px] text-[#444]">{fold ? `Cut size is the face with folded edges: ${foldText(fold, units)}.` : "Folded edges are not given, so the cut size is the same as the face."} {waste === null ? "No waste is given." : ""}{stock ? "" : " With the size of a full sheet, the list says how many to buy."} {flush ? "Only type what somebody knows, never a guess." : "Ask whoever gave the job."}</span>
    </form>
  );
}

export function CutListDialog({ onClose, opened, guided = false, pdf: handed }: { onClose(): void; /** Chosen already, in the window of the other kind of job. */ pdf?: HandedPdf | null; /** As the Panel Job window: one step after the other. */ guided?: boolean; /** A job that was saved before, to go on with. */ opened?: OpenedJob | null }) {
  useEscape(() => void close());
  const [file, setFile] = useState<{ name: string; bytes: Uint8Array; pages: number; pdf: CutFixes["pdf"] } | null>(null);
  const [pages, setPages] = useState<CutPage[]>([]);
  const [wanted, setWanted] = useState<number[]>([]);
  const [shown, setShown] = useState(1);
  const [pictures, setPictures] = useState<Record<number, PdfPicture>>({});
  const [color, setColor] = useState<SheetColor | null>(null);
  const [pointed, setPointed] = useState<SheetColor[]>([]);
  const [name, setName] = useState("");
  const [scale, setScale] = useState(0);
  /** What whoever gave the job wrote, and the size that gets the first number: as typed, and in mm. */
  const [asked, setAsked] = useState("");
  const [firstText, setFirstText] = useState("");
  const [first, setFirst] = useState<[number, number] | null>(null);
  /** The panel that was clicked, by its key, and what is typed for it. */
  const [one, setOne] = useState<string | null>(null);
  const [typed, setTyped] = useState<{ width: string; height: string; all: boolean }>({ width: "", height: "", all: false });
  /** Drawing the box of a panel that was missed, in points of the page. */
  const [adding, setAdding] = useState(false);
  const [box, setBox] = useState<{ a: Vec2; b: Vec2 } | null>(null);
  const kept = useDocumentStore((s) => s.doc.cutFixes);
  /** Panels that are on the drawing already keep their numbers. */
  const entities = useDocumentStore((s) => s.doc.entities);
  const [list, setList] = useState<CutList | null>(null);
  /** Every color of the color key instead of one. */
  const [every, setEvery] = useState(false);
  const [all, setAll] = useState<CutLists | null>(null);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  /** A length measured on site that is shown on the page. */
  const [looked, setLooked] = useState<NumberedSpan | null>(null);
  const [cam, setCam] = useState({ k: 1, x: 0, y: 0 });
  const open = useRef<OpenPdf | null>(null);
  /** Counts up with every new file, so that reading an older one stops. */
  const run = useRef(0);
  const drag = useRef<{ x: number; y: number; from: typeof cam; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  /** The job as it was saved the last time, here or before. */
  const [job, setJob] = useState<JobInHand | null>(null);
  /** The same as it is in its ZIP, whatever was changed in this window since. Damaged panels are cut again from it. */
  const [savedAs, setSavedAs] = useState<SavedJob | null>(null);
  /** The job also gets the drawing and the cutting files. */
  const [cuts, setCuts] = useState(false);
  /** Leftover pieces in the shop, as typed, carried from earlier saved jobs, and the full sheets that are cut. */
  const [spares, setSpares] = useState("");
  const [priorLeftovers, setPriorLeftovers] = useState<Leftover[]>(() => opened?.job.priorLeftovers ?? []);
  const [labelPreset, setLabelPreset] = useState<"sheet" | "thermal">(() => opened?.job.labelPreset ?? "sheet");
  const [cutSheets, setCutSheets] = useState<CutSheet[]>([]);
  /** What a new version of the PDF changed goes into the ZIP as well. */
  const [version, setVersion] = useState<OpenedJob["version"] | null>(null);
  /** Its colors are chosen once its pages are read. */
  const start = useRef<JobFile | null>(null);
  const [wholeOpen, setWholeOpen] = useState(!!opened);
  // ---- Only in the Panel Job window ----
  const [step, setStep] = useState<StepId>("pdf");
  const flush = useRef<(() => boolean) | null>(null);
  /** The job worked out without saving it: its questions, and which panels they hold. `key` has what it was made from. */
  const [look, setLook] = useState<{ key: string; done: Pick<JobDone, "items" | "settled" | "lists" | "approval"> } | null>(null);
  /** It could not be worked out from this, so it isn't tried again before something changes. */
  const [failed, setFailed] = useState("");
  /** Settled questions of a job that is not saved yet. */
  const [loose, setLoose] = useState<string[]>([]);
  /** Numbers that a person releases when the job is saved, for the list with this key. */
  const [picks, setPicks] = useState<{ key: string; rows: Set<string> }>({ key: "", rows: new Set() });
  /** What the job was made from when it was saved the last time. */
  const [savedKey, setSavedKey] = useState<string | null>(null);
  /** What the cover of the set to approve says, whether one is wanted with this job, and the message that goes with it. */
  const [info, setInfo] = useState<ApprovalInfo>({});
  const [approval, setApproval] = useState(false);
  const [sendWith, setSendWith] = useState("");
  /** Whether panels wait for approval, the sets that were made and the answers, and the signed copies that came back. */
  const [appr, setAppr] = useState<Approval>();
  const [signed, setSigned] = useState<SignedCopy[]>([]);
  /** The user's own PDF of attachment details, which goes with the job. */
  const [ownPdf, setOwnPdf] = useState<Uint8Array | null>(null);
  /** What the last ZIP has. */
  const [zipped, setZipped] = useState<{ name: string; cuts: boolean; released: number; left: number; stock: string[] } | null>(null);
  const viewSize = (): [number, number] => [Math.max(360, Math.min(1000, window.innerWidth - 480)), Math.max(260, Math.min(760, window.innerHeight - 270))];
  const [[W, H], setViewSize] = useState(viewSize);
  useEffect(() => {
    const onResize = () => setViewSize(viewSize());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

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
  /** The corrections of a saved job go into the open drawing, where this window keeps them. Gives back what job.json says without them. */
  const bring = async (saved: OpenedJob, pdf: CutFixes["pdf"]): Promise<JobFile> => {
    const { file: f, fixes: its } = rulesToFixes(saved.job, saved.fixes, pdf);
    const old = useDocumentStore.getState().doc.cutFixes;
    const here = fixesOf(old, pdf);
    const plain = (x: CutFixes) => JSON.stringify({ ...x, pdf: 0 });
    if (!its && !here) return f;
    if (its && here && plain(its) === plain(here)) return f;
    if (here && !(await host().confirm(`The open drawing has corrections for "${pdf.name}" already, and they are not those of the saved job. OK takes those of the saved job. Cancel keeps those of the drawing.`))) return f;
    const now = useDocumentStore.getState();
    const others = (now.doc.cutFixes ?? []).filter((x) => x !== fixesOf(now.doc.cutFixes, pdf));
    const all = its ? [...others, its] : others;
    now.commit({ label: "Open Saved Job", ops: [{ op: "docProps", before: { cutFixes: now.doc.cutFixes }, after: { cutFixes: all.length ? all : undefined } }] });
    return f;
  };
  const take = async (bytes: Uint8Array, title: string, path?: string | null, saved?: OpenedJob) => {
    const mine = ++run.current;
    setProblem("");
    setBusy("Opening\u2026");
    try {
      if (!isPdf(bytes)) throw new Error(`"${title}" is not a PDF.`);
      // Reading a PDF takes its bytes away.
      const kept = bytes.slice();
      const pdf = await openPdf(bytes);
      if (run.current !== mine) return pdf.close();
      let source: { name: string; path?: string; bytes: number; print: string };
      let going: JobFile | null = null;
      try {
        source = { name: title, ...(path ? { path } : {}), bytes: kept.length, print: pdfPrint(kept) };
        if (saved) {
          if (saved.job.last && saved.job.last.print !== source.print) {
            throw new Error(`"${title}" is not the PDF that this job was made from, or it is another version of it. Choose "${saved.job.pdf.split(/[\\/]/).pop()}". With that one open, New Version of the PDF goes on with changed sheets.`);
          }
          going = await bring(saved, source);
          if (run.current !== mine) return pdf.close();
        }
      } catch (e) {
        pdf.close();
        throw e;
      }
      open.current?.close();
      open.current = pdf;
      start.current = going;
      setJob(going && inHand(going, saved?.version?.lines ?? null, saved?.version?.run.done.message));
      setVersion(saved?.version ?? null);
      setSavedAs(saved && !saved.version ? saved : null);
      setFile({ name: title, bytes: kept, pages: pdf.pages, pdf: source });
      setOne(null);
      setAdding(false);
      setPages([]);
      setPictures({});
      setColor(null);
      setPointed([]);
      setList(null);
      setEvery(false);
      setAll(null);
      setAsked(going?.asked ?? "");
      setCuts(going ? !!going.cuts : guided);
      setSpares(going?.leftovers ?? "");
      setPriorLeftovers(going?.priorLeftovers ?? []);
      setLabelPreset(going?.labelPreset ?? "sheet");
      setCutSheets(going?.cutSheets ?? []);
      setLook(null);
      setFailed("");
      setLoose([]);
      setPicks({ key: "", rows: new Set() });
      setSavedKey(null);
      setZipped(null);
      setInfo(going?.approval?.info ?? rememberedCompany());
      setApproval(!!(going?.approval?.info || going?.approval?.sets));
      // A new job in the Panel Job window waits for approval until somebody says it needs none.
      setAppr(going ? going.approval : guided ? { needed: true } : undefined);
      if (!saved?.version) {
        setSigned(saved?.signed ?? []);
        setOwnPdf(saved?.details ?? null);
      }
      setSendWith("");
      setStep(going ? "questions" : "pdf");
      setFirst(null);
      setFirstText("");
      setName("");
      setScale(going?.scale ?? 0);
      // A long set takes a while, so it starts with the first page.
      const every = Array.from({ length: pdf.pages }, (_, i) => i + 1);
      const first = going ? (going.pages?.filter((k) => k <= pdf.pages) ?? every) : pdf.pages <= 6 ? every : [1];
      setShown(first[0] ?? 1);
      setWanted(first);
      await read(pdf, first, [], mine);
      if (run.current === mine && !going && pdf.pages === 1) setStep("color");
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
      if (f) await take(new Uint8Array(f.bytes), f.name, f.path, file ? undefined : (opened ?? undefined));
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  useEffect(() => {
    if (!opened && handed) void take(handed.bytes.slice(), handed.name, handed.path);
    if (!opened) return;
    if (opened.pdf) void take(opened.pdf.bytes.slice(), opened.pdf.name, null, opened);
    else setProblem(`The PDF of this job is not in "${opened.name}". Choose "${opened.job.pdf.split(/[\\/]/).pop()}" to go on.`);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const use = (k: number, on: boolean) => {
    const next = on ? [...wanted, k].sort((a, b) => a - b) : wanted.filter((q) => q !== k);
    setWanted(next);
    setPicked(null);
    setOne(null);
    if (on && open.current && !busy) void read(open.current, next, pages, run.current);
  };

  const used = useMemo(() => pages.filter((p) => wanted.includes(p.page)), [pages, wanted]);
  const reading = /^(?:Opening|Reading)/.test(busy);
  const colors = useMemo(() => (reading ? [] : sheetColors(used)), [used, reading]);
  /** A scan or a photo has nothing to count, and is said so before anyone looks for a color on it. */
  const scanned = !reading && used.length && used.every((p) => unreadable(p.sheet)) ? unreadable(used[0].sheet) : null;
  const same = (a: SheetColor | null, b: SheetColor) => !!a && a.name === b.name && hexOf(a.rgb) === hexOf(b.rgb);
  const choices = [...colors, ...pointed.filter((p) => !colors.some((c) => same(p, c)))];
  /** The colors of the job when it has some but not all, or some with rules of their own. */
  const jobColors = job?.file.colors?.length ? job.file.colors : null;
  const inJob = (c: SheetColor) => jobColors?.find((q) => colorNamed(colors, q.color).some((k) => wordsOf(k) === wordsOf(c)));
  const several = !!jobColors && jobColors.length > 1;
  /** What only a job file can say about a color: which areas, what numbers begin with, and which size is the first. */
  const special = (c: SheetColor): CutListOptions => {
    const own = inJob(c);
    const { first: size, prefix } = rulesOf({ ...(job?.file.first === undefined ? {} : { first: job.file.first }), ...(job?.file.prefix === undefined ? {} : { prefix: job.file.prefix }), ...(own?.first === undefined ? {} : { first: own.first }), ...(own?.prefix === undefined ? {} : { prefix: own.prefix }) });
    return { ...(own?.skip ? { skip: own.skip } : {}), ...(own?.keep ? { keep: own.keep } : {}), ...(size ? { first: size } : {}), ...(prefix ? { prefix } : {}), ...((own?.scale ?? scale) ? { scale: own?.scale ?? scale } : {}) };
  };
  const numbersFor = (c: SheetColor) => {
    const { doc, index } = useDocumentStore.getState();
    return numbersOf(numbersOn(doc, file!.pdf.print, wordsOf(c), index.ctx), job?.file.last?.numbers[wordsOf(c)]);
  };
  const choose = (c: SheetColor) => {
    // An answer about one color says nothing about another.
    if (!same(color, c)) setLoose([]);
    if (color && !same(color, c)) {
      setSpares("");
      setPriorLeftovers([]);
    }
    setEvery(false);
    setAll(null);
    setColor(c);
    setName(inJob(c)?.name ?? c.name ?? "");
    setFirst(null);
    setFirstText("");
    setPicked(null);
    setOne(null);
    setAdding(false);
  };
  const fixes = useMemo(() => (file ? fixesOf(kept, file.pdf) : undefined), [kept, file]);
  // A saved job begins with the colors it had.
  useEffect(() => {
    const from = start.current;
    if (!from || reading || busy || !used.length) return;
    start.current = null;
    if (from.colors?.length !== 1) return setEvery(true);
    const [c] = colorNamed(colors, from.colors[0].color);
    if (!c) return setProblem(`No color of these pages is called "${from.colors[0].color}".`);
    if (!colors.some((q) => wordsOf(q) === wordsOf(c))) setPointed([c]);
    choose(c);
  }, [colors, reading, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const drawnNumbers = useMemo(() => {
    const { doc, index } = useDocumentStore.getState();
    return file && color ? numbersOn(doc, file.pdf.print, wordsOf(color), index.ctx) : [];
  }, [entities, file, color]);
  const numbers = useMemo(() => numbersOf(drawnNumbers, color ? job?.file.last?.numbers[wordsOf(color)] : undefined), [drawnNumbers, color, job?.file.last]);
  useEffect(() => {
    if (!color || !used.length || reading) return;
    let old = false;
    setBusy("Counting\u2026");
    setProblem("");
    void breathe().then(() => {
      if (old) return;
      try {
        setList(makeCutList(used, color, { ...special(color), ...(first ? { first: [first] } : {}), ...(fixes ? { fixes } : {}), numbers }));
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
  }, [color, used, scale, first, fixes, reading, numbers]); // eslint-disable-line react-hooks/exhaustive-deps

  // One color after the other, so that the window can say which.
  useEffect(() => {
    if (!every || !used.length || reading) return;
    let old = false;
    setProblem("");
    setAll(null);
    void (async () => {
      const named = several ? jobColors!.flatMap((q) => colorNamed(colors, q.color).slice(0, 1)) : namedColors(used);
      const done: ColorList[] = [];
      try {
        if (!named.length) throw new Error(NO_KEY);
        for (const [i, c] of named.entries()) {
          setBusy(`Counting color ${i + 1} of ${named.length}\u2026`);
          await breathe();
          if (old) return;
          done.push({ ...oneOfAll(used, c, { ...special(c), ...(fixes ? { fixes } : {}), numbers: numbersFor(c) }), ...(inJob(c)?.name ? { name: inJob(c)!.name! } : {}) });
        }
        setAll(togetherLists(used, done, fixes, several));
      } catch (e) {
        if (!old) setProblem((e as Error).message);
      }
      if (!old) setBusy("");
    })();
    return () => {
      old = true;
      setBusy((b) => (b.startsWith("Counting") ? "" : b));
    };
    // Saving the job changes nothing here: its numbers are those of these lists.
  }, [every, used, scale, fixes, reading, several]); // eslint-disable-line react-hooks/exhaustive-deps
  const counted = all?.colors.flatMap((c) => (c.list?.count ? [{ color: c.color, name: c.name, list: c.list }] : [])) ?? [];
  const siteLists = useMemo(() => (all ? counted.map((c) => c.list) : list?.count ? [list] : []), [all, list]); // eslint-disable-line react-hooks/exhaustive-deps
  // How the pieces lie on full sheets takes seconds for a long list, so it comes after the list and the window stays usable.
  const [stocks, setStocks] = useState(new Map<CutList, StockCount>());
  useEffect(() => {
    let old = false;
    setStocks(new Map());
    void (async () => {
      for (const l of all ? counted.map((c) => c.list) : list ? [list] : []) {
        const s = await stockSoon(l, () => old).catch((e: Error) => void (old || setProblem(e.message)));
        if (old) return;
        if (s) setStocks((had) => new Map(had).set(l, s));
      }
    })();
    return () => {
      old = true;
    };
  }, [list, all]); // eslint-disable-line react-hooks/exhaustive-deps
  const stock = list && stocks.get(list);
  /** Some sheets are still being worked out, and the spreadsheet names them. */
  const laying = (all ? counted.map((c) => c.list) : list ? [list] : []).some((l) => l.stock && !stocks.has(l));
  const cuttable = (all ? counted.map((c) => ({ name: c.name, list: c.list })) : list ? [{ name: "", list }] : []).flatMap((c) => { const s = stocks.get(c.list); return s?.sheets ? [{ ...c, s }] : []; });
  /** What is given for every color, which none of the lists may show. */
  const general = fixes?.extras?.find((e) => e.color === undefined);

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
    setOne(null);
    const mine = list!.pieces.filter((p) => !p.out && p.id === id);
    if (mine.length && !mine.some((p) => p.page === shown)) setShown(mine[0].page);
  };
  const say = (mm: number) => (list ? lengthText(mm, list.units) : "");
  const words = color ? (color.name ?? hexOf(color.rgb)) : "";
  /** Every correction is a command, the same that the agent and scripts use. */
  const apply = (command: string, args: Record<string, unknown>): boolean => {
    setProblem("");
    const r = execute(storeSession, command, { ...args, pdf: file!.pdf });
    if (!r.ok) setProblem(r.error.message);
    return r.ok;
  };
  const panel = list?.pieces.find((p) => p.key === one) ?? null;
  const its = panel && list!.areas.find((a) => a.letter === panel.area);
  const alike = panel && !panel.out ? list!.pieces.filter((p) => !p.out && p.id === panel.id) : [];
  const click = (p: CutPiece) => {
    if (drag.current?.moved || busy || adding) return;
    setOne(p.key);
    setPicked(p.out ? null : p.id);
    setTyped({ width: say(p.width), height: say(p.height), all: false });
  };
  // Its size can change by a correction, also one that comes from outside.
  useEffect(() => {
    if (panel) setTyped((t) => ({ ...t, width: say(panel.width), height: say(panel.height) }));
  }, [panel?.key, panel?.width, panel?.height]); // eslint-disable-line react-hooks/exhaustive-deps
  const setSize = () => {
    if (!panel || !list) return;
    if ((typed.all ? alike : [panel]).some((p) => p.drawnSize)) return setProblem("This size comes from what was measured on site. Change it at Measured on site, or remove the measurement there first.");
    let size: number[];
    try {
      size = [typed.width, typed.height].map((v) => parseLength(v, list.units === "in" ? "architectural" : "mm"));
      if (!size.every((v) => v > 0)) throw new Error();
    } catch {
      return setProblem(`Type both sizes like ${list.units === "in" ? '59 1/2"' : "1210"}.`);
    }
    const now = [panel.width, panel.height];
    const [width, height] = size.map((v, i) => (Math.abs(v - now[i]) < 0.5 ? undefined : v));
    if (width === undefined && height === undefined) return void apply("cutlist.keep", { panel: panel.key, color: words });
    const change = { ...(width ? { width } : {}), ...(height ? { height } : {}), color: words };
    if (!typed.all) return void apply("cutlist.set", { panel: panel.key, ...change });
    const rect = list.sizes.find((s) => s.id === panel.id)!.rect;
    // One correction for all plain ones; those that were changed one by one, and notched ones, are named.
    const single = rect ? alike.filter((p) => p.hand === "added" || fixes?.panels.some((f) => (f.width || f.height) && samePanel(f.panel, p.key))) : alike;
    if (single.length < alike.length && !apply("cutlist.set", { was: now, ...change })) return;
    if (single.length) apply("cutlist.set", { panel: single.map((p) => p.key), ...change });
  };
  const leave = () => {
    if (!panel || !apply("cutlist.omit", { panel: panel.key, color: words })) return;
    if (panel.hand === "added") setOne(null);
  };
  const count = () => panel && its && apply("cutlist.keep", its.out ? { panel: panel.key, area: true } : { panel: panel.key, color: words });
  const own = !!panel && (panel.hand === "added" || !!fixes?.panels.some((f) => samePanel(f.panel, panel.key)));
  const panelType = panel?.type;
  const typeChoices = useMemo(() => [...new Set(list?.pieces.flatMap((p) => p.type?.split(/ or |, | and /) ?? []) ?? [])].sort(), [list]);
  const doubtful = useMemo(() => list?.pieces.filter((p) => p.doubt && !p.out) ?? [], [list]);
  const next = () => {
    const p = doubtful[(doubtful.findIndex((q) => q.key === one) + 1) % doubtful.length];
    setOne(p.key);
    setPicked(p.id);
    setTyped({ width: say(p.width), height: say(p.height), all: false });
    lookAt(p.page, p.box);
  };
  const switchArea = (letter: string, on: boolean) => {
    // A panel that was read, as one added by hand can go again.
    const p = list!.pieces.find((q) => q.area === letter && q.hand !== "added");
    if (p) apply(on ? "cutlist.keep" : "cutlist.omit", { panel: p.key, area: true });
  };
  const spot = (e: { clientX: number; clientY: number }): Vec2 => {
    const r = svg.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - cam.x) / cam.k, y: -(e.clientY - r.top - cam.y) / cam.k };
  };
  const addBox = () => {
    if (!box) return;
    const b: [number, number, number, number] = [Math.min(box.a.x, box.b.x), Math.min(box.a.y, box.b.y), Math.max(box.a.x, box.b.x), Math.max(box.a.y, box.b.y)].map((v) => +v.toFixed(2)) as [number, number, number, number];
    setBox(null);
    if (b[2] - b[0] < 1 || b[3] - b[1] < 1) return;
    const add = { page: shown, color: words, box: b };
    if (!apply("cutlist.add", add)) return;
    setAdding(false);
    setOne(panelAt(shown, middleOf(add)));
  };
  /** Pointing at the page chooses the color there, as long as none is chosen. */
  const pointAt = (e: React.MouseEvent) => {
    if (drag.current?.moved || color || every || busy) return;
    const p = used.find((q) => q.page === shown);
    if (!p) return;
    const c = colorAt(p, spot(e));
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
    if (adding) return setBox((b) => b && { ...b, b: spot(e) });
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4) return;
    d.moved = true;
    setCam({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y });
  };

  const title = name.trim() || (color ? (color.name ?? hexOf(color.rgb)) : "");
  const save = async (what: "list" | "pdf" | "sheets") => {
    if (!file || !(list || all)) return;
    const own = file.name.replace(/\.pdf$/i, "");
    const stem = fileStem(`${own} ${title}`);
    try {
      if (what === "sheets") {
        for (const c of cuttable) await saveNew({ suggestedName: `${all ? fileStem(`${own} ${c.name}`) : stem} sheets.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: stockPdf(c.list, all ? c.name : title, c.s) }, "How the pieces lie on the full sheets is saved, for the shop.");
        return;
      }
      if (all) {
        if (what === "list") return void (await saveNew({ suggestedName: `${fileStem(own)} all colors cut list.xlsx`, filters: [{ name: "Excel", extensions: ["xlsx"] }], data: allWorkbook(all) }));
        for (const c of counted) {
          const made = cutMarkedPdf(file.bytes, c.list, c.name);
          await saveNew({ suggestedName: `${fileStem(`${own} ${c.name}`)} marked up.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: made.pdf }, [`${counted.length === 1 ? "A copy" : `${counted.length} copies`} with the panels numbered, one for each color. The PDF itself stays as it is.`, ...made.notes].join(" "));
        }
        return;
      }
      if (!list) return;
      if (what === "list") await saveNew({ suggestedName: `${stem} cut list.xlsx`, filters: [{ name: "Excel", extensions: ["xlsx"] }], data: cutWorkbook(list, title) });
      else {
        const made = cutMarkedPdf(file.bytes, list, title);
        await saveNew({ suggestedName: `${stem} marked up.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: made.pdf }, ["A copy with the panels numbered is saved. The PDF itself stays as it is.", ...made.notes].join(" "));
      }
    } catch (e) {
      setProblem(`Not saved. ${(e as Error).message}`);
    }
  };

  const setFirstSize = () => {
    if (!list) return;
    if (!firstText.trim()) return setFirst(null);
    try {
      const size = firstText.split(/[x\u00d7]/i).map((v) => parseLength(v, list.units === "in" ? "architectural" : "mm"));
      if (size.length !== 2 || !size.every((v) => v > 0)) throw new Error();
      setProblem("");
      if (!first || size.some((v, i) => Math.abs(v - first[i]) > 0.01)) setFirst(size as [number, number]);
    } catch {
      setProblem(`Type the size of P-1 like ${list.units === "in" ? '48 x 24' : "1200 x 600"}.`);
    }
  };
  /** The job goes on as long as it is about the same colors. */
  const going = job && (every ? !job.file.colors?.length || several : !!color && jobColors?.length === 1 && !!inJob(color)) ? job : null;
  const ticked = going?.ticked ?? loose;
  const setTicked = (all: string[]) => (going ? setJob({ ...going, ticked: all }) : setLoose(all));
  const approvalNow = tidy(appr || approval ? { ...appr, ...(approval ? { info: filledIn(info) } : {}) } : undefined);
  /** The job as the window has it now. */
  const input = (mine: number): JobInput => {
    const { doc, index } = useDocumentStore.getState();
    const own = color && going ? inJob(color) : undefined;
    const colors = every || !color ? (going?.file.colors ?? []) : [{ ...own, color: wordsOf(color), name: title, ...(first ? { first: first.map((v) => `${+v.toFixed(4)}mm`).join(" x ") } : {}) }];
    return {
      open: open.current!, bytes: file!.bytes, name: file!.name,
      set: { asked: asked.trim() ? asked : undefined, colors, scale: scale || undefined, cuts: (cuts && (every || !!color)) || undefined, pages: wanted.length === file!.pages ? undefined : wanted, leftovers: spares.trim() || undefined, priorLeftovers: priorLeftovers.length ? priorLeftovers : undefined, labelPreset: labelPreset === "thermal" ? "thermal" : undefined, cutSheets: going && cutSheets.length ? cutSheets : undefined, ...(approvalNow ? { approval: approvalNow } : {}) },
      ...(fixes ? { fixes } : {}),
      numbers: (c) => numbersOf(numbersOn(doc, file!.pdf.print, c, index.ctx), going?.file.last?.numbers[c]),
      page: async (k) => pages.find((p) => p.page === k) ?? readCutPage(open.current!, k),
      stop: () => run.current !== mine,
    };
  };
  /** What was settled and released before. A look at the questions releases nothing. */
  const goOn = (saving: boolean): Pick<JobInput, "old" | "release"> => {
    if (!going) return { ...(ticked.length ? { old: { pdf: file!.name, answered: ticked } } : {}), ...(saving && releasing ? { release: releasing } : {}) };
    return goingOn({ ...going, release: saving ? (guided ? releasing : going.release) : "" });
  };

  // ---- The Panel Job window: the questions come before anything is saved ----
  const key = JSON.stringify([file?.pdf.print, every ? "*" : words, title, first, scale, asked.trim(), cuts, wanted, fixes, drawnNumbers.length, appr?.needed, appr?.answers?.map((a) => ({ ...a, changes: a.changes?.map(({ became: _b, ...c }) => c) }))]);
  const fresh = !!look && look.key === key && look.done.settled.every((t) => ticked.includes(t));
  const toCut = picks.key === key ? picks.rows : NO_ROWS;
  const recalled = fresh ? look!.done.lists.flatMap((l) => l.open.recalled) : [];
  const now = useMemo(() => (fresh ? rowsNow(look!.done, ticked, toCut, (c, id) => !!going?.file.released?.[c]?.some((q) => q.panel === id)) : null), [fresh, look, ticked, toCut, going?.file.released]);
  const releasing = now ? releaseText(now.rows, toCut) : "";
  const sorted = (all: string[]) => JSON.stringify([...all].sort());
  const saved = !!savedKey && savedKey === key && !!going && !toCut.size && sorted(ticked) === sorted(going.file.answered ?? []) && JSON.stringify(going.file.released) === JSON.stringify(savedAs?.job.released) && spares.trim() === (going.file.leftovers ?? "") && JSON.stringify(priorLeftovers) === JSON.stringify(going.file.priorLeftovers ?? []) && labelPreset === (going.file.labelPreset ?? "sheet") && JSON.stringify(cutSheets) === JSON.stringify(going.file.cutSheets ?? []) && JSON.stringify(approvalNow) === JSON.stringify(tidy(going.file.approval));
  const ready = !!(list?.count || counted.length);
  /** An older job that nobody has touched yet has nothing to lose. */
  const unsaved = guided && !!file && (color !== null || every) && !saved && !(savedAs && savedKey === null);
  const close = async () => {
    if (unsaved && !(await host().confirm("This job is not saved as it is now. Close it anyway? Files > Save Whole Job keeps it."))) return;
    onClose();
  };
  // Reloading the page, or a swipe back in a browser, would lose the job as well.
  useEffect(() => {
    if (!unsaved) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [unsaved]);
  const leaveFor = async (what: () => unknown) => {
    if (!unsaved || (await host().confirm("This job is not saved as it is now. Leave it anyway?"))) await what();
  };
  const lookUp = async () => {
    const mine = run.current;
    setProblem("");
    setBusy("Looking for questions\u2026");
    await breathe();
    try {
      const made = await countJob({ ...input(mine), ...goOn(false) });
      if (!made || run.current !== mine) return;
      const { items, settled, lists, approval: judged } = made.done;
      setLook({ key, done: { items, settled, lists, approval: judged } });
      if (savedAs && savedKey === null) setSavedKey(key);
    } catch (e) {
      if (run.current !== mine) return;
      setFailed(key);
      setProblem((e as Error).message);
    } finally {
      if (run.current === mine) setBusy("");
    }
  };
  const wantsLook = guided && (step === "questions" || step === "approval" || step === "files") && ready && !busy && !laying && !reading && !fresh && failed !== key;
  useEffect(() => {
    if (!wantsLook) return;
    // A change just now is counted first.
    const t = setTimeout(() => void lookUp(), 60);
    return () => clearTimeout(t);
  }, [wantsLook, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const extras = all ? general : list ? { fold: list.fold ?? undefined, stock: list.stock ?? undefined } : undefined;
  const steps = stepsNow({
    file: !!file && !reading, panels: list?.count ?? counted.reduce((k, c) => k + c.list.count, 0), unsure: list ? doubtful.length : counted.reduce((k, c) => k + c.list.sizes.reduce((q, z) => q + z.unsure, 0), 0),
    fold: !!extras?.fold, sheet: !!extras?.stock, margin: !!extras?.stock && !!trimOf(extras.stock), needsBend: cuts && !!extras?.fold && SIDES.some((k) => extras.fold![k] > 0), bend: bendIn(fixes, all ? null : color) !== undefined,
    left: fresh ? unsettled(look!.done.items, ticked).filter((q) => !q.approval && (q.ask || q.holds.length)).length : null, saved, approval,
  });
  const goTo = (to: StepId) => {
    if (flush.current && !flush.current()) return;
    setAdding(false);
    setStep(to);
  };
  const at = STEPS.findIndex((q) => q.id === step);
  const nextStep = STEPS[at + 1];
  /** Whether a part of the window shows now. Without steps all of them do. */
  const on = (...those: StepId[]) => !guided || those.includes(step);
  const takeBack = (keys: string[]) => {
    setPicks({ key, rows: new Set([...toCut].filter((k) => !keys.includes(k))) });
    if (!going?.file.released) return;
    const left = Object.fromEntries(Object.entries(going.file.released).map(([c, all]) => [c, all.filter((q) => !keys.includes(rowKey(c, q.panel)))] as const).filter(([, all]) => all.length));
    const { released: _r, ...rest } = going.file;
    setJob({ ...going, file: { ...rest, ...(Object.keys(left).length ? { released: left } : {}) } });
  };

  /** The chosen pages of the user's own details, drawn, for a run that makes the set. */
  const detailsNow = async (): Promise<Pick<JobInput, "details">> => {
    const own = approvalNow?.info?.own;
    if (!own || !ownPdf) return {};
    // Reading a PDF takes its bytes away.
    const pdf = await openPdf(ownPdf.slice());
    try {
      return { details: { data: ownPdf, pages: await detailPages(pdf, own.pages) } };
    } finally {
      pdf.close();
    }
  };

  /** Lists, marked pages, sheet layouts and the questions to send, all of one run, with what the next run needs. */
  const saveJob = async () => {
    if (!file || !(list || all)) return;
    const mine = run.current;
    setProblem("");
    setBusy("Putting the whole job together\u2026");
    await breathe();
    try {
      const done = (await runJob({ ...input(mine), ...goOn(true), ...(await detailsNow()) })) as ListRun | undefined;
      if (!done) return;
      if (going && version) addReport(done, version.added);
      done.files.push(...signed);
      const asks = done.done.items.filter((q) => q.ask).length;
      const zip = jobZip(done, file, fixes);
      const name = `${fileStem(all ? file.name.replace(/\.pdf$/i, "") : `${file.name.replace(/\.pdf$/i, "")} ${title}`)} job.zip`;
      const saved = await saveNew({ suggestedName: name, filters: [{ name: "ZIP", extensions: ["zip"] }], data: zip }, `The whole job is saved, with ${asks ? n(asks, "question") : "no questions"} to send.${done.cuts && !done.cuts.zip ? " No cutting files could be made." : ""} Open "${SUMMARY_FILE}" in it first. To go on after an answer: Arrange \u25b8 Open Saved Job.`);
      if (saved && run.current === mine) {
        setLook({ key, done: done.done });
        setSavedKey(key);
        setPicks({ key: "", rows: new Set() });
        const total = done.job.last!.result.colors.reduce((t, c) => ({ released: t.released + (c.released ?? 0), left: t.left + c.panels - (c.released ?? 0) }), { released: 0, left: 0 });
        setZipped({ name, cuts: !!done.cuts?.zip, ...total, stock: done.cuts?.sheets?.notes.filter((t) => /leftover|already cut|^STOP/i.test(t)) ?? [] });
        setJob(inHand(done.job, going && version && !done.changes?.length ? version.lines : done.changes, done.done.message));
        setSavedAs(readJobZip(zip, "job"));
        setAppr(done.job.approval);
      }
    } catch (e) {
      if (run.current === mine) setProblem(`Not saved. ${(e as Error).message}`);
    } finally {
      if (run.current === mine) setBusy("");
    }
  };

  /** The one PDF to send out before anything is cut. */
  const makeSet = async () => {
    if (!file || !(list || all)) return;
    const mine = run.current;
    setProblem("");
    setBusy("Drawing the approval set\u2026");
    await breathe();
    try {
      const counted = await countJob({ ...input(mine), ...goOn(false), ...(await detailsNow()) });
      if (!counted || run.current !== mine) return;
      // Panels that are not cut alike have numbers of their own on the labels, so the set has them too.
      const made = cuts && (every || !!color) ? await counted.cutAll() : undefined;
      const set = counted.approval(filledIn(info), today(), made?.all.renamed.length ? made.numberOf : undefined);
      const saved = await saveNew({ suggestedName: `${fileStem(file.name.replace(/\.pdf$/i, ""))} ${APPROVAL_FILE.toLowerCase()}`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: set.pdf }, "The approval set is saved. Look through it before you send it. Save Whole Job keeps a copy.");
      if (!saved || run.current !== mine) return;
      rememberCompany(info);
      setApproval(true);
      setAppr((a) => withSet(a, set.record));
      setSendWith(set.message);
    } catch (e) {
      if (run.current === mine) setProblem(`No approval set was made. ${(e as Error).message}`);
    } finally {
      if (run.current === mine) setBusy("");
    }
  };

  /** Files for damaged panels, from the job as it was saved. */
  const recut = async (ask: { panels: string; wall: string; pieces: string }): Promise<Recut | null> => {
    if (!file || !savedAs || !open.current) return null;
    const mine = run.current;
    setProblem("");
    setBusy("Finding the damaged panels in the saved job\u2026");
    await breathe();
    try {
      const made = await recutJob({ open: open.current, bytes: file.bytes, name: file.name, job: savedAs.job, ...(savedAs.fixes ? { fixes: savedAs.fixes } : {}), ...(savedAs.cutting ? { cutting: savedAs.cutting } : {}), ...(savedAs.drawing ? { drawing: savedAs.drawing } : {}), ...(savedAs.drawings ? { drawings: savedAs.drawings } : {}), ...ask, date: today(), page: async (k) => pages.find((p) => p.page === k) ?? readCutPage(open.current!, k), stop: () => run.current !== mine });
      if (!made) return null;
      const saved = await saveNew({ suggestedName: `${made.name}.zip`, filters: [{ name: "ZIP", extensions: ["zip"] }], data: recutZip(made) }, `Recut ${made.no} is saved. Open "${SUMMARY_FILE}" in it first.`);
      if (!saved || run.current !== mine) return null;
      // Noted for the next one, and for the job when it is saved again.
      setSavedAs({ ...savedAs, job: made.job });
      setJob((j) => j && { ...j, file: { ...j.file, recuts: made.job.recuts } });
      setSavedKey("");
      return made;
    } catch (e) {
      if (run.current === mine) setProblem(`No recut was made. ${(e as Error).message}`);
      return null;
    } finally {
      if (run.current === mine) setBusy("");
    }
  };

  /** Changed sheets for this job: what is known about the panels goes on to them, and the window shows the new ones. */
  const renew = async (f: { name: string; bytes: Uint8Array }) => {
    if (!file || !going || !open.current) return;
    const mine = run.current;
    setProblem("");
    // Not "Opening" or "Reading", which stand for the PDF that is shown.
    setBusy("New version: opening it\u2026");
    await breathe();
    try {
      const { doc, index } = useDocumentStore.getState();
      const on = (c: string) => numbersOn(doc, file.pdf.print, c, index.ctx);
      const drawn = Object.keys(going.file.last?.numbers ?? {}).some((c) => on(c).length);
      const next = await newVersion({
        job: going,
        set: { asked: asked.trim() ? asked : undefined, scale: scale || undefined, cuts: (cuts && (every || !!color)) || undefined, pages: wanted.length === file.pages ? undefined : wanted, leftovers: spares.trim() || undefined, cutSheets: cutSheets.length ? cutSheets : undefined },
        ...(fixes ? { fixes } : {}),
        old: { open: open.current, bytes: file.bytes, name: file.name },
        now: f,
        ...(await detailsNow()),
        numbers: (c) => numbersOf(on(c), going.file.last?.numbers[c]),
        on: async (step) => { if (run.current === mine) setBusy(`New version: ${step[0].toLowerCase()}${step.slice(1)}`); await breathe(); },
        stop: () => run.current !== mine,
      });
      if (!next || run.current !== mine) return;
      if (drawn) next.version!.lines.push("The panels on the open drawing are still those of the older version. Take them out before you put the new ones on it, or use a new drawing.");
      await take(f.bytes.slice(), f.name, null, next);
    } catch (e) {
      if (run.current === mine) {
        setProblem((e as Error).message);
        setBusy("");
      }
    }
  };

  /** The counted panels as objects of the drawing, to put holes on and to cut from. */
  const put = async () => {
    if (!file || !color || !list) return;
    const mine = run.current;
    setProblem("");
    setBusy("Drawing\u2026");
    try {
      const args = await drawArgs(list, wordsOf(color), used, file.pdf, async () => open.current!);
      if (run.current !== mine) return;
      const r = execute(storeSession, "cutlist.draw", { ...args, ...(drawnNumbers.length ? { replace: true } : {}) });
      if (!r.ok) throw new Error(r.error.message);
      const d = r.data as { panels: number; check?: string[] };
      viewportRef.current?.zoomFit();
      postNotice([`${n(d.panels, "panel")} on the drawing, with the numbers of the list.`, ...(d.check ?? []), "Arrange ▸ Panel Holes puts holes on them. File ▸ Export Panel Cutting Files makes a file for each number."].join(" "));
      onClose();
    } catch (e) {
      if (run.current === mine) {
        setProblem((e as Error).message);
        setBusy("");
      }
    }
  };
  const gone = list?.pieces.filter((p) => p.hand === "out").length ?? 0;
  const corrections = fixes ? fixes.panels.length + fixes.areas.length + fixes.sizes.length + fixes.added.length + (fixes.site?.length ?? 0) : 0;
  const older = !fixes && !!file && !!kept?.some((f) => f.pdf.name === file.name);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label={guided ? "Panel Job" : "Cut List from PDF"} style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: W + 432 }}>
          <b>{guided ? "Panel Job" : "Cut List from PDF"}</b>
          {guided && <JobSteps steps={steps} step={step} onStep={goTo} />}
          {guided && <p className="text-[13px]">{stepTodo(step)}</p>}
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            {on("pdf") && <>
            <label className="mac-btn shrink-0 cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); void pick(); } }}>
              Choose PDF{"\u2026"}
              <input type="file" accept=".pdf" aria-label="PDF" style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void readChosen(f).then((b) => take(b, f.name, null, file ? undefined : (opened ?? undefined))).catch((x: Error) => setProblem(x.message)); e.target.value = ""; }} />
            </label>
            <button className="mac-btn shrink-0" disabled={!!busy} title="Go on with a whole job that was saved as a ZIP, for example after an answer" onClick={() => void leaveFor(() => openSavedJob(!guided))}>Open Saved Job{"\u2026"}</button>
            </>}
            {guided && step === "pdf" && !isTauri() && <button className="mac-btn shrink-0" disabled={!!busy} title="If Safari has unpacked the ZIP by itself, choose the folder it made." onClick={() => void leaveFor(openJobFolder)}>Open Job Folder{"\u2026"}</button>}
            {on("changes") && going?.file.last && file && <PdfButton label="New Version of the PDF" name="New version of the PDF" busy={!!busy} title="The job giver sent changed sheets: the job goes on with them. Panels that are as before keep their number, corrections and holes, and you see what changed." onFile={(f) => void renew(f)} onProblem={setProblem} />}
            <span className="max-w-[320px] truncate" title={file?.name}>{file?.name ?? "not chosen"}</span>
            {file && file.pages > 1 && (
              <>
                <label className="flex items-center gap-1">
                  Show page
                  <select className="mac-field" aria-label="Show page" value={shown} onChange={(e) => setShown(Number(e.target.value))}>
                    {Array.from({ length: file.pages }, (_, i) => <option key={i} value={i + 1}>{i + 1}{wanted.includes(i + 1) ? "" : " (not counted)"}</option>)}
                  </select>
                </label>
                {on("pdf") && <label className="flex items-center gap-1">
                  <input type="checkbox" checked={wanted.includes(shown)} disabled={!!busy} onChange={(e) => use(shown, e.target.checked)} />
                  Count this page
                </label>}
              </>
            )}
            {file && on("pdf") && (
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
          {(problem || scanned) && <p role="alert" className="text-[#b00018]">{problem || scanned}</p>}
          <div className="flex gap-3">
            <svg ref={svg} width={W} height={H} aria-label="The page" className="shrink-0 border border-black" style={{ background: "#ddd", touchAction: "none", cursor: color && !adding ? "grab" : "crosshair" }} onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, from: cam, moved: false }; if (adding) setBox({ a: spot(e), b: spot(e) }); }} onPointerUp={addBox} onPointerMove={onMove} onClick={pointAt} onWheel={onWheel}>
              <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.k})`}>
                {paper && <rect x={0} y={-paper.height} width={paper.width} height={paper.height} fill="#fff" />}
                {paper && picture && <image href={picture.image} x={0} y={-paper.height} width={paper.width} height={paper.height} preserveAspectRatio="none" />}
                {list && <Panels list={list} page={shown} picked={picked} chosen={one} states={guided && (step === "questions" || step === "files") ? (now?.states ?? null) : null} onPanel={click} />}
                {looked?.page === shown && looked.rows.map((r, i) => { const v = (r.lo + r.hi) / 2; const [a, b] = [spanPoint(looked, looked.from, v), spanPoint(looked, looked.to, v)]; return <line key={i} aria-label="What is measured" x1={a.x} y1={-a.y} x2={b.x} y2={-b.y} stroke="#7a2bbf" strokeWidth={4} strokeOpacity={0.6} pointerEvents="none" vectorEffect="non-scaling-stroke" />; })}
                {box && <rect aria-label="New panel" x={Math.min(box.a.x, box.b.x)} y={-Math.max(box.a.y, box.b.y)} width={Math.abs(box.a.x - box.b.x)} height={Math.abs(box.a.y - box.b.y)} fill="#007a33" fillOpacity={0.3} stroke="#007a33" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
                {list?.areas.filter((a) => a.page === shown && a.pieces).map((a) => <text key={a.letter} x={(a.box.minX + a.box.maxX) / 2} y={-a.box.maxY - 6 / cam.k} fontSize={14 / cam.k} fontWeight={700} textAnchor="middle" fill="#b00018" stroke="#fff" strokeWidth={4 / cam.k} paintOrder="stroke">{a.letter}{a.out ? " (not counted)" : ""}</text>)}
              </g>
            </svg>
            <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden pr-1" style={{ height: H }}>
              {guided && step === "pdf" && (
                <div className="flex shrink-0 flex-col gap-2">
                  <JobKind holes={false} busy={!!busy} onOther={() => void leaveFor(() => switchJob(true, file && { name: file.name, path: file.pdf.path ?? null, bytes: file.bytes.slice() }))} />
                  {!file && <ul className="flex list-disc flex-col gap-1 pl-4"><li><b>New job:</b> Choose PDF. It has to come from a drawing program. A scan has no lines to measure.</li><li><b>Go on with a job:</b> Open Saved Job, and choose the ZIP that Save Whole Job made.{isTauri() ? "" : " Safari on a Mac may unpack it by itself after the download: then press Open Job Folder and choose that folder."}</li></ul>}
                  {file && file.pages === 1 && !reading && <span>The PDF has one page, and it is read.</span>}
                  {file && file.pages > 1 && (
                    <fieldset className="flex flex-col gap-1" disabled={!!busy}>
                      <b>Which pages have panels of this job?</b>
                      <div className="flex max-h-[300px] flex-col overflow-auto border border-[#bbb] p-1">
                        {Array.from({ length: file.pages }, (_, i) => i + 1).map((k) => <span key={k} className="flex items-center gap-2"><label className="flex items-center gap-1"><input type="checkbox" aria-label={`Count page ${k}`} checked={wanted.includes(k)} onChange={(e) => use(k, e.target.checked)} />Page {k}</label><button className="underline" onClick={() => setShown(k)}>Show</button></span>)}
                      </div>
                    </fieldset>
                  )}
                </div>
              )}
              {guided && step === "color" && (
                <label className="flex shrink-0 flex-col gap-1">
                  <b>Instructions</b>
                  <textarea className="mac-field resize-none" style={{ height: 70 }} aria-label="Instructions" value={asked} placeholder="What was written about this job, such as an e-mail. Sizes and panel numbers in it are looked up on the sheets. Can stay empty." onChange={(e) => setAsked(e.target.value)} />
                </label>
              )}
              {file && on("color") && (
                <div className="flex shrink-0 flex-col gap-1">
                  <b>Type and color</b>
                  <div className="max-h-[132px] overflow-auto border border-[#bbb] p-1">
                    {colors.some((c) => c.name) && (
                      <label className="flex items-center gap-2">
                        <input type="radio" name="cut-color" aria-label="All colors" disabled={!!busy} checked={every} onChange={() => { setColor(null); setList(null); setPointed([]); setPicked(null); setOne(null); setAdding(false); setEvery(true); }} />
                        <b>{several ? `The ${jobColors!.length} colors of this job` : "All colors of the color key"}</b>
                      </label>
                    )}
                    {choices.map((c, i) => (
                      <label key={i} className="flex items-center gap-2">
                        <input type="radio" name="cut-color" disabled={!!busy} checked={same(color, c)} onChange={() => choose(c)} />
                        <span className="inline-block h-3 w-5 shrink-0 border border-black" style={{ background: hexOf(c.rgb) }} />
                        <span className="truncate" title={c.name ?? ""}>{c.name ?? "a color without a name"}</span>
                      </label>
                    ))}
                    {!busy && !color && !every && <p className="text-[11px] text-[#444]">{choices.length ? "Or click a panel on the page." : "No color key was found. Click a panel on the page to choose its color."}</p>}
                  </div>
                  {color && (
                    <span className="flex items-center gap-2">
                      <label className="flex min-w-0 flex-1 items-center gap-1">Name <input className="mac-field min-w-0 flex-1" aria-label="Name" value={name} placeholder={hexOf(color.rgb)} onChange={(e) => setName(e.target.value)} /></label>
                      <button className="mac-btn px-2" disabled={!!busy} onClick={() => { setColor(null); setList(null); setPointed([]); setPicked(null); }}>Other Color</button>
                    </span>
                  )}
                  {guided && list && !numbers.length && <label className="flex items-center gap-1" title="Only when somebody said which size is P-1. Otherwise it is the most common one.">P-1 is <input className="mac-field w-[110px]" aria-label="Size of P-1" value={firstText} placeholder="the most common" onChange={(e) => setFirstText(e.target.value)} onBlur={setFirstSize} onKeyDown={(e) => { if (e.key === "Enter") setFirstSize(); }} /></label>}
                  {guided && every && <span className="text-[11px] text-[#444]">One job for every color. Panel numbers start again at P-1 for each color, so each color gets its own folder of cutting files, and no two colors share a sheet.</span>}
                </div>
              )}
              <b role="status" className="shrink-0">{busy || (list ? `${n(list.count, "panel")}, ${n(list.sizes.length, "size")}, ${areaText(list.face, list.units)}${list.joint ? ` (${areaText(list.cover, list.units)} of wall with joints)` : ""}` : all ? `${n(counted.reduce((s, c) => s + c.list.count, 0), "panel")}, ${n(counted.length, "color")}, ${areaText(counted.reduce((s, c) => s + c.list.face, 0), all.units)}` : "")}</b>
              {(list || all) && on("folds") && <Extras flush={guided ? flush : undefined} key={all ? "all" : words} all={!!all} fold={all ? (general?.fold ?? null) : list!.fold} bend={bendIn(fixes, all ? null : color)} waste={all ? (general?.waste ?? null) : list!.waste} stock={all ? (general?.stock ?? null) : list!.stock} hardware={all ? (general?.hardware ?? {}) : list!.hardware} units={(all ?? list!).units} busy={!!busy} onProblem={setProblem} onSet={(args) => apply("cutlist.extra", { ...args, ...(all ? {} : { color: words }) })} />}
              {list?.stock && on("folds") && (
                <details className="shrink-0">
                  <summary className="cursor-pointer" aria-label="Sheets to buy"><b>{stock ? stock.notes[0] : "Working out the full sheets\u2026"}</b></summary>
                  <ul className="max-h-[110px] overflow-auto text-[11px]">{stock?.notes.slice(1).map((t, i) => <li key={i}>{t}</li>)}</ul>
                </details>
              )}
              {list && on("folds") && <ul className="shrink-0 text-[11px]" aria-label="Edges, profile and fasteners">{edgeLines(list).map((t) => <li key={t}>{t}</li>)}</ul>}
              {siteLists.length > 0 && on("changes") && <SiteSizes key={all ? "site all" : `site ${words}`} lists={siteLists} known={job?.file.last?.spans ?? NO_SPANS} sites={fixes?.site ?? NO_SITES} panel={panel && !panel.out ? panel : null} pdf={file!.name} busy={!!busy} onProblem={setProblem} onSites={(site) => apply("cutlist.site", { site })} onLook={(s, go) => { setLooked(s); if (s && go) lookAt(s.page, spanPlace(s).box); }} onSave={(data) => void saveNew({ suggestedName: MEASURE_FILE, filters: [{ name: "PDF", extensions: ["pdf"] }], data }).catch((e: Error) => setProblem(`Not saved. ${e.message}`))} />}
              {guided && step === "changes" && (
                <>
                  {<CutSheets several={every} last={going?.file.last?.sheets ?? []} cut={cutSheets} busy={!!busy} onCut={setCutSheets} />}
                  <div className="shrink-0 border border-[#bbb] p-2"><b>A changed PDF</b><p>{going?.file.last ? "Press New Version of the PDF above. Panels that are as before keep their number and corrections, and you see what changed." : "Once the job is saved, it can go on with a new version of the PDF from here."}</p></div>
                  <div className="shrink-0 border border-[#bbb] p-2">{going && savedAs?.job.last ? <RecutPanels busy={!!busy} several={savedAs.job.last.result.colors.length > 1} onRecut={recut} /> : <><b>A damaged panel</b><p>Once the job is saved, a damaged panel can be cut again from here.</p></>}</div>
                </>
              )}
              {guided && going?.changes && on("questions", "files") && (
                <div className="shrink-0 border border-black p-1" role="status" aria-label="What changed">
                  <b>{going.changes.length ? "Changed since the last run" : "Nothing changed since the last run."}</b>
                  <ul className="max-h-[110px] overflow-auto">{going.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
                </div>
              )}
              {now && on("questions", "files") && guided && <StateLegend rows={now.rows} />}
              {guided && step === "questions" && fresh && <JobQuestions items={look!.done.items} settled={look!.done.settled} ticked={ticked} pdf={file!.name} busy={!!busy} onTicked={setTicked} onSame={(leave, color) => apply("cutlist.omit", { panel: leave, color })} onShow={(p) => lookAt(p.page, p.box)} onStep={goTo} />}
              {guided && step === "approval" && (list || all) && <ApprovalStep info={info} onInfo={setInfo} items={fresh ? unsettled(look!.done.items, ticked) : null} busy={!!busy || laying} message={sendWith} onMake={() => void makeSet()} onOwn={(f) => { setOwnPdf(f?.bytes ?? null); setApproval(true); setInfo((i) => { const { own: _o, ...rest } = i; return f ? { ...rest, own: { name: f.name } } : rest; }); }} onProblem={setProblem} />}
              {guided && step === "approval" && (list || all) && <ApprovalAnswers approval={appr} status={fresh ? (look!.done.approval ?? null) : null} busy={!!busy || laying} onApproval={setAppr} onSigned={(copy) => setSigned((all) => [...all.filter((q) => q.name !== copy.name), copy])} onProblem={setProblem} />}
              {guided && (step === "questions" || step === "approval" || step === "files") && failed === key && !busy && <span><button className="mac-btn px-2" onClick={() => setFailed("")}>Try Again</button></span>}
              {guided && step === "files" && now && (
                <div className="flex shrink-0 flex-col gap-2">
                  {recalled.length > 0 && <div role="alert" className="border border-[#b00018] p-1 text-[#b00018]"><b>STOP, a released panel has changed.</b><ul>{recalled.map((t) => <li key={t}>{t}</li>)}</ul></div>}
                  <ReleasePanels approvalNo={look!.done.items.find((q) => q.approval)?.no} rows={now.rows} units={(all ?? list!).units} busy={!!busy} picked={toCut} onRelease={(keys) => setPicks({ key, rows: new Set([...toCut, ...keys]) })} onBack={takeBack} onShow={(q) => { if (list) return showSize(q.id); const c = counted.find((k) => wordsOf(k.color) === q.color); const p = c?.list.pieces.find((k) => !k.out && k.id === q.id); if (p) lookAt(p.page, p.box); }} />
                  <p className="text-[11px] text-[#444]">{CUT_WARNING} Where the wall stands already, measure it first: <button className="underline" onClick={() => goTo("changes")}>Changes</button> has the list. Let the shop cut one panel from scrap before any real one.</p>
                  <label className="flex items-start gap-1" title="The panels at true size as a drawing, and a DXF for every panel number"><input type="checkbox" className="mt-[3px]" aria-label="Also the cutting files" checked={cuts} onChange={(e) => setCuts(e.target.checked)} /> {every ? "Also the drawings and the cutting files, a folder for each color" : "Also the drawing and the cutting files"}</label>
                  <label className="flex items-center gap-1">Labels <select className="mac-field" aria-label="Label format" disabled={!!busy} value={labelPreset} onChange={(e) => setLabelPreset(e.target.value === "thermal" ? "thermal" : "sheet")}><option value="sheet">Avery sheets</option><option value="thermal">4" x 2" thermal roll</option></select></label>
                  {cuts && (every || !!color) && <LeftoverPieces several={every} value={spares} busy={!!busy} priorCount={priorLeftovers.length} onChange={setSpares} onLoadPrior={(pieces) => setPriorLeftovers((prev) => { const seen = new Set(prev.map((p) => p.key)); return [...prev, ...pieces.filter((p) => !seen.has(p.key))]; })} onClearPrior={() => setPriorLeftovers([])} />}
                  <span className="flex items-center gap-2"><button className="mac-btn px-2" disabled={!!busy || laying || !ready} title="Cut list, marked PDF, sheet layouts, labels, questions and cutting files, together in a ZIP" onClick={() => void saveJob()}><b>Save Whole Job{"\u2026"}</b></button>{saved && <span role="status">Saved as it is now.</span>}</span>
                  {zipped && saved && (
                    <div className="border border-black p-1" aria-label="What to do now">
                      <b>What to do now</b>
                      <ol className="list-decimal pl-5">
                        <li>{isTauri() ? "" : "It is with your downloads. "}Unpack "{zipped.name}" and open "{SUMMARY_FILE}" in it.{isTauri() ? "" : " Safari may have unpacked it already."}</li>
                        {zipped.cuts && <li>{zipped.released ? `For the shop: "${CUTS_FILE}". ${every ? `"${CUTS_FILE}" has a folder for each color. In each, only` : "Only"} the folder "${STATES[0].words}" may be cut, ${every ? "in all" : "with"} ${n(zipped.released, "panel")}.` : `Nothing may be cut yet: no panel is released, and "${CUTS_FILE}" says so.${every ? " It has a folder for each color." : ""}`}</li>}
                        {zipped.left > 0 && <li>{n(zipped.left, "panel")} {zipped.left === 1 ? "is" : "are"} not released. Settle the questions, compare the panels, release them and save again.</li>}
                        {zipped.stock.map((t) => <li key={t}>{t}</li>)}
                        {zipped.cuts && <li>When the shop has cut full sheets or leftover pieces, mark them at <button className="underline" onClick={() => goTo("changes")}>Changes</button> before anyone makes new files.</li>}
                        <li>Keep {isTauri() ? "the ZIP. Open Saved Job goes on with it" : "the ZIP or its folder. Open Saved Job or Open Job Folder goes on with it"}, also on another computer.</li>
                      </ol>
                    </div>
                  )}
                </div>
              )}
              {!guided && (list || all) && (
                <details className="shrink-0 border border-[#bbb] p-2" open={wholeOpen} onToggle={(e) => setWholeOpen(e.currentTarget.open)}>
                  <summary className="cursor-pointer"><b>Whole job in one file</b></summary>
                  <div className="flex flex-col gap-1 pt-1">
                    {going && <JobAnswers job={going} busy={!!busy} hint="First change here what the answer changes: a panel's size, folded edges, waste or the full sheet. Then tick the question and save the job again. Panels keep their numbers." onTicked={(ticked) => setJob({ ...going, ticked })} onSame={(same) => setJob({ ...going, same })} onRelease={(release) => setJob({ ...going, release })} />}
                    {going && savedAs?.job.last && <RecutPanels busy={!!busy} several={savedAs.job.last.result.colors.length > 1} onRecut={recut} />}
                    <textarea className="mac-field resize-none" style={{ height: 44 }} aria-label="What the job giver wrote" value={asked} placeholder="Paste what the job giver wrote. Sizes and panel numbers in it are looked up on the sheets." onChange={(e) => setAsked(e.target.value)} />
                    {(list || all) && <label className="flex items-start gap-1" title="The panels at true size as a drawing, and a DXF for every panel number"><input type="checkbox" className="mt-[3px]" checked={cuts} onChange={(e) => setCuts(e.target.checked)} /> Also the drawing and the cutting files</label>}
                    <label className="flex items-center gap-1">Labels <select className="mac-field" aria-label="Label format" disabled={!!busy} value={labelPreset} onChange={(e) => setLabelPreset(e.target.value === "thermal" ? "thermal" : "sheet")}><option value="sheet">Avery sheets</option><option value="thermal">4" x 2" thermal roll</option></select></label>
                    {(list || all) && cuts && <LeftoverPieces several={every} value={spares} busy={!!busy} priorCount={priorLeftovers.length} onChange={setSpares} onLoadPrior={(pieces) => setPriorLeftovers((prev) => { const seen = new Set(prev.map((p) => p.key)); return [...prev, ...pieces.filter((p) => !seen.has(p.key))]; })} onClearPrior={() => setPriorLeftovers([])} />}
                    {(list || all) && going?.file.last && <CutSheets several={every} last={going.file.last.sheets ?? []} cut={cutSheets} busy={!!busy} onCut={setCutSheets} />}
                    {zipped?.stock.map((t) => <span key={t} className="text-[11px]">{t}</span>)}
                    <span className="flex flex-wrap items-center gap-2">
                      {list && !numbers.length && <label className="flex items-center gap-1" title="Only when the job giver said which size is P-1. Otherwise it is the most common one.">P-1 is <input className="mac-field w-[110px]" aria-label="Size of P-1" value={firstText} placeholder="the most common" onChange={(e) => setFirstText(e.target.value)} onBlur={setFirstSize} onKeyDown={(e) => { if (e.key === "Enter") setFirstSize(); }} /></label>}
                      <button className="mac-btn px-2" disabled={!!busy || laying || !(list?.count || counted.length)} title="Cut list, marked PDF, sheet layouts and the questions to send, together in a ZIP" onClick={() => void saveJob()}>Save Whole Job{"\u2026"}</button>
                    </span>
                  </div>
                </details>
              )}
              {all && on("color", "panels") && (
                <div className="min-h-[220px] flex-1 overflow-auto">
                  <table className="w-full text-left [&_td+td]:whitespace-nowrap [&_td+td]:pl-2 [&_th+th]:pl-2" aria-label="All colors">
                    <thead><tr><th>Type and color</th><th className="text-right">Panels</th><th className="text-right">Sizes</th><th className="text-right">Face</th><th className="text-right">Material</th>{counted.some((c) => c.list.stock) && <th className="text-right">Full sheets</th>}<th className="text-right">Not sure</th></tr></thead>
                    <tbody>
                      {counted.map((c) => (
                        <tr key={c.name} className="cursor-pointer border-b border-[#ddd]" title="Show this color" onClick={() => !busy && choose(c.color)}>
                          <td><span className="mr-1 inline-block h-3 w-4 border border-black align-middle" style={{ background: hexOf(c.color.rgb) }} />{c.name}</td><td className="text-right">{c.list.count}</td><td className="text-right">{c.list.sizes.length}</td><td className="text-right">{areaText(c.list.face, c.list.units)}</td><td className="text-right">{areaText(c.list.order, c.list.units)}</td>{counted.some((q) => q.list.stock) && <td className="text-right" title={stocks.get(c.list)?.notes.join(" ")}>{c.list.stock ? (stocks.get(c.list)?.sheets ?? "\u2026") : "no size given"}</td>}<td className="text-right" style={{ color: UNSURE }}>{c.list.sizes.reduce((s, q) => s + q.unsure, 0) || ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="pt-1 text-[11px] text-[#444]">Click a color to see its panels and correct them. Material is the area of the cut sizes, with waste where it is given.{cuttable.length > 0 ? " The spreadsheet says what the full sheets assume." : ""}</p>
                  <div className="pt-2">
                    <b>To check</b>
                    <ul className="flex flex-col gap-1">
                      <li>{CUT_WARNING}</li>
                      {all.checks.map((c, i) => <li key={i}>{c.box && c.page ? <button className="text-left underline" onClick={() => lookAt(c.page!, c.box!)}>{c.text}</button> : c.text}</li>)}
                    </ul>
                  </div>
                </div>
              )}
              {list && (on("panels") || (panel && on("questions", "files", "changes"))) && (
                <div className={`flex shrink-0 flex-col gap-1 border border-[#bbb] p-2${guided && step !== "panels" ? " order-first" : ""}`}>
                  {panel && its ? (
                    <>
                      <span className="flex items-center justify-between gap-2"><b>{panel.out ? "Not counted" : panel.id}, page {panel.page}</b><button className="underline" onClick={() => { setOne(null); setPicked(null); }}>Done</button></span>
                      {panel.doubt && <span style={{ color: UNSURE }}>{panel.doubt}</span>}
                      {panel.read && <span>Read as {say(panel.read[0])} x {say(panel.read[1])}.</span>}
                      {!panel.out && (
                        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); setSize(); }}>
                          <label>Width <input className="mac-field w-[76px]" aria-label="Panel width" value={typed.width} onChange={(e) => setTyped({ ...typed, width: e.target.value })} /></label>
                          <label>Height <input className="mac-field w-[76px]" aria-label="Panel height" value={typed.height} onChange={(e) => setTyped({ ...typed, height: e.target.value })} /></label>
                          <button type="submit" className="mac-btn px-2" disabled={!!busy}>Set Size</button>
                          {alike.length > 1 && <label className="flex items-center gap-1"><input type="checkbox" aria-label="All of this size" checked={typed.all} onChange={(e) => setTyped({ ...typed, all: e.target.checked })} />all {alike.length} of {panel.id}</label>}
                        </form>
                      )}
                      {panelType && (
                        <span className="flex flex-wrap items-center gap-2">
                          Type: {panelType}
                          {typeChoices.length > 1 && typeChoices.map((t) => <button key={t} className="mac-btn px-2" disabled={!!busy || t === panelType} onClick={() => apply("cutlist.set", { panel: panel.key, type: t })}>It Is {t}</button>)}
                        </span>
                      )}
                      {panelType && typeChoices.length > 1 && <span className="text-[11px] text-[#444]">{panel.elsewhere ? `It is ${panelType}, so it is not in this list. ` : ""}A type you give also settles the other panels of the same wall, where the sheet names no type there.</span>}
                      <span className="flex flex-wrap gap-2">
                        {panel.doubt && !panel.out && <button className="mac-btn px-2" disabled={!!busy} onClick={count}>It Is Right</button>}
                        {panel.elsewhere ? null : panel.out ? <button className="mac-btn px-2" disabled={!!busy} onClick={count}>{its.out ? "Count Its Area" : "Count It"}</button> : <button className="mac-btn px-2" disabled={!!busy} onClick={leave}>{panel.hand === "added" ? "Take Away" : "Leave Out"}</button>}
                        {own && panel.hand !== "added" && <button className="mac-btn px-2" disabled={!!busy} onClick={() => apply("cutlist.clear", { panel: panel.key })}>As It Was Read</button>}
                      </span>
                    </>
                  ) : (
                    <span className="text-[11px] text-[#444]">{adding ? "Draw a box around the panel, from corner to corner." : "Click a panel on the page to type its size, confirm it or leave it out."}</span>
                  )}
                  <span className="flex flex-wrap items-center gap-2">
                    {doubtful.length > 0 && <button className="mac-btn px-2" disabled={!!busy} onClick={next}>Next Not Sure ({doubtful.length})</button>}
                    <button className="mac-btn px-2" disabled={!!busy || !wanted.includes(shown)} aria-pressed={adding} onClick={() => { setAdding(!adding); setBox(null); setOne(null); }}>{adding ? "Stop Adding" : "Add a Panel"}</button>
                  </span>
                  {corrections > 0 && <span className="text-[11px] text-[#444]">{n(corrections, "correction")} for this PDF{guided ? ". Save Whole Job keeps" : " in the open drawing. Save the drawing to keep"} {corrections === 1 ? "it" : "them"}.</span>}
                  {older && <span className="text-[11px]" style={{ color: UNSURE }}>The corrections in this drawing are for another version of this PDF, so they are not used.</span>}
                </div>
              )}
              {list && on("panels") && (
                <div className="min-h-[220px] flex-1 overflow-auto">
                  {list.areas.filter((a) => a.pieces).length > 1 && (
                    <div className="pb-2">
                      <b>Areas to count</b>
                      {list.areas.filter((a) => a.pieces).map((a) => (
                        <span key={a.letter} className="flex items-center gap-1">
                          <input type="checkbox" aria-label={`Area ${a.letter}`} disabled={!!busy} checked={!a.out} onChange={(e) => switchArea(a.letter, e.target.checked)} />
                          <button className="text-left underline" onClick={() => lookAt(a.page, a.box)}>{a.letter}, page {a.page}: {n(a.pieces, "panel")}, {areaText(a.face, list.units)}</button>
                        </span>
                      ))}
                    </div>
                  )}
                  <table className="w-full text-left">
                    <thead><tr><th>Panel</th><th>Face width</th><th>Face height</th>{list.fold && <><th>Cut width</th><th>Cut height</th></>}<th className="text-right">Count</th><th className="text-right">Area</th></tr></thead>
                    <tbody>
                      {list.sizes.map((s) => (
                        <tr key={s.id} className="cursor-pointer border-b border-[#ddd]" aria-selected={picked === s.id} title={[s.words, s.written === "written" ? "Both sizes are written on the sheet." : s.written === "on site" ? "Worked out from what was measured on site." : s.written === "by hand" ? "Given by hand." : "Measured from the lines, where no size is written."].filter(Boolean).join(". ")} style={picked === s.id ? { background: "#cfe0ff" } : undefined} onClick={() => showSize(s.id)}>
                          <td><b>{s.id}</b>{s.rect ? "" : " *"}{s.unsure ? <span style={{ color: UNSURE }} title={`Not sure about ${n(s.unsure, "panel")}`}> ?</span> : null}</td><td>{say(s.width)}</td><td>{say(s.height)}</td>{list.fold && <><td>{say(s.cutWidth)}</td><td>{say(s.cutHeight)}</td></>}<td className="text-right">{s.count}</td><td className="text-right">{areaText(s.face * s.count, list.units)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {list.sizes.some((s) => !s.rect) && <p className="pt-1 text-[11px] text-[#444]">* notched or slanted. The spreadsheet says how.</p>}
                  <p className="pt-1 text-[11px] text-[#444]">{list.sizes.some((s) => s.unsure) ? "Red outline and ?: not sure, see below. " : ""}Green outline: corrected or confirmed by hand.{gone ? ` ${n(gone, "panel")} left out.` : ""}</p>
                  <div className="pt-2">
                    <b>To check</b>
                    <ul className="flex flex-col gap-1">
                      <li>{CUT_WARNING}</li>
                      {list.checks.map((c, i) => (
                        <li key={i}>
                          {c.box && c.page ? <button className="text-left underline" onClick={() => lookAt(c.page!, c.box!)}>{c.text}</button> : c.text}
                          {c.leave && <button className="mac-btn ml-1 px-2" disabled={!!busy} onClick={() => apply("cutlist.omit", { panel: c.leave, color: words })}>Leave Out</button>}
                          {c.count && <button className="mac-btn ml-1 px-2" disabled={!!busy} onClick={() => c.count!.every((p) => apply("cutlist.add", { page: p.page, color: words, box: [p.box.minX, p.box.minY, p.box.maxX, p.box.maxY].map((v) => +v.toFixed(2)) }))}>Count {c.count.length === 1 ? "It" : "Them"}</button>}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button className="mac-btn" disabled={!paper} onClick={() => void whole()}>Whole Page</button>
            {!guided && <>
            <button className="mac-btn" disabled={!!busy || laying || !(list?.count || counted.length)} onClick={() => void save("list")}>Save Spreadsheet{"\u2026"}</button>
            <button className="mac-btn" disabled={!!busy || !(list?.count || counted.length)} onClick={() => void save("pdf")}>{every ? "Save Marked PDFs" : "Save Marked PDF"}{"\u2026"}</button>
            {(laying || cuttable.length > 0) && <button className="mac-btn" disabled={!!busy || laying} title="A drawing of every full sheet with its pieces" onClick={() => void save("sheets")}>Save Sheet Layouts{"\u2026"}</button>}
            {!every && <button className="mac-btn" disabled={!!busy || !list?.count} title="Draws the counted panels at true size with these numbers, for holes and cutting files" onClick={() => void put()}>{drawnNumbers.length ? "Update Panels on Drawing" : "Put Panels on Drawing"}</button>}
            </>}
            {guided && at > 0 && <button className="mac-btn" onClick={() => goTo(STEPS[at - 1].id)}>Back</button>}
            {guided && nextStep && <button className="mac-btn" disabled={!steps[at + 1].ready || reading} onClick={() => goTo(nextStep.id)}><b>Next: {nextStep.name}</b></button>}
            <button className="mac-btn" onClick={() => void close()}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
