/** The dash a stroke should use. An object's own pattern wins; otherwise the layer's. */
export function effectiveDash(entityDash: string | undefined, layerDash: string | undefined): string {
  if (entityDash) return entityDash;
  return layerDash || "solid";
}

/** Paper millimetres. An object's pen wins; otherwise the layer lineweight. */
export function effectivePen(entityPen: number | undefined, layerPen: number | undefined, fallback = 0.25): number {
  if (entityPen && entityPen > 0) return entityPen;
  if (layerPen && layerPen > 0) return layerPen;
  return fallback;
}
