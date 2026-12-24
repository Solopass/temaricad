// The agent folder: every file the agent reads or writes lives inside one
// directory (TEMARICAD_AGENT_DIR, default TemariCAD in the Documents folder). Paths are
// relative to it; absolute paths, "..", and links that lead outside are refused.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { ToolCallError } from "./hub";

export const FILE_TYPES = ["tcad", "dxf", "svg", "pdf", "png", "xlsx", "zip"];
export const MAX_READ_BYTES = 20 * 1024 * 1024;

/** Runs a PowerShell line and returns what it prints. */
function powershell(line: string): string {
  const exe = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", line], { encoding: "utf8", timeout: 10_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
}

/** Where Windows keeps Documents, which OneDrive or the user may have moved out of the home folder. Null if it doesn't say. */
export function windowsDocuments(run = powershell): string | null {
  try {
    // UTF-8, or a name with accents comes back garbled.
    const dir = run("[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; [Environment]::GetFolderPath('MyDocuments')").trim();
    return win32.isAbsolute(dir) ? dir : null;
  } catch {
    return null;
  }
}

export interface AgentDirs {
  dir: string;
  /** Where the agent's files were kept before the bridge looked up a moved Documents folder. */
  old?: string;
}

/** The agent folder: the same one the app's Save uses (src-tauri/src/saving.rs), unless TEMARICAD_AGENT_DIR names another. */
export function agentDirs(documents = process.platform === "win32" ? windowsDocuments : () => null): AgentDirs {
  if (process.env.TEMARICAD_AGENT_DIR) return { dir: process.env.TEMARICAD_AGENT_DIR };
  const plain = join(homedir(), "Documents", "TemariCAD");
  const real = documents();
  const dir = real ? join(real, "TemariCAD") : plain;
  return relative(plain, dir) === "" || !existsSync(plain) ? { dir } : { dir, old: plain };
}

const fail = (msg: string): never => {
  throw new ToolCallError(msg);
};

const inside = (root: string, p: string) => {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** Absolute path for a name inside the agent folder, or a refusal. */
export function resolveInAgentDir(root: string, name: unknown, exts = FILE_TYPES): string {
  if (typeof name !== "string" || !name.trim() || name.length > 260) fail("'path' must be a file name in the agent folder");
  const n = (name as string).trim().replace(/\\/g, "/");
  if (isAbsolute(n) || /^[a-zA-Z]:/.test(n) || n.startsWith("/")) fail("Use a name inside the agent folder, not an absolute path");
  if (n.split("/").some((part) => part === ".." || part === "")) fail("'..' and empty path parts are not allowed");
  if (n.split("/").some((part) => part.startsWith("."))) fail("Names starting with a dot are not allowed");
  if (/[<>:"|?*\x00-\x1f]/.test(n)) fail("That file name has characters Windows doesn't allow");
  const ext = n.toLowerCase().split(".").pop() ?? "";
  if (!exts.includes(ext)) fail(`Only ${exts.map((e) => "." + e).join(", ")} files`);
  const base = resolve(root);
  const full = resolve(base, n);
  if (!inside(base, full)) fail("That path leaves the agent folder");
  // Follow links on the part that exists: it must still be inside the real folder.
  if (existsSync(base)) {
    const realBase = realpathSync(base);
    let probe = full;
    while (!existsSync(probe) && probe !== base) probe = dirname(probe);
    if (!inside(realBase, realpathSync(probe))) fail("That path leads outside the agent folder");
  }
  return full;
}

export function readAgentFile(root: string, name: unknown, exts?: string[]): { name: string; bytes: Uint8Array } {
  const full = resolveInAgentDir(root, name, exts);
  if (!existsSync(full)) fail(`No file '${name}' in the agent folder (use list_files)`);
  const st = statSync(full);
  if (!st.isFile()) fail(`'${name}' is not a file`);
  if (st.size > MAX_READ_BYTES) fail("That file is too big (over 20 MB)");
  return { name: relative(resolve(root), full).split(sep).join("/"), bytes: new Uint8Array(readFileSync(full)) };
}

export function agentFileExists(root: string, name: unknown, exts?: string[]): boolean {
  const full = resolveInAgentDir(root, name, exts);
  if (existsSync(full) && !statSync(full).isFile()) fail(`'${name}' is a folder`);
  return existsSync(full);
}

/** The folder that holds the file `name`: the old one only for a file that is there and not in the present one. */
export function dirOf({ dir, old }: AgentDirs, name: unknown): string {
  return old && !agentFileExists(dir, name) && agentFileExists(old, name) ? old : dir;
}

/** Write via a temp file and rename, so a crash never leaves half a drawing. Returns the full path. */
export function writeAgentFile(root: string, name: unknown, bytes: Uint8Array, exts?: string[]): string {
  const full = resolveInAgentDir(root, name, exts);
  mkdirSync(dirname(full), { recursive: true });
  // Re-check after creating folders (a link could have appeared on the way).
  resolveInAgentDir(root, name, exts);
  if (lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink()) fail("Won't write through a link");
  const tmp = `${full}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, bytes);
    renameSync(tmp, full);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return full;
}

/** Replaced and deleted files end up here, with the time in their name. The agent can't see or touch it. */
export const OLD_DIR = ".old";

/** A free path in the .old folder for a file called `name` (no folders), with the local time in it. */
function oldPath(root: string, name: string): string {
  const base = resolve(root);
  const dir = join(base, OLD_DIR);
  mkdirSync(dir, { recursive: true });
  if (!inside(realpathSync(base), realpathSync(dir))) fail("The .old folder leads outside the agent folder");
  const dot = name.lastIndexOf(".");
  const now = new Date();
  const when = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-");
  for (let n = 1; ; n++) {
    const p = join(dir, `${name.slice(0, dot)} ${when}${n > 1 ? ` (${n})` : ""}${name.slice(dot)}`);
    if (!existsSync(p)) return p;
  }
}
const inOld = (full: string) => `${OLD_DIR}/${basename(full)}`;

/** Keep a file's present version in the .old folder: "move" for a delete, "copy" before an overwrite. Returns its name there. */
export function retireAgentFile(root: string, name: unknown, how: "move" | "copy", exts?: string[]): string {
  const full = resolveInAgentDir(root, name, exts);
  if (lstatSync(full).isSymbolicLink()) fail("Won't touch a link");
  const to = oldPath(root, relative(resolve(root), full).split(sep).join("_"));
  if (how === "move") renameSync(full, to);
  else copyFileSync(full, to);
  return inOld(to);
}

/** Put a copy of a drawing that was never on disk in the .old folder. Returns its name there. */
export function keepCopy(root: string, stem: string, bytes: Uint8Array): string {
  const to = oldPath(root, `${stem.replace(/[<>:"|?*\\/\x00-\x1f]/g, "_").replace(/^\.+/, "").slice(0, 100) || "drawing"}.tcad`);
  writeFileSync(to, bytes, { flag: "wx" });
  return inOld(to);
}

/** Changes whenever the file does. Undefined if there is no such file. */
export function fileStamp(full: string): string | undefined {
  const st = statSync(full, { throwIfNoEntry: false });
  return st && `${st.mtimeMs}:${st.size}`;
}

export function listAgentFiles(root: string): { folder: string; files: { path: string; bytes: number; modified: string }[] } {
  const base = resolve(root);
  const files: { path: string; bytes: number; modified: string }[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || files.length >= 500) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isSymbolicLink() || ent.name.startsWith(".")) continue;
      if (ent.isDirectory()) walk(p, depth + 1);
      else if (ent.isFile() && FILE_TYPES.includes(ent.name.toLowerCase().split(".").pop() ?? "")) {
        const st = statSync(p);
        files.push({ path: relative(base, p).split(sep).join("/"), bytes: st.size, modified: st.mtime.toISOString() });
      }
    }
  };
  if (existsSync(base)) walk(base, 0);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { folder: base, files };
}

/** The files of the agent folder, then those still in the old one, under the names that reach them. */
export function listAllAgentFiles({ dir, old }: AgentDirs) {
  const now = listAgentFiles(dir);
  if (!old) return now;
  const left = listAgentFiles(old).files;
  const hidden = left.filter((f) => existsSync(resolveInAgentDir(dir, f.path))).map((f) => f.path);
  return {
    ...now,
    files: [...now.files, ...left.filter((f) => !hidden.includes(f.path)).map((f) => ({ ...f, folder: old }))],
    ...(hidden.length ? { note: `Older files with the same names as files above are out of reach in ${old}: ${hidden.slice(0, 20).join(", ")}` } : {}),
  };
}
