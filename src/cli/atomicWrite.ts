import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

let tmpCounter = 0;

/**
 * Write a file atomically via a sibling temp file + rename so an interrupted
 * write or full disk never leaves a half-written output or job file behind.
 */
export function writeAtomic(path: string, data: Uint8Array | string): void {
  const dir = dirname(path);
  if (dir && dir !== ".") mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${process.pid}.${Date.now().toString(36)}.${(tmpCounter++).toString(36)}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    throw e;
  }
}
