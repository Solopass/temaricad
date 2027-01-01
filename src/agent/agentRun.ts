// The Agent panel's run: what was asked, what the agent is thinking and doing.
// The desktop app starts the program (src-tauri/src/agent.rs) and passes its events on.
import { create } from "zustand";
import { isTauri } from "../io/platform";
import { WAITING_FOR_MODEL, describeStep } from "./agentStatus";
import { describeDrawing, useAgentPlan } from "./agentPlan";
import { cleanInstructions, localPrompt, followUpGroups, runPrompt, toolGroupsFor } from "./instructions";
import { noteRun } from "./agentHistory";
import { useAgentBridge } from "./bridgeClient";
import { useDocumentStore } from "../state/useDocumentStore";

interface TextEntry {
  id: number;
  /** "plan": the instructions a run was given. */
  kind: "you" | "plan" | "think" | "text" | "info" | "error";
  text: string;
}
interface StepEntry {
  id: number;
  kind: "step";
  call: string;
  tool: string;
  args: string;
  result: string | null;
  state: "running" | "ok" | "failed" | "stopped";
}
export type Entry = TextEntry | StepEntry;

export interface RunView {
  entries: Entry[];
  phase: "idle" | "starting" | "working" | "stopping";
  /** What it is doing right now, for the title bar. */
  doing: string;
  turn: number;
  maxTurns: number;
  /** The agent has a conversation to carry on. */
  canResume: boolean;
  /** This run already reported how it ended. */
  ended: boolean;
  /** The model has answered something in this run, so it is loaded. */
  heard: boolean;
  /** How the last run ended, for the badge. Empty before the first run and during one. */
  outcome: string;
}

export const EMPTY_RUN: RunView = { entries: [], phase: "idle", doing: "", turn: 0, maxTurns: 0, canResume: false, ended: false, heard: false, outcome: "" };

const MAX_ENTRIES = 600;
let seq = 0;
/** The tool groups of the last run, for the next message of the same chat. */
let chatGroups: string | undefined;

function add(v: RunView, e: Omit<TextEntry, "id"> | Omit<StepEntry, "id">): RunView {
  return { ...v, entries: [...v.entries, { ...e, id: ++seq } as Entry].slice(-MAX_ENTRIES) };
}

function replaceLast(v: RunView, e: Entry): RunView {
  return { ...v, entries: [...v.entries.slice(0, -1), e] };
}

/** Add streamed words to the last block of the same kind, or start a new one. */
function stream(v: RunView, kind: "think" | "text", text: string): RunView {
  const last = v.entries.at(-1);
  if (last?.kind === kind) return replaceLast(v, { ...last, text: last.text + text });
  return text.trim() ? add(v, { kind, text: text.trimStart() }) : v;
}

const closeSteps = (v: RunView): RunView => ({
  ...v,
  entries: v.entries.map((e) => (e.kind === "step" && e.state === "running" ? { ...e, state: "stopped" } : e)),
});

/** The instructions among what a writing run said: its longest text, since a closing remark may follow them. */
export function writtenPlan(entries: Entry[]): string {
  const said = entries.flatMap((e) => (e.kind === "text" ? [cleanInstructions(e.text)] : []));
  return said.reduce((best, t) => (t.length > best.length ? t : best), "");
}

/** One event from the agent program. Unknown events are ignored, so either side can be newer. */
export function applyEvent(v: RunView, raw: unknown): RunView {
  if (!raw || typeof raw !== "object") return v;
  const ev = raw as Record<string, unknown>;
  const str = (k: string) => (typeof ev[k] === "string" ? (ev[k] as string) : "");
  const phase = v.phase === "stopping" ? v.phase : "working";
  switch (ev.type) {
    case "start":
      return { ...v, phase, doing: WAITING_FOR_MODEL, canResume: true };
    // Optional: the program can say what it is busy with before the model answers, e.g. "loading the model".
    case "status":
      return str("text").trim() ? { ...v, phase, doing: str("text").trim().slice(0, 120) } : v;
    case "turn":
      return { ...v, phase, doing: WAITING_FOR_MODEL, turn: Number(ev.n) || 0, maxTurns: Number(ev.max) || 0 };
    case "think":
      return { ...stream(v, "think", str("text")), doing: "thinking", heard: true };
    case "text":
      return { ...stream(v, "text", str("text")), doing: "writing", heard: true };
    case "preparing":
      return { ...v, doing: `getting ready: ${describeStep(str("tool"))}`, heard: true };
    case "call":
      return { ...add(v, { kind: "step", call: str("id"), tool: str("tool"), args: str("args"), result: null, state: "running" }), doing: describeStep(str("tool"), parsed(str("args"))), heard: true };
    case "result": {
      // Calls run one at a time, so at most one step is open.
      const i = v.entries.findIndex((e) => e.kind === "step" && e.state === "running" && e.call === str("id"));
      if (i < 0) return v;
      const entries = [...v.entries];
      entries[i] = { ...(entries[i] as StepEntry), result: str("text"), state: ev.error ? "failed" : "ok" };
      return { ...v, entries, doing: "reading the result" };
    }
    case "check":
      return { ...add(v, { kind: "info", text: "Checking its work against your request…" }), doing: "checking" };
    case "done": {
      const last = v.entries.at(-1);
      const text = str("text");
      let next = v;
      // The words were streamed already; the final text is the cleaned-up version.
      if (last?.kind === "text") next = text ? replaceLast(v, { ...last, text }) : v;
      else if (text) next = add(v, { kind: "text", text });
      if (str("stopped") === "max_steps") next = add(next, { kind: "info", text: "It ran out of steps. Send another message to carry on." });
      if (str("stopped") === "length") next = add(next, { kind: "info", text: "Its answer was cut off. Send another message to carry on." });
      return { ...closeSteps(next), ended: true, outcome: str("stopped") === "max_steps" ? "ran out of steps" : str("stopped") === "length" ? "answer was cut off" : "finished" };
    }
    case "stopped":
      return { ...add(closeSteps(v), { kind: "info", text: "Stopped. What it drew is still there; Undo Run takes it back." }), ended: true, outcome: "stopped" };
    case "error":
      return { ...add(closeSteps(v), { kind: "error", text: str("text") || "The agent failed." }), ended: true, outcome: "failed" };
    case "exit": {
      let next = closeSteps(v);
      if (!v.ended && v.phase === "stopping") next = add(next, { kind: "info", text: "Stopped." });
      else if (!v.ended) {
        const code = typeof ev.code === "number" ? ` (code ${ev.code})` : "";
        next = add(next, { kind: "error", text: `The agent program ended unexpectedly${code}.${str("log") ? `\n${str("log")}` : ""}` });
      }
      return { ...next, phase: "idle", doing: "", turn: 0, outcome: v.outcome || (v.phase === "stopping" ? "stopped" : "failed") };
    }
    default:
      return v;
  }
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** When things happened, so the status line can say how long they take. */
interface RunTimes {
  startedAt: number;
  /** When `doing` last changed. */
  doingAt: number;
  /** When the program last said anything. */
  heardAt: number;
}

export function timed(v: RunView & RunTimes, ev: unknown, now: number): RunView & RunTimes {
  const next = applyEvent(v, ev);
  if (next === v) return v;
  return { ...v, ...next, heardAt: now, doingAt: next.doing !== v.doing || next.turn !== v.turn ? now : v.doingAt };
}

/** A step in a few words: "5 shapes", a file name, or the start of the arguments. */
export function describeArgs(args: string): string {
  const a = parsed(args);
  if (!a || typeof a !== "object") return "";
  const parts = Object.entries(a).map(([k, v]) => {
    if (Array.isArray(v)) return `${v.length} ${v.length === 1 ? k.replace(/s$/, "") : k}`;
    if (v && typeof v === "object") return k;
    return k === "path" ? String(v) : `${k} ${v}`;
  });
  const s = parts.join(", ");
  return s.length > 90 ? `${s.slice(0, 89)}…` : s;
}

interface SendOptions {
  /** What the agent gets, when that is more than what the user asked. Such a run starts a new conversation. */
  full?: string;
  /** The tool groups for `full`, when they are known. */
  groups?: string;
  /** Shown in the log under the request. */
  plan?: string;
  mode?: "draw" | "instructions";
}

interface AgentRunState extends RunView, RunTimes {
  think: boolean;
  /** Work without asking: see AgentHost.unattended. */
  auto: boolean;
  /** Given to the program we start; its bridge sends it back. */
  runToken: string | null;
  /** Why the agent can't be started here, or null. */
  problem: string | null;
  setThink(on: boolean): void;
  setAuto(on: boolean): void;
  checkSetup(): Promise<void>;
  /** The local model is writing instructions in this run, not drawing. */
  writing: boolean;
  /** Start a run. Resolves true once the program is running. */
  send(prompt: string, opts?: SendOptions): Promise<boolean>;
  /** Have the local model write instructions for the user to check. */
  writePlan(task: string): Promise<void>;
  /** Run the agent with the instructions the user has checked. */
  startPlan(): Promise<void>;
  stop(): void;
  newChat(): void;
  /** The user has seen how the last run ended. */
  clearOutcome(): void;
}

const THINK_KEY = "temaricad.agentThink";
const NOT_DESKTOP = "The agent can be started from the TemariCad desktop app. A web page can't start programs on your computer.";

const AUTO_KEY = "temaricad.agentAuto";

function saved(key: string, fallback: boolean): boolean {
  try {
    const v = globalThis.localStorage?.getItem(key);
    return v ? v === "on" : fallback;
  } catch {
    return fallback;
  }
}
function remember(key: string, on: boolean) {
  try {
    globalThis.localStorage?.setItem(key, on ? "on" : "off");
  } catch {
    /* storage unavailable */
  }
}

export const useAgentRun = create<AgentRunState>((set, get) => ({
  ...EMPTY_RUN,
  startedAt: 0,
  doingAt: 0,
  heardAt: 0,
  think: saved(THINK_KEY, true),
  auto: saved(AUTO_KEY, false),
  runToken: null,
  writing: false,
  problem: null,
  setThink(think) {
    remember(THINK_KEY, think);
    set({ think });
  },
  setAuto(auto) {
    remember(AUTO_KEY, auto);
    set({ auto });
  },
  async checkSetup() {
    if (!isTauri()) return set({ problem: NOT_DESKTOP });
    const { invoke } = await import("@tauri-apps/api/core");
    set({ problem: await invoke<string | null>("agent_problem").catch((e) => String(e)) });
  },
  async send(prompt, { full, groups, plan, mode = "draw" } = {}) {
    const text = prompt.trim();
    if (!text || get().phase !== "idle") return false;
    const writing = mode === "instructions";
    // Taken at once, so a second Enter can't start a second run.
    const now = Date.now();
    const runToken = crypto.randomUUID();
    noteRun(runToken, text);
    let first = 0;
    set((s) => {
      let v = add(s, { kind: "you", text });
      if (plan) v = add(v, { kind: "plan", text: plan });
      if (writing) v = add(v, { kind: "info", text: "Writing instructions for you to check. Nothing is drawn yet." });
      first = v.entries.at(-1)!.id;
      return { ...v, writing, phase: "starting", doing: "starting", ended: false, heard: false, outcome: "", turn: 0, startedAt: now, doingAt: now, heardAt: now, runToken };
    });
    await get().checkSetup();
    const { problem } = get();
    if (problem) {
      set((s) => ({ ...add(s, { kind: "error", text: problem }), writing: false, phase: "idle", doing: "", outcome: "failed" }));
      return false;
    }
    // The agent draws over the bridge; afterwards the bridge is as the user had it.
    const finish = () => useAgentBridge.getState().lend(false);
    useAgentBridge.getState().lend(true);
    try {
      const { invoke, Channel } = await import("@tauri-apps/api/core");
      const onEvent = new Channel<string>();
      onEvent.onmessage = (line) => {
        let ev: unknown;
        try {
          ev = JSON.parse(line);
        } catch {
          return; // not an event: something the program printed
        }
        const isExit = (ev as { type?: string } | null)?.type === "exit";
        if (isExit) finish();
        let planText: string | null = null;
        set((s) => {
          const next = timed(s, ev, Date.now());
          if (!writing || !isExit) return next;
          // That conversation was about writing, not drawing: the next message must not carry it on.
          if (next.outcome === "stopped" || next.outcome === "failed") return { ...next, writing: false, canResume: false };
          const written = writtenPlan(next.entries.filter((e) => e.id > first));
          if (written) {
            planText = written;
            return { ...next, writing: false, canResume: false };
          }
          // Fail atomically so queued messages stay held and notifications don't claim it finished.
          return { ...add(next, { kind: "error", text: "The model didn't write any instructions. Try again, or use a web AI." }), writing: false, canResume: false, outcome: "failed" };
        });
        if (planText !== null) useAgentPlan.getState().show({ task: text, text: planText, from: "local" });
      };
      const toolGroups = full ? groups : get().canResume ? followUpGroups(text, chatGroups) : toolGroupsFor(text, useDocumentStore.getState().doc);
      chatGroups = toolGroups;
      await invoke("agent_start", { prompt: full ?? text, think: get().think, resume: !full && get().canResume, mode, run: get().runToken, toolGroups, onEvent });
    } catch (e) {
      finish();
      set((s) => ({ ...add(s, { kind: "error", text: String(e) }), writing: false, phase: "idle", doing: "", outcome: "failed" }));
      return false;
    }
    // Stop works from here on, also while the agent is still starting up.
    if (get().phase === "starting") set({ phase: "working" });
    return true;
  },
  async writePlan(task) {
    let drawing: string;
    try {
      drawing = await describeDrawing();
    } catch (e) {
      set((s) => ({ ...add(s, { kind: "error", text: `Couldn't read the open drawing: ${(e as Error)?.message ?? e}` }), ...(s.phase === "idle" ? { outcome: "failed" } : {}) }));
      return;
    }
    await get().send(task, { mode: "instructions", full: localPrompt(task.trim(), drawing) });
  },
  async startPlan() {
    const { plan } = useAgentPlan.getState();
    if (!plan?.text.trim()) return;
    const text = plan.text.trim();
    const started = await get().send(plan.task, { full: runPrompt(plan.task.trim(), text), plan: text });
    // Kept when it didn't start, and when a newer one arrived meanwhile.
    if (started && useAgentPlan.getState().plan === plan) useAgentPlan.getState().close();
  },
  stop() {
    if (get().phase !== "working") return;
    set({ phase: "stopping", doing: "stopping", doingAt: Date.now() });
    useAgentBridge.getState().answer(false); // an open Allow/Deny question is answered by stopping
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke("agent_stop"));
  },
  newChat() {
    if (get().phase === "idle") set(EMPTY_RUN);
  },
  clearOutcome() {
    // It is set when the agent says it is done, a moment before its program ends. Until then it still decides what comes next.
    if (get().outcome && get().phase === "idle") set({ outcome: "" });
  },
}));

// Takes effect mid-run too.
useAgentRun.subscribe((s) => {
  const unattendedRun = s.auto && s.phase !== "idle" ? s.runToken : null;
  if (useAgentBridge.getState().unattendedRun !== unattendedRun) useAgentBridge.setState({ unattendedRun });
  const planningRun = s.writing && s.phase !== "idle" ? s.runToken : null;
  if (useAgentBridge.getState().planningRun !== planningRun) useAgentBridge.setState({ planningRun });
});

// After a reload this page knows nothing about a run that is still going (and the drawing was reset): end it.
if (isTauri()) void import("@tauri-apps/api/core").then(({ invoke }) => invoke("agent_stop"));
