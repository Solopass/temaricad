// The fills and line weights that several kinds of views share. Only types are imported here: other files use these while
// they load, which works from any starting point only when this file waits for nothing.
import type { PieceRole } from "../kernel/elevation";
import type { Look } from "../kernel/panelDetails";
import type { StyleRef } from "../kernel/types";

/** Wood and concrete are cut through; insulation gets a tint under its pattern. */
export const LOOKS: Record<Look, StyleRef> = {
  panel: { fill: "solid", fillColor: "#7f978d", penWeight: 0.2 },
  metal: { fill: "solid", fillColor: "#b9bfc6", penWeight: 0.18 },
  seen: { fill: "solid", fillColor: "#f1f2f4", penWeight: 0.13 },
  insulation: { fill: "solid", fillColor: "#f8edc4", penWeight: 0.13 },
  sheathing: { fill: "solid", fillColor: "#e6e0d6", penWeight: 0.25 },
  wood: { fill: "solid", fillColor: "#e8c998", penWeight: 0.25 },
  concrete: { fill: "concrete", penWeight: 0.35 },
  sealant: { fill: "solid", fillColor: "#5b5f66", penWeight: 0.13 },
  rod: { fill: "solid", fillColor: "#ffffff", penWeight: 0.18 },
  strip: { fill: "solid", fillColor: "#5f7a6f", penWeight: 0.18 },
  frame: { fill: "solid", fillColor: "#d9dde2", penWeight: 0.35 },
  glass: { fill: "solid", fillColor: "#cfe6f2", penWeight: 0.13 },
  fastener: { fill: "solid", fillColor: "#3c4046", penWeight: 0.13 },
  membrane: { color: "#1f6fc4", penWeight: 0.6 },
  flashing: { penWeight: 0.5 },
  hidden: { dash: "dashed", penWeight: 0.25 },
  thin: { penWeight: 0.13 },
  perforated: { dash: "dotted", penWeight: 0.6 },
  earth: { fill: "earth", noOutline: true, penWeight: 0.13, color: "#7a6a55" },
  board: { fill: "solid", fillColor: "#e9eaec", penWeight: 0.18 },
};

export const SOLID = (fillColor: string, penWeight: number): StyleRef => ({ fill: "solid", fillColor, penWeight });

/** The looks of pieces that outside views and sections share. */
export const PLAIN = {
  base: SOLID("#ececec", 0.35),
  trim: SOLID("#ffffff", 0.25),
  glass: SOLID("#e4ebf0", 0.18),
  door: SOLID("#ffffff", 0.35),
  post: SOLID("#ffffff", 0.35),
  board: SOLID("#ffffff", 0.35),
  line: { penWeight: 0.18 },
  dash: { penWeight: 0.13, dash: "hidden" },
} satisfies Partial<Record<PieceRole, StyleRef>>;
