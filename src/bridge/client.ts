// Window side of live mode (dev server only). Runs registry commands the CLI
// sends, on the drawing that is open, so each change is an undo step the
// person can see and take back.
import { execute, type Changed, type Envelope } from "../api/commands";
import { storeSession } from "../state/storeSession";
import { buildIndex, useDocumentStore } from "../state/useDocumentStore";
import type { BridgeRequest } from "./relay";

const sum = (a: Changed, b: Changed): Changed => ({ added: a.added + b.added, removed: a.removed + b.removed, replaced: a.replaced + b.replaced });

/** Run one request. A batch is all-or-nothing: on a failed step every earlier step is undone. */
export function handleRequest(req: BridgeRequest): Envelope {
  if (req.batch !== undefined && (!Array.isArray(req.batch) || !req.batch.every((st) => typeof st?.command === "string" && (st.args === undefined || (typeof st.args === "object" && st.args !== null && !Array.isArray(st.args)))))) {
    return { ok: false, command: "batch", error: { code: "bad_args", message: 'Every "batch" step must be {command: string, args?: object}.' } };
  }
  if (!req.batch) return execute(storeSession, req.command ?? "", req.args ?? {});
  const store = useDocumentStore.getState;
  const snap = store();
  const saved = { doc: snap.doc, selection: snap.selection, undoStack: snap.undoStack, redoStack: snap.redoStack, savedTop: snap.savedTop, fileName: snap.fileName, filePath: snap.filePath, version: snap.version, loadSeq: snap.loadSeq };
  const results: Envelope[] = [];
  let changed: Changed = { added: 0, removed: 0, replaced: 0 };
  // loadSeq only moves when a step loaded another drawing: a bump would drop the open file's
  // save handle and cancel the person's open dialogs over a batch that changed nothing.
  const restore = () => {
    const seq = store().loadSeq === saved.loadSeq ? saved.loadSeq : Math.max(store().loadSeq, saved.loadSeq) + 1;
    useDocumentStore.setState({ ...(saved as Partial<typeof snap>), index: buildIndex(snap.doc), version: store().version + 1, loadSeq: seq });
  };
  try {
  for (const [i, step] of req.batch.entries()) {
    const r = execute(storeSession, step.command, step.args ?? {});
    results.push(r);
    if (!r.ok) {
      // Restore the whole snapshot: undo cannot, once the stack is full or a step ran undo/import.
      restore();
      return { ok: false, command: "batch", error: { code: "batch_failed", message: `Step ${i + 1} (${step.command}) failed: ${r.error.message.replace(/\.$/, "")}. Nothing was changed.`, details: { index: i, command: step.command, error: r.error } } };
    }
    changed = sum(changed, r.changed);
  }
  } catch (e) {
    restore();
    throw e;
  }
  return { ok: true, command: "batch", data: { results, startRevision: saved.version }, changed, warnings: [], doc: { revision: store().version } };
}

export function startBridgeClient(hot: NonNullable<ImportMeta["hot"]>) {
  const app = `w${Math.random().toString(36).slice(2, 10)}`;
  const hello = () => hot.send("tcad:hello", { app });
  // Single active-handler guard: after dispose (HMR) a stale listener must never run a command a second time.
  let active = true;
  const onRequest = (req: BridgeRequest) => {
    if (!active) return;
    let envelope: Envelope;
    try {
      envelope = handleRequest(req);
    } catch (e) {
      envelope = { ok: false, command: req.command ?? "batch", error: { code: "internal", message: `Unexpected error: ${(e as Error).message}` } };
    }
    hot.send("tcad:response", { id: req.id, envelope });
  };
  const onConnect = () => {
    if (active) hello();
  };
  hot.on("tcad:request", onRequest);
  hot.on("vite:ws:connect", onConnect);
  hello();
  const timer = setInterval(hello, 5000);
  const bye = () => hot.send("tcad:bye", { app });
  window.addEventListener("beforeunload", bye);
  hot.dispose(() => {
    active = false;
    hot.off?.("tcad:request", onRequest);
    hot.off?.("vite:ws:connect", onConnect);
    clearInterval(timer);
    window.removeEventListener("beforeunload", bye);
    bye();
  });
}
