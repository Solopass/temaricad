// `tcad --live`: send commands to the app window that is open, through the dev
// server's bridge (see src/bridge/vitePlugin.ts), instead of editing a file.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Envelope } from "../api/registry";
import { BRIDGE_FILE, type BridgeInfo } from "../bridge/vitePlugin";

export class BridgeError extends Error {}

/** The installed app's bundle identifier (src-tauri/tauri.conf.json); its data folder is named after it. */
export const APP_IDENTIFIER = "com.solopass.temaricad";
/** Where an installed app writes its bridge file (src-tauri/src/bridge.rs). */
export const INSTALLED_BRIDGE_FILE = "tcad-bridge.json";

/** Where an installed build keeps tcad-bridge.json on this platform (Tauri's app local data folder). */
export function installedBridgePath(platform: string = process.platform, env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", APP_IDENTIFIER, INSTALLED_BRIDGE_FILE);
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), APP_IDENTIFIER, INSTALLED_BRIDGE_FILE);
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), APP_IDENTIFIER, INSTALLED_BRIDGE_FILE);
}

/** Find .tcad-bridge.json: the given path, or the nearest one at or above `from`. */
function isLoopbackUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.protocol === "http:" &&
    (u.hostname === "127.0.0.1" || u.hostname === "localhost") &&
    !u.username &&
    !u.password &&
    u.port !== "" &&
    u.pathname === "/" &&
    !u.search &&
    !u.hash
  );
}

export function findBridge(from: string, explicit?: string, installed: string = installedBridgePath()): BridgeInfo {
  const candidates: string[] = [];
  if (explicit) candidates.push(resolve(from, explicit));
  else for (let d = resolve(from); ; d = dirname(d)) {
    candidates.push(join(d, BRIDGE_FILE));
    if (dirname(d) === d) break;
  }
  // A dev server wins; an installed app is the fallback (only when it was started with the bridge on).
  if (!explicit) candidates.push(installed);
  let sawStale = false;
  for (const hit of candidates.filter((c) => existsSync(c))) {
    let info: BridgeInfo;
    try {
      info = JSON.parse(readFileSync(hit, "utf8")) as BridgeInfo;
      if (typeof info.url !== "string" || typeof info.token !== "string") throw new Error("missing url or token");
    } catch (e) {
      throw new BridgeError(`Cannot read ${hit}: ${(e as Error).message}`);
    }
    // Automatic search: skip a stale file left by a dev server that is gone, so the installed app can still be found.
    if (!explicit && typeof info.pid === "number" && !pidAlive(info.pid)) {
      sawStale = true;
      continue;
    }
    // Requests carry the token and the drawing: only ever send them to this machine.
    if (!isLoopbackUrl(info.url)) throw new BridgeError(`Refusing ${hit}: bridge url ${JSON.stringify(info.url)} is not a local http://127.0.0.1:<port> or http://localhost:<port> address.`);
    return info;
  }
  throw new BridgeError(
    `No running TemariCad found (${sawStale ? "only stale bridge files from programs that have exited" : "no .tcad-bridge.json, and no installed app with its bridge on"}). Start the dev server with \`bun run dev\` or \`bun run tauri dev\`, ` +
      "or start the installed app with TCAD_BRIDGE=1 (or create a `bridge-enabled` file in its data folder).",
  );
}

export function pidAlive(pid: number): boolean {
  // 0 and negative pids address a process group or every process, not one program.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function bridgeExec(info: BridgeInfo, body: { command?: string; args?: Record<string, unknown>; batch?: unknown[] }, timeoutMs = 30000): Promise<Envelope> {
  let res: Response;
  try {
    res = await fetch(`${info.url}/__tcad/exec`, {
      method: "POST",
      headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new BridgeError(`Cannot reach the app at ${info.url} (${(e as Error).message}). Is it still running?`);
  }
  if (res.status === 401 || res.status === 403) throw new BridgeError("The app refused the token. Restart it, or pass --bridge to the right bridge file.");
  if (!res.ok) throw new BridgeError(`The app answered ${res.status}.`);
  return (await res.json()) as Envelope;
}

export async function bridgeStatus(info: BridgeInfo): Promise<{ apps: number }> {
  const res = await fetch(`${info.url}/__tcad/status`, { headers: { authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new BridgeError(`The app answered ${res.status}.`);
  return (await res.json()) as { apps: number };
}
