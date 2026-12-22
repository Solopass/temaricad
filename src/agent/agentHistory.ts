// Which undo steps belong to which agent run, so a whole run can be undone at once.
// A run is one message in the Agent panel. An agent started elsewhere doesn't say when it
// starts or ends, so for it a long pause begins a new run.
import type { Patch } from "../state/ops";
import { AGENT_LABEL } from "./toolDefs";

const OUTSIDE_PAUSE = 5 * 60_000;

/** Kept beside the steps, not in them: undo and redo pass the same step objects around. */
const runOf = new WeakMap<Patch, string>();
const prompts = new Map<string, string>();
let outside = { n: 0, at: -Infinity };

/** The Agent panel starts a run. */
export function noteRun(run: string, prompt: string) {
  prompts.set(run, prompt);
}

/** A tool call ended: the agent's steps that belong to no run yet are this run's. Returns those steps. */
export function markSteps(run: string | null, stack: readonly Patch[], now = Date.now()): Patch[] {
  if (run === null) outside = { n: now - outside.at > OUTSIDE_PAUSE ? outside.n + 1 : outside.n, at: now };
  const id = run ?? `outside ${outside.n}`;
  const fresh: Patch[] = [];
  for (let i = stack.length - 1; i >= 0 && !runOf.has(stack[i]); i--) if (stack[i].label.startsWith(AGENT_LABEL)) fresh.unshift(stack[i]);
  for (const p of fresh) runOf.set(p, id);
  return fresh;
}

export interface LastRun {
  /** What the user asked for, when it was asked in the panel. */
  prompt: string;
  /** Undo steps from the run's first one up to now. */
  steps: number;
  /** How many of those are not the run's own: changes made during or after it. */
  others: number;
}

/** The latest run that still has something to undo. */
export function lastRun(stack: readonly Patch[]): LastRun | null {
  const run = [...stack].reverse().find((p) => runOf.has(p));
  if (!run) return null;
  const id = runOf.get(run)!;
  const since = stack.slice(stack.findIndex((p) => runOf.get(p) === id));
  return { prompt: prompts.get(id) ?? "", steps: since.length, others: since.filter((p) => runOf.get(p) !== id).length };
}
