// The open drawing, seen as a session, so registry commands run on exactly the
// document the UI is showing and every change is an undo step in the app.
import type { SessionLike } from "../api/session";
import { useDocumentStore } from "./useDocumentStore";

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
