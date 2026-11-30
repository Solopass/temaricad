// A short message on the drawing, instead of a browser alert. Errors stay
// until dismissed; notes go away on their own.
export interface Notice {
  id: number;
  message: string;
  kind: "info" | "error";
}

type Listener = (n: Notice | null) => void;

let current: Notice | null = null;
let seq = 0;
const listeners = new Set<Listener>();

export function postNotice(message: string, kind: Notice["kind"] = "info") {
  current = { id: ++seq, message, kind };
  for (const l of listeners) l(current);
}

export function dismissNotice() {
  current = null;
  for (const l of listeners) l(null);
}

export function subscribeNotices(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
