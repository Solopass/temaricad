// Reads a view of a panel layout from a file.
import { fixingDefaults, readFixing } from "./fixings";
import { detailDefaults } from "./panelDetails";
import { readPanels } from "./panels";
import type { PanelView } from "./types";
import { readSection, sectionDefaults } from "./wallSection";

/** Throws with what is wrong. */
export function readView(raw: Record<string, unknown>): PanelView {
  const { kind, layout, columns } = raw;
  if (kind !== "sections" && kind !== "fixings") throw new Error('"kind" must be sections or fixings.');
  if (!Number.isInteger(columns) || (columns as number) < 1) throw new Error('"columns" must be a whole number.');
  const of = readPanels(raw.of);
  if (kind === "sections" && !of.cuts) throw new Error("There is no section to draw.");
  return {
    kind, of, columns: columns as number,
    ...(typeof layout === "string" ? { layout } : {}),
    ...(kind === "sections" ? { section: readSection(raw.section, sectionDefaults("mm", detailDefaults(of.system === "phenolic" ? "phenolic" : "composite", "mm"))) } : { fixing: readFixing(raw.fixing, fixingDefaults("mm")) }),
  };
}
