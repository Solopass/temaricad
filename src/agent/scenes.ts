// 3D pictures that belong together. A small model often draws one scene in several calls, all with the same `at`: a city
// tower by tower, a cabin and then its trees. `at` is the corner of a picture, so those pictures would lie on top of each
// other. What comes to the same corner is one scene: it joins the picture that stands there.
import type { SolidItem } from "../kernel/solidItems";
import { type FoundView, viewOf } from "../state/solidViews";
import type { BBox, CadDocument, Entity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { bboxOf, fail, ownObjects, round, store } from "./common";
import { setOf } from "./madeSets";

export interface Scene {
  name: string;
  view: FoundView;
  box: BBox;
}

const q = (s: string) => JSON.stringify(s);

/** The 3D views in the drawing that can be redrawn, walls left out. */
function scenes(doc: CadDocument): Scene[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.view3d || e.view3d.wall || e.bufferOf) return [];
    const view = viewOf(doc, e);
    const box = view && view !== "changed" ? bboxOf(view.members) : null;
    return box ? [{ name: setOf(e)?.name ?? e.id, view: view as FoundView, box }] : [];
  });
}

/** The agent's own scene whose lower left corner is at this point. */
export function sceneAt(at: Vec2): Scene | undefined {
  const own = ownObjects();
  return scenes(store().doc).find(({ box, view }) => {
    const near = Math.max(1, 1e-3 * Math.max(box.maxX - box.minX, box.maxY - box.minY));
    return Math.abs(box.minX - at.x) <= near && Math.abs(box.minY - at.y) <= near && view.members.every((e) => own.has(e.id));
  });
}

/** What a piece of this scene belongs to: a part added later, or what the scene began with, which goes by the scene's name. */
export const partOf = (scene: Scene, s: SolidItem) => s.part ?? scene.name;
export const partsOf = (scene: Scene) => [...new Set(scene.view.recipe.solids.map((s) => partOf(scene, s)))];

/** How many times real size the scene is drawn. */
export const scaleOf = ({ view: { placement: p } }: Scene) => Math.hypot(p.a, p.c);

/** Where a separate picture has room: right of this one. */
export const besideOf = ({ box }: Scene) => ({ x: round(box.maxX + 0.15 * (box.maxX - box.minX)), y: round(box.minY) });

/** A warning when a new picture came to lie over another 3D view. */
export function overScene(group: string | undefined): string[] {
  const all = scenes(store().doc);
  const mine = all.find((s) => s.view.carrier.groups?.at(-1) === group);
  if (!mine) return [];
  const area = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
  const under = all.find((s) => {
    const w = Math.min(s.box.maxX, mine.box.maxX) - Math.max(s.box.minX, mine.box.minX);
    const h = Math.min(s.box.maxY, mine.box.maxY) - Math.max(s.box.minY, mine.box.minY);
    return s !== mine && w > 0 && h > 0 && w * h > 0.1 * Math.min(area(s.box), area(mine.box));
  });
  if (!under) return [];
  const to = besideOf(under);
  return [
    `This picture lies over the 3D view ${q(under.name)}. If both show one scene, undo this and draw it again with "at" {"x": ${round(under.box.minX)}, "y": ${round(under.box.minY)}}: it then joins that picture, and x, y, z count from the same point. For a separate picture use an "at" clear of it, such as {"x": ${to.x}, "y": ${to.y}}.`,
  ];
}

/** Refuse to move or change single parts of a scene as flat shapes: the scene could not be redrawn after that. */
export function refusePart(ents: Entity[]) {
  const ids = new Set(ents.map((e) => e.id));
  for (const s of scenes(store().doc)) {
    if (!s.view.recipe.solids.some((x) => x.part) || !s.view.members.some((e) => ids.has(e.id)) || s.view.members.every((e) => ids.has(e.id))) continue;
    fail(`This is only a part of the 3D view ${q(s.name)}, so nothing was moved. To move a part in the scene draw it again with draw_solids, the same name and "at", and its new x, y, z. To move the whole picture use the name ${q(s.name)}.`);
  }
}

/** The parts that were added to the scenes among these shapes. */
export const partsAmong = (ents: Entity[]) => [...new Set(ents.flatMap((e) => (e.kind === "polyline" && e.view3d ? e.view3d.solids.flatMap((s) => (s.part ? [s.part] : [])) : [])))];
