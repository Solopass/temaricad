// Pure part of in-place symbol editing: no store import, so commit() can call it.
import type { CadDocument, Entity, Id, SymbolDef, SymbolInstanceEntity } from "../kernel/types";
import { symbolTransform } from "../kernel/prims";
import { invert, multiply, rotation, scaling, translation } from "../kernel/transform";
import type { Op } from "./ops";
import { transformEntity } from "../kernel/edit";
import { explodeChild } from "./symbolParts";

/** True when symbol `from` is `target` or nests it, directly or through other definitions. */
export function nestsSymbol(doc: CadDocument, from: Id, target: Id): boolean {
  const defs = new Map(doc.symbols.map((d) => [d.id, d]));
  const seen = new Set<Id>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop() as Id;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const c of defs.get(id)?.entities ?? []) {
      if (c.kind === "symbol") stack.push(c.symbolId);
      else if (c.kind === "wall") for (const o of c.openings ?? []) if (o.symbolId) stack.push(o.symbolId);
    }
  }
  return false;
}

export function editingSymbol(doc: CadDocument): { defId: string; instanceId: string } | null {
  const b = doc.entities.find((e) => e.bufferOf && e.bufferInst);
  return b?.bufferOf && b.bufferInst ? { defId: b.bufferOf, instanceId: b.bufferInst } : null;
}

const strip = (e: Entity): Entity => {
  if (!e.bufferOf && !e.bufferInst) return e;
  const { bufferOf: _a, bufferInst: _b, ...rest } = e;
  return rest as Entity;
};

function roundVal(v: unknown): unknown {
  if (typeof v === "number") return Math.round(v * 1e4) / 1e4;
  if (Array.isArray(v)) return v.map(roundVal);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) if (k !== "bufferOf" && k !== "bufferInst") o[k] = roundVal(val);
    return o;
  }
  return v;
}

function toLocal(inst: SymbolInstanceEntity, def: SymbolDef, bufs: Entity[], doc: CadDocument): Entity[] {
  const { scaleX, scaleY, rotation: rot, position } = inst;
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || Math.abs(scaleX) < 1e-9 || Math.abs(scaleY) < 1e-9) return def.entities;
  const T = symbolTransform(def.origin, position, rot, scaleX, scaleY);
  const det = T.a * T.d - T.b * T.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return def.entities;
  const env = { doc };
  // A child that explodes into several entities needs distinct ids: the first keeps the child's own
  // id (so a no-op edit compares equal), the rest get a suffix that no other buffer entity uses.
  const used = new Set(bufs.map((b) => b.id));
  const idsFor = (base: Id) => {
    let sub = 0;
    return () => {
      if (sub++ === 0) return base;
      let id = `${base}_${sub}`;
      while (used.has(id)) id = `${base}_${++sub}`;
      used.add(id);
      return id;
    };
  };
  if (scaleX === scaleY) {
    const inv = invert(T);
    return bufs.flatMap((e) => {
      const clean = strip(e);
      return explodeChild(clean, inv, 1 / scaleX, 1 / scaleY, -rot, idsFor(clean.id), clean.layerId, 0, env).map(strip);
    });
  }
  // Non-uniform scale: undo the rotation first (so circles, arcs and ellipses are axis-aligned
  // when the inverse scaling hits them), then undo the scaling and the placement.
  const unrotate = multiply(translation(position.x, position.y), multiply(rotation(-rot), translation(-position.x, -position.y)));
  const rest = multiply(translation(def.origin.x, def.origin.y), multiply(scaling(1 / scaleX, 1 / scaleY), translation(-position.x, -position.y)));
  return bufs.flatMap((e) => {
    const clean = strip(e);
    const upright = { ...transformEntity(clean, unrotate), id: clean.id } as Entity;
    return explodeChild(upright, rest, 1 / scaleX, 1 / scaleY, 0, idsFor(clean.id), clean.layerId, 0, env).map(strip);
  });
}

/**
 * True when `ops` would remove every in-place copy of the symbol being edited by some
 * step other than Finish Symbol or Delete Layer. That would empty the shared definition
 * and leave an invisible, unselectable instance, so the caller refuses the step.
 */
export function emptiesEditBuffer(doc: CadDocument, ops: readonly Op[], label: string): boolean {
  const session = editingSymbol(doc);
  if (!session || label === "Finish Symbol" || label === "Delete Layer") return false;
  const isBuf = (e: Entity) => e.bufferOf === session.defId && e.bufferInst === session.instanceId;
  const live = new Set(doc.entities.filter(isBuf).map((e) => e.id));
  if (!live.size) return false;
  for (const o of ops) {
    if (o.op === "add" && isBuf(o.entity)) live.add(o.entity.id);
    else if (o.op === "remove") live.delete(o.entity.id);
    else if (o.op === "replace") {
      if (isBuf(o.after)) live.add(o.after.id);
      else live.delete(o.before.id);
    }
  }
  return live.size === 0;
}

/** A symbolDef op that makes the definition match the in-place copies, or null when it already does. */
export function symbolEditOp(before: CadDocument, after: CadDocument, label: string): Op | null {
  const session = editingSymbol(before);
  if (!session) return null;
  const inst = after.entities.find((e) => e.id === session.instanceId);
  if (!inst || inst.kind !== "symbol") return null;
  // The op is applied to `after`, so the splice index must come from there: earlier symbolDef ops in
  // the same patch may have added or removed definitions ahead of this one.
  // A definition the patch removed stays removed: an op built from `before` would bring it back.
  const index = after.symbols.findIndex((s) => s.id === session.defId);
  if (index < 0) return null;
  const def = after.symbols[index];
  const bufs = after.entities.filter((e) => e.bufferOf === session.defId && e.bufferInst === session.instanceId);
  if (!bufs.length) {
    // Finishing the edit or deleting a layer removes the buffers; neither may empty the shared definition.
    if (label === "Finish Symbol" || label === "Delete Layer") return null;
    if (!before.entities.some((e) => e.bufferOf === session.defId)) return null;
    return { op: "symbolDef", before: def, after: { ...def, entities: [] }, index };
  }
  const local = toLocal(inst, def, bufs, after);
  if (JSON.stringify(roundVal(def.entities)) === JSON.stringify(roundVal(local))) return null;
  return { op: "symbolDef", before: def, after: { ...def, entities: local, layered: undefined }, index };
}
