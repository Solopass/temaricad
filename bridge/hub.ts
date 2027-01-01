// WebSocket side of the Agent Bridge: the TemariCAD app connects here and runs
// the tool calls we forward. Loopback only, one app at a time, browser Origin
// checked. Note: the Origin check only stops web pages. Any program on this PC
// could pose as the app; that is accepted for a single-user machine.
import type { Server, ServerWebSocket } from "bun";
import { AGENT_TOOLS } from "../src/agent/toolDefs";

export const DEFAULT_ORIGINS = ["http://127.0.0.1:5183", "http://localhost:5183", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
const PATH = "/temaricad";
/** Files travel base64 in messages: allow a 20 MB drawing plus overhead. */
const MAX_MESSAGE = 512 * 1024 * 1024;

export interface HubOptions {
  port: number;
  origins?: string[];
  /** Wait for an ordinary tool result. */
  timeoutMs?: number;
  /** Wait for a destructive tool, which waits on the user's Allow/Deny. */
  confirmTimeoutMs?: number;
  /** For tools that read a sheet set. */
  slowTimeoutMs?: number;
  /** Hard ceiling for a slow tool even when progress heartbeats keep arriving. */
  maxSlowTimeoutMs?: number;
  /** Seconds of silence after which the app's connection is taken for dead. */
  idleSeconds?: number;
  /** How long a call waits for the app to connect first. */
  connectWaitMs?: number;
  log?(msg: string): void;
  /** How long to stay off the port for the app's own agent when that agent never takes it. */
  yieldMs?: number;
  /** The app's token for the run it started (TEMARICAD_RUN), sent back so the app knows this bridge is its own. */
  run?: string;
}

export class ToolCallError extends Error {}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
  slow: boolean;
  wait: number;
  deadline: number;
  onTimeout(): void;
}

export interface Hub {
  readonly port: number;
  connected(): boolean;
  call(name: string, args: unknown): Promise<unknown>;
  stop(): void;
}

/** Calls that may wait on the user's Allow/Deny (delete, overwrite, discard unsaved work). */
const DESTRUCTIVE = new Set(AGENT_TOOLS.filter((t) => t.destructive || t.file === "read" || t.file === "write" || t.name === "new_drawing").map((t) => t.name));

/** Reading the pages of a sheet set takes seconds for each page and color. */
const SLOW = new Set(["run_cut_list_job", "run_hole_job", "run_trim_job", "carry_job", "recut_panels", "compare_versions", "read_cut_list", "correct_cut_list", "set_cut_extras", "export_cut_list", "check_pdf"]);

const BUSY = "TemariCAD's own agent is working in the drawing now. Try again when it has finished.";

/** Calls that settle which drawing is open after a reconnect. */
const LOOKS_FIRST = new Set(["get_drawing_info", "new_drawing", "open_drawing"]);

export function startHub(opts: HubOptions): Hub {
  const origins = new Set(opts.origins ?? DEFAULT_ORIGINS);
  const log = opts.log ?? ((m: string) => console.error(`[temaricad-bridge] ${m}`));
  const pending = new Map<string, Pending>();
  let app: ServerWebSocket<unknown> | null = null;
  let seq = 0;
  let seenApp = false;
  /** The app came back mid-run: its page was probably reloaded, so the drawing may be another one. */
  let reconnected = false;

  const dropAll = (why: string) => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new ToolCallError(why));
      pending.delete(id);
    }
  };

  /**
   * The app's own agent brings its own bridge, on this same port. Step aside, and come back when that bridge
   * has come and gone (or never came).
   */
  let away: ReturnType<typeof setTimeout> | null = null;
  const stepAside = () => {
    if (opts.run || away) return;
    log("TemariCAD's own agent is starting: leaving the port to it for now");
    dropAll(BUSY);
    app = null;
    void server.stop(true);
    const until = Date.now() + (opts.yieldMs ?? 180_000);
    let taken = false;
    const look = async () => {
      const busy = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
      taken ||= busy;
      if (!away) return; // stopped meanwhile
      if (!busy && (taken || Date.now() >= until)) {
        try {
          server = listen(port);
          away = null;
          log(`back on port ${port}`);
          return;
        } catch {
          /* taken again just now */
        }
      }
      away = setTimeout(look, 500);
    };
    away = setTimeout(look, 500);
  };

  const listen = (at: number): Server<unknown> => Bun.serve({
    hostname: "127.0.0.1",
    port: at,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname !== PATH) return new Response("Not found", { status: 404 });
      const origin = req.headers.get("origin") ?? "";
      if (!origins.has(origin)) {
        log(`refused a connection from origin ${JSON.stringify(origin)}`);
        return new Response("Origin not allowed", { status: 403 });
      }
      if (app) return new Response("Another TemariCAD window is already connected", { status: 409 });
      if (srv.upgrade(req, { data: undefined })) return undefined;
      return new Response("Expected a WebSocket", { status: 400 });
    },
    websocket: {
      maxPayloadLength: MAX_MESSAGE,
      // A long job keeps the app too busy to answer pings. Bun's own 120 s cut such a job off before its answer;
      // 960 s is the most it takes, and well over the wait for a slow tool.
      idleTimeout: opts.idleSeconds ?? 960,
      open(ws) {
        if (app) {
          ws.close(1013, "already connected");
          return;
        }
        app = ws;
        reconnected = seenApp;
        seenApp = true;
        log("TemariCAD connected");
        if (opts.run) ws.send(JSON.stringify({ type: "run", token: opts.run }));
      },
      message(ws, raw) {
        if (ws !== app || typeof raw !== "string") return;
        let msg: { type?: string; id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (msg.type === "yield") return stepAside();
        if (msg.type === "progress" && typeof msg.id === "string") {
          const p = pending.get(msg.id);
          if (p && p.slow) {
            const left = p.deadline - Date.now();
            if (left > 0) {
              clearTimeout(p.timer);
              p.timer = setTimeout(p.onTimeout, Math.min(p.wait, left));
            }
          }
          return;
        }
        if (msg.type !== "result" || typeof msg.id !== "string") return;
        const p = pending.get(msg.id);
        if (!p) return;
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok === true) p.resolve(msg.result);
        else p.reject(new ToolCallError(typeof msg.error === "string" ? msg.error : "The app reported an error."));
      },
      close(ws) {
        if (ws !== app) return;
        app = null;
        log("TemariCAD disconnected");
        dropAll("TemariCAD disconnected before answering.");
      },
    },
  });
  let server = listen(opts.port);
  const port = server.port ?? opts.port;

  return {
    port,
    connected: () => app !== null,
    async call(name, args) {
      // The app retries every few seconds, so give it a moment after the bridge starts.
      for (let waited = 0; !app && waited < (opts.connectWaitMs ?? 8000); waited += 100) await Bun.sleep(100);
      const sock = app;
      if (!sock && away) throw new ToolCallError(BUSY);
      if (!sock) throw new ToolCallError("TemariCAD isn't connected. Open TemariCAD and turn on Window > Agent Bridge.");
      if (reconnected && name !== "_mark_done") {
        // Stay closed until the model looks: one turn can hold several calls (draw, then save).
        if (LOOKS_FIRST.has(name)) reconnected = false;
        else
          throw new ToolCallError("TemariCAD was reloaded or reconnected, so the open drawing may have changed. This call was not run. Check with get_drawing_info before going on.");
      }
      const id = `c${++seq}`;
      const slow = SLOW.has(name);
      const wait = slow ? (opts.slowTimeoutMs ?? 300_000) : DESTRUCTIVE.has(name) ? (opts.confirmTimeoutMs ?? 120_000) : (opts.timeoutMs ?? 30_000);
      const deadline = Date.now() + (slow ? Math.max(wait, opts.maxSlowTimeoutMs ?? 900_000) : wait);
      return new Promise((resolve, reject) => {
        const onTimeout = () => {
          pending.delete(id);
          // Close any Allow/Deny box for this call so nothing runs after we gave up.
          if (app === sock) sock.send(JSON.stringify({ type: "cancel", id }));
          reject(new ToolCallError(slow ? "TemariCAD is still reading the PDF. Wait a little, then call it again with fewer pages or one color." : DESTRUCTIVE.has(name) ? "The user did not answer in time, so nothing was done." : "TemariCAD did not answer in time."));
        };
        const timer = setTimeout(onTimeout, wait);
        pending.set(id, { resolve, reject, timer, slow, wait, deadline, onTimeout });
        sock.send(JSON.stringify({ type: "call", id, name, args: args ?? {} }));
      });
    },
    stop() {
      dropAll("Bridge stopped.");
      if (away) clearTimeout(away);
      away = null;
      void server.stop(true);
    },
  };
}
