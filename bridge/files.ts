// The agent folder: every file the agent reads or writes lives inside one
// directory (TEMARICAD_AGENT_DIR, default ~/Documents/TemariCAD). Paths are
// relative to it; absolute paths, "..", and links that lead outside are refused.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ToolCallError } from "./hub";

export const FILE_TYPES = ["tcad", "dxf", "svg", "pdf", "png"];
export const MAX_READ_BYTES = 20 * 1024 * 1024;

export function defaultAgentDir(): string {
  return process.env.TEMARICAD_AGENT_DIR || join(homedir(), "Documents", "TemariCAD");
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

/** Write via a temp file and rename, so a crash never leaves half a drawing. Returns the full path. */
export function writeAgentFile(root: string, name: unknown, bytes: Uint8Array, exts?: string[]): string {
  const full = resolveInAgentDir(root, name, exts);
  mkdirSync(dirname(full), { recursive: true });
  // Re-check after creating folders (a link could have appeared on the way).
  resolveInAgentDir(root, name, exts);
  if (existsSync(full) && lstatSync(full).isSymbolicLink()) fail("Won't write through a link");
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

export function listAgentFiles(root: string): { folder: string; files: { path: string; bytes: number; modified: string }[] } {
  const base = resolve(root);
  const files: { path: string; bytes: number; modified: string }[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 3 || files.length >= 500) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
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
