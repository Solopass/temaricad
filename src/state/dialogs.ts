// In-app replacements for window.prompt / confirm / alert. WKWebView (the macOS
// Tauri webview) has none of them, and they block the page everywhere else.
// Ask from anywhere; <AppDialogs /> shows the oldest unanswered request.
import { create } from "zustand";

/** What the user picked for a DXF that doesn't state its units. */
export interface DxfUnitChoice {
  units: "mm" | "cm" | "m" | "inches" | "feet" | "architectural" | "engineering";
  /** Model mm per paper mm. */
  scale: number;
}

export type DialogRequest =
  | { id: number; kind: "dxfUnits"; message: string; fileName: string; initial: DxfUnitChoice["units"]; resolve(v: DxfUnitChoice | null): void }
  | { id: number; kind: "prompt"; message: string; initial: string; resolve(v: string | null): void }
  | { id: number; kind: "confirm"; message: string; okLabel: string; careful?: boolean; resolve(v: boolean): void }
  | { id: number; kind: "message"; message: string; resolve(): void };

interface DialogState {
  queue: DialogRequest[];
}

export const useDialogStore = create<DialogState>(() => ({ queue: [] }));

let nextId = 1;
const push = (r: DialogRequest) => useDialogStore.setState((s) => ({ queue: [...s.queue, r] }));

/** Ask for a line of text. Resolves null when cancelled. */
export const askText = (message: string, initial = ""): Promise<string | null> =>
  new Promise((resolve) => push({ id: nextId++, kind: "prompt", message, initial, resolve }));

/** Ask yes/no. With `careful`, Enter means Cancel, so a stray key can't say yes. */
export const askConfirm = (message: string, okLabel = "OK", opts: { careful?: boolean } = {}): Promise<boolean> =>
  new Promise((resolve) => push({ id: nextId++, kind: "confirm", message, okLabel, ...opts, resolve }));

/** Ask which units (and drawing scale) a DXF without units is in. Resolves null when cancelled. */
export const askDxfUnits = (fileName: string, initial: DxfUnitChoice["units"] = "mm"): Promise<DxfUnitChoice | null> =>
  new Promise((resolve) => push({ id: nextId++, kind: "dxfUnits", message: `What units is "${fileName}" drawn in?`, fileName, initial, resolve }));

/** Show a message with an OK button. */
export const showMessage = (message: string): Promise<void> => new Promise((resolve) => push({ id: nextId++, kind: "message", message, resolve }));

/** Close a request. The answer is whatever `answer` hands to its resolver. */
export function settle(id: number, answer?: string | boolean | DxfUnitChoice | null) {
  const r = useDialogStore.getState().queue.find((q) => q.id === id);
  if (!r) return;
  useDialogStore.setState((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
  if (r.kind === "dxfUnits") r.resolve(answer && typeof answer === "object" ? answer : null);
  else if (r.kind === "prompt") r.resolve(typeof answer === "string" ? answer : null);
  else if (r.kind === "confirm") r.resolve(answer === true);
  else r.resolve();
}
