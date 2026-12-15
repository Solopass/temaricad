// Passes registry commands from a CLI or MCP client to a running app window and
// the answers back. Knows nothing about HTTP or WebSockets: the Vite plugin
// plugs in the transports, so this stays testable on its own.
import type { Envelope } from "../api/registry";

export interface BridgeRequest {
  id: string;
  /** One command, or a list run all-or-nothing. */
  command?: string;
  args?: Record<string, unknown>;
  batch?: { command: string; args?: Record<string, unknown> }[];
}

export interface BridgeResponse {
  id: string;
  envelope: Envelope;
}

interface AppEntry {
  send(req: BridgeRequest): void;
  lastSeen: number;
}

export interface RelayOptions {
  timeoutMs?: number;
  /** An app that has not been heard from for this long is forgotten. */
  staleMs?: number;
  now?: () => number;
}

const fail = (command: string, code: "no_app" | "timeout", message: string): Envelope => ({ ok: false, command, error: { code, message } });

export class Relay {
  private apps = new Map<string, AppEntry>();
  private pending = new Map<string, { resolve(e: Envelope): void; app: string; label: string; timer: ReturnType<typeof setTimeout> }>();
  private seq = 0;
  private timeoutMs: number;
  private staleMs: number;
  private now: () => number;

  constructor(opts: RelayOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 15000;
    this.staleMs = opts.staleMs ?? 20000;
    this.now = opts.now ?? Date.now;
  }

  /** An app window says it is there (call again on a timer to stay listed). */
  hello(appId: string, send: AppEntry["send"]) {
    this.apps.set(appId, { send, lastSeen: this.now() });
  }

  /** The window went away: fail what it still owed. */
  bye(appId: string) {
    this.apps.delete(appId);
    for (const [id, p] of this.pending) {
      if (p.app !== appId) continue;
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.resolve(fail(p.label, "no_app", "The app window closed before it answered."));
    }
  }

  respond(res: BridgeResponse) {
    const p = this.pending.get(res.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(res.id);
    p.resolve(res.envelope);
  }

  /** Number of live windows. */
  count(): number {
    this.sweep();
    return this.apps.size;
  }

  private sweep() {
    const cutoff = this.now() - this.staleMs;
    for (const [id, a] of this.apps) if (a.lastSeen < cutoff) this.bye(id);
  }

  /** Run on the most recently seen window. */
  exec(req: Omit<BridgeRequest, "id">): Promise<Envelope> {
    this.sweep();
    const label = req.batch ? "batch" : (req.command ?? "bridge");
    let best: [string, AppEntry] | null = null;
    for (const e of this.apps) if (!best || e[1].lastSeen >= best[1].lastSeen) best = e;
    if (!best) return Promise.resolve(fail(label, "no_app", "No TemariCad window is connected. Open the app with `bun run dev` (or `bun run tauri dev`) and try again."));
    const [appId, app] = best;
    const id = `r${++this.seq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(fail(label, "timeout", `The app did not answer within ${Math.round(this.timeoutMs / 1000)} s.`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, app: appId, label, timer });
      try {
        app.send({ ...req, id });
      } catch {
        this.bye(appId);
      }
    });
  }
}
