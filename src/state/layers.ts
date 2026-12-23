// Layer commands. Each is one undo step.
import type { Entity, Id, Layer } from "../kernel/types";
import type { Op } from "./ops";
import { layerDeleteOps } from "./layerDelete";
import { newId, useDocumentStore } from "./useDocumentStore";
import { canEditLayer, canSelect } from "./selection";
import { postNotice } from "./notices";

const store = () => useDocumentStore.getState();

export { SCALE_PRESETS, scaleLabel } from "./scales";

export function addLayer(): Id {
  const { doc } = store();
  const n = doc.layers.length + 1;
  let name = `Layer ${n}`;
  for (let i = n; doc.layers.some((l) => l.name === name); i++) name = `Layer ${i + 1}`;
  const active = doc.layers.find((l) => l.id === doc.activeLayerId);
  const layer: Layer = { id: newId("layer"), name, visible: true, locked: false, scale: active?.scale ?? 48 };
  store().commit({
    label: "New Layer",
    ops: [
      { op: "layer", before: null, after: layer, index: doc.layers.length },
      { op: "activeLayer", before: doc.activeLayerId, after: layer.id },
    ],
  });
  return layer.id;
}

export function updateLayer(id: Id, changes: Partial<Omit<Layer, "id">>, label = "Change Layer") {
  const { doc } = store();
  const i = doc.layers.findIndex((l) => l.id === id);
  if (i < 0) return;
  const before = doc.layers[i];
  const safe = { ...changes };
  if ("scale" in safe && !(typeof safe.scale === "number" && Number.isFinite(safe.scale) && safe.scale > 0)) delete safe.scale;
  const after = { ...before, ...safe };
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  store().commit({ label, ops: [{ op: "layer", before, after, index: i }] });
}

/** Delete a layer and everything on it. The last layer cannot be deleted; locked layers and objects block it. */
export function deleteLayer(id: Id): boolean {
  const { doc } = store();
  const plan = layerDeleteOps(doc, id);
  if ("error" in plan) {
    if (doc.layers.some((l) => l.id === id)) postNotice(plan.error, "error");
    return false;
  }
  store().commit({ label: "Delete Layer", ops: plan.ops });
  return true;
}

export function setActiveLayer(id: Id) {
  const { doc } = store();
  if (doc.activeLayerId === id || !doc.layers.some((l) => l.id === id)) return;
  store().commit({ label: "Set Active Layer", ops: [{ op: "activeLayer", before: doc.activeLayerId, after: id }] });
}

export function moveLayer(id: Id, delta: -1 | 1) {
  const { doc } = store();
  const before = doc.layers.map((l) => l.id);
  const i = before.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= before.length) return;
  const after = before.slice();
  [after[i], after[j]] = [after[j], after[i]];
  store().commit({ label: "Reorder Layers", ops: [{ op: "layerOrder", before, after }] });
}

export function moveSelectionToLayer(id: Id) {
  const { doc, selection } = store();
  if (!canEditLayer(doc, id)) {
    postNotice("That layer is locked or frozen.", "error");
    return;
  }
  const ops: Op[] = [];
  for (const e of doc.entities)
    if (selection.has(e.id) && e.layerId !== id && canSelect(doc, e)) ops.push({ op: "replace", before: e, after: { ...e, layerId: id } as Entity });
  if (ops.length) store().commit({ label: "Move to Layer", ops });
}
