// Cut, copy and paste. The clipboard is the drawing's own entities (kept in
// this tab and in localStorage so another TemariCAD tab on the same site can
// paste them). A pasted group is a new group, not still tied to the original.
import type { Entity, Id, SymbolDef } from "../kernel/types";
import type { Op } from "./ops";
import { ensureSymbolOps } from "./symbols";
import { translation } from "../kernel/transform";
import { removePatch } from "./ops";
import { copyEntities } from "./arrange";
import { useDocumentStore } from "./useDocumentStore";
import { useToolStore } from "./useToolStore";
import { canEditLayer, editableSelected } from "./selection";
import { postNotice } from "./notices";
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
  const text = JSON.stringify({ format: "temaricad-clip", entities: entities.map(stripBuffer), symbols: neededDefs(entities) });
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

function read(): { entities: Entity[]; symbols: SymbolDef[] } | null {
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
    const data = JSON.parse(text) as { format?: string; entities?: unknown[]; symbols?: unknown[] };
    if (!data || data.format !== "temaricad-clip" || !Array.isArray(data.entities)) return null;
    // Validate clones: entityOk normalizes in place.
    const ok = (e: unknown): Entity | null => {
      if (!e || typeof e !== "object") return null;
      const c = structuredClone(e) as Entity;
      return entityOk(c) ? stripBuffer(c) : null;
    };
    const entities = data.entities.map(ok).filter((e): e is Entity => !!e);
    if (!entities.length) return null;
    const symbols: SymbolDef[] = [];
    for (const raw of Array.isArray(data.symbols) ? data.symbols : []) {
      const d = raw as SymbolDef;
      if (!d || typeof d !== "object" || typeof d.id !== "string" || !Array.isArray(d.entities)) continue;
      if (!d.origin || !Number.isFinite(d.origin.x) || !Number.isFinite(d.origin.y)) continue;
      const es = d.entities.map(ok);
      if (es.some((e) => !e)) continue;
      symbols.push({ ...structuredClone(d), entities: es as Entity[] });
    }
    return { entities, symbols };
  } catch {
    return null;
  }
}

export function copySelection(): boolean {
  const src = selected();
  if (!src.length) return false;
  write(src);
  return true;
}

export function cutSelection(): boolean {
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
  const g = useToolStore.getState().settings.gridSpacing || 25.4;
  const copies = copyEntities(src, translation(g, -g));
  const { doc } = store();
  // Land on the active layer. Groups keep the ids copyEntities just assigned.
  const placed = copies.map((e) => {
    const { locked: _locked, ...rest } = e;
    return { ...rest, layerId: doc.activeLayerId } as Entity;
  });
  // Bring along the symbol definitions the copies need that this drawing lacks.
  const symOps: Op[] = [];
  const have = new Set(doc.symbols.map((d) => d.id));
  for (const d of clip.symbols) {
    if (have.has(d.id)) continue;
    have.add(d.id);
    symOps.push({ op: "symbolDef", before: null, after: d, index: doc.symbols.length + symOps.length });
  }
  const working = { ...doc, symbols: [...doc.symbols, ...symOps.map((o) => (o as { after: SymbolDef }).after)] };
  for (const id of refsOf(placed))
    for (const o of ensureSymbolOps(working, id)) {
      working.symbols.push((o as { after: SymbolDef }).after);
      symOps.push({ ...(o as Extract<Op, { op: "symbolDef" }>), index: working.symbols.length - 1 });
    }
  store().commit({ label: "Paste", ops: [...symOps, ...placed.map((entity, k) => ({ op: "add" as const, entity, index: doc.entities.length + k }))] });
  store().setSelection(placed.map((e) => e.id));
  return true;
}
