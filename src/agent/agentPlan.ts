// "Instructions first": the instructions waiting for the user's check, and who writes them.
// Starting a run with them is agentRun.ts's job.
import { create } from "zustand";
import { cleanInstructions, fitsRequest, runPrompt } from "./instructions";

export type PlanWriter = "web" | "local";

export interface Plan {
  task: string;
  text: string;
  /** Where the text came from. "web" is also an empty card, waiting for a paste. */
  from: PlanWriter | "connected";
  /** The user typed or pasted here, so nothing may replace it. */
  edited: boolean;
}

interface PlanState {
  /** Ask for instructions before every run. */
  on: boolean;
  writer: PlanWriter;
  plan: Plan | null;
  /** Goes up when a connected AI sends instructions, so the app can open the panel. */
  offers: number;
  setOn(on: boolean): void;
  setWriter(w: PlanWriter): void;
  show(plan: Pick<Plan, "task" | "from"> & { text?: string }): void;
  edit(change: Partial<Pick<Plan, "task" | "text">>): void;
  close(): void;
}

const ON_KEY = "temaricad.agentPlan";
const WRITER_KEY = "temaricad.agentPlanWriter";
const read = (key: string) => {
  try {
    return globalThis.localStorage?.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, v: string) => {
  try {
    globalThis.localStorage?.setItem(key, v);
  } catch {
    /* storage unavailable */
  }
};

export const useAgentPlan = create<PlanState>((set) => ({
  on: read(ON_KEY) === "on",
  writer: read(WRITER_KEY) === "local" ? "local" : "web",
  plan: null,
  offers: 0,
  setOn(on) {
    write(ON_KEY, on ? "on" : "off");
    set({ on });
  },
  setWriter(writer) {
    write(WRITER_KEY, writer);
    set({ writer });
  },
  show: ({ task, from, text = "" }) => set({ plan: { task, from, text, edited: false } }),
  edit: (change) => set((s) => (s.plan ? { plan: { ...s.plan, ...change, edited: true } } : s)),
  close: () => set({ plan: null }),
}));

/**
 * Instructions from an AI connected over MCP. They only wait for the user's check: nothing runs.
 * Throws, with words for that AI, when they can't be taken.
 */
export function offerInstructions(taskArg: unknown, textArg: unknown): { shown: true; note: string } {
  const task = typeof taskArg === "string" ? taskArg.trim() : "";
  const text = typeof textArg === "string" ? cleanInstructions(textArg) : "";
  if (!task || task.length > 2000) throw new Error("'task' must say in a sentence or two what to draw (max 2000 characters).");
  if (!text) throw new Error("'instructions' must be the steps to follow, as text.");
  const s = useAgentPlan.getState();
  // A card still waiting for its text keeps the task the user typed.
  const waiting = s.plan && !s.plan.text.trim() ? s.plan : null;
  if (!fitsRequest(runPrompt(waiting?.task ?? task, text))) throw new Error("The instructions are too long for the local agent. Keep them under 1500 words, or send the first part only.");
  if (s.plan && !waiting && (s.plan.edited || s.plan.from !== "connected")) throw new Error("The user is still checking other instructions in the Agent panel. Ask them to start or cancel those first.");
  useAgentPlan.setState({ plan: { task: waiting?.task ?? task, text, from: "connected", edited: false }, offers: s.offers + 1 });
  return { shown: true, note: "The user now sees the instructions in TemariCad's Agent panel. The local agent draws them once the user has checked them and pressed Start. Don't draw them yourself." };
}

const MAX_DRAWING = 9000;
const quiet = { confirm: async () => false, zoomFit() {} };

/** The open drawing in a few thousand characters, for an AI that can't see it. */
export async function describeDrawing(): Promise<string> {
  const { runAgentTool } = await import("./tools");
  const info = (await runAgentTool("get_drawing_info", {}, quiet)) as { entityCount: number };
  const { total, entities } = (await runAgentTool("list_entities", { limit: 200 }, quiet)) as { total: number; entities: unknown[] };
  const head = JSON.stringify(info).slice(0, MAX_DRAWING / 2);
  if (!total) return `It is empty.\n${head}`;
  const lines: string[] = [];
  let size = head.length;
  for (const e of entities) {
    const line = JSON.stringify(e);
    if (size + line.length > MAX_DRAWING) break;
    lines.push(line);
    size += line.length + 1;
  }
  const more = total - lines.length;
  return `${head}\nIts objects, lengths in mm:\n${lines.join("\n")}${more ? `\n(${more} more not listed)` : ""}`;
}
