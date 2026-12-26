// The steps of the dimension settings window, on the open drawing.
import { type DimChanges, dimStyleOp, dropLooksOps } from "./dimSettings";
import { useDocumentStore } from "./useDocumentStore";

export function applyToImported() {
  const { doc, commit } = useDocumentStore.getState();
  const ops = dropLooksOps(doc);
  if (ops.length) commit({ label: "Dimension Settings", ops });
}

export function setDimStyle(changes: DimChanges) {
  const { doc, commit } = useDocumentStore.getState();
  const op = dimStyleOp(doc, changes);
  if (op) commit({ label: "Dimension Settings", ops: [op] });
}
