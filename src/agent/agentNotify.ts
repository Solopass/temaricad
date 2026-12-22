// Tells the user when the agent is done or needs them, while TemariCad is not the window in front:
// a desktop notification, and in the desktop app a flashing taskbar button.
import { create } from "zustand";
import { isTauri } from "../io/platform";
import { useAgentPlan } from "./agentPlan";
import { useAgentQueue } from "./agentQueue";
import { useAgentRun } from "./agentRun";
import { useAgentBridge } from "./bridgeClient";

const KEY = "temaricad.agentNotify";
/** Long enough for a waiting message to start the next run, which means it isn't over yet. */
const SETTLE = 500;

function savedOn(): boolean {
  try {
    return globalThis.localStorage?.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

interface NotifyState {
  on: boolean;
  setOn(on: boolean): void;
}

export const useAgentNotify = create<NotifyState>((set) => ({
  on: savedOn(),
  setOn(on) {
    try {
      globalThis.localStorage?.setItem(KEY, on ? "on" : "off");
    } catch {
      /* storage unavailable */
    }
    set({ on });
    // A browser only lets a page ask right after a click, such as this one.
    if (on && !isTauri() && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
  },
}));

const short = (s: string) => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

/** `urgent`: the agent can't go on without the user. */
async function notify(title: string, body: string, urgent: boolean) {
  if (!useAgentNotify.getState().on || document.hasFocus()) return;
  if (isTauri()) {
    const { UserAttentionType, getCurrentWindow } = await import("@tauri-apps/api/window");
    // On its own: the taskbar should flash even when notifications are blocked.
    await getCurrentWindow().requestUserAttention(urgent ? UserAttentionType.Critical : UserAttentionType.Informational).catch(() => {});
    const n = await import("@tauri-apps/plugin-notification");
    if ((await n.isPermissionGranted()) || (await n.requestPermission()) === "granted") n.sendNotification({ title, body: short(body) });
  } else if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    const shown = new Notification(title, { body: short(body) });
    shown.onclick = () => window.focus();
  }
}

const tell = (title: string, body: string, urgent = false) => void notify(title, body, urgent).catch((e) => console.warn("notification failed", e));

export function startAgentNotifications(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubs = [
    useAgentBridge.subscribe((s, prev) => {
      if (s.confirm && s.confirm !== prev.confirm) tell("The agent needs you: Allow or Deny", s.confirm.message, true);
    }),
    useAgentPlan.subscribe((s, prev) => {
      if (s.offers !== prev.offers && s.plan) tell("Instructions are ready to check", s.plan.task);
    }),
    useAgentRun.subscribe((s, prev) => {
      if (s.phase !== "idle" || prev.phase === "idle" || prev.phase === "stopping") return;
      const { outcome } = s;
      const asked = s.entries.filter((e) => e.kind === "you").at(-1);
      const task = asked?.kind === "you" ? asked.text : "";
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (useAgentRun.getState().phase !== "idle") return;
        const { plan } = useAgentPlan.getState();
        const held = useAgentQueue.getState().items.length;
        if (outcome === "finished" && plan) tell(plan.text ? "Instructions are ready to check" : "The agent is ready for your next instructions", plan.task);
        else tell(outcome === "finished" ? "The agent is finished" : `The agent stopped: ${outcome}`, held ? `${task} (${held} more waiting)` : task);
      }, SETTLE);
    }),
  ];
  return () => {
    clearTimeout(timer);
    for (const u of unsubs) u();
  };
}
