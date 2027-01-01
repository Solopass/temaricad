// The Panel Job window for a job that adds holes: panels that a sheet shows without holes get them, by the pattern of the
// panels that have theirs (state/holeJob). It goes step by step like a job that cuts panels (CutListDialog): the panels are
// chosen on the page, and every file and question of the job goes into one ZIP, which this window opens again after an
// answer. Arrange ▸ Add Holes to PDF Sheet opens it too.
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { viewportRef } from "../canvas/controller";
import { type Approval, type ApprovalState, tidy } from "../state/approval";
import { HOLE_STEPS, type StepId, holeStepsNow, unsettled } from "../state/jobSteps";
import { JobKind, JobQuestions, JobSteps, stepTodo } from "./JobGuide";
import { detailPages } from "../state/approvalDetails";
import { APPROVAL_FILE, APPROVAL_MESSAGE, type ApprovalInfo } from "../state/approvalSet";
import { ApprovalAnswers, type SignedCopy } from "./ApprovalAnswers";
import { ApprovalStep, filledIn, rememberCompany, rememberedCompany } from "./ApprovalStep";
import { type PdfPicture, isPdf } from "../io/pdfPage";
import { isTauri, openFile, readChosen } from "../io/platform";
import { host } from "../api/host";
import { pdfPrint } from "../io/pdfStamp";
import { EDGES, type Edge } from "../kernel/holePattern";
import { isImperial } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import { POINT_MM } from "../kernel/sheetPage";
import type { BBox, CadDocument } from "../kernel/types";
import { underlayBox } from "../kernel/underlay";
import { parseLength } from "../kernel/units";
import type { Vec2 } from "../kernel/vec";
import { type CutPage, readCutPage } from "../state/cutList";
import { fileStem } from "../state/cutListFiles";
import { openMadeDrawing, saveNew } from "../state/fileCommands";
import { addReport } from "../state/carryJob";
import type { Place } from "../state/firstCheck";
import { marksIn } from "../state/holeJob";
import { type HolesRun, type JobFile, type JobInput, edgesArg, holeRules, holeSizes, holesOnPage, jobZip, runJob } from "../state/jobFile";
import { type HolePanel, MAX_HOLE, findHoles, panelSize, panelsWithNumbers } from "../state/panelHoles";
import { SUMMARY_FILE } from "../state/panelJob";
import { type OpenPdf, openPdf } from "../state/pdfFile";
import { type HandedPdf, type JobInHand, type OpenedJob, goingOn, inHand, newVersion, openJobFolder, openSavedJob, switchJob } from "../state/savedJob";
import { PdfButton } from "./PdfButton";
import { SizeField, badSize } from "./SizeField";
import { useEscape } from "./useEscape";

const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
/** Room for the message to show before the work starts. */
const breathe = () => new Promise((done) => setTimeout(done, 30));
const byMark = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const uniq = <T,>(all: T[]) => [...new Set(all)];
const mm = (v: number) => `${+v.toFixed(3)}mm`;
const nameOf = (path: string) => path.split(/[\\/]/).pop()!;
const GREEN = "#00a03c";
const ORANGE = "#e07800";

/** A page once: reading it takes seconds, and every run asks for it again. */
function onePage(open: OpenPdf): OpenPdf {
  const kept = new Map<string, Promise<unknown>>();
  const once = <T,>(key: string, get: () => Promise<T>) => (kept.get(key) ?? kept.set(key, get()).get(key)!) as Promise<T>;
  return { ...open, read: (k) => once(`read ${k}`, () => open.read(k)), sheet: (k, most) => once(`sheet ${k} ${most}`, () => open.sheet(k, most)) };
}

interface Row {
  /** Empty: all panels. */
  marks: string;
  edges: Partial<Record<Edge, number>>;
}
interface Seen {
  page: number;
  picture: PdfPicture;
  units: "in" | "mm";
  /** The picture on the drawing, mm. */
  under: BBox;
  panels: { p: HolePanel; size: string; /** Words on it that say it gets no holes. */ none: string | null }[];
  /** The colors of the dots with the width they stand for. */
  dots: { color: string; fixed: boolean; size: number | null }[];
}
const seenIn = (doc: CadDocument, ctx: PrimContext | undefined) => panelsWithNumbers(findHoles(doc, ctx));

export function HoleJobDialog({ onClose, opened, pdf: handed }: { onClose(): void; /** A job that was saved before, to go on with. */ opened?: OpenedJob | null; /** Chosen already, in the window of the other kind of job. */ pdf?: HandedPdf | null }) {
  useEscape(() => void close());
  const [file, setFile] = useState<{ name: string; path: string | null; bytes: Uint8Array; open: OpenPdf } | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [job, setJob] = useState<JobInHand | null>(null);
  const [asked, setAsked] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [range, setRange] = useState("");
  const [rows, setRows] = useState<Row[]>([{ marks: "", edges: {} }]);
  const [spacing, setSpacing] = useState<number | null>(null);
  const [thickness, setThickness] = useState<number | null>(null);
  const [sizes, setSizes] = useState<Record<string, number | null>>({});
  const [from, setFrom] = useState("");
  const [done, setDone] = useState<HolesRun | null>(null);
  const [saved, setSaved] = useState(false);
  /** Whether panels wait for approval, the sets that were made and the answers. A new job waits until somebody says it needs none. */
  const [appr, setAppr] = useState<Approval | undefined>({ needed: true });
  /** What the cover of the set says, whether one goes with this job, and the message to send with it. */
  const [info, setInfo] = useState<ApprovalInfo>(rememberedCompany);
  const [wanted, setWanted] = useState(false);
  const [signed, setSigned] = useState<SignedCopy[]>([]);
  const [ownPdf, setOwnPdf] = useState<Uint8Array | null>(null);
  const [sendWith, setSendWith] = useState("");
  /** What a new version of the PDF changed goes into the ZIP as well. */
  const [version, setVersion] = useState<OpenedJob["version"] | null>(null);
  const [cam, setCam] = useState({ k: 1, x: 0, y: 0 });
  const [step, setStep] = useState<StepId>("pdf");
  /** Settled questions of a job that is not saved yet. */
  const [loose, setLoose] = useState<string[]>([]);
  /** Numbers whose second drawing was said in this window to be the same panel. */
  const [once, setOnce] = useState<string[]>([]);
  /** The holes could not be placed from this, so it isn't tried again before something changes. */
  const [failed, setFailed] = useState(false);
  /** Something was typed or chosen that no saved file has. */
  const [dirty, setDirty] = useState(false);
  /** Counts up with every new page, so that reading an older one stops. */
  const run = useRef(0);
  const live = useRef<OpenPdf | null>(null);
  const cut = useRef<{ page: number; read: Promise<CutPage> } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; from: typeof cam; moved: boolean } | null>(null);
  const [[W, H], setBox] = useState<[number, number]>(() => [Math.max(360, Math.min(1000, window.innerWidth - 480)), Math.max(260, Math.min(760, window.innerHeight - 270))]);
  useEffect(() => {
    const onResize = () => setBox([Math.max(360, Math.min(1000, window.innerWidth - 480)), Math.max(260, Math.min(760, window.innerHeight - 270))]);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => () => {
    run.current++;
    live.current?.close();
    live.current = null;
  }, []);

  const fit = (b: BBox, room = 1.03) => {
    const k = Math.min(W / ((b.maxX - b.minX) * room), H / ((b.maxY - b.minY) * room));
    setCam({ k, x: W / 2 - ((b.minX + b.maxX) / 2) * k, y: H / 2 + ((b.minY + b.maxY) / 2) * k });
  };
  /** What can get holes: panels with a number and no pattern of their own. A single hole is where a drafter began. */
  const canGet = (q: Seen["panels"][number]) => !!q.p.mark && q.p.holes.length < 2 && !q.none;
  const marksOf = (s: Seen, only: (q: Seen["panels"][number]) => boolean) => uniq(s.panels.filter(only).map((q) => q.p.mark!)).sort(byMark);

  const see = async (f: NonNullable<typeof file>, page: number, mine: number): Promise<Seen | null> => {
    setBusy(`Reading page ${page}\u2026`);
    setSeen(null);
    setDone(null);
    await breathe();
    const { s, read } = await holesOnPage(f, page);
    const picture = await f.open.read(page);
    if (run.current !== mine) return null;
    const units = isImperial(s.doc.units) ? "in" : "mm";
    const colors = new Map<string, Seen["dots"][number]>();
    for (const k of read.kinds) if (k.dots) colors.set(k.dots, { color: k.dots, fixed: !!k.fixed, size: k.size ? parseLength(k.size, units === "in" ? "inches" : "mm") : null });
    const now: Seen = { page, picture, units, under: underlayBox(s.doc.underlay!), panels: seenIn(s.doc, s.index.ctx).map((p) => ({ p, size: panelSize(p, s.doc), none: p.none ?? read.none?.[p.e.id] ?? null })), dots: [...colors.values()] };
    setSeen(now);
    fit(now.under);
    return now;
  };
  /** The rules of a saved job, into the fields. */
  const fill = (f: JobFile, s: Seen) => {
    const rules = holeRules(f);
    const on = marksOf(s, (q) => !!q.p.mark);
    const away = rules.leave ? marksIn(rules.leave, on) : [];
    setChosen((rules.panels.length ? marksIn(rules.panels, on) : marksOf(s, (q) => canGet(q) && !q.p.holes.length)).filter((m) => !away.includes(m)));
    const general = (rules.rules ?? []).filter((r) => !r.for).map((r) => r.edges);
    setRows([{ marks: "", edges: Object.assign({}, ...general) }, ...(rules.rules ?? []).flatMap((r) => (r.for ? [{ marks: r.for.join(", "), edges: r.edges }] : []))]);
    setSpacing(rules.spacing ?? null);
    setThickness(rules.thickness ?? null);
    setFrom(rules.from?.join(", ") ?? "");
    const given = f.holeSize === undefined ? {} : holeSizes(f.holeSize);
    setSizes(typeof given === "number" ? Object.fromEntries(s.dots.map((d) => [d.color, given])) : Object.fromEntries(Object.entries(given).map(([c, v]) => [c, v > 0 ? v : null])));
    setAsked(f.asked ?? "");
  };
  const work = async (what: (mine: number) => Promise<unknown>) => {
    const mine = ++run.current;
    setProblem("");
    try {
      await what(mine);
    } catch (e) {
      if (run.current === mine) setProblem((e as Error).message);
    }
    if (run.current === mine) setBusy("");
  };
  const take = (bytes: Uint8Array, name: string, path: string | null, going?: OpenedJob) =>
    work(async (mine) => {
      setBusy("Opening\u2026");
      if (!isPdf(bytes)) throw new Error(`"${name}" is not a PDF.`);
      if (going?.job.last && going.job.last.print !== pdfPrint(bytes)) throw new Error(`"${name}" is not the PDF that this job was made from, or it is another version of it. Choose "${nameOf(going.job.pdf)}". With that one open, New Version of the PDF goes on with changed sheets.`);
      // Reading a PDF takes its bytes away.
      const kept = bytes.slice();
      const pdf = await openPdf(bytes);
      if (run.current !== mine) return pdf.close();
      live.current?.close();
      live.current = pdf;
      cut.current = null;
      const f = { name, path, bytes: kept, open: onePage(pdf) };
      setFile(f);
      setJob(going ? inHand(going.job, going.version?.lines ?? null, going.version?.run.done.message) : null);
      setVersion(going?.version ?? null);
      setRows([{ marks: "", edges: {} }]);
      setSpacing(null);
      setThickness(null);
      setSizes({});
      setFrom("");
      setAsked("");
      // A job that was just opened is the one in the ZIP, until something is changed.
      setSaved(!!going && !going.version);
      setLoose([]);
      setOnce([]);
      setFailed(false);
      setDirty(!!going?.version);
      setStep(going ? "questions" : "pdf");
      setAppr(going ? going.job.approval : { needed: true });
      setInfo(going?.job.approval?.info ?? rememberedCompany());
      setWanted(!!(going?.job.approval?.info || going?.job.approval?.sets));
      if (!going?.version) {
        setSigned(going?.signed ?? []);
        setOwnPdf(going?.details ?? null);
      }
      setSendWith("");
      const s = await see(f, Math.min(going?.job.pages?.[0] ?? 1, pdf.pages), mine);
      if (!s) return;
      if (going) {
        fill(going.job, s);
        if (going.version?.run.kind === "holes") setDone(going.version.run);
      }
      else {
        setChosen(marksOf(s, (q) => canGet(q) && !q.p.holes.length));
        // One page has nothing to choose.
        if (pdf.pages === 1) setStep("panels");
      }
    });
  const waitsFor = file ? undefined : (opened ?? undefined);
  useEffect(() => {
    if (!opened && handed) void take(handed.bytes.slice(), handed.name, handed.path);
    if (!opened) return;
    if (opened.pdf) void take(opened.pdf.bytes.slice(), opened.pdf.name, null, opened);
    else setProblem(`The PDF of this job is not in "${opened.name}". Choose "${nameOf(opened.job.pdf)}" to go on.`);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = async () => {
    try {
      const f = await openFile([{ name: "PDF", extensions: ["pdf"] }]);
      if (f) await take(new Uint8Array(f.bytes), f.name, f.path, waitsFor);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  const turnTo = (page: number) =>
    work(async (mine) => {
      if (!file) return;
      // Another page is another job.
      setJob(null);
      setAppr({ needed: true });
      setSigned([]);
      setSendWith("");
      setVersion(null);
      setRows([{ marks: "", edges: {} }]);
      setSpacing(null);
      setThickness(null);
      setSizes({});
      setFrom("");
      setAsked("");
      setSaved(false);
      setLoose([]);
      setOnce([]);
      setFailed(false);
      setDirty(false);
      cut.current = null;
      const s = await see(file, page, mine);
      if (s) setChosen(marksOf(s, (q) => canGet(q) && !q.p.holes.length));
    });

  /** Every change of the fields: what was made before no longer goes with them. */
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDone(null);
    setSaved(false);
    setFailed(false);
    setDirty(true);
    setProblem("");
  };
  const choose = change(setChosen);
  const toggle = (mark: string) => choose(chosen.includes(mark) ? chosen.filter((m) => m !== mark) : [...chosen, mark].sort(byMark));
  const setRow = (i: number, r: Partial<Row>) => change(setRows)(rows.map((q, k) => (k === i ? { ...q, ...r } : q)));
  const able = seen ? marksOf(seen, canGet) : [];
  const useRange = () => {
    if (!seen || !range.trim()) return;
    try {
      const marks = marksIn([range], marksOf(seen, (q) => !!q.p.mark), ` Without holes are: ${able.join(", ") || "none"}.`);
      const [those, others] = [marks.filter((m) => able.includes(m)), marks.filter((m) => !able.includes(m))];
      choose(those);
      if (others.length) setProblem(`${others.join(", ")} ${others.length === 1 ? "has its" : "have their"} holes already, or the sheet says that ${others.length === 1 ? "it gets" : "they get"} none.`);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  const approvalNow = tidy(appr || wanted ? { ...appr, ...(wanted ? { info: filledIn(info) } : {}) } : undefined);
  /** What the fields say, as the job keeps it. */
  const rulesNow = (seen: Seen, approval = approvalNow): Partial<JobFile> => {
    const wrong = badSize();
    if (wrong) throw new Error(wrong);
    const lost = rows.findIndex((r, i) => i > 0 && !r.marks.trim() && Object.keys(r.edges).length);
    if (lost > 0) throw new Error("Say which panels the other distances are for, like M-12, M-14.");
    const on = marksOf(seen, (q) => !!q.p.mark);
    const edges = rows.flatMap((r, i) => {
      const parts = EDGES.flatMap((e) => (r.edges[e] === undefined ? [] : [`${e}=${mm(r.edges[e]!)}`])).join(", ");
      return parts ? [i ? `${marksIn([r.marks], on).join(", ")}: ${parts}` : parts] : [];
    });
    if (edges.length) edgesArg(edges);
    return {
      holes: chosen, leave: undefined, pages: file!.open.pages > 1 ? [seen.page] : undefined, asked: asked.trim() ? asked : undefined,
      edges: edges.length ? edges : undefined, spacing: spacing === null ? undefined : mm(spacing), thickness: thickness === null ? undefined : mm(thickness), from: from.trim() || undefined,
      holeSize: Object.keys(sizes).length ? Object.entries(sizes).map(([c, v]) => `${c}=${v === null ? "unknown" : mm(v)}`).join(", ") : undefined,
      ...(approval ? { approval } : {}),
      ...(once.length ? { once: uniq([...(job?.file.once ?? []), ...once]) } : {}),
    };
  };
  /** One run of the job as the fields stand, or null when it was stopped. */
  const build = async (mine: number, approval: Approval | undefined): Promise<HolesRun | null> => {
    if (!file || !seen) return null;
    const set = rulesNow(seen, approval);
    let details: Pick<JobInput, "details"> = {};
    const own = approval?.info?.own;
    if (own && ownPdf) {
      // Reading a PDF takes its bytes away.
      const pdf = await openPdf(ownPdf.slice());
      try {
        details = { details: { data: ownPdf, pages: await detailPages(pdf, own.pages) } };
      } finally {
        pdf.close();
      }
    }
    await breathe();
    const made = await runJob({
      open: file.open, bytes: file.bytes, name: file.name, path: file.path,
      ...(job ? goingOn(job) : loose.length ? { old: { pdf: file.name, answered: loose } } : {}),
      set, ...details,
      page: (k) => (cut.current?.page === k ? cut.current : (cut.current = { page: k, read: readCutPage(file.open, k) })).read,
      stop: () => run.current !== mine,
    });
    if (made?.kind !== "holes" || run.current !== mine) return null;
    if (job && version) addReport(made, version.added);
    return made;
  };
  const make = (approval = approvalNow) =>
    work(async (mine) => {
      setBusy("Placing the holes\u2026");
      try {
        const made = await build(mine, approval);
        if (made) setDone(made);
      } catch (e) {
        if (run.current === mine) setFailed(true);
        throw e;
      }
    });
  /** An answer or another choice about waiting changes what may be drilled, so the holes are placed again. */
  const approve = (next: Approval) => {
    setAppr(next);
    setSaved(false);
    setDirty(true);
    void make(tidy({ ...next, ...(wanted ? { info: filledIn(info) } : {}) }));
  };
  /** The one PDF to send out before anything is drilled. */
  const makeSet = () =>
    work(async (mine) => {
      if (!file) return;
      setBusy("Drawing the approval set\u2026");
      const made = await build(mine, { ...appr, info: filledIn(info) });
      const pdf = made?.files.find((f) => f.name === APPROVAL_FILE);
      if (!made || !pdf) return;
      const ok = await saveNew({ suggestedName: `${fileStem(file.name.replace(/\.pdf$/i, ""))} holes ${APPROVAL_FILE.toLowerCase()}`, filters: [{ name: "PDF", extensions: ["pdf"] }], data: pdf.data as Uint8Array }, "The approval set is saved. Look through it before you send it. Save Whole Job keeps a copy.");
      if (!ok || run.current !== mine) return;
      rememberCompany(info);
      setWanted(true);
      setAppr(made.job.approval);
      setDone(made);
      setSaved(false);
      setDirty(true);
      setSendWith(String(made.files.find((f) => f.name === APPROVAL_MESSAGE)!.data));
    });
  /** Changed sheets for this job: the panels that are as before keep their holes, and the window shows the new page. */
  const renew = (f: { name: string; bytes: Uint8Array }) =>
    work(async (mine) => {
      if (!file || !seen || !job) return;
      const set = rulesNow(seen);
      setBusy("Opening the new version\u2026");
      await breathe();
      const next = await newVersion({ job, set, old: file, now: f, on: async (step) => { if (run.current === mine) setBusy(step); await breathe(); }, stop: () => run.current !== mine });
      if (next && run.current === mine) await take(f.bytes.slice(), f.name, null, next);
    });
  const save = () =>
    work(async (mine) => {
      if (!file || !done) return;
      setBusy("Saving\u2026");
      // Made again: what the cover says may have changed since.
      const made = await build(mine, approvalNow);
      if (!made) return;
      made.files.push(...signed);
      const asks = made.done.items.filter((q) => q.ask).length;
      const r = await saveNew({ suggestedName: `${fileStem(file.name.replace(/\.pdf$/i, ""))} holes job.zip`, filters: [{ name: "ZIP", extensions: ["zip"] }], data: jobZip(made, file) }, `The whole job is saved, with ${asks ? n(asks, "question") : "no questions"} to send. Open "${SUMMARY_FILE}" in it first. To go on after an answer: Open Saved Job.`);
      if (!r || run.current !== mine) return;
      setDone(made);
      setAppr(made.job.approval);
      setSaved(true);
      setDirty(false);
      setJob(inHand(made.job, version && !made.changes?.length ? version.lines : made.changes, made.done.message));
    });
  const toDrawing = async () => {
    if (file && done && (await openMadeDrawing(done.done.doc, `${fileStem(file.name.replace(/\.pdf$/i, ""))} with holes`))) {
      viewportRef.current?.zoomFit();
      onClose();
    }
  };

  /** A place on the page, on the drawing. */
  const boxAt = (p: Place): BBox | null => {
    if (!seen) return null;
    const k = ((seen.under.maxX - seen.under.minX) / (seen.picture.w * seen.picture.paper)) * POINT_MM;
    const high = seen.picture.h * seen.picture.paper / POINT_MM;
    return { minX: seen.under.minX + p.box.minX * k, maxX: seen.under.minX + p.box.maxX * k, minY: seen.under.maxY - (high - p.box.minY) * k, maxY: seen.under.maxY - (high - p.box.maxY) * k };
  };
  const look = (places: Place[]) => {
    const all = places.flatMap((p) => boxAt(p) ?? []);
    if (all.length) fit({ minX: Math.min(...all.map((b) => b.minX)), minY: Math.min(...all.map((b) => b.minY)), maxX: Math.max(...all.map((b) => b.maxX)), maxY: Math.max(...all.map((b) => b.maxY)) }, all.length > 1 ? 1.3 : 2.5);
  };
  const after = useMemo(() => {
    if (!done) return null;
    const marks = new Set(done.done.result.panels.map((p) => p.mark));
    return findHoles(done.done.doc).panels.filter((p) => marks.has(p.name));
  }, [done]);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!after?.length) return;
    fit({ minX: Math.min(...after.map((p) => p.box.minX)), minY: Math.min(...after.map((p) => p.box.minY)), maxX: Math.max(...after.map((p) => p.box.maxX)), maxY: Math.max(...after.map((p) => p.box.maxY)) }, 1.2);
    result.current?.scrollIntoView?.({ block: "start" });
  }, [after]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const path = (ring: Vec2[]) => `M${ring.map((p) => `${p.x.toFixed(1)} ${(-p.y).toFixed(1)}`).join("L")}Z`;
  const paint = (q: Seen["panels"][number]) => (q.p.mark && chosen.includes(q.p.mark) && canGet(q) ? ORANGE : q.p.holes.length > 1 ? GREEN : "#666");
  const bare = seen?.panels.filter((q) => !q.p.mark && !q.p.holes.length).length ?? 0;
  const fieldUnits = seen?.units ?? "in";
  const asks = done?.done.items.filter((q) => q.ask) ?? [];
  const judged: ApprovalState | null = done?.done.approval ?? null;
  const added = done?.done.panels.reduce((s, p) => s + p.holes, 0) ?? 0;
  const ticked = job?.ticked ?? loose;
  const setTicked = (all: string[]) => {
    if (job) setJob({ ...job, ticked: all });
    else setLoose(all);
    setSaved(false);
    setDirty(true);
  };
  /** A job that was never saved has its holes to lose as soon as they are placed. */
  const unsaved = !!file && (dirty || (!job && !!done));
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
  const needsHoles = step === "questions" || step === "approval" || step === "files";
  const wantsMake = needsHoles && !!seen && chosen.length > 0 && !busy && !done && !failed;
  useEffect(() => {
    if (!wantsMake) return;
    const t = setTimeout(() => void make(), 60);
    return () => clearTimeout(t);
  }, [wantsMake]); // eslint-disable-line react-hooks/exhaustive-deps
  const missing = [...(thickness === null ? ["thickness"] : []), ...(seen?.dots.some((d) => (d.color in sizes ? sizes[d.color] : d.size) === null) ? ["hole width"] : [])];
  const steps = holeStepsNow({
    file: !!file, read: !!seen, chosen: chosen.length, missing,
    left: done ? unsettled(done.done.items, ticked).filter((q) => !q.approval && (q.ask || q.holds.length)).length : null, approval: wanted || !!appr?.sets?.length, saved,
  });
  const goTo = (to: StepId) => {
    // What can't be read stays on its step.
    const wrong = step === "holes" ? badSize() : null;
    if (wrong) return setProblem(wrong);
    setStep(to);
  };
  const at = HOLE_STEPS.findIndex((q) => q.id === step);
  const nextStep = HOLE_STEPS[at + 1];
  const result1 = done && (
    <div className="flex flex-col gap-2 border border-black p-2" ref={result} role="group" aria-label="Result">
      <b>{n(added, "hole")} on {n(done.done.panels.length, "panel")}</b>
      <span><span style={{ color: "#d6001c" }}>Red</span>: a hole in which the panel can move. <span style={{ color: "#0057d9" }}>Blue</span>: the fixed one.</span>
      <table className="text-left"><thead><tr><th>Panel</th><th>Holes</th><th>Across</th><th>Down</th></tr></thead>
        <tbody>{done.done.panels.map((p, i) => <tr key={i} className="border-b border-[#ddd] align-top"><td><b>{p.panel}</b></td><td>{p.holes}</td><td>{p.across}</td><td>{p.down}</td></tr>)}</tbody>
      </table>
      {!done.files.some((f) => f.name === "Cutting files.zip") && <b style={{ color: "#d6001c" }}>No cutting files yet: the width of the holes is not known.</b>}
      <span className="font-bold">Not checked by a professional. An engineer has to agree before anyone drills.</span>
    </div>
  );
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-auto bg-black/10 pt-6">
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Panel Job" style={{ outline: "1px solid #000", outlineOffset: -4 }}>
        <div className="flex flex-col gap-2 p-4 text-[12px]" style={{ width: W + 432 }}>
          <b>Panel Job: add holes to panels</b>
          <JobSteps steps={steps} step={step} onStep={goTo} />
          <p className="text-[13px]">{stepTodo(step, HOLE_STEPS)}</p>
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            {step === "pdf" && <>
              <label className="mac-btn shrink-0 cursor-pointer" onClick={(e) => { if (isTauri()) { e.preventDefault(); if (!busy) void pick(); } }}>
                Choose PDF{"\u2026"}
                <input type="file" accept=".pdf" aria-label="PDF" disabled={!!busy} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void readChosen(f).then((b) => take(b, f.name, null, waitsFor)).catch((x: Error) => setProblem(x.message)); e.target.value = ""; }} />
              </label>
              <button className="mac-btn shrink-0" disabled={!!busy} title="Go on with a whole job that was saved as a ZIP, for example after an answer" onClick={() => void leaveFor(() => openSavedJob())}>Open Saved Job{"\u2026"}</button>
              {!isTauri() && <button className="mac-btn shrink-0" disabled={!!busy} title="If Safari has unpacked the ZIP by itself, choose the folder it made." onClick={() => void leaveFor(openJobFolder)}>Open Job Folder{"\u2026"}</button>}
            </>}
            <span className="max-w-[320px] truncate" title={file?.name}>{file?.name ?? "not chosen"}</span>
            {file && file.open.pages > 1 && step === "pdf" && (
              <label className="flex items-center gap-1">
                Page with the panels
                <select className="mac-field" aria-label="Page" disabled={!!busy} value={seen?.page ?? 1} onChange={(e) => void turnTo(Number(e.target.value))}>
                  {Array.from({ length: file.open.pages }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                </select>
              </label>
            )}
            <b role="status">{busy}</b>
          </div>
          {problem && <p role="alert" className="text-[#b00018]">{problem}</p>}
          <div className="flex gap-3">
            <svg ref={svg} width={W} height={H} aria-label="The page" className="shrink-0 border border-black" style={{ background: "#ddd", touchAction: "none", cursor: "grab" }} onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, from: cam, moved: false }; }} onPointerMove={onMove} onWheel={onWheel}>
              {seen && (
                <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.k})`}>
                  <image href={seen.picture.image} x={seen.under.minX} y={-seen.under.maxY} width={seen.under.maxX - seen.under.minX} height={seen.under.maxY - seen.under.minY} preserveAspectRatio="none" />
                  {seen.panels.map((q) => (
                    <path key={q.p.e.id} d={q.p.rings.map(path).join("")} fillRule="evenodd" fill={paint(q)} fillOpacity={paint(q) === ORANGE ? 0.35 : 0.12} stroke={paint(q)} strokeWidth={paint(q) === ORANGE ? 2 : 1} vectorEffect="non-scaling-stroke" role={canGet(q) ? "button" : undefined} aria-label={canGet(q) ? `${q.p.mark} ${chosen.includes(q.p.mark!) ? "gets holes" : "without holes"}` : undefined} style={{ cursor: canGet(q) && !busy ? "pointer" : undefined }} onClick={() => { if (!drag.current?.moved && !busy && canGet(q)) toggle(q.p.mark!); }}>
                      <title>{`${q.p.name}, ${q.size}: ${q.none ? `the sheet says "${q.none}"` : q.p.holes.length > 1 ? `has ${q.p.holes.length} holes` : !q.p.mark ? "no number" : chosen.includes(q.p.mark) ? "gets holes. Click to leave it out." : "no holes. Click to give it holes."}`}</title>
                    </path>
                  ))}
                  {after?.flatMap((p) => p.holes.map((h, i) => <circle key={`${p.e.id} ${i}`} cx={h.c.x} cy={-h.c.y} r={Math.max(h.d / 2, 2.5 / cam.k)} fill={h.fixed ? "#0057d9" : "#d6001c"} pointerEvents="none" />))}
                </g>
              )}
            </svg>
            <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden pr-1 [&>*]:shrink-0" style={{ height: H }}>
              {step === "pdf" && (
                <>
                  <JobKind kind="holes" busy={!!busy} onKind={(to) => void leaveFor(() => switchJob(to, file && { name: file.name, path: file.path, bytes: file.bytes.slice() }))} />
                  {!file && <ul className="flex list-disc flex-col gap-1 pl-4"><li><b>New job:</b> Choose PDF. The others get holes in the same way as the panels that have them. You get the sheet with the new holes and their dimensions, a hole list, cutting files, and the questions to send to whoever gave the job.</li><li><b>Go on with a job:</b> Open Saved Job, and choose the ZIP that Save Whole Job made.{isTauri() ? "" : " Safari on a Mac may unpack it by itself after the download: then press Open Job Folder and choose that folder."}</li></ul>}
                  {file && file.open.pages === 1 && seen && <span>The PDF has one page, and it is read.</span>}
                </>
              )}
              {seen && step === "panels" && (
                <>
                  <div className="flex flex-col gap-1">
                    <b>Instructions</b>
                    <textarea className="mac-field resize-none" style={{ height: 44 }} aria-label="Instructions" value={asked} placeholder="What was written about this job, such as an e-mail. Sizes and panel numbers in it are looked up on the sheet. Can stay empty." onChange={(e) => change(setAsked)(e.target.value)} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <b>Panels that get holes: {chosen.length} of {able.length}</b>
                    <span className="text-[11px] text-[#444]">Click them on the page. <span style={{ color: ORANGE }}>Orange</span> gets holes, <span style={{ color: GREEN }}>green</span> has them, gray stays without.{bare ? ` ${n(bare, "panel")} without a number can't be chosen.` : ""}</span>
                    <span className="flex flex-wrap items-center gap-2">
                      <button className="mac-btn px-2" disabled={!!busy} onClick={() => choose(able)}>All</button>
                      <button className="mac-btn px-2" disabled={!!busy} onClick={() => choose([])}>None</button>
                      <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); useRange(); }}>
                        or <input className="mac-field w-[150px]" aria-label="Panel numbers" value={range} placeholder={able.length > 1 ? `${able[0]} to ${able.at(-1)}` : "numbers"} onChange={(e) => setRange(e.target.value)} />
                        <button type="submit" className="mac-btn px-2" disabled={!!busy || !range.trim()}>Only These</button>
                      </form>
                    </span>
                    {chosen.length > 0 && <span className="max-h-[48px] overflow-auto">{chosen.join(", ")}</span>}
                  </div>
                </>
              )}
              {seen && step === "holes" && (
                <>
                  <div className="flex flex-col gap-1">
                    <b>What you were told</b>
                    <span className="text-[11px] text-[#444]">Leave a field empty when nobody gave it. Then the panels that have holes show the distance, and what they can't show becomes a question.</span>
                    <table aria-label="From the edges to the holes">
                      <thead><tr className="text-left"><th>Hole from the edge</th>{EDGES.map((e) => <th key={e} className="capitalize">{e}</th>)}<th /></tr></thead>
                      <tbody>
                        {rows.map((r, i) => (
                          <tr key={i}>
                            <td>{i ? <input className="mac-field w-[116px]" aria-label={`Panels of row ${i + 1}`} value={r.marks} placeholder="M-12, M-14" onChange={(e) => setRow(i, { marks: e.target.value })} /> : rows.length > 1 ? "all others" : "all panels"}</td>
                            {EDGES.map((e) => <td key={e}><SizeField bare label={`${i ? `Row ${i + 1}` : "All panels"}, ${e} edge`} units={fieldUnits} value={r.edges[e] ?? null} min={1} max={3000} width={52} onChange={(v) => { const { [e]: _old, ...rest } = r.edges; setRow(i, { edges: v === null ? rest : { ...rest, [e]: v } }); }} /></td>)}
                            <td>{i > 0 && <button className="mac-btn px-1" aria-label={`Remove row ${i + 1}`} onClick={() => change(setRows)(rows.filter((_, k) => k !== i))}>{"\u00d7"}</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <span><button className="mac-btn px-2" onClick={() => setRows([...rows, { marks: "", edges: {} }])}>Other Distances for Some Panels</button></span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <SizeField label="Most between two holes" units={fieldUnits} value={spacing} min={50} max={3000} onChange={change(setSpacing)} hint="Holes stand no farther apart than this" />
                      <SizeField label="Panel thickness" units={fieldUnits} value={thickness} min={1} max={100} onChange={change(setThickness)} hint="With it, the holes are checked against the usual limits" />
                      {seen.dots.map((d) => <SizeField key={d.color} label={`Width of ${d.color} holes${d.fixed ? " (fixed)" : ""}`} units={fieldUnits} value={d.color in sizes ? sizes[d.color] : d.size} empty="not known" needed min={1} max={MAX_HOLE} onChange={(v) => change(setSizes)(v === null && d.size === null ? Object.fromEntries(Object.entries(sizes).filter(([c]) => c !== d.color)) : { ...sizes, [d.color]: v })} hint="From the key of the sheet. Without it there are no cutting files." />)}
                    </span>
                    <label className="flex items-center gap-1" title="Panel numbers. Empty: the panels that are most alike in size.">Take the pattern from <input className="mac-field w-[150px]" aria-label="Take the pattern from" value={from} placeholder="panels most alike" onChange={(e) => change(setFrom)(e.target.value)} /></label>
                  </div>
                  <div className="flex items-center gap-2">
                    <button className="mac-btn" disabled={!!busy || !chosen.length || !!done} onClick={() => void make()}>Make Holes</button>
                    <span className="text-[11px] text-[#444]">{done ? "They are shown on the page." : "Shows them on the page. Nothing is saved yet."}</span>
                  </div>
                  {result1}
                </>
              )}
              {step === "questions" && (
                <>
                  {job?.changes && (
                    <div className="border border-black p-1" role="status" aria-label="What changed">
                      <b>{job.changes.length ? "Changed since the last run" : "Nothing changed since the last run."}</b>
                      <ul className="max-h-[110px] overflow-auto">{job.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
                    </div>
                  )}
                  {done && file && <JobQuestions items={done.done.items} settled={done.done.settled} ticked={ticked} pdf={file.name} busy={!!busy} what="holes" steps={HOLE_STEPS} onTicked={setTicked} onSame={() => {}} onOnce={(marks) => change(setOnce)(uniq([...once, ...marks]))} onShow={(p) => look([p])} onStep={goTo} />}
                </>
              )}
              {step === "approval" && done && (
                <>
                    <label className="flex items-center gap-1" title="The PDF to send out for approval, saved with the job"><input type="checkbox" checked={wanted || !!(appr?.info || appr?.sets?.length)} disabled={!!appr?.sets?.length} onChange={(e) => { change(setWanted)(e.target.checked); if (!e.target.checked) setAppr((a) => { if (!a) return a; const { info: _info, ...rest } = a; return rest; }); }} />Save an approval set with the job (cover, hole schedule, questions)</label>
                  <ApprovalStep info={info} onInfo={(next) => { setInfo(next); setSaved(false); setDirty(true); }} items={done.done.items} busy={!!busy} message={sendWith} onMake={() => void makeSet()} onOwn={(f) => { setOwnPdf(f?.bytes ?? null); setWanted(true); setSaved(false); setDirty(true); setInfo((i) => { const { own: _o, ...rest } = i; return f ? { ...rest, own: { name: f.name } } : rest; }); }} onProblem={setProblem} />
                  <ApprovalAnswers approval={appr} status={judged} busy={!!busy} onApproval={approve} onSigned={(copy) => setSigned((all) => [...all.filter((q) => q.name !== copy.name), copy])} onProblem={setProblem} />
                </>
              )}
              {needsHoles && failed && !busy && <span><button className="mac-btn px-2" onClick={() => setFailed(false)}>Try Again</button></span>}
              {step === "files" && done && (
                <>
                  {result1}
                  <span className="flex flex-wrap items-center gap-2">
                    <button className="mac-btn px-2" disabled={!!busy || saved} title="The sheet with holes, hole list, cutting files and questions, together in a ZIP" onClick={() => void save()}><b>{saved ? "Saved" : <>Save Whole Job{"\u2026"}</>}</b></button>
                    <button className="mac-btn px-2" disabled={!!busy} title="Opens the sheet with the new holes as a drawing, to look at it closely or change it by hand" onClick={() => void leaveFor(toDrawing)}>Open as Drawing</button>
                  </span>
                  {saved && (
                    <div className="border border-black p-1" aria-label="What to do now">
                      <b>What to do now</b>
                      <ol className="list-decimal pl-5">
                        <li>{isTauri() ? "" : "It is with your downloads. "}Unpack the ZIP and open "{SUMMARY_FILE}" in it.{isTauri() ? "" : " Safari may have unpacked it already."}</li>
                        {asks.length > 0 && <li>Send the questions in "Questions to send.txt" to whoever gave the job.</li>}
                        <li>An engineer has to agree before anyone drills.</li>
                        <li>Keep {isTauri() ? "the ZIP. Open Saved Job goes on with it" : "the ZIP or its folder. Open Saved Job or Open Job Folder goes on with it"}, also on another computer.</li>
                      </ol>
                    </div>
                  )}
                </>
              )}
              {step === "changes" && (
                <div className="flex shrink-0 flex-col gap-1 border border-[#bbb] p-2">
                  <b>A changed PDF</b>
                  {job?.file.last && file && seen ? <span><PdfButton label="New Version of the PDF" name="New version of the PDF" busy={!!busy} title="The job giver sent changed sheets: the job goes on with them. Panels that are as before keep their number, corrections and holes, and you see what changed." onFile={(f) => void renew(f)} onProblem={setProblem} /></span> : <p>Once the job is saved, it can go on with a new version of the PDF from here.</p>}
                </div>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button className="mac-btn" disabled={!seen} onClick={() => seen && fit(seen.under)}>Whole Page</button>
            {at > 0 && <button className="mac-btn" onClick={() => goTo(HOLE_STEPS[at - 1].id)}>Back</button>}
            {nextStep && <button className="mac-btn" disabled={!steps[at + 1].ready} onClick={() => goTo(nextStep.id)}><b>Next: {nextStep.name}</b></button>}
            <button className="mac-btn" onClick={() => void close()}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}
