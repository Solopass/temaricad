// tcad: drive TemariCad drawings from a shell, with no app and no UI.
//
//   tcad new plan.tcad --units architectural
//   tcad draw.line plan.tcad --from 0,0 --to 20',0
//   tcad list plan.tcad --kind wall
//   tcad batch plan.tcad < steps.jsonl          (all-or-nothing)
//   tcad schema [command]     tcad help <command>
//
// Output is one JSON object on stdout (the registry envelope), logs go to
// stderr. Exit codes: 0 ok, 1 command error, 2 bad usage, 3 file error.
import { withCutList, withImport, withListedPanel, withOriginal, withPicture, withSheet } from "./pictureFile";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { writeAtomic } from "./atomicWrite";
import { compareCommand } from "./compare";
import { type CutAsk, cutListCommand } from "./cutList";
import { firstCheckCommand } from "./firstCheck";
import { recutArg } from "../state/recut";
import { HOLE_FLAGS, RULE_FLAGS, firstArg, holeRules, holeSizes, leftoversArg, rulesOf } from "../state/jobFile";
import { type JobAsk, jobCommand, jobFolderOf } from "./job";
import { trimCommand } from "./trim";
import type { UnitSystem } from "../kernel/types";
import { FileFormatError, parseDocument, serializeDocument } from "../io/nativeJson";
import { Session, newDocument } from "../api/session";
import { describeCommands, execute, getCommand, type Changed, type Envelope } from "../api/commands";
import "../api/commands/png"; // CLI only: needs the native rasteriser
import { checkRasterizer, pngWidth, rasterize } from "../api/rasterize";
import { readJournal, removeJournal, writeJournal } from "./journal";
import { foldsArg, hardwareArg, stockArg, wasteArg } from "../api/commands/cutList";
import { CommandError } from "../api/registry";
import { FOLD_KEYS, HARDWARE_KEYS, SECOND, SIDES } from "../kernel/cutFixes";
import type { PdfSource } from "../kernel/underlay";
import { KEEP_ORIGINAL, isOriginalOf } from "../state/ontoPdf";

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliIo {
  /** Text piped in on stdin (only read by `batch`). */
  stdin?: () => string;
}

const UNITS: UnitSystem[] = ["architectural", "engineering", "inches", "feet", "mm", "cm", "m"];
const RESERVED = new Set(["dry-run", "out", "args", "save-as", "format", "force", "help", "live", "bridge"]);
const BOOLEAN_RESERVED = new Set(["dry-run", "force", "help", "live"]);

export interface Parsed {
  positionals: string[];
  flags: Record<string, unknown>;
  reserved: Record<string, string | boolean>;
  /** Value-taking reserved flags (--args, --out, ...) that were given no value. */
  missing: string[];
  /** Boolean reserved flags given as `--flag=value` where value is not true or false. */
  invalid: string[];
}

/** Characters of a PDF that still fit in one message to the open window, and back with the drawing on it. */
const MAX_LIVE = 6_000_000;

const VALUE_RESERVED = new Set(["args", "out", "save-as", "bridge", "format"]);

export const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const camel = (k: string) => k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function value(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Names (camelCase) of the schema properties of the given JSON type in the command named by argv. */
function propsOfType(argv: string[], type: string): Set<string> {
  const dd = argv.indexOf("--");
  const head = dd >= 0 ? argv.slice(0, dd) : argv;
  // Skip value-taking flags (and their values) so `--format text draw.polyline ...` finds the command.
  let first: string | undefined;
  for (let i = 0; i < head.length; i++) {
    const t = head[i];
    if (!t.startsWith("--")) {
      first = t;
      break;
    }
    if (!t.includes("=") && (VALUE_RESERVED.has(t.slice(2)) || t === "--file") && i + 1 < head.length && !head[i + 1].startsWith("--")) i++;
  }
  const out = new Set<string>();
  if (!first) return out;
  if (first === "mcp") {
    if (type === "string") out.add("file");
    return out;
  }
  const props = (getCommand(resolveName(first))?.args as { properties?: Record<string, { type?: unknown }> } | undefined)?.properties;
  // Nullable properties (`type: ["string", "null"]`) count as their base type too.
  for (const [k, v] of Object.entries(props ?? {})) if (v?.type === type || (Array.isArray(v?.type) && v.type.includes(type))) out.add(k);
  return out;
}

const STRING_OR_LIST_FLAGS = new Set(["ids", "cutters", "boundaries", "attach", "tag", "tags"]);

export function parseArgv(
  argv: string[],
  boolFlags: ReadonlySet<string> = propsOfType(argv, "boolean"),
  strFlags: ReadonlySet<string> = propsOfType(argv, "string"),
  nullFlags: ReadonlySet<string> = propsOfType(argv, "null"),
): Parsed {
  const out: Parsed = { positionals: [], flags: {}, reserved: {}, missing: [], invalid: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--") {
      out.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!t.startsWith("--")) {
      out.positionals.push(t);
      continue;
    }
    let key = t.slice(2);
    let val: string | undefined;
    const eq = key.indexOf("=");
    if (eq >= 0) {
      val = key.slice(eq + 1);
      key = key.slice(0, eq);
    } else if (BOOLEAN_RESERVED.has(key)) {
      /* never takes a value without `=` */
    } else if (boolFlags.has(camel(key)) || boolFlags.has(key)) {
      // A boolean flag only takes an explicit true/false, never a following positional such as the file.
      if (argv[i + 1] === "true" || argv[i + 1] === "false") val = argv[++i];
    } else if (VALUE_RESERVED.has(key) || strFlags.has(camel(key)) || strFlags.has(key)) {
      // A string-valued flag takes the next token whatever it looks like, except the `--` separator.
      if (i + 1 < argv.length && argv[i + 1] !== "--") val = argv[++i];
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      val = argv[++i];
    }
    if (RESERVED.has(key)) {
      if (BOOLEAN_RESERVED.has(key) && val !== undefined) {
        if (val === "true" || val === "false") out.reserved[key] = val === "true";
        else out.invalid.push(`--${key}=${val}`);
        continue;
      }
      if (VALUE_RESERVED.has(key) && val === undefined) out.missing.push(key);
      out.reserved[key] = val ?? true;
    } else if (val === undefined && (strFlags.has(camel(key)) || strFlags.has(key))) out.missing.push(key);
    else if (val === undefined) out.flags[camel(key)] = true;
    // A string flag keeps its text as typed ("000000" stays a string); a literal `null` clears it where the schema allows null.
    else if (strFlags.has(camel(key)) || strFlags.has(key)) out.flags[camel(key)] = val === "null" && (nullFlags.has(camel(key)) || nullFlags.has(key)) ? null : val;
    else if (STRING_OR_LIST_FLAGS.has(camel(key))) {
      const v = value(val);
      const list = Array.isArray(v) && v.every((x) => typeof x === "string") ? v : val;
      // `tags` is an array in the schema, so a single `--tags wall` becomes ["wall"].
      out.flags[camel(key)] = camel(key) === "tags" && typeof list === "string" ? [list] : list;
    } else out.flags[camel(key)] = value(val);
  }
  return out;
}

export const emptyChange = (): Changed => ({ added: 0, removed: 0, replaced: 0 });

export function fail(command: string, code: string, message: string, exit: number, details?: unknown): CliResult {
  const env: Envelope = { ok: false, command, error: { code: code as never, message, ...(details === undefined ? {} : { details }) } };
  return { code: exit, stdout: JSON.stringify(env) + "\n", stderr: `${message}\n` };
}

export function render(env: Envelope, format: unknown, exit: number): CliResult {
  if (format === "text") {
    const lines = env.ok ? [`ok ${env.command}`, JSON.stringify(env.data, null, 2), `changed: +${env.changed.added} -${env.changed.removed} ~${env.changed.replaced}`] : [`error ${env.error.code}: ${env.error.message}`];
    return { code: exit, stdout: lines.join("\n") + "\n", stderr: "" };
  }
  return { code: exit, stdout: JSON.stringify(env) + "\n", stderr: env.ok ? "" : `${env.error.message}\n` };
}

/** Write via a temp file in the same folder so a crash never leaves a half-written drawing. */
const saveAtomic = (path: string, text: string) => writeAtomic(path, text);

function load(path: string): { session: Session; warnings: string[]; text: string } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new FileFormatError(`Cannot read ${path}: ${(e as Error).message}`);
  }
  const r = parseDocument(text);
  const session = new Session();
  session.load(r.doc);
  // Undo history from earlier runs (see journal.ts); ignored when the file changed since.
  const saved = readJournal(path, text);
  session.state = { ...session.state, undoStack: saved.undo, redoStack: saved.redo, savedTop: saved.undo.at(-1) ?? null };
  return { session, warnings: r.warnings, text };
}

const sum = (a: Changed, b: Changed): Changed => ({ added: a.added + b.added, removed: a.removed + b.removed, replaced: a.replaced + b.replaced });

/** Pull a large export payload out of the result and into --out, when given. */
function spill(env: Envelope, out: unknown): { env: Envelope; error?: CliResult } {
  if (!env.ok || typeof out !== "string") return { env };
  const d = env.data as { content?: string; base64?: string } | null;
  if (!d || (d.content === undefined && d.base64 === undefined)) return { env };
  try {
    if (d.content !== undefined) writeAtomic(out, d.content);
    else {
      const made = Buffer.from(d.base64!, "base64");
      if (env.command === "underlay.export" && existsSync(out) && isOriginalOf(readFileSync(out), made)) return { env, error: fail(env.command, "bad_args", KEEP_ORIGINAL, 2) };
      writeAtomic(out, made);
    }
  } catch (e) {
    return { env, error: fail(env.command, "file_format", `Cannot write ${out}: ${(e as Error).message}`, 3) };
  }
  const { content: _c, base64: _b, ...rest } = d;
  return { env: { ...env, data: { ...rest, file: out } } };
}

/** The `help` result for `tcad --help` (no command) or `tcad <cmd> --help`. */
function helpResult(cmd: string | undefined, format: unknown): CliResult {
  const env = (data: unknown): Envelope => ({ ok: true, command: "help", data, changed: emptyChange(), warnings: [], doc: { revision: 0 } });
  if (!cmd || cmd === "help" || cmd === "schema" || cmd === "new" || cmd === "compare" || cmd === "cutlist" || cmd === "firstcheck" || cmd === "job" || cmd === "trim" || cmd === "batch" || cmd === "mcp") return render(env({ commands: describeCommands().map((c) => ({ name: c.name, summary: c.summary })), special: ["new", "compare", "cutlist", "firstcheck", "job", "trim", "batch", "schema", "help"] }), format, 0);
  const c = describeCommands().find((x) => x.name === resolveName(cmd));
  if (!c) return fail("help", "unknown_command", `No command named "${cmd}".`, 2);
  return render(env(c), format, 0);
}

export function run(argv: string[], io: CliIo = {}): CliResult {
  const p = parseArgv(argv);
  const [name, ...rest] = p.positionals;
  const format = p.reserved.format;
  if (p.missing.length) return fail(name ?? "tcad", "bad_args", `--${p.missing[0]} needs a value.`, 2);
  if (p.invalid.length) return fail(name ?? "tcad", "bad_args", `${p.invalid[0]}: boolean flags take true or false.`, 2);
  if (p.reserved.help === true) return helpResult(name, format);
  if (!name) return fail("tcad", "bad_args", "Usage: tcad <command> <file.tcad> [--arg value ...]. Try `tcad schema`.", 2);

  // Self-description.
  if (name === "schema") {
    const all = describeCommands();
    const one = rest[0] ? all.filter((c) => c.name === resolveName(rest[0])) : all;
    if (!one.length) return fail("schema", "unknown_command", `No command named "${rest[0]}".`, 2);
    return render({ ok: true, command: "schema", data: { commands: one }, changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
  }
  if (name === "help") {
    if (!rest[0]) return render({ ok: true, command: "help", data: { commands: describeCommands().map((c) => ({ name: c.name, summary: c.summary })), special: ["new", "compare", "cutlist", "firstcheck", "job", "trim", "batch", "schema", "help"] }, changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
    const c = describeCommands().find((x) => x.name === resolveName(rest[0]));
    if (!c) return fail("help", "unknown_command", `No command named "${rest[0]}".`, 2);
    return render({ ok: true, command: "help", data: c, changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
  }

  const file = rest[0];
  if (!file) return fail(name, "bad_args", `Usage: tcad ${name} <file.tcad> [options]`, 2);

  if (name === "compare") {
    const now = rest[1];
    if (!now || rest.length > 2) return fail("compare", "bad_args", "Usage: tcad compare <old> <new> [--page 2 --old-page 2] [--scale 48] [--units mm] [--out marked.pdf]", 2);
    const unknown = Object.keys(p.flags).find((k) => !["page", "oldPage", "scale", "units"].includes(k));
    if (unknown) return fail("compare", "bad_args", `Unknown flag --${unknown} for compare. Accepted: --page, --old-page, --scale, --units, --out.`, 2);
    for (const k of ["page", "oldPage", "scale"]) if (p.flags[k] !== undefined && !(typeof p.flags[k] === "number" && (p.flags[k] as number) > 0)) return fail("compare", "bad_args", `"${k}" must be a number above 0.`, 2);
    if (p.flags.units !== undefined && !UNITS.includes(p.flags.units as UnitSystem)) return fail("compare", "bad_args", `"units" must be one of ${UNITS.join(", ")}.`, 2);
    const out = typeof p.reserved.out === "string" ? p.reserved.out : undefined;
    if (out && [file, now].some((f) => resolve(f) === resolve(out))) return fail("compare", "bad_args", "--out would overwrite one of the two versions. Choose another name.", 2);
    try {
      return render({ ok: true, command: "compare", data: compareCommand({ ...(p.flags as object), old: file, now, ...(out ? { out } : {}) }), changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
    } catch (e) {
      return fail("compare", "file_format", (e as Error).message, 3);
    }
  }

  if (name === "firstcheck") {
    const bad = (why: string) => fail("firstcheck", "bad_args", why, 2);
    if (rest.length > 1) return bad('Usage: tcad firstcheck <sheets.pdf> [--asked "what the job giver wrote"] [--pages 2,4] [--usual] [--out checked.pdf]');
    const unknown = Object.keys(p.flags).find((k) => !["asked", "pages", "usual"].includes(k));
    if (unknown) return bad(`Unknown flag --${unknown} for firstcheck. Accepted: --asked, --pages, --usual, --out.`);
    const { asked, usual } = p.flags;
    if (asked === true || asked === "") return bad('"asked" needs the words of the instructions.');
    if (usual !== undefined && typeof usual !== "boolean") return bad('"usual" takes no value.');
    const given = p.flags.pages;
    const pages = given === undefined ? undefined : (Array.isArray(given) ? given : String(given).split(/[\s,]+/)).filter((v) => v !== "").map(Number);
    if (pages && (!pages.length || pages.some((k) => !Number.isInteger(k) || k < 1))) return bad('"pages" must be page numbers, like 2,4.');
    const out = typeof p.reserved.out === "string" ? p.reserved.out : undefined;
    if (out && !/\.pdf$/i.test(out)) return bad("--out must end in .pdf.");
    if (out && resolve(out) === resolve(file)) return bad("--out would overwrite the PDF. Choose another name.");
    try {
      return render({ ok: true, command: "firstcheck", data: firstCheckCommand({ pdf: file, ...(asked === undefined ? {} : { asked: String(asked) }), ...(pages ? { pages } : {}), ...(usual ? { usual } : {}), ...(out ? { out } : {}) }), changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
    } catch (e) {
      return fail("firstcheck", "file_format", (e as Error).message, 3);
    }
  }

  if (name === "trim") {
    if (rest.length > 1 || Object.keys(p.flags).length || p.reserved.out !== undefined) return fail("trim", "bad_args", "Usage: tcad trim <folder or job.json>. It writes the files of the estimate beside job.json. Everything else stands in job.json.", 2);
    try {
      return render({ ok: true, command: "trim", data: trimCommand(file), changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
    } catch (e) {
      return fail("trim", "file_format", (e as Error).message, 3);
    }
  }

  if (name === "job") {
    const bad = (why: string) => fail("job", "bad_args", why, 2);
    const usage = 'tcad job <sheets.pdf> [--out folder] [--asked "what the job giver wrote"] [--color "OAK;SLATE"] [--name "Oak"] [--pages 2,4] [--skip B] [--keep D] [--scale 64] [--fold 1"] [--left|--right|--top|--bottom 1"] [--second 1/2"] [--bend 1/16"] [--waste 10] [--sheet 48x96in] [--gap 1/4"] [--margin 1/2" or "1/4in, top=1/2in"] [--turn] [--profile all|none|shared|"left,right"] [--profile-length 24ft] [--fasteners all] [--fastener-spacing 16"] [--fastener-end 2"] [--notches out] [--first "48x24"] [--prefix P-] [--cuts]. For holes: --holes "M-12 to M-20A" (or all) [--from "M-7,M-8"] [--leave M-14] [--edges "sides=2, top=2 1/2; M-12: bottom=3"] [--spacing 30] [--thickness 3/8] [--hole-size "black=5/16, blue=7/32"]. Then: tcad job <folder> [--answered 2,3] [--release "P-1, P-7" (or all, none)] [--measured "S-3 = 40\' 3 1/4\"; S-4 = 483 for 482 1/2" (or none)] [--take "S-3 = right; S-4 = P-12, P-14" (left, right, bottom, top, both, all, joints, ask)] [any of these to change it]. Pieces left over from earlier jobs, with --cuts: [--leftovers "30x60; 24x48 x 3" (or none)]. Full sheets that are cut by now, by their numbers, so that they are not laid out again: tcad job <folder> --already-cut "1, 2, 4 x 3". For damaged panels: tcad job <folder> --recut "P-7 x 2" [--wall "North"] [--pieces "30x60; 24x48"]. The PDF to send out for approval: [--approval-set], with company, job and so on under "approval": {"info": {...}} in job.json. How the panels attach goes into it only when the user says: [--attach composite|phenolic|both|none] for the general details, marked typical (which ones: "attachKinds" in info); [--details their.pdf] [--detail-pages 1,3] for pages of their own (--details none takes them off). [--wait-approval yes|no]: whether panels wait until approved. When the approver has answered, and only as the user tells it: tcad job <folder> --approval approved|changes|no --by "name" [--of-set 1] [--walls "North; South"] [--panels "P-1, P-2"] [--change "P-7, North: what is to change; P-2: the next one"] [--signed copy.pdf]. Later: --change-made 1,2. With a new version of the PDF: tcad job <folder> --pdf new.pdf [--old-pdf where the older one is]';
    if (rest.length > 1) return bad(`Usage: ${usage}`);
    const f = p.flags;
    const known = ["asked", "color", "name", "pages", "skip", "keep", "scale", "answered", "same", "release", "measured", "take", "leftovers", "alreadyCut", "cuts", "approvalSet", "attach", "details", "detailPages", "approval", "by", "ofSet", "walls", "panels", "change", "changeMade", "waitApproval", "signed", "pdf", "oldPdf", "recut", "wall", "pieces", ...RULE_FLAGS, ...HOLE_FLAGS];
    const unknown = Object.keys(f).find((k) => !known.includes(k));
    if (unknown) return bad(`Unknown flag --${unknown} for job. Usage: ${usage}`);
    if (!existsSync(file)) return fail("job", "file_format", `There is no file or folder "${file}".`, 3);
    const again = statSync(file).isDirectory();
    if (again && p.reserved.out !== undefined) return bad("A job stays in its folder, so --out is only for a new one.");
    if (!again && (f.pdf !== undefined || f.oldPdf !== undefined)) return bad("--pdf gives a job that ran before a new version of its PDF, so name the folder of the job first: tcad job <folder> --pdf new.pdf.");
    if (f.oldPdf !== undefined && f.pdf === undefined) return bad("--old-pdf goes with --pdf, the new version.");
    const parts = (v: unknown) => (Array.isArray(v) ? v : String(v).split(/[\s,]+/)).map(String).filter(Boolean);
    const whole = (v: unknown) => { const k = parts(v).map(Number); return k.length && k.every((q) => Number.isInteger(q) && q > 0) ? k : null; };
    for (const k of ["pages", "answered", "same"]) if (f[k] !== undefined && !whole(f[k])) return bad(`"${k}" must be numbers, like 2,4.`);
    for (const k of ["asked", "pdf", "oldPdf", "color", "name", "first", "prefix", "from", "leave", "edges", "spacing", "thickness", "holeSize", "release", "measured", "take", "leftovers", "alreadyCut", "recut", "wall", "pieces", "attach", "details", "detailPages"]) if (f[k] === true || f[k] === "") return bad(`"${k}" needs a value.`);
    if (f.scale !== undefined && !(typeof f.scale === "number" && f.scale > 0)) return bad('"scale" must be a number above 0.');
    const colors = f.color === undefined || /^\s*all\s*$/i.test(String(f.color)) ? [] : (Array.isArray(f.color) ? f.color.map(String) : String(f.color).split(";")).map((c) => c.trim()).filter(Boolean);
    if (f.attach !== undefined && !/^(composite|phenolic|both|none)$/i.test(String(f.attach))) return bad("--attach takes composite, phenolic, both or none.");
    if (f.detailPages !== undefined && !whole(f.detailPages)) return bad('"detail-pages" must be page numbers, like 1,3.');
    if (f.release !== undefined && !again) return bad("Panels are released from a job that ran before: tcad job <folder> --release \"P-1, P-7\".");
    if (["approval", "by", "ofSet", "walls", "panels", "change", "changeMade", "signed"].some((k) => f[k] !== undefined) && !again) return bad("An approver's answer goes into a job that ran before, with its set: tcad job <folder> --approval approved --by \"name\".");
    if (["by", "ofSet", "walls", "panels", "change", "signed"].some((k) => f[k] !== undefined) && f.approval === undefined) return bad("--by, --of-set, --walls, --change and --signed go with --approval, the answer.");
    for (const k of ["approval", "by", "walls", "panels", "change", "signed"]) if (f[k] === true || f[k] === "") return bad(`"${k}" needs a value.`);
    if (f.ofSet !== undefined && !(typeof f.ofSet === "number" && Number.isInteger(f.ofSet) && f.ofSet > 0)) return bad('"of-set" must be the number of a set.');
    if (f.changeMade !== undefined && !whole(f.changeMade)) return bad('"change-made" must be numbers of changes, like 1,2.');
    if (f.waitApproval !== undefined && !/^(yes|no)$/i.test(String(f.waitApproval))) return bad("--wait-approval takes yes or no.");
    // With --approval, --panels says which panels the answer is about.
    const split = (v: unknown, by: RegExp) => (Array.isArray(v) ? v.map(String) : String(v).split(by)).map((s) => s.trim()).filter(Boolean);
    const approvalAsk: Pick<JobAsk, "answer" | "changeMade" | "waitApproval" | "signed"> = {
      ...(f.changeMade === undefined ? {} : { changeMade: whole(f.changeMade)! }),
      ...(f.waitApproval === undefined ? {} : { waitApproval: /yes/i.test(String(f.waitApproval)) }),
      ...(f.signed === undefined ? {} : { signed: String(f.signed) }),
      ...(f.approval === undefined ? {} : { answer: { result: String(f.approval).toLowerCase() as "approved", by: String(f.by ?? ""), ...(f.ofSet === undefined ? {} : { set: f.ofSet as number }), ...(f.walls === undefined ? {} : { walls: split(f.walls, /;/) }), ...(f.panels === undefined ? {} : { panels: split(f.panels, /,/) }), ...(f.change === undefined ? {} : { changes: split(f.change, /;/).map((c) => { const m = /^([^:]+):(.+)$/s.exec(c); return m ? { touches: split(m[1], /,/), text: m[2].trim() } : { text: c }; }) }) } }),
    };
    if ((f.measured !== undefined || f.take !== undefined) && !again) return bad('Sizes measured on site go into a job that ran before, by the numbers it printed: tcad job <folder> --measured "S-3 = 40\' 3 1/4\"".');
    if (f.alreadyCut !== undefined && !again) return bad('Sheets are marked as cut in a job that ran before: tcad job <folder> --already-cut "1, 2".');
    if (f.recut === undefined && (f.wall !== undefined || f.pieces !== undefined)) return bad("--wall and --pieces go with --recut, the damaged panels.");
    if (f.recut !== undefined) {
      if (!again) return bad('Panels are cut again from a job that ran before: tcad job <folder> --recut "P-7 x 2".');
      const other = Object.keys(f).find((k) => !["recut", "wall", "pieces"].includes(k));
      if (other) return bad("A recut changes nothing in the job, so --recut only goes with --wall and --pieces. Run the job with the other flags first.");
      try {
        const text = (v: unknown) => (Array.isArray(v) ? v.join("; ") : String(v));
        recutArg(text(f.recut));
        if (f.pieces !== undefined) firstArg(text(f.pieces), "pieces");
        return render({ ok: true, command: "job", data: jobCommand({ from: file, set: {}, recut: { panels: text(f.recut), ...(f.wall === undefined ? {} : { wall: String(f.wall) }), ...(f.pieces === undefined ? {} : { pieces: text(f.pieces) }) } }), changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
      } catch (e) {
        return bad((e as Error).message);
      }
    }
    if (f.cuts !== undefined && typeof f.cuts !== "boolean") return bad('"cuts" takes no value.');
    const single = ["name", "skip", "keep", "scale"].find((k) => f[k] !== undefined);
    if (single && colors.length !== 1 && !(single === "name" && again && f.color === undefined && ["skip", "keep", "scale"].every((k) => f[k] === undefined))) return bad(`--${single} is for one color, so give that color with it. For several, write it at the color in job.json.`);
    try {
      const typed = Object.fromEntries(RULE_FLAGS.flatMap((k) => (f[k] === undefined ? [] : [[k, f[k]]])));
      // A new gap alone is for the sheet the job has already.
      // So is a second fold alone for edges that the job folds already.
      const later = again ? [...(typed.sheet === undefined ? ["gap", "margin", "turn"] : []), ...(["fold", ...SIDES].every((k) => typed[k] === undefined) ? ["second", ...SIDES.map((k) => SECOND[k])] : [])] : [];
      rulesOf({ ...typed, ...Object.fromEntries(later.map((k) => [k, undefined])) });
      const forHoles = Object.fromEntries(HOLE_FLAGS.flatMap((k) => (f[k] === undefined ? [] : [[k, f[k]]])));
      if (Object.keys(forHoles).length) {
        if (!again && f.holes === undefined) return bad('Say which panels get holes with --holes: "M-12 to M-20A", or all.');
        const nonHardware = Object.keys(typed).filter((k) => !(HARDWARE_KEYS as readonly string[]).includes(k));
        if (nonHardware.length || f.color !== undefined || f.cuts) return bad("Folds, sheets, waste and colors are for cut lists. Holes are a job of their own.");
        holeRules(forHoles);
        if (f.holeSize !== undefined) holeSizes(f.holeSize);
      }
      const listed = (v: unknown, by: string) => (Array.isArray(v) ? v.join(by) : String(v));
      const spare = f.leftovers === undefined ? undefined : /^\s*none\s*$/i.test(String(f.leftovers)) ? "" : listed(f.leftovers, "; ");
      if (spare) leftoversArg(spare);
      if (spare && !again && !f.cuts) return bad("Leftover pieces are cut from, so --leftovers needs --cuts.");
      const set: JobAsk["set"] = { ...(spare === undefined ? {} : { leftovers: spare || undefined }), ...typed, ...forHoles, ...(f.cuts === undefined ? {} : { cuts: f.cuts as boolean }), ...(f.asked === undefined ? {} : { asked: String(f.asked) }), ...(f.pages === undefined ? {} : { pages: whole(f.pages)! }), ...(f.color === undefined ? {} : { colors: colors.map((color) => ({ color, ...(f.name === undefined ? {} : { name: String(f.name) }), ...(f.scale ? { scale: f.scale as number } : {}), ...(f.skip === undefined ? {} : { skip: parts(f.skip) }), ...(f.keep === undefined ? {} : { keep: parts(f.keep) }) })) }) };
      const out = typeof p.reserved.out === "string" ? p.reserved.out : jobFolderOf(file);
      return render({ ok: true, command: "job", data: jobCommand({ from: file, ...(again ? {} : { out }), ...(f.pdf === undefined ? {} : { pdf: String(f.pdf) }), ...(f.oldPdf === undefined ? {} : { oldPdf: String(f.oldPdf) }), set, ...(f.answered === undefined ? {} : { answered: whole(f.answered)! }), ...(f.same === undefined ? {} : { same: whole(f.same)! }), ...(f.name !== undefined && f.color === undefined ? { name: String(f.name) } : {}), ...(f.release === undefined ? {} : { release: Array.isArray(f.release) ? f.release.join(", ") : String(f.release) }), ...(f.alreadyCut === undefined ? {} : { alreadyCut: listed(f.alreadyCut, ", ") }), ...(f.approvalSet || f.attach !== undefined || f.details !== undefined ? { approvalSet: true } : {}), ...(f.attach === undefined ? {} : { attach: String(f.attach).toLowerCase() }), ...(f.details === undefined ? {} : { details: String(f.details) }), ...(f.detailPages === undefined ? {} : { detailPages: whole(f.detailPages)! }), ...approvalAsk, ...(f.measured === undefined && f.take === undefined ? {} : { site: Object.fromEntries((["measured", "take"] as const).flatMap((k) => (f[k] === undefined ? [] : [[k, Array.isArray(f[k]) ? (f[k] as unknown[]).join("; ") : String(f[k])]]))) }) }), changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
    } catch (e) {
      return e instanceof CommandError ? bad(e.message) : fail("job", "file_format", (e as Error).message, 3);
    }
  }

  if (name === "cutlist") {
    const bad = (why: string) => fail("cutlist", "bad_args", why, 2);
    if (rest.length > 1) return bad('Usage: tcad cutlist <sheet.pdf> [--color "OAK"|all] [--pages 2,4] [--name "Oak planks"] [--scale 64] [--skip B,C] [--keep D] [--prefix P-] [--fold 1"] [--left|--right|--top|--bottom 1"] [--second 1/2"] [--waste 10] [--sheet 48x96in] [--gap 1/4"] [--margin 1/2"] [--turn] [--profile all|none|shared|"left,right"] [--profile-length 24ft] [--fasteners all] [--fastener-spacing 16"] [--fastener-end 2"] [--notches out] [--drawing corrections.tcad] [--pieces] [--out list.xlsx]');
    const known = ["pages", "color", "name", "scale", "skip", "keep", "prefix", "drawing", "pieces", ...FOLD_KEYS, "waste", "sheet", "gap", "margin", "turn", ...HARDWARE_KEYS];
    const unknown = Object.keys(p.flags).find((k) => !known.includes(k));
    if (unknown) return bad(`Unknown flag --${unknown} for cutlist. Accepted: ${known.map((k) => `--${k}`).join(", ")}, --out.`);
    const f = p.flags;
    const parts = (v: unknown) => (Array.isArray(v) ? v : String(v).split(/[\s,]+/)).map(String).filter(Boolean);
    const pages = f.pages === undefined ? undefined : parts(f.pages).map(Number);
    if (pages && (!pages.length || pages.some((k) => !Number.isInteger(k) || k < 1))) return bad('"pages" must be page numbers, like 2,4.');
    if (f.scale !== undefined && !(typeof f.scale === "number" && f.scale > 0)) return bad('"scale" must be a number above 0.');
    const out = typeof p.reserved.out === "string" ? p.reserved.out : undefined;
    if (out && !/\.xlsx$/i.test(out)) return bad("--out must end in .xlsx. The PDFs are written beside it.");
    if (out && f.color === undefined) return bad("Give --color too. Without --out and --color, cutlist says which colors there are.");
    const every = String(f.color ?? "").trim().toLowerCase() === "all";
    const single = every && (["name", "skip", "keep", "pieces"] as const).find((k) => f[k] !== undefined);
    if (single) return bad(`--${single} is for one color. Give that color instead of all.`);
    const marked = every ? out?.replace(/\.xlsx$/i, "") : out?.replace(/\.xlsx$/i, " marked up.pdf");
    if (marked && resolve(marked) === resolve(file)) return bad("--out would overwrite the PDF. Choose another name.");
    if (f.pieces !== undefined && f.pieces !== true && f.pieces !== false && f.pieces !== "unsure") return bad('"pieces" takes nothing, or unsure for only those that are not certain.');
    if (f.drawing !== undefined && !existsSync(String(f.drawing))) return bad(`There is no file "${f.drawing}".`);
    let extra: Pick<CutAsk, "fold" | "waste" | "stock" | "hardware">;
    try {
      const fold = foldsArg(f);
      const stock = stockArg(f);
      const hardware = hardwareArg(f);
      extra = { ...(fold ? { fold } : {}), ...(f.waste === undefined ? {} : { waste: wasteArg(f.waste) }), ...(stock ? { stock } : {}), ...(hardware ? { hardware } : {}) };
    } catch (e) {
      return bad((e as Error).message);
    }
    const ask: CutAsk = { pdf: file, ...extra, ...(f.drawing === undefined ? {} : { drawing: String(f.drawing) }), ...(f.pieces ? { pieces: f.pieces as true | "unsure" } : {}), ...(pages ? { pages } : {}), ...(f.scale ? { scale: f.scale as number } : {}), ...(f.skip === undefined ? {} : { skip: parts(f.skip) }), ...(f.keep === undefined ? {} : { keep: parts(f.keep) }), ...Object.fromEntries((["color", "name", "prefix"] as const).flatMap((k) => (f[k] === undefined ? [] : [[k, String(f[k])]]))), ...(out ? { out, marked } : {}) };
    try {
      return render({ ok: true, command: "cutlist", data: cutListCommand(ask), changed: emptyChange(), warnings: [], doc: { revision: 0 } }, format, 0);
    } catch (e) {
      return fail("cutlist", "file_format", (e as Error).message, 3);
    }
  }

  if (name === "new") {
    const unknown = Object.keys(p.flags).find((k) => k !== "units" && k !== "standard");
    if (unknown) return fail("new", "bad_args", `Unknown flag --${unknown} for new. Accepted: --units, --standard (plus --force).`, 2);
    if (p.reserved["save-as"] !== undefined) return fail("new", "bad_args", "--save-as is not valid for new.", 2);
    if (p.reserved.args !== undefined) return fail("new", "bad_args", "--args is not valid for new.", 2);
    const dry = p.reserved["dry-run"] === true;
    if (existsSync(file) && p.reserved.force !== true) return fail("new", "file_format", `${file} already exists. Use --force to replace it.`, 3);
    const session = new Session(newDocument());
    const set: Record<string, unknown> = {};
    for (const k of ["units", "standard"]) if (p.flags[k] !== undefined) set[k] = p.flags[k];
    if (Object.keys(set).length) {
      const r = execute(session, "doc.set", set);
      if (!r.ok) return render(r, format, 2);
    }
    if (!dry) {
      try {
        saveAtomic(file, serializeDocument(session.doc));
      } catch (e) {
        return fail("new", "file_format", `Cannot write ${file}: ${(e as Error).message}`, 3);
      }
      removeJournal(file);
    }
    return render({ ok: true, command: "new", data: { file, units: session.doc.units, standard: session.doc.standard }, changed: emptyChange(), warnings: [], doc: { revision: 0, ...(dry ? { dryRun: true } : {}) } }, format, 0);
  }

  // A read-only command writes nothing, so --save-as would report a file that was never written.
  if (p.reserved["save-as"] !== undefined && name !== "batch" && getCommand(resolveName(name))?.mutates === false) return fail(name, "bad_args", "--save-as is only valid for commands that modify the drawing.", 2);

  let session: Session;
  let warnings: string[];
  try {
    ({ session, warnings } = load(file));
  } catch (e) {
    if (e instanceof FileFormatError) return fail(name, "file_format", e.message, 3);
    throw e;
  }
  const loadedVersion = session.state.version;
  const dry = p.reserved["dry-run"] === true;

  let env: Envelope;
  if (name === "batch") {
    let lines: string[];
    try {
      lines = (io.stdin ? io.stdin() : readFileSync(0, "utf8")).split("\n").map((l) => l.trim()).filter(Boolean);
    } catch (e) {
      return fail("batch", "bad_args", `Cannot read stdin: ${(e as Error).message}`, 2);
    }
    const steps: { command: string; args: Record<string, unknown> }[] = [];
    for (const [i, line] of lines.entries()) {
      try {
        const o: unknown = JSON.parse(line);
        if (!isPlainObject(o) || typeof o.command !== "string") throw new Error('missing "command"');
        if (o.args !== undefined && !isPlainObject(o.args)) throw new Error('"args" must be an object');
        const command = resolveName(o.command);
        steps.push({ command, args: withPicture(command, (o.args as Record<string, unknown>) ?? {}) });
      } catch (e) {
        return fail("batch", "bad_args", `Line ${i + 1} is not a command: ${(e as Error).message}`, 2, { line: i + 1 });
      }
    }
    const results: Envelope[] = [];
    let changed = emptyChange();
    for (const [i, step] of steps.entries()) {
      if (step.command === "underlay.export" || step.command === "panels.read" || step.command === "pdf.import" || step.command === "cutlist.draw" || step.command === "draw.foldedPanel") {
        try {
          step.args = step.command === "cutlist.draw" ? withCutList(step.args, session, file) : step.command === "draw.foldedPanel" ? withListedPanel(step.args, session, file) : step.command === "panels.read" ? withSheet(step.args, session.doc.underlay, file) : step.command === "pdf.import" ? withImport(step.args, session.doc.underlay, file) : withOriginal(step.args, session.doc.underlay?.pdf, file);
        } catch (e) {
          return fail("batch", "bad_args", `Step ${i + 1}: ${(e as Error).message}`, 2);
        }
      }
      const r = execute(session, step.command, step.args);
      results.push(r);
      if (!r.ok) {
        const failed: Envelope = { ok: false, command: "batch", error: { code: "batch_failed", message: `Step ${i + 1} (${step.command}) failed: ${r.error.message.replace(/\.$/, "")}. Nothing was changed.`, details: { index: i, command: step.command, error: r.error, completed: i } } };
        return render(failed, format, 1);
      }
      changed = sum(changed, r.changed);
    }
    env = { ok: true, command: "batch", data: { results }, changed, warnings, doc: { revision: session.state.version } };
  } else {
    const cmdName = resolveName(name);
    const args: Record<string, unknown> = { ...p.flags };
    if (typeof p.reserved.args === "string") {
      try {
        const a: unknown = JSON.parse(p.reserved.args);
        if (!isPlainObject(a)) throw new Error("not an object");
        Object.assign(args, a);
      } catch {
        return fail(cmdName, "bad_args", "--args must be a JSON object.", 2);
      }
    }
    try {
      Object.assign(args, withPicture(cmdName, args));
      if (cmdName === "underlay.export") Object.assign(args, withOriginal(args, session.doc.underlay?.pdf, file));
      if (cmdName === "panels.read") Object.assign(args, withSheet(args, session.doc.underlay, file));
      if (cmdName === "pdf.import") Object.assign(args, withImport(args, session.doc.underlay, file));
      if (cmdName === "cutlist.draw" || cmdName === "draw.foldedPanel") {
        const made = { ...(cmdName === "cutlist.draw" ? withCutList : withListedPanel)(args, session, file) };
        for (const k of Object.keys(args)) delete args[k];
        Object.assign(args, made);
      }
    } catch (e) {
      return fail(cmdName, "bad_args", (e as Error).message, 2);
    }
    env = execute(session, cmdName, args);
    if (!env.ok) return render(env, format, env.error.code === "unknown_command" ? 2 : 1);
    env = { ...env, warnings: [...warnings, ...env.warnings] };
    const spilled = spill(env, p.reserved.out);
    if (spilled.error) return spilled.error;
    env = spilled.env;
  }

  const cmd = getCommand(name === "batch" ? "" : resolveName(name));
  const mayWrite = name === "batch" || cmd?.mutates === true;
  let target = file;
  if (typeof p.reserved["save-as"] === "string") target = p.reserved["save-as"];
  if (env.ok && mayWrite && !dry && (session.state.version !== loadedVersion || target !== file)) {
    const text = serializeDocument(session.doc);
    try {
      saveAtomic(target, text);
    } catch (e) {
      return fail(env.command, "file_format", `Cannot write ${target}: ${(e as Error).message}`, 3);
    }
    if (target === file) writeJournal(file, text, session.state.undoStack, session.state.redoStack);
    else removeJournal(target);
  }
  if (env.ok) env = { ...env, doc: { revision: session.state.version, path: target, ...(dry ? { dryRun: true } : {}) } };
  return render(env, format, 0);
}

/** `line` means `draw.line` when no command has that exact name. */
export function resolveName(n: string): string {
  if (getCommand(n)) return n;
  return getCommand(`draw.${n}`) ? `draw.${n}` : n;
}

/** `tcad <command> --live [--args JSON] [--flag value ...]`, or `tcad batch --live` with JSON Lines on stdin. */
/** Live PNG options, checked before anything is sent to the app: the SVG request and the rasteriser for its reply. */
function livePng(args: Record<string, unknown>, allowAs: boolean) {
  // `as` selects PNG output for render only; export.png has no such argument, as in file mode.
  if (!allowAs && args.as !== undefined) throw new CommandError("bad_args", 'Unknown argument "as".', { argument: "as" });
  const { width, background, as: _as, ...svgArgs } = args;
  const w = pngWidth(width);
  if (background !== undefined && typeof background !== "string") throw new CommandError("bad_args", '"background" must be a string.', { argument: "background" });
  const bg = background ?? "#ffffff";
  // Fail before the app runs anything: in a batch, earlier steps would already be committed in the live drawing.
  checkRasterizer(bg);
  return { svgArgs: { ...svgArgs, background: "none" }, raster: (svg: string) => rasterize(svg, w, bg) };
}

export async function runLive(argv: string[], io: CliIo & { cwd?: string } = {}): Promise<CliResult> {
  const { findBridge, bridgeExec, BridgeError } = await import("./live");
  const p = parseArgv(argv);
  const [name, ...rest] = p.positionals;
  const format = p.reserved.format;
  if (p.missing.length) return fail(name ?? "tcad", "bad_args", `--${p.missing[0]} needs a value.`, 2);
  if (p.invalid.length) return fail(name ?? "tcad", "bad_args", `${p.invalid[0]}: boolean flags take true or false.`, 2);
  if (p.reserved.help === true) return helpResult(name, format);
  if (!name) return fail("tcad", "bad_args", "Usage: tcad <command> --live [options]", 2);
  if (p.reserved["dry-run"] === true) return fail(name, "bad_args", "--dry-run is not supported with --live.", 2);
  if (p.reserved["save-as"] !== undefined) return fail(name, "bad_args", "--save-as is not supported with --live (the app owns the drawing).", 2);
  let info;
  try {
    info = findBridge(io.cwd ?? process.cwd(), typeof p.reserved.bridge === "string" ? p.reserved.bridge : undefined);
  } catch (e) {
    return fail(name, "no_app", (e as Error).message, 3);
  }
  try {
    let env: Envelope;
    if (name === "batch") {
      let lines: string[];
      try {
        lines = (io.stdin ? io.stdin() : readFileSync(0, "utf8")).split("\n").map((l) => l.trim()).filter(Boolean);
      } catch (e) {
        return fail("batch", "bad_args", `Cannot read stdin: ${(e as Error).message}`, 2);
      }
      const batch: { command: string; args: Record<string, unknown> }[] = [];
      for (const [i, line] of lines.entries()) {
        try {
          const o: unknown = JSON.parse(line);
          if (!isPlainObject(o) || typeof o.command !== "string") throw new Error('missing "command"');
          if (o.args !== undefined && !isPlainObject(o.args)) throw new Error('"args" must be an object');
          const command = resolveName(o.command);
          batch.push({ command, args: withPicture(command, (o.args as Record<string, unknown>) ?? {}, io.cwd) });
        } catch (e) {
          return fail("batch", "bad_args", `Line ${i + 1} is not a command: ${(e as Error).message}`, 2, { line: i + 1 });
        }
      }
      // The app window has no PNG command: send those steps as SVG and rasterise the results here.
      const rasters = new Map<number, { cmd: string; raster: (svg: string) => unknown }>();
      try {
        for (const [i, step] of batch.entries()) {
          if (step.command !== "export.png" && !(step.command === "render" && step.args.as === "png")) continue;
          const png = livePng(step.args, step.command === "render");
          rasters.set(i, { cmd: step.command, raster: png.raster });
          batch[i] = { command: "export.svg", args: png.svgArgs };
        }
      } catch (e) {
        if (!(e instanceof CommandError)) throw e;
        return fail("batch", e.code, e.message, 2, e.details);
      }
      env = await bridgeExec(info, { batch });
      if (env.ok && rasters.size) {
        const results = (env.data as { results: Envelope[] }).results;
        // Entity counts miss layer/symbol/property edits: also count any mutating step that moved the
        // revision. The window reports the revision before the batch; an older window does not, and
        // then the first step counts if it mutates.
        const start = (env.data as { startRevision?: unknown }).startRevision;
        let lastRev: number | undefined = typeof start === "number" ? start : undefined;
        let mutated = false;
        for (const [idx, r] of results.entries()) {
          if (!r.ok) continue;
          if (!rasters.has(idx) && getCommand(batch[idx].command)?.mutates === true && (lastRev === undefined || r.doc.revision !== lastRev)) mutated = true;
          lastRev = r.doc.revision;
        }
        let rasterFailed = -1;
        for (const [i, r] of rasters) {
          const res = results[i];
          if (res?.ok) {
            try {
              results[i] = { ...res, command: r.cmd, data: r.raster((res.data as { content: string }).content) } as Envelope;
            } catch (e) {
              if (!(e instanceof CommandError)) throw e;
              results[i] = { ok: false, command: r.cmd, error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } };
              if (rasterFailed < 0) rasterFailed = i;
            }
          } else if (res) results[i] = { ...res, command: r.cmd } as Envelope;
        }
        // A step whose PNG could not be made is a failed batch, not an ok one with a buried failure.
        if (rasterFailed >= 0) {
          const bad = results[rasterFailed] as Extract<Envelope, { ok: false }>;
          // The app already ran (and kept) the whole batch; only the local PNG step failed, so say so instead of implying a rollback.
          const c = env.changed;
          const committed = c.added + c.removed + c.replaced > 0 || mutated;
          const note = committed ? " The batch's drawing changes were already applied in the live app (undo there to take them back)." : "";
          env = { ok: false, command: "batch", error: { code: "batch_failed", message: `Step ${rasterFailed + 1} (${bad.command}) failed: ${bad.error.message.replace(/\.$/, "")}.${note}`, details: { index: rasterFailed, command: bad.command, error: bad.error, results, committed } } };
        }
      }
    } else {
      if (rest.length) return fail(name, "bad_args", `Unexpected argument "${rest[0]}". Flags look like --name value; in live mode there is no file.`, 2);
      const args: Record<string, unknown> = { ...p.flags };
      if (typeof p.reserved.args === "string") {
        try {
          const a: unknown = JSON.parse(p.reserved.args);
          if (!isPlainObject(a)) throw new Error("not an object");
          Object.assign(args, a);
        } catch {
          return fail(name, "bad_args", "--args must be a JSON object.", 2);
        }
      }
      const cmd = resolveName(name);
      try {
        Object.assign(args, withPicture(cmd, args, io.cwd));
        if (cmd === "cutlist.draw") throw new Error("In the open window: Arrange > Cut List from PDF, then Put on Drawing. Or save the drawing and give its file name instead of --live.");
        if (cmd === "panels.read") {
          const about = await bridgeExec(info, { command: "underlay.info", args: {} });
          Object.assign(args, withSheet(args, about.ok ? (about.data as { picture: { pdf?: PdfSource } | null }).picture : null, null, io.cwd));
          if (JSON.stringify(args).length > MAX_LIVE) throw new Error("That page is too large to send to the open window. Save the drawing and give its file name instead of --live, or use Arrange > Panels from PDF.");
        }
        if (cmd === "pdf.import") {
          const about = await bridgeExec(info, { command: "underlay.info", args: {} });
          Object.assign(args, withImport(args, about.ok ? (about.data as { picture: { pdf?: PdfSource } | null }).picture : null, null, io.cwd));
          if (JSON.stringify(args).length > MAX_LIVE) throw new Error("That page is too large to send to the open window. Save the drawing and give its file name instead of --live, or use File > Import PDF as Drawing.");
        }
        if (cmd === "underlay.export") {
          const about = args.pdf === undefined ? await bridgeExec(info, { command: "underlay.info", args: {} }) : null;
          const picture = about?.ok ? (about.data as { picture: { pdf?: { name: string; path?: string } } | null }).picture : null;
          Object.assign(args, withOriginal(args, picture?.pdf, null, io.cwd));
          if (typeof args.pdf === "string" && args.pdf.length > MAX_LIVE) throw new Error("That PDF is too large to send to the open window. Save the drawing and give its file name instead of --live, or use File > Save onto Copy of PDF.");
        }
      } catch (e) {
        return fail(cmd, "bad_args", (e as Error).message, 2);
      }
      const wantsPng = cmd === "export.png" || (cmd === "render" && args.as === "png");
      if (wantsPng) {
        // The app window has no PNG command: fetch its SVG and rasterise it here.
        try {
          const png = livePng(args, cmd === "render");
          const svgEnv = await bridgeExec(info, { command: "export.svg", args: png.svgArgs });
          env = svgEnv.ok ? { ...svgEnv, command: cmd, data: png.raster((svgEnv.data as { content: string }).content) } : { ...svgEnv, command: cmd };
        } catch (e) {
          if (!(e instanceof CommandError)) throw e;
          env = { ok: false, command: cmd, error: { code: e.code, message: e.message, details: e.details } };
        }
      } else env = await bridgeExec(info, { command: cmd, args });
      const spilled = spill(env, p.reserved.out);
      if (spilled.error) return spilled.error;
      env = spilled.env;
    }
    const exit = env.ok ? 0 : env.error.code === "unknown_command" ? 2 : env.error.code === "no_app" || env.error.code === "timeout" ? 3 : 1;
    return render(env, format, exit);
  } catch (e) {
    if (e instanceof BridgeError) return fail(name, "no_app", e.message, 3);
    throw e;
  }
}
