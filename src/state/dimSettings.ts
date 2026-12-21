// Changing the drawing's dimension settings. One path for the dialog, `tcad` and the agent.
import { DIM_SETTING_KEYS } from "../kernel/dimensions";
import type { CadDocument, DimSettings } from "../kernel/types";
import type { Op } from "./ops";
import { useDocumentStore } from "./useDocumentStore";

/** Settings to change; `null` puts one back to what the drafting standard says. */
export type DimChanges = { [K in keyof DimSettings]?: DimSettings[K] | null };

/** The op that applies `changes`, or null when nothing would change. */
export function dimStyleOp(doc: CadDocument, changes: DimChanges): Op | null {
  const merged: DimChanges = { ...doc.dimStyle, ...changes };
  // Always in the same key order, so equal settings compare equal.
  const kept = DIM_SETTING_KEYS.filter((k) => merged[k] !== undefined && merged[k] !== null);
  const next = kept.length ? (Object.fromEntries(kept.map((k) => [k, merged[k]])) as DimSettings) : undefined;
  if (DIM_SETTING_KEYS.every((k) => next?.[k] === doc.dimStyle?.[k])) return null;
  return { op: "docProps", before: { dimStyle: doc.dimStyle }, after: { dimStyle: next } };
}

export function setDimStyle(changes: DimChanges) {
  const { doc, commit } = useDocumentStore.getState();
  const op = dimStyleOp(doc, changes);
  if (op) commit({ label: "Dimension Settings", ops: [op] });
}
