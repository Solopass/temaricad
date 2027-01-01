// Agent Bridge, app side. When the user turns it on (Window > Agent Bridge),
// the app connects to the local bridge (bridge/temaricad-mcp.ts) at
// ws://127.0.0.1:<port>/temaricad and runs the tool calls it sends.
//
// Messages (JSON):
//   app → bridge  {type:"hello", app:"temaricad"}
//   bridge → app  {type:"run", token}   (only a bridge started by the Agent panel)
//   bridge → app  {type:"call", id, name, args}
//   app → bridge  {type:"progress", id}   (periodic heartbeat while a long tool call is still running)
//   app → bridge  {type:"result", id, ok:true, result} | {type:"result", id, ok:false, error}
//   app → bridge  {type:"yield"}  (the panel's own agent needs the port: a bridge started elsewhere steps aside until it is done)
//   bridge → app  {type:"cancel", id}   (the bridge gave up waiting: a pending Allow/Deny closes as Deny)
import { create } from "zustand";
import { offerInstructions } from "./agentPlan";
import { describeStep } from "./agentStatus";
import { markSteps } from "./agentHistory";
import { highlightSteps } from "./highlight";
import { AGENT_TOOLS, BRIDGE_PORT } from "./toolDefs";
import { useDocumentStore } from "../state/useDocumentStore";

let toolsMod: Promise<typeof import("./tools")> | null = null;
const loadTools = () =>
  (toolsMod ??= import("./tools").catch((e) => {
    toolsMod = null;
    throw e;
  }));

export type BridgeStatus = "off" | "connecting" | "connected" | "waiting";

/** One tool call, for the list under the badge. Holds words, not the arguments (files travel in those). */
export interface AgentStep {
  id: string;
  text: string;
  state: "running" | "ok" | "failed";
  error: string;
  at: number;
  endedAt: number;
}

interface PendingConfirm {
  id: string;
  message: string;
  resolve(ok: boolean): void;
}

interface BridgeState {
  enabled: boolean;
  status: BridgeStatus;
  /** Tool calls run since the bridge was turned on. */
  calls: number;
  /** The latest of those calls, oldest first. */
  steps: AgentStep[];
  confirm: PendingConfirm | null;
  /**
   * Set by the Agent panel during its own run, when the user ticked "Allow save & delete": the token of that
   * run. It only counts for a bridge that knows the token, so another program on the bridge still asks.
   */
  unattendedRun: string | null;
  /** The token of a run in which the local model only writes instructions. */
  planningRun: string | null;
  setEnabled(on: boolean): void;
  /** The Agent panel needs the bridge for one run. Not remembered, so a crash can't leave it on. */
  lend(on: boolean): void;
  answer(ok: boolean): void;
}

const MAX_STEPS = 8;
const KEY = "temaricad.agentBridge";
/** Files travel base64 in messages: allow a 20 MB drawing plus overhead. */
const MAX_MESSAGE = 64 * 1024 * 1024;

function savedEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

let ws: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let backoff = 1000;

export const useAgentBridge = create<BridgeState>((set, get) => ({
  enabled: false,
  status: "off",
  calls: 0,
  steps: [],
  confirm: null,
  unattendedRun: null,
  planningRun: null,
  setEnabled(on) {
    try {
      globalThis.localStorage?.setItem(KEY, on ? "on" : "off");
    } catch {
      /* storage unavailable */
    }
    set(on && !get().enabled ? { enabled: on, calls: 0, steps: [] } : { enabled: on });
    if (on) connect();
    else disconnect();
  },
  lend(on) {
    // Whoever is linked before the run starts is another program, on the port the agent's bridge needs.
    if (on && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "yield" }));
      backoff = 1000;
    }
    if (on === get().enabled || (!on && savedEnabled())) return;
    set(on ? { enabled: on, calls: 0, steps: [] } : { enabled: on });
    if (on) connect();
    else disconnect();
  },
  answer(ok) {
    const c = get().confirm;
    if (!c) return;
    set({ confirm: null });
    c.resolve(ok);
  },
}));

/** Start the bridge if the user left it on last time (runs once per module load). */
function startAgentBridge() {
  if (savedEnabled()) useAgentBridge.getState().setEnabled(true);
}
if (typeof window !== "undefined") startAgentBridge();

// Dev hot reload swaps this module: drop the old socket so the new copy owns the connection
// (otherwise the old copy keeps answering calls and its Allow/Deny box is never shown).
const hot = (import.meta as { hot?: { dispose(cb: () => void): void } }).hot;
hot?.dispose(() => disconnect());

function bridgeUrl(): string {
  const port = Number(globalThis.localStorage?.getItem("temaricad.agentBridgePort")) || BRIDGE_PORT;
  return `ws://127.0.0.1:${port}/temaricad`;
}

function disconnect() {
  if (retry) clearTimeout(retry);
  retry = null;
  const s = ws;
  ws = null;
  s?.close();
  useAgentBridge.getState().answer(false);
  useAgentBridge.setState({ status: "off" });
}

function scheduleRetry() {
  if (!useAgentBridge.getState().enabled) return;
  useAgentBridge.setState({ status: "waiting" });
  retry = setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 4000);
}

function connect() {
  if (retry) clearTimeout(retry);
  retry = null;
  if (ws || typeof WebSocket === "undefined") return;
  useAgentBridge.setState({ status: "connecting" });
  let sock: WebSocket;
  try {
    sock = new WebSocket(bridgeUrl());
  } catch {
    scheduleRetry();
    return;
  }
  ws = sock;
  let run: string | null = null;
  sock.onopen = () => {
    backoff = 1000;
    useAgentBridge.setState({ status: "connected" });
    sock.send(JSON.stringify({ type: "hello", app: "temaricad", tools: AGENT_TOOLS.map((t) => t.name) }));
  };
  sock.onclose = () => {
    if (ws !== sock) return; // turned off or replaced
    ws = null;
    useAgentBridge.getState().answer(false);
    scheduleRetry();
  };
  sock.onmessage = (ev) => {
    if (typeof ev.data !== "string" || ev.data.length > MAX_MESSAGE) return;
    let msg: { type?: string; token?: unknown; id?: unknown; name?: unknown; args?: unknown };
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === "run" && typeof msg.token === "string") run = msg.token;
    if (typeof msg.id !== "string") return;
    if (msg.type === "cancel") {
      const c = useAgentBridge.getState().confirm;
      if (c?.id === msg.id) useAgentBridge.getState().answer(false);
      return;
    }
    if (msg.type === "call" && typeof msg.name === "string") void handleCall(sock, run, msg.id, msg.name, msg.args);
  };
}

async function handleCall(sock: WebSocket, run: string | null, id: string, name: string, args: unknown) {
  const reply = (body: object) => {
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: "result", id, ...body }));
  };
  // Names starting with "_" are the bridge's own follow-ups, not something the agent did.
  const shown = !name.startsWith("_");
  const step: AgentStep = { id, text: shown ? describeStep(name, args) : "", state: "running", error: "", at: Date.now(), endedAt: 0 };
  if (shown) useAgentBridge.setState((s) => ({ calls: s.calls + 1, steps: [...s.steps, step].slice(-MAX_STEPS) }));
  // Compared by `at` too: ids start over when the agent restarts its bridge.
  const end = (state: "ok" | "failed", error = "") =>
    useAgentBridge.setState((s) => ({ steps: s.steps.map((x) => (x.id === id && x.at === step.at ? { ...x, state, error, endedAt: Date.now() } : x)) }));
  const pulse = setInterval(() => {
    if (sock.readyState === WebSocket.OPEN && useAgentBridge.getState().confirm?.id !== id) {
      try {
        sock.send(JSON.stringify({ type: "progress", id }));
      } catch {
        /* socket closing */
      }
    }
  }, 15_000);
  let toolErrorCtor: (new (message: string) => Error) | null = null;
  try {
    const { runAgentTool, AgentToolError } = await loadTools();
    toolErrorCtor = AgentToolError;
    const result = await runAgentTool(name, args, {
      unattended: run !== null && run === useAgentBridge.getState().unattendedRun,
      confirm: (message) =>
        new Promise<boolean>((resolve) => {
          // One question at a time: a second destructive call while one is open is refused.
          if (useAgentBridge.getState().confirm) return resolve(false);
          useAgentBridge.setState({ confirm: { id, message, resolve } });
        }),
      readOnly: run !== null && run === useAgentBridge.getState().planningRun,
      offerInstructions: run === null ? offerInstructions : undefined,
      zoomFit: () => window.dispatchEvent(new Event("temaricad:fit")),
      renderPng: async (maxPx, layout) => {
        const { renderDrawingPng, renderLayoutPng } = await import("../state/fileCommands");
        const r = layout ? await renderLayoutPng(layout, maxPx).then((png) => png && { png, bbox: null }) : await renderDrawingPng(maxPx);
        if (!r) throw new Error("could not render the drawing");
        return r;
      },
    }).finally(() => highlightSteps(markSteps(run, useDocumentStore.getState().undoStack)));
    end("ok");
    reply({ ok: true, result });
  } catch (e) {
    const error = toolErrorCtor && e instanceof toolErrorCtor ? e.message : `Internal error: ${(e as Error)?.message ?? e}`;
    end("failed", error);
    reply({ ok: false, error });
  } finally {
    clearInterval(pulse);
  }
}
