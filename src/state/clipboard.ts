// Cut, copy and paste. The clipboard is the drawing's own entities (kept in
// this tab and in localStorage so another TemariCAD tab on the same site can
// paste them). A pasted group is a new group, not still tied to the original.
import type { Entity, Id, SymbolDef } from "../kernel/types";
import type { Op } from "./ops";
import { BUILTIN_SYMBOLS, ensureSymbolOps } from "./symbols";
import { newId, useDocumentStore } from "./useDocumentStore";
import { translation } from "../kernel/transform";
import { removePatch } from "./ops";
import { copyEntities } from "./arrange";
import { useToolStore } from "./useToolStore";
import { canEditLayer, editableSelected } from "./selection";
import { postNotice } from "./notices";
import { activeLayout } from "./layouts";
import { copyOnSheet, deleteOnSheet, selectedOnSheet } from "./sheetText";
import { entityOk } from "../io/nativeJson";

/** Entities without in-place symbol-edit buffer metadata, which means nothing outside that session. */
function stripBuffer<T extends Entity>(e: T): T {
  const { bufferOf: _bo, bufferInst: _bi, ...rest } = e as T & { bufferOf?: Id; bufferInst?: Id };
  return rest as unknown as T;
}

const KEY = "temaricad.clip.v1";
let memory: string | null = null;

const store = () => useDocumentStore.getState();

function selected(): Entity[] {
  const { doc, selection } = store();
  return doc.entities.filter((e) => selection.has(e.id));
}

function editable(): Entity[] {
  const { doc, selection } = store();
  return editableSelected(doc, selection);
}

/** Symbol ids an entity list refers to (instances and wall openings). */
function refsOf(es: Entity[]): Id[] {
  const out: Id[] = [];
  for (const e of es) {
    if (e.kind === "symbol") out.push(e.symbolId);
    else if (e.kind === "wall") for (const o of e.openings ?? []) if (o.symbolId) out.push(o.symbolId);
  }
  return out;
}

/** The drawing's own symbol definitions the entities need, nested ones included. */
function neededDefs(entities: Entity[]): SymbolDef[] {
  const byId = new Map(store().doc.symbols.map((d) => [d.id, d]));
  const out = new Map<Id, SymbolDef>();
  const visit = (id: Id) => {
    const d = byId.get(id);
    if (!d || out.has(id)) return;
    out.set(id, d);
    refsOf(d.entities).forEach(visit);
  };
  refsOf(entities).forEach(visit);
  return [...out.values()];
}

function write(entities: Entity[]) {
  const text = JSON.stringify({ format: "temaricad-clip", ...(selectedOnSheet().length ? { onSheet: true } : {}), entities: entities.map(stripBuffer), symbols: neededDefs(entities) });
  memory = text;
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // A failed write must not leave an older copy in storage to shadow this one.
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* storage unavailable */
    }
  }
  void navigator.clipboard?.writeText(text).catch(() => {});
}

function read(): { entities: Entity[]; symbols: SymbolDef[]; onSheet?: boolean } | null {
  // Another tab may have copied since: the shared store is newer than this tab's memory.
  let stored: string | null = null;
  try {
    stored = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
  } catch {
    /* unavailable */
  }
  const text = stored || memory;
  if (!text) return null;
  try {
    const data = JSON.parse(text) as { format?: string; onSheet?: unknown; entities?: unknown[]; symbols?: unknown[] };
    if (!data || data.format !== "temaricad-clip" || !Array.isArray(data.entities)) return null;
    // Validate clones: entityOk normalizes in place.
    const ok = (e: unknown, inSymbol = false): Entity | null => {
      if (!e || typeof e !== "object") return null;
      const c = structuredClone(e) as Entity;
      return entityOk(c, inSymbol) ? stripBuffer(c) : null;
    };
    const entities = data.entities.map((e) => ok(e)).filter((e): e is Entity => !!e);
    if (!entities.length) return null;
    const symbols: SymbolDef[] = [];
    for (const raw of Array.isArray(data.symbols) ? data.symbols : []) {
      const d = raw as SymbolDef;
      if (!d || typeof d !== "object" || typeof d.id !== "string" || !Array.isArray(d.entities)) continue;
      if (!d.origin || !Number.isFinite(d.origin.x) || !Number.isFinite(d.origin.y)) continue;
      const es = d.entities.map((e) => ok(e, true));
      if (es.some((e) => !e)) continue;
      const def: SymbolDef = { ...structuredClone(d), entities: es as Entity[] };
      // Same rules as nativeJson: a symbol needs a name (the id will do), and a bad opening is dropped.
      if (typeof def.name !== "string" || !def.name) def.name = def.id;
      const op = def.opening as { width?: unknown } | undefined;
      if (def.opening !== undefined && !(op && typeof op === "object" && typeof op.width === "number" && Number.isFinite(op.width) && op.width > 0)) delete def.opening;
      symbols.push(def);
    }
    return { entities, symbols, onSheet: data.onSheet === true };
  } catch {
    return null;
  }
}

export function copySelection(): boolean {
  const words = selectedOnSheet();
  if (words.length) return write(words), true;
  const src = selected();
  if (!src.length) return false;
  write(src);
  return true;
}

export function cutSelection(): boolean {
  const words = selectedOnSheet();
  if (words.length) {
    write(words);
    deleteOnSheet("Cut");
    return true;
  }
  const src = editable();
  if (!src.length) return false;
  write(src);
  const { doc } = store();
  store().commit(removePatch(doc, "Cut", src.map((e) => e.id)));
  store().setSelection([]);
  return true;
}

/** Paste a copy, shifted by one grid step so it doesn't sit on the original. */
export function pasteSelection(): boolean {
  const clip = read();
  if (!clip) return false;
  const src = clip.entities;
  if (!canEditLayer(store().doc, store().doc.activeLayerId)) {
    postNotice("The active layer is locked or frozen. Unlock it to paste.", "error");
    return false;
  }
  // On a sheet, words copied from a sheet go beside themselves; anything else still goes into the drawing.
  if (clip.onSheet && activeLayout(store().doc)) return copyOnSheet(src, "Paste");
  const g = useToolStore.getState().settings.gridSpacing || 25.4;
  const copies = copyEntities(src, translation(g, -g));
  const { doc } = store();
  // Land on the active layer. Groups keep the ids copyEntities just assigned.
  const placed = copies.map((e) => {
    const { locked: _locked, ...rest } = e;
    return { ...rest, layerId: doc.activeLayerId } as Entity;
  });
  // Bring along the symbol definitions the copies need that this drawing lacks. A clipboard symbol
  // whose id the drawing already uses for different content (two DXF imports both make "dxf-block-1")
  // gets a fresh id, and everything that points at it is remapped. Nested symbols go first.
  const symOps: Op[] = [];
  const have = new Map(doc.symbols.map((d) => [d.id, d]));
  const remap = new Map<Id, Id>();
  const fixRef = (e: Entity): Entity => {
    if (e.kind === "symbol") return remap.has(e.symbolId) ? { ...e, symbolId: remap.get(e.symbolId)! } : e;
    if (e.kind === "wall" && e.openings?.some((o) => o.symbolId && remap.has(o.symbolId)))
      return { ...e, openings: e.openings.map((o) => (o.symbolId && remap.has(o.symbolId) ? { ...o, symbolId: remap.get(o.symbolId)! } : o)) };
    return e;
  };
  const clipById = new Map(clip.symbols.map((d) => [d.id, d]));
  const seen = new Set<Id>();
  // Symbols are placed by name too (symbol.place, opening.add): keep new names unique, as importLibraryOps does.
  const takenNames = new Set([...doc.symbols, ...BUILTIN_SYMBOLS].map((s) => s.name.toLowerCase()));
  const visit = (d: SymbolDef) => {
    if (seen.has(d.id)) return;
    seen.add(d.id);
    for (const r of refsOf(d.entities)) {
      const child = clipById.get(r);
      if (child) visit(child);
    }
    const fixed: SymbolDef = { ...d, entities: d.entities.map(fixRef) };
    // A built-in id counts as taken too: a modified copy must not shadow the built-in under its own id.
    const prev = have.get(d.id) ?? BUILTIN_SYMBOLS.find((b) => b.id === d.id);
    const same = (x: SymbolDef) => JSON.stringify({ ...x, id: "", layered: undefined }) === JSON.stringify({ ...fixed, id: "", layered: undefined });
    if (prev && same(prev)) return;
    // The drawing may already hold this exact symbol under another id (pasted before, or imported): reuse it.
    const twin = doc.symbols.find((x) => x.id !== d.id && same(x));
    if (twin) {
      remap.set(d.id, twin.id);
      return;
    }
    let id = d.id;
    if (prev) {
      id = newId("sym");
      remap.set(d.id, id);
    }
    let name = fixed.name;
    for (let n = 2; takenNames.has(name.toLowerCase()); n++) name = `${fixed.name} (${n})`;
    takenNames.add(name.toLowerCase());
    // Another drawing's layers mean nothing here.
    const { layered: _layered, ...bare } = fixed;
    const added = { ...bare, id, name };
    have.set(id, added);
    symOps.push({ op: "symbolDef", before: null, after: added, index: doc.symbols.length + symOps.length });
  };
  clip.symbols.forEach(visit);
  // A cyclic set (a -> b -> a) fixes b before a's new id is known: resolve those back-edges now.
  for (const o of symOps) {
    const sd = o as Extract<Op, { op: "symbolDef" }>;
    sd.after = { ...sd.after!, entities: sd.after!.entities.map(fixRef) };
  }
  placed.forEach((e, k) => (placed[k] = fixRef(e)));
  const working = { ...doc, symbols: [...doc.symbols, ...symOps.map((o) => (o as { after: SymbolDef }).after)] };
  // Built-ins the copies use, directly or nested inside a pasted definition, become the drawing's own.
  const needs = [...refsOf(placed), ...symOps.flatMap((o) => refsOf((o as { after: SymbolDef }).after.entities))];
  for (const id of needs)
    for (const o of ensureSymbolOps(working, id)) {
      working.symbols.push((o as { after: SymbolDef }).after);
      symOps.push({ ...(o as Extract<Op, { op: "symbolDef" }>), index: working.symbols.length - 1 });
    }
  store().commit({ label: "Paste", ops: [...symOps, ...placed.map((entity, k) => ({ op: "add" as const, entity, index: doc.entities.length + k }))] });
  store().setSelection(placed.map((e) => e.id));
  return true;
}
