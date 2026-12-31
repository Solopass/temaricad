// Rough weights of panels, from their size and what their name says they are made of. Estimates for handling and ordering,
// not for the engineer: the sheet only, without frames, clips or fasteners.
import type { SheetUnits } from "./sheetDims";

export interface PanelMaterial {
  /** As said in a sentence, with the thickness. */
  words: string;
  /** kg per m². */
  kgm2: number;
}
/**
 * Aluminum composite: ALUCOBOND PLUS lists 5.9 kg/m² at 3 mm and 7.6 at 4 mm (alucobond.com technical data), and other
 * thicknesses go on in that step. Phenolic (compact HPL) boards: a density of 1.35, the least that Fundermax states; its
 * typical 1.44 would be about 7% more. Where a name gives no thickness, the usual one is taken and said.
 */
const MATERIALS = [
  { names: /\b(acm|acp|composite|alucobond|alpolic|reynobond)\b/i, words: "aluminum composite", usual: 4, range: [3, 6], kgm2: (mm: number) => 5.9 + 1.7 * (mm - 3) },
  { names: /\b(phenolic|hpl|fundermax|trespa|stonewood|compact laminate)\b/i, words: "phenolic board", usual: 10, range: [4, 16], kgm2: (mm: number) => 1.35 * mm },
];

/** The first of the texts that names a material decides. Null when none does: then no weight is said. */
export function materialOf(...texts: (string | null | undefined)[]): PanelMaterial | null {
  for (const text of texts) {
    if (!text) continue;
    const found = MATERIALS.filter((m) => m.names.test(text));
    // "Composite" and "phenolic" in one name can't both be right.
    if (found.length > 1) return null;
    if (!found.length) continue;
    const [m] = found;
    const said = Number(/(\d+(?:\.\d+)?)\s*mm\b/i.exec(text)?.[1]);
    const mm = said >= m.range[0] && said <= m.range[1] ? said : m.usual;
    return { words: `${mm} mm ${m.words}${mm === said ? "" : " (the usual thickness, none is given)"}`, kgm2: m.kgm2(mm) };
  }
  return null;
}

/** In pounds for drawings in inches, else in kg. */
export const inWeight = (kg: number, units: SheetUnits) => (units === "in" ? kg / 0.45359237 : kg);
export const weightUnit = (units: SheetUnits) => (units === "in" ? "lb" : "kg");
export const weightText = (kg: number, units: SheetUnits) => {
  const v = inWeight(kg, units);
  return `about ${v < 10 ? +v.toFixed(1) : Math.round(v).toLocaleString("en-US")} ${weightUnit(units)}`;
};
/** One panel of a size, kg: its visible face, grown by as much as folded edges make the cut size bigger. */
export const sizeKilos = (s: { face: number; width: number; height: number; cutWidth: number; cutHeight: number }, m: PanelMaterial) => {
  const area = s.width * s.height;
  return area > 0 ? (m.kgm2 * s.face * ((s.cutWidth * s.cutHeight) / area)) / 1e6 : 0;
};
