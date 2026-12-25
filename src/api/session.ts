// The open drawing as plain data plus the rules for changing it: document,
// entity index, undo/redo and the "saved" marker. No React, no `window`, no
// global store. The Zustand store keeps one of these as its state and runs the
// same transition functions, so the UI, the CLI and tests share one code path.
import { DEFAULT_SHEET, DOCUMENT_VERSION, type CadDocument, type Entity, type Id, type Layer } from "../kernel/types";
import { EntityIndex } from "../kernel/spatialIndex";
import { normalizeSheet } from "../state/sheetModel";
import { type Patch, applyOps, invert, syncContext } from "../state/ops";
import { viewNoteOps } from "../state/viewNotes";
import { viewTextOps } from "../state/viewMarks";
import { withDependents } from "../state/dependents";
import { roomTagOps } from "../state/roomTags";
import { editingSymbol, emptiesEditBuffer, nestsSymbol, symbolEditOp } from "../state/symbolEditOps";
import { postNotice } from "../state/notices";
import { host } from "./host";

export function newDocument(): CadDocument {
  const layer: Layer = { id: "layer-1", name: "Layer 1", visible: true, locked: false, scale: 48 };
  return {
    version: DOCUMENT_VERSION,
    units: "architectural",
    standard: "ANSI",
    layers: [layer],
    activeLayerId: layer.id,
    entities: [],
    symbols: [],
    sheet: DEFAULT_SHEET,
  };
}

/** Fresh index with its geometry context (symbols, wall solve, dimension geometry) in place. */
export function buildIndex(doc: CadDocument): EntityIndex {
  const index = new EntityIndex([], {});
  syncContext(doc, index, { symbols: "all", walls: true, dims: true });
  for (const e of doc.entities) index.upsert(e);
  return index;
}

let counter = 0;
/** Unique, sortable entity id. */
export const newId = (prefix = "e") => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const UNDO_LIMIT = 500;

/** Marker for "has never matched any undo state" (a restored, unsaved drawing). */
export const NEVER_SAVED = Symbol("never-saved");

export interface SessionState {
  doc: CadDocument;
  /** Mutable spatial index kept outside reactive state; `version` bumps on every change. */
  index: EntityIndex;
  version: number;
  selection: ReadonlySet<Id>;
  undoStack: Patch[];
  redoStack: Patch[];
  /** Undo-stack top when last saved (null = nothing done since new/saved). */
  savedTop: Patch | null | typeof NEVER_SAVED;
}

export function initialSessionState(doc: CadDocument = newDocument()): SessionState {
  return { doc, index: buildIndex(doc), version: 0, selection: new Set(), undoStack: [], redoStack: [], savedTop: null };
}

export function pruneSelection(sel: ReadonlySet<Id>, index: EntityIndex): ReadonlySet<Id> {
  let changed = false;
  const out = new Set<Id>();
  for (const id of sel) {
    if (index.get(id)) out.add(id);
    else changed = true;
  }
  return changed ? out : sel;
}

type Changes = Partial<SessionState>;

/**
 * Does a shape added during an in-place symbol edit go into the definition? Dimensions and guides
 * never do (symbol.make leaves them out too), and neither does an instance that nests the symbol
 * being edited (placing one is refused; a paste of one stays in model space rather than make a cycle).
 */
function inEditBuffer(doc: CadDocument, e: Entity, defId: Id): boolean {
  if (e.bufferOf || e.kind === "dimension" || e.kind === "guide") return false;
  if (e.kind === "symbol") return !nestsSymbol(doc, e.symbolId, defId);
  // A wall whose door/window nests the edited symbol would put that symbol inside itself.
  if (e.kind === "wall") return !(e.openings ?? []).some((o) => !!o.symbolId && nestsSymbol(doc, o.symbolId, defId));
  return true;
}

/** Apply and record a patch. Empty patches change nothing. */
export function commitPatch(s: SessionState, p: Patch): Changes {
  if (!p.ops.length) return {};
  const editing = editingSymbol(s.doc);
  // A patch can define a symbol and place it in one step (Make Symbol, Paste): check nesting
  // against those new definitions too, or an instance of B (holding A) could land in A's buffer.
  const newDefs = editing ? p.ops.flatMap((o) => (o.op === "symbolDef" && o.after ? [o.after] : [])) : [];
  const docForCheck = newDefs.length ? { ...s.doc, symbols: [...s.doc.symbols, ...newDefs] } : s.doc;
  const ops = editing
    ? p.ops.map((o) => (o.op === "add" && inEditBuffer(docForCheck, o.entity, editing.defId) ? { ...o, entity: { ...o.entity, bufferOf: editing.defId, bufferInst: editing.instanceId } } : o))
    : p.ops;
  // Associated dimensions follow in the same undo step. An in-place symbol
  // edit writes the definition in that same step, so every instance updates.
  const full = withDependents(s.doc, { ...p, ops });
  if (editing && emptiesEditBuffer(s.doc, full.ops, p.label)) {
    postNotice("A symbol needs at least one entity. Finish editing, then delete the instance instead.", "error");
    return {};
  }
  let next = applyOps(s.doc, s.index, full.ops);
  let recorded = full.ops;
  const extra = symbolEditOp(s.doc, next, p.label);
  if (extra) {
    next = applyOps(next, s.index, [extra]);
    recorded = [...full.ops, extra];
  }
  // Room tags recompute their area from the walls as they are after this step.
  const tagOps = roomTagOps(next, recorded, s.index.ctx);
  if (tagOps.length) {
    next = applyOps(next, s.index, tagOps);
    recorded = [...recorded, ...tagOps];
  }
  // Callouts and dimensions of 3D views follow them.
  const noteOps = viewNoteOps(next, recorded);
  if (noteOps.length) {
    next = applyOps(next, s.index, noteOps);
    recorded = [...recorded, ...noteOps];
  }
  // Marks follow the titles they point to, and the numbers of the sheets.
  const viewOps = viewTextOps(next, recorded);
  if (viewOps.length) {
    next = applyOps(next, s.index, viewOps);
    recorded = [...recorded, ...viewOps];
  }
  const full2 = [...s.undoStack, { label: p.label, ops: recorded }];
  const undoStack = full2.slice(-UNDO_LIMIT);
  // Entries dropped off the cap: if the saved state was among them (or the
  // "nothing done" start), undoing back never reaches it again.
  const lost = full2.length > undoStack.length && (s.savedTop === null || (s.savedTop !== NEVER_SAVED && !undoStack.includes(s.savedTop)));
  return { doc: next, version: s.version + 1, undoStack, redoStack: [], selection: pruneSelection(s.selection, s.index), ...(lost ? { savedTop: NEVER_SAVED } : {}) };
}

export function undoPatch(s: SessionState): Changes {
  const p = s.undoStack[s.undoStack.length - 1];
  if (!p) return {};
  const next = applyOps(s.doc, s.index, invert(p).ops);
  return { doc: next, version: s.version + 1, undoStack: s.undoStack.slice(0, -1), redoStack: [...s.redoStack, p], selection: pruneSelection(s.selection, s.index) };
}

export function redoPatch(s: SessionState): Changes {
  const p = s.redoStack[s.redoStack.length - 1];
  if (!p) return {};
  const next = applyOps(s.doc, s.index, p.ops);
  return { doc: next, version: s.version + 1, undoStack: [...s.undoStack, p], redoStack: s.redoStack.slice(0, -1), selection: pruneSelection(s.selection, s.index) };
}

/** Replace the drawing. `dirty` marks it unsaved (e.g. a restored recovery copy). */
export function loadDocument(s: SessionState, doc: CadDocument, dirty = false): Changes {
  const next = { ...doc, sheet: normalizeSheet(doc.sheet) };
  const changes: Changes = {
    doc: next,
    index: buildIndex(next),
    version: s.version + 1,
    undoStack: [],
    redoStack: [],
    selection: new Set(),
    savedTop: dirty ? NEVER_SAVED : null,
  };
  return changes;
}

export const isDirtyState = (s: SessionState) => (s.undoStack.at(-1) ?? null) !== s.savedTop;

/** A drawing held in memory, with no UI attached. */
export class Session {
  state: SessionState;

  constructor(doc?: CadDocument) {
    this.state = initialSessionState(doc);
  }

  get doc(): CadDocument {
    return this.state.doc;
  }
  get index(): EntityIndex {
    return this.state.index;
  }
  get selection(): ReadonlySet<Id> {
    return this.state.selection;
  }

  private apply(changes: Changes) {
    this.state = { ...this.state, ...changes };
  }

  commit(p: Patch) {
    this.apply(commitPatch(this.state, p));
  }
  undo() {
    this.apply(undoPatch(this.state));
  }
  redo() {
    this.apply(redoPatch(this.state));
  }
  load(doc: CadDocument, opts: { dirty?: boolean } = {}) {
    this.apply(loadDocument(this.state, doc, opts.dirty));
    host().emit("fit");
  }
  setSelection(ids: Iterable<Id>) {
    this.apply({ selection: new Set(ids) });
  }
  isDirty() {
    return isDirtyState(this.state);
  }
  markSaved() {
    this.apply({ savedTop: this.state.undoStack.at(-1) ?? null });
  }
}

/** What commands need from a session. The Zustand store provides the same surface (see state/storeSession.ts). */
export type SessionLike = Pick<Session, "state" | "doc" | "index" | "selection" | "commit" | "isDirty" | "undo" | "redo" | "load">;
