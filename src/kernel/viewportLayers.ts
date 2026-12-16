// Per-viewport layer overrides (freeze / colour), applied to the layer table before drawing a viewport.
import type { Id, Layer, LayerOverride, PaperViewport } from "./types";

/** The layers as one viewport sees them. Same array when the viewport has no overrides. */
export function layersForViewport<L extends Layer>(layers: readonly L[], vp: Pick<PaperViewport, "layerOverrides">): readonly L[] {
  const ov = vp.layerOverrides;
  if (!ov || !Object.keys(ov).length) return layers;
  return layers.map((l) => {
    const o = ov[l.id];
    if (!o) return l;
    return { ...l, ...(o.frozen ? { frozen: true } : {}), ...(o.color ? { color: o.color } : {}) };
  });
}

/** True when a viewport changes how any layer looks. */
export const hasLayerOverrides = (vp: Pick<PaperViewport, "layerOverrides">) => !!vp.layerOverrides && Object.keys(vp.layerOverrides).length > 0;

/** A copy of the overrides with `layerId` set (undefined/empty removes it). Returns undefined when none remain. */
export function withLayerOverride(vp: Pick<PaperViewport, "layerOverrides">, layerId: Id, o: LayerOverride | undefined): PaperViewport["layerOverrides"] {
  const next = { ...(vp.layerOverrides ?? {}) };
  if (o && (o.frozen || o.color)) next[layerId] = { ...(o.frozen ? { frozen: true } : {}), ...(o.color ? { color: o.color } : {}) };
  else delete next[layerId];
  return Object.keys(next).length ? next : undefined;
}
