// Whether an AI is drawing right now, for the file commands. src/agent/working.ts answers: this file is here because
// the agent's code imports the file commands, and not the other way round.
import { postNotice } from "./notices";

let ask: () => boolean = () => false;
export const answerAgentBusy = (fn: () => boolean) => {
  ask = fn;
};

/** The open drawing must not be swapped under an agent: the rest of its work would land in the other one. Says so. */
export function agentKeepsDrawing(action: string): boolean {
  if (!ask()) return false;
  postNotice(`An agent is drawing. Stop it or let it finish, then ${action}.`, "error");
  return true;
}
