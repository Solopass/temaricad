// The Panel Job window for an estimate of folded trim: a profile, the lengths of the runs and the sheets are typed in, and the
// numbers count along. There is no PDF. The whole job is saved as a ZIP, which this window opens again (state/trimJob).
import { useEffect, useMemo, useRef, useState } from "react";
import { host } from "../api/host";
import { isPdf } from "../io/pdfPage";
import { pdfPrint } from "../io/pdfStamp";
import { isTauri, openFile } from "../io/platform";
import { roomOn, trimOf } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { measured, measuredText } from "../kernel/trimMeasure";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { TrimMeasure } from "./TrimMeasure";
import type { SheetUnits } from "../kernel/sheetDims";
import { ENDS, SIDES_OF_SOFFIT, trimLength, faceOf, type TrimEnd, type TrimPieceTyped, type TrimProfileTyped, type TrimRunTyped, type TrimSoffitTyped, type TrimTyped } from "../kernel/trim";
import { stockSoon, type StockCount } from "../state/cutStock";
import { fileStem } from "../state/cutListFiles";
import { saveNew } from "../state/fileCommands";
import { TRIM_STEPS, type StepId, trimStepsNow, unsettled } from "../state/jobSteps";
import { SUMMARY_FILE, wordingOf } from "../state/panelJob";
import { type OpenedJob, openJobFolder, openSavedJob, switchJob } from "../state/savedJob";
import { MEASURE_FIRST, type Estimate, type TrimJobFile, type TrimSheets, estimate, exampleTrim, jobName, listsOf, numberTable, numbersText, sheetPlan, sheetsOf, trimFiles, trimQuestions, trimZip } from "../state/trimJob";
import { JobKind, JobQuestions, JobSteps, stepTodo } from "./JobGuide";
import { SizeField, badSize } from "./SizeField";
import { useEscape } from "./useEscape";

const mm = (v: number) => `${+v.toFixed(3)}mm`;
const END_WORDS: Record<TrimEnd, string> = { outside: "Outside corner", inside: "Inside corner", straight: "Mitred, no step (ridge, slope)", butt: "Goes on in the next run", end: "Stops (wall or closed)" };
/** The run from above, its left end: tiny pictures of the five ways it can end. */
const END_PICTURES: Record<TrimEnd, string> = { outside: "M38 6H8V22", inside: "M38 16H8V2M38 22H2", straight: "M38 8L20 12L2 8M38 16L20 20L2 16M20 12V20", butt: "M38 8H14M38 16H14M10 8H2M10 16H2", end: "M38 8H12V16H38M8 2V22" };

const empty = (units: SheetUnits): TrimJobFile => ({
  pdf: "",
  trim: { units, buildings: [{ name: "Building 1" }], profiles: [{ name: "Profile 1", pieces: [{ name: "top", face: "" }], below: "free" }], runs: [{ building: "Building 1", name: "Run 1", profile: "Profile 1", length: "", ends: ["", ""] }] },
});
const optionally = (text: string | undefined, units: SheetUnits): number | null => {
  if (!text?.trim()) return null;
  try {
    return trimLength(text, units, "");
  } catch {
    return null;
  }
};
const readable = (text: string | undefined, units: SheetUnits) => !text?.trim() || optionally(text, units) !== null;

/** A name that takes what hangs on it along, once it is typed. */
function NameField({ value, label, width, onCommit }: { value: string; label: string; width: number; onCommit(name: string): void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text !== null && text.trim() && text.trim() !== value) onCommit(text.trim());
    setText(null);
  };
  return <input className="mac-field" style={{ width }} aria-label={label} value={text ?? value} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />;
}
function Typed({ value, label, width, bad, placeholder, onChange }: { value: string; label: string; width: number; bad?: boolean; placeholder?: string; onChange(v: string): void }) {
  return <input className="mac-field" style={{ width, ...(bad ? { borderColor: "#d6001c" } : {}) }} aria-label={label} aria-invalid={!!bad} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />;
}

/** The profile from the side: how far back each piece stands, and the joints, to scale. */
function ProfilePicture({ p, units, joint }: { p: TrimProfileTyped; units: SheetUnits; joint: number }) {
  const rows = p.pieces.map((q) => {
    let face = 0;
    try {
      face = faceOf(q, units, "");
    } catch {
      face = 0;
    }
    return { face, back: optionally(q.back, units) ?? 0 };
  });
  const high = rows.reduce((s, r) => s + r.face, 0) + joint * Math.max(0, rows.length - 1);
  if (!(high > 0)) return null;
  const k = 90 / high;
  let y = 0;
  return (
    <svg width={70} height={94} aria-label={`Side view of ${p.name}`} className="shrink-0">
      {rows.map((r, i) => {
        const at = y;
        y += r.face * k + joint * k;
        const x = 6 + Math.min(40, r.back * k);
        return <g key={i}><rect x={x} y={at + 2} width={10} height={Math.max(1, r.face * k)} fill="#9db4e8" stroke="#0b2e83" />{p.between?.[i - 1] === "open" && <text x={x + 14} y={at + 5} fontSize={8}>open</text>}</g>;
      })}
    </svg>
  );
}

export function TrimJobDialog({ onClose, opened }: { onClose(): void; opened?: OpenedJob | null }) {
  const [job, setJob] = useState<TrimJobFile>(() => (opened?.job.trim ? (opened.job as TrimJobFile) : empty("in")));
  const [step, setStep] = useState<StepId>(opened ? "questions" : "profile");
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(!!opened);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [copied, setCopied] = useState("");
  const [sheets, setSheets] = useState<{ of: string; sheets: TrimSheets } | null>(null);
  const [sheet, setSheet] = useState<[number | null, number | null] | null>(null);
  const [pdf, setPdf] = useState<{ name: string; bytes: Uint8Array; open: OpenPdf } | null>(null);
  /** Measuring: the run that was asked for, or null for the next one. */
  const [measuring, setMeasuring] = useState<{ run: number | null } | null>(null);
  const live = useRef<OpenPdf | null>(null);
  const gone = useRef(false);
  const t = job.trim;
  const takePdf = async (bytes: Uint8Array, name: string) => {
    if (!isPdf(bytes)) throw new Error(`"${name}" is not a PDF.`);
    // Reading a PDF takes its bytes away.
    const open = await openPdf(bytes.slice());
    if (gone.current) return open.close();
    live.current?.close();
    live.current = open;
    setPdf({ name, bytes, open });
  };
  useEffect(() => {
    gone.current = false;
    if (opened?.pdf) void takePdf(opened.pdf.bytes, opened.pdf.name).catch((x: Error) => setProblem(x.message));
    else if (opened?.job.pdf) setProblem(`The PDF of this job is not in "${opened.name}". Choose "${opened.job.pdf}" at Lengths to measure on it.`);
    return () => {
      gone.current = true;
      live.current?.close();
      live.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const units: SheetUnits = t.units === "mm" ? "mm" : "in";

  const counted = useMemo((): { e: Estimate | null; why: string } => {
    try {
      return { e: estimate(job), why: "" };
    } catch (x) {
      return { e: null, why: (x as Error).message };
    }
  }, [job]);
  const e = counted.e;
  /** Counting sheets hangs on these alone, not on ticked questions. */
  const of = useMemo(() => JSON.stringify([job.trim, job.fold, job.sheet, job.gap, job.margin, job.turn, job.left, job.right, job.top, job.bottom]), [job]);
  const fresh = sheets?.of === of ? sheets.sheets : null;
  const panels = e?.total.panels ?? 0;
  const needsSheets = (step === "sheets" || step === "questions" || step === "files") && !!e?.rules.stock && panels > 0;
  const count = async (est: Estimate, stop: () => boolean): Promise<TrimSheets | undefined> => {
    const plan = sheetPlan(job, est);
    const counts: (StockCount | null)[] = [];
    for (const list of listsOf(plan)) {
      const s = await stockSoon(list, stop);
      if (s === undefined) return undefined;
      counts.push(s);
    }
    return sheetsOf(plan, counts, est.result.buildings.length);
  };
  useEffect(() => {
    if (!needsSheets || fresh) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const s = await count(e!, () => stopped);
        if (s) setSheets({ of, sheets: s });
      } catch (x) {
        if (!stopped) setProblem((x as Error).message);
      }
    }, 300);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [of, needsSheets, !!fresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (next: TrimJobFile) => {
    setJob(next);
    setDirty(true);
    setSaved(false);
    setProblem("");
  };
  const set = (part: Partial<TrimTyped>) => change({ ...job, trim: { ...t, ...part } });
  const rule = (part: Partial<TrimJobFile>) => change({ ...job, ...part });
  const items = useMemo(() => (e && panels ? trimQuestions(job, e, fresh) : []), [job, e, fresh, panels]);
  const ticked = job.answered ?? [];
  const left = unsettled(items, ticked).filter((q) => q.ask).length;

  const close = async () => {
    if (dirty && !(await host().confirm("This job is not saved as it is now. Close it anyway? Files > Save Whole Job keeps it."))) return;
    onClose();
  };
  const leaveFor = async (what: () => unknown) => {
    if (!dirty || (await host().confirm("This job is not saved as it is now. Leave it anyway?"))) await what();
  };
  useEffect(() => {
    if (!dirty) return;
    const h = (x: BeforeUnloadEvent) => x.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);
  useEscape(() => void (measuring ? setMeasuring(null) : close()));
  const fill = (next: TrimJobFile) => void leaveFor(() => { setSheet(null); live.current?.close(); live.current = null; setPdf(null); change(next); });
  const choosePdf = async () => {
    try {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (!f) return;
      const bytes = new Uint8Array(f.bytes);
      if (!isPdf(bytes)) throw new Error(`"${f.name}" is not a PDF.`);
      const print = pdfPrint(bytes);
      const marked = t.runs.filter((r) => r.at).length;
      const other = !!t.print && t.print !== print;
      if (other && marked && !(await host().confirm(`This is another PDF, or another version of it. The lengths stay, and the measured points of ${marked} runs are taken off. Go on?`))) return;
      await takePdf(bytes, f.name);
      change({ ...job, pdf: f.name, trim: { ...t, print, ...(other ? { runs: t.runs.map(({ at: _at, ...r }) => r) } : {}) } });
    } catch (x) {
      setProblem((x as Error).message);
    }
  };

  const save = async () => {
    const wrong = badSize();
    if (wrong) return setProblem(wrong);
    if (!e) return setProblem(counted.why);
    setBusy("Saving\u2026");
    setProblem("");
    try {
      const s = e.rules.stock ? (fresh ?? (await count(e, () => false))!) : null;
      if (job.pdf && !pdf) throw new Error(`Choose "${job.pdf}" at Lengths first, so that it is saved with the job.`);
      const run = trimFiles(job, e, s, pdf?.bytes);
      const r = await saveNew({ suggestedName: `${fileStem(jobName(job))} job.zip`, filters: [{ name: "ZIP", extensions: ["zip"] }], data: trimZip(run, pdf ?? undefined) }, `The whole job is saved. Open "${SUMMARY_FILE}" in it first. To go on after an answer: Open Saved Job.`);
      if (r) {
        setSaved(true);
        setDirty(false);
      }
    } catch (x) {
      setProblem((x as Error).message);
    }
    setBusy("");
  };
  const copyNumbers = async () => {
    if (!e) return;
    const text = `${numbersText(e, fresh)}\n${MEASURE_FIRST}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch {
      setCopied("");
    }
  };

  const steps = trimStepsNow({
    panels, profile: t.profiles.some((p) => p.pieces.some((q) => q.face.trim())), problems: e?.result.problems.length ?? (counted.why ? 1 : 0),
    missing: [...(e?.rules.fold || job.fold !== undefined ? [] : ["folded edges"]), ...(e?.rules.stock ? (trimOf(e.rules.stock) ? [] : ["trimmed edge"]) : ["full sheet"])], left, saved,
  });
  const goTo = (to: StepId) => {
    const wrong = badSize();
    if (wrong) return setProblem(wrong);
    setStep(to);
  };
  const at = TRIM_STEPS.findIndex((q) => q.id === step);
  const next = TRIM_STEPS[at + 1];

  // ---- Profile ----
  const profile = (i: number, p: Partial<TrimProfileTyped>) => set({ profiles: t.profiles.map((q, k) => (k === i ? { ...q, ...p } : q)) });
  const piece = (i: number, j: number, q: Partial<TrimPieceTyped>) => profile(i, { pieces: t.profiles[i].pieces.map((r, k) => (k === j ? { ...r, ...q } : r)) });
  const another = (base: string, taken: string[]) => {
    let k = 1;
    while (taken.includes(`${base} ${k}`)) k++;
    return `${base} ${k}`;
  };
  const renameProfile = (i: number, name: string) => {
    const old = t.profiles[i].name;
    if (t.profiles.some((p) => p.name === name)) return setProblem(`There is a profile "${name}" already.`);
    set({ profiles: t.profiles.map((q, k) => (k === i ? { ...q, name } : q)), runs: t.runs.map((r) => (r.profile === old ? { ...r, profile: name } : r)) });
  };
  const renameBuilding = (i: number, name: string) => {
    const old = t.buildings[i].name;
    if (t.buildings.some((b) => b.name === name)) return setProblem(`There is a building "${name}" already.`);
    const swap = <T extends { building: string }>(all: T[]) => all.map((r) => (r.building === old ? { ...r, building: name } : r));
    set({ buildings: t.buildings.map((b, k) => (k === i ? { ...b, name } : b)), runs: swap(t.runs), ...(t.soffits ? { soffits: swap(t.soffits) } : {}) });
  };
  const like = units === "in" ? "4+8+2" : "100+200+50";
  const profileStep = (
    <div className="flex flex-col gap-2">
      <JobKind kind="trim" busy={!!busy} onKind={(to) => void leaveFor(() => switchJob(to, null))} />
      <span className="flex flex-wrap items-center gap-2">
        <button className="mac-btn px-2" title="Go on with a whole job that was saved as a ZIP, for example after an answer" onClick={() => void leaveFor(() => openSavedJob())}>Open Saved Job{"\u2026"}</button>
        {!isTauri() && <button className="mac-btn px-2" title="If Safari has unpacked the ZIP by itself, choose the folder it made." onClick={() => void leaveFor(openJobFolder)}>Open Job Folder{"\u2026"}</button>}
        <button className="mac-btn px-2" onClick={() => fill(exampleTrim())}>Try an Example</button>
        <label className="flex items-center gap-1">Sizes in
          <select className="mac-field" aria-label="Units" value={units} onChange={(x) => set({ units: x.target.value as SheetUnits })}><option value="in">inches</option><option value="mm">millimetres</option></select>
        </label>
        <label className="flex items-center gap-1">Name of the job <Typed label="Name of the job" width={150} value={t.name ?? ""} placeholder="Folded trim" onChange={(name) => set({ name })} /></label>
      </span>
      {t.profiles.map((p, i) => (
        <fieldset key={i} className="flex gap-2 border border-[#bbb] p-2" aria-label={`Profile ${p.name}`}>
          <ProfilePicture p={p} units={units} joint={optionally(t.joint, units) ?? 0} />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <b>Profile</b> <NameField label={`Name of profile ${i + 1}`} width={120} value={p.name} onCommit={(name) => renameProfile(i, name)} />
              <label className="flex items-center gap-1" title="From its top to its bottom. Only to compare, may stay empty.">Height <Typed label={`Height of ${p.name}`} width={56} value={p.height ?? ""} bad={!readable(p.height, units)} onChange={(height) => profile(i, { height })} /></label>
              <label className="flex items-center gap-1"><input type="checkbox" checked={p.below === "soffit"} onChange={(x) => profile(i, { below: x.target.checked ? "soffit" : "free" })} />A soffit joins under it</label>
              <button className="mac-btn px-2" onClick={() => set({ profiles: [...t.profiles, { ...structuredClone(p), name: another("Profile", t.profiles.map((q) => q.name)) }] })}>Copy</button>
              {t.profiles.length > 1 && <button className="mac-btn px-2" disabled={t.runs.some((r) => r.profile === p.name && r.length.trim())} title="A profile with runs can't be removed" onClick={() => set({ profiles: t.profiles.filter((_, k) => k !== i), runs: t.runs.filter((r) => r.profile !== p.name) })}>Remove</button>}
            </span>
            <table className="text-left [&_td]:pr-1 [&_th]:pr-1">
              <thead><tr><th>Piece, top first</th><th title="The legs that are seen, from edge to edge, added up">Seen, like {like}</th><th title="How far its front stands behind the front of the trim">Set back</th><th title="The same for its rearmost part. Only inside corners need it.">Rearmost</th><th title="To the piece below">Then</th><th /></tr></thead>
              <tbody>
                {p.pieces.map((q, j) => {
                  let sum: string | null = null;
                  try {
                    sum = q.face.trim() ? lengthText(faceOf(q, units, ""), units) : "";
                  } catch {
                    sum = null;
                  }
                  return (
                    <tr key={j}>
                      <td><Typed label={`Name of piece ${j + 1} of ${p.name}`} width={80} value={q.name ?? ""} onChange={(name) => piece(i, j, { name })} /></td>
                      <td className="whitespace-nowrap"><Typed label={`Seen of piece ${j + 1} of ${p.name}`} width={90} value={q.face} bad={sum === null} onChange={(face) => piece(i, j, { face })} /> {sum && q.face.includes("+") ? `= ${sum}` : ""}</td>
                      <td><Typed label={`Set back of piece ${j + 1} of ${p.name}`} width={52} value={q.back ?? ""} bad={!readable(q.back, units)} onChange={(back) => piece(i, j, { back })} /></td>
                      <td><Typed label={`Rearmost part of piece ${j + 1} of ${p.name}`} width={52} value={q.deep ?? ""} bad={!readable(q.deep, units)} onChange={(deep) => piece(i, j, { deep })} /></td>
                      <td>{j < p.pieces.length - 1 && <select className="mac-field" aria-label={`Below piece ${j + 1} of ${p.name}`} value={p.between?.[j] ?? ""} onChange={(x) => profile(i, { between: p.pieces.slice(1).map((_, k) => (k === j ? (x.target.value as "joint" | "open" | "") : (p.between?.[k] ?? ""))) })}><option value="">not said</option><option value="joint">closed joint</option><option value="open">open gap</option></select>}</td>
                      <td>{p.pieces.length > 1 && <button className="mac-btn px-1" aria-label={`Remove piece ${j + 1} of ${p.name}`} onClick={() => profile(i, { pieces: p.pieces.filter((_, k) => k !== j), between: p.between?.filter((_, k) => k !== Math.min(j, p.pieces.length - 2)) })}>{"\u00d7"}</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <span><button className="mac-btn px-2" onClick={() => profile(i, { pieces: [...p.pieces, { face: "" }] })}>Add Piece</button></span>
          </div>
        </fieldset>
      ))}
      <span><button className="mac-btn px-2" onClick={() => set({ profiles: [...t.profiles, { name: another("Profile", t.profiles.map((q) => q.name)), pieces: [{ name: "top", face: "" }], below: "free" }] })}>Add Profile</button></span>
    </div>
  );

  // ---- Lengths ----
  const run = (i: number, r: Partial<TrimRunTyped>) => set({ runs: t.runs.map((q, k) => (k === i ? { ...q, ...r } : q)) });
  const soffits = t.soffits ?? [];
  const soffit = (i: number, r: Partial<TrimSoffitTyped>) => set({ soffits: soffits.map((q, k) => (k === i ? { ...q, ...r } : q)) });
  const buildingSelect = (label: string, value: string, onChange: (v: string) => void) => (
    <select className="mac-field" aria-label={label} value={value} onChange={(x) => onChange(x.target.value)}>{t.buildings.map((b) => <option key={b.name}>{b.name}</option>)}</select>
  );
  const times = (label: string, value: number | undefined, onChange: (v: number | undefined) => void) => (
    <input className="mac-field" style={{ width: 40 }} type="number" min={1} aria-label={label} value={value ?? 1} onChange={(x) => onChange(Number(x.target.value) > 1 ? Math.floor(Number(x.target.value)) : undefined)} />
  );
  const size = (label: string, value: string | undefined, onChange: (v: string | undefined) => void, min = 0, hint?: string) => (
    <SizeField label={label} units={units} value={optionally(value, units)} min={min} max={1_000_000} empty="not known" width={80} hint={hint} onChange={(v) => onChange(v === null ? undefined : mm(v))} />
  );
  const totals = e && (
    <table className="text-left [&_td]:pr-3 [&_th]:pr-3" aria-label="Totals">
      <thead><tr><th>Building</th><th className="text-right">Panels</th><th className="text-right">Coverage</th><th className="text-right">Every edge</th><th className="text-right">Outside edges</th></tr></thead>
      <tbody>{e.result.buildings.map((b) => <tr key={b.name}><td>{b.name}</td><td className="text-right">{b.totals.panels}</td><td className="text-right">{b.totals.coverage.toFixed(2)} {units === "in" ? "sq ft" : "m²"}</td><td className="text-right">{b.totals.edges.toFixed(2)} {units === "in" ? "ft" : "m"}</td><td className="text-right">{b.totals.outside.toFixed(2)} {units === "in" ? "ft" : "m"}</td></tr>)}</tbody>
    </table>
  );
  const measuredOn = (r: TrimRunTyped) => {
    try {
      return `measured on page ${r.at!.page}: ${measuredText(measured(r.at!).length, units)}`;
    } catch {
      return `measured on page ${r.at!.page}`;
    }
  };
  const lengthsStep = measuring && pdf ? (
    <TrimMeasure pdf={pdf.open} trim={t} units={units} start={measuring.run} onRuns={(runs) => set({ runs })} onClose={() => setMeasuring(null)} />
  ) : (
    <div className="flex flex-col gap-2">
      <span className="flex flex-wrap items-center gap-2">
        <button className="mac-btn px-2" onClick={() => void choosePdf()}>{pdf ? "Another PDF\u2026" : "Open the Drawings (PDF)\u2026"}</button>
        {pdf && <button className="mac-btn px-2" onClick={() => setMeasuring({ run: null })}>Measure on the PDF</button>}
        <span className="text-[11px] text-[#444]">{pdf ? `${pdf.name}. It is saved with the job.` : "Not needed: lengths can be typed. With the drawings they can be measured by clicking."}</span>
      </span>
      <span className="flex flex-wrap items-center gap-3">
        {size("Joint between panels", t.joint, (joint) => set({ joint }))}
        {size("Longest panel", t.longest, (longest) => set({ longest }), 1, "Empty: the longest that fits the sheet")}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <b>Buildings</b>
        {t.buildings.map((b, i) => (
          <span key={b.name} className="flex items-center gap-1">
            <NameField label={`Name of building ${i + 1}`} width={120} value={b.name} onCommit={(name) => renameBuilding(i, name)} />
            {t.buildings.length > 1 && <button className="mac-btn px-1" aria-label={`Remove ${b.name}`} disabled={t.runs.some((r) => r.building === b.name && r.length.trim()) || soffits.some((s) => s.building === b.name)} onClick={() => set({ buildings: t.buildings.filter((_, k) => k !== i), runs: t.runs.filter((r) => r.building !== b.name) })}>{"\u00d7"}</button>}
          </span>
        ))}
        <button className="mac-btn px-2" onClick={() => set({ buildings: [...t.buildings, { name: another("Building", t.buildings.map((b) => b.name)) }] })}>Add Building</button>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
        {ENDS.map((end) => <span key={end} className="flex items-center gap-1"><svg width={40} height={24} aria-hidden><path d={END_PICTURES[end]} fill="none" stroke="#0b2e83" strokeWidth={1.5} /></svg>{END_WORDS[end]}</span>)}
      </div>
      <table className="text-left [&_td]:pr-1 [&_th]:pr-1" aria-label="Runs">
        <thead><tr><th>Building</th><th>Run</th><th>Detail</th><th>Profile</th><th>Length</th><th>Left end</th><th>Right end</th><th title="As drawn, from the left, from joint to joint. Empty: split evenly.">Drawn panels</th><th>Times</th><th /></tr></thead>
        <tbody>
          {t.runs.map((r, i) => (
            <tr key={i}>
              <td>{buildingSelect(`Building of run ${i + 1}`, r.building, (building) => run(i, { building }))}</td>
              <td><Typed label={`Name of run ${i + 1}`} width={90} value={r.name} onChange={(name) => run(i, { name })} /></td>
              <td><Typed label={`Detail of run ${i + 1}`} width={64} value={r.ref ?? ""} onChange={(ref) => run(i, { ref })} /></td>
              <td><select className="mac-field" aria-label={`Profile of run ${i + 1}`} value={r.profile} onChange={(x) => run(i, { profile: x.target.value })}>{t.profiles.map((p) => <option key={p.name}>{p.name}</option>)}</select></td>
              <td><Typed label={`Length of run ${i + 1}`} width={70} value={r.length} bad={!readable(r.length, units)} placeholder={units === "in" ? "20'" : "6000"} onChange={(length) => run(i, { length, ...(r.at ? { at: { ...r.at, typed: true } } : {}) })} />{r.at && <div className="whitespace-nowrap text-[10px] text-[#444]">{measuredOn(r)}</div>}</td>
              {[0, 1].map((side) => (
                <td key={side}><select className="mac-field" aria-label={`${side ? "Right" : "Left"} end of run ${i + 1}`} value={r.ends?.[side] ?? ""} onChange={(x) => run(i, { ends: [0, 1].map((k) => (k === side ? (x.target.value as TrimEnd | "") : (r.ends?.[k] ?? ""))) })}><option value="">not said</option>{ENDS.map((end) => <option key={end} value={end}>{end}</option>)}</select></td>
              ))}
              <td><Typed label={`Drawn panels of run ${i + 1}`} width={120} value={r.pieces ?? ""} placeholder="even" onChange={(pieces) => run(i, { pieces })} /></td>
              <td>{times(`Times of run ${i + 1}`, r.times, (v) => run(i, { times: v }))}</td>
              <td className="whitespace-nowrap">
                {pdf && <button className="mac-btn px-1" aria-label={`Measure run ${i + 1}`} onClick={() => setMeasuring({ run: i })}>Measure</button>}
                <button className="mac-btn px-1" aria-label={`Copy run ${i + 1}`} onClick={() => set({ runs: [...t.runs.slice(0, i + 1), { ...r, at: undefined, ends: [...(r.ends ?? ["", ""])], name: another("Run", t.runs.map((q) => q.name)) }, ...t.runs.slice(i + 1)] })}>Copy</button>
                <button className="mac-btn px-1" aria-label={`Remove run ${i + 1}`} onClick={() => set({ runs: t.runs.filter((_, k) => k !== i) })}>{"\u00d7"}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <span><button className="mac-btn px-2" onClick={() => set({ runs: [...t.runs, { building: t.runs.at(-1)?.building ?? t.buildings[0].name, name: another("Run", t.runs.map((q) => q.name)), profile: t.runs.at(-1)?.profile ?? t.profiles[0].name, length: "", ends: ["", ""] }] })}>Add Run</button></span>
      <b>Soffits</b>
      {soffits.length > 0 && (
        <table className="text-left [&_td]:pr-1 [&_th]:pr-1" aria-label="Soffits">
          <thead><tr><th>Building</th><th>Soffit</th><th title="Each panel from left to right">Across, like 24; 48 x 2; 24</th><th title="Each panel from front to back">Front to back</th><th>Sides with a joint</th><th>Times</th><th /></tr></thead>
          <tbody>
            {soffits.map((s, i) => (
              <tr key={i}>
                <td>{buildingSelect(`Building of soffit ${i + 1}`, s.building, (building) => soffit(i, { building }))}</td>
                <td><Typed label={`Name of soffit ${i + 1}`} width={100} value={s.name} onChange={(name) => soffit(i, { name })} /></td>
                <td><Typed label={`Across of soffit ${i + 1}`} width={150} value={s.across} onChange={(across) => soffit(i, { across })} /></td>
                <td><Typed label={`Front to back of soffit ${i + 1}`} width={100} value={s.deep} onChange={(deep) => soffit(i, { deep })} /></td>
                <td className="whitespace-nowrap">{SIDES_OF_SOFFIT.map((side) => <label key={side} className="mr-1"><input type="checkbox" checked={!!s.joined?.includes(side)} aria-label={`Soffit ${i + 1} joint ${side}`} onChange={(x) => soffit(i, { joined: x.target.checked ? [...(s.joined ?? []), side] : s.joined?.filter((q) => q !== side) })} />{side}</label>)}</td>
                <td>{times(`Times of soffit ${i + 1}`, s.times, (v) => soffit(i, { times: v }))}</td>
                <td><button className="mac-btn px-1" aria-label={`Remove soffit ${i + 1}`} onClick={() => set({ soffits: soffits.filter((_, k) => k !== i) })}>{"\u00d7"}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <span><button className="mac-btn px-2" onClick={() => set({ soffits: [...soffits, { building: t.buildings[0].name, name: another("Soffit", soffits.map((q) => q.name)), across: "", deep: "", joined: [] }] })}>Add Soffit</button></span>
      {totals}
    </div>
  );

  // ---- Sheets ----
  const stock = e?.rules.stock;
  const [w, h] = sheet ?? [stock?.width ?? null, stock?.height ?? null];
  const setSize = (next: [number | null, number | null]) => {
    setSheet(next);
    rule({ sheet: next[0] !== null && next[1] !== null ? `${mm(next[0])}x${mm(next[1])}` : undefined });
  };
  const fold = e?.rules.fold;
  const oneFold = fold && new Set([fold.left, fold.right, fold.top, fold.bottom]).size === 1 ? fold.left : null;
  const kept = (v: unknown) => (typeof v === "string" ? optionally(v, units) : null);
  const sheetsStep = (
    <div className="flex flex-col gap-2">
      <span className="flex flex-wrap items-center gap-3">
        <SizeField label="Folded edge on each side" units={units} value={oneFold} min={0} max={1000} empty={fold ? "by side" : "not known"} hint="What a folded edge adds to the sheet" onChange={(v) => rule({ fold: v === null ? undefined : mm(v), left: undefined, right: undefined, top: undefined, bottom: undefined } as Partial<TrimJobFile>)} />
        <SizeField label="Full sheet width" units={units} value={w} min={100} max={30000} empty="not known" onChange={(v) => setSize([v, h])} />
        <SizeField label="Full sheet length" units={units} value={h} min={100} max={30000} empty="not known" onChange={(v) => setSize([w, v])} />
        <SizeField label="Trimmed off each edge of a sheet" units={units} value={kept(job.margin)} min={0} max={500} empty={stock?.margins ? "by side" : "not known"} onChange={(v) => rule({ margin: v === null ? undefined : mm(v) })} />
        <SizeField label="Room for the cutter" units={units} value={kept(job.gap)} min={0} max={100} empty="not known" onChange={(v) => rule({ gap: v === null ? undefined : mm(v) })} />
        <label className="flex items-center gap-1">Pieces may be turned
          <select className="mac-field" aria-label="Pieces may be turned" value={job.turn === undefined ? "" : job.turn ? "yes" : "no"} onChange={(x) => rule({ turn: x.target.value ? x.target.value === "yes" : undefined })}><option value="">not said</option><option value="no">no</option><option value="yes">yes</option></select>
        </label>
      </span>
      <span className="flex flex-wrap items-center gap-3">
        {t.buildings.map((b, i) => <span key={b.name}>{size(`Round cut lengths up to, ${b.name}`, b.round, (round) => set({ buildings: t.buildings.map((q, k) => (k === i ? { ...q, round } : q)) }), 0, "Empty: 1/8 inch")}</span>)}
      </span>
      {stock && <span className="text-[11px] text-[#444]">A panel can use {lengthText(roomOn(stock).width, units)} x {lengthText(roomOn(stock).height, units)} of a sheet.</span>}
      {needsSheets && !fresh && <b role="status">Counting sheets{"\u2026"}</b>}
      {fresh && e && <ul aria-label="Full sheets">{fresh.each.map((s, i) => <li key={i}><b>{e.result.buildings[i].name}:</b> {s.sheets} full {s.sheets === 1 ? "sheet" : "sheets"}</li>)}{fresh.each.length > 1 && fresh.all && <li><b>All buildings cut together:</b> {fresh.all.sheets}</li>}</ul>}
    </div>
  );

  // ---- Files ----
  const table = step === "files" && e && panels ? numberTable(e, fresh) : null;
  const filesStep = (
    <div className="flex flex-col gap-2">
      <b style={{ color: "#d6001c" }}>{MEASURE_FIRST}</b>
      {needsSheets && !fresh && <b role="status">Counting sheets{"\u2026"}</b>}
      {table && (
        <table className="text-left [&_td]:pr-3 [&_th]:pr-3" aria-label="Numbers">
          <thead><tr>{table.head.map((c, i) => <th key={i} className={i ? "text-right" : ""}>{c}</th>)}</tr></thead>
          <tbody>{table.rows.map((r) => <tr key={r[0]} className="border-b border-[#ddd]">{r.map((c, i) => <td key={i} className={i ? "text-right" : ""}>{c}</td>)}</tr>)}</tbody>
        </table>
      )}
      {e?.result.buildings.map((b) => (
        <details key={b.name}><summary className="cursor-pointer"><b>Cut list, {b.name}</b> ({b.sizes.length} sizes)</summary>
          <table className="text-left [&_td]:pr-3 [&_th]:pr-3"><thead><tr><th>Number</th><th>Cut size</th><th>Quantity</th><th>Where</th></tr></thead>
            <tbody>{b.sizes.map((s) => <tr key={s.id}><td>{s.id}</td><td>{lengthText(s.cutLength, units)} x {lengthText(s.cutWidth, units)}</td><td>{s.count}</td><td>{s.where.join(", ")}</td></tr>)}</tbody>
          </table>
        </details>
      ))}
      <span className="flex flex-wrap items-center gap-2">
        <button className="mac-btn px-2" disabled={!panels} onClick={() => void copyNumbers()}>{copied && e && copied === `${numbersText(e, fresh)}\n${MEASURE_FIRST}` ? "Copied" : "Copy Numbers"}</button>
        <button className="mac-btn px-2" disabled={!!busy || saved || !panels || !!e?.result.problems.length} title="The numbers, a spreadsheet, the sheet layouts and the questions, together in a ZIP" onClick={() => void save()}><b>{saved ? "Saved" : <>Save Whole Job{"\u2026"}</>}</b></button>
        <b role="status">{busy}</b>
      </span>
      {saved && <span>Keep the ZIP{isTauri() ? "" : " or the folder that Safari makes of it"}. Open Saved Job{isTauri() ? "" : " or Open Job Folder"} goes on with it after an answer.</span>}
    </div>
  );

  const wrong = [...(counted.why ? [counted.why] : []), ...(e?.result.problems ?? [])];
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Panel Job" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: measuring && step === "lengths" ? "calc(100vw - 32px)" : "min(1060px, calc(100vw - 32px))" }}>
          <b>Panel Job: estimate folded trim</b>
          <JobSteps steps={steps} step={step} onStep={goTo} />
          <p className="text-[13px]">{stepTodo(step, TRIM_STEPS)}</p>
          {problem && <p role="alert" className="text-[#b00018]">{problem}</p>}
          <div className="overflow-auto pr-1" style={{ height: measuring && step === "lengths" ? "calc(100vh - 210px)" : "min(620px, calc(100vh - 240px))" }}>
            {step === "profile" && profileStep}
            {step === "lengths" && lengthsStep}
            {step === "sheets" && sheetsStep}
            {step === "questions" && (
              <div className="flex flex-col gap-2">
                {needsSheets && !fresh && <b role="status">Counting sheets{"\u2026"}</b>}
                {items.length > 0 && <JobQuestions items={items} settled={[]} ticked={ticked} pdf={`the trim estimate "${jobName(job)}"`} busy={!!busy} what="estimate" noHolds steps={TRIM_STEPS} onTicked={(answered) => rule({ answered: answered.filter((a) => items.some((q) => wordingOf(q) === a)) })} onSame={() => {}} onShow={() => {}} onStep={goTo} />}
              </div>
            )}
            {step === "files" && filesStep}
          </div>
          {wrong.length > 0 && step !== "profile" && <ul role="alert" className="max-h-[60px] overflow-auto text-[#b00018]">{wrong.map((w) => <li key={w}>{w}</li>)}</ul>}
          <div className="flex justify-end gap-2">
            {at > 0 && <button className="mac-btn" onClick={() => goTo(TRIM_STEPS[at - 1].id)}>Back</button>}
            {next && <button className="mac-btn" disabled={!steps[at + 1].ready} onClick={() => goTo(next.id)}><b>Next: {next.name}</b></button>}
            <button className="mac-btn" onClick={() => void close()}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
