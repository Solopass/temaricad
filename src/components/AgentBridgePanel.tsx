// Agent Bridge UI: a status badge while it is on, and the Allow/Deny box for
// destructive agent actions.
import { useEffect } from "react";
import { useAgentBridge } from "../agent/bridgeClient";

const LABEL = { off: "", connecting: "connecting…", connected: "connected", waiting: "waiting for bridge" } as const;

export function AgentBridgePanel() {
  const { enabled, status, calls, confirm, answer, setEnabled } = useAgentBridge();
  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") answer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm, answer]);

  return (
    <>
      {enabled && (
        <button
          className="fixed right-2 top-[3px] z-[55] flex items-center gap-1 border border-black bg-white px-2 text-[11px]"
          title="Agent Bridge: a local AI agent can draw in this window. Click to turn it off."
          onClick={() => setEnabled(false)}
        >
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: status === "connected" ? "#1a9c3a" : "#c98a00" }} />
          Agent {LABEL[status]}
          {calls > 0 && ` · ${calls}`}
        </button>
      )}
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
