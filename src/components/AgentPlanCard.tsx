// Instructions first: get them from an AI, check them, then start the local agent with them.
// Takes the place of the log and the input box while it is open.
import { useEffect, useRef, useState } from "react";
import { describeDrawing, useAgentPlan } from "../agent/agentPlan";
import { useAgentRun } from "../agent/agentRun";
import { cleanInstructions, fitsRequest, runPrompt, webPrompt } from "../agent/instructions";

const SOURCE = {
  web: "Paste the web AI's answer below, check it, then start.",
  local: "Your local model wrote this. Check it, change what you like, then start.",
  connected: "A connected AI sent this. Check it, change what you like, then start.",
} as const;

export function AgentPlanCard() {
  const { plan, edit, close } = useAgentPlan();
  const { startPlan, writePlan, send, problem } = useAgentRun();
  const [copied, setCopied] = useState(false);
  /** The prompt, shown for copying by hand when the clipboard is not available. */
  const [byHand, setByHand] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const task = plan?.task ?? "";
  useEffect(() => {
    setCopied(false);
    setByHand(null);
    setCopyError(null);
  }, [task]);
  if (!plan) return null;
  const ready = !!plan.text.trim() && !!task.trim();
  const fits = fitsRequest(runPrompt(task, plan.text));

  const copy = async () => {
    setCopyError(null);
    let prompt: string;
    try {
      prompt = webPrompt(task.trim(), await describeDrawing());
    } catch (e) {
      setCopyError(`Couldn't read the open drawing: ${(e as Error)?.message ?? e}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setByHand(null);
      box.current?.focus();
    } catch {
      setByHand(prompt);
    }
  };

  return (
    <div className="agent-plan" role="region" aria-label="Instructions">
      <label className="flex items-center gap-2">
        <b>Task</b>
        <input className="mac-field min-w-0 flex-1" value={task} aria-label="Task" onChange={(e) => edit({ task: e.target.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button className="mac-btn" disabled={!task.trim()} onClick={() => void copy()} title="Includes a description of the open drawing, so the AI knows what is there.">
          Copy Prompt
        </button>
        <span role="status">{copied ? "Copied. Paste it into any web AI, then paste its answer below." : plan.text ? SOURCE[plan.from] : "Copy the prompt into any web AI, then paste its answer below."}</span>
      </div>
      {byHand !== null && (
        <label className="flex flex-col gap-1">
          Copying didn't work. Select this and copy it yourself:
          <textarea className="mac-field h-[60px] font-mono" readOnly value={byHand} aria-label="Prompt to copy" onFocus={(e) => e.target.select()} />
        </label>
      )}
      <textarea
        ref={box}
        className="mac-field min-h-[60px] flex-1 resize-none font-mono"
        value={plan.text}
        aria-label="Instructions"
        placeholder="1. …"
        onChange={(e) => edit({ text: e.target.value })}
        onPaste={(e) => {
          // A pasted answer fills an empty box without the code fence web AIs put around it.
          const text = e.clipboardData.getData("text");
          if (plan.text || !text) return;
          e.preventDefault();
          edit({ text: cleanInstructions(text) });
        }}
      />
      {!fits && <p className="text-[#c0261c]">These instructions are too long for the agent. Shorten them, or start with the first part.</p>}
      {copyError && <p className="text-[#c0261c]">{copyError}</p>}
      {problem && <p className="text-[#c0261c]">{problem}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button className="mac-btn" onClick={close}>
          Cancel
        </button>
        <button className="mac-btn" disabled={!task.trim() || !!problem} title="Start without instructions" onClick={() => void send(task).then((ok) => ok && close())}>
          Skip Instructions
        </button>
        <button className="mac-btn" disabled={!task.trim() || !!problem} title={plan.text ? "Replaces the text above" : undefined} onClick={() => void writePlan(task)}>
          Let Local AI Write Them
        </button>
        <button className="mac-btn" disabled={!ready || !fits || !!problem} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={() => void startPlan()}>
          Start Agent
        </button>
      </div>
    </div>
  );
}
