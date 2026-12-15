// In-app replacements for window.prompt / confirm / alert. WKWebView (the macOS
// Tauri webview) has none of them, and they block the page everywhere else.
// Ask from anywhere; <AppDialogs /> shows the oldest unanswered request.
import { create } from "zustand";

export type DialogRequest =
  | { id: number; kind: "prompt"; message: string; initial: string; resolve(v: string | null): void }
  | { id: number; kind: "confirm"; message: string; okLabel: string; resolve(v: boolean): void }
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

/** Ask yes/no. */
export const askConfirm = (message: string, okLabel = "OK"): Promise<boolean> =>
  new Promise((resolve) => push({ id: nextId++, kind: "confirm", message, okLabel, resolve }));

/** Show a message with an OK button. */
export const showMessage = (message: string): Promise<void> => new Promise((resolve) => push({ id: nextId++, kind: "message", message, resolve }));

/** Close a request. The answer is whatever `answer` hands to its resolver. */
export function settle(id: number, answer?: string | boolean | null) {
  const r = useDialogStore.getState().queue.find((q) => q.id === id);
  if (!r) return;
  useDialogStore.setState((s) => ({ queue: s.queue.filter((q) => q.id !== id) }));
  if (r.kind === "prompt") r.resolve(typeof answer === "string" ? answer : null);
  else if (r.kind === "confirm") r.resolve(answer === true);
  else r.resolve();
}
