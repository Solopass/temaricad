// Terminal-style strip under the drawing: ask the local agent for something and
// watch it think and work.
import { memo, useEffect, useRef, useState } from "react";
import { describeArgs, useAgentRun, type Entry } from "../agent/agentRun";
import { useAgentPlan } from "../agent/agentPlan";
import { askAgent, sendNext, unqueue, useAgentQueue } from "../agent/agentQueue";
import { AgentPlanCard } from "./AgentPlanCard";
import { undoAgentRun, useUndoableRun } from "../agent/undoRun";
import { AgentStatusLine } from "./AgentBridgePanel";
import { matchShortcut, shortcutText } from "../input/keymap";

const openAgentSettings = () => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "agent.settings" }));

const HEIGHT_KEY = "temaricad.agentPanel.height";
const MIN_H = 110;
const DEFAULT_H = 220;

function savedHeight(): number {
  try {
    return Math.max(MIN_H, Number(localStorage.getItem(HEIGHT_KEY)) || DEFAULT_H);
  } catch {
    return DEFAULT_H;
  }
}

const pretty = (s: string) => {
  try {
    return JSON.stringify(JSON.parse(s), null, 1).slice(0, 8000);
  } catch {
    return s.slice(0, 8000);
  }
};

const MARK = { running: "…", ok: "ok", failed: "failed", stopped: "stopped" } as const;

const Line = memo(function Line({ e }: { e: Entry }) {
  if (e.kind === "step")
    return (
      <details className={`agent-step ${e.state}`}>
        <summary>
          <span className="agent-tool">{e.tool}</span>
          <span className="agent-args">{describeArgs(e.args)}</span>
          <span className="agent-mark">{MARK[e.state]}</span>
        </summary>
        <pre>{pretty(e.args)}</pre>
        {e.result !== null && <pre>{pretty(e.result)}</pre>}
      </details>
    );
  if (e.kind === "plan")
    return (
      <details className="agent-step">
        <summary>Instructions</summary>
        <pre>{e.text}</pre>
      </details>
    );
  return (
    <div className={`agent-${e.kind}`}>
      {e.kind === "you" && "> "}
      {e.text}
    </div>
  );
});

export function AgentPanel({ onClose }: { onClose(): void }) {
  const { entries, phase, problem, canResume, auto, stop, newChat, checkSetup } = useAgentRun();
  const [height, setHeight] = useState(savedHeight);
  const [draft, setDraft] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const busy = phase !== "idle";
  const { on: planFirst, plan, setOn } = useAgentPlan();
  const queue = useAgentQueue((s) => s.items);
  const card = !!plan && !busy;
  const undoable = useUndoableRun();

  useEffect(() => {
    void checkSetup();
    // Opened by itself for instructions that just came in: the user may be drawing, so leave the keys alone.
    if (!useAgentPlan.getState().plan) input.current?.focus();
  }, [checkSetup]);

  // Follow the newest line unless the user scrolled up to read.
  useEffect(() => {
    if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [entries, height, card]);

  const dragCleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => { dragCleanup.current?.(); }, []);

  const drag = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    dragCleanup.current?.();
    const el = ev.currentTarget;
    const from = ev.clientY;
    const start = height;
    let h = height;
    const id = ev.pointerId;
    try {
      el.setPointerCapture(id);
    } catch {
      /* the pointer is already gone, or capture is not supported */
    }
    const move = (m: PointerEvent) => {
      if (m.pointerId !== id) return;
      h = Math.round(Math.max(MIN_H, Math.min(window.innerHeight * 0.7, start + from - m.clientY)));
      setHeight(h);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      el.removeEventListener("lostpointercapture", done);
      if (dragCleanup.current === cleanup) dragCleanup.current = null;
    };
    const done = (d: PointerEvent) => {
      if (d.pointerId !== id) return;
      cleanup();
      try {
        localStorage.setItem(HEIGHT_KEY, String(h));
      } catch {
        /* storage unavailable */
      }
    };
    dragCleanup.current = cleanup;
    // On the window, so the drag also works and ends when capture is not available.
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
    el.addEventListener("lostpointercapture", done);
  };

  const submit = () => {
    if (!draft.trim()) return;
    stick.current = true;
    askAgent(draft);
    setDraft("");
  };

  return (
    <section
      className="agent-panel"
      style={{ height, maxHeight: "70vh" }}
      aria-label="Agent"
      // Keys used here (copying from the log, say) must not act on the drawing. Alt keys still toggle panels.
      onKeyDown={(ev) => {
        if (!ev.altKey) ev.stopPropagation();
        else if (matchShortcut(ev)?.id === "window.agent") {
          // The drawing ignores keys typed in a text field, so the panel closes itself.
          ev.preventDefault();
          ev.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="agent-grip" onPointerDown={drag} title="Drag to resize" />
      <div className="agent-bar">
        <b>Agent</b>
        <span className="flex min-w-0 flex-1 items-center">{busy && <AgentStatusLine />}</span>
        <label className="shrink-0" title="Before it draws, get step-by-step instructions from a web AI or your local model, and check them.">
          <input type="checkbox" checked={planFirst} onChange={(e) => setOn(e.target.checked)} /> Instructions first
        </label>
        <button className="mac-btn" disabled={!undoable} onClick={() => void undoAgentRun()} title="Take back everything the agent did in its last run. Asks first, and Redo brings it back.">
          Undo Run…
        </button>
        {auto && (
          <button className="shrink-0 underline" onClick={openAgentSettings} title="The agent may save and delete without asking you. Click to change it.">
            May save &amp; delete
          </button>
        )}
        <button className="mac-btn" onClick={openAgentSettings}>
          Settings…
        </button>
        <button className="mac-btn" disabled={busy || !entries.length} onClick={newChat} title="Forget this conversation. The drawing stays.">
          New Chat
        </button>
        <button className="mac-btn" disabled={phase !== "working"} onClick={stop}>
          {phase === "stopping" ? "Stopping…" : "Stop"}
        </button>
        <button className="mac-btn" onClick={onClose} title={`Hide (${shortcutText("window.agent")}). A run keeps going.`}>
          Hide
        </button>
      </div>
      {card && <AgentPlanCard />}
      <div
        ref={log}
        hidden={card}
        className="agent-log"
        tabIndex={0}
        role="log"
        aria-label="Agent log"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {!entries.length && <div className="agent-info">{problem ?? "Say what to draw, for example: a 120 x 60 mm plate with a 10 mm hole in each corner."}</div>}
        {entries.map((e) => (
          <Line key={e.id} e={e} />
        ))}
      </div>
      {plan && busy && <div className="agent-info px-[10px] py-1">Instructions are waiting for you to check. They open here when this run ends.</div>}
      {queue.length > 0 && (
        <div className="agent-queue">
          <ol aria-label="Messages waiting">
            {queue.map((m) => (
              <li key={m.id}>
                <span className="min-w-0 truncate" title={m.text}>
                  Next: {m.text}
                </span>
                <button onClick={() => unqueue(m.id)} aria-label={`Remove: ${m.text}`} title="Remove">
                  ×
                </button>
              </li>
            ))}
          </ol>
          {!busy && !card && (
            <div>
              On hold until you send it. <button onClick={sendNext}>Send next</button>
            </div>
          )}
        </div>
      )}
      <div className="agent-input" hidden={card}>
        <b>&gt;</b>
        <textarea
          ref={input}
          rows={1}
          value={draft}
          aria-label="Message to the agent"
          placeholder={busy ? "Working… your next message will wait its turn" : planFirst ? "What should the instructions be for?" : canResume ? "Ask for a change, or something new" : "What should it draw?"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") e.currentTarget.blur();
            else if (e.key === "ArrowUp" && !draft && queue.length) {
              // Back into the box, to change it before it is sent.
              e.preventDefault();
              setDraft(unqueue(queue[queue.length - 1].id));
            } else if (e.key === "ArrowUp" && !draft) {
              const last = entries.filter((x) => x.kind === "you").at(-1);
              if (last?.kind === "you") {
                e.preventDefault();
                setDraft(last.text);
              }
            }
          }}
        />
        <button className="mac-btn" disabled={!draft.trim()} onClick={submit}>
          {busy ? "Queue" : planFirst ? "Next" : "Send"}
        </button>
      </div>
    </section>
  );
}
