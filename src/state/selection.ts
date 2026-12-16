// What a click or Select All is allowed to pick up. Locked objects and objects
// on a locked or hidden layer stay out unless Alt is held (locked objects only).
import type { CadDocument, Entity, Id } from "../kernel/types";
import { type Patch, removePatch } from "./ops";
import { editingSymbol } from "./symbolEditOps";

export function canSelect(doc: CadDocument, e: Entity, opts: { allowLocked?: boolean; filter?: string } = {}): boolean {
  if (editingSymbol(doc)?.instanceId === e.id) return false;
  if (opts.filter && opts.filter !== "all" && e.kind !== opts.filter) return false;
  if (e.locked && !opts.allowLocked) return false;
  const layer = doc.layers.find((l) => l.id === e.layerId);
  if (layer?.frozen) return false;
  return !layer || (layer.visible && !layer.locked);
}

export function selectableIds(doc: CadDocument, opts: { allowLocked?: boolean; filter?: string } = {}): Id[] {
  return doc.entities.filter((e) => canSelect(doc, e, opts)).map((e) => e.id);
}

/** True when entities may be added to or moved onto this layer (not locked, not frozen). */
export function canEditLayer(doc: CadDocument, layerId: Id): boolean {
  const layer = doc.layers.find((l) => l.id === layerId);
  return !layer || (!layer.locked && !layer.frozen);
}

/** The selected entities that edits may touch, in draw order: never locked ones or ones on locked/frozen/hidden layers. */
export function editableSelected(doc: CadDocument, selection: ReadonlySet<Id>): Entity[] {
  return doc.entities.filter((e) => selection.has(e.id) && canSelect(doc, e));
}

/** A Delete patch for the editable part of the selection, or null when none of it can be deleted. */
export function deleteEditablePatch(doc: CadDocument, selection: ReadonlySet<Id>): Patch | null {
  const ids = editableSelected(doc, selection).map((e) => e.id);
  return ids.length ? removePatch(doc, "Delete", ids) : null;
}
