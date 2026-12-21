// The open drawing, seen as a session, so registry commands run on exactly the
// document the UI is showing and every change is an undo step in the app.
import type { SessionLike } from "../api/session";
import { buildIndex, useDocumentStore } from "./useDocumentStore";

const store = () => useDocumentStore.getState();

export const storeSession: SessionLike = {
  get state() {
    return store();
  },
  get doc() {
    return store().doc;
  },
  get index() {
    return store().index;
  },
  get selection() {
    return store().selection;
  },
  commit: (p) => store().commit(p),
  isDirty: () => store().isDirty(),
  undo: () => store().undo(),
  redo: () => store().redo(),
  load: (doc, opts) => store().load(doc, { dirty: opts?.dirty }),
};

/**
 * Remember the open drawing before several commands run as one. The returned function puts everything
 * back: undo cannot, once the stack is full or a step ran undo or import.
 */
export function snapshotStore(): () => void {
  const snap = store();
  const saved = { doc: snap.doc, selection: snap.selection, undoStack: snap.undoStack, redoStack: snap.redoStack, savedTop: snap.savedTop, fileName: snap.fileName, filePath: snap.filePath };
  return () => {
    // loadSeq only moves when a step loaded another drawing: a bump would drop the open file's
    // save handle and cancel the person's open dialogs over a batch that changed nothing.
    const seq = store().loadSeq === snap.loadSeq ? snap.loadSeq : Math.max(store().loadSeq, snap.loadSeq) + 1;
    useDocumentStore.setState({ ...(saved as Partial<typeof snap>), index: buildIndex(snap.doc), version: store().version + 1, loadSeq: seq });
  };
}
