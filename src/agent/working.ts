import { answerAgentBusy } from "../state/agentBusy";
import { useAgentRun } from "./agentRun";
import { useAgentBridge } from "./bridgeClient";

/** An agent is changing the drawing right now. */
export const agentWorking = () => useAgentRun.getState().phase !== "idle" || useAgentBridge.getState().steps.some((s) => s.state === "running");

answerAgentBusy(agentWorking);
