// Agent tools that run a whole job in one step: the cut list of a PDF, or holes for its panels. Small models lose their way
// between ten tools and a thousand panels, so here the program does all the steps of `tcad job` (state/jobFile), and the
// model only passes on what the user said and tells what came out. The bridge (bridge/job.ts) keeps the folder of the job.
import { strToU8 } from "fflate";
import { newDocument } from "../api/session";
import { type CutFixes, FOLD_KEYS, HARDWARE_KEYS, fixesOf, samePanel } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { parseDocument, serializeDocument } from "../io/nativeJson";
import { pdfPrint } from "../io/pdfStamp";
import { type Approval, approvalLines } from "../state/approval";
import { APPROVAL_FILE, APPROVAL_MESSAGE, type ApprovalInfo } from "../state/approvalSet";
import { areaText } from "../state/cutList";
import { DRAWING_FILE, FIXES_FILE, type HolesRun, JOB_FILE, type JobFile, type JobInput, type ListRun, isHoleJob, jobFileText, leftoversArg, readJobFile, runHoleJob, runListJob } from "../state/jobFile";
import { carryJob } from "../state/carryJob";
import { type JobItem, SUMMARY_FILE, waitingIn, wordingOf } from "../state/panelJob";
import { sheetsText } from "../state/fullSheets";
import { countText, totalOf } from "../state/openQuestions";
import { doubtfulHoles, drawnParts } from "../state/panelParts";
import { openPdf } from "../state/pdfFile";
import { edgesSaid, measuredSaid, numbersIn, percentSaid, sizeSaid, takeSaid, typedSize } from "./askedAmounts";
import { recutJob, recutLines } from "../state/recut";
import { today } from "../state/savedJob";
import { SHEETS_TOO, boughtOf, brief, bytesOf, jobSheets, n, short, statusOf, tellUser, tooManyPages } from "./cutTools";
import { type AgentHost, type Args, type Handler, fail, obj, onlyKeys, store } from "./common";
import { fromBase64, openMade, toBase64 } from "./fileTools";

const OWN = ["_file", "_full", "_stamp", "_job"];
const CUT_SIDES = ["left", "right", "top", "bottom"] as const;

/** What the bridge found in the folder of the job. */
interface Before {
  /** How job.json calls the PDF. */
  pdf: string;
  /** Names of the files there. */
  there: string[];
  job: JobFile | null;
  /** corrections.tcad as it is, and what it says about this PDF. */
  corrections: Uint8Array | null;
  fixes?: CutFixes;
  drawing: Uint8Array | null;
  drawings?: Record<string, Uint8Array>;
}
export function beforeOf(a: Args, bytes: Uint8Array): Before {
  const j = obj(a._job, "folder of the job (the bridge didn't send it)");
  const file = (k: string) => (typeof j[k] === "string" ? fromBase64(j[k] as string) : null);
  const text = (b: Uint8Array) => new TextDecoder("utf-8").decode(b);
  const [job, corrections] = [file("job"), file("corrections")];
  try {
    return {
      pdf: String(j.pdf),
      there: Array.isArray(j.there) ? j.there.map(String) : [],
      job: job && readJobFile(text(job)),
      corrections,
      ...(corrections ? { fixes: fixesOf(parseDocument(text(corrections)).doc.cutFixes, { bytes: bytes.length, print: pdfPrint(bytes) }) } : {}),
      drawing: file("drawing"),
      drawings: Object.fromEntries(Object.entries((j.drawings ?? {}) as Record<string, unknown>).flatMap(([k, v]) => (typeof v === "string" ? [[k, fromBase64(v)]] : []))),
    };
  } catch (e) {
    return fail(`The folder "${String(a.folder)}" has a job that can't be read: ${(e as Error).message} Give folder a new name to start again.`);
  }
}

function strings(a: Args, key: string): string[] | undefined {
  const v = a[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.length || !v.every((s) => typeof s === "string" && s.trim() && s.length <= 200)) return fail(`'${key}' must be a list of panel numbers, such as ["M-12 to M-20A", "M-31"]`);
  return (v as string[]).map((s) => s.trim());
}
function wholes(a: Args, key: string): number[] | undefined {
  const v = a[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.length || !v.every((k) => Number.isInteger(k) && (k as number) >= 1)) return fail(`'${key}' must be a list of whole numbers from 1`);
  return v as number[];
}

/** The user's words, and a check that each amount stands in them. */
export function wordsOf(a: Args, old: JobFile | null) {
  if (typeof a.asked !== "string" || a.asked.trim().length < 3 || a.asked.length > 20_000) fail("'asked' must be what the user wrote about this job, word for word");
  const now = (a.asked as string).trim();
  const asked = !old?.asked || now.includes(old.asked) ? now : old.asked.includes(now) ? old.asked : `${old.asked}\n${now}`;
  const refuse = (key: string, v: unknown) => fail(`Nothing was done. '${key}' ${JSON.stringify(v)} does not stand in asked, the words of the user. If the user didn't say it, leave '${key}' out: the job then asks for it. If the user did, give their words in asked, with every amount.`);
  /** Sizes with their unit, of which every one was said. */
  const size = (key: string, v: unknown, whole = v): string => {
    const mm = typedSize(v);
    if (mm === null) return fail(`Give '${key}' as text with its unit, like "2 in" or "50 mm".`);
    if (!sizeSaid(mm, asked)) refuse(key, whole);
    return (v as string).trim();
  };
  /** Two sizes, `62 x 196 in`: one unit at the end is for both. */
  const pair = (key: string, v: unknown): string => {
    const parts = typeof v === "string" ? v.split(/[x×]/i).map((s) => s.trim()) : [];
    const unit = /[a-z"'″”′’]+$/i.exec(parts[1] ?? "")?.[0];
    if (parts.length !== 2 || !unit) return fail(`Give '${key}' as width x height with the unit, like "62 x 196 in".`);
    return parts.map((p) => size(key, /[a-z"'″”′’]$/i.test(p) ? p : `${p} ${unit}`, v)).join(" x ");
  };
  return { asked, refuse, size, pair };
}

/** What was corrected in the open drawing and in the folder. For one panel the drawing goes before, as it is newer. */
function bothFixes(folder: CutFixes | undefined, open: CutFixes | undefined): CutFixes | undefined {
  if (!folder || !open) return open ?? folder;
  const more = <T,>(a: T[], b: T[]) => [...a, ...b.filter((x) => !a.some((y) => JSON.stringify(x) === JSON.stringify(y)))];
  // Measurements are worked out together, so one of the two has them all.
  const site = open.site ?? folder.site;
  const extras = [...(folder.extras ?? []).filter((e) => !open.extras?.some((x) => x.color?.toLowerCase() === e.color?.toLowerCase())), ...(open.extras ?? [])];
  return {
    pdf: open.pdf,
    panels: [...folder.panels.filter((p) => !open.panels.some((q) => samePanel(p.panel, q.panel))), ...open.panels],
    areas: [...folder.areas.filter((p) => !open.areas.some((q) => samePanel(p.panel, q.panel))), ...open.areas],
    sizes: more(folder.sizes, open.sizes),
    added: more(folder.added, open.added),
    ...(extras.length ? { extras } : {}),
    ...(site ? { site } : {}),
  };
}

/** Rules of job.json, as the answer repeats them: what an earlier run was given still counts. */
const RULES = ["pages", ...FOLD_KEYS, "bend", "waste", "sheet", "gap", "margin", "turn", ...HARDWARE_KEYS, "first", "holes", "edges", "from", "leave", "spacing", "thickness", "holeSize"] as const;
const rulesIn = (job: JobFile) => Object.fromEntries(RULES.flatMap((k) => (job[k] === undefined ? [] : [[k, job[k]]])));

const pdfsOpen = async <T,>(bytes: Uint8Array, work: (file: Awaited<ReturnType<typeof openPdf>>) => Promise<T>): Promise<T> => {
  // Opening a PDF takes its bytes away.
  const file = await openPdf(bytes.slice()).catch((e: Error) => fail(e.message));
  try {
    return await work(file);
  } catch (e) {
    // Everything that can go wrong in a job is said in words for whoever runs it.
    return fail(forModel((e as Error).message));
  } finally {
    file.close();
  }
};
/** Words of the command line. */
const forModel = (s: string) => s.replace(/, with pages\./, ", with page.").replace(/ To go on with this job and a newer version.*$/, "").replace("Make a new job for this one", "Give folder a new name")
  .replace(/ Say (?:which scale the panels are drawn at|at which scale it was printed)\./, " Ask the user for the scale of the page. Then read_panels takes it as printed, and copy_holes gives the panels their holes.");

const COVER = ["company", "address", "phone", "job", "jobAddress", "sentTo", "ref", "drawnBy"] as const;
/** The set to send out for approval, with the cover as the user gave it. It never records an answer or changes what waits. */
function approvalOf(a: Args, asked: string, was: Before): Approval | undefined {
  if (a.approvalSet === undefined) return undefined;
  const o = obj(a.approvalSet, "approvalSet");
  onlyKeys(o, [...COVER], "approvalSet");
  const flat = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
  const info: ApprovalInfo = Object.fromEntries(COVER.flatMap((k) => {
    const v = o[k];
    if (v === undefined) return [];
    if (typeof v !== "string" || !v.trim() || v.length > 200) return fail(`approvalSet.${k} must be text.`);
    if (!flat(asked).includes(flat(v.trim()))) return fail(`Nothing was done. approvalSet.${k} ${JSON.stringify(v)} does not stand in asked, the words of the user. If the user didn't say it, leave it out: the set then leaves that place empty.`);
    return [[k, v.trim()]];
  }));
  return { ...was.job?.approval, info: { ...was.job?.approval?.info, ...info } };
}
/** What both answers say about approval. */
function approvalTold(run: ListRun | HolesRun, holes: boolean) {
  const made = run.files.some((f) => f.name === APPROVAL_FILE);
  const judged = run.done.approval;
  const lines = judged && (judged.record.needed || judged.record.answers) ? approvalLines(judged, holes) : [];
  return {
    told: { ...(made ? { approvalSet: `"${APPROVAL_FILE}", with the words to send in "${APPROVAL_MESSAGE}".` } : {}), ...(lines.length ? { approval: lines } : {}) },
    say: `${made ? "that the approval set is in the folder, to be looked through and sent by the user; " : ""}${made || lines.length ? "that only the user records the approver's answer, in the window or with tcad job, never you; " : ""}`,
  };
}

// A local model has little memory, and its tools take most of it: a long answer here and it can say nothing any more.
// So each line is cut short. The files in the folder have everything in full.
/** Questions and things to look at: the first of them, each in short, and how many more stand in the files. */
const lines = (items: JobItem[], most: number, width: number) => short(items.map((q) => brief(`${q.no}. ${wordingOf(q)}`, width)), most);
/** Holes to compare with the sheet, among all panels of the drawing or those named. */
function doubtfulIn(run: HolesRun, only: string[]): string[] {
  const d = drawnParts(run.done.doc);
  return doubtfulHoles(d.groups.flatMap((g) => g.parts)).filter((m) => !only.length || only.includes(m));
}

/** Everything both answers have, and the files for the bridge. */
async function handOver(run: ListRun | HolesRun, a: Args, was: Before, host: AgentHost, corrections: Uint8Array | null) {
  const folder = String(a.folder);
  const files = run.files.map((f) => ({ name: f.name, base64: toBase64(typeof f.data === "string" ? strToU8(f.data) : f.data) }));
  let kept: string | undefined;
  // The drawings of a job with several colors are among the files, and those changed by hand are kept as well.
  const byHand: string[] = [];
  for (const [name, print] of Object.entries(was.job?.last?.drawings ?? {})) {
    const before = was.drawings?.[name];
    if (!before || print === pdfPrint(before) || !(run.files.some((f) => f.name === name) || run.stale.includes(name))) continue;
    const stem = name.replace(/\.tcad$/, " changed by hand");
    let to = `${stem}.tcad`;
    for (let k = 2; was.there.includes(to); k++) to = `${stem} ${k}.tcad`;
    files.push({ name: to, base64: toBase64(before) });
    byHand.push(`"${name}" is now "${to}"`);
  }
  if (run.drawing !== undefined) {
    // Holes that somebody moved by hand are not lost with a new run.
    if (was.drawing && was.job?.last?.drawing !== pdfPrint(was.drawing)) {
      for (let k = 1; !kept || was.there.includes(kept); k++) kept = `Drawing changed by hand${k > 1 ? ` ${k}` : ""}.tcad`;
      files.push({ name: kept, base64: toBase64(was.drawing) });
    }
    files.push({ name: DRAWING_FILE, base64: toBase64(strToU8(run.drawing)) });
  }
  if (corrections) files.push({ name: FIXES_FILE, base64: toBase64(corrections) });
  files.push({ name: JOB_FILE, base64: toBase64(strToU8(jobFileText({ ...run.job, pdf: was.pdf }))) });
  const path = `${folder}/${DRAWING_FILE}`;
  const doc = run.kind === "holes" ? run.done.doc : run.drawing === undefined ? undefined : run.cuts?.doc;
  const opened = doc ? await openMade(doc, path, host) : null;
  if (opened && "token" in opened) host.zoomFit();
  const [asks, look] = [run.done.items.filter((q) => q.ask), run.done.items.filter((q) => !q.ask)];
  return {
    told: {
      folder,
      readFirst: SUMMARY_FILE,
      files: files.map((f) => f.name).filter((f) => f !== JOB_FILE && f !== FIXES_FILE),
      ...(opened ? ("token" in opened ? { openNow: `${DRAWING_FILE} is the open drawing now.` } : { notOpened: `${opened.why} The drawing of the job is written, as "${path}": open_drawing opens it.` }) : {}),
      rules: rulesIn(run.job),
      questions: lines(asks, 20, 120),
      lookAt: lines(look, 6, 120),
      ...(run.changes ? { changes: run.changes.length ? short(run.changes.map((c) => brief(c)), 15) : run.kind === "holes" ? "Nothing in the holes." : "Nothing in the counts, sizes and folds." } : {}),
      ...(kept || byHand.length ? { kept: [...(kept ? [`Somebody had changed the drawing since the last run. That one is now "${kept}".`] : []), ...(byHand.length ? [`Somebody had changed drawings since the last run: ${byHand.join(", ")}.`] : [])].join(" ") } : {}),
    },
    asks: asks.length,
    sent: { __files: files, ...(run.stale.length ? { __gone: run.stale } : {}), ...(opened && "token" in opened ? { __open: { name: DRAWING_FILE, token: opened.token } } : {}) },
  };
}
const ASK = (k: number) => (k ? `the ${n(k, "question")} for whoever gave the job, which are in "Questions to send.txt"; ` : "");
const again = (folder: string, tool: string) => `After an answer from the user call ${tool} again with folder ${JSON.stringify(folder)}, the user's new words in asked, and the numbers of the answered questions in answered. What was given before stays.`;

/** The numbers of the sheets and pieces that are marked were said, one by one, as a range, or as "all". */
function sheetsSaid(typed: string, asked: string): boolean {
  if (/\ball\b/i.test(asked)) return true;
  const said = new Set([...asked.matchAll(/\d+/g)].map((m) => Number(m[0])));
  for (const [, from, to] of asked.matchAll(/(\d+)\s*(?:to|through|-)\s*(?:L\s*)?(\d+)/gi)) for (let k = Number(from); k <= Math.min(Number(to), Number(from) + 500); k++) said.add(k);
  return typed.split(/[,;]/).every((part) => { const no = /\d+/.exec(part); return !no || said.has(Number(no[0])); });
}

export const JOB_HANDLERS: Record<string, Handler> = {
  async run_cut_list_job(a, host) {
    onlyKeys(a, ["path", "asked", "color", "pages", "cuts", ...FOLD_KEYS, "bend", "waste", "sheet", "gap", "margin", "turn", "first", ...HARDWARE_KEYS, "measured", "take", "leftovers", "alreadyCut", "approvalSet", "folder", "answered", ...OWN], "run_cut_list_job");
    const bytes = bytesOf(a);
    const was = beforeOf(a, bytes);
    if (isHoleJob(was.job)) fail(`The folder "${String(a.folder)}" has a job that adds holes. Leave folder out, or give a new name.`);
    if (typeof a.color !== "string" || !a.color.trim() || a.color.length > 200) fail("'color' must be words of the color's name in the color key, or all");
    if (a.cuts !== undefined && typeof a.cuts !== "boolean") fail("'cuts' must be true or false");
    if (a.turn !== undefined && typeof a.turn !== "boolean") fail("'turn' must be true or false");
    if (a.waste !== undefined && !(typeof a.waste === "number" && a.waste >= 0 && a.waste <= 100)) fail("'waste' must be a number from 0 to 100");
    if (a.profile !== undefined && (typeof a.profile !== "string" || !a.profile.trim())) fail("'profile' must be text such as \"all\", \"none\", \"sides\", \"shared\", or \"left, right\"");
    if (a.fasteners !== undefined && (typeof a.fasteners !== "string" || !a.fasteners.trim())) fail("'fasteners' must be text such as \"all\", \"none\", \"sides\", or \"left, right\"");
    if (a.measured !== undefined && (typeof a.measured !== "string" || !a.measured.trim())) fail("'measured' must be text such as \"S-1 = 225 1/2\\\"\"");
    if (a.take !== undefined && (typeof a.take !== "string" || !a.take.trim())) fail("'take' must be text such as \"S-1 = right\"");
    const { asked, refuse, size, pair } = wordsOf(a, was.job);
    if (a.waste !== undefined && !percentSaid(a.waste as number, asked)) refuse("waste", a.waste);
    if (a.turn !== undefined && !/\b(?:turn|rotat|flip|direction|grain|either way|any way|same way|sideways)/i.test(asked)) refuse("turn", a.turn);
    // One amount is easily taken for both folds.
    const twice = FOLD_KEYS.slice(FOLD_KEYS.indexOf("second")).find((k) => a[k] !== undefined && typedSize(a[k]) !== 0);
    if (twice && !/\b(?:second|2nd|twice|two folds|2 folds|doubl\w*|again|then|legs?|lips?|hem\w*|inward\w*)\b/i.test(asked)) refuse(twice, a[twice]);
    for (const k of ["profile", "fasteners"] as const) if (a[k] !== undefined && !edgesSaid(k, a[k] as string, asked, a.answered !== undefined)) refuse(k, a[k]);
    if (a.measured !== undefined && !measuredSaid(a.measured as string, asked)) refuse("measured", a.measured);
    if (a.take !== undefined && !takeSaid(a.take as string, asked)) refuse("take", a.take);
    if (a.notches !== undefined && (typeof a.notches !== "string" || !/^\s*(in|out)\s*$/i.test(a.notches))) fail("'notches' must be \"out\" or \"in\"");
    if (a.notches !== undefined && !/\b(?:notch\w*|slant\w*|angled)\b/i.test(asked) && a.answered === undefined) refuse("notches", a.notches);
    if (a.leftovers !== undefined) {
      if (typeof a.leftovers !== "string" || !a.leftovers.trim()) fail('"leftovers" must be text such as "30x60; 24x48 x 3"');
      let parsed: ReturnType<typeof leftoversArg>;
      try { parsed = leftoversArg(a.leftovers as string); } catch (e) { return fail((e as Error).message); }
      for (const p of parsed) if (!sizeSaid(p.w, asked) || !sizeSaid(p.h, asked)) refuse("leftovers", a.leftovers);
    }
    if (a.alreadyCut !== undefined) {
      if (typeof a.alreadyCut !== "string" || !a.alreadyCut.trim()) fail('"alreadyCut" must be text such as "1, 2, 4 x 3" or "L1"');
      // Every cut list request has the word "cut" in it: something has to say that it is done, and which.
      if (!/\b(?:already|done|(?:is|are|was|were|been|got|have|has|we|i)\s+(?:all\s+)?cut)\b/i.test(asked) || !sheetsSaid(a.alreadyCut as string, asked)) refuse("alreadyCut", a.alreadyCut);
    }
    /** Every amount of the trim was said, also where the edges differ. */
    const trimSaid = (v: unknown): string => {
      if (typeof v !== "string" || !v.includes("=")) return size("margin", v);
      for (const part of v.split(/[,;]/).filter((s) => s.trim())) size("margin", part.slice(part.indexOf("=") + 1).trim(), v);
      return v.trim();
    };
    if ((a.gap !== undefined || a.margin !== undefined) && a.sheet === undefined && was.job?.sheet === undefined) fail("'gap' and 'margin' are for the full sheets, so give sheet with them.");
    const named = a.color as string;
    const all = /^\s*all\s*$/i.test(named);
    // A user names a color without a name by its value, with some words around it.
    const color = /#[0-9a-f]{6}\b/i.exec(named)?.[0] ?? named.trim();
    // Those words are its name, when they are the user's own.
    const around = color === named.trim() ? "" : named.replace(color, " ").replace(/[^\p{L}\p{N}\s,.&/-]/gu, " ").replace(/\b(?:the|colou?r|panels?|of|in|with|value|code)\b/gi, " ").replace(/\s+/g, " ").replace(/^[\s,.&/-]+|[\s,.&/-]+$/g, "");
    const name = /\p{L}{3}/u.test(around) && asked.toLowerCase().includes(around.toLowerCase()) ? around : undefined;
    const pages = wholes(a, "pages");
    const cuts = (a.cuts as boolean | undefined) ?? was.job?.cuts;
    const answered = wholes(a, "answered");
    const site = a.measured !== undefined || a.take !== undefined ? { ...(a.measured !== undefined ? { measured: (a.measured as string).trim() } : {}), ...(a.take !== undefined ? { take: (a.take as string).trim() } : {}) } : undefined;
    const set: JobInput["set"] = {
      asked,
      colors: all ? [] : [{ ...was.job?.colors?.find((c) => c.color.toLowerCase() === color.toLowerCase()), color, ...(name ? { name } : {}) }],
      ...(pages ? { pages } : {}),
      ...(cuts === undefined ? {} : { cuts }),
      ...(a.approvalSet === undefined ? {} : { approval: approvalOf(a, asked, was) }),
      ...Object.fromEntries(([...FOLD_KEYS, "bend", "gap", "profileLength", "fastenerSpacing", "fastenerEnd"] as const).flatMap((k) => (a[k] === undefined ? [] : [[k, size(k, a[k])]]))),
      ...(a.margin === undefined ? {} : { margin: trimSaid(a.margin) }),
      ...(a.notches === undefined ? {} : { notches: (a.notches as string).trim() }),
      ...(a.profile === undefined ? {} : { profile: (a.profile as string).trim() }),
      ...(a.fasteners === undefined ? {} : { fasteners: (a.fasteners as string).trim() }),
      ...(a.sheet === undefined ? {} : { sheet: pair("sheet", a.sheet) }),
      ...(a.first === undefined ? {} : { first: pair("first", a.first) }),
      ...(a.waste === undefined ? {} : { waste: a.waste }),
      ...(a.turn === undefined ? {} : { turn: a.turn }),
      ...(a.leftovers === undefined ? {} : { leftovers: (a.leftovers as string).trim() }),
    };
    return pdfsOpen(bytes, async (file) => {
      tooManyPages(file.pages, pages ?? was.job?.pages);
      const sheets = jobSheets(a, bytes, file);
      const mine = fixesOf(store().doc.cutFixes, sheets.pdf);
      const fixes = bothFixes(was.fixes, mine);
      const { version, loadSeq } = store();
      const run = (await runListJob({ open: file, bytes, name: sheets.pdf.name, path: sheets.pdf.path ?? null, old: was.job, set, withoutOwnPages: true, page: sheets.page, ...(answered ? { answered } : {}), ...(a.alreadyCut !== undefined ? { alreadyCut: (a.alreadyCut as string).trim() } : {}), ...(site ? { site } : {}), ...(fixes ? { fixes } : {}) }))!;
      if (store().version !== version || store().loadSeq !== loadSeq) fail("The drawing changed meanwhile, so nothing was written. Try again.");
      const read = run.job.pages ?? Array.from({ length: file.pages }, (_, i) => i + 1);
      sheets.counted([...new Set(read)].sort((p, q) => p - q), all ? "all" : color);
      // The corrections of the open drawing belong to the job as well: with them the next run counts the same.
      const kept = run.fixes ?? fixes;
      const corrections = mine || run.fixes || !was.corrections ? strToU8(serializeDocument({ ...newDocument(), ...(kept ? { cutFixes: [kept] } : {}) })) : null;
      const { told, sent, asks } = await handOver(run, a, was, host, corrections);
      const { lists, others } = run.done;
      const count = lists.reduce((s, l) => s + l.list.count, 0);
      const unsureIn = (l: (typeof lists)[number]) => l.list.sizes.reduce((s, q) => s + q.unsure, 0);
      const unsure = lists.reduce((s, l) => s + unsureIn(l), 0);
      const shaped = lists.flatMap((l) => l.list.sizes.filter((s) => !s.rect).map((s) => ({ ...s, units: l.list.units })));
      const c = run.cuts;
      const set_ = approvalTold(run, false);
      return {
        ...set_.told,
        status: statusOf(unsure, count),
        colors: lists.map((l) => ({ color: l.name, panels: l.list.count, sizes: l.list.sizes.length, faceArea: areaText(l.list.face, l.list.units), ...(l.list.fold ? { cutArea: areaText(l.list.order, l.list.units) } : {}), ...(l.stock ? { fullSheets: boughtOf(l.list, l.stock) } : {}), doubtful: unsureIn(l) })),
        waiting: short(waitingIn(run.done).map((w) => brief(w, 100)), 3),
        ...(shaped.length ? { notRectangles: short(shaped.map((s) => s.id), 15) } : {}),
        ...(others.length ? { notInThisJob: short(others, 12) } : {}),
        ...(c ? { cuttingFiles: { files: c.files, forPanels: c.inFiles, of: c.panels, ...(c.sheets ? { onFullSheets: short(sheetsText(c.sheets), 8) } : {}), ...(c.left.length ? { withoutFile: c.left.map((l) => ({ panels: l.panels.slice(0, 20).join(", "), why: brief(l.why) })) } : {}), ...(c.renamed.length ? { newNumbers: short(c.renamed.map((r) => `${r.from} is ${r.to}`), 20) } : {}), check: short(c.check.map((t) => brief(t)), 6) } } : {}),
        ...told,
        tellUser: `${tellUser(unsure, lists.every((l) => l.list.fold), lists.every((l) => l.list.waste !== null), lists.reduce((s, l) => s + l.list.pieces.filter((p) => p.hand === "size" && !p.out).length, 0), shaped.reduce((s, q) => s + q.count, 0))} Also say: ${ASK(asks)}${c ? `that nobody has checked the cutting files, and every point of their check${c.sheets ? " and of onFullSheets" : ""}; ` : ""}how many panels wait for an answer, as in waiting; ${set_.say}the folder. Never call panels ready to cut, also those without an open question: only the user releases panels.${lists.some((l) => l.stock) ? SHEETS_TOO : ""}`,
        next: `The job is done, so don't count, read or draw these panels again. ${c ? 'If the user gave the drawing or the cutting files a name of their own: save_drawing with it, and export_panel_cuts without panels. ' : ""}correct_cut_list and export_cut_list go on from this list. ${again(told.folder, "run_cut_list_job")}`,
        ...sent,
      };
    });
  },

  async run_hole_job(a, host) {
    const EDGES = ["sides", ...CUT_SIDES] as const;
    onlyKeys(a, ["path", "asked", "panels", "page", "from", "leave", ...EDGES, "except", "spacing", "thickness", "holeSize", "approvalSet", "folder", "answered", ...OWN], "run_hole_job");
    const bytes = bytesOf(a);
    const was = beforeOf(a, bytes);
    if (was.job && !isHoleJob(was.job)) fail(`The folder "${String(a.folder)}" has a cut list job. Leave folder out, or give a new name.`);
    const panels = strings(a, "panels") ?? fail("Give panels: the numbers of the panels that get holes, or [\"all\"].");
    if (a.page !== undefined && !(Number.isInteger(a.page) && (a.page as number) >= 1)) fail("'page' must be a whole number from 1");
    const { asked, size } = wordsOf(a, was.job);
    const edgesOf = (o: Args, at: string) => EDGES.flatMap((k) => (o[k] === undefined ? [] : [`${k}=${size(`${at}${k}`, o[k])}`])).join(", ");
    const except = a.except === undefined ? [] : Array.isArray(a.except) ? a.except.map((x, i) => obj(x, `except[${i}]`)) : fail("'except' must be a list");
    const rules = [
      edgesOf(a, ""),
      ...except.map((x, i) => {
        onlyKeys(x, ["panels", ...EDGES], `except[${i}]`);
        const those = strings(x, "panels") ?? fail(`except[${i}] needs panels`);
        const edges = edgesOf(x, `except[${i}].`) || fail(`except[${i}] needs a distance: sides, left, right, top or bottom. Panels without holes go in leave.`);
        if (those.some((s) => /[:;=]/.test(s))) fail(`except[${i}].panels must be panel numbers`);
        return `${those.join(", ")}: ${edges}`;
      }),
    ].filter(Boolean);
    // What was given before stays, and what comes later goes before it.
    const had = Array.isArray(was.job?.edges)
      ? was.job.edges.map((s) => String(s).trim()).filter(Boolean)
      : typeof was.job?.edges === "string"
        ? was.job.edges.split(";").map((s) => s.trim()).filter(Boolean)
        : [];
    const edges = [...had.filter((s) => !rules.includes(s)), ...rules].join("; ");
    const holeSize = a.holeSize === undefined ? undefined : typeof a.holeSize !== "string" ? fail("'holeSize' must be text like \"5/16 in\"") : a.holeSize.split(",").map((s) => {
      const [first, second, more] = s.split("=").map((q) => q.trim());
      if (!first || more !== undefined) fail("'holeSize' must be text like \"5/16 in\" or \"black=5/16 in, blue=7/32 in\"");
      return second === undefined ? size("holeSize", first) : /^unknown$/i.test(second) ? `${first}=unknown` : `${first}=${size("holeSize", second)}`;
    }).join(", ");
    const [from, leave, answered] = [strings(a, "from"), strings(a, "leave"), wholes(a, "answered")];
    const stay = [...new Set([...(Array.isArray(was.job?.leave) ? (was.job.leave as string[]) : []), ...(leave ?? [])])];
    const set: JobInput["set"] = {
      asked,
      holes: panels.some((p) => /^all$/i.test(p)) ? "all" : panels,
      ...(a.page === undefined ? {} : { pages: [a.page as number] }),
      ...(edges ? { edges } : {}),
      ...(from ? { from } : {}),
      ...(stay.length ? { leave: stay } : {}),
      ...(a.spacing === undefined ? {} : { spacing: size("spacing", a.spacing) }),
      ...(a.thickness === undefined ? {} : { thickness: size("thickness", a.thickness) }),
      ...(holeSize === undefined ? {} : { holeSize }),
      ...(a.approvalSet === undefined ? {} : { approval: approvalOf(a, asked, was) }),
    };
    return pdfsOpen(bytes, async (file) => {
      const sheets = jobSheets(a, bytes, file);
      const { version, loadSeq } = store();
      const run = (await runHoleJob({ open: file, bytes, name: sheets.pdf.name, path: sheets.pdf.path ?? null, old: was.job, set, withoutOwnPages: true, page: sheets.page, ...(answered ? { answered } : {}) }))!;
      if (store().version !== version || store().loadSeq !== loadSeq) fail("The drawing changed meanwhile, so nothing was written. Try again.");
      const { told, sent, asks } = await handOver(run, a, was, host, null);
      const { panels: made, result } = run.done;
      const holes = made.reduce((s, p) => s + p.holes, 0);
      const cut = told.files.includes("Cutting files.zip");
      const set_ = approvalTold(run, true);
      const doubtful = doubtfulIn(run, []);
      return {
        ...set_.told,
        status: `NOT CHECKED: ${n(holes, "hole")} on ${n(made.length, "panel")}.${doubtful.length ? ` DOUBTFUL holes on ${doubtful.slice(0, 20).join(", ")}.` : ""}`,
        waiting: countText(totalOf(run.done.open)),
        panels: made.length > 8 ? made.map((p) => `${p.panel} (${p.holes})`).join(", ") + ": holes on each panel, the places are in the files" : made.map((p) => `${p.panel}, ${p.size}: ${n(p.holes, "hole")}, ${p.across} across, ${p.down} down`),
        ...(result.bare.length ? { stayWithoutHoles: result.bare } : {}),
        ...told,
        tellUser: `Say in your answer: which panels got holes${result.bare.length ? ` and that ${result.bare.slice(0, 20).join(", ")} stay without` : ""}; ${doubtful.length ? `by their numbers, that the holes of ${doubtful.slice(0, 20).join(", ")} are doubtful and have to be compared with the sheet; ` : ""}${ASK(asks)}${cut ? "that the cutting files are only for the panels that got holes; " : "that there are no cutting files yet and why; "}that nobody has checked the holes, and an engineer has to agree before anyone drills; ${set_.say}the folder. Never call it ready to cut or drill.`,
        next: `The job is done, with the dimensions from the edges, so don't read these panels or copy holes again. If the user gave the drawing a name of its own: save_drawing with it. For cutting files of all panels of the sheet, or under a name of its own: export_panel_cuts without panels. ${again(told.folder, "run_hole_job")}`,
        ...sent,
      };
    });
  },

  async recut_panels(a) {
    onlyKeys(a, ["path", "folder", "asked", "panels", "wall", "pieces", ...OWN], "recut_panels");
    const bytes = bytesOf(a);
    const was = beforeOf(a, bytes);
    const job = was.job ?? fail(`The folder "${String(a.folder)}" has no saved job (${JOB_FILE}).`);
    const { asked, pair } = wordsOf(a, null);
    if (!Array.isArray(a.panels) || !a.panels.length) fail("'panels' must be a list like [{\"panel\": \"P-7\", \"count\": 2}]");
    const bare = (s: string) => s.toLowerCase().replace(/[\s.-]/g, "");
    const said = numbersIn(asked);
    const panels = (a.panels as unknown[]).map((x, i) => {
      const o = obj(x, `panels[${i}]`);
      onlyKeys(o, ["panel", "count", "color"], `panels[${i}]`);
      if (typeof o.panel !== "string" || !o.panel.trim() || /[,;:]/.test(o.panel)) return fail(`panels[${i}].panel must be one panel number, such as P-7`);
      if (o.count !== undefined && !(Number.isInteger(o.count) && (o.count as number) >= 1)) fail(`panels[${i}].count must be a whole number from 1`);
      if (o.color !== undefined && (typeof o.color !== "string" || !o.color.trim() || o.color.includes(";"))) fail(`panels[${i}].color must be the name of a color of the job`);
      const count = (o.count as number | undefined) ?? 1;
      // "7" is enough for P-7, but P-7 is not in "P-71".
      const digits = /\d+[a-z]?$/i.exec(o.panel.trim())?.[0];
      if (!(digits ? new RegExp(`(?<!\\d)${digits}(?![\\da-z])`, "i").test(asked) : bare(asked).includes(bare(o.panel)))) fail(`Nothing was done. Panel ${o.panel} does not stand in asked, the words of the user. Ask the user which panels are damaged.`);
      if (count > 1 && !said.includes(count) && !(count === 2 && /\b(?:both|pair|twice)\b/i.test(asked)) && !/\b(?:all|every)\b/i.test(asked)) fail(`Nothing was done. The user didn't say that ${count} of ${o.panel} are damaged. Ask how many.`);
      return `${o.color ? `${(o.color as string).trim()}: ` : ""}${o.panel.trim()} x ${count}`;
    }).join("; ");
    if (a.wall !== undefined && (typeof a.wall !== "string" || !a.wall.trim())) fail("'wall' must be words of the name of a wall");
    const pieces = a.pieces === undefined ? undefined : Array.isArray(a.pieces) && a.pieces.length ? a.pieces.map((p) => pair("pieces", p)).join("; ") : fail("'pieces' must be a list of sizes like [\"30 x 60 in\"]");
    return pdfsOpen(bytes, async (file) => {
      const j = obj(a._job, "folder of the job");
      const r = (await recutJob({ open: file, bytes, name: String(a.path).split("/").pop()!, job, panels, date: today(), ...(was.fixes ? { fixes: was.fixes } : {}), ...(a.wall ? { wall: a.wall as string } : {}), ...(pieces ? { pieces } : {}), ...(typeof j.cutting === "string" ? { cutting: fromBase64(j.cutting) } : {}), ...(was.drawing ? { drawing: was.drawing } : {}), ...(was.drawings ? { drawings: was.drawings } : {}) }))!;
      const held = r.panels.filter((p) => p.state !== "released");
      return {
        status: held.length ? `NOT TO BE CUT YET: ${held.map((p) => p.panel).join(", ")}.` : "NOT CHECKED: files for panels that the user has released.",
        recut: r.no,
        folder: `${String(a.folder)}/${r.name}`,
        files: r.files.map((f) => f.name),
        panels: r.panels.map((p) => ({ panel: p.panel, count: p.count, color: p.color, cutSize: `${lengthText(p.width, r.units)} x ${lengthText(p.height, r.units)}`, wall: p.walls.join(" or "), state: p.state === "released" ? "released by the user" : p.state === "open" ? "not released" : "waits, do not cut" })),
        toKnow: short(recutLines(r), 20),
        tellUser: "Say which panels there are files for and the folder; everything in toKnow, above all what must not be cut yet and why, and which leftover piece fits; that the numbers, counts and sheets to buy of the job did not change; that nobody has checked the files. Never call them ready to cut.",
        next: "This is done. Don't run the job again, and make no other cutting files for these panels.",
        __into: r.name,
        __files: [...r.files.map((f) => ({ name: f.name, base64: toBase64(typeof f.data === "string" ? strToU8(f.data) : f.data) })), { name: JOB_FILE, base64: toBase64(strToU8(jobFileText(r.job))) }],
      };
    });
  },

  async carry_job(a, host) {
    onlyKeys(a, ["path", "folder", "asked", "oldPath", ...OWN], "carry_job");
    if (typeof a.folder !== "string" || !a.folder.trim()) fail("'folder' must be the name of the saved job folder.");
    const bytes = bytesOf(a);
    const j = obj(a._job, "folder of the job (the bridge didn't send it)");
    const rawOld = obj(j.oldPdf, "old PDF of the job (the bridge didn't send it)");
    if (typeof rawOld.base64 !== "string" || typeof rawOld.name !== "string") fail("The bridge didn't send the old PDF for this job.");
    const oldBytes = fromBase64(rawOld.base64 as string);
    const was = beforeOf(a, oldBytes);
    const oldJob = was.job ?? fail(`The folder "${String(a.folder)}" has no saved job (${JOB_FILE}).`);
    if (!oldJob.last) fail(`The saved job in "${String(a.folder)}" has not run yet, so there is nothing to carry over.`);
    const askedNow = a.asked === undefined ? undefined : typeof a.asked === "string" && a.asked.trim() ? a.asked.trim() : fail("'asked' must be text.");
    const asked = !askedNow ? oldJob.asked : !oldJob.asked || askedNow.includes(oldJob.asked) ? askedNow : oldJob.asked.includes(askedNow) ? oldJob.asked : `${oldJob.asked}\n${askedNow}`;
    return pdfsOpen(oldBytes, async (oldOpen) =>
      pdfsOpen(bytes, async (nowOpen) => {
        const sheets = jobSheets(a, bytes, nowOpen);
        const { version, loadSeq } = store();
        const carried = (await carryJob({
          job: oldJob,
          ...(was.fixes ? { fixes: was.fixes } : {}),
          old: { open: oldOpen, bytes: oldBytes, name: rawOld.name as string },
          now: { open: nowOpen, bytes, name: sheets.pdf.name, pdf: was.pdf, path: sheets.pdf.path ?? null },
          set: asked ? { asked } : {},
          withoutOwnPages: true,
        }))!;
        if (store().version !== version || store().loadSeq !== loadSeq) fail("The drawing changed meanwhile, so nothing was written. Try again.");
        if (carried.run.kind === "list") {
          const read = carried.run.job.pages ?? Array.from({ length: nowOpen.pages }, (_, i) => i + 1);
          sheets.counted([...new Set(read)].sort((p, q) => p - q), carried.run.job.colors?.length === 1 ? carried.run.job.colors[0].color : "all");
        }
        const corrections = carried.fixes
          ? strToU8(serializeDocument({ ...newDocument(), cutFixes: [carried.fixes] }))
          : carried.run.kind === "list" && was.corrections
            ? strToU8(serializeDocument(newDocument()))
            : null;
        const { told, sent, asks } = await handOver(carried.run, a, was, host, corrections);
        const { report } = carried;
        const count = (what: "changed" | "new" | "gone") => report.panels.filter((p) => p.what === what).length;
        return {
          status: `${n(report.same, "panel")} unchanged, ${n(count("changed"), "changed")}, ${n(count("new"), "new")}, ${n(count("gone"), "gone")}.`,
          same: report.same,
          changed: count("changed"),
          new: count("new"),
          gone: count("gone"),
          ...(report.retired.length ? { retired: short(report.retired, 30) } : {}),
          changes: short(report.lines.map((c) => brief(c)), 15),
          ...told,
          tellUser: `Say what changed (${n(report.same, "panel")} unchanged, ${n(count("changed"), "changed")}, ${n(count("new"), "new")}, ${n(count("gone"), "gone")})${report.retired.length ? `; that the retired panel numbers (${report.retired.slice(0, 20).join(", ")}) must not be cut any more` : ""}; ${ASK(asks)}that "What changed.txt" and "What changed marked.pdf" are in the folder; and that nobody has checked the updated job yet.`,
          next: `The job is now updated for the new PDF in folder ${JSON.stringify(told.folder)}. Don't rerun the old PDF. ${again(told.folder, carried.run.kind === "holes" ? "run_hole_job" : "run_cut_list_job")}`,
          ...sent,
        };
      }),
    );
  },
};
