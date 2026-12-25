// Display list for plotting: the drawing as renderer-neutral marks.
// Units: geometry and text height in MODEL mm; pen widths, dash lengths and
// dot radii in PAPER mm (they never scale with the plot scale). Guides are
// construction lines and are not plotted.
import { type Paint, paintOf } from "../kernel/materials";
import type { CadDocument, Entity, Layer, Id } from "../kernel/types";
import { drawnWith, type PrimContext, flattenPrim, paintSymbol, primsOf, symbolTexts, entityBBox, unionBox } from "../kernel/prims";
import { calloutLine } from "../kernel/callout";
import { type Cover, hasOutline, isCover, isPicture, placedCover } from "../kernel/cover";
import { type TextLook, lookOf } from "../kernel/fonts";
import { pictureBox, pictureRings } from "../kernel/picture";
import { endingKind, endingOutline, endingSize, pathEnds } from "../kernel/endings";
import { dimStyleOf, dimGeometry } from "../kernel/dimensions";
import { entityHatch, hatchScale, outlineOf, patternById, symbolFill } from "../kernel/hatch";
import { wallLayerFills } from "../kernel/wallSolver";
import { LINE_HEIGHT, type TextAlign, shownText, textLines } from "../kernel/textMetrics";
import type { BBox } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { effectiveDash, effectivePen } from "../kernel/linetype";

export type Mark =
  | { t: "stroke"; pts: Vec2[]; closed: boolean; /** paper mm */ pen: number; color: string; /** paper mm */ dash?: number[] }
  | { t: "fill"; rings: Vec2[][]; color: string; /** a material or fade; `color` is what stands in for it */ paint?: Paint; /** blank paper: this colour even when all plots black */ blank?: true }
  | { t: "image"; /** PNG or JPEG data URL */ href: string; /** its lower left, lower right and upper left corners */ at: [Vec2, Vec2, Vec2]; /** the part that shows */ rings: Vec2[][]; opacity: number }
  | { t: "dot"; p: Vec2; /** paper mm */ r: number; color: string }
  | { t: "text"; pos: Vec2; angle: number; str: string; /** model mm (em) */ height: number; align: TextAlign; /** letter stretch along the baseline, default 1 */ widthFactor?: number; look?: TextLook; color: string; /** paper mm [x, y, w, h] the text is cut to (a layout viewport) */ clip?: [number, number, number, number] };

/** Dash patterns in paper mm (the canvas uses screen-pixel versions). */
export const PLOT_DASHES: Record<string, number[]> = {
  dashed: [3, 1.5],
  dotted: [0.3, 1],
  dashdot: [5, 1, 0.5, 1],
  center: [8, 1.5, 1.5, 1.5],
  hidden: [2, 1],
};

export interface DisplayList {
  marks: Mark[];
  bbox: BBox | null;
}

const DEFAULT_PEN = 0.25;
const HATCH_PEN = 0.13;
const DIM_PEN = 0.18;

/**
 * Build the display list for every visible entity. `tol` is the curve
 * flattening tolerance in model mm (use ~0.02 paper mm × plot scale).
 */
export function buildDisplayList(doc: CadDocument, ctx: PrimContext, tol: number): DisplayList {
  const layers = new Map<Id, Layer>(doc.layers.map((l) => [l.id, l]));
  const style = dimStyleOf(doc);
  const marks: Mark[] = [];
  let bbox: BBox | null = null;
  const inBlocks = drawnWith(ctx, doc.layers, (l) => !l.visible || l.frozen === true || l.plot === false);

  for (const e of doc.entities) {
    const layer = layers.get(e.layerId);
    if (layer && (!layer.visible || layer.frozen || layer.plot === false)) continue;
    if (e.kind === "guide" || e.bufferOf) continue;
    const k = layer?.scale ?? 1;
    const ink = e.style?.color || layer?.color || "#000000";
    const b = entityBBox(e, ctx);
    if (b) bbox = bbox ? unionBox(bbox, b) : b;

    if (e.style?.fill) fillMarks(e, ctx, k, ink, marks);
    if (e.kind === "wall" && e.assembly) for (const v of wallLayerFills(e, outlineOf(e, ctx))) fillMarks(v, ctx, k, ink, marks);
    if (e.kind === "symbol") {
      paintSymbol(
        e,
        inBlocks,
        (part) => {
          if (isCover(part.e)) return coverMarks(placedCover(e, { ...part, e: part.e }), marks, doc.pictures, part.color || ink);
          const color = part.color || ink;
          const shape = symbolFill(e, part, color, ctx);
          if (shape) fillMarks(shape, ctx, k, color, marks);
        },
        (prims, as) => lineMarks(as, ctx, layer, tol, as.style?.color || ink, marks, prims),
      );
      for (const t of symbolTexts(e, inBlocks)) marks.push({ t: "text", pos: t.position, angle: t.rotation, str: shownText(t), height: t.height * k, align: t.align, ...(t.widthFactor ? { widthFactor: t.widthFactor } : {}), ...lookOf(t.style), color: t.style?.color || ink });
      for (const t of symbolTexts(e, inBlocks)) {
        const line = calloutLine(t, k);
        if (line) lineMarks(line, ctx, layer, tol, t.style?.color || ink, marks);
      }
    }

    if (e.kind === "dimension") {
      const g = dimGeometry(e, k, style, doc.units);
      for (const [a, c] of g.lines) marks.push({ t: "stroke", pts: [a, c], closed: false, pen: DIM_PEN, color: ink });
      for (const a of g.arcs) marks.push({ t: "stroke", pts: flattenPrim({ t: "arc", ...a }, tol).pts, closed: false, pen: DIM_PEN, color: ink });
      for (const poly of g.arrows) marks.push(g.filledArrows ? { t: "fill", rings: [poly], color: ink } : { t: "stroke", pts: poly, closed: false, pen: DIM_PEN, color: ink });
      if (g.text) marks.push({ t: "text", angle: g.text.angle, str: g.text.str, height: g.text.height, align: "center", color: ink, ...verticalCenter(g.text) });
      continue;
    }
    if (e.kind === "text") {
      const line = calloutLine(e, k);
      if (line) lineMarks(line, ctx, layer, tol, ink, marks);
      marks.push({ t: "text", pos: e.position, angle: e.rotation, str: shownText(e), height: e.height * k, align: e.align, ...(e.widthFactor ? { widthFactor: e.widthFactor } : {}), ...lookOf(e.style), color: ink });
      continue;
    }
    if (isCover(e)) coverMarks(e, marks, doc.pictures, ink);
    if (e.kind !== "symbol" && hasOutline(e)) lineMarks(e, ctx, layer, tol, ink, marks);
  }
  return { marks, bbox };
}

const BOX_PEN = 0.18;
const BOX_COLOR = "#808080";

function coverMarks(e: Cover, marks: Mark[], files: Record<string, string> | undefined, ink: string) {
  if (!isPicture(e)) return void marks.push({ t: "fill", rings: [e.points], color: "#ffffff", blank: true });
  const href = e.picture.note ? undefined : files?.[e.picture.file];
  const rings = pictureRings(e);
  if (href || e.picture.off) {
    if (href && !e.picture.off) marks.push({ t: "image", href, at: [e.points[0], e.points[1], e.points[3]], rings, opacity: 1 - (e.picture.fade ?? 0) });
    // The frame of a whole picture is drawn as its outline.
    if (e.picture.frame && e.picture.clip) marks.push({ t: "stroke", pts: rings[rings.length - 1], closed: true, pen: DEFAULT_PEN, color: ink });
    return;
  }
  const { lines, text } = pictureBox(e);
  for (const pts of lines) marks.push({ t: "stroke", pts, closed: false, pen: BOX_PEN, color: BOX_COLOR, dash: PLOT_DASHES.dashed });
  marks.push({ t: "text", ...text, align: "center", color: BOX_COLOR });
}

/** The lines of a shape and the caps on their ends. */
function lineMarks(e: Entity, ctx: PrimContext, layer: Layer | undefined, tol: number, ink: string, marks: Mark[], prims = primsOf(e, ctx)) {
  const k = layer?.scale ?? 1;
  const pen = effectivePen(e.style?.penWeight, layer?.lineWeight, DEFAULT_PEN);
  const dashName = effectiveDash(e.style?.dash, layer?.dash);
  const dash = dashName !== "solid" ? PLOT_DASHES[dashName] : undefined;
  for (const p of prims) {
    if (p.t === "xline") continue;
    const { pts } = flattenPrim(p, tol);
    marks.push({ t: "stroke", pts, closed: false, pen, color: ink, ...(dash ? { dash } : {}) });
  }
  for (const end of pathEnds(e)) {
    const kind = endingKind(e, end.at);
    if (!kind) continue;
    const shape = endingOutline(end.tip, end.dir, kind, endingSize(e) * k, e.style?.slimEnding);
    if (shape.fill) marks.push({ t: "fill", rings: [shape.pts], color: ink });
    else marks.push({ t: "stroke", pts: shape.pts, closed: false, pen, color: ink });
  }
}

/** Dimension text is anchored at its middle; shift to a baseline anchor. */
function verticalCenter(t: { pos: Vec2; angle: number; height: number; str: string }): { pos: Vec2 } {
  // Centre the whole block: ≈ half the cap height, raised by half the extra lines.
  const lines = textLines(t.str).length;
  const down = 0.28 * t.height - ((lines - 1) * LINE_HEIGHT * t.height) / 2;
  return { pos: { x: t.pos.x + Math.sin(t.angle) * down, y: t.pos.y - Math.cos(t.angle) * down } };
}

function fillMarks(e: Entity, ctx: PrimContext, k: number, ink: string, out: Mark[]) {
  const pat = patternById(e.style?.fill);
  if (!pat) return;
  const scale = hatchScale(pat, k, e.style?.fillScale);
  if (pat.solid) {
    const rings = outlineOf(e, ctx);
    if (!rings) return;
    const painted = pat.painted ? paintOf(e.style, rings, ink) : null;
    out.push({ t: "fill", rings, color: pat.solid === "#000000" ? (e.style?.fillColor ?? ink) : pat.solid, ...painted });
    return;
  }
  const { rings, result } = entityHatch(e, pat.id, scale, ctx);
  if (!rings || !result) return;
  if (result.dense) {
    out.push({ t: "fill", rings, color: "#c8c8c8" });
    return;
  }
  for (const [a, b] of result.segs) out.push({ t: "stroke", pts: [a, b], closed: false, pen: HATCH_PEN, color: ink });
  for (const d of result.dots) out.push({ t: "dot", p: d, r: 0.15, color: ink });
}

// ---------------------------------------------------------------- paper

export interface PaperSize {
  id: string;
  label: string;
  /** Portrait width × height in mm. */
  w: number;
  h: number;
}

export const PAPER_SIZES: PaperSize[] = [
  { id: "letter", label: "Letter (8.5 × 11 in)", w: 215.9, h: 279.4 },
  { id: "legal", label: "Legal (8.5 × 14 in)", w: 215.9, h: 355.6 },
  { id: "tabloid", label: "Tabloid / ANSI B (11 × 17 in)", w: 279.4, h: 431.8 },
  { id: "ansiC", label: "ANSI C (17 × 22 in)", w: 431.8, h: 558.8 },
  { id: "ansiD", label: "ANSI D (22 × 34 in)", w: 558.8, h: 863.6 },
  { id: "ansiE", label: "ANSI E (34 × 44 in)", w: 863.6, h: 1117.6 },
  { id: "archA", label: "ARCH A (9 × 12 in)", w: 228.6, h: 304.8 },
  { id: "archB", label: "ARCH B (12 × 18 in)", w: 304.8, h: 457.2 },
  { id: "archC", label: "ARCH C (18 × 24 in)", w: 457.2, h: 609.6 },
  { id: "archD", label: "ARCH D (24 × 36 in)", w: 609.6, h: 914.4 },
  { id: "archE1", label: "ARCH E1 (30 × 42 in)", w: 762, h: 1066.8 },
  { id: "archE", label: "ARCH E (36 × 48 in)", w: 914.4, h: 1219.2 },
  { id: "a4", label: "A4", w: 210, h: 297 },
  { id: "a3", label: "A3", w: 297, h: 420 },
  { id: "a2", label: "A2", w: 420, h: 594 },
  { id: "a1", label: "A1", w: 594, h: 841 },
  { id: "a0", label: "A0", w: 841, h: 1189 },
];

/** MacPlot-style pen table: plot width (paper mm) by entity colour. */
export const PEN_BY_COLOR: Record<string, number> = {
  "#000000": 0.35,
  "#d6001c": 0.18,
  "#0a7d32": 0.25,
  "#1f4fd1": 0.5,
  "#c06000": 0.7,
  "#7a3db8": 0.13,
  "#00838f": 0.25,
  "#808080": 0.13,
};
