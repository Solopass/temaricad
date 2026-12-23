// Shapes that cover what lies under them: blank patches (wipeouts). They have no fill of their own kind and, unless
// asked for, no outline, so every renderer paints them here instead of the way it paints other shapes.
import type { SymbolPart } from "./prims";
import { apply } from "./transform";
import type { Entity, PolygonEntity } from "./types";

export type Cover = PolygonEntity & Required<Pick<PolygonEntity, "mask">>;

export const isCover = (e: Entity): e is Cover => e.kind === "polygon" && !!e.mask;

/** Whether its outline is part of the drawing. */
export const hasOutline = (e: Entity): boolean => (isCover(e) ? !!e.mask.frame : !(e.style?.noOutline && e.style.fill));

/** A cover in a placed symbol, where it goes. */
export const placedCover = (inst: Entity, part: SymbolPart & { e: Cover }): Cover => ({
  ...part.e,
  id: `${inst.id}:cover`,
  layerId: inst.layerId,
  points: part.e.points.map((p) => apply(part.T, p)),
});
