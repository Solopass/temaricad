// The tools that run a whole job write a folder: job.json with the rules, and every file of the last run. It is the same
// folder that `tcad job` makes, so either can go on with a job of the other. The app does the work; the disk is only touched here.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { type AgentDirs, dirOf, fileStamp, readAgentFile, resolveInAgentDir, retireAgentFile, writeAgentFile } from "./files";
import { type Hub, ToolCallError } from "./hub";

const JOB = "job.json";
/** What a job writes. Only here: the model itself can't name a .json or .txt. */
const KINDS = ["json", "txt", "tcad", "xlsx", "pdf", "zip"];

interface JobAnswer {
  __files: { name: string; base64: string }[];
  /** Files of the last run that this one doesn't have. */
  __gone?: string[];
  /** The drawing that is open in the app now, one of the files. */
  __open?: { name: string; token: string };
  [key: string]: unknown;
}

const tidy = (s: string) => s.replace(/[<>:"|?*\\/\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
/** One folder for each PDF, color and kind of job, so that no two jobs mix. */
function folderFor(name: string, args: Record<string, unknown>): string {
  if (name === "run_trim_job") return `${tidy(typeof args.name === "string" ? args.name : "") || "Folded trim"} job`;
  const pdf = tidy(basename(String(args.path)).replace(/\.pdf$/i, "")).replace(/^\.+/, "") || "PDF";
  return name === "run_hole_job" ? `${pdf} holes${args.page === undefined ? "" : ` page ${tidy(String(args.page))}`}` : `${pdf} ${tidy(typeof args.color === "string" ? args.color : "")} job`.replace(/\s+/g, " ");
}

/** The PDF that a saved job is about: `given`, or as job.json names it. */
function pdfOfJob(dirs: AgentDirs, folder: string, job: string, given: unknown, key: string, called: string): { name: string; bytes: Uint8Array } {
  let parsed: { pdf?: unknown };
  try {
    parsed = JSON.parse(readFileSync(job, "utf-8")) as { pdf?: unknown };
  } catch {
    throw new ToolCallError(`The saved job in "${folder}" (${JOB}) can't be read.`);
  }
  const said = typeof given === "string" && given.trim() ? given.trim() : undefined;
  const want = said ?? (typeof parsed.pdf === "string" ? parsed.pdf : undefined);
  if (!want) throw new ToolCallError(`The saved job in "${folder}" does not name its ${called}. Give ${key}.`);
  if (said) return readAgentFile(dirOf(dirs, said), said, ["pdf"]);
  const rel = relative(dirs.dir, resolve(dirname(job), want)).replace(/\\/g, "/");
  if (!rel || rel === ".." || rel.startsWith("../") || rel.includes(":")) throw new ToolCallError(`The ${called} "${want}" is outside the agent folder. Give ${key}.`);
  return readAgentFile(dirs.dir, rel, ["pdf"]);
}

/** The drawings of a job with several colors, by name. */
const drawingsIn = (there: string[], read: (file: string) => string | undefined) => Object.fromEntries(there.filter((f) => /^Drawing - .*\.tcad$/.test(f) && !/ changed by hand(?: \d+)?\.tcad$/.test(f)).map((f) => [f, read(f)]));

/** Damaged panels of a saved job. Its files go into a folder of their own inside that of the job, where nothing else changes but the note in job.json. */
async function runRecut(hub: Pick<Hub, "call">, dirs: AgentDirs, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (typeof args.folder !== "string" || !args.folder.trim()) throw new ToolCallError("'folder' must be the name of the saved job folder");
  const folder = args.folder.trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  const job = resolveInAgentDir(dirs.dir, `${folder}/${JOB}`, KINDS);
  if (!existsSync(job)) throw new ToolCallError(`The folder "${folder}" has no saved job (${JOB}).`);
  const pdf = pdfOfJob(dirs, folder, job, args.path, "path", "PDF");
  const old = (file: string) => { const at = resolveInAgentDir(dirs.dir, `${folder}/${file}`, KINDS); return existsSync(at) ? readFileSync(at).toString("base64") : undefined; };
  const r = (await hub.call("recut_panels", { ...args, folder, path: pdf.name, _file: { base64: Buffer.from(pdf.bytes).toString("base64") }, _job: { pdf: pdf.name, job: old(JOB), corrections: old("corrections.tcad"), drawing: old("Drawing.tcad"), drawings: drawingsIn(existsSync(dirname(job)) ? readdirSync(dirname(job)) : [], old), cutting: old("Cutting files.zip") } })) as unknown as JobAnswer & { __into?: string };
  const { __files: files, __into: into, ...told } = r ?? {};
  if (!files?.length || !into) throw new ToolCallError("The app sent no files");
  if ([into, ...files.map((f) => f.name)].some((f) => f !== basename(f))) throw new ToolCallError("The app sent a file with a wrong name");
  try {
    // job.json comes last: only then is the recut noted.
    for (const f of [...files].sort((a, b) => +(a.name === JOB) - +(b.name === JOB))) writeAgentFile(dirs.dir, f.name === JOB ? `${folder}/${JOB}` : `${folder}/${into}/${f.name}`, new Uint8Array(Buffer.from(f.base64, "base64")), [...KINDS, "dxf"]);
  } catch (e) {
    throw new ToolCallError(`Not all files of the recut could be written: ${(e as Error).message}. Tell the user to close its files in other programs, then try again.`);
  }
  return { ...told, folderOnDisk: resolve(dirname(job), into) };
}

export async function runJobTool(hub: Pick<Hub, "call">, dirs: AgentDirs, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (name === "recut_panels") return runRecut(hub, dirs, args);
  // A trim estimate needs no PDF. One that is given goes into its folder, so that the job opens whole.
  const bare = name === "run_trim_job" && args.path === undefined;
  const from = args.path === undefined ? dirs.dir : dirOf(dirs, args.path);
  const pdf = bare ? undefined : readAgentFile(from, args.path, ["pdf"]);
  const full = pdf ? resolveInAgentDir(from, args.path) : "";
  if (name === "carry_job" && (typeof args.folder !== "string" || !args.folder.trim())) throw new ToolCallError("'folder' must be the name of the saved job folder");
  if (args.folder !== undefined && (typeof args.folder !== "string" || !args.folder.trim())) throw new ToolCallError("'folder' must be the name of a folder in the agent folder");
  const folder = (typeof args.folder === "string" ? args.folder.trim().replace(/[\\/]+$/, "") : folderFor(name, args)).replace(/\\/g, "/");
  const job = resolveInAgentDir(dirs.dir, `${folder}/${JOB}`, KINDS);
  const place = dirname(job);
  const there = existsSync(place) ? readdirSync(place) : [];
  if (name === "carry_job" && !there.includes(JOB)) throw new ToolCallError(`The folder "${folder}" has no saved job (${JOB}).`);
  if (there.length && !there.includes(JOB)) throw new ToolCallError(`The folder "${folder}" has other files in it. Give folder a name that is not used yet.`);
  // How `tcad job` names the PDF: in the folder or beside it, so that both can move together.
  const near = pdf ? relative(place, full).replace(/\\/g, "/") : "";
  const old = (file: string) => (there.includes(file) ? readFileSync(resolveInAgentDir(dirs.dir, `${folder}/${file}`, KINDS)).toString("base64") : undefined);
  let oldPdf: { name: string; base64: string } | undefined;
  if (name === "carry_job") {
    const oldFile = pdfOfJob(dirs, folder, job, args.oldPath, "oldPath", "old PDF");
    oldPdf = { name: oldFile.name, base64: Buffer.from(oldFile.bytes).toString("base64") };
  }
  const r = (await hub.call(name, {
    ...args,
    folder,
    ...(pdf ? { path: pdf.name, _full: full, _file: { base64: Buffer.from(pdf.bytes).toString("base64") } } : {}),
    _job: {
      pdf: !pdf ? "" : /^(?:\.\.\/)?[^/:]+$/.test(near) ? near : full,
      there,
      job: old(JOB),
      corrections: old("corrections.tcad"),
      drawing: old("Drawing.tcad"),
      drawings: drawingsIn(there, old),
      ...(oldPdf ? { oldPdf } : {}),
    },
  })) as unknown as JobAnswer;
  if (!r?.__files?.length) throw new ToolCallError("The app sent no files");
  const { __files: files, __gone: gone, __open: open, ...told } = r;
  const at = (file: string) => {
    if (file !== basename(file)) throw new ToolCallError("The app sent a file with a wrong name");
    return `${folder}/${file}`;
  };
  try {
    // job.json comes last: until then the folder is that of the run before.
    for (const f of [...files].sort((a, b) => +(a.name === JOB) - +(b.name === JOB))) {
      const bytes = Buffer.from(f.base64, "base64");
      const now = resolveInAgentDir(dirs.dir, at(f.name), KINDS);
      if (existsSync(now)) {
        if (readFileSync(now).equals(bytes)) continue;
        // Somebody may have worked in it, so the version before is kept.
        if (f.name !== JOB) retireAgentFile(dirs.dir, at(f.name), "copy", KINDS);
      }
      writeAgentFile(dirs.dir, at(f.name), new Uint8Array(bytes), KINDS);
    }
    for (const g of gone ?? []) if (existsSync(resolveInAgentDir(dirs.dir, at(g), KINDS))) retireAgentFile(dirs.dir, at(g), "move", KINDS);
  } catch (e) {
    throw new ToolCallError(`Not all files of the job could be written, so the folder "${folder}" is only partly new: ${(e as Error).message}. Tell the user to close its files in other programs, then run the job again.`);
  }
  if (open) {
    const file = resolveInAgentDir(dirs.dir, at(open.name), KINDS);
    // The files are there either way; without this the drawing only shows unsaved changes.
    await hub.call("_mark_done", { token: open.token, stamp: fileStamp(file), name: at(open.name), full: file }).catch(() => {});
  }
  return { ...told, folderOnDisk: place };
}
