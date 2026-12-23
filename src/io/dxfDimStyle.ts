// The look of a DIMENSION written by another program: its DIMSTYLE, the changes stored on the
// dimension itself (ACAD / DSTYLE extended data) and the header's defaults, as a DimLook.
import { readDimLook } from "../kernel/dimensions";
import type { ArrowKind, DimLook, DimNumber } from "../kernel/types";

type Pair = [number, string];

/** Dimension variables by DXF group code. Values stay strings, as in the file. */
export type DimVars = Map<number, string>;

/** Header names of the variables read here, for files with no DIMSTYLE to look in. */
const HEADER_NAMES: [number, string][] = [
  [3, "$DIMPOST"], [4, "$DIMAPOST"], [40, "$DIMSCALE"], [41, "$DIMASZ"], [42, "$DIMEXO"], [44, "$DIMEXE"], [45, "$DIMRND"], [73, "$DIMTIH"], [77, "$DIMTAD"], [78, "$DIMZIN"],
  [140, "$DIMTXT"], [142, "$DIMTSZ"], [143, "$DIMALTF"], [144, "$DIMLFAC"], [147, "$DIMGAP"], [170, "$DIMALT"], [171, "$DIMALTD"], [179, "$DIMADEC"], [270, "$DIMUNIT"], [271, "$DIMDEC"],
  [273, "$DIMALTU"], [277, "$DIMLUNIT"], [278, "$DIMDSEP"], [285, "$DIMALTZ"], [5, "$DIMBLK"],
];

export function headerDimVars(hv: (name: string) => string | undefined): DimVars {
  const out: DimVars = new Map();
  for (const [code, name] of HEADER_NAMES) {
    const v = hv(name);
    if (v !== undefined) out.set(code, v);
  }
  return out;
}

/** A DIMSTYLE record's variables. */
export function styleDimVars(items: Pair[]): DimVars {
  const out: DimVars = new Map();
  for (const [c, v] of items) {
    if (c === 1001) break;
    if (!out.has(c)) out.set(c, v);
  }
  return out;
}

/** The variables a dimension changes for itself: ACAD extended data, DSTYLE { code value ... }. */
export function overrideDimVars(items: Pair[]): DimVars {
  const out: DimVars = new Map();
  let i = items.findIndex(([c, v]) => c === 1001 && v.trim().toUpperCase() === "ACAD");
  if (i < 0) return out;
  for (i++; i < items.length && items[i][0] !== 1001 && !(items[i][0] === 1000 && items[i][1].trim().toUpperCase() === "DSTYLE"); i++);
  if (items[i]?.[0] !== 1000 || items[i + 1]?.[0] !== 1002) return out;
  for (i += 2; i + 1 < items.length && items[i][0] === 1070; i += 2) out.set(parseInt(items[i][1], 10), items[i + 1][1]);
  return out;
}

export function arrowKind(block: string): ArrowKind {
  const b = block.toUpperCase().replace(/^_/, "");
  if (b === "ARCHTICK" || b === "OBLIQUE") return "tick";
  if (b.startsWith("OPEN")) return "open";
  if (b.startsWith("DOT") || b === "SMALL" || b === "ORIGIN" || b === "ORIGIN2") return "dot";
  return "filled";
}

const FORM: Record<number, DimNumber["form"]> = { 3: "engineering", 4: "architectural", 5: "fractional" };

/**
 * The look for one dimension. `mmPerUnit` is the drawing unit; `annotationScale` is what the
 * dimension's layer will multiply paper sizes by; `drawnHeight` is the text height in the picture
 * the other program stored (drawing units), which wins over the style's when they differ. `drawnText`
 * is its words: older files don't record decimals or the decimal mark, so those are read off it.
 */
export function dimLookFrom(vars: DimVars, o: { mmPerUnit: number; annotationScale: number; drawnHeight?: number; drawnText?: string; blockName(handle: string): string | undefined }): DimLook | undefined {
  const num = (code: number, def: number) => {
    const v = parseFloat(vars.get(code) ?? "");
    return Number.isFinite(v) ? v : def;
  };
  const txt = num(140, 0.18) > 0 ? num(140, 0.18) : 0.18;
  const dimScale = num(40, 1);
  const height = o.drawnHeight && o.drawnHeight > 0 ? o.drawnHeight : txt * (dimScale > 0 ? dimScale : 1);
  // DIMSCALE 0 means "fit the layout's scale": the picture tells which one was used.
  const scale = dimScale > 0 ? dimScale : height / txt;
  const size = (v: number) => (Math.max(0, v) * scale * o.mmPerUnit) / o.annotationScale;

  const zin = num(78, 0);
  const post = (raw: string | undefined) => {
    // "\X" sends what follows below the line; here it just follows.
    const s = (raw ?? "").replace(/\\X/gi, "");
    const at = s.indexOf("<>");
    return at < 0 ? { suffix: s } : { prefix: s.slice(0, at), suffix: s.slice(at + 2) };
  };
  const altAt = (raw: string | undefined) => {
    const s = (raw ?? "").replace(/\\X/gi, "");
    const at = s.indexOf("[]");
    return at < 0 ? { suffix: s } : { prefix: s.slice(0, at), suffix: s.slice(at + 2) };
  };
  const lengthFactor = Math.abs(num(144, 1)) || 1;
  const seen = /\d([.,])(\d+)(?!.*\d[.,]\d)/.exec(o.drawnText ?? "");
  const comma = vars.has(278) ? num(278, 46) === 44 : seen?.[1] === ",";
  const places = (v: number) => Math.min(8, Math.max(0, Math.round(v)));
  const zeros = (z: number) => ({ dropLeading: (z & 4) !== 0, dropTrailing: (z & 8) !== 0, dropZeroFeet: (z & 3) === 0 || (z & 3) === 3, dropZeroInches: (z & 3) === 0 || (z & 3) === 2 });
  const number: DimNumber = {
    form: FORM[num(277, num(270, 2))] ?? "decimal",
    per: lengthFactor / o.mmPerUnit,
    decimals: places(num(271, seen ? seen[2].length : 4)),
    ...zeros(zin),
    ...(comma ? { mark: "," as const } : {}),
    ...(num(45, 0) > 0 ? { roundTo: num(45, 0) } : {}),
    ...post(vars.get(3)),
    ...(num(170, 0) === 1
      ? { alt: { form: FORM[num(273, 2)] ?? "decimal", per: (lengthFactor * (Math.abs(num(143, 25.4)) || 25.4)) / o.mmPerUnit, decimals: places(num(171, 2)), ...zeros(num(285, 0)), ...(comma ? { mark: "," as const } : {}), ...altAt(vars.get(4)) } }
      : {}),
  };
  const tick = num(142, 0);
  const block = (vars.get(342) && o.blockName(vars.get(342)!)) || vars.get(5);
  const angle = num(179, 0);
  return readDimLook({
    textHeight: ((height / 0.72) * o.mmPerUnit) / o.annotationScale, // DXF gives the capital height
    arrowSize: size(tick > 0 ? tick * Math.SQRT2 : num(41, 0.18)),
    arrow: tick > 0 ? "tick" : arrowKind(block ?? ""),
    extGap: size(num(42, 0.0625)),
    extBeyond: size(num(44, 0.18)),
    textGap: size(Math.abs(num(147, 0.09))),
    textPlacement: num(77, 0) === 0 ? "inline" : "above",
    textLevel: num(73, 1) !== 0,
    anglePrecision: places(angle < 0 ? num(271, 4) : angle),
    number,
  });
}
