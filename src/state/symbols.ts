// Symbols: make, explode, place, import/export, and the built-in starter set.
import { entityOk as deepEntityOk } from "../io/nativeJson";
import type { CadDocument, Entity, Id, SymbolDef, WallEntity } from "../kernel/types";
import { bandOffsets, entityBBox, symbolTransform, unionBox, type PrimContext } from "../kernel/prims";
import { fitOpening, wallParam } from "../kernel/wallSolver";
import { type Vec2, add, dist, dot, perp, scale, sub } from "../kernel/vec";
import { BUILTIN_SYMBOLS } from "../kernel/builtinSymbols";

export { BUILTIN_SYMBOLS };
import { type Op, type Patch, removePatch } from "./ops";
import { postNotice } from "./notices";
import { canEditLayer, editableSelected } from "./selection";
import { newId, useDocumentStore } from "./useDocumentStore";
import { editingSymbol, nestsSymbol } from "./symbolEditOps";
import { ensureSymbolOps, explodeChild, findSymbol } from "./symbolParts";

export { ensureSymbolOps, explodeChild, findSymbol };

const store = () => useDocumentStore.getState();

// ---------------------------------------------------------------- make / explode

/** Patch that turns these entities (dimensions and guides excluded) into a symbol and replaces them with one instance. */
export function makeSymbolPatch(doc: CadDocument, index: { ctx?: PrimContext }, ids: Iterable<Id>, name: string, symbolId: Id = newId("sym"), instanceId: Id = newId()): { patch: Patch; symbolId: Id; instanceId: Id } | null {
  const want = new Set(ids);
  const picked = doc.entities.filter((e) => want.has(e.id) && e.kind !== "dimension" && e.kind !== "guide");
  if (!picked.length) return null;
  let box = null;
  for (const e of picked) {
    const b = entityBBox(e, index.ctx);
    if (b) box = box ? unionBox(box, b) : b;
  }
  if (!box) return null;
  const origin = { x: box.minX, y: box.minY };
  const def: SymbolDef = { id: symbolId, name, origin, entities: picked.map((e) => {
      const { bufferOf: _bo, bufferInst: _bi, groups: _g, locked: _l, ...rest } = e as Entity & { groups?: Id[] };
      return { ...rest, id: newId("c") } as Entity;
    }),
  };
  const inst: Entity = { id: instanceId, layerId: doc.activeLayerId, kind: "symbol", symbolId: def.id, position: origin, rotation: 0, scaleX: 1, scaleY: 1 };
  const rem = removePatch(
    doc,
    "",
    picked.map((e) => e.id),
  ).ops;
  const ops: Op[] = [{ op: "symbolDef", before: null, after: def, index: doc.symbols.length }, ...rem, { op: "add", entity: inst, index: doc.entities.length - rem.length }];
  return { patch: { label: "Make Symbol", ops }, symbolId: def.id, instanceId: inst.id };
}

/** Turn the selection (dimensions excluded) into a symbol and replace it with one instance. */
export function makeSymbol(name: string): Id | null {
  const { doc, selection, index } = store();
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (!canEditLayer(doc, doc.activeLayerId)) {
    postNotice("The active layer is locked or frozen. Unlock it to make a symbol.", "error");
    return null;
  }
  // Same rule as symbol.make: names are unique case-insensitively across user and built-in symbols.
  const lower = trimmed.toLowerCase();
  if ([...doc.symbols, ...BUILTIN_SYMBOLS].some((d) => d.name.toLowerCase() === lower)) {
    postNotice(`A symbol named "${trimmed}" already exists.`, "error");
    return null;
  }
  const made = makeSymbolPatch(doc, index, editableSelected(doc, selection).map((e) => e.id), trimmed);
  if (!made) return null;
  store().commit(made.patch);
  store().setSelection([made.instanceId]);
  return made.symbolId;
}

/** Replace selected symbol instances with their (transformed) contents. */
export function explodeSelection() {
  const { doc, selection, index } = store();
  if (editingSymbol(doc)) {
    postNotice("Finish the in-place symbol edit before exploding symbols.", "error");
    return;
  }
  const insts = editableSelected(doc, selection).filter((e): e is Extract<Entity, { kind: "symbol" }> => e.kind === "symbol");
  if (!insts.length) return;
  const added: Entity[] = [];
  const explodedIds: Id[] = [];
  for (const inst of insts) {
    const def = findSymbol(doc, inst.symbolId);
    if (!def) continue;
    explodedIds.push(inst.id);
    const T = symbolTransform(def.origin, inst.position, inst.rotation, inst.scaleX, inst.scaleY);
    for (const c of def.entities) {
      for (const e of explodeChild(c, T, inst.scaleX, inst.scaleY, inst.rotation, () => newId(), inst.layerId, 0, { doc, ctx: index.ctx })) {
        // Keep the child's own tags and groups: tags merge, the instance's groups enclose the child's (as symbol.explode does).
        const tags = [...new Set([...(e.tags ?? []), ...(inst.tags ?? [])])];
        const groups = [...(inst.groups ?? []), ...(e.groups ?? [])];
        const { tags: _t, groups: _g, ...rest } = e;
        added.push({ ...rest, ...(tags.length ? { tags } : {}), ...(groups.length ? { groups } : {}) } as Entity);
      }
    }
  }
  // Instances whose definition is missing stay as they are: removing them would lose them with nothing in their place.
  if (!explodedIds.length) {
    postNotice("The selected symbol's definition is missing, so it can't be exploded.", "error");
    return;
  }
  const rem = removePatch(doc, "", explodedIds).ops;
  const n = doc.entities.length - rem.length;
  store().commit({ label: "Explode", ops: [...rem, ...added.map((entity, k) => ({ op: "add" as const, entity, index: n + k }))] });
  store().setSelection(added.map((e) => e.id));
}

// ---------------------------------------------------------------- placing

/** True while editing a symbol in place when placing `id` would put that symbol inside itself. */
export function placesInsideItself(doc: CadDocument, id: Id): boolean {
  const editing = editingSymbol(doc);
  return !!editing && nestsSymbol(doc, id, editing.defId);
}

/**
 * Patch that places symbol `id` at `p`. Door/window symbols clicked on a wall go into
 * a new opening there instead (hinge side and swing side from where the click is).
 */
export function placeSymbolPatch(doc: CadDocument, id: Id, p: Vec2, scaleK: number, rotDeg: number, wall: WallEntity | null, layerId: Id, entityId?: Id): Patch | null {
  const def = findSymbol(doc, id);
  if (!def || placesInsideItself(doc, id)) return null;
  const ops = ensureSymbolOps(doc, id);
  if (def.opening && wall) {
    const len = dist(wall.a, wall.b);
    const width = def.opening.width * scaleK;
    const along = wallParam(wall, p);
    const at = fitOpening(wall, along, width);
    if (at === null) return null;
    // Swing toward the side that was clicked, judged from the centre of the wall's band (as the swing grip does); hinge at the nearer end of the wall.
    const [o1, o2] = bandOffsets(wall.thickness, wall.justify);
    const n = perp(scale(sub(wall.b, wall.a), 1 / (len || 1)));
    const swingFlip = len > 1e-9 && dot(sub(p, add(wall.a, scale(n, (o1 + o2) / 2))), n) < 0;
    const hingeFlip = along > len / 2;
    const after: WallEntity = { ...wall, openings: [...(wall.openings ?? []), { id: newId("op"), at, width, symbolId: id, hingeFlip, swingFlip }] };
    ops.push({ op: "replace", before: wall, after });
    return { label: `Place ${def.name}`, ops };
  }
  const inst: Entity = { id: entityId ?? newId(), layerId, kind: "symbol", symbolId: id, position: p, rotation: (rotDeg * Math.PI) / 180, scaleX: scaleK, scaleY: scaleK };
  ops.push({ op: "add", entity: inst, index: doc.entities.length });
  return { label: `Place ${def.name}`, ops };
}

// ---------------------------------------------------------------- library files

export interface SymbolLibraryFile {
  format: "tcsym";
  version: 1;
  symbols: SymbolDef[];
}

export function exportLibrary(defs: SymbolDef[]): string {
  const file: SymbolLibraryFile = { format: "tcsym", version: 1, symbols: defs };
  return JSON.stringify(file, null, 2);
}

const sameContent = (a: SymbolDef, b: SymbolDef) => JSON.stringify({ ...a, id: "" }) === JSON.stringify({ ...b, id: "" });

/**
 * Ops that add a library's symbols. Identical symbols already present are reused;
 * id clashes with different content get fresh ids, and nested references follow.
 */
export function importLibraryOps(doc: CadDocument, text: string): { ops: Op[]; added: number } {
  let file: Partial<SymbolLibraryFile>;
  try {
    file = JSON.parse(text) as Partial<SymbolLibraryFile>;
  } catch {
    throw new Error("Not a TemariCad symbol library (.tcsym): the file is not valid JSON");
  }
  if (!file || typeof file !== "object" || file.format !== "tcsym" || !Array.isArray(file.symbols)) throw new Error("Not a TemariCad symbol library (.tcsym)");
  const entityOk = (e: unknown): boolean => !!e && typeof e === "object" && deepEntityOk(e as Entity, true);
  const defs: SymbolDef[] = file.symbols.map((d, i) => {
    if (!d || typeof d !== "object" || typeof d.id !== "string" || !d.id) throw new Error(`Symbol library: symbol ${i + 1} has no id`);
    if (!Array.isArray(d.entities)) throw new Error(`Symbol library: symbol "${d.id}" has no entities list`);
    if (!d.entities.every(entityOk)) throw new Error(`Symbol library: symbol "${d.id}" contains an invalid entity`);
    if (typeof d.name !== "string" || !d.name) throw new Error(`Symbol library: symbol "${d.id}" has no name`);
    if (!d.origin || !Number.isFinite(d.origin.x) || !Number.isFinite(d.origin.y)) throw new Error(`Symbol library: symbol "${d.id}" has no valid origin`);
    if (d.opening !== undefined && !(d.opening && typeof d.opening === "object" && Number.isFinite((d.opening as { width?: number }).width) && (d.opening as { width: number }).width > 0))
      throw new Error(`Symbol library: symbol "${d.id}" has an invalid opening (width must be a positive number)`);
    return d;
  });
  // The same id twice is fine when both copies are identical (the second is skipped); different content cannot share an id.
  const seen = new Map<Id, SymbolDef>();
  for (const d of defs) {
    const prev = seen.get(d.id);
    if (prev && !sameContent(prev, d)) throw new Error(`Symbol library: the symbol id "${d.id}" appears more than once with different content`);
    seen.set(d.id, d);
  }
  const existing = new Map(doc.symbols.map((s) => [s.id, s]));
  const remap = new Map<Id, Id>();
  const fix = (e: Entity): Entity => {
    if (e.kind === "symbol") return { ...e, symbolId: remap.get(e.symbolId) ?? e.symbolId };
    if (e.kind === "wall" && e.openings) return { ...e, openings: e.openings.map((o) => (o.symbolId ? { ...o, symbolId: remap.get(o.symbolId) ?? o.symbolId } : o)) };
    return e;
  };
  const byId = new Map(defs.map((d) => [d.id, d]));
  const refsOf = (e: Entity): Id[] => (e.kind === "symbol" ? [e.symbolId] : e.kind === "wall" ? (e.openings ?? []).map((o) => o.symbolId).filter((x): x is Id => !!x) : []);
  const remapped: SymbolDef[] = [];
  const state = new Map<Id, "busy" | "done">();
  // Children first, so a parent is compared and stored with its nested ids already remapped.
  const visit = (def: SymbolDef) => {
    if (state.has(def.id)) return;
    state.set(def.id, "busy");
    for (const c of def.entities) for (const r of refsOf(c)) {
      const child = byId.get(r);
      if (child) visit(child);
    }
    const fixed: SymbolDef = { ...def, entities: def.entities.map(fix) };
    // Reuse any symbol already in the drawing with the same content, whatever its id.
    const same = [...existing.values()].find((x) => sameContent(x, fixed));
    if (same) remap.set(def.id, same.id);
    else {
      const id = existing.has(def.id) || BUILTIN_SYMBOLS.some((b) => b.id === def.id) ? newId("sym") : def.id;
      remap.set(def.id, id);
      const added = { ...fixed, id };
      remapped.push(added);
      existing.set(id, added);
    }
    state.set(def.id, "done");
  };
  for (const def of defs) visit(def);
  // A cyclic library (a -> b -> a) fixes b before a's new id is known: resolve those back-edges now.
  for (let i = 0; i < remapped.length; i++) remapped[i] = { ...remapped[i], entities: remapped[i].entities.map(fix) };
  // Symbols are placed by name (symbol.place, opening.add): keep new names unique among the drawing's, case-insensitively.
  const takenNames = new Set([...doc.symbols, ...BUILTIN_SYMBOLS].map((s) => s.name.toLowerCase()));
  for (let i = 0; i < remapped.length; i++) {
    const base = remapped[i].name;
    let name = base;
    for (let n = 2; takenNames.has(name.toLowerCase()); n++) name = `${base} (${n})`;
    takenNames.add(name.toLowerCase());
    if (name !== base) remapped[i] = { ...remapped[i], name };
  }
  const fresh = remapped;
  const ops: Op[] = remapped.map((def, k) => ({ op: "symbolDef", before: null, after: def, index: doc.symbols.length + k }));
  // Built-ins the library refers to but does not include are copied in too.
  const working: CadDocument = { ...doc, symbols: [...doc.symbols, ...remapped] };
  for (const def of remapped)
    for (const e of def.entities) {
      const refs = e.kind === "symbol" ? [e.symbolId] : e.kind === "wall" ? (e.openings ?? []).map((o) => o.symbolId).filter((x): x is string => !!x) : [];
      for (const r of refs)
        for (const o of ensureSymbolOps(working, r)) {
          const sd = o as Extract<Op, { op: "symbolDef" }>;
          ops.push({ ...sd, index: working.symbols.length });
          working.symbols.push(sd.after!);
        }
    }
  return { ops, added: fresh.length };
}

/** Is a symbol reachable from the drawing (instances, nested symbols, or wall openings)? Unreferenced cycles do not count. */
export function symbolInUse(doc: CadDocument, id: Id): boolean {
  const defs = new Map(doc.symbols.map((d) => [d.id, d]));
  const visited = new Set<Id>();
  const refs = (es: readonly Entity[]): Id[] => {
    const out: Id[] = [];
    for (const e of es) {
      if (e.kind === "symbol") out.push(e.symbolId);
      else if (e.kind === "wall") for (const o of e.openings ?? []) if (o.symbolId) out.push(o.symbolId);
    }
    return out;
  };
  // Edit-buffer copies are transient views of a definition, not uses of it.
  const queue = refs(doc.entities.filter((e) => !e.bufferOf));
  while (queue.length) {
    const sid = queue.pop() as Id;
    if (sid === id) return true;
    if (visited.has(sid)) continue;
    visited.add(sid);
    const d = defs.get(sid);
    if (d) queue.push(...refs(d.entities));
  }
  return false;
}

export function deleteSymbol(id: Id): boolean {
  const { doc } = store();
  const i = doc.symbols.findIndex((s) => s.id === id);
  if (i < 0 || symbolInUse(doc, id)) return false;
  store().commit({ label: "Delete Symbol", ops: [{ op: "symbolDef", before: doc.symbols[i], after: null, index: i }] });
  return true;
}

