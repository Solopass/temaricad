// Puts a plan that was made from the floor plan into the drawing: a new one at the right of what is there with a title,
// one that is there already in its old place, with its title and the groups around it.
import { entityBBox, unionBox } from "../../kernel/prims";
import type { BBox, Entity, Id, Layer, PolylineEntity } from "../../kernel/types";
import type { Vec2 } from "../../kernel/vec";
import type { Op } from "../../state/ops";
import type { PlanAt } from "../../state/planViews";
import { moveTitle, nextNumber, titleShapes, viewTitles } from "../../state/viewMarks";
import { CommandError, assertLayerWritable, layerByRef, pointArg } from "../registry";
import type { SessionLike } from "../session";
import { newId } from "../session";

/** The layer with this name and scale, or a new one: pictures at another scale want a layer of their own. */
export function ownLayer(layers: Layer[], name: string, scale: number): { layer: Layer; ops: Op[] } {
  for (let n = 1; ; n++) {
    const full = n === 1 ? name : `${name} ${n}`;
    const there = layers.find((l) => l.name === full);
    if (there && (there.scale !== scale || there.locked || there.frozen || !there.visible)) continue;
    if (there) return { layer: there, ops: [] };
    const layer: Layer = { id: newId("layer"), name: full, visible: true, locked: false, scale };
    return { layer, ops: [{ op: "layer", before: null, after: layer, index: layers.length }] };
  }
}

interface Made {
  shapes: Entity[];
  group: Id;
  carrier: PolylineEntity;
  box: BBox;
  title: Vec2;
}
interface Found {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: { title?: string; foot: Vec2 };
  by: Vec2;
}
export function placePlan<M extends Made>(
  s: SessionLike,
  a: Record<string, unknown>,
  o: { was: Found | undefined; name: string; label: string; key: "foundation" | "framing" | "openingTypes"; own?: { name: string; scale: number }; make(at: PlanAt): M },
): { made: M; number?: string; created: Id[] } {
  const { was } = o;
  const mine = o.own && a.layer === undefined && !was ? ownLayer(s.doc.layers, o.own.name, o.own.scale) : null;
  const layer: Layer = mine?.layer ?? layerByRef(s, a.layer ?? was?.carrier.layerId ?? s.doc.activeLayerId);
  const doc = mine?.ops.length ? { ...s.doc, layers: [...s.doc.layers, layer] } : s.doc;
  assertLayerWritable(layer);
  if (was) assertLayerWritable(layerByRef(s, was.carrier.layerId));
  if (was && a.at !== undefined) throw new CommandError("bad_args", 'This plan is there already and keeps its place; move it like any group. "at" is for a new one.', { argument: "at" });
  let by: Vec2 = was?.by ?? { x: 0, y: 0 };
  if (!was) {
    const { box } = o.make({ by, layer, newId });
    if (a.at !== undefined) {
      const p = pointArg(a.at, s.doc.units, "at");
      by = { x: p.x - box.minX, y: p.y - box.minY };
    } else {
      const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
      const there = s.doc.entities.reduce<BBox | null>((b, e) => {
        const c = shown.has(e.layerId) && !e.bufferOf && e.kind !== "guide" ? entityBBox(e, s.index.ctx) : null;
        return b && c ? unionBox(b, c) : (b ?? c);
      }, null);
      // Level with the floor plan, so that one can look across from one to the other.
      by = { x: there ? there.maxX + 25 * (layer.scale || 1) - box.minX : 0, y: 0 };
    }
  }
  const group = was?.carrier.groups?.at(-1);
  const made = o.make({ by, layer, newId, ...(group ? { group } : {}) });
  let title = viewTitles(s.doc).find((t) => t.group === was?.recipe.title)?.group;
  let number: string | undefined;
  const fresh = [...made.shapes];
  if (!was && a.titles !== false) {
    number = nextNumber(doc, layer.id, made.title);
    const t = titleShapes(doc, { number, name: o.name, at: made.title }, { layer, newId });
    title = t.group;
    fresh.push(...t.shapes);
  }
  const recipe = made.carrier[o.key]!;
  if (title) recipe.title = title;

  const gone = new Set(was?.members.map((e) => e.id));
  const outer = was?.carrier.groups?.slice(0, -1) ?? [];
  // The title keeps its distance to the plan above it and the notes below it.
  const then = was?.recipe.foot;
  const along = title && then ? moveTitle(s.doc, title, { x: recipe.foot.x - then.x, y: recipe.foot.y - then.y }) : [];
  const ops: Op[] = [];
  for (let i = s.doc.entities.length - 1; i >= 0; i--) if (gone.has(s.doc.entities[i].id)) ops.push({ op: "remove", entity: s.doc.entities[i], index: i });
  const n = s.doc.entities.length - ops.length;
  fresh.forEach((e, i) => ops.push({ op: "add", entity: outer.length ? ({ ...e, groups: [...outer, ...(e.groups ?? [])] } as Entity) : e, index: n + i }));
  s.commit({ label: o.label, ops: [...(mine?.ops ?? []), ...along, ...ops] });
  return { made, ...(number ? { number } : {}), created: fresh.map((e) => e.id) };
}
