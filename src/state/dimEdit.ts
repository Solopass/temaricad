// Dimension text and side, without redrawing the dimension.
import type { DimensionEntity, Entity } from "../kernel/types";
import { flipDimension } from "../kernel/dimensions";
import { host } from "../api/host";
import { replacePatch } from "./ops";
import { canSelect, editableSelected } from "./selection";
import { useDocumentStore } from "./useDocumentStore";

const store = () => useDocumentStore.getState();

const selectedDims = (): DimensionEntity[] => {
  const { doc, selection } = store();
  return editableSelected(doc, selection).filter((e): e is DimensionEntity => e.kind === "dimension");
};

/** Prompt for one dimension, or for every selected dimension when none is passed. Blank restores the measured value. */
export async function editDimensionText(only?: DimensionEntity) {
  if (only && !canSelect(store().doc, only)) return;
  const dims = only ? [only] : selectedDims();
  if (!dims.length) return;
  const current = dims.length === 1 ? (dims[0].textOverride ?? "") : "";
  const seq = store().loadSeq;
  const text = await host().prompt("Dimension text. Leave blank for the measured value. <> stands for the measurement.", current);
  if (text === null) return;
  // A different drawing was loaded while the prompt was open: the ids no longer mean the same entities.
  if (store().loadSeq !== seq) return;
  // The prompt is async: act on the dimensions as they are now, not as they were when it opened.
  const { doc } = store();
  const pairs: [Entity, Entity][] = [];
  for (const d of dims) {
    const live = doc.entities.find((e): e is DimensionEntity => e.id === d.id && e.kind === "dimension" && canSelect(doc, e));
    if (!live || (live.textOverride ?? "") === text) continue;
    const after: DimensionEntity = { ...live, textOverride: text };
    // Clearing the text drops the override rather than storing "".
    if (text === "") delete after.textOverride;
    pairs.push([live, after]);
  }
  if (!pairs.length) return;
  store().commit(replacePatch(text === "" ? "Clear Dimension Text" : "Dimension Text", pairs));
}

/** Mirror the dimension line to the other side of what it measures. */
export function flipSelectedDimensions() {
  const pairs: [Entity, Entity][] = [];
  for (const d of selectedDims()) {
    const after = flipDimension(d);
    if (after.linePoint.x !== d.linePoint.x || after.linePoint.y !== d.linePoint.y) pairs.push([d, after]);
  }
  if (pairs.length) store().commit(replacePatch("Flip Dimension", pairs));
}
