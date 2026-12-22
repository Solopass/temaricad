// Messages the user lines up while the agent works. Each starts when the run before it has finished
// well. After a stop, a failure or a cut-off answer they wait: they were written expecting that run to work.
import { create } from "zustand";
import { useAgentPlan } from "./agentPlan";
import { useAgentRun } from "./agentRun";

export interface QueuedMessage {
  id: number;
  text: string;
}

export const useAgentQueue = create<{ items: QueuedMessage[] }>(() => ({ items: [] }));

let seq = 0;

function start(text: string) {
  const plan = useAgentPlan.getState();
  if (!plan.on) void useAgentRun.getState().send(text);
  else if (plan.writer === "local") void useAgentRun.getState().writePlan(text);
  else plan.show({ task: text.trim(), from: "web" });
}

/** Give the agent a message: now, or in its turn when it is working. */
export function askAgent(text: string) {
  if (!text.trim()) return;
  if (useAgentRun.getState().phase === "idle") start(text);
  else useAgentQueue.setState((s) => ({ items: [...s.items, { id: ++seq, text: text.trim() }] }));
}

/** Take a message out of the line. Returns its text. */
export function unqueue(id: number): string {
  const { items } = useAgentQueue.getState();
  useAgentQueue.setState({ items: items.filter((m) => m.id !== id) });
  return items.find((m) => m.id === id)?.text ?? "";
}

/** Start the first message in line, unless the agent is busy or instructions are open for checking. */
export function sendNext() {
  const [first] = useAgentQueue.getState().items;
  if (!first || useAgentRun.getState().phase !== "idle" || useAgentPlan.getState().plan) return;
  start(unqueue(first.id));
}

useAgentRun.subscribe((s, prev) => {
  if (s.phase !== "idle" || prev.phase === "idle") return;
  // Stop was pressed just as the run ended by itself: the user still wants things to stop.
  if (s.outcome !== "finished" || prev.phase === "stopping") return;
  // After the code that ended the run is through: it may still open instructions to check.
  queueMicrotask(sendNext);
});
