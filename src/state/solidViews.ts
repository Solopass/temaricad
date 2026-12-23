// 3D views in the drawing. A view is a group of flat shapes. One of them carries what the view is made
// from (PolylineEntity.view3d), so the view can be opened again, changed and redrawn where it stands.
import { DEFAULT_EDGE_COLOR, MAX_SOLIDS, type RecipePicture, type SolidsRecipe, countSolids, pictureOf } from "../kernel/solidItems";
import { multiply } from "../kernel/transform";
import type { CadDocument, Entity, Id, PolylineEntity } from "../kernel/types";
import { type Vec2, cross, dist, sub } from "../kernel/vec";
import type { Op, Patch } from "./ops";

/** x' = a*x + b*y + e, y' = c*x + d*y + f: from the picture to the drawing. */
export interface Placement {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}
export const place = (m: Placement, p: Vec2): Vec2 => ({ x: m.a * p.x + m.b * p.y + m.e, y: m.c * p.x + m.d * p.y + m.f });

export function pictureBox(pic: RecipePicture) {
  const all = pic.areas.flatMap((r) => r.outer);
  const pick = (k: "x" | "y", f: (a: number, b: number) => number, start: number) => all.reduce((m, p) => f(m, p[k]), start);
  return { minX: pick("x", Math.min, Infinity), minY: pick("y", Math.min, Infinity), maxX: pick("x", Math.max, -Infinity), maxY: pick("y", Math.max, -Infinity) };
}

/** Walls are drawn at most as large as a detail at 1" = 1'-0", so that thin layers and their dimensions stay apart. */
const WALL_DETAIL = 12;
/** Paper mm: the longest side a wall gets by itself, which leaves room for its callouts and the title block on a letter sheet. */
const WALL_ROOM = 120;

/** How many times its real size a new wall is drawn on a layer of this scale (48 for 1/4" = 1'-0"). */
export function wallSize(pic: RecipePicture, layerScale: number): number {
  const box = pictureBox(pic);
  const most = (WALL_ROOM * layerScale) / Math.max(box.maxX - box.minX, box.maxY - box.minY);
  return Math.max(1, Math.floor(Math.min(layerScale / WALL_DETAIL, most) * 4) / 4);
}

export interface ViewLook {
  newId(): Id;
  /** The view's own layer, for pieces that don't name one. */
  layerId: Id;
  /** Outermost first; the last one is the view's own group. */
  groups: Id[];
  tags: string[];
}

/** The shapes of a view: coloured areas first, then outlines. */
export function viewShapes(doc: CadDocument, recipe: SolidsRecipe, pic: RecipePicture, m: Placement, look: ViewLook): PolylineEntity[] {
  const layers = new Set(doc.layers.map((l) => l.id));
  const itemOf = (solid: number) => recipe.solids[pic.piece[solid]];
  const make = (r: RecipePicture["edges"][number], style: Entity["style"]): PolylineEntity => {
    const item = itemOf(r.solid);
    const tags = [...new Set([...look.tags, ...(item.name ? [item.name] : [])])];
    return {
      id: look.newId(),
      layerId: item.layer && layers.has(item.layer) ? item.layer : look.layerId,
      kind: "polyline",
      closed: true,
      points: r.outer.map((p) => place(m, p)),
      ...(r.holes.length ? { holes: r.holes.map((h) => h.map((p) => place(m, p))) } : {}),
      style,
      groups: look.groups,
      ...(tags.length ? { tags } : {}),
    };
  };
  const areas = pic.areas.map((r) => {
    const material = itemOf(r.solid).material;
    if (!material || !r.map) return make(r, { fill: "solid", color: r.color, penWeight: 0.13 });
    const t = multiply({ a: m.a, b: m.c, c: m.b, d: m.d, e: m.e, f: m.f }, r.map);
    return make(r, { fill: material, fillColor: r.color, fillMap: [t.a, t.b, t.c, t.d, t.e, t.f], color: r.color, penWeight: 0.13 });
  });
  // The description rides on a shape of the view's own layer when there is one, so that layer is known later.
  const at = Math.max(0, pic.areas.findIndex((r) => !itemOf(r.solid).layer));
  areas[at] = { ...areas[at], view3d: { ...recipe, outline: pic.areas[at].outer, shapes: pic.areas.length + pic.edges.length } };
  return [...areas, ...pic.edges.map((r) => make(r, { color: recipe.edgeColor ?? DEFAULT_EDGE_COLOR, penWeight: 0.25 }))];
}

export interface FoundView {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: SolidsRecipe;
  placement: Placement;
}

/** How `from` was moved, turned, mirrored or scaled to become `to`, or null when its shape was changed. */
export function placementBetween(from: Vec2[], to: Vec2[]): Placement | null {
  if (from.length !== to.length || from.length < 3) return null;
  const best = (score: (p: Vec2) => number) => from.reduce((b, p, i) => (score(p) > score(from[b]) ? i : b), 0);
  const i = best((p) => dist(p, from[0]));
  const u = sub(from[i], from[0]);
  const j = best((p) => Math.abs(cross(u, sub(p, from[0]))));
  const v = sub(from[j], from[0]);
  const det = cross(u, v);
  if (Math.abs(det) < 1e-9) return null;
  const [s, t] = [sub(to[i], to[0]), sub(to[j], to[0])];
  const a = (s.x * v.y - t.x * u.y) / det;
  const b = (t.x * u.x - s.x * v.x) / det;
  const c = (s.y * v.y - t.y * u.y) / det;
  const d = (t.y * u.x - s.y * v.x) / det;
  if (Math.abs(a * d - b * c) < 1e-12) return null;
  const m = { a, b, c, d, e: to[0].x - a * from[0].x - b * from[0].y, f: to[0].y - c * from[0].x - d * from[0].y };
  const size = Math.max(...to.map((p) => dist(p, to[0])));
  return from.every((p, k) => dist(place(m, p), to[k]) <= 1e-4 * size + 1e-6) ? m : null;
}

/** The 3D view this object belongs to. "changed" when its shapes were reshaped, removed or grouped with others by hand, so it can't be redrawn. */
export function viewOf(doc: CadDocument, e: Entity | undefined): FoundView | "changed" | null {
  // Groups are outermost first; a view is the innermost group, whatever it was put into later.
  const group = e?.groups?.at(-1);
  if (!group) return null;
  const members = doc.entities.filter((x) => x.groups?.at(-1) === group);
  const carriers = members.filter((x): x is PolylineEntity => x.kind === "polyline" && !!x.view3d);
  if (!carriers.length) return null;
  const [carrier] = carriers;
  const placement = carriers.length === 1 && members.length === carrier.view3d!.shapes ? placementBetween(carrier.view3d!.outline, carrier.points) : null;
  if (!placement) return "changed";
  const { outline: _o, shapes: _s, ...recipe } = carrier.view3d!;
  return { carrier, members, recipe, placement };
}

/** Redraw a view from a new description, in its place in the drawing order. Throws when nothing would show. */
export function redrawPatch(doc: CadDocument, view: FoundView, recipe: SolidsRecipe, newId: () => Id): { patch: Patch; shapes: PolylineEntity[] } {
  if (countSolids(recipe.solids) > MAX_SOLIDS) throw new Error(`At most ${MAX_SOLIDS} solids in one view, repeats and back panels included (this has ${countSolids(recipe.solids)}).`);
  const pic = pictureOf(recipe);
  if (!pic.areas.length) throw new Error("Nothing of these solids can be seen.");
  const own = view.recipe.solids.flatMap((s) => (s.name ? [s.name] : []));
  const { carrier } = view;
  // Tags every shape has belong to the view; piece names are put back on by the new description.
  const tags = (carrier.tags ?? []).filter((t) => !own.includes(t) || view.members.every((e) => e.tags?.includes(t)));
  const shapes = viewShapes(doc, recipe, pic, view.placement, { newId, layerId: carrier.layerId, groups: carrier.groups!, tags });
  const gone = new Set(view.members.map((e) => e.id));
  const start = doc.entities.findIndex((e) => gone.has(e.id));
  const removes: Op[] = doc.entities.flatMap((entity, index) => (gone.has(entity.id) ? [{ op: "remove" as const, entity, index }] : [])).reverse();
  return { patch: { label: "Change 3D View", ops: [...removes, ...shapes.map((entity, i): Op => ({ op: "add", entity, index: start + i }))] }, shapes };
}
