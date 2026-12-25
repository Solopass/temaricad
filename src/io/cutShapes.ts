// A DXF with only the shapes to cut, for a CNC router, laser, plasma or waterjet. Which shapes those are, and what is
// wrong with them, is worked out in kernel/cutPaths; the file has the same form as the panel cutting files (cutFiles).
import { isImperial } from "../kernel/panels";
import { type CutChoice, type CutNote, type CutPath, type CutResult, cutPaths } from "../kernel/cutPaths";
import { type PrimContext, bulgeArc, primBBox, unionBox } from "../kernel/prims";
import type { CadDocument, Id, Layer } from "../kernel/types";
import { MM_PER } from "../kernel/units";
import { plainDxf } from "./cutFiles";
import { encodeText, hexToAci, nameMaker } from "./dxfCodec";

export interface CutExport extends Omit<CutChoice, "say"> {
  /** Units of the file. Missing: inches in a drawing in feet or inches, else mm. */
  unit?: "in" | "mm";
  /** Leave the shapes where they are in the drawing. Missing: their lower left corner goes to 0,0. */
  keepPlace?: boolean;
}
/** How a file is written, apart from what is in it. */
export interface CutFile {
  keepPlace?: boolean;
  /** Leave the work and the depth out of the layer names. */
  plainNames?: boolean;
}
export interface CutCheck extends CutResult {
  unit: "in" | "mm";
  /** Overall size, in the units of the file. */
  width: number;
  height: number;
  /** `area` in square units of the file. */
  size2: number;
}

const inUnit = (mm: number, unit: "in" | "mm") => (unit === "in" ? +(mm / MM_PER.in).toFixed(4) : +mm.toFixed(3));

/** Every side a plain number of sixteenths (holes: thirty-seconds) when mm are read as inches, but not in real inches. */
const wasInches = (mm: number, parts: number) => mm > 0.01 && Math.abs(mm * parts - Math.round(mm * parts)) < 1e-4 && Math.abs(mm / MM_PER.in * parts - Math.round(mm / MM_PER.in * parts)) > 1e-3;
/** The longest sheet in inches, 48 x 120. */
const LONGEST = 120;
/** Narrower than this, mm, hardly anything is cut: 1/16". */
const FINEST = 1.6;

/**
 * Shapes that look 25.4 times too small, in a file in inches: numbers meant as inches were taken for mm. A part of
 * 8 x 6 mm is no even size in inches; one of 8 x 6 inches is. Of the shapes inside a part only the very narrow ones
 * count, because holes in mm are common in parts in inches.
 */
function tooSmall(r: CutResult, unit: "in" | "mm"): CutNote | null {
  if (unit === "mm") return null;
  const found = r.paths.filter((p) => p.closed).flatMap((p) => {
    const b = p.circle ? { w: p.circle.r * 2, h: p.circle.r * 2, at: p.circle.c } : boxOf(p);
    const grid = p.circle ? 32 : 16;
    if (!wasInches(b.w, grid) || !wasInches(b.h, grid)) return [];
    const part = !p.shallow && p.depth === 0;
    return (part && Math.max(b.w, b.h) <= LONGEST) || Math.min(b.w, b.h) < FINEST ? [{ ...b, p }] : [];
  });
  if (!found.length) return null;
  const size = ({ w, h, p }: (typeof found)[number], u: string) => (p.circle ? `a hole of ${+w.toFixed(4)} ${u}` : `${+w.toFixed(4)} x ${+h.toFixed(4)} ${u}`);
  const biggest = found.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a));
  return {
    type: "units",
    ids: [...new Set(found.flatMap((f) => f.p.ids))],
    at: biggest.at,
    message: `${found.length === 1 ? "A shape looks" : `${found.length} shapes look`} 25.4 times too small, as if inches were drawn as mm: ${size(biggest, "mm")} (${inUnit(biggest.w, "in")}${biggest.p.circle ? "" : ` x ${inUnit(biggest.h, "in")}`} in). Was ${size(biggest, "in")} meant? If the size in mm is right, make the file in mm.`,
  };
}

function boxOf(p: CutPath): { w: number; h: number; at: { x: number; y: number } } {
  const all = p.points.map((a, i) => (a.bulge ? primBBox(bulgeArc(a, p.points[(i + 1) % p.points.length], a.bulge)) : null) ?? { minX: a.x, minY: a.y, maxX: a.x, maxY: a.y });
  const b = all.reduce(unionBox);
  return { w: b.maxX - b.minX, h: b.maxY - b.minY, at: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } };
}

export function checkCut(doc: CadDocument, ctx: PrimContext | undefined, o: CutExport = {}): CutCheck {
  const unit = o.unit ?? (isImperial(doc.units) ? "in" : "mm");
  const r = cutPaths(doc, ctx, { ...o, say: (mm) => `${inUnit(mm, unit)} ${unit}` });
  const small = tooSmall(r, unit);
  return { ...r, notes: small ? [small, ...r.notes] : r.notes, unit, size2: unit === "in" ? +(r.area / MM_PER.in ** 2).toFixed(2) : +r.area.toFixed(1), width: r.box ? inUnit(r.box.maxX - r.box.minX, unit) : 0, height: r.box ? inUnit(r.box.maxY - r.box.minY, unit) : 0 };
}

/** The name of a layer in the file: its own, with the work and the depth behind it, where CNC programs and shops look for them. */
export function cutLayerName(l: Layer, unit: "in" | "mm"): string {
  if (!l.cut || l.cut.kind === "through") return l.name;
  const { kind, depth } = l.cut;
  return [l.name, ...(l.name.toLowerCase().includes(kind) ? [] : [kind]), ...(depth ? [`${inUnit(depth, unit)}${unit}`] : [])].join("_");
}

export function cutShapesDxf(doc: CadDocument, r: CutCheck, { keepPlace, plainNames }: CutFile = {}): string {
  const { x, y } = keepPlace || !r.box ? { x: 0, y: 0 } : { x: r.box.minX, y: r.box.minY };
  const at = <P extends { x: number; y: number }>(p: P): P => ({ ...p, x: p.x - x, y: p.y - y });
  const nameOf = nameMaker("LAYER");
  const names = new Map<Id, string>();
  const layers = doc.layers.filter((l) => r.paths.some((p) => p.layerId === l.id)).map((l) => {
    const name = encodeText(nameOf(plainNames ? l.name : cutLayerName(l, r.unit)));
    names.set(l.id, name);
    return { name, color: l.color ? hexToAci(l.color) : 7 };
  });
  // Single lines and what isn't cut through first, then from the inside out: a hole is cut while its part still holds on to the sheet.
  const order = (p: CutPath) => -(p.depth ?? Infinity);
  const paths = [...r.paths].sort((a, b) => (order(a) === order(b) ? 0 : order(a) - order(b)));
  return plainDxf(r.unit, layers, (pen) => {
    for (const p of paths) {
      const layer = names.get(p.layerId)!;
      if (p.circle) pen.circle(layer, at(p.circle.c), p.circle.r);
      else if (!p.closed && p.points.length === 2 && !p.points[0].bulge) pen.line(layer, at(p.points[0]), at(p.points[1]));
      else pen.outline(layer, p.points.map(at), p.closed);
    }
  });
}
