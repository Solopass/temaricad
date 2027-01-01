// `tcad job sheets.pdf --out folder --color "OAK" --fold 1" --sheet 48x96in --asked "..."`: a whole panel job in one run (state/panelJob).
// The folder keeps the job: job.json has the rules as they were typed, and corrections.tcad what was corrected. So after an
// answer `tcad job folder` runs it again, and panels keep their numbers.
// The command line is not async, so `run` starts this file as a program of its own (see pdfPage.ts):
//   bun job.ts <JSON of JobAsk>
// The last line it prints is JSON: the answer, or { problem }.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { newDocument } from "../api/session";
import { fixesOf, isEmpty } from "../kernel/cutFixes";
import { lengthText } from "../kernel/readPanels";
import { parseDocument, serializeDocument } from "../io/nativeJson";
import { pdfPrint } from "../io/pdfStamp";
import { areaText } from "../state/cutList";
import { type AnswerTyped, approvalLines, changesMade, recordAnswer } from "../state/approval";
import { type Attach, DETAILS_FILE, detailPages } from "../state/approvalDetails";
import { carryJob } from "../state/carryJob";
import { toldSheets } from "../state/fullSheets";
import { totalOf } from "../state/openQuestions";
import { today } from "../state/savedJob";
import { recutJob, recutLines } from "../state/recut";
import { CUTS_FILE, DRAWING_FILE, FIXES_FILE, type HolesRun, isTrimJob, JOB_FILE, type JobFile, type ListRun, jobFileText, readJobFile, runJob } from "../state/jobFile";
import { SUMMARY_FILE, waitingIn, wordingOf } from "../state/panelJob";
import { MEASURE_FILE, resultWords, siteName } from "../state/siteSizes";
import { writeAtomic } from "./atomicWrite";
import { edgesTold } from "./cutList";
import { openHere } from "./openPdf";

export interface JobAsk {
  /** The PDF, or the folder of a job that ran before. */
  from: string;
  out?: string;
  set: Partial<Omit<JobFile, "last" | "answered" | "released">>;
  /** Numbers of questions of the last run that have their answer. */
  answered?: number[];
  /** Numbers of questions whether something is drawn twice: it is the same. */
  same?: number[];
  /** A new version of the PDF: the job goes on with it. */
  pdf?: string;
  /** Where the PDF of the job is now, when it isn't at its place any more. */
  oldPdf?: string;
  /** Panels to release for cutting: "P-1, P-7", "all" or "none". */
  release?: string;
  /** Full sheets of the last run that are cut now: "1, 2, 4 x 3". */
  alreadyCut?: string;
  /** What was measured on site, and which panels take up the difference: "S-3 = 40' 3 1/4\"" and "S-3 = right". */
  site?: { measured?: string; take?: string };
  /** What the one color of a job that ran before is called. */
  name?: string;
  /** Also the set to send out for approval, with what job.json says under "approval". */
  approvalSet?: boolean;
  /** General attachment details for the set: composite, phenolic, both or none. */
  attach?: string;
  /** The user's own PDF of details for the set, or "none" to take it off, and which of its pages. */
  details?: string;
  detailPages?: number[];
  /** The approver's answer to a set, as the user gives it. */
  answer?: Omit<AnswerTyped, "date" | "file">;
  /** Changes of recorded answers that are made now, by their numbers. */
  changeMade?: number[];
  /** Whether panels wait for approval. */
  waitApproval?: boolean;
  /** The signed copy that came back with the answer. */
  signed?: string;
  /** Damaged panels to cut again, "P-7 x 2", and nothing else. */
  recut?: { panels: string; wall?: string; pieces?: string };
}
const [JOB, FIXES, DRAWING] = [JOB_FILE, FIXES_FILE, DRAWING_FILE];

/** Throws with what is wrong. */
export function jobCommand(ask: JobAsk): Record<string, unknown> {
  if (!existsSync(ask.from)) throw new Error(`There is no file or folder "${ask.from}".`);
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), JSON.stringify(ask)], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28, windowsHide: true });
  const last = r.stdout?.toString().trim().split("\n").at(-1);
  let answer: { problem?: string } & Record<string, unknown>;
  try {
    answer = JSON.parse(last || '{"problem":"The PDF could not be read."}');
  } catch {
    throw new Error("The PDF could not be read.");
  }
  if (answer.problem) throw new Error(answer.problem);
  return answer;
}

async function make(ask: JobAsk): Promise<Record<string, unknown>> {
  const again = statSync(ask.from).isDirectory();
  const folder = resolve(again ? ask.from : ask.out!);
  const at = join(folder, JOB);
  const old = existsSync(at) ? readJobFile(readFileSync(at, "utf8"), at) : null;
  if (isTrimJob(old)) throw new Error("This is an estimate of folded trim. It runs with tcad trim on its folder.");
  if (again && !old) throw new Error(`${ask.from} has no ${JOB}, so no job ran there. Start one with tcad job sheets.pdf --out folder.`);
  const was = again ? (ask.oldPdf ? resolve(ask.oldPdf) : isAbsolute(old!.pdf) ? old!.pdf : resolve(folder, old!.pdf)) : resolve(ask.from);
  if (!existsSync(was)) throw new Error(ask.pdf ? `The older PDF of this job is not at ${was} any more, and it takes both versions to see what changed. Say where it is with --old-pdf.` : `The PDF of this job is not at ${was} any more. Put its place in ${at}.`);
  if (ask.pdf && !existsSync(ask.pdf)) throw new Error(`There is no file "${ask.pdf}".`);
  const pdf = ask.pdf ? resolve(ask.pdf) : was;
  const bytes = new Uint8Array(readFileSync(pdf));
  // In the folder or beside it, so that both can move together.
  const near = relative(folder, pdf).replace(/\\/g, "/");
  const write = (name: string, data: Uint8Array | string) => {
    try {
      writeAtomic(join(folder, name), data);
    } catch (e) {
      throw new Error(`"${name}" could not be written, so this folder is only partly new: ${(e as Error).message}. Close the file if it is open in another program, and run the job again.`);
    }
  };
  const drawing = join(folder, FIXES);
  const oldBytes = ask.pdf ? new Uint8Array(readFileSync(was)) : bytes;
  if (ask.pdf && old?.last && pdfPrint(oldBytes) !== old.last.print) throw new Error(`${was} is not the PDF that this job was made from. If the new version was saved over it, find the older one, for example in the e-mail it came with, and say where it is with --old-pdf.`);
  let drawn: ReturnType<typeof parseDocument>["doc"] | undefined;
  if (existsSync(drawing)) {
    try {
      drawn = parseDocument(readFileSync(drawing, "utf8")).doc;
    } catch (e) {
      throw new Error(`${drawing} can't be read: ${(e as Error).message}.`);
    }
  }
  const fixes = drawn && fixesOf(drawn.cutFixes, { bytes: oldBytes.length, print: pdfPrint(oldBytes) });
  if (ask.recut) {
    const kept = (name: string) => (existsSync(join(folder, name)) ? new Uint8Array(readFileSync(join(folder, name))) : undefined);
    const [cutting, tcad] = [kept(CUTS_FILE), kept(DRAWING)];
    const drawings = Object.fromEntries(Object.keys(old!.last?.drawings ?? {}).flatMap((name) => { const b = kept(basename(name)); return b ? [[name, b]] : []; }));
    const r = (await recutJob({ drawings, open: await openHere(pdf), bytes, name: basename(pdf), path: pdf, job: old!, ...(fixes ? { fixes } : {}), ...ask.recut, ...(cutting ? { cutting } : {}), ...(tcad ? { drawing: tcad } : {}), date: today() }))!;
    for (const f of r.files) write(join(r.name, f.name), f.data);
    write(JOB, jobFileText(r.job));
    return { folder: join(folder, r.name), first: SUMMARY_FILE, recut: r.no, panels: r.panels.map(({ width, height, ...p }) => ({ ...p, cut: `${lengthText(width, r.units)} x ${lengthText(height, r.units)}` })), from: r.from, ...(r.rest.length ? { onNoPiece: r.rest, ...(r.sheets ? { newFullSheets: r.sheets } : {}) } : {}), notes: recutLines(r), files: r.files.map((f) => f.name), job: "The job itself did not change: same numbers, counts and sheets to buy." };
  }
  if (ask.name && old?.colors?.length !== 1) throw new Error("--name is for a job with one color. For several, write it at the color in job.json.");
  const typed = ask.name ? { ...ask.set, colors: [{ ...old!.colors![0], name: ask.name }] } : ask.set;
  let approval = typed.approval ?? old?.approval;
  if (ask.approvalSet && !approval?.info && !approval?.sets) approval = { ...approval, info: {} };
  if (ask.waitApproval !== undefined) approval = { ...approval, needed: ask.waitApproval };
  if (ask.attach !== undefined || ask.details !== undefined || ask.detailPages !== undefined) {
    const info = { ...approval?.info };
    if (ask.attach === "none") delete info.attach;
    else if (ask.attach !== undefined) info.attach = ask.attach as Attach;
    if (ask.details === "none") delete info.own;
    else if (ask.details !== undefined) info.own = { name: basename(ask.details), ...(ask.detailPages ? { pages: ask.detailPages } : {}) };
    else if (ask.detailPages) {
      if (!info.own) throw new Error("--detail-pages goes with --details, the PDF of your own details.");
      info.own = { ...info.own, pages: ask.detailPages };
    }
    approval = { ...approval, info };
  }
  let details: { data: Uint8Array; pages: Awaited<ReturnType<typeof detailPages>> } | undefined;
  const mine = approval?.info?.own;
  if (mine) {
    const from = ask.details && ask.details !== "none" ? resolve(ask.details) : join(folder, DETAILS_FILE);
    if (!existsSync(from)) throw new Error(`The set is to have pages of "${mine.name}", and there is no ${from}. Give the PDF with --details, or take it off with --details none.`);
    const open = await openHere(from);
    details = { data: new Uint8Array(readFileSync(from)), pages: await detailPages(open, mine.pages) };
    open.close();
  }
  let signed: { name: string; data: Uint8Array } | undefined;
  if (ask.answer) {
    const ext = ask.signed && /\.(pdf|png|jpe?g)$/i.exec(ask.signed)?.[1].toLowerCase();
    if (ask.signed && (!ext || !existsSync(ask.signed) || !statSync(ask.signed).isFile())) throw new Error(`The signed copy has to be a PDF or a picture that is there. "${ask.signed}" is not.`);
    if (ext) signed = { name: `Signed approval ${(approval?.answers?.length ?? 0) + 1}.${ext}`, data: new Uint8Array(readFileSync(ask.signed!)) };
    approval = recordAnswer(approval, { ...ask.answer, date: today(), ...(signed ? { file: signed.name } : {}) });
  }
  if (ask.changeMade) approval = changesMade(approval, ask.changeMade);
  const given = { set: approval ? { ...typed, approval } : typed, ...(ask.answered ? { answered: ask.answered } : {}), ...(ask.same ? { same: ask.same } : {}), ...(ask.site ? { site: ask.site } : {}), ...(ask.alreadyCut === undefined ? {} : { alreadyCut: ask.alreadyCut }), ...(fixes ? { fixes } : {}), ...(details ? { details } : {}) };
  const called = /^(?:\.\.\/)?[^/:]+$/.test(near) ? near : pdf;
  const carried = ask.pdf ? (await carryJob({ ...given, job: old!, old: { open: await openHere(was), bytes: oldBytes, name: basename(was) }, now: { open: await openHere(pdf), bytes, name: basename(pdf), path: pdf, pdf: called } }))! : null;
  const run = carried?.run ?? (await runJob({ ...given, ...(ask.release === undefined ? {} : { release: ask.release }), open: await openHere(pdf), bytes, name: basename(pdf), path: pdf, pdf: called, old }))!;

  // Lists and cutting files of the older version may be out already, so they stay to compare with.
  let older: string | undefined;
  if (carried) {
    for (let k = 1; !older || existsSync(join(folder, older)); k++) older = `Older version${k > 1 ? ` ${k}` : ""}`;
    for (const f of [...(old!.last?.files ?? []), DRAWING, FIXES]) if (basename(f) === f && existsSync(join(folder, f))) write(join(older, f), readFileSync(join(folder, f)));
    write(join(older, JOB), jobFileText({ ...old!, pdf: was }));
  }

  // Someone may have moved holes in the drawing by hand. That work is not lost with a new run.
  const made = join(folder, DRAWING);
  let kept: string | undefined;
  if (run.drawing && existsSync(made) && old?.last?.drawing !== pdfPrint(new Uint8Array(readFileSync(made)))) {
    for (let k = 1; !kept || existsSync(join(folder, kept)); k++) kept = `Drawing changed by hand${k > 1 ? ` ${k}` : ""}.tcad`;
    write(kept, readFileSync(made));
  }
  // The same for the drawings of a job with several colors.
  const byHand: string[] = [];
  for (const [name, print] of Object.entries(old?.last?.drawings ?? {})) {
    const file = join(folder, basename(name));
    if (!existsSync(file) || print === pdfPrint(new Uint8Array(readFileSync(file)))) continue;
    if (!run.files.some((f) => f.name === name) && !run.stale.includes(name)) continue;
    const stem = name.replace(/\.tcad$/, " changed by hand");
    let to = `${stem}.tcad`;
    for (let k = 2; existsSync(join(folder, to)); k++) to = `${stem} ${k}.tcad`;
    write(to, readFileSync(file));
    byHand.push(`"${name}" is now "${to}"`);
  }
  for (const f of run.files) write(f.name, f.data);
  if (signed) write(signed.name, signed.data);
  if (run.drawing) write(DRAWING, run.drawing);
  const own = run.kind === "list" ? run.fixes : undefined;
  if (own) write(FIXES, serializeDocument({ ...(drawn ?? newDocument()), cutFixes: [...(drawn?.cutFixes ?? []).filter((f) => f !== fixes), ...(isEmpty(own) ? [] : [own])] }));
  else if (run.kind === "list" && !existsSync(drawing)) write(FIXES, serializeDocument(newDocument()));
  else if (carried && drawn) write(FIXES, serializeDocument({ ...drawn, cutFixes: [...(drawn.cutFixes ?? []).filter((f) => f !== fixes), ...(carried.fixes ? [carried.fixes] : [])] }));
  for (const f of run.stale) rmSync(join(folder, f), { force: true });
  write(JOB, jobFileText(run.job));
  const common = {
    look: run.done.items.filter((q) => !q.ask).map((q) => `${q.no}. ${wordingOf(q)}`),
    ...(run.changes ? { changes: run.changes } : {}),
    files: [...run.files.map((f) => f.name), ...(run.drawing ? [DRAWING] : []), ...(run.kind === "list" ? [FIXES] : []), JOB],
    ...(run.stale.length ? { removed: run.stale } : {}),
    ...(older ? { older: `The files of the older version are in "${older}".` } : {}),
    ...(kept || byHand.length ? { kept: [...(kept ? [`The drawing was changed by hand since the last run. That one is now "${kept}".`] : []), ...(byHand.length ? [`Drawings that were changed by hand are kept: ${byHand.join(", ")}.`] : [])].join(" ") } : {}),
  };
  const same = `"tcad job ${relative(process.cwd(), folder) || "."}"`;
  return run.kind === "list" ? listAnswer(run, folder, pdf, common, same) : holesAnswer(run, folder, common, same);
}
function listAnswer({ done, cuts }: ListRun, folder: string, pdf: string, { look, ...common }: Record<string, unknown>, again: string): Record<string, unknown> {
  const { units } = done.lists[0].list;
  const say = (mm: number) => lengthText(mm, units);
  return {
    folder,
    first: SUMMARY_FILE,
    colors: done.lists.map(({ name, list, stock, open }) => ({ color: name, panels: list.count, sizes: list.sizes.length, face: areaText(list.face, units), unsure: list.sizes.reduce((s, q) => s + q.unsure, 0), number1: list.sizes.filter((s) => s.id.endsWith("-1")).map((s) => `${s.id}: ${say(s.width)} x ${say(s.height)}`)[0] ?? null, ...(stock ? { fullSheets: stock.sheets } : {}), edges: edgesTold(list), ...(({ open, waiting, released }) => ({ noOpenQuestion: open, waiting, released }))(totalOf(open.sizes)) })),
    holds: waitingIn(done),
    ...(done.approval && (done.approval.record.needed || done.approval.record.answers) ? { approval: approvalLines(done.approval) } : {}),
    ...(done.site.results.length ? { onSite: done.site.results.map((r) => `${siteName(r.site.no)}: ${say(r.site.measured)}${r.span ? `, drawn ${say(r.site.instead ?? r.span.drawn)}` : ""}: ${resultWords(r, done.lists.map((l) => l.list), (k) => done.lists.flatMap((l) => l.numbers).find((q) => q.key === k)?.id ?? "a panel")}`) } : {}),
    ...(cuts ? { cutting: { files: cuts.files, panels: cuts.inFiles, ...(cuts.sheets ? { fullSheets: toldSheets(cuts.sheets) } : {}), ...(cuts.left.length ? { left: cuts.left } : {}), check: cuts.check } } : {}),
    questions: done.message,
    look,
    ...(done.others.length ? { notInJob: done.others } : {}),
    ...common,
    next: `After an answer: correct panels with cutlist.set, cutlist.omit, cutlist.keep or cutlist.add on "${join(folder, FIXES)}" --pdf "${pdf}", or give a rule here, and run ${again} again. --answered 2,3 takes those numbers off the list and frees the panels they held. --same 2 answers a question whether something is drawn twice with yes: it then counts once. Panels keep their numbers. --measured "S-3 = 40' 3 1/4\\"" gives a length measured on site, by its number in "${MEASURE_FILE}", and --take "S-3 = right" says which panels take up the difference: a person decides that. --release "P-1, P-7" notes that you release them for cutting: only you decide that.`,
  };
}
function holesAnswer({ done }: HolesRun, folder: string, common: Record<string, unknown>, again: string): Record<string, unknown> {
  return {
    folder,
    first: SUMMARY_FILE,
    ...(({ open, waiting }) => ({ noOpenQuestion: open, waiting }))(totalOf(done.open)),
    holes: done.panels.reduce((k, p) => k + p.holes, 0),
    panels: done.panels,
    ...(done.approval && (done.approval.record.needed || done.approval.record.answers) ? { approval: approvalLines(done.approval, true) } : {}),
    ...(done.result.bare.length ? { withoutHoles: done.result.bare } : {}),
    questions: done.message,
    ...common,
    next: `After an answer give the rule here and run ${again} again: --edges "bottom=3; M-12: top=2" (inches), --leave "M-14", --from "M-7,M-8", --spacing, --thickness, --hole-size "black=5/16, blue=7/32". --answered 2,3 takes those questions off the list; --same 2 says that what question 2 asks about is one panel drawn twice.`,
  };
}
export const jobFolderOf = (pdf: string) => join(dirname(pdf), `${basename(pdf).replace(/\.pdf$/i, "")} job`);

if (import.meta.main) {
  let out: Record<string, unknown>;
  try {
    out = await make(JSON.parse(process.argv[2]) as JobAsk);
  } catch (e) {
    out = { problem: (e as Error).message };
  }
  process.stdout.write(`\n${JSON.stringify(out)}\n`, () => process.exit(0));
}
