// What the app asks of whoever is running it. The UI answers with browser
// dialogs and window events; the CLI and tests answer with arguments or nothing.
// State code calls these instead of touching `window` directly.
export interface Host {
  /** Ask for a line of text. null = cancelled. The app answers later (a dialog); the CLI and tests answer at once. */
  prompt(message: string, initial?: string): string | null | Promise<string | null>;
  /** Ask yes/no. */
  confirm(message: string): boolean | Promise<boolean>;
  /** Show instructions for the local agent to the user. Only the app has this. Throws when refused. */
  offerInstructions?(task: unknown, instructions: unknown): unknown;
  /** Tell the view something happened (e.g. "fit" after a drawing loads). */
  emit(event: "fit" | "fit-sheet"): void;
}

const hasWindow = () => typeof window !== "undefined";

/** Browser behaviour; with no window it cancels prompts, agrees to confirms and drops events. */
export const defaultHost: Host = {
  prompt: (message, initial) => (hasWindow() && typeof window.prompt === "function" ? window.prompt(message, initial) : null),
  confirm: (message) => (hasWindow() && typeof window.confirm === "function" ? window.confirm(message) : true),
  emit(event) {
    try {
      if (hasWindow() && typeof window.dispatchEvent === "function") window.dispatchEvent(new Event(`temaricad:${event}`));
    } catch {
      /* no window, e.g. in tests */
    }
  },
};

let current: Host = defaultHost;

export const host = (): Host => current;

/** Replace part or all of the host; returns a function that restores the previous one. */
export function setHost(next: Partial<Host>): () => void {
  const prev = current;
  current = { ...prev, ...next };
  return () => {
    current = prev;
  };
}
