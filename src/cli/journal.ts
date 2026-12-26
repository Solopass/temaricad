// `<file>.tcad.journal`: the undo and redo stacks kept beside a drawing so `tcad undo` and
// `tcad redo` work across separate shell calls. The journal records a hash of the file as the
// last `tcad` run left it; if anything else has changed the file since (the app, an editor,
// another tool), the journal no longer describes it and is ignored, never applied.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { Patch } from "../state/ops";

export const journalPath = (file: string) => `${file}.journal`;
/** Oldest steps are dropped beyond this many, or beyond MAX_BYTES of JSON. */
export const MAX_STEPS = 200;
const MAX_BYTES = 8 * 1024 * 1024;

interface JournalFile {
  v: 1;
  /** sha1 of the .tcad text as this journal's last writer saved it. */
  hash: string;
  undo: Patch[];
  redo: Patch[];
}

const DOC_PROP_KEYS = ["units", "standard", "dimStyle", "sheet", "titleBlock", "views", "layouts", "underlay", "underlayImage", "pictures", "cutFixes", "aiNotes"] as const;

/** JSON drops `undefined`, which is how docProps ops clear optional fields, so spell it `null` on disk. */
const mapProps = (p: Patch, from: unknown, to: unknown): Patch => ({
  ...p,
  ops: p.ops.map((o) => {
    if (o.op !== "docProps") return o;
    const fix = (d: Record<string, unknown>) => {
      const out: Record<string, unknown> = { ...d };
      for (const k of DOC_PROP_KEYS) if (k in out && out[k] === from) out[k] = to;
      return out;
    };
    return { ...o, before: fix(o.before as Record<string, unknown>), after: fix(o.after as Record<string, unknown>) } as typeof o;
  }),
});
const encode = (p: Patch) => mapProps(p, undefined, null);
const decode = (p: Patch) => mapProps(p, null, undefined);

const hashOf = (text: string) => createHash("sha1").update(text).digest("hex");

const isPatch = (p: unknown): p is Patch => !!p && typeof p === "object" && typeof (p as Patch).label === "string" && Array.isArray((p as Patch).ops);

/** The saved stacks, or empty ones when there is no journal, it is unreadable, or the file has moved on. */
export function readJournal(file: string, fileText: string): { undo: Patch[]; redo: Patch[] } {
  const none = { undo: [], redo: [] };
  const path = journalPath(file);
  if (!existsSync(path)) return none;
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as JournalFile;
    if (j?.v !== 1 || j.hash !== hashOf(fileText) || !Array.isArray(j.undo) || !Array.isArray(j.redo)) return none;
    if (!j.undo.every(isPatch) || !j.redo.every(isPatch)) return none;
    return { undo: j.undo.map(decode), redo: j.redo.map(decode) };
  } catch {
    return none;
  }
}

/** Save the stacks for the file text just written. Best effort: a failed write only loses cross-run undo. */
export function writeJournal(file: string, fileText: string, undo: Patch[], redo: Patch[]) {
  let u = undo.slice(-MAX_STEPS).map(encode);
  let r = redo.slice(-MAX_STEPS).map(encode);
  let body = JSON.stringify({ v: 1, hash: hashOf(fileText), undo: u, redo: r } satisfies JournalFile);
  while (Buffer.byteLength(body, "utf8") > MAX_BYTES && (u.length || r.length)) {
    if (r.length) r = r.slice(1);
    else u = u.slice(1);
    body = JSON.stringify({ v: 1, hash: hashOf(fileText), undo: u, redo: r } satisfies JournalFile);
  }
  const path = journalPath(file);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, body);
    renameSync(tmp, path);
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* nothing to clean */
    }
  }
}

export function removeJournal(file: string) {
  try {
    rmSync(journalPath(file), { force: true });
  } catch {
    /* nothing to remove */
  }
}
