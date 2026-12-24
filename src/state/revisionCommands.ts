// Revision clouds from the menus, for the open drawing.
import { postNotice } from "./notices";
import type { Patch } from "./ops";
import { isMarked, latestRevision, markRevision, openRevisions, outlineAround } from "./revisions";
import { boxOf } from "./sheetIndex";
import { newId, useDocumentStore } from "./useDocumentStore";

/** Commits what `make` gives, or says why it can't be done. */
export function tryPatch(make: () => Patch): boolean {
  try {
    useDocumentStore.getState().commit(make());
    return true;
  } catch (e) {
    postNotice((e as Error).message, "error");
    return false;
  }
}

/** One cloud around all that is selected, for the newest revision. */
export function cloudSelection() {
  const { doc, index, selection } = useDocumentStore.getState();
  const b = boxOf(doc, index.ctx, doc.entities.filter((e) => selection.has(e.id) && e.revision === undefined).map((e) => e.id));
  if (!b) return postNotice("Select what changed first.");
  const row = latestRevision(doc);
  // The cloud needs a number: say what changed first.
  if (!row) return openRevisions();
  tryPatch(() => {
    const { patch, shapes } = markRevision(doc, index, row.no, { outline: outlineAround(doc, b) }, newId);
    if (isMarked(doc, shapes)) throw new Error(`This has a cloud for revision ${row.no} already.`);
    return patch;
  });
}
