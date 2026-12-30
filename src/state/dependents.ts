// Associativity: before a patch is recorded, add replace ops that keep
// dimensions attached to the geometry the patch changes. Runs once in
// commit(); undo/redo just invert the recorded patch.
import type { CadDocument, DimRef, DimensionEntity, Entity, Id } from "../kernel/types";
import { handleAt, resolveHandle } from "../kernel/handles";
import { relocateLinePoint } from "../kernel/dimensions";
import { type Transform2D, apply, applyDir } from "../kernel/transform";
import { type Vec2, dist, dot, mid, normalize, perp, sub, add, scale } from "../kernel/vec";
import type { Grip, Op, Patch } from "./ops";

const MATCH_TOL = 1e-6;

/** Value equality: per-entity transforms (alignSelection, stretchPatch) are distinct objects with equal numbers. */
const sameTransform = (p: Transform2D, q: Transform2D) =>
  Math.abs(p.a - q.a) < 1e-9 && Math.abs(p.b - q.b) < 1e-9 && Math.abs(p.c - q.c) < 1e-9 && Math.abs(p.d - q.d) < 1e-9 && Math.abs(p.e - q.e) < 1e-9 && Math.abs(p.f - q.f) < 1e-9;

interface Change {
  after: Entity;
  transform?: Transform2D;
  grip?: Grip;
}

/** The ends of a slanted dimension's line for moved points: the same line, each end level with its point as before. */
function slantFor(slant: [Vec2, Vec2], points: Vec2[]): [Vec2, Vec2] {
  if (dist(...slant) < 1e-9) return slant;
  const n = perp(normalize(sub(slant[1], slant[0])));
  const off = dot(slant[0], n);
  return slant.map((_, i) => add(points[i], scale(n, off - dot(points[i], n)))) as [Vec2, Vec2];
}

export function withDependents(doc: CadDocument, patch: Patch): Patch {
  const replaced = new Map<Id, Change>();
  const removed = new Set<Id>();
  const added: Entity[] = [];
  const dimAfter = new Map<Id, DimensionEntity>();
  for (const o of patch.ops) {
    if (o.op === "replace") {
      replaced.set(o.after.id, { after: o.after, transform: o.transform, grip: o.grip });
      if (o.after.kind === "dimension") dimAfter.set(o.after.id, o.after);
    } else if (o.op === "remove") removed.add(o.entity.id);
    else if (o.op === "add") added.push(o.entity);
  }
  if (!replaced.size && !removed.size) return patch;

  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const changed = (id: Id) => replaced.has(id) || removed.has(id);
  const extra: Op[] = [];
  const merged = new Set<Id>();

  for (const orig of doc.entities) {
    if (orig.kind !== "dimension" || removed.has(orig.id)) continue;
    const movedItself = dimAfter.has(orig.id);
    const touches = (orig.refs ?? []).some((r) => r && changed(r.entityId));
    if (!touches && !movedItself) continue;
    const basis = dimAfter.get(orig.id) ?? orig;
    const points = basis.points.slice();
    const refs: (DimRef | null)[] = (basis.refs ?? []).slice();
    let dirty = false;
    let transformed = false;
    // Re-attach end i; a same-handle, same-position match is not a change (style, tag, lock…).
    const attach = (i: number, ref: DimRef, nextRef: DimRef, nextPt: Vec2) => {
      if (ref.entityId !== nextRef.entityId || ref.handle !== nextRef.handle || dist(points[i], nextPt) > 1e-12) {
        refs[i] = nextRef;
        points[i] = nextPt;
        dirty = true;
      }
    };

    // A loaded dimension may carry more or fewer refs than points: only paired ones are tracked.
    (basis.refs ?? []).forEach((ref, i) => {
      if (!ref || i >= points.length) return;
      const target = byId.get(ref.entityId);
      if (!changed(ref.entityId)) {
        // The dimension moved but what it measures did not: it is no longer attached there.
        const p = target && resolveHandle(target, ref.handle);
        if (!p || dist(p, points[i]) > MATCH_TOL) {
          refs[i] = null;
          dirty = true;
        }
        return;
      }
      const oldPt: Vec2 = (target && resolveHandle(target, ref.handle)) ?? orig.points[i] ?? points[i];
      const r = replaced.get(ref.entityId);
      let want = oldPt;
      if (r?.transform) {
        want = apply(r.transform, oldPt);
        transformed = true;
      }
      else if (r?.grip && r.grip.handle === ref.handle) {
        // The dragged handle: whatever handle now sits at the drop point (a rectangle corner
        // dragged past its opposite corner gets a different name), else the same name.
        const name = handleAt(r.after, r.grip.to, 1e-6) ?? ref.handle;
        const p = resolveHandle(r.after, name);
        if (p) {
          attach(i, ref, { entityId: ref.entityId, handle: name }, p);
          return;
        }
      }
      // Re-attach at the (mapped) position on the result pieces.
      for (const cand of [...(r ? [r.after] : []), ...added]) {
        const name = handleAt(cand, want, MATCH_TOL * Math.max(1, Math.hypot(want.x, want.y) * 1e-6));
        if (name) {
          attach(i, ref, { entityId: cand.id, handle: name }, resolveHandle(cand, name)!);
          return;
        }
      }
      // A grip drag reshaped this entity: a handle that moved with it (circle quadrant, arc or
      // line midpoint, wall face corner) stays attached under its own name.
      if (r?.grip && target && r.after.kind === target.kind) {
        const p = resolveHandle(r.after, ref.handle);
        if (p) {
          attach(i, ref, { entityId: ref.entityId, handle: ref.handle }, p);
          return;
        }
      }
      // Nothing left there: keep the point, drop the link.
      refs[i] = null;
      points[i] = oldPt;
      dirty = true;
    });
    // A transform can leave every point in place (a circle rotated about its centre) and still
    // carry the dimension line or text offset with it, so those cases are checked below.
    if (!dirty && !transformed) continue;
    // If everything it measures went through one transform (and the dimension itself did
    // not move), the dimension line goes through it too — mirrors keep their side.
    // Every attached end must have gone through it: with one end moved and the other attached
    // but still, the dimension line is relocated instead. An unattached end (null) does not count.
    const hasRemovedRef = (basis.refs ?? []).some((r) => r && removed.has(r.entityId));
    const attached = (basis.refs ?? []).filter((r) => !!r).length;
    const activeTs = (basis.refs ?? [])
      .filter((r): r is DimRef => !!r && replaced.has(r.entityId))
      .map((r) => replaced.get(r.entityId)!.transform)
      .filter((t): t is Transform2D => !!t);
    const oneT = !movedItself && !hasRemovedRef && activeTs.length > 0 && activeTs.length === attached && activeTs.every((t) => sameTransform(t, activeTs[0])) ? activeTs[0] : undefined;
    // Extension lines at a slant: the line turns with what it measures, or stays where it is and its ends follow the points.
    const slant = basis.slant && !basis.solid ? (oneT ? (basis.slant.map((p) => apply(oneT, p)) as [Vec2, Vec2]) : slantFor(basis.slant, points)) : undefined;
    const linePoint = slant ? mid(...slant) : oneT ? apply(oneT, basis.linePoint) : relocateLinePoint(basis, points);
    // A dragged text offset is in model space. A rigid move of the measured geometry
    // rotates that offset with it; the link to the geometry stays.
    const textShift = basis.textShift && oneT ? applyDir(oneT, basis.textShift) : basis.textShift;
    if (!dirty && dist(linePoint, basis.linePoint) <= 1e-12 && (!textShift || !basis.textShift || dist(textShift, basis.textShift) <= 1e-12)) continue;
    const after: DimensionEntity = textShift ? { ...basis, points, refs, linePoint, textShift } : { ...basis, points, refs, linePoint };
    if (slant) after.slant = slant;
    extra.push({ op: "replace", before: orig, after });
    merged.add(orig.id);
  }
  if (!extra.length) return patch;
  const ops = patch.ops.filter((o) => !(o.op === "replace" && merged.has(o.after.id)));
  return { label: patch.label, ops: [...ops, ...extra] };
}
