// Agent status: the badge at the top right says what the agent is doing and for how long, and
// opens a list of its latest steps. Also the Allow/Deny box for destructive agent actions.
import { useEffect, useState } from "react";
import { useAgentRun } from "../agent/agentRun";
import { type AgentStatus, agentStatus, elapsed } from "../agent/agentStatus";
import { useAgentBridge } from "../agent/bridgeClient";
import { useEscape } from "./useEscape";

const DOT: Record<AgentStatus["tone"], string> = { busy: "#1a9c3a", ready: "#1a9c3a", waiting: "#c98a00", attention: "#c0261c" };
const MARK = { running: "…", ok: "✓", failed: "✗" } as const;

/** The status, refreshed every second while there is one, so the user can see time passing. */
function useAgentStatus(): { status: AgentStatus | null; now: number } {
  const run = useAgentRun();
  const bridge = useAgentBridge();
  const [, tick] = useState(0);
  const now = Date.now();
  const status = agentStatus(run, { enabled: bridge.enabled, status: bridge.status, steps: bridge.steps, asking: bridge.confirm !== null }, now);
  const live = run.phase !== "idle" || bridge.enabled;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [live]);
  return { status, now };
}

function StatusLine({ status, prefix = "", live }: { status: AgentStatus; prefix?: string; live?: boolean }) {
  const moving = status.tone === "busy" || status.tone === "waiting";
  return (
    <>
      <span className={`agent-dot shrink-0 ${moving ? "" : "still"}`} style={{ background: DOT[status.tone] }} />
      <span role={live ? "status" : undefined} className="min-w-0 truncate">
        {prefix}
        {status.text}
      </span>
      {/* Outside the live region: a screen reader must not read every second. */}
      <span className="shrink-0 whitespace-pre">
        {status.time && ` · ${status.time}`}
        {status.progress && ` · ${status.progress}`}
      </span>
    </>
  );
}

/** What the agent is doing, for the Agent panel's bar. */
export function AgentStatusLine() {
  const { status } = useAgentStatus();
  return status && <StatusLine status={status} live />;
}

function Badge({ panelOpen }: { panelOpen: boolean }) {
  const { status, now } = useAgentStatus();
  const { enabled, status: link, calls, steps, setEnabled } = useAgentBridge();
  const { phase, startedAt, outcome, stop, clearOutcome } = useAgentRun();
  const [open, setOpen] = useState(false);
  const running = phase !== "idle";
  // With the panel open, its log already says how the run ended.
  useEffect(() => {
    if (panelOpen && outcome && !running) clearOutcome();
  }, [panelOpen, outcome, running, clearOutcome]);
  const hidden = !status || (!running && !enabled && panelOpen);
  useEffect(() => {
    if (hidden) setOpen(false);
  }, [hidden]);
  if (hidden) return null;

  return (
    <div className="fixed top-[3px] right-2 z-[55] flex max-w-[46vw] flex-col items-end text-[11px]">
      {/* Read aloud from here: a live region inside a button would take the button's name away. */}
      <span role="status" className="sr-only">
        Agent: {status.text}
      </span>
      <button
        className="flex max-w-full items-center border border-black bg-white px-2"
        title="What the agent is doing. Click for its latest steps."
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <StatusLine status={status} prefix="Agent: " />
      </button>
      {open && (
        <div className="mac-frame mt-1 w-[320px] max-w-full p-2" role="region" aria-label="Agent status">
          <div className="break-words">
            {status.text}
            {status.time && ` · ${status.time}`}
          </div>
          {running && (
            <div>
              {status.progress && `${status.progress} · `}
              {elapsed(now - startedAt)} in all
            </div>
          )}
          {!running && enabled && link === "connected" && <div className="text-[#555]">TemariCad hears from this agent only when it does something in the drawing.</div>}
          {!running && enabled && link !== "connected" && <div className="text-[#555]">Start your agent program. TemariCad keeps trying to reach it.</div>}
          {steps.length > 0 && (
            <ol className="mt-1 border-t border-dotted border-black pt-1" aria-label="Latest steps">
              {steps.map((s) => (
                <li key={`${s.id} ${s.at}`}>
                  <div className="flex gap-2">
                    <span className="w-3 shrink-0" aria-label={s.state}>
                      {MARK[s.state]}
                    </span>
                    <span className="min-w-0 flex-1 break-words">{s.text}</span>
                    <span className="shrink-0 text-[#555]">{s.state === "running" ? elapsed(now - s.at) : `${elapsed(now - s.endedAt)} ago`}</span>
                  </div>
                  {s.error && <div className="line-clamp-3 pl-5 break-words text-[#c0261c]">{s.error}</div>}
                </li>
              ))}
            </ol>
          )}
          {calls > steps.length && <div className="text-[#555]">{calls} steps so far</div>}
          <div className="mt-2 flex justify-end gap-2">
            {!panelOpen && (running || outcome) && (
              <button className="mac-btn" onClick={() => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "window.agent" }))}>
                Show Agent
              </button>
            )}
            {running ? (
              <button className="mac-btn" disabled={phase !== "working"} onClick={stop}>
                {phase === "stopping" ? "Stopping…" : "Stop"}
              </button>
            ) : enabled ? (
              <button className="mac-btn" onClick={() => setEnabled(false)}>
                Turn Off Bridge
              </button>
            ) : (
              <button className="mac-btn" onClick={clearOutcome}>
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function AgentBridgePanel({ panelOpen = false }: { panelOpen?: boolean }) {
  const confirm = useAgentBridge((s) => s.confirm);
  const answer = useAgentBridge((s) => s.answer);
  useEscape(() => answer(false), !!confirm);

  return (
    <>
      <Badge panelOpen={panelOpen} />
      {confirm && (
        <div className="fixed inset-0 z-[70] flex items-start justify-center bg-black/10 pt-24">
          <div className="mac-frame p-[3px]" style={{ outline: "1px solid #000", outlineOffset: -4 }} role="alertdialog" aria-label="Agent request">
            <div className="max-w-[360px] p-4">
              <b className="mb-2 block">Agent request</b>
              <p>{confirm.message}</p>
              <div className="mt-4 flex justify-end gap-3">
                <button className="mac-btn" onClick={() => answer(false)}>
                  Deny
                </button>
                <button className="mac-btn" style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={() => answer(true)}>
                  Allow
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
