/** The dash a stroke should use. An object's own pattern wins; otherwise the layer's. */
export function effectiveDash(entityDash: string | undefined, layerDash: string | undefined): string {
  if (entityDash) return entityDash;
  return layerDash || "solid";
}
