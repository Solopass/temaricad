// Window ▸ Agent Settings. Everything about the agent that is a choice, in one place. Changes apply at once.
import { type ReactNode, useEffect, useState } from "react";
import { useAgentNotify } from "../agent/agentNotify";
import { useAgentPlan } from "../agent/agentPlan";
import { useAgentRun } from "../agent/agentRun";
import { useAgentBridge } from "../agent/bridgeClient";
import { useEscape } from "./useEscape";

export function openAgentSettings() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "agent.settings" }));
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="border border-black px-3 pt-1 pb-2">
      <legend className="px-1 font-bold">{title}</legend>
      <div className="flex flex-col gap-2">{children}</div>
    </fieldset>
  );
}

function Check({ label, note, checked, disabled, onChange }: { label: string; note?: string; checked: boolean; disabled?: boolean; onChange(on: boolean): void }) {
  return (
    <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-[2px]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {note && <span className="block text-[11px] text-[#444]">{note}</span>}
      </span>
    </label>
  );
}

/** Focus without scrolling the top of a tall window out of sight. */
const focusQuietly = (el: HTMLElement | null) => el?.focus({ preventScroll: true });

const LINK = { off: "Off", connecting: "Connecting", waiting: "On, waiting for an AI to connect", connected: "On and connected" } as const;

export function AgentSettingsDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const { think, auto, problem, phase, setThink, setAuto, checkSetup } = useAgentRun();
  const bridge = useAgentBridge();
  const plan = useAgentPlan();
  const notify = useAgentNotify();
  const [checked, setChecked] = useState(false);
  const busy = phase !== "idle";
  useEffect(() => {
    void checkSetup().then(() => setChecked(true));
  }, [checkSetup]);

  return (
    // Above the Agent panel, which can cover most of the window.
    <div className="fixed inset-0 z-[72] flex items-start justify-center bg-black/10 pt-12" onPointerDown={onClose}>
      <div className="mac-frame p-[3px]" role="dialog" aria-modal="true" aria-label="Agent Settings" style={{ outline: "1px solid #000", outlineOffset: -4 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="flex max-h-[80vh] w-[440px] max-w-[92vw] flex-col gap-3 overflow-y-auto p-4 text-[12px]">
          <b>Agent Settings</b>
          <Section title="Instructions first">
            <Check
              label="Get instructions before each run"
              note="A stronger AI works out the steps, you check them, and your local agent draws them. Your request opens a card instead of starting the agent."
              checked={plan.on}
              onChange={plan.setOn}
            />
            <div role="radiogroup" aria-label="Who writes them" className="flex flex-col gap-2">
              {(
                [
                  ["web", "A web AI writes them", "Copy a prompt into any web AI and paste its answer back. The prompt describes the open drawing."],
                  ["local", "My local model writes them", "Nothing leaves this computer. It writes first, then draws once you have checked."],
                ] as const
              ).map(([id, label, note]) => (
                <label key={id} className="flex items-start gap-2">
                  <input type="radio" name="agent-plan-writer" className="mt-[2px]" checked={plan.writer === id} disabled={!plan.on} onChange={() => plan.setWriter(id)} />
                  <span>
                    {label}
                    <span className="block text-[11px] text-[#444]">{note}</span>
                  </span>
                </label>
              ))}
            </div>
          </Section>
          <Section title="While it works">
            <Check label="Think before each step" note="You can watch it think. Runs take longer." checked={think} disabled={busy} onChange={setThink} />
            <Check
              label="Allow save & delete without asking"
              note="It can delete objects in this drawing, save over the file it is working on, and replace or delete files it made itself. Your other files stay safe, and replaced or deleted files are kept in the .old folder."
              checked={auto}
              onChange={setAuto}
            />
            <Check
              label="Notify me when it is done or needs me"
              note="A desktop notification when a run ends or waits for Allow or Deny, only while another window is in front."
              checked={notify.on}
              onChange={notify.setOn}
            />
          </Section>
          <Section title="Your local agent">
            <p role="status">{!checked ? "Checking…" : (problem ?? "Set up and ready.")}</p>
            <p className="text-[11px] text-[#444]">The program TemariCad starts is named in agent.json, in the .temaricad folder of your user folder. The Guide (F1) shows what goes in it.</p>
          </Section>
          <Section title="Other AIs (Claude or any MCP client)">
            <Check
              label="Let a connected AI use this drawing (Agent Bridge)"
              note={`${LINK[bridge.status]}. The AI starts the bridge with: bun bridge/temaricad-mcp.ts`}
              checked={bridge.enabled}
              disabled={busy}
              onChange={bridge.setEnabled}
            />
            <p className="text-[11px] text-[#444]">It can draw by itself, or send instructions for your local agent. Those always wait in the Agent panel until you start them.</p>
          </Section>
          <div className="flex justify-end">
            <button className="mac-btn" ref={focusQuietly} style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
