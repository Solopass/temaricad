// Shapes that cover what lies under them: blank patches (wipeouts) and pictures. They have no fill of their own kind and, unless
// asked for, no outline, so every renderer paints them here instead of the way it paints other shapes.
import type { SymbolPart } from "./prims";
import { apply } from "./transform";
import type { PictureEntity } from "./picture";
import type { Entity, PolygonEntity } from "./types";

export type Mask = PolygonEntity & Required<Pick<PolygonEntity, "mask">>;
export type Cover = Mask | PictureEntity;

export const isPicture = (e: Entity): e is PictureEntity => e.kind === "polygon" && !!e.picture;
export const isMask = (e: Entity): e is Mask => e.kind === "polygon" && !!e.mask;
export const isCover = (e: Entity): e is Cover => isMask(e) || isPicture(e);

/** Whether its outline is part of the drawing. */
export const hasOutline = (e: Entity): boolean => (isPicture(e) ? !!e.picture.frame && !e.picture.clip : isMask(e) ? !!e.mask.frame : !(e.style?.noOutline && e.style.fill));

/** A cover in a placed symbol, where it goes. */
export const placedCover = (inst: Entity, part: SymbolPart & { e: Cover }): Cover => ({
  ...part.e,
  id: `${inst.id}:cover`,
  layerId: inst.layerId,
  points: part.e.points.map((p) => apply(part.T, p)),
});
