// Words typed on a sheet of paper. The tools work on a drawing, so the sheet is shown to them as a drawing of its own,
// in paper millimetres, and what they do to it is written back into the layout as one step.
import { create } from "zustand";
import { translateEntity } from "../kernel/edit";
import { EntityIndex } from "../kernel/spatialIndex";
import type { CadDocument, Entity, Id, Layout, TextEntity } from "../kernel/types";
import { activeLayout, useLayoutStore } from "./layouts";
import { postNotice } from "./notices";
import { type Op, type Patch, addPatch, removePatch } from "./ops";
import { canEditLayer, canSelect } from "./selection";
import { onSheet, paperLayers } from "./sheetModel";
import { newId, useDocumentStore } from "./useDocumentStore";

/** Can this text on a sheet be changed? What came with another program's sheet can when its place in that file is known. */
export function editableOnSheet(doc: CadDocument, layout: Layout): (e: Entity) => e is TextEntity {
  const notes = new Set((layout.notes ?? []).map((e) => e.id));
  const words = doc.dxfSource && new Set((doc.dxfSource.words ?? []).map(([id]) => id));
  return (e): e is TextEntity => e.kind === "text" && (notes.has(e.id) || !words || words.has(e.id));
}

/** The words of a sheet as a drawing. */
export function sheetAsDrawing(doc: CadDocument, layout: Layout): CadDocument {
  return { ...doc, layers: paperLayers(doc.layers), entities: onSheet(layout).filter(editableOnSheet(doc, layout)), layouts: undefined };
}

export function sheetIndexOf(sheet: CadDocument): EntityIndex {
  const index = new EntityIndex([], {});
  for (const e of sheet.entities) index.upsert(e);
  return index;
}

/** A layout after changes that were made to it as a drawing. New things are notes. */
export function changeSheet(layout: Layout, ops: Op[]): Layout {
  let { entities, notes = [] } = layout;
  for (const o of ops) {
    if (o.op === "add" && o.entity.kind === "text") notes = [...notes, o.entity];
    else if (o.op === "remove") {
      entities = entities?.filter((e) => e.id !== o.entity.id);
      notes = notes.filter((e) => e.id !== o.entity.id);
    } else if (o.op === "replace" && o.after.kind === "text") {
      const { after } = o;
      entities = entities?.map((e) => (e.id === after.id ? after : e));
      notes = notes.map((e) => (e.id === after.id ? after : e));
    }
  }
  const { notes: _n, ...rest } = layout;
  return { ...rest, ...(entities ? { entities } : {}), ...(notes.length ? { notes } : {}) };
}

/** Changes to one sheet, as a change to the drawing. */
export function sheetPatch(doc: CadDocument, sheet: Id, p: Patch): Patch {
  const after = (doc.layouts ?? []).map((l) => (l.id === sheet ? changeSheet(l, p.ops) : l));
  return { label: p.label, ops: p.ops.length ? [{ op: "docProps", before: { layouts: doc.layouts }, after: { layouts: after } }] : [] };
}

// ---------------------------------------------------------------- on screen

/** Which words are selected on the open sheet. Not an undo step. */
export const useSheetSelection = create<{ ids: ReadonlySet<Id> }>(() => ({ ids: new Set() }));
export const selectOnSheet = (ids: Iterable<Id>) => {
  const next = new Set(ids);
  if (next.size || useSheetSelection.getState().ids.size) useSheetSelection.setState({ ids: next });
};
useLayoutStore.subscribe((s, prev) => s.activeId !== prev.activeId && selectOnSheet([]));
// Things are selected on the sheet or in the drawing, never in both.
useDocumentStore.subscribe((s, prev) => (s.loadSeq !== prev.loadSeq || (s.selection !== prev.selection && s.selection.size)) && selectOnSheet([]));

let made: { of: CadDocument; layout: Layout; doc: CadDocument; index: EntityIndex } | null = null;
/** The open sheet as a drawing, or null in the model. */
export function openSheet(): { layout: Layout; doc: CadDocument; index: EntityIndex } | null {
  const { doc } = useDocumentStore.getState();
  const layout = activeLayout(doc);
  if (!layout) return null;
  if (made?.of !== doc || made.layout !== layout) {
    const sheet = sheetAsDrawing(doc, layout);
    made = { of: doc, layout, doc: sheet, index: sheetIndexOf(sheet) };
  }
  return made;
}

/** `sheet` is the one to change when that need not be the open one. */
export function commitOnSheet(p: Patch, sheet?: Id) {
  const { doc, commit } = useDocumentStore.getState();
  const layout = sheet ? doc.layouts?.find((l) => l.id === sheet) : activeLayout(doc);
  if (layout && p.ops.length) commit(sheetPatch(doc, layout.id, p));
}

/** The selected words on the open sheet that may be changed. */
export function selectedOnSheet(): TextEntity[] {
  const sheet = openSheet();
  const { ids } = useSheetSelection.getState();
  return sheet ? sheet.doc.entities.filter((e): e is TextEntity => e.kind === "text" && ids.has(e.id) && canSelect(sheet.doc, e)) : [];
}

export function deleteOnSheet(label = "Delete") {
  const words = selectedOnSheet();
  const { doc } = openSheet() ?? {};
  if (!doc || !words.length) return;
  commitOnSheet(removePatch(doc, label, words.map((e) => e.id)));
  selectOnSheet([]);
}

const BESIDE = 5;
/** Copies of words as notes on the open sheet, a little to the right and down, on the active layer. */
export function copyOnSheet(words: Entity[], label: string): boolean {
  const sheet = openSheet();
  const texts = words.filter((e): e is TextEntity => e.kind === "text");
  if (!sheet || !texts.length) return false;
  if (!canEditLayer(sheet.doc, sheet.doc.activeLayerId)) {
    postNotice("The active layer is locked or frozen. Unlock it to add objects.", "error");
    return false;
  }
  const copies = texts.map((e) => {
    const { locked: _l, groups: _g, ...rest } = translateEntity(e, { x: BESIDE, y: -BESIDE }) as TextEntity;
    return { ...rest, id: newId(), layerId: sheet.doc.activeLayerId };
  });
  commitOnSheet(addPatch(sheet.doc, label, copies));
  selectOnSheet(copies.map((e) => e.id));
  return true;
}
