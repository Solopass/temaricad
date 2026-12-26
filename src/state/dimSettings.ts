// Changing the drawing's dimension settings. One path for the dialog, `tcad` and the agent. The dialog's own steps, on the
// open drawing, are in dimSettingsCommands.ts.
import { DIM_SETTING_KEYS } from "../kernel/dimensions";
import type { CadDocument, DimSettings, DimensionEntity } from "../kernel/types";
import type { Op } from "./ops";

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

/** Dimensions that keep the look of the file they came from, leaving out what can't be edited. */
export const importedLooks = (doc: CadDocument): DimensionEntity[] => {
  const shut = new Set(doc.layers.filter((l) => l.locked || l.frozen || !l.visible).map((l) => l.id));
  return doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension" && !!e.look && !e.locked && !e.bufferOf && !shut.has(e.layerId));
};

/** Ops that make those dimensions follow the drawing's settings. Moved text goes back to its usual place. */
export const dropLooksOps = (doc: CadDocument): Op[] =>
  importedLooks(doc).map((before) => {
    const { look: _look, textShift: _shift, ...after } = before;
    return { op: "replace", before, after };
  });
