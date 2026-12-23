// Modify commands that a 2D CAD user reaches for: move and copy by a base
// point, mirror across a line, stretch by a crossing window, join, and
// select similar. Geometry in, patches out, so the tools and the tests share it.
import { mapCallout } from "../kernel/callout";
import type { BBox, Entity, WallEntity } from "../kernel/types";
import { mirrorAcross, translateEntity, transformEntity } from "../kernel/edit";
import { translation, type Transform2D } from "../kernel/transform";
import { type Vec2, add, angleOf, dist, dot, scale, sub } from "../kernel/vec";
import type { Grip, Op, Patch } from "./ops";
import { removePatch } from "./ops";
import { copyEntities } from "./arrange";
import { canSelect } from "./selection";
import { newId, useDocumentStore } from "./useDocumentStore";

const inside = (p: Vec2, b: BBox) => p.x >= b.minX - 1e-9 && p.x <= b.maxX + 1e-9 && p.y >= b.minY - 1e-9 && p.y <= b.maxY + 1e-9;

export function boxOf(a: Vec2, b: Vec2): BBox {
  return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
}

/** Move every entity by the same vector. Attached dimensions follow. */
export function movePatch(ents: Entity[], delta: Vec2): Patch | null {
  if (!ents.length || (delta.x === 0 && delta.y === 0)) return null;
  const T = translation(delta.x, delta.y);
  return {
    label: "Move",
    ops: ents.map((e) => ({ op: "replace" as const, before: e, after: translateEntity(e, delta), transform: T })),
  };
}

/** One copy of the selection at each destination, measured from `base`. */
export function copyPatch(docCount: number, ents: Entity[], base: Vec2, dests: Vec2[]): Patch | null {
  if (!ents.length) return null;
  const copies = dests.filter((p) => dist(p, base) > 1e-9).flatMap((p) => copyEntities(ents, translation(p.x - base.x, p.y - base.y)));
  if (!copies.length) return null;
  return { label: "Copy", ops: copies.map((entity, k) => ({ op: "add" as const, entity, index: docCount + k })) };
}

/** Mirror the selection across the line through `a` and `b`. */
export function mirrorPatch(ents: Entity[], a: Vec2, b: Vec2): Patch | null {
  if (!ents.length || dist(a, b) < 1e-9) return null;
  const T: Transform2D = mirrorAcross(a, angleOf(sub(b, a)));
  return {
    label: "Mirror",
    ops: ents.map((e) => ({ op: "replace" as const, before: e, after: transformEntity(e, T), transform: T })),
  };
}

interface StretchResult {
  after: Entity;
  transform?: Transform2D;
  grip?: Grip;
}

function moveEnds(a: Vec2, b: Vec2, box: BBox, delta: Vec2): { a: Vec2; b: Vec2; aIn: boolean; bIn: boolean } | null {
  const aIn = inside(a, box);
  const bIn = inside(b, box);
  if (!aIn && !bIn) return null;
  return { a: aIn ? add(a, delta) : a, b: bIn ? add(b, delta) : b, aIn, bIn };
}

/** Keep an opening on the same world point after one end of the wall moves. */
function reseat(before: WallEntity, after: WallEntity): WallEntity["openings"] {
  if (!before.openings?.length) return before.openings;
  const len0 = dist(before.a, before.b);
  const len1 = dist(after.a, after.b);
  if (len0 < 1e-9 || len1 < 1e-9) return [];
  const d0 = scale(sub(before.b, before.a), 1 / len0);
  const d1 = scale(sub(after.b, after.a), 1 / len1);
  return before.openings
    .map((o) => ({ ...o, at: dot(sub(add(before.a, scale(d0, o.at)), after.a), d1) }))
    .filter((o) => o.at - o.width / 2 >= -1e-6 && o.at + o.width / 2 <= len1 + 1e-6);
}

function stretchOne(e: Entity, box: BBox, delta: Vec2): StretchResult | null {
  if (delta.x === 0 && delta.y === 0) return null;
  const T = translation(delta.x, delta.y);
  const whole = (p: Vec2) => (inside(p, box) ? { after: translateEntity(e, delta), transform: T } : null);
  switch (e.kind) {
    case "line":
    case "doubleLine": {
      const m = moveEnds(e.a, e.b, box, delta);
      // Refuse to collapse the entity onto one point.
      if (!m || dist(m.a, m.b) <= 1e-6) return null;
      const after = { ...e, a: m.a, b: m.b };
      if (m.aIn && m.bIn) return { after, transform: T };
      return { after, grip: { handle: m.aIn ? "a" : "b", to: m.aIn ? m.a : m.b } };
    }
    case "wall": {
      const m = moveEnds(e.a, e.b, box, delta);
      // Refuse to collapse the entity onto one point.
      if (!m || dist(m.a, m.b) <= 1e-6) return null;
      let after: WallEntity = { ...e, a: m.a, b: m.b };
      if (!(m.aIn && m.bIn)) after = { ...after, openings: reseat(e, after) };
      if (m.aIn && m.bIn) return { after, transform: T };
      return { after, grip: { handle: m.aIn ? "a" : "b", to: m.aIn ? m.a : m.b } };
    }
    case "polyline":
    case "polygon":
    case "spline": {
      let any = false;
      let all = e.points.length > 0;
      const points = e.points.map((p) => {
        if (!inside(p, box)) {
          all = false;
          return p;
        }
        any = true;
        return add(p, delta);
      });
      // Holes follow the same rule as the outline, point by point.
      let holes: Vec2[][] | undefined;
      if (e.kind === "polyline" && e.holes?.length) {
        holes = e.holes.map((h) =>
          h.map((p) => {
            if (!inside(p, box)) {
              all = false;
              return p;
            }
            any = true;
            return add(p, delta);
          }),
        );
      }
      if (!any) return null;
      if (all) return { after: translateEntity(e, delta), transform: T };
      return { after: { ...e, points, ...(holes ? { holes } : {}) } };
    }
    case "circle":
    case "arc":
    case "ellipse":
      return whole(e.center);
    case "text": {
      if (!e.callout) return whole(e.position);
      // The words and the arrow stretch apart, like the ends of a line.
      const move = (p: Vec2) => (inside(p, box) ? add(p, delta) : p);
      const after = { ...e, position: move(e.position), ...mapCallout(e, move) };
      const still = [e.position, ...e.callout.points].filter((p) => !inside(p, box)).length;
      if (still === 1 + e.callout.points.length) return null;
      if (!still) return whole(e.position);
      return { after, ...(inside(e.callout.points[0], box) ? { grip: { handle: "tip", to: after.callout!.points[0] } } : {}) };
    }
    case "rect":
      return whole(e.center);
    case "symbol":
      return whole(e.position);
    case "guide":
      return whole(e.point);
    case "dimension": {
      if (!inside(e.linePoint, box)) return null;
      return { after: translateEntity(e, delta), transform: T };
    }
  }
}

/** Crossing-window stretch: points inside the box move by `delta`; the rest stay. */
export function stretchPatch(ents: Entity[], box: BBox, delta: Vec2): Patch | null {
  const ops: Op[] = [];
  for (const e of ents) {
    const r = stretchOne(e, box, delta);
    if (!r || r.after === e) continue;
    ops.push({ op: "replace", before: e, after: r.after, ...(r.transform ? { transform: r.transform } : {}), ...(r.grip ? { grip: r.grip } : {}) });
  }
  return ops.length ? { label: "Stretch", ops } : null;
}

interface ChainSeg {
  entity: Entity;
  pts: Vec2[];
  /** One bulge per segment (pts.length - 1). */
  bulges: number[];
}

/** True when every point lies strictly further along the chord direction than the last (no fold-backs). */
const collinear = (pts: Vec2[]) => {
  if (pts.length < 3) return true;
  const d = sub(pts[pts.length - 1], pts[0]);
  const len = Math.hypot(d.x, d.y);
  if (len < 1e-9) return false;
  const u = scale(d, 1 / len);
  let prev = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (Math.abs((p.x - pts[0].x) * u.y - (p.y - pts[0].y) * u.x) >= 0.5) return false;
    const along = (p.x - pts[0].x) * u.x + (p.y - pts[0].y) * u.y;
    if (along <= prev + 1e-9) return false;
    prev = along;
  }
  return true;
};

/** Lines and open polylines that meet end to end, as one chain each. Splines and closed shapes are left out. */
export function joinChains(ents: Entity[], tol = 0.5): { remove: Entity[]; add: Entity[] } | null {
  const segs: ChainSeg[] = [];
  for (const e of ents) {
    if (e.kind === "line") segs.push({ entity: e, pts: [e.a, e.b], bulges: [0] });
    else if (e.kind === "polyline" && !e.closed && e.points.length >= 2) {
      const bulges = e.points.slice(1).map((_, k) => e.bulges?.[k] ?? 0);
      segs.push({ entity: e, pts: e.points.slice(), bulges });
    }
  }
  if (segs.length < 2) return null;
  const used = new Set<number>();
  const made: Entity[] = [];
  const removed: Entity[] = [];
  const near = (a: Vec2, b: Vec2) => dist(a, b) <= tol;
  for (let i = 0; i < segs.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const chain = segs[i].pts.slice();
    const cb = segs[i].bulges.slice();
    const members = [segs[i].entity];
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < segs.length; j++) {
        if (used.has(j)) continue;
        const { pts, bulges } = segs[j];
        const rpts = pts.slice().reverse();
        const rb = bulges.map((b) => -b).reverse();
        const head = chain[0];
        const tail = chain[chain.length - 1];
        if (near(tail, pts[0])) {
          chain.push(...pts.slice(1));
          cb.push(...bulges);
        } else if (near(tail, pts[pts.length - 1])) {
          chain.push(...rpts.slice(1));
          cb.push(...rb);
        } else if (near(head, pts[pts.length - 1])) {
          chain.unshift(...pts.slice(0, -1));
          cb.unshift(...bulges);
        } else if (near(head, pts[0])) {
          chain.unshift(...rpts.slice(0, -1));
          cb.unshift(...rb);
        } else continue;
        used.add(j);
        members.push(segs[j].entity);
        grew = true;
      }
    }
    if (members.length < 2) continue;
    removed.push(...members);
    const layerId = members[0].layerId;
    const style = members[0].style;
    const groups = members[0].groups;
    const locked = members.some((e) => e.locked);
    const tags = [...new Set(members.flatMap((e) => e.tags ?? []))];
    const extra = { ...(groups?.length ? { groups } : {}), ...(tags.length ? { tags } : {}), ...(locked ? { locked: true as const } : {}) };
    const curved = cb.some((b) => Math.abs(b) > 1e-9);
    if (!curved && members.every((e) => e.kind === "line") && collinear(chain)) {
      made.push({ id: newId(), layerId, ...(style ? { style } : {}), ...extra, kind: "line", a: chain[0], b: chain[chain.length - 1] });
      continue;
    }
    let closed = false;
    if (chain.length >= (curved ? 3 : 4) && near(chain[0], chain[chain.length - 1])) {
      chain.pop(); // the last segment now closes the loop and keeps its bulge
      closed = true;
    }
    made.push({
      id: newId(),
      layerId,
      ...(style ? { style } : {}),
      ...extra,
      kind: "polyline",
      points: chain,
      closed,
      ...(curved ? { bulges: cb.slice(0, chain.length) } : {}),
    });
  }
  if (!made.length) return null;
  return { remove: removed, add: made };
}

/** Select every visible, unlocked object of the same kind on the same layer as the selection. */
export function selectSimilar() {
  const { doc, selection, setSelection } = useDocumentStore.getState();
  const picked = doc.entities.filter((e) => selection.has(e.id));
  if (!picked.length) return;
  const keys = new Set(picked.map((e) => `${e.kind}\0${e.layerId}`));
  setSelection(doc.entities.filter((e) => keys.has(`${e.kind}\0${e.layerId}`) && canSelect(doc, e)).map((e) => e.id));
}

/** Join the selection into chains. One undo step. */
export function joinSelection() {
  const { doc, selection, commit, setSelection } = useDocumentStore.getState();
  const joined = joinChains(doc.entities.filter((e) => selection.has(e.id) && canSelect(doc, e)));
  if (!joined) return;
  const remove = removePatch(doc, "Join", joined.remove.map((e) => e.id));
  const n = doc.entities.length - joined.remove.length;
  commit({ label: "Join", ops: [...remove.ops, ...joined.add.map((entity, k) => ({ op: "add" as const, entity, index: n + k }))] });
  setSelection(joined.add.map((e) => e.id));
}
