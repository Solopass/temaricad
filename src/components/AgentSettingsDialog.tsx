// Window ▸ Agent Settings. Everything about the agent that is a choice, in one place. Changes apply at once.
import { type ReactNode, useEffect, useState } from "react";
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

const LINK = { off: "Off", connecting: "Connecting", waiting: "On, waiting for an AI to connect", connected: "On and connected" } as const;

export function AgentSettingsDialog({ onClose }: { onClose(): void }) {
  useEscape(onClose);
  const { think, auto, problem, phase, setThink, setAuto, checkSetup } = useAgentRun();
  const bridge = useAgentBridge();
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
          <Section title="While it works">
            <Check label="Think before each step" note="You can watch it think. Runs take longer." checked={think} disabled={busy} onChange={setThink} />
            <Check
              label="Allow save & delete without asking"
              note="It can delete objects in this drawing, save over the file it is working on, and replace or delete files it made itself. Your other files stay safe, and replaced or deleted files are kept in the .old folder."
              checked={auto}
              onChange={setAuto}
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
          </Section>
          <div className="flex justify-end">
            <button className="mac-btn" autoFocus style={{ boxShadow: "0 0 0 2px #fff, 0 0 0 3px #000" }} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
