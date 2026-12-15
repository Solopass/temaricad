// Window side of live mode (dev server only). Runs registry commands the CLI
// sends, on the drawing that is open, so each change is an undo step the
// person can see and take back.
import { execute, type Changed, type Envelope } from "../api/commands";
import { storeSession } from "../state/storeSession";
import { useDocumentStore } from "../state/useDocumentStore";
import type { BridgeRequest } from "./relay";

const sum = (a: Changed, b: Changed): Changed => ({ added: a.added + b.added, removed: a.removed + b.removed, replaced: a.replaced + b.replaced });

/** Run one request. A batch is all-or-nothing: on a failed step every earlier step is undone. */
export function handleRequest(req: BridgeRequest): Envelope {
  if (!req.batch) return execute(storeSession, req.command ?? "", req.args ?? {});
  const store = useDocumentStore.getState;
  const startDepth = store().undoStack.length;
  const results: Envelope[] = [];
  let changed: Changed = { added: 0, removed: 0, replaced: 0 };
  for (const [i, step] of req.batch.entries()) {
    const r = execute(storeSession, step.command, step.args ?? {});
    results.push(r);
    if (!r.ok) {
      while (store().undoStack.length > startDepth) store().undo();
      return { ok: false, command: "batch", error: { code: "batch_failed", message: `Step ${i + 1} (${step.command}) failed: ${r.error.message.replace(/\.$/, "")}. Nothing was changed.`, details: { index: i, command: step.command, error: r.error } } };
    }
    changed = sum(changed, r.changed);
  }
  return { ok: true, command: "batch", data: { results }, changed, warnings: [], doc: { revision: store().version } };
}

export function startBridgeClient(hot: NonNullable<ImportMeta["hot"]>) {
  const app = `w${Math.random().toString(36).slice(2, 10)}`;
  const hello = () => hot.send("tcad:hello", { app });
  hot.on("tcad:request", (req: BridgeRequest) => {
    let envelope: Envelope;
    try {
      envelope = handleRequest(req);
    } catch (e) {
      envelope = { ok: false, command: req.command ?? "batch", error: { code: "bad_args", message: `Unexpected error: ${(e as Error).message}` } };
    }
    hot.send("tcad:response", { id: req.id, envelope });
  });
  hot.on("vite:ws:connect", hello);
  hello();
  setInterval(hello, 5000);
  window.addEventListener("beforeunload", () => hot.send("tcad:bye", { app }));
}
