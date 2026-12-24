// Shared by the Layers palette and the layer.delete command: what deleting a layer has to do.
import type { CadDocument, Id } from "../kernel/types";
import { type Op, removePatch } from "./ops";
import { onSheet } from "./sheetModel";

/** A docProps op that drops per-viewport overrides of the given layers, or null when none mention them. */
export function dropLayerOverridesOp(doc: CadDocument, layerIds: ReadonlySet<Id>): Op | null {
  const layouts = doc.layouts;
  if (!layouts?.some((l) => l.viewports.some((v) => v.layerOverrides && Object.keys(v.layerOverrides).some((k) => layerIds.has(k))))) return null;
  const after = layouts.map((l) => ({
    ...l,
    viewports: l.viewports.map((v) => {
      if (!v.layerOverrides || !Object.keys(v.layerOverrides).some((k) => layerIds.has(k))) return v;
      const { layerOverrides, ...rest } = v;
      const kept = Object.fromEntries(Object.entries(layerOverrides).filter(([k]) => !layerIds.has(k)));
      return Object.keys(kept).length ? { ...rest, layerOverrides: kept } : rest;
    }),
  }));
  return { op: "docProps", before: { layouts }, after: { layouts: after } };
}

/** The ops that delete a layer and everything on it, or why it must not be deleted. */
export function layerDeleteOps(doc: CadDocument, id: Id): { ops: Op[] } | { error: string } {
  const i = doc.layers.findIndex((l) => l.id === id);
  if (i < 0) return { error: "No such layer." };
  const layer = doc.layers[i];
  if (doc.layers.length <= 1) return { error: "The last layer cannot be deleted." };
  const onLayer = doc.entities.filter((e) => e.layerId === id);
  if (layer.locked || layer.frozen) return { error: `Layer "${layer.name}" is locked or frozen. Unlock it before deleting.` };
  if (onLayer.some((e) => e.locked)) return { error: `Layer "${layer.name}" holds locked objects. Unlock them before deleting the layer.` };
  const sheet = doc.layouts?.find((l) => onSheet(l).some((e) => e.layerId === id));
  if (sheet) return { error: `Layer "${layer.name}" is used on the sheet "${sheet.name}". Hide it instead.` };
  const doomed = new Set(onLayer.map((e) => e.id));
  // Deleting part of an in-place symbol edit must not rewrite the shared definition from what is left:
  // leave the edit session whole (the definition keeps what it already had).
  const session = doc.entities.find((e) => e.bufferOf && e.bufferInst);
  if (session && (doomed.has(session.bufferInst!) || onLayer.some((e) => e.bufferOf)))
    for (const e of doc.entities) if (e.bufferOf) doomed.add(e.id);
  const ops: Op[] = [...removePatch(doc, "", [...doomed]).ops];
  if (doc.activeLayerId === id) ops.push({ op: "activeLayer", before: id, after: doc.layers[i === 0 ? 1 : i - 1].id });
  ops.push({ op: "layer", before: layer, after: null, index: i });
  const drop = dropLayerOverridesOp(doc, new Set([id]));
  if (drop) ops.push(drop);
  return { ops };
}
