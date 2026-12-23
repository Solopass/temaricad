// Arrange menu commands on the current selection. Each is one undo step.
import { relink } from "./viewNotes";
import type { Entity, Id } from "../kernel/types";
import type { Transform2D } from "../kernel/transform";
import { translation } from "../kernel/transform";
import { mirrorAcross, rotateAbout, scaleAbout, transformEntity, translateEntity } from "../kernel/edit";
import { entityBBox, unionBox } from "../kernel/prims";
import type { Vec2 } from "../kernel/vec";
import { booleanPolygons, entityToRings, groupLoops, type BooleanOp } from "../kernel/regionOps";
import { addPatch, replacePatch, type Op, type Patch } from "./ops";
import { postNotice } from "./notices";
import { newId, useDocumentStore } from "./useDocumentStore";
import { deleteEditablePatch, editableSelected } from "./selection";

const store = () => useDocumentStore.getState();

function selected(): Entity[] {
  const { doc, selection } = store();
  return editableSelected(doc, selection);
}

/** Centre of the selection's bounding box (guides excluded). */
export function selectionCenter(): Vec2 | null {
  const { index } = store();
  let box = null;
  for (const e of selected()) {
    const b = entityBBox(e, index.ctx);
    if (b) box = box ? unionBox(box, b) : b;
  }
  return box ? { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 } : null;
}

/**
 * Copies of `ents` under `T` with fresh ids. A copied dimension's refs follow
 * the copies of the entities it measures; refs to anything not copied are
 * dropped, so the copy does not snap back to the original geometry.
 */
export function copyEntities(ents: Entity[], T: Transform2D, idFn: () => Id = newId): Entity[] {
  const map = new Map<Id, Id>();
  const groups = new Map<Id, Id>();
  for (const e of ents) map.set(e.id, idFn());
  // A copied group is its own group, nesting included, so it doesn't stay glued to the original.
  const groupOf = (g: Id) => {
    let n = groups.get(g);
    if (!n) groups.set(g, (n = idFn()));
    return n;
  };
  for (const e of ents) e.groups?.forEach(groupOf);
  return ents.map((e) => {
    const c = transformEntity(e, T);
    const chain = c.kind === "dimension" ? c.groupId : undefined;
    const rest: Entity = { ...c, id: map.get(e.id)! };
    delete rest.groups;
    delete rest.bufferOf;
    delete rest.bufferInst;
    if (rest.kind === "dimension") delete rest.groupId;
    const nested = e.groups?.map(groupOf);
    const chainId = chain ? groupOf(chain) : undefined;
    // A callout or 3D dimension follows the copy of its view when that is copied too.
    relink(rest, (view) => groups.get(view));
    const base = { ...rest, id: map.get(e.id)!, ...(nested?.length ? { groups: nested } : {}), ...(chainId ? { groupId: chainId } : {}) } as Entity;
    if (base.kind === "dimension") {
      return { ...base, refs: base.refs.map((r) => (r && map.has(r.entityId) ? { ...r, entityId: map.get(r.entityId)! } : null)) };
    }
    return base;
  });
}

export type AlignEdge = "left" | "right" | "hcenter" | "top" | "bottom" | "vcenter";

/** Line the selection up on one edge of its collective box. Top is the upper edge (larger Y). */
export function alignSelection(edge: AlignEdge) {
  const { index } = store();
  const items = selected()
    .map((e) => ({ e, b: entityBBox(e, index.ctx) }))
    .filter((x): x is { e: Entity; b: NonNullable<ReturnType<typeof entityBBox>> } => !!x.b);
  if (items.length < 2) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { b } of items) {
    minX = Math.min(minX, b.minX);
    maxX = Math.max(maxX, b.maxX);
    minY = Math.min(minY, b.minY);
    maxY = Math.max(maxY, b.maxY);
  }
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const ops = [];
  for (const { e, b } of items) {
    const dx = edge === "left" ? minX - b.minX : edge === "right" ? maxX - b.maxX : edge === "hcenter" ? midX - (b.minX + b.maxX) / 2 : 0;
    const dy = edge === "bottom" ? minY - b.minY : edge === "top" ? maxY - b.maxY : edge === "vcenter" ? midY - (b.minY + b.maxY) / 2 : 0;
    if (dx === 0 && dy === 0) continue;
    ops.push({ op: "replace" as const, before: e, after: translateEntity(e, { x: dx, y: dy }), transform: translation(dx, dy) });
  }
  if (ops.length) store().commit({ label: "Align", ops });
}

function commitAndSelect(p: Patch, select: Id[]) {
  if (!p.ops.length) return;
  store().commit(p);
  store().setSelection(select);
}

export function duplicate(offset: Vec2) {
  const src = selected();
  if (!src.length) return;
  const copies = copyEntities(src, translation(offset.x, offset.y));
  commitAndSelect(addPatch(store().doc, "Duplicate", copies), copies.map((e) => e.id));
}

/** Most copies one array command may make. */
export const MAX_ARRAY = 10000;

/** `n` more copies, each `d` further along. */
export function stepAndRepeat(n: number, d: Vec2) {
  const src = selected();
  if (!src.length || n < 1) return;
  if (n * src.length > MAX_ARRAY) throw new Error(`Step and Repeat: at most ${MAX_ARRAY} objects (asked for ${n * src.length}).`);
  const all: Entity[] = [];
  for (let k = 1; k <= n; k++) all.push(...copyEntities(src, translation(d.x * k, d.y * k)));
  commitAndSelect(addPatch(store().doc, "Step and Repeat", all), all.map((e) => e.id));
}

/**
 * Polar array: `count` items in total (the original plus count-1 copies) spread
 * over `totalDeg` about `center`. A full 360° spreads them evenly without a
 * duplicate at the start.
 */
export function polarArray(count: number, totalDeg: number, center: Vec2) {
  const src = selected();
  if (!src.length || count < 2) return;
  if ((count - 1) * src.length > MAX_ARRAY) throw new Error(`Polar Array: at most ${MAX_ARRAY} objects (asked for ${(count - 1) * src.length}).`);
  const full = Math.abs(Math.abs(totalDeg) - 360) < 1e-9;
  const step = ((full ? totalDeg / count : totalDeg / (count - 1)) * Math.PI) / 180;
  const all: Entity[] = [];
  for (let k = 1; k < count; k++) all.push(...copyEntities(src, rotateAbout(center, step * k)));
  commitAndSelect(addPatch(store().doc, "Polar Array", all), all.map((e) => e.id));
}

function transformSelection(label: string, T: Transform2D) {
  const src = selected();
  if (!src.length) return;
  store().commit(
    replacePatch(
      label,
      src.map((e) => [e, transformEntity(e, T)]),
      { transform: T },
    ),
  );
}

export function rotateSelection(deg: number, about: Vec2) {
  // A whole turn (or none) changes nothing: no undo step.
  if (!Number.isFinite(deg) || Math.abs(deg % 360) < 1e-12) return;
  transformSelection("Rotate", rotateAbout(about, (deg * Math.PI) / 180));
}
export function scaleSelection(k: number, about: Vec2) {
  if (!Number.isFinite(k) || k <= 0 || Math.abs(k - 1) < 1e-12) return;
  transformSelection("Scale", scaleAbout(about, k));
}
/** Flip horizontal mirrors left↔right (across a vertical axis); vertical mirrors top↔bottom. */
export const flipSelection = (dir: "horizontal" | "vertical", about: Vec2) =>
  transformSelection(dir === "horizontal" ? "Flip Horizontal" : "Flip Vertical", mirrorAcross(about, dir === "horizontal" ? Math.PI / 2 : 0));

export function reorder(where: "front" | "back") {
  const { doc, selection } = store();
  const editable = new Set(editableSelected(doc, selection).map((e) => e.id));
  if (!editable.size) return;
  const before = doc.entities.map((e) => e.id);
  const sel = before.filter((id) => editable.has(id));
  const rest = before.filter((id) => !editable.has(id));
  const after = where === "front" ? [...rest, ...sel] : [...sel, ...rest];
  if (after.every((id, i) => id === before[i])) return;
  store().commit({ label: where === "front" ? "Bring to Front" : "Send to Back", ops: [{ op: "reorder", before, after }] });
}

const OP_LABEL: Record<BooleanOp, string> = { union: "Union", subtract: "Subtract", intersect: "Intersect" };

/** Combine two or more closed shapes with Union, Subtract (first minus rest), or Intersect. */
export function booleanSelection(op: BooleanOp): boolean {
  const { doc, index, selection } = store();
  // Selection (Set insertion) order, so "Subtract (First − Rest)" subtracts from the first-picked shape.
  const byId = new Map(editableSelected(doc, selection).map((e) => [e.id, e]));
  const src: Entity[] = [];
  for (const id of selection) {
    const e = byId.get(id);
    if (e) src.push(e);
  }
  if (src.length < 2) return false;
  const ringsList: Vec2[][][] = [];
  for (const e of src) {
    const r = entityToRings(e, index.ctx);
    if (!r) return false;
    ringsList.push(r);
  }
  let acc = ringsList[0];
  for (let i = 1; i < ringsList.length; i++) {
    acc = booleanPolygons(acc, ringsList[i], op);
    if (!acc.length) break;
  }
  // An empty result would just delete the sources; leave the drawing alone.
  if (!acc.length) {
    postNotice(op === "intersect" ? "The shapes don't overlap." : "Nothing is left after that operation.");
    return false;
  }
  const template = src[0];
  // Like join: keep the first shape's groups and every source's tags.
  const tags = [...new Set(src.flatMap((e) => e.tags ?? []))];
  const keep = { ...(template.groups?.length ? { groups: template.groups } : {}), ...(tags.length ? { tags } : {}) };
  const ops: Op[] = [];
  const nextIds: Id[] = [];
  // Remove in descending draw-order index so undo restores exact positions.
  const used = new Set(src.map((e) => e.id));
  const ordered = doc.entities
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => used.has(e.id))
    .sort((a, b) => b.i - a.i);
  for (const { e, i } of ordered) ops.push({ op: "remove", entity: e, index: i });
  const baseIdx = doc.entities.length - ordered.length;
  groupLoops(acc).forEach(({ outer: pts, holes }, k) => {
    const id = newId();
    nextIds.push(id);
    ops.push({
      op: "add",
      index: baseIdx + k,
      entity: {
        id,
        layerId: template.layerId,
        kind: "polyline",
        points: pts,
        closed: true,
        ...(holes.length ? { holes } : {}),
        ...(template.style ? { style: template.style } : {}),
        ...keep,
      },
    });
  });
  commitAndSelect({ label: OP_LABEL[op], ops }, nextIds);
  return true;
}


/** Delete the selected entities that are not locked (or on a locked or frozen layer). */
export function deleteSelection(): boolean {
  const { doc, selection } = store();
  const patch = deleteEditablePatch(doc, selection);
  if (!patch) return false;
  store().commit(patch);
  store().setSelection([]);
  return true;
}
