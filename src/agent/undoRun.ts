// Edit > Undo Agent Run and the panel's Undo Run button.
import { viewportRef } from "../canvas/controller";
import { askConfirm } from "../state/dialogs";
import { postNotice } from "../state/notices";
import { useDocumentStore } from "../state/useDocumentStore";
import { type LastRun, lastRun } from "./agentHistory";
import { useAgentRun } from "./agentRun";
import { useAgentBridge } from "./bridgeClient";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function undoRunQuestion(r: LastRun): string {
  const prompt = r.prompt.replace(/\s+/g, " ");
  const what = prompt ? `for “${prompt.length > 80 ? `${prompt.slice(0, 79)}…` : prompt}”` : "in its last run";
  return [
    `Undo everything the agent did ${what}? That is ${count(r.steps - r.others, "step")}.`,
    ...(r.others ? [`This also undoes ${count(r.others, "other change")} made to the drawing since that run started.`] : []),
    "Redo brings it all back, as long as you don't change the drawing first. Files it saved stay as they are.",
  ].join("\n\n");
}

/** An agent is changing the drawing right now. */
const working = () => useAgentRun.getState().phase !== "idle" || useAgentBridge.getState().steps.some((s) => s.state === "running");

/** The run that can be undone now, or null. For buttons and menus. */
export function useUndoableRun(): LastRun | null {
  const stack = useDocumentStore((s) => s.undoStack);
  const running = useAgentRun((s) => s.phase !== "idle");
  const step = useAgentBridge((s) => s.steps.some((x) => x.state === "running"));
  return running || step ? null : lastRun(stack);
}

/** Ask, then undo the agent's last run in one go. */
export async function undoAgentRun(): Promise<void> {
  const before = useDocumentStore.getState().undoStack;
  const run = lastRun(before);
  if (!run || working()) return;
  if (!(await askConfirm(undoRunQuestion(run), "Undo Run", { careful: true }))) return;
  // An agent, or a save-and-reload, may have moved on while the question was open.
  if (working() || useDocumentStore.getState().undoStack !== before) return postNotice("The drawing changed in the meantime, so nothing was undone. Try again.", "error");
  viewportRef.current?.cancelCurrentTool();
  useDocumentStore.getState().undoSteps(run.steps);
  postNotice("The agent's run is undone. Redo brings it back.");
}
