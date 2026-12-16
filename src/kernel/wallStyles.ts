// Built-in wall assemblies. Layers run from the right-hand face to the left-hand one (looking along the wall).
// Thicknesses are millimetres; the wall's total thickness is their sum.
import type { WallLayer } from "./types";

export interface WallStylePreset {
  id: string;
  name: string;
  layers: WallLayer[];
}

export const WALL_STYLES: WallStylePreset[] = [
  {
    id: "stud",
    name: "Stud wall (drywall both sides)",
    layers: [
      { name: "Drywall", thickness: 13, fill: "gray25" },
      { name: "Stud cavity", thickness: 89, fill: "wood" },
      { name: "Drywall", thickness: 13, fill: "gray25" },
    ],
  },
  {
    id: "insulated",
    name: "Insulated exterior wall",
    layers: [
      { name: "Siding", thickness: 16, fill: "wood" },
      { name: "Sheathing", thickness: 13, fill: "ansi31" },
      { name: "Insulation", thickness: 140, fill: "insulation" },
      { name: "Drywall", thickness: 13, fill: "gray25" },
    ],
  },
  {
    id: "double-cavity",
    name: "Double cavity masonry wall",
    layers: [
      { name: "Brick veneer", thickness: 100, fill: "brick" },
      { name: "Air cavity", thickness: 50 },
      { name: "Block", thickness: 100, fill: "concrete" },
      { name: "Insulated cavity", thickness: 75, fill: "insulation" },
      { name: "Inner block", thickness: 100, fill: "concrete" },
    ],
  },
  {
    id: "brick-cavity",
    name: "Brick and block cavity wall",
    layers: [
      { name: "Brick", thickness: 100, fill: "brick" },
      { name: "Cavity insulation", thickness: 75, fill: "insulation" },
      { name: "Block", thickness: 100, fill: "concrete" },
    ],
  },
];

export const wallStyleRef = (ref: string): WallStylePreset | undefined => WALL_STYLES.find((s) => s.id === ref || s.name === ref);
