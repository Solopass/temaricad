// The open drawing: document, selection, undo/redo. The EntityIndex is a
// mutable object kept outside reactive state; `version` bumps on every
// change so views know to redraw.
import { create } from "zustand";
import { type CadDocument, type DraftingStandard, type Id, type SavedView, type UnitSystem } from "../kernel/types";
import { EntityIndex } from "../kernel/spatialIndex";
import { type Patch } from "./ops";
import { NEVER_SAVED, buildIndex, commitPatch, initialSessionState, isDirtyState, loadDocument, newDocument, newId, redoPatch, undoPatch } from "../api/session";
import { host } from "../api/host";

// The document, index, undo rules and id generator live in src/api/session.ts
// so they run without React; they are re-exported here for existing imports.
export { NEVER_SAVED, buildIndex, newDocument, newId };

export interface DocumentState {
  doc: CadDocument;
  index: EntityIndex;
  version: number;
  selection: ReadonlySet<Id>;
  undoStack: Patch[];
  redoStack: Patch[];
  /** Apply and record a patch. Empty patches are ignored. */
  commit(p: Patch): void;
  undo(): void;
  redo(): void;
  /** Replace the drawing. `dirty` marks it unsaved (e.g. a restored recovery copy). */
  /** Counts load() calls, so an async save can tell that another drawing replaced its own. */
  loadSeq: number;
  load(doc: CadDocument, file?: { name?: string; path?: string | null; dirty?: boolean }): void;
  setSelection(ids: Iterable<Id>): void;
  /** File name shown in the title ("Untitled" until saved). */
  fileName: string;
  /** Where the drawing was opened from / saved to (desktop path, or null). */
  filePath: string | null;
  /**
   * The undo-stack top when the drawing was last saved (null = saved/new with nothing
   * done). Unsaved = the current top is a different patch, so undoing back to the
   * saved state counts as clean again.
   */
  savedTop: Patch | null | typeof NEVER_SAVED;
  /** `top` = undo-stack top captured when the save began (default: now). */
  markSaved(file: { name: string; path?: string | null }, top?: Patch | null | typeof NEVER_SAVED): void;
  isDirty(): boolean;
  /** Display units (undoable). */
  setUnits(u: UnitSystem): void;
  /** Drafting standard for dimensions (undoable). */
  setStandard(s: DraftingStandard): void;
  saveView(v: SavedView): void;
  deleteView(id: Id): void;
}

export const useDocumentStore = create<DocumentState>((set, get) => {
  const init = initialSessionState();
  return {
    ...init,
    loadSeq: 0,
    fileName: "Untitled",
    filePath: null,

    markSaved(file, top) {
      set({ fileName: file.name, filePath: file.path ?? get().filePath, savedTop: top === undefined ? (get().undoStack.at(-1) ?? null) : top });
    },

    isDirty() {
      return isDirtyState(get());
    },

    commit(p) {
      const c = commitPatch(get(), p);
      if (c.doc) set(c);
    },

    undo() {
      const c = undoPatch(get());
      if (c.doc) set(c);
    },

    redo() {
      const c = redoPatch(get());
      if (c.doc) set(c);
    },

    load(doc, file = {}) {
      set({ ...loadDocument(get(), doc, file.dirty), loadSeq: get().loadSeq + 1, fileName: file.name ?? "Untitled", filePath: file.path ?? null });
      host().emit("fit");
    },

    setSelection(ids) {
      set({ selection: new Set(ids) });
    },

    setUnits(units) {
      const d = get().doc;
      if (d.units !== units) get().commit({ label: "Change Units", ops: [{ op: "docProps", before: { units: d.units }, after: { units } }] });
    },

    setStandard(standard) {
      const d = get().doc;
      if (d.standard !== standard) get().commit({ label: "Change Standard", ops: [{ op: "docProps", before: { standard: d.standard }, after: { standard } }] });
    },

    saveView(v) {
      const d = get().doc;
      const prev = d.views ?? [];
      const next = [...prev.filter((x) => x.name !== v.name), v];
      // Undo of the first view puts back "no views", not an empty list.
      get().commit({ label: "Save View", ops: [{ op: "docProps", before: { views: d.views }, after: { views: next } }] });
    },

    deleteView(id) {
      const d = get().doc;
      const prev = d.views ?? [];
      const next = prev.filter((x) => x.id !== id);
      if (next.length !== prev.length) get().commit({ label: "Delete View", ops: [{ op: "docProps", before: { views: d.views }, after: { views: next.length ? next : undefined } }] });
    },
  };
});
