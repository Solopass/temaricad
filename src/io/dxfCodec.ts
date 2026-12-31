// DXF import/export.
//  Writer: AutoCAD 2004 ASCII (AC1018), the oldest release with 24-bit colours and colour
//  fades. Units are inches
//  for imperial drawings and millimetres otherwise. Paper-space sheets go out as LAYOUTs with
//  VIEWPORTs. `dxfFile.ts` adds the handles, tables and objects a complete file needs.
//  Reader: R12 and R2000+ ASCII (binary DXF is refused with a clear message): LINE, CIRCLE, ARC,
//  LWPOLYLINE, POLYLINE/VERTEX (3D meshes skipped), ELLIPSE, SPLINE, XLINE/RAY, TEXT, MTEXT (one
//  multi-line text), SOLID, TRACE, 3DFACE, LEADER, basic MLEADER, INSERT/MINSERT with ATTRIBs (+BLOCKS),
//  HATCH (bulged, ellipse and spline boundaries), DIMENSION (as a dimension when TemariCAD wrote it,
//  otherwise its block), layers, ACI/true colours, lineweights, linetypes and line-ending extended data.
//  POINT and ATTDEF carry no drawing geometry and are left out without a warning. Paper space (group 67)
//  stays off the model; its VIEWPORTs become layout windows, one sheet per LAYOUT.
import { scheduleFields } from "../kernel/openingTags";
import { readTitleBlock } from "../kernel/titleBlock";
import type { CadDocument, DimSettings, DraftingStandard, Entity, Id, Layer, LayerOverride, Layout, SymbolDef, TitleBlock, UnitSystem } from "../kernel/types";
import { DOCUMENT_VERSION } from "../kernel/types";
import { type PrimContext, bsplineOf, flattenPrim, primsOf } from "../kernel/prims";
import { type DimStyle, STANDARDS, dimGeometry, dimStyleOf, readDimLook, readDimSettings, textShiftFor } from "../kernel/dimensions";
import { type DimVars, arrowKind, dimLookFrom, headerDimVars, overrideDimVars, styleDimVars } from "./dxfDimStyle";
import { calloutLine } from "../kernel/callout";
import { type TextLook, familyLook, fileLook, lookName, lookOf } from "../kernel/fonts";
import { hasOutline, isMask, isPicture } from "../kernel/cover";
import { type Picture, type PictureEntity, baseName, readPlaced } from "../kernel/picture";
import { endingKind, endingOutline, pathEnds, endingSize } from "../kernel/endings";
import { outlineOf, patternById } from "../kernel/hatch";
import { FADE, FILL_FIELDS, cleanFill } from "../kernel/materials";
import { wallLayerFills } from "../kernel/wallSolver";
import { toPath } from "../kernel/path";
import { interiorPoint, pointInRing, ringArea } from "../kernel/regionOps";
import { readFinish } from "../kernel/roomFinish";
import { circleOf, circleRing } from "../kernel/roundBack";
import type { DimLook, DimNumber, DimensionEntity, LineEnding, PaperViewport, TextEntity, WallEntity } from "../kernel/types";
import { LINE_HEIGHT, NOTE_NUMBER, shownText, textLines, textWidth } from "../kernel/textMetrics";
import { TAU, normAngle } from "../kernel/vec";
import { BUILTIN_SYMBOLS } from "../kernel/builtinSymbols";
import { layoutPaper, normalizeSheet, paperMm, sheetEntities } from "../state/sheetModel";
import type { TitleMark } from "../state/titleBlock";
import { type DxfSheet, GROUP_CODE, structureDxf } from "./dxfFile";
import { type DxfFill, dxfFills, patternFromDxf } from "./dxfFills";
import { entityOk } from "./nativeJson";
import { exportKept, keepSource, OURS } from "./dxfKeep";
import { pageOfModel, pageOfTab, pageTag, readPageTag } from "./dxfPage";
import { PLOT_DASHES } from "./plot";
import { effectiveDash } from "../kernel/linetype";
import { translateEntity } from "../kernel/edit";
import { entityBBox } from "../kernel/prims";

// ---------------------------------------------------------------- colours

/** The standard AutoCAD Colour Index (1-255) as RGB. 7 is shown as black (white-on-black / black-on-white). */
const ACI_BASE: Record<number, string> = {
  1: "#ff0000",
  2: "#ffff00",
  3: "#00ff00",
  4: "#00ffff",
  5: "#0000ff",
  6: "#ff00ff",
  7: "#000000",
  8: "#808080",
  9: "#c0c0c0",
  250: "#333333",
  251: "#505050",
  252: "#696969",
  253: "#828282",
  254: "#bebebe",
  255: "#ffffff",
};

/** Indexes 10-249: 24 hues in 15-degree steps, ten shades each (V 1, 1, .65, .65, .5, .5, .3, .3, .15, .15 and S 1, .5 alternating). */
function buildAci(): [number, string][] {
  const out: [number, string][] = [];
  const V = [1, 1, 0.65, 0.65, 0.5, 0.5, 0.3, 0.3, 0.15, 0.15];
  const S = [1, 0.5, 1, 0.5, 1, 0.5, 1, 0.5, 1, 0.5];
  const ch = (x: number) => Math.min(255, Math.floor(x * 255 + 1e-9));
  for (let i = 1; i <= 255; i++) {
    if (ACI_BASE[i]) out.push([i, ACI_BASE[i]]);
    else if (i >= 10 && i <= 249) {
      const hue = (Math.floor((i - 10) / 10) * 15) / 60; // 0..6
      const j = (i - 10) % 10;
      const v = V[j];
      const lo = v * (1 - S[j]);
      const sector = Math.floor(hue);
      const f = hue - sector;
      const up = lo + (v - lo) * f;
      const down = v - (v - lo) * f;
      const [r, g, b] = [[v, up, lo], [down, v, lo], [lo, v, up], [lo, down, v], [up, lo, v], [v, lo, down]][sector % 6];
      out.push([i, `#${[r, g, b].map((x) => ch(x).toString(16).padStart(2, "0")).join("")}`]);
    }
  }
  return out;
}
const ACI: [number, string][] = buildAci();

const rgbOf = (hex: string) => {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.replace(/./g, "$&$&");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
};

export function hexToAci(hex: string): number {
  const [r, g, b] = rgbOf(hex);
  if (![r, g, b].every(Number.isFinite)) return 7;
  let best = 7;
  let bd = Infinity;
  for (const [i, h] of ACI) {
    const [R, G, B] = rgbOf(h);
    const d = (r - R) ** 2 + (g - G) ** 2 + (b - B) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

export const aciToHex = (i: number): string | undefined => ACI.find(([k]) => k === Math.abs(i))?.[1];

/** Dash, gap, dash, ... as a linetype has them: gaps negative, paper mm. Objects carry their layer's scale (group 48). */
const pattern = (id: string) => PLOT_DASHES[id].map((v, i) => (i % 2 ? -v : v));
export const LTYPES: Record<string, { dxf: string; desc: string; pattern: number[] }> = {
  dashed: { dxf: "DASHED", desc: "Dashed __ __ __", pattern: pattern("dashed") },
  hidden: { dxf: "HIDDEN", desc: "Hidden _ _ _", pattern: pattern("hidden") },
  center: { dxf: "CENTER", desc: "Center ____ _ ____", pattern: pattern("center") },
  dotted: { dxf: "DOT", desc: "Dot . . . .", pattern: pattern("dotted") },
  dashdot: { dxf: "DASHDOT", desc: "Dash dot __ . __", pattern: pattern("dashdot") },
};

/** The line weights a DXF can hold, hundredths of a mm. Programs refuse a file with any other. */
const WEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];
export const dxfWeight = (mm: number): number => WEIGHTS.reduce((best, w) => (Math.abs(w - mm * 100) < Math.abs(best - mm * 100) ? w : best));
/** `pen=` keeps the exact weight when it isn't one of those. */
const penTag = (mm: number): string[] => (Math.abs(dxfWeight(mm) - mm * 100) > 1e-6 ? [`pen=${mm}`] : []);
const penFrom = (tags: string[]): number | undefined => {
  const v = Number(tags.find((t) => t.startsWith("pen="))?.slice(4));
  return Number.isFinite(v) && v > 0 ? v : undefined;
};

/** A colour as group 420 has it, or undefined when the index (group 62) already says it exactly. */
export function exactColor(hex: string): number | undefined {
  const rgb = rgbOf(hex);
  if (!rgb.every(Number.isFinite)) return undefined;
  const n = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
  const near = rgbOf(aciToHex(hexToAci(hex))!);
  return n === ((near[0] << 16) | (near[1] << 8) | near[2]) ? undefined : n;
}

/** Map a real-world linetype name (DASHED2, CENTERX2, ACAD_ISO02W100, ...) to one of our dash patterns. Solid and unknown names give undefined. */
export function dashOfLinetype(name: string): string | undefined {
  const n = name.trim().toUpperCase();
  if (!n) return undefined;
  if (/^(DASHDOT|PHANTOM|BORDER|DIVIDE|ACAD_ISO04|ACAD_ISO05|ACAD_ISO10)/.test(n)) return "dashdot";
  if (/^(DASHED|ACAD_ISO02|ACAD_ISO03)/.test(n)) return "dashed";
  if (n.startsWith("HIDDEN")) return "hidden";
  if (/^(CENTER|ACAD_ISO08)/.test(n)) return "center";
  if (/^(DOT|ACAD_ISO07)/.test(n)) return "dotted";
  return undefined;
}

// ---------------------------------------------------------------- writer

const IMPERIAL: UnitSystem[] = ["architectural", "engineering", "inches", "feet"];

/** A wall's style from `wall=` XDATA, which anyone can edit: keep only the fields that are well-formed. */
function wallStyle(raw: unknown): NonNullable<Entity["style"]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const pos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  const endings = ["arrow", "open", "tick", "dot"];
  const st: NonNullable<Entity["style"]> = {};
  if (pos(r.penWeight)) st.penWeight = r.penWeight;
  if (pos(r.fillScale)) st.fillScale = r.fillScale;
  if (typeof r.color === "string") st.color = r.color;
  if (typeof r.dash === "string") st.dash = r.dash;
  if (typeof r.fill === "string" && patternById(r.fill)) st.fill = r.fill;
  for (const k of FILL_FIELDS) if (r[k] !== undefined) (st as Record<string, unknown>)[k] = r[k];
  cleanFill(st as Record<string, unknown>);
  if (typeof r.startEnding === "string" && endings.includes(r.startEnding)) st.startEnding = r.startEnding as LineEnding;
  if (typeof r.endEnding === "string" && endings.includes(r.endEnding)) st.endEnding = r.endEnding as LineEnding;
  return Object.keys(st).length ? st : undefined;
}

/** JSON with object keys sorted, so two equal values compare equal whatever order their keys were written in. */
export function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
}

/** Names other programs accept: none of their reserved characters, not empty, and unique ignoring case. */
export function nameMaker(empty: string, reserved: string[] = []) {
  const used = new Set(reserved);
  return (raw: string) => {
    const base = raw.replace(/[<>/\\":;?*|,=`\x00-\x1f]+/g, "_").trim().slice(0, 200) || empty;
    let name = base;
    for (let i = 2; used.has(name.toUpperCase()); i++) name = `${base} (${i})`;
    used.add(name.toUpperCase());
    return name;
  };
}

function isIntCode(c: number): boolean {
  return (c >= 60 && c <= 79) || (c >= 90 && c <= 99) || (c >= 170 && c <= 179) || (c >= 270 && c <= 299) || (c >= 370 && c <= 389) || (c >= 420 && c <= 429) || (c >= 450 && c <= 459) || (c >= 1060 && c <= 1071);
}

export interface DxfExportOptions {
  /** The title block to draw on a sheet. Left out: sheets go out without one. */
  titleBlock?: (layout: Layout) => TitleMark | undefined;
  /** Write the drawing from scratch, even when it still holds the file it came from. */
  fresh?: boolean;
  /** For `dxfKeep`, which puts some objects of a drawing into another program's file. */
  part?: DxfPart;
}

export interface DxfPart {
  /** Only these objects and symbols. */
  only: Set<Id>;
  /** What the layers and symbols are called in that file. */
  layerNames: Map<Id, string>;
  blockNames: Map<Id, string>;
  /** Model millimetres in one of that file's units. */
  mmPerUnit: number;
  /** That file's own dash scale, which multiplies ours. */
  dashScale: number;
}

/** In a part, every record is put in a group called this plus the id of its object. */
export const PART_GROUP = "object:";

export function exportDxf(doc: CadDocument, ctx: PrimContext, opts: DxfExportOptions = {}): string {
  const part = opts.part;
  if (doc.dxfSource && !part && !opts.fresh) {
    const kept = exportKept(doc, ctx, opts);
    if (kept !== null) return kept;
  }
  const imperial = IMPERIAL.includes(doc.units);
  const u = part ? 1 / part.mmPerUnit : imperial ? 1 / 25.4 : 1;
  const out: string[] = [];
  let sink = out;
  const g = (code: number, value: string | number) => {
    sink.push(String(code));
    sink.push(typeof value === "number" ? (isIntCode(code) ? String(Math.round(Number.isFinite(value) ? value : 0)) : fmt(value)) : encodeText(value.replace(/[\r\n]+/g, " ")));
  };
  const fmt = (v: number) => {
    if (!Number.isFinite(v)) return "0.0";
    const s = (Math.abs(v) > 9e7 ? v : Math.round(v * 1e8) / 1e8).toString();
    return s.includes(".") || s.includes("e") ? s : `${s}.0`;
  };
  const X = (v: number) => v * u;

  // Layer names.
  const layerName = nameMaker("LAYER");
  const layerNames = new Map<Id, string>();
  for (const l of doc.layers) layerNames.set(l.id, part?.layerNames.get(l.id) ?? layerName(l.name));
  const hasZero = [...layerNames.values()].includes("0");
  const blockName = nameMaker("BLOCK");
  const blockNames = new Map<Id, string>();
  for (const s of doc.symbols) blockNames.set(s.id, part?.blockNames.get(s.id) ?? blockName(s.name || s.id));
  // A built-in id is only safe to write by name when the drawing has no edited copy of it.
  const builtinRef = (id: Id): boolean => {
    if (!id.startsWith("builtin:")) return false;
    const local = doc.symbols.find((s) => s.id === id);
    if (!local) return true;
    const builtin = BUILTIN_SYMBOLS.find((b) => b.id === id);
    return !!builtin && stableJson(local) === stableJson(builtin);
  };
  /** Opening width a custom (or edited built-in) door/window block was drawn for: the block itself can't carry it. */
  const openingWidth = (id: Id): number | undefined => {
    if (builtinRef(id)) return undefined;
    const w = doc.symbols.find((s) => s.id === id)?.opening?.width;
    return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : undefined;
  };

  // Header.
  g(0, "SECTION");
  g(2, "HEADER");
  g(9, "$ACADVER");
  g(1, "AC1018");
  g(9, "$DWGCODEPAGE");
  g(3, "ANSI_1252"); // the file itself is plain ASCII: other characters go out as \U+XXXX
  g(9, "$INSUNITS");
  g(70, imperial ? 1 : 4);
  g(9, "$LUNITS");
  g(70, doc.units === "architectural" ? 4 : doc.units === "engineering" ? 3 : 2); // how lengths are shown, so the units survive a round trip
  g(9, "$MEASUREMENT");
  g(70, imperial ? 0 : 1);
  g(9, "$LTSCALE");
  g(40, 1);
  g(9, "$PSLTSCALE");
  g(70, 0); // dashes are sized for the drawing's own scale, not again for each window's
  g(9, "$LWDISPLAY");
  g(290, 1);
  g(0, "ENDSEC");

  // Tables.
  g(0, "SECTION");
  g(2, "TABLES");
  g(0, "TABLE");
  g(2, "LTYPE");
  g(70, 1 + Object.keys(LTYPES).length);
  g(0, "LTYPE");
  g(2, "CONTINUOUS");
  g(70, 0);
  g(3, "Solid line");
  g(72, 65);
  g(73, 0);
  g(40, 0);
  for (const lt of Object.values(LTYPES)) {
    g(0, "LTYPE");
    g(2, lt.dxf);
    g(70, 0);
    g(3, lt.desc);
    g(72, 65);
    g(73, lt.pattern.length);
    g(40, lt.pattern.reduce((s, x) => s + Math.abs(x), 0) * u);
    for (const p of lt.pattern) g(49, p * u);
  }
  g(0, "ENDTAB");
  g(0, "TABLE");
  g(2, "LAYER");
  g(70, doc.layers.length + (hasZero ? 0 : 1));
  if (!hasZero) {
    g(0, "LAYER");
    g(2, "0");
    g(70, 0);
    g(62, 7);
    g(6, "CONTINUOUS");
  }
  // The dimension look is the document's, not a layer's, but a layer record is the one place every file has: the first carries it.
  const docTags: string[] = [];
  if (doc.standard !== "ANSI") docTags.push(`standard=${doc.standard}`);
  if (doc.dimStyle) docTags.push(...xChunks("dimStyle", JSON.stringify(doc.dimStyle)));
  for (const l of doc.layers) {
    g(0, "LAYER");
    g(2, layerNames.get(l.id)!);
    g(70, (l.locked ? 4 : 0) | (l.frozen ? 1 : 0));
    const c = l.color ? hexToAci(l.color) : 7;
    g(62, l.visible ? c : -c); // negative colour = layer off
    const exact = l.color ? exactColor(l.color) : undefined;
    if (exact !== undefined) g(420, exact);
    g(6, l.dash && LTYPES[l.dash] ? LTYPES[l.dash].dxf : "CONTINUOUS");
    if (l.lineWeight && l.lineWeight > 0) g(370, dxfWeight(l.lineWeight));
    if (l.plot === false) g(290, 0);
    // Annotation scale: text, dimensions and hatch patterns are sized from it, so it has to survive a round trip.
    const tags: string[] = docTags.splice(0);
    if (Number.isFinite(l.scale) && l.scale > 0 && l.scale !== 1) tags.push(`scale=${fmt(l.scale)}`);
    if (layerNames.get(l.id) !== l.name) tags.push(...xChunks("name", escText(l.name)));
    if (l.lineWeight && l.lineWeight > 0) tags.push(...penTag(l.lineWeight));
    if (tags.length) {
      g(1001, "TEMARICAD");
      for (const t of tags) g(1000, t);
    }
  }
  g(0, "ENDTAB");
  g(0, "TABLE");
  g(2, "APPID");
  g(70, 1);
  g(0, "APPID");
  g(2, "TEMARICAD");
  g(70, 0);
  g(0, "ENDTAB");
  g(0, "ENDSEC");

  const style = dimStyleOf(doc);
  // Built-in symbol children carry layerId "": inside a block they take their placement's layer scale.
  let blockScale = 1;
  let inBlock = false;
  /** Set while what lies on a sheet is written: there, sizes are as they are on paper. */
  let onSheet = false;
  let typed = false; // words typed on a sheet
  const layerScale = (id: Id) => (onSheet ? 1 : (doc.layers.find((l) => l.id === id)?.scale ?? blockScale));
  const symbolScale = new Map<Id, number>();
  const scaleOfLayer = (id: Id) => doc.layers.find((l) => l.id === id)?.scale;
  // Symbols an entity places: an instance, or the doors and windows in a wall's openings.
  const placedBy = (e: Entity): Id[] => (e.kind === "symbol" ? [e.symbolId] : e.kind === "wall" ? (e.openings ?? []).flatMap((o) => (o.symbolId ? [o.symbolId] : [])) : []);
  for (const e of doc.entities) for (const id of placedBy(e)) if (!symbolScale.has(id)) symbolScale.set(id, scaleOfLayer(e.layerId) ?? 1);
  for (const e of sheetEntities(doc)) for (const id of placedBy(e)) if (!symbolScale.has(id)) symbolScale.set(id, 1);
  for (let pass = 0; pass < 4; pass++)
    for (const s of doc.symbols)
      for (const c of s.entities)
        for (const id of placedBy(c)) if (!symbolScale.has(id) && symbolScale.has(s.id)) symbolScale.set(id, symbolScale.get(s.id)!);
  const activeScale = scaleOfLayer(doc.activeLayerId) ?? 1;
  const tol = 0.1; // mm, for curves exported as polylines
  /** Dimension variables for a look: sizes in drawing units on paper, times DIMSCALE (40) in the model. */
  const dimVarsFor = (st: DimStyle, scale: number, num?: DimNumber): [number, string][] => {
    const bits = (n: DimNumber) => (n.dropZeroFeet ? (n.dropZeroInches ? 0 : 3) : n.dropZeroInches ? 2 : 1) + (n.dropLeading ? 4 : 0) + (n.dropTrailing ? 8 : 0);
    const metric = { mm: 1, cm: 0.1, m: 0.001 }[doc.units as string];
    const label = metric && st.format?.label !== false ? `<> ${doc.units}` : "";
    const level = (st as Partial<DimLook>).textLevel ? "1" : "0";
    const feet = doc.units === "architectural" || doc.units === "engineering";
    return [
      [3, num ? `${num.prefix || num.suffix ? `${num.prefix ?? ""}<>${num.suffix ?? ""}` : ""}` : label],
      [40, fmt(scale)],
      [41, fmt(X(st.arrowSize))],
      [42, fmt(X(st.extGap))],
      [44, fmt(X(st.extBeyond))],
      [45, fmt(num?.roundTo ?? 0)],
      [140, fmt(X(st.textHeight * CAP))],
      [141, fmt(X(st.centerMark))],
      [142, fmt(st.arrow === "tick" ? X(st.arrowSize) / Math.SQRT2 : 0)],
      [144, fmt(num ? num.per / u : (metric ?? (doc.units === "feet" ? 1 / 304.8 : 1 / 25.4)) / u)],
      [147, fmt(X(st.textGap))],
      [73, level],
      [74, level],
      [77, st.textPlacement === "above" ? "1" : "0"],
      [78, num ? String(bits(num)) : doc.units === "architectural" ? "3" : feet ? "1" : "0"],
      [271, String(num ? num.decimals : doc.units === "architectural" ? Math.round(Math.log2(st.format?.denominator ?? 16)) : (st.format?.precision ?? UNIT_DECIMALS[doc.units] ?? 4))],
      [277, num ? String({ decimal: 2, engineering: 3, architectural: 4, fractional: 5 }[num.form]) : doc.units === "architectural" ? "4" : doc.units === "engineering" ? "3" : "2"],
      [278, num?.mark ? "44" : "46"],
      [371, String(dxfWeight(DIM_PEN))],
      [372, String(dxfWeight(DIM_PEN))],
    ];
  };
  const dimVars = dimVarsFor(style, activeScale);

  /** Set while a block is written: groups are only for objects in the drawing itself. */
  let grouping = true;
  const layerOf = new Map(doc.layers.map((l) => [l.id, l]));
  const color = (hex: string) => {
    g(62, hexToAci(hex));
    const exact = exactColor(hex);
    if (exact !== undefined) g(420, exact);
  };
  const common = (e: Entity, layer: string) => {
    if (part) sink.push(GROUP_CODE, PART_GROUP + e.id);
    else if (grouping) for (const id of e.groups ?? []) sink.push(GROUP_CODE, id);
    g(8, layer);
    if (e.style?.dash && LTYPES[e.style.dash]) g(6, LTYPES[e.style.dash].dxf);
    else if (e.style?.dash === "solid") g(6, "CONTINUOUS");
    if (e.style?.color) color(e.style.color);
    const k = layerScale(e.layerId) / (part?.dashScale ?? 1);
    if (k !== 1 && LTYPES[effectiveDash(e.style?.dash, layerOf.get(e.layerId)?.dash)]) g(48, k);
    if (e.style?.penWeight && e.style.penWeight > 0) g(370, dxfWeight(e.style.penWeight));
  };
  const note1 = (...tags: string[]) => {
    if (!tags.length) return;
    g(1001, "TEMARICAD");
    for (const t of tags) g(1000, t);
  };
  const line = (e: Entity, layer: string, a: { x: number; y: number }, b: { x: number; y: number }, annotate = false) => {
    g(0, "LINE");
    common(e, layer);
    g(10, X(a.x));
    g(20, X(a.y));
    g(30, 0);
    g(11, X(b.x));
    g(21, X(b.y));
    g(31, 0);
    // Only a LINE that stands for the whole entity carries its XDATA (never the parts of a dimension or a wall).
    if (annotate) note(e);
  };
  const polyline = (e: Entity, layer: string, pts: { x: number; y: number }[], closed: boolean, bulges?: number[], tail?: () => void) => {
    if (pts.length < 2) return;
    g(0, "LWPOLYLINE");
    common(e, layer);
    g(90, pts.length);
    g(70, closed ? 1 : 0);
    pts.forEach((p, i) => {
      g(10, X(p.x));
      g(20, X(p.y));
      if (bulges?.[i]) g(42, bulges[i]);
    });
    tail?.();
  };
  /** A filled triangle, or any other filled outline as a solid hatch. */
  const solid = (e: Entity, layer: string, pts: { x: number; y: number }[], ...tags: string[]) => {
    const bare = { ...e, style: { ...e.style, dash: undefined, penWeight: undefined } };
    if (pts.length !== 3) return hatch(bare, layer, { t: "solid", rings: [pts] }, tags);
    g(0, "SOLID");
    common(bare, layer);
    [pts[0], pts[1], pts[2], pts[2]].forEach((p, i) => {
      g(10 + i, X(p.x));
      g(20 + i, X(p.y));
      g(30 + i, 0);
    });
    note1(...tags);
  };
  const noteTags = (e: Entity) => {
    const tags: string[] = [];
    if (e.style?.startEnding) tags.push(`start=${e.style.startEnding}`);
    if (e.style?.endEnding) tags.push(`end=${e.style.endEnding}`);
    if (e.style?.endingSize) tags.push(`endSize=${fmt(e.style.endingSize)}`);
    if (e.style?.slimEnding) tags.push("endSlim=1");
    if (e.style?.fill) tags.push(`fill=${e.style.fill}`);
    if (e.style?.fill && e.style.fillScale !== undefined && Number.isFinite(e.style.fillScale) && e.style.fillScale > 0 && e.style.fillScale !== 1) tags.push(`fillScale=${fmt(e.style.fillScale)}`);
    if (e.style?.fill) for (const k of FILL_FIELDS) if (e.style[k] !== undefined) tags.push(`${k}=${Array.isArray(e.style[k]) ? (e.style[k] as number[]).map((v) => Number(v.toPrecision(12))).join(",") : e.style[k]}`);
    if (e.tags?.length) tags.push(...xChunks("tags", escText(e.tags.join(","))));
    if (e.style?.penWeight && e.style.penWeight > 0) tags.push(...penTag(e.style.penWeight));
    tags.push(...recipeTags(e));
    if (typed) tags.push(SHEET_NOTE);
    return tags;
  };
  /** `parts`: how many records just before this one were drawn for it (see `dropParts`). */
  const note = (e: Entity, parts = 0) => note1(...noteTags(e), ...(parts ? [`parts=${parts}`] : []));
  const emitEndings = (e: Entity, layer: string) => {
    const k = layerScale(e.layerId);
    for (const end of pathEnds(e)) {
      const kind = endingKind(e, end.at);
      if (!kind) continue;
      const shape = endingOutline(end.tip, end.dir, kind, endingSize(e) * k, e.style?.slimEnding);
      if (shape.fill) solid(e, layer, shape.pts, "role=ending");
      else polyline({ ...e, style: { ...e.style, dash: "solid" } }, layer, shape.pts, false, undefined, () => note1("role=ending"));
    }
  };
  const hatch = (e: Entity, layer: string, f: DxfFill, tags: string[]) => {
    const lines = f.t === "lines";
    const style = { ...(f.color ? { color: f.color } : e.style?.color ? { color: e.style.color } : {}), ...(lines ? { dash: "solid", penWeight: f.weight / 100 } : {}) };
    g(0, "HATCH");
    g(100, "AcDbEntity");
    common({ ...e, style }, layer);
    g(100, "AcDbHatch");
    g(10, 0);
    g(20, 0);
    g(30, 0);
    g(210, 0);
    g(220, 0);
    g(230, 1);
    g(2, lines ? f.name : "SOLID");
    g(70, lines ? 0 : 1);
    g(71, 0);
    g(91, f.rings.length);
    for (const ring of f.rings) {
      g(92, 3);
      g(72, 0);
      g(73, 1);
      g(93, ring.length);
      for (const p of ring) {
        g(10, X(p.x));
        g(20, X(p.y));
      }
      g(97, 0);
    }
    g(75, 0); // every other nested outline is a hole
    g(76, lines ? f.known : 1);
    if (lines) {
      g(52, 0);
      g(41, f.scale);
      g(77, 0);
      g(78, f.lines.length);
      for (const l of f.lines) {
        g(53, l.angle);
        g(43, X(l.base.x));
        g(44, X(l.base.y));
        g(45, X(l.step.x));
        g(46, X(l.step.y));
        g(79, l.dashes.length);
        for (const d of l.dashes) g(49, X(d));
      }
    }
    g(98, 0);
    if (f.t === "fade") {
      g(450, 1);
      g(451, 0);
      g(460, (f.angle * Math.PI) / 180);
      g(461, 0);
      g(452, 0);
      g(462, 0);
      g(453, 2);
      f.colors.forEach((c, i) => {
        g(463, i);
        g(63, hexToAci(c));
        g(421, parseInt(c.slice(1), 16));
      });
      g(470, "LINEAR");
    }
    note1(...tags);
  };
  /** What a shape is filled with. */
  const emitted = (e: Entity): DxfFill[] => dxfFills(e.style, (patternById(e.style?.fill) && outlineOf(e, ctx)) || [], layerScale(e.layerId), e.style?.color ?? layerOf.get(e.layerId)?.color ?? "#000000");
  /** The hatches of a shape's fill. They come before the shape, whose lines lie on top. Returns how many. */
  const emitHatch = (e: Entity, layer: string, part = true): number => {
    const fills = emitted(e);
    for (const f of fills) hatch(e, layer, f, part ? ["role=part"] : []);
    return fills.length;
  };
  const picture = (d: DimensionEntity, layer: string) => {
    const geo = dimGeometry(d, layerScale(d.layerId), style, doc.units);
    const e: DimensionEntity = { ...d, style: { ...d.style, penWeight: DIM_PEN, dash: "solid" } };
    for (const [a, b] of geo.lines) line(e, layer, a, b);
    for (const a of geo.arcs) polyline(e, layer, flattenPrim({ t: "arc", ...a }, tol).pts, false);
    for (const poly of geo.arrows) {
      if (geo.filledArrows) solid(e, layer, poly);
      else polyline(e, layer, poly, false);
    }
    if (geo.text) {
      const down = 0.28 * geo.text.height - ((textLines(geo.text.str).length - 1) * LINE_HEIGHT * geo.text.height) / 2;
      const p = { x: geo.text.pos.x + Math.sin(geo.text.angle) * down, y: geo.text.pos.y - Math.cos(geo.text.angle) * down };
      text(e, layer, p, geo.text.str, geo.text.height, geo.text.angle, "center");
    }
  };
  const dimBlocks: { name: string; body: string[] }[] = [];
  const dimName = new Map<string, string>();
  let dimN = 0;
  const ensureDim = (e: DimensionEntity) => {
    const have = dimName.get(e.id);
    if (have) return have;
    const name = `*D${++dimN}`;
    const body: string[] = [];
    const prev = sink;
    sink = body;
    grouping = false;
    picture(e, "0");
    grouping = true;
    sink = prev;
    dimBlocks.push({ name, body });
    dimName.set(e.id, name);
    return name;
  };
  /** Text styles for letters that aren't the usual ones, by name. */
  const fonts = new Map<string, TextLook>();
  const letters = (e: Entity) => {
    const { look } = lookOf(e.style);
    if (!look) return;
    const name = look.bold && !look.italic && !look.font ? "BOLD" : lookName(look);
    if (name !== "BOLD") fonts.set(name, look);
    g(7, name);
  };
  const text = (e: Entity, layer: string, p: { x: number; y: number }, str: string, em: number, angle: number, align: "left" | "center" | "right", extra: string[] = [], widthFactor = 1) => {
    const wrapped = e.kind === "text" && !!e.wrap && !e.room;
    const lines = textLines(str);
    const step = LINE_HEIGHT * em;
    const s = Math.sin(angle);
    const c = Math.cos(angle);
    if (wrapped || (lines.length > 1 && !(e.kind === "text" && e.room))) {
      // One paragraph: its top is a capital's height above the first baseline.
      const at = { x: p.x - s * CAP * em, y: p.y + c * CAP * em };
      const words = (widthFactor !== 1 ? `\\W${fmt(widthFactor)};` : "") + (e.kind === "text" ? mtextWords(e) : lines.map(escMtext).join("\\P"));
      g(0, "MTEXT");
      common(e, layer);
      g(10, X(at.x));
      g(20, X(at.y));
      g(30, 0);
      g(40, X(em * CAP));
      g(41, wrapped ? X((e.wrap! * em) / e.height) : 0); // the reader breaks the lines
      g(71, align === "left" ? 1 : align === "center" ? 2 : 3);
      g(72, 1);
      const chunks = pieces(words, 240);
      chunks.forEach((t, i) => g(i < chunks.length - 1 ? 3 : 1, t));
      if (e.kind === "text") letters(e);
      g(11, c);
      g(21, s);
      g(31, 0);
      g(73, 2);
      g(44, LINE_HEIGHT / CAP / MTEXT_STEP);
      if (e.kind === "text") note1(...noteTags(e), ...extra);
      return;
    }
    lines.forEach((line, i) => {
      const px = p.x + s * step * i;
      const py = p.y - c * step * i;
      g(0, "TEXT");
      common(e, layer);
      g(10, X(px));
      g(20, X(py));
      g(30, 0);
      g(40, X(em * CAP)); // DXF height is the cap height
      g(1, line.replace(/%%(?=[uok]|\d{3})/gi, "%%%%%%")); // typed percent signs, not an underline code
      if (widthFactor !== 1) g(41, widthFactor);
      if (e.kind === "text") letters(e);
      if (angle) g(50, (normAngle(angle) * 180) / Math.PI);
      if (align !== "left") {
        g(72, align === "center" ? 1 : 2);
        g(11, X(px));
        g(21, X(py));
        g(31, 0);
      }
      // A room tag is several TEXT lines: the first carries the tag (and the full label), the rest are skipped on import.
      if (i === 0 && e.kind === "text" && e.room) {
        const payload = JSON.stringify({ n: String(lines.length), nm: e.room.name, sd: [X(e.room.seed.x), X(e.room.seed.y)], sa: e.room.showArea === false ? 0 : 1, ar: e.room.area, nu: e.room.number, fi: e.room.finish, tx: str });
        g(1001, "TEMARICAD");
        g(1000, "role=room");
        g(1000, `n=${lines.length}`);
        for (const t of xChunks("room", payload)) g(1000, t);
        // One TEMARICAD block per entity: tags and exact colour join the room payload.
        for (const t of noteTags(e)) g(1000, t);
        for (const t of extra) g(1000, t);
      } else if (e.kind === "text" && !e.room) {
        note1(...noteTags(e), ...extra);
      }
    });
  };

  /** A placed picture. The object that names its file is written with the rest of the file's structure (dxfFile). */
  const image = (e: PictureEntity, layer: string) => {
    const { file, w, h, clip, outside, fade, off } = e.picture;
    const [o, u, , v] = e.points;
    g(0, "IMAGE");
    g(100, "AcDbEntity");
    common(e, layer);
    g(100, "AcDbRasterImage");
    g(90, 0);
    for (const [c, x, y] of [[10, X(o.x), X(o.y)], [11, X(u.x - o.x) / w, X(u.y - o.y) / w], [12, X(v.x - o.x) / h, X(v.y - o.y) / h]]) {
      g(c, x);
      g(c + 10, y);
      g(c + 20, 0);
    }
    g(13, w);
    g(23, h);
    g(340, file.replace(/[\r\n]/g, ""));
    // Show it unless it is off, also when it is turned, cut, and with what is see-through in it.
    g(70, (clip ? 15 : 11) - (off ? 1 : 0));
    g(280, clip ? 1 : 0);
    g(281, 50);
    g(282, 50);
    g(283, Math.round((fade ?? 0) * 100));
    const ring = clip ?? [{ x: 0, y: 1 }, { x: 1, y: 0 }];
    g(71, clip ? 2 : 1);
    g(91, ring.length);
    for (const p of ring) {
      g(14, p.x * w - 0.5);
      g(24, (1 - p.y) * h - 0.5);
    }
    if (outside) g(290, 1);
    const tags = noteTags({ ...e, style: undefined });
    if (tags.length) note1(...tags);
  };
  const emit = (e: Entity, layer: string) => {
    let parts = 0;
    if (isPicture(e)) {
      if (e.picture.note) polyline(e, layer, e.points, true, undefined, () => note1(...xChunks("picture", escText(JSON.stringify(e.picture))), ...noteTags({ ...e, style: undefined })));
      else image(e, layer);
      return;
    }
    if (isMask(e)) {
      // A white patch: other programs draw that the same way.
      hatch({ ...e, style: { ...e.style, dash: undefined, penWeight: undefined } }, layer, { t: "solid", rings: [e.points], color: "#ffffff" }, [`role=mask`, ...(e.mask.frame ? ["frame=1"] : []), ...noteTags({ ...e, style: undefined })]);
      if (e.mask.frame) polyline(e, layer, e.points, true, undefined, () => note1("role=frame"));
      return;
    }
    if (!hasOutline(e)) {
      // Only its hatches, the last of which stands for the shape.
      const fills = emitted(e);
      fills.forEach((f, i) => hatch(e, layer, f, i < fills.length - 1 ? ["role=part"] : [...noteTags(e), ...(i ? [`parts=${i}`] : [])]));
      if (fills.length) return;
    }
    switch (e.kind) {
      case "guide":
        return; // construction lines are not exported
      case "line":
        line(e, layer, e.a, e.b, true);
        emitEndings(e, layer);
        return;
      case "circle":
        parts = emitHatch(e, layer);
        g(0, "CIRCLE");
        common(e, layer);
        g(10, X(e.center.x));
        g(20, X(e.center.y));
        g(30, 0);
        g(40, X(e.r));
        note(e, parts);
        return;
      case "arc":
        g(0, "ARC");
        common(e, layer);
        g(10, X(e.center.x));
        g(20, X(e.center.y));
        g(30, 0);
        g(40, X(e.r));
        g(50, (normAngle(e.start) * 180) / Math.PI);
        g(51, (normAngle(e.end) * 180) / Math.PI);
        note(e);
        emitEndings(e, layer);
        return;
      case "polyline":
      case "polygon":
      case "rect": {
        const path = toPath(e);
        if (!path || !path.segs.length) return;
        const pts = path.segs.map((s) => (s.prim.t === "seg" ? (s.reversed ? s.prim.b : s.prim.a) : startOfArc(s)));
        if (!path.closed && path.segs.length) {
          const last = path.segs[path.segs.length - 1];
          pts.push(last.prim.t === "seg" ? (last.reversed ? last.prim.a : last.prim.b) : endOfArc(last));
        }
        const bulges = path.segs.map((s) => (s.prim.t === "arc" ? Math.tan(s.prim.sweep / 4) * (s.reversed ? -1 : 1) : 0));
        if (path.closed) parts = emitHatch(e, layer);
        polyline(e, layer, pts, path.closed, bulges, () => note(e, parts));
        if (e.kind === "polyline" && path.closed) e.holes?.forEach((h, i) => {
            const round = circleOf(h, e.holeBulges?.[i]);
            if (!round) return polyline(e, layer, h, true, e.holeBulges?.[i], () => note1("role=hole"));
            g(0, "CIRCLE");
            common(e, layer);
            g(10, X(round.c.x));
            g(20, X(round.c.y));
            g(30, 0);
            g(40, X(round.r));
            note1("role=hole");
          });
        if (!path.closed) emitEndings(e, layer);
        return;
      }
      case "text": {
        // Symbol text renders at its placement's layer scale; the block records that scale so import can undo it.
        const s = inBlock ? blockScale : layerScale(e.layerId);
        const arrow = calloutLine(e, s);
        if (arrow) {
          polyline(arrow, layer, arrow.points, false, undefined, () => note1("role=part"));
          emitEndings(arrow, layer);
        }
        return text(e, layer, e.position, e.text, e.height * s, e.rotation, e.align, [...(inBlock && s !== 1 ? [`textScale=${fmt(s)}`] : []), ...(arrow ? ["parts=1"] : [])], e.widthFactor);
      }
      case "symbol": {
        const fk = flippedKey(e, false);
        const name = fk ? flippedBlocks.get(fk)!.name : blockNames.get(e.symbolId);
        if (!name) return;
        g(0, "INSERT");
        common(e, layer);
        g(2, name);
        g(10, X(e.position.x));
        g(20, X(e.position.y));
        g(30, 0);
        if (e.scaleX !== 1) g(41, e.scaleX);
        if (e.scaleY !== 1) g(42, e.scaleY);
        if (e.rotation) g(50, (normAngle(e.rotation) * 180) / Math.PI);
        note(e);
        return;
      }
      case "dimension": {
        const name = ensureDim(e);
        const geo = dimGeometry(e, layerScale(e.layerId), style, doc.units);
        g(0, "DIMENSION");
        g(100, "AcDbEntity");
        common(e, layer);
        g(100, "AcDbDimension");
        g(2, name);
        const defPt =
          e.dimType === "radius" && e.points[0]
            ? e.points[0]
            : e.dimType === "diameter" && e.points[0] && e.points[1]
              ? { x: 2 * e.points[0].x - e.points[1].x, y: 2 * e.points[0].y - e.points[1].y }
              : e.dimType === "angular"
                ? // AcDb2LineAngularDimension: 10/20 is the second line's far end; the arc point goes in 16/26.
                  (e.points[3] ?? e.linePoint)
                : e.linePoint;
        g(10, X(defPt.x));
        g(20, X(defPt.y));
        g(30, 0);
        if (geo.text) {
          g(11, X(geo.text.pos.x));
          g(21, X(geo.text.pos.y));
          g(31, 0);
        }
        const code = e.dimType === "aligned" ? 1 : e.dimType === "angular" ? 2 : e.dimType === "diameter" ? 3 : e.dimType === "radius" ? 4 : 0;
        const pt = (c: number, p: { x: number; y: number }) => {
          g(c, X(p.x));
          g(c + 10, X(p.y));
          g(c + 20, 0);
        };
        // Other programs would measure a slanted dimension in the picture, so they get its words.
        const words = e.textOverride || (e.slant ? geo.text?.str : undefined);
        if (words) g(1, words.replace(/\r\n|\r|\n/g, "\\P"));
        g(70, code);
        if (e.dimType === "aligned") {
          g(100, "AcDbAlignedDimension");
          if (e.points[0]) pt(13, e.points[0]);
          if (e.points[1]) pt(14, e.points[1]);
          if (e.slant && e.points[0]) g(52, (normAngle(Math.atan2(e.slant[0].y - e.points[0].y, e.slant[0].x - e.points[0].x)) * 180) / Math.PI);
        } else if (e.dimType === "angular") {
          g(100, "AcDb2LineAngularDimension");
          if (e.points[0]) pt(13, e.points[0]);
          if (e.points[1]) pt(14, e.points[1]);
          if (e.points[2]) pt(15, e.points[2]);
          pt(16, e.linePoint);
        } else if (e.dimType === "radius" || e.dimType === "diameter") {
          g(100, e.dimType === "radius" ? "AcDbRadialDimension" : "AcDbDiametricDimension");
          if (e.points[1]) pt(15, e.points[1]);
          g(40, 0);
        } else {
          g(100, "AcDbAlignedDimension");
          if (e.points[0]) pt(13, e.points[0]);
          if (e.points[1]) pt(14, e.points[1]);
          if (e.dimType === "horizontal") g(50, 0);
          if (e.dimType === "vertical") g(50, 90);
          g(100, "AcDbRotatedDimension");
        }
        // What differs from the drawing's dimension style, so another program redraws the dimension alike.
        const own = dimVarsFor(e.look ? { ...style, ...e.look } : style, layerScale(e.layerId), e.look?.number);
        const base = new Map(dimVars.map(([c, v]) => [c, v]));
        const changed = own.filter(([c, v]) => base.get(c) !== v);
        if (changed.length) {
          g(1001, "ACAD");
          g(1000, "DSTYLE");
          g(1002, "{");
          for (const [c, v] of changed) {
            g(1070, c);
            sink.push(c === 3 ? "1000" : isIntCode(c) ? "1070" : "1040", v);
          }
          g(1002, "}");
        }
        g(1001, "TEMARICAD");
        g(1000, `dim=${e.dimType}`);
        g(1000, `pts=${e.points.map((p) => `${fmt(X(p.x))},${fmt(X(p.y))}`).join(";")}`);
        g(1000, `lp=${fmt(X(e.linePoint.x))},${fmt(X(e.linePoint.y))}`);
        if (e.textOverride !== undefined) for (const t of xChunks("text", escText(e.textOverride))) g(1000, t);
        if (e.look) for (const t of xChunks("look", JSON.stringify(e.look))) g(1000, t);
        if (e.textShift) g(1000, `shift=${fmt(X(e.textShift.x))},${fmt(X(e.textShift.y))}`);
        if (e.tags?.length) for (const t of xChunks("tags", escText(e.tags.join(",")))) g(1000, t);
        if (e.style?.penWeight && e.style.penWeight > 0) for (const t of penTag(e.style.penWeight)) g(1000, t);
        for (const t of recipeTags(e)) g(1000, t);
        return;
      }
      case "ellipse": {
        parts = emitHatch(e, layer);
        // The long axis comes first in a DXF.
        const swap = e.ry > e.rx;
        const [rx, ry, rot, t] = swap ? [e.ry, e.rx, e.rotation + Math.PI / 2, -Math.PI / 2] : [e.rx, e.ry, e.rotation, 0];
        const full = e.start === undefined || e.end === undefined;
        g(0, "ELLIPSE");
        common(e, layer);
        g(10, X(e.center.x));
        g(20, X(e.center.y));
        g(30, 0);
        g(11, X(rx * Math.cos(rot)));
        g(21, X(rx * Math.sin(rot)));
        g(31, 0);
        g(40, ry / rx);
        g(41, full ? 0 : normAngle(e.start! + t));
        g(42, full ? TAU : normAngle(e.end! + t));
        note(e, parts);
        return;
      }
      case "spline": {
        const b = splineControl(e);
        if (!b) return;
        if (e.closed) parts = emitHatch(e, layer);
        g(0, "SPLINE");
        common(e, layer);
        g(210, 0);
        g(220, 0);
        g(230, 1);
        g(70, 8 | (e.closed ? 1 : 0) | (e.closed && b.wrapped ? 2 : 0) | (b.weights ? 4 : 0));
        g(71, b.degree);
        g(72, b.knots.length);
        g(73, b.points.length);
        g(74, 0);
        for (const v of b.knots) g(40, v);
        b.points.forEach((q, i) => {
          if (b.weights) g(41, b.weights[i]);
          g(10, X(q.x));
          g(20, X(q.y));
          g(30, 0);
        });
        note(e, parts);
        emitEndings(e, layer);
        return;
      }
      default: {
        const explode = () => {
          // Walls (solved faces + door swings), double lines, ellipses, splines: geometry.
          // XDATA may only follow a single exported entity (never trail a POLYLINE's SEQEND or a multi-part entity).
          emitHatch(e, layer, false);
          if (e.kind === "wall" && e.assembly) for (const v of wallLayerFills(e, outlineOf(e, ctx))) emitHatch(v, layer, false);
          const prims = primsOf(e, ctx);
          const single = prims.length === 1;
          for (const p of prims) {
            if (p.t === "seg") line(e, layer, p.a, p.b, single);
            else if (p.t === "arc" && p.sweep >= TAU - 1e-9) {
              g(0, "CIRCLE");
              common(e, layer);
              g(10, X(p.c.x));
              g(20, X(p.c.y));
              g(30, 0);
              g(40, X(p.r));
              if (single) note(e);
            } else if (p.t === "arc") {
              g(0, "ARC");
              common(e, layer);
              g(10, X(p.c.x));
              g(20, X(p.c.y));
              g(30, 0);
              g(40, X(p.r));
              g(50, (normAngle(p.start) * 180) / Math.PI);
              g(51, (normAngle(p.start + p.sweep) * 180) / Math.PI);
              if (single) note(e);
            } else if (p.t !== "xline") {
              const closed = (p.t === "ell" && p.sweep >= TAU - 1e-9) || (p.t === "curve" && p.closed);
              let pts = flattenPrim(p, tol).pts;
              if (closed && pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-9) pts = pts.slice(0, -1);
              polyline(e, layer, pts, closed, undefined, single ? () => note(e) : undefined);
            }
          }
          emitEndings(e, layer);
        };
        if (e.kind !== "wall") return explode();
        // A wall is written as its solved geometry (what other programs draw), preceded by a marker that
        // carries the wall itself and how many records follow it, so the importer can turn them back into one wall.
        const real = sink;
        const buf: string[] = [];
        sink = buf;
        explode();
        sink = real;
        let n = 0;
        for (let i = 0; i < buf.length; i += 2) if (buf[i] === "0" && buf[i + 1] !== "VERTEX" && buf[i + 1] !== "SEQEND") n++;
        const payload = JSON.stringify({
          a: [X(e.a.x), X(e.a.y)],
          b: [X(e.b.x), X(e.b.y)],
          t: X(e.thickness),
          j: e.justify,
          o: (e.openings ?? []).map((o) => ({ at: X(o.at), w: X(o.width), s: o.symbolId ? (builtinRef(o.symbolId) ? o.symbolId : blockNames.get(o.symbolId)) : undefined, ...(o.symbolId && openingWidth(o.symbolId) !== undefined ? { ow: X(openingWidth(o.symbolId)!) } : {}), h: o.hingeFlip ? 1 : 0, f: o.swingFlip ? 1 : 0, ...(o.mark ? { m: o.mark } : {}), ...(o.height ? { ht: X(o.height) } : {}), ...(o.sill !== undefined ? { sl: X(o.sill) } : {}), ...(o.type ? { ty: o.type } : {}), ...(o.roughOpening ? { ro: o.roughOpening } : {}), ...(o.hardware ? { hw: o.hardware } : {}), ...(o.remarks ? { re: o.remarks } : {}) })),
          ...(e.style ? { st: e.style } : {}),
          ...(e.assembly ? { as: { ...e.assembly, layers: e.assembly.layers.map((l) => ({ ...l, thickness: X(l.thickness) })) } } : {}),
        });
        g(0, "POINT");
        common(e, layer);
        g(10, X(e.a.x));
        g(20, X(e.a.y));
        g(30, 0);
        g(1001, "TEMARICAD");
        g(1000, "role=wall");
        g(1000, `n=${n}`);
        for (const t of xChunks("wall", payload)) g(1000, t);
        if (e.tags?.length) for (const t of xChunks("tags", escText(e.tags.join(",")))) g(1000, t);
        real.push(...buf);
        return;
      }
    }
  };

  const wanted = (x: { id: Id }) => !part || part.only.has(x.id);
  for (const e of doc.entities) if (e.kind === "dimension" && !e.bufferOf && wanted(e)) ensureDim(e);
  // A dimension inside a symbol takes that symbol's placement scale, as the rest of the block does.
  for (const s of doc.symbols) {
    blockScale = symbolScale.get(s.id) ?? activeScale;
    if (wanted(s)) for (const e of s.entities) if (e.kind === "dimension") ensureDim(e);
  }
  blockScale = 1;
  onSheet = true;
  if (!part) for (const e of sheetEntities(doc)) if (e.kind === "dimension") ensureDim(e);
  onSheet = false;

  const flippedBlocks = new Map<string, { sym: SymbolDef; name: string; rot: number; sx: number; sy: number; scale: number }>();
  const flippedKey = (e: Extract<Entity, { kind: "symbol" }>, register: boolean): string | null => {
    const sym = doc.symbols.find((s) => s.id === e.symbolId);
    if (!sym || !wanted(sym) || !sym.id.startsWith("builtin:") || e.scaleX * e.scaleY <= 0) return null;
    const scale = symbolScale.get(sym.id) ?? activeScale;
    const cr = Math.cos(e.rotation);
    const sr = Math.sin(e.rotation);
    const needsFlip = sym.entities.some((c) => {
      if (c.kind !== "text" || c.align !== "center") return false;
      const cx = e.scaleX * Math.cos(c.rotation);
      const cy = e.scaleY * Math.sin(c.rotation);
      const a = normAngle(Math.atan2(cx * sr + cy * cr, cx * cr - cy * sr));
      return a > Math.PI / 2 + 1e-9 && a <= (3 * Math.PI) / 2 + 1e-9;
    });
    if (!needsFlip) return null;
    const deg = Math.round((normAngle(e.rotation) * 180) / Math.PI);
    const key = `${sym.id}@${deg}@${e.scaleX > 0 ? 1 : -1}@${e.scaleY > 0 ? 1 : -1}`;
    if (register && !flippedBlocks.has(key)) {
      flippedBlocks.set(key, { sym, name: blockName(`${blockNames.get(sym.id)!}_U${deg}`), rot: e.rotation, sx: e.scaleX, sy: e.scaleY, scale });
    }
    return flippedBlocks.has(key) ? key : null;
  };
  for (const e of [...doc.entities, ...(!part ? sheetEntities(doc) : [])]) if (e.kind === "symbol") flippedKey(e, true);

  // Blocks (symbols), with their own origin as the base point.
  g(0, "SECTION");
  g(2, "BLOCKS");
  for (const s of doc.symbols) {
    if (!wanted(s)) continue;
    const name = blockNames.get(s.id)!;
    g(0, "BLOCK");
    g(8, "0");
    g(2, name);
    g(70, 0);
    g(10, X(s.origin.x));
    g(20, X(s.origin.y));
    g(30, 0);
    g(3, name);
    blockScale = symbolScale.get(s.id) ?? activeScale;
    inBlock = true;
    grouping = false;
    for (const c of s.entities) emit(c, (s.layered && layerNames.get(c.layerId)) || "0");
    grouping = true;
    inBlock = false;
    blockScale = 1;
    g(0, "ENDBLK");
    g(8, "0");
  }
  for (const { sym, name, rot, sx, sy, scale } of flippedBlocks.values()) {
    g(0, "BLOCK");
    g(8, "0");
    g(2, name);
    g(70, 0);
    g(10, X(sym.origin.x));
    g(20, X(sym.origin.y));
    g(30, 0);
    g(3, name);
    blockScale = scale;
    inBlock = true;
    grouping = false;
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    for (const c of sym.entities) {
      let outEntity = c;
      if (c.kind === "text" && c.align === "center") {
        const cx = sx * Math.cos(c.rotation);
        const cy = sy * Math.sin(c.rotation);
        const a = normAngle(Math.atan2(cx * sr + cy * cr, cx * cr - cy * sr));
        if (a > Math.PI / 2 + 1e-9 && a <= (3 * Math.PI) / 2 + 1e-9) {
          const up = 0.72 * c.height * scale;
          outEntity = { ...c, position: { x: c.position.x - Math.sin(c.rotation) * up, y: c.position.y + Math.cos(c.rotation) * up }, rotation: normAngle(c.rotation - Math.PI) };
        }
      }
      emit(outEntity, (sym.layered && layerNames.get(c.layerId)) || "0");
    }
    grouping = true;
    inBlock = false;
    blockScale = 1;
    g(0, "ENDBLK");
    g(8, "0");
  }
  for (const b of dimBlocks) {
    g(0, "BLOCK");
    g(8, "0");
    g(2, b.name);
    g(70, 1);
    g(10, 0);
    g(20, 0);
    g(30, 0);
    g(3, b.name);
    for (const line of b.body) sink.push(line);
    g(0, "ENDBLK");
    g(8, "0");
  }
  g(0, "ENDSEC");

  g(0, "SECTION");
  g(2, "ENTITIES");
  for (const e of doc.entities) if (!e.bufferOf && wanted(e)) emit(e, layerNames.get(e.layerId) ?? "0");
  g(0, "ENDSEC");
  g(0, "EOF");

  // Sheets. Paper space is in the drawing's units too, at full size.
  const page = paperMm(normalizeSheet(doc.sheet));
  const layoutName = nameMaker("Layout", ["MODEL"]);
  const sheets = (doc.layouts ?? []).map((layout, i): DxfSheet => {
    const name = layoutName(layout.name);
    const paper = layoutPaper(doc, layout);
    // Without the tag it is read as another program's sheet, which it is.
    const tags = layout.entities ? [] : ["role=sheet"];
    if (name !== layout.name) tags.push(...xChunks("name", escText(layout.name)));
    if (layout.title) tags.push(...xChunks("sheetTitle", escText(layout.title)));
    if (layout.number) tags.push(...xChunks("sheetNumber", escText(layout.number)));
    if (i === 0 && doc.titleBlock) tags.push(...xChunks("titleBlock", JSON.stringify(doc.titleBlock)));
    const body: string[] = [];
    if (layout.entities || layout.notes) {
      sink = body;
      onSheet = true;
      grouping = false;
      if (!part) for (const e of layout.entities ?? []) emit(e, layerNames.get(e.layerId) ?? "0");
      typed = true;
      for (const e of layout.notes ?? []) emit(e, layerNames.get(e.layerId) ?? "0");
      typed = false;
      grouping = true;
      onSheet = false;
      sink = out;
    }
    const block = opts.titleBlock?.(layout);
    if (block) {
      sink = body;
      const at = (q: { x: number; y: number }) => ({ x: X(paper.w - block.w - 8 + q.x), y: X(8 + q.y) }); // where the plots put it
      const mark = () => {
        g(1001, "TEMARICAD");
        g(1000, "role=sheet");
      };
      for (const [a, b] of block.lines) {
        g(0, "LINE");
        g(8, "0");
        g(370, 40);
        g(10, at(a).x);
        g(20, at(a).y);
        g(30, 0);
        g(11, at(b).x);
        g(21, at(b).y);
        g(31, 0);
        mark();
      }
      for (const t of block.texts) {
        g(0, "TEXT");
        g(8, "0");
        g(10, at(t.pos).x);
        g(20, at(t.pos).y);
        g(30, 0);
        g(40, X(t.h * 0.72));
        g(1, t.str.replace(/%%(?=[uok]|\d{3})/gi, "%%%%%%"));
        if (t.bold) g(7, "BOLD");
        if (t.color) g(420, parseInt(t.color.slice(1), 16));
        if (t.align === "center") {
          g(72, 1);
          g(11, at(t.pos).x);
          g(21, at(t.pos).y);
          g(31, 0);
        }
        mark();
      }
      sink = out;
    }
    return {
      name: encodeText(name),
      paper,
      body,
      tags: tags.map(encodeText),
      viewports: layout.viewports.map((v) => {
        const layersOf = Object.entries(v.layerOverrides ?? {}).filter(([lid]) => layerNames.has(lid));
        // AutoCAD 2000 can hide a layer in one window but not recolour it, so colours travel as our own data.
        const colors = Object.fromEntries(layersOf.flatMap(([lid, o]) => (o.color ? [[layerNames.get(lid)!, o.color]] : [])));
        return {
          x: X(v.x),
          y: X(v.y),
          w: X(v.w),
          h: X(v.h),
          cx: X(v.cx),
          cy: X(v.cy),
          viewHeight: X(v.h * v.scale),
          locked: !!v.locked,
          frozen: layersOf.filter(([, o]) => o.frozen).map(([lid]) => encodeText(layerNames.get(lid)!)),
          tags: Object.keys(colors).length ? xChunks("colors", JSON.stringify(colors)).map(encodeText) : [],
        };
      }),
    };
  });
  return structureDxf(out, { sheets, fonts, pictureFrames: [...doc.entities, ...doc.symbols.flatMap((s) => s.entities), ...sheetEntities(doc)].some((e) => isPicture(e) && !!e.picture.frame),
    page: { paper: page, tags: part ? [] : xChunks("page", pageTag(doc)).map(encodeText) }, imperial, dimVars: dimVars.filter(([, v]) => v !== ""), safe: encodeText, comment: part ? "" : OURS }).join("\r\n") + "\r\n";
}

/** Height of a capital, as a share of the em size. */
const CAP = 0.72;
/** From one baseline to the next in a paragraph with a spacing of 1, as a share of the capital's height. */
const MTEXT_STEP = 5 / 3;
/** Line weight of dimensions, mm, as they plot. */
const DIM_PEN = 0.18;
/** Decimals of a length when the drawing's settings don't say (see formatLength). */
const UNIT_DECIMALS: Partial<Record<UnitSystem, number>> = { engineering: 3, mm: 2, cm: 3 };

/** The parts of an entity that no DXF object can hold, for reading the file back. */
const RECIPES = ["view3d", "panels", "panelDetails", "panelFlats", "panelView", "table", "callout", "slant", "real", "solid", "revision", "view", "roof", "elevation", "section", "wallCut", "foundation", "framing", "openingTypes", "interior"] as const;
/** Extended data can hold 16 KB on one object. */
const MAX_RECIPE = 12000;
function recipeTags(e: Entity): string[] {
  const r: Record<string, unknown> = {};
  for (const k of RECIPES) if ((e as unknown as Record<string, unknown>)[k] !== undefined) r[k] = (e as unknown as Record<string, unknown>)[k];
  if (e.kind === "spline" && e.mode === "interpolated") r.through = e.points.map((p) => ({ x: p.x - e.points[0].x, y: p.y - e.points[0].y }));
  if (e.kind === "spline" && e.mode === "bspline" && splineControl(e)?.wrapped) r.repeats = e.points.length;
  if (!Object.keys(r).length) return [];
  // Kept from the text and the first point: the file may be moved about in another program before it comes back.
  if (e.kind === "text" && e.callout) r.callout = { ...e.callout, points: e.callout.points.map((p) => ({ x: p.x - e.position.x, y: p.y - e.position.y })) };
  if (e.kind === "dimension" && e.slant) r.slant = e.slant.map((p) => ({ x: p.x - e.points[0].x, y: p.y - e.points[0].y }));
  const json = JSON.stringify(r);
  return encodeText(json).length > MAX_RECIPE ? [] : xChunks("recipe", json);
}
/** Put back what `recipeTags` wrote, when it is still well-formed. */
function withRecipe(e: Entity, tags: string[]): Entity {
  const json = xJoined(tags, "recipe");
  if (!json) return e;
  try {
    const r = JSON.parse(json) as Record<string, unknown>;
    const made = { ...e } as unknown as Record<string, unknown>;
    for (const k of RECIPES) if (r[k] !== undefined) made[k] = r[k];
    const moved = (list: unknown, by: Pt) => (list as Pt[]).map((p) => ({ x: p.x + by.x, y: p.y + by.y }));
    if (made.callout && e.kind === "text") made.callout = { ...(made.callout as object), points: moved((made.callout as { points: unknown }).points, e.position) };
    if (made.slant && e.kind === "dimension") made.slant = moved(made.slant, e.points[0]);
    if (e.kind === "spline" && (r.through || r.repeats)) {
      if (r.through) Object.assign(made, { mode: "interpolated", points: moved(r.through, e.points[0]) });
      else Object.assign(made, { points: e.points.slice(0, Number(r.repeats)), ...(e.weights ? { weights: e.weights.slice(0, Number(r.repeats)) } : {}) });
      delete made.knots;
      if (r.through) delete made.degree;
    }
    return entityOk(made as unknown as Entity, true) ? (made as unknown as Entity) : e;
  } catch {
    return e; // damaged tag: the plain shape
  }
}

/**
 * Leave out the records that were only drawn for the one after them (`parts=N`): the hatches of a fill, the line
 * of a callout. If that one was deleted in another program they stay, as plain shapes.
 */
function dropParts(recs: Rec[]): Rec[] {
  const out: Rec[] = [];
  let run: number[] = [];
  for (const r of recs) {
    const tags = r.items.some(([c]) => c === 1001) ? r.temari() : [];
    if (tags.includes("role=part")) run.push(out.length);
    else if (!tags.includes("role=ending")) {
      const n = Number(tags.find((t) => t.startsWith("parts="))?.slice(6));
      if (n > 0 && run.length >= n) for (const at of run.slice(-n).reverse()) out.splice(at, 1);
      run = [];
    }
    out.push(r);
  }
  return out;
}

/** A spline as control points with knots. A smooth line through points is a chain of cubic curves, three control points each. */
function splineControl(e: Extract<Entity, { kind: "spline" }>): { points: Pt[]; knots: number[]; degree: number; weights?: number[]; wrapped?: boolean } | null {
  const n = e.points.length;
  if (n < 2) return null;
  const closed = e.closed && n >= 3;
  if (e.mode === "interpolated") {
    const q = closed ? [e.points[n - 1], ...e.points, e.points[0], e.points[1]] : [mirrored(e.points[0], e.points[1]), ...e.points, mirrored(e.points[n - 1], e.points[n - 2])];
    const points = [q[1]];
    const segs = q.length - 3;
    for (let i = 0; i < segs; i++) {
      const [a, b, c, d] = q.slice(i, i + 4);
      points.push({ x: b.x + (c.x - a.x) / 6, y: b.y + (c.y - a.y) / 6 }, { x: c.x - (d.x - b.x) / 6, y: c.y - (d.y - b.y) / 6 }, c);
    }
    return { points, degree: 3, knots: [0, ...Array.from({ length: segs + 1 }, (_, i) => [i, i, i]).flat(), segs] };
  }
  const b = bsplineOf(e);
  return b && { ...b, ...(b.weights.every((w) => w === 1) ? { weights: undefined } : {}), wrapped: b.points.length > n };
}
/** `p` seen from `o`, on the other side. */
const mirrored = (o: Pt, p: Pt): Pt => ({ x: 2 * o.x - p.x, y: 2 * o.y - p.y });

function startOfArc(s: { prim: { t: string; c?: { x: number; y: number }; r?: number; start?: number; sweep?: number }; reversed: boolean }) {
  const p = s.prim as { c: { x: number; y: number }; r: number; start: number; sweep: number };
  const a = s.reversed ? p.start + p.sweep : p.start;
  return { x: p.c.x + p.r * Math.cos(a), y: p.c.y + p.r * Math.sin(a) };
}
function endOfArc(s: { prim: { t: string }; reversed: boolean }) {
  const p = s.prim as unknown as { c: { x: number; y: number }; r: number; start: number; sweep: number };
  const a = s.reversed ? p.start : p.start + p.sweep;
  return { x: p.c.x + p.r * Math.cos(a), y: p.c.y + p.r * Math.sin(a) };
}

// ---------------------------------------------------------------- reader

/** Decode file bytes: UTF-8 for AC1021 (2007) and later, Windows-1252 before. */
export function decodeDxf(bytes: Uint8Array): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
  const m = /\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*AC(\d{4})/.exec(head);
  const ver = m ? +m[1] : 1009;
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if (bom) return new TextDecoder("utf-8").decode(bytes.subarray(3));
  if (ver >= 1021) return new TextDecoder("utf-8").decode(bytes);
  // Older files are Windows-1252, but TemariCad used to write UTF-8 under AC1015: try strict UTF-8 first.
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export type Pair = [number, string];
interface Section {
  ps: Pair[];
  /** Where it starts in the whole file. */
  start: number;
}

export function pairs(text: string): Pair[] {
  const lines = text.replace(/^\uFEFF+/, "").split(/\r?\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) {
      i -= 1; // resync on a stray line
      continue;
    }
    out.push([code, code === 1 || code === 3 || code === 1000 ? lines[i + 1].replace(/\r+$/, "") : lines[i + 1].replace(/\s+$/, "")]);
  }
  return out;
}

/** One entity's group codes. */
export class Rec {
  /** POLYLINE only: its VERTEX records. */
  vertices?: Rec[];
  /** INSERT with group 66 = 1 only: the ATTRIB records that follow it. */
  attribs?: Rec[];
  constructor(
    public type: string,
    public items: Pair[],
    /** Where the record starts in the file, counted in pairs. -1 for one we made up. */
    public at = -1,
  ) {}
  str(code: number, def = "") {
    return this.items.find(([c]) => c === code)?.[1] ?? def;
  }
  num(code: number, def = 0) {
    const v = this.items.find(([c]) => c === code)?.[1];
    const n = v === undefined ? NaN : parseFloat(v);
    return Number.isFinite(n) ? n : def;
  }
  all(code: number) {
    return this.items.filter(([c]) => c === code).map(([, v]) => parseFloat(v));
  }
  /** Extrusion direction z (−1 = mirrored OCS). */
  get flip() {
    return this.num(230, 1) < 0;
  }
  /** TEMARICAD extended-data strings (1001 / 1000). */
  temari() {
    const out: string[] = [];
    let on = false;
    for (const [c, v] of this.items) {
      if (c === 1001) on = v.trim().toUpperCase() === "TEMARICAD";
      else if (on && c === 1000) out.push(decodeXText(v));
    }
    return out;
  }
}

/** A 24-bit colour (group 420) as #rrggbb. Real files set bit 0x01000000 on it. */
function trueColor(rec: { items: [number, string][] }): string | undefined {
  const v = rec.items.find(([c]) => c === 420)?.[1];
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;
}

type Pt = { x: number; y: number };

/** Points along a bulged segment p -> q, excluding q. Bulge = tan(sweep / 4); positive runs counter-clockwise. */
function bulgePoints(p: Pt, q: Pt, bulge: number): Pt[] {
  if (!bulge || !Number.isFinite(bulge)) return [p];
  const theta = 4 * Math.atan(bulge);
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-12 || Math.abs(theta) < 1e-9) return [p];
  // Exact algebraic forms of chord/2/tan(theta/2) and chord/2/|sin(theta/2)|: no tan(±π/2) at |bulge| = 1,
  // written as 1/b ∓ b so a huge bulge doesn't overflow b² to Infinity (matches bulgeArc in kernel/prims).
  const off = (chord * (1 / bulge - bulge)) / 4;
  const c = { x: (p.x + q.x) / 2 - (dy / chord) * off, y: (p.y + q.y) / 2 + (dx / chord) * off };
  const a0 = Math.atan2(p.y - c.y, p.x - c.x);
  const r = (chord * (1 / Math.abs(bulge) + Math.abs(bulge))) / 4;
  const n = Math.max(2, Math.ceil(Math.abs(theta) / (Math.PI / 18)));
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + (theta * i) / n;
    out.push(i === 0 ? p : { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return out;
}

/**
 * Boundary paths of a HATCH, read strictly after the path count (group 91) so the
 * elevation point (10/20/30) and the trailing seed points (after 98) are never vertices.
 * `tol` is the flattening tolerance for splines, in DXF units.
 */
function hatchBoundary(rec: Rec, tol = 0.1): Pt[][] {
  const it = rec.items;
  const start = it.findIndex(([c]) => c === 91);
  if (start < 0) return [];
  const loops: Pt[][] = [];
  for (let k = start + 1; k < it.length; k++) {
    if (it[k][0] === 98) break;
    if (it[k][0] !== 92) continue;
    const pts = hatchLoop(it, k, tol);
    if (pts.length >= 3) loops.push(pts);
  }
  return loops;
}

/** TEXT keeps its real position in (11, 21) whenever it is aligned (72/73 non-zero), except Align and Fit. */
function textUsesAlignPt(rec: { num(c: number, d?: number): number; items: [number, string][] }): boolean {
  const h72 = rec.num(72);
  const h73 = rec.num(73);
  return (h72 !== 0 || h73 !== 0) && h72 !== 3 && h72 !== 5 && rec.items.some(([c]) => c === 11);
}

/** One boundary path of a HATCH, starting at its group 92 (path type flags) at index `i`. */
function hatchLoop(it: [number, string][], i: number, tol: number): Pt[] {
  const flags = parseInt(it[i][1], 10) || 0;
  i++;
  const pts: Pt[] = [];
  const stop = (c: number) => c === 92 || c === 97 || c === 75 || c === 98;
  if (flags & 2) {
    // Polyline path: 72 has-bulge, 73 closed, 93 count, then (10, 20[, 42]) per vertex.
    let hasBulge = false;
    let closed = true;
    while (i < it.length && it[i][0] !== 93 && !stop(it[i][0])) {
      if (it[i][0] === 72) hasBulge = (parseInt(it[i][1], 10) || 0) !== 0;
      if (it[i][0] === 73) closed = (parseInt(it[i][1], 10) || 0) !== 0;
      i++;
    }
    if (i >= it.length || it[i][0] !== 93) return pts;
    const n = parseInt(it[i]?.[1] ?? "0", 10) || 0;
    i++;
    const verts: Pt[] = [];
    const bulges: number[] = [];
    while (i < it.length && verts.length < n && !stop(it[i][0])) {
      if (it[i][0] === 10) {
        const x = parseFloat(it[i][1]);
        const y = it[i + 1]?.[0] === 20 ? parseFloat(it[i + 1][1]) : 0;
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          i++;
          continue;
        }
        verts.push({ x, y });
        let b = 0;
        if (hasBulge) {
          let j = i + 1;
          if (it[j]?.[0] === 20) j++;
          if (it[j]?.[0] === 42) b = parseFloat(it[j][1]);
        }
        bulges.push(Number.isFinite(b) ? b : 0);
      }
      i++;
    }
    for (let v = 0; v < verts.length; v++) {
      const next = verts[v + 1] ?? (closed ? verts[0] : undefined);
      if (next && bulges[v]) pts.push(...bulgePoints(verts[v], next, bulges[v]));
      else pts.push(verts[v]);
    }
    return pts;
  }
  // Edge path: 93 edge count; each edge has a type (72): 1 line, 2 arc, 3 ellipse, 4 spline.
  while (i < it.length && it[i][0] !== 93 && !stop(it[i][0])) i++;
  // No edge count before the next loop / pattern data: an empty loop, not that tag read as a count.
  if (i >= it.length || it[i][0] !== 93) return pts;
  const edges = parseInt(it[i]?.[1] ?? "0", 10) || 0;
  i++;
  for (let n = 0; n < edges && i < it.length; n++) {
    while (i < it.length && it[i][0] !== 72 && !stop(it[i][0])) i++;
    if (i >= it.length || it[i][0] !== 72) break;
    const type = parseInt(it[i]?.[1] ?? "0", 10);
    i++;
    const all = new Map<number, number[]>();
    // In a spline edge, 97 is the fit-point count right before its 11/21 fit points (the loop's own 97 comes after the last edge).
    // A spline edge's fit-point count (97) is followed by its fit points (11), or, when it is 0, by the next
    // edge (72) or the loop's own source-object count (another 97).
    const fitCount = (j: number) => type === 4 && it[j][0] === 97 && !all.has(97) && [11, 72, 97].includes(it[j + 1]?.[0] as number);
    while (i < it.length && it[i][0] !== 72 && (!stop(it[i][0]) || fitCount(i))) {
      const list = all.get(it[i][0]);
      const v = parseFloat(it[i][1]);
      if (list) list.push(v);
      else all.set(it[i][0], [v]);
      i++;
    }
    const vals = { get: (c: number) => all.get(c)?.[0] };
    if (type === 1) {
      const lx = vals.get(10) ?? 0;
      const ly = vals.get(20) ?? 0;
      if (Number.isFinite(lx) && Number.isFinite(ly)) pts.push({ x: lx, y: ly });
    }
    else if (type === 2) {
      const [cx, cy, r] = [vals.get(10) ?? 0, vals.get(20) ?? 0, vals.get(40) ?? 0];
      const a0 = ((vals.get(50) ?? 0) * Math.PI) / 180;
      const a1 = ((vals.get(51) ?? 0) * Math.PI) / 180;
      const ccw = (vals.get(73) ?? 1) !== 0;
      if (![cx, cy, r, a0, a1].every(Number.isFinite) || !(r > 0)) continue;
      let sweep = (((a1 - a0) % TAU) + TAU) % TAU;
      if (sweep <= 1e-12) sweep = TAU;
      // A clockwise edge stores its angles mirrored: 0 to 90 runs from 0 down to -90 degrees.
      const dir = ccw ? 1 : -1;
      const steps = 12;
      for (let s = 0; s < steps; s++) {
        const a = dir * (a0 + (sweep * s) / steps);
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
    } else if (type === 3) {
      // Ellipse edge: centre, major-axis end point relative to it, minor/major ratio, start/end angle (degrees, parametric).
      const [cx, cy, mx, my] = [vals.get(10) ?? 0, vals.get(20) ?? 0, vals.get(11) ?? 0, vals.get(21) ?? 0];
      const ratio = vals.get(40) ?? 1;
      const t0 = ((vals.get(50) ?? 0) * Math.PI) / 180;
      const t1 = ((vals.get(51) ?? 360) * Math.PI) / 180;
      const ccw = (vals.get(73) ?? 1) !== 0;
      if (![cx, cy, mx, my, ratio, t0, t1].every(Number.isFinite)) continue;
      let sweep = (((t1 - t0) % TAU) + TAU) % TAU;
      if (sweep <= 1e-12) sweep = TAU;
      const dir = ccw ? 1 : -1; // clockwise angles are mirrored, as for arcs
      const steps = Math.max(8, Math.ceil((sweep / TAU) * 48));
      for (let s = 0; s < steps; s++) {
        const t = dir * (t0 + (sweep * s) / steps);
        pts.push({ x: cx + Math.cos(t) * mx - Math.sin(t) * ratio * my, y: cy + Math.cos(t) * my + Math.sin(t) * ratio * mx });
      }
    } else if (type === 4) {
      // Spline edge: 94 degree, 73 rational, 95 knot count, 96 control-point count, 40 knots, 10/20 control points, 42 weights, 11/21 fit points.
      const xs = all.get(10) ?? [];
      const ys = all.get(20) ?? [];
      const ctrl = xs.map((x, j) => ({ x, y: ys[j] ?? 0 })).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
      const fx = all.get(11) ?? [];
      const fy = all.get(21) ?? [];
      const fit = fx.map((x, j) => ({ x, y: fy[j] ?? 0 })).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
      const degree = Math.round(vals.get(94) ?? 3);
      const knots = all.get(40) ?? [];
      const weights = all.get(42) ?? [];
      let sp: Entity | null = null;
      if (ctrl.length >= 2)
        sp = { id: "hatch-edge", layerId: "", kind: "spline", mode: "bspline", points: ctrl, closed: false, degree: degree >= 1 ? degree : 3, ...(knots.length && knots.every(Number.isFinite) ? { knots } : {}), ...(weights.length === ctrl.length && weights.every((w) => Number.isFinite(w) && w > 0) ? { weights } : {}) } as Entity;
      else if (fit.length >= 2) sp = { id: "hatch-edge", layerId: "", kind: "spline", mode: "interpolated", points: fit, closed: false } as Entity;
      let flat: Pt[] = [];
      if (sp) {
        try {
          for (const prim of primsOf(sp)) flat.push(...flattenPrim(prim, tol).pts);
        } catch {
          flat = [];
        }
      }
      if (!flat.length) flat = ctrl.length ? ctrl : fit;
      // The next edge supplies the end point.
      pts.push(...(flat.length > 1 ? flat.slice(0, -1) : flat));
    }
  }
  return pts;
}

/** Keep dimension text on one DXF line: backslash, CR and LF are escaped in XDATA. */
/**
 * One XDATA string value as `key=` records of at most 200 characters each (DXF readers cap a 1000
 * string at 255): long tag lists, names or dimension texts would otherwise be cut or rejected.
 * A character that `encodeText` writes as \U+XXXX counts as 7, and an escape pair (`\\`) is never split.
 */
export const xChunks = (key: string, value: string): string[] => pieces(value, 200).map((t) => `${key}=${t}`);
/** The value `xChunks` wrote under `key` (one record, or several in a row), or undefined. */
const xJoined = (tags: string[], key: string): string | undefined => {
  const parts = tags.filter((t) => t.startsWith(`${key}=`));
  return parts.length ? parts.map((t) => t.slice(key.length + 1)).join("") : undefined;
};
/** AutoCAD 2000 files are not UTF-8: anything outside ASCII is written the way AutoCAD does, as \U+XXXX. */
export const encodeText = (t: string) => t.replace(/[^\x00-\x7e]/g, (c) => `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
/** Undo `encodeText` in our extended data. An escaped backslash (`\\`) is left for the value's own decoder. */
export const decodeXText = (t: string) => t.replace(/\\(?:\\|U\+([0-9A-Fa-f]{4}))/g, (m, h?: string) => (h ? String.fromCharCode(parseInt(h, 16)) : m));
/** Cut into strings of at most `max` characters as written, never inside an escape. */
const pieces = (value: string, max: number): string[] => {
  const out: string[] = [];
  let cur = "";
  let n = 0;
  for (const part of value.match(/\\[\s\S]|%+|[\s\S]/g) ?? []) {
    const size = encodeText(part).length;
    if (cur && n + size > max) {
      out.push(cur);
      cur = "";
      n = 0;
    }
    cur += part;
    n += size;
  }
  return [...out, cur];
};
/** On a text that was typed on a sheet, which is not part of what came with the sheet. */
const SHEET_NOTE = "sheetNote=1";
/** The words of a text as an MTEXT has them. Numbered notes that hang say so, in heights of a capital. */
export function mtextWords(e: TextEntity): string {
  let hung = false;
  return textLines(e.text)
    .map((line) => {
      const number = e.wrap && e.hang && e.align === "left" ? NOTE_NUMBER.exec(line)?.[0] : undefined;
      const by = number ? Number(((textWidth(number, 1, e.style) * (e.widthFactor ?? 1)) / CAP).toFixed(3)) : 0;
      const code = number ? `\\pxi-${by},l${by},t${by};` : hung ? "\\pi0,l0,tz;" : "";
      hung = !!number;
      return code + escMtext(line);
    })
    .join("\\P");
}
/** Words for an MTEXT: its own codes start with a backslash, braces group and a caret starts a control character. */
export const escMtext = (t: string) => t.replace(/[\\{}]/g, "\\$&").replace(/\^/g, "^ ").replace(/%%(?=[uok]|\d{3})/gi, "%%%%%%");
export const escText = (t: string) => t.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
const unescText = (t: string) => t.replace(/\\([\\rn])/g, (_m, c: string) => (c === "n" ? "\n" : c === "r" ? "\r" : "\\"));

/** A DIMENSION written by another program, from the standard group codes. */
/** Every point it reads (10, 13-16) is WCS, so an extrusion of -Z never mirrors them. */
function standardDimension(rec: Rec, P: (x: number, y: number, flip?: boolean) => { x: number; y: number }) {
  const has = (code: number) => rec.items.some(([c]) => c === code);
  const type = rec.num(70) & 7;
  // Only radius/diameter can do without 13/14 (they may use 15, else 13); every other kind
  // needs both, or the anonymous block's picture is used instead of a made-up (0, 0).
  if ((!has(13) || !has(14)) && type !== 3 && type !== 4) return null;
  const ang = rec.num(50);
  // Group 1 is MTEXT-coded: \P / \X line breaks, %%c, \U+xxxx, font codes. "<>" (the measurement)
  // passes through; a blank override (" " hides the text) is kept as written.
  const raw = has(1) ? rec.str(1) : undefined;
  const text = raw === undefined ? undefined : raw.trim() ? mtextLines(raw).join("\n") : raw;
  const linePoint = P(rec.num(10), rec.num(20));
  const p1 = P(rec.num(13), rec.num(23));
  const p2 = P(rec.num(14), rec.num(24));
  const common = { refs: [null, null] as (null)[], linePoint, ...(text ? { textOverride: text } : {}) };
  if (type === 1) return { ...common, kind: "dimension" as const, dimType: "aligned" as const, points: [p1, p2] };
  if (type === 0) {
    const a180 = ((ang % 180) + 180) % 180;
    const near = (a: number, b: number) => Math.min(Math.abs(a - b), 180 - Math.abs(a - b)) < 1e-3;
    if (near(a180, 90)) return { ...common, kind: "dimension" as const, dimType: "vertical" as const, points: [p1, p2] };
    if (near(a180, 0)) return { ...common, kind: "dimension" as const, dimType: "horizontal" as const, points: [p1, p2] };
    // A rotated dimension: it is an aligned one only when its rotation follows p1 -> p2; otherwise the block's picture is the truth.
    const along = ((Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI + 360) % 180;
    if (Math.min(Math.abs(along - a180), 180 - Math.abs(along - a180)) < 1e-2) return { ...common, kind: "dimension" as const, dimType: "aligned" as const, points: [p1, p2] };
    return null;
  }
  if (type === 3 || type === 4) {
    if (!has(10) || (!has(15) && !has(13))) return null;
    const q = has(15) ? P(rec.num(15), rec.num(25)) : p1;
    const center = type === 4 ? linePoint : { x: (linePoint.x + q.x) / 2, y: (linePoint.y + q.y) / 2 };
    const edge = q;
    return { ...common, kind: "dimension" as const, dimType: type === 4 ? ("radius" as const) : ("diameter" as const), points: [center, edge], refs: [null, null], ...(type === 4 ? { linePoint: edge } : {}) };
  }
  if (type === 5) {
    if (!has(15)) return null;
    const v = P(rec.num(15), rec.num(25));
    return { kind: "dimension" as const, dimType: "angular" as const, points: [v, p1, v, p2], refs: [null, null, null, null], linePoint, ...(text ? { textOverride: text } : {}) };
  }
  if (type === 2) {
    if (!has(15) || !has(16)) return null;
    // AcDb2LineAngularDimension: 13/14 first line, 15 and 10 second line, 16 the point on the arc.
    const p3 = P(rec.num(15), rec.num(25));
    const p4 = linePoint;
    const arcPt = P(rec.num(16), rec.num(26));
    return { kind: "dimension" as const, dimType: "angular" as const, points: [p1, p2, p3, p4], refs: [null, null, null, null], linePoint: arcPt, ...(text ? { textOverride: text } : {}) };
  }
  return null;
}

// %%u, %%o and %%k switch underline, overline and strikethrough on and off: text here has no such style, so they are dropped.
const PERCENT_CODES: Record<string, string> = { d: "°", p: "±", c: "⌀", "%": "%", u: "", o: "", k: "" };

const unescapeText = (s: string) =>
  s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%(?:([dpcuok%])|(\d{3}))/gi, (_m, c: string | undefined, n: string) => (c ? PERCENT_CODES[c.toLowerCase()] : String.fromCharCode(+n)));

/** The font an MTEXT gives ahead of its words, as \fTimes New Roman|b1|i0|c0|p18; unless it is only for the first few of them. */
function mtextLook(raw: string): TextLook | undefined {
  const m = /^((?:\{|\\[ACHQTWacqtp][^;\\]*;|\\[LlOoKk])*)\\([fF])([^;|\\]*)((?:\|[^;|\\]*)*);/.exec(raw);
  if (!m) return undefined;
  if (m[1].endsWith("{")) {
    let depth = 1;
    for (let i = m[0].length; i < raw.length; i++) {
      if (raw[i] === "\\") i++;
      else if (raw[i] === "{") depth++;
      else if (raw[i] === "}" && !--depth && raw.slice(i + 1).replace(/[{}\s]|\\P/g, "")) return undefined;
    }
  }
  const name = decodeXText(m[3]);
  return m[2] === "F" || /\.(shx|ttf|ttc|otf)$/i.test(name) ? fileLook(name) : familyLook(name, /\|b1/i.test(m[4]), /\|i1/i.test(m[4]));
}

/** Strip MTEXT formatting codes; returns lines. */
function mtextLines(raw: string): string[] {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "{" || ch === "}") continue;
    if (ch === "^" && i + 1 < raw.length) {
      // A control character: ^J is a new line, ^I a tab, and "^ " the caret itself.
      const c = raw[++i];
      out += c === " " ? "^" : c === "J" ? "\n" : c === "I" ? "    " : c === "M" ? "" : `^${c}`;
      continue;
    }
    if (ch !== "\\") {
      // %%d / %%p / %%c / %%% on plain text only: escaped characters are never re-decoded.
      const code = ch === "%" && raw[i + 1] === "%" ? PERCENT_CODES[(raw[i + 2] ?? "").toLowerCase()] : undefined;
      if (code !== undefined) {
        out += code;
        i += 2;
      } else out += ch;
      continue;
    }
    const c = raw[++i];
    if (c === undefined) break;
    if (c === "\\" || c === "{" || c === "}") out += c;
    else if (c === "P" || c === "N" || c === "X") out += "\n";
    else if (c === "~") out += " ";
    else if ("LlOoKk".includes(c)) continue;
    else if (c === "U" && raw[i + 1] === "+" && /^[0-9A-Fa-f]{4}/.test(raw.slice(i + 2, i + 6))) {
      out += String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16));
      i += 5;
    } else if (c === "S") {
      const end = raw.indexOf(";", i);
      const body = raw.slice(i + 1, end < 0 ? raw.length : end);
      out += body.replace(/[\^#]/, "/");
      i = end < 0 ? raw.length : end;
    } else if ("ACHQTWhcaqtw".includes(c)) {
      // A number. Its semicolon is missing in some programs' files; the words after it still count.
      i += /^[-+]?[\d.]*x?;?/i.exec(raw.slice(i + 1, i + 40))![0].length;
    } else if ("Ffp".includes(c)) {
      const end = raw.indexOf(";", i);
      i = end < 0 ? raw.length : end;
    } else out += c;
  }
  return out.split("\n").map((l) => l.replace(/\s+$/, ""));
}

export interface DxfImportResult {
  doc: CadDocument;
  from: DxfOrigins;
  warnings: string[];
  /** Entities read, by DXF type. */
  counts: Record<string, number>;
  /** False when the file does not state its units ($INSUNITS 0 or missing) and the caller gave none: callers may ask the user. */
  unitsDetected: boolean;
  /** The header's $MEASUREMENT (0 imperial, 1 metric), when present. */
  measurement?: number;
}

export interface DxfImportOptions {
  /** Source units to assume when the file says nothing (and the units the document is shown in). */
  units?: UnitSystem;
  /** Drawing scale as model mm per paper mm, given to every imported layer (annotation size). Default 1. */
  scale?: number;
  /** Keep the file in the drawing, so that exporting it writes back everything that wasn't changed. */
  keep?: boolean;
}

export interface SheetPlace {
  mm: number;
  x: number;
  y: number;
}

/** Where in the file things came from: places are counted in pairs from the start. */
export interface DxfOrigins {
  mmPerUnit: number;
  objects: Map<Id, number>;
  /** Names as the file spells them. */
  layers: Map<Id, string>;
  blocks: Map<Id, string>;
  windows: Map<Id, number>;
  /** Millimetres in one unit of the sheet a window is on, and where that sheet's corner lies, in its units. */
  papers: Map<Id, SheetPlace>;
  /** The same for each sheet. */
  places: Map<Id, SheetPlace>;
  layouts: Map<Id, string>;
  groups: Map<Id, number>;
}

/** Millimetres per drawing unit for the header's $INSUNITS codes. */
const INSUNITS_MM: Record<number, number> = {
  1: 25.4,
  2: 304.8,
  3: 1609344,
  4: 1,
  5: 10,
  6: 1000,
  7: 1e6,
  8: 25.4e-6, // microinches
  9: 0.0254, // mils
  10: 914.4,
  11: 1e-7,
  12: 1e-6,
  13: 1e-3,
  14: 100,
  15: 1e4,
  16: 1e5,
};

/** Thrown for a file we cannot read at all (as opposed to one with a few unsupported entities). */
export class DxfFormatError extends Error {}

export function importDxf(text: string, opts: DxfImportOptions = {}): DxfImportResult {
  if (/^\s*AutoCAD Binary DXF/.test(text.slice(0, 64))) {
    throw new DxfFormatError("This is a Binary DXF file, which TemariCad can't read. Re-save or export it from your CAD program as ASCII DXF and open it again.");
  }
  const ps = pairs(text);
  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  const skipped: Record<string, number> = {};

  // Split into sections.
  const sections = new Map<string, Section>();
  for (let i = 0; i < ps.length; i++) {
    if (ps[i][0] === 0 && ps[i][1] === "SECTION" && ps[i + 1]?.[0] === 2) {
      const name = ps[i + 1][1];
      const start = i + 2;
      let j = start;
      while (j < ps.length && !(ps[j][0] === 0 && ps[j][1] === "ENDSEC")) j++;
      sections.set(name, { ps: ps.slice(start, j), start });
      i = j;
    }
  }

  // Every DXF has at least one section. Anything else would read as an empty drawing, and replace the one that is open.
  if (!sections.size) throw new DxfFormatError("This is not a DXF file, or it is damaged: it has no DXF sections. A DWG has to be converted to DXF first.");

  // Units.
  const header = sections.get("HEADER")?.ps ?? [];
  const hv = (name: string) => {
    const i = header.findIndex(([c, v]) => c === 9 && v === name);
    return i >= 0 ? header[i + 1]?.[1] : undefined;
  };
  const insunits = hv("$INSUNITS") !== undefined ? parseInt(hv("$INSUNITS")!, 10) : undefined;
  const measurement = hv("$MEASUREMENT") !== undefined ? parseInt(hv("$MEASUREMENT")!, 10) : undefined;
  const lunits = hv("$LUNITS") !== undefined ? parseInt(hv("$LUNITS")!, 10) : undefined;
  const MM_OF: Record<string, number> = { architectural: 25.4, inches: 25.4, engineering: 304.8, feet: 304.8, mm: 1, cm: 10, m: 1000 };
  let k = 1;
  let units: UnitSystem = opts.units ?? "mm";
  let unitsDetected = true;
  if (insunits && INSUNITS_MM[insunits]) {
    k = INSUNITS_MM[insunits];
    if (!opts.units) {
      if (insunits === 1) units = lunits === 4 ? "architectural" : lunits === 3 ? "engineering" : lunits === 2 ? "inches" : "architectural";
      else if (insunits === 2) units = lunits === 2 || lunits === 1 ? "feet" : "engineering";
      else if (insunits === 5) units = "cm";
      else if (insunits === 6) units = "m";
      else if (insunits === 4) units = "mm";
      else units = k >= 100 ? "m" : "mm";
    }
  } else if (opts.units) {
    k = MM_OF[opts.units] ?? 1;
  } else if (measurement === 0) {
    k = 25.4;
    units = "architectural";
    unitsDetected = false;
    warnings.push("The file doesn't state its units; imperial (inches) assumed from $MEASUREMENT.");
  } else {
    unitsDetected = false;
    warnings.push("The file doesn't state its units; millimetres assumed.");
  }
  /** Which record of the file each thing in the drawing came from. */
  const from: DxfOrigins = { mmPerUnit: k, objects: new Map(), layers: new Map(), blocks: new Map(), windows: new Map(), papers: new Map(), places: new Map(), layouts: new Map(), groups: new Map() };
  const layerScale = opts.scale !== undefined && Number.isFinite(opts.scale) && opts.scale > 0 ? opts.scale : 1;

  // Layers.
  const layers: Layer[] = [];
  const layerByName = new Map<string, Layer>();
  // Display names in use once TABLES is read; a layer first met in ENTITIES/BLOCKS must not reuse a restored name.
  let taken: Set<string> | undefined;
  const ensureLayer = (name: string) => {
    const key = name || "0";
    let l = layerByName.get(key.toUpperCase());
    if (!l) {
      const plain = decodeXText(key);
      let shown = plain;
      if (taken) {
        for (let n = 2; taken.has(shown.toUpperCase()); n++) shown = `${plain} (${n})`;
        taken.add(shown.toUpperCase());
      }
      l = { id: `dxf-layer-${layers.length + 1}`, name: shown, visible: true, locked: false, scale: layerScale };
      layers.push(l);
      from.layers.set(l.id, key);
      layerByName.set(key.toUpperCase(), l);
    }
    return l;
  };
  const tables = sections.get("TABLES");
  const layerByHandle = new Map<string, Layer>();
  let standard: DraftingStandard = "ANSI";
  let dimStyle: DimSettings | undefined;
  let layerPage: string | undefined; // where a file without tabs has the page
  const restoredName = new Set<Layer>();
  for (const rec of records(tables)) {
    if (rec.type !== "LAYER" || rec.temari().includes("role=sheet")) continue; // the layer our sheet windows' frames sit on
    const std = rec.temari().find((t) => t.startsWith("standard="))?.slice(9);
    if (std && Object.hasOwn(STANDARDS, std)) standard = std as DraftingStandard;
    const dims = xJoined(rec.temari(), "dimStyle");
    if (dims) {
      try {
        dimStyle = readDimSettings(JSON.parse(dims));
      } catch {
        /* damaged tag: the standard's look */
      }
    }
    layerPage ??= xJoined(rec.temari(), "page");
    const l = ensureLayer(rec.str(2, "0"));
    if (rec.str(5)) layerByHandle.set(rec.str(5).toUpperCase(), l);
    const c = rec.num(62, 7);
    l.visible = c >= 0;
    const hex = trueColor(rec) ?? aciToHex(c);
    if (hex && hex !== "#000000") l.color = hex;
    const dash = dashOfLinetype(rec.str(6));
    if (dash) l.dash = dash;
    if (rec.num(70) & 1) l.frozen = true;
    if (rec.num(70) & 4) l.locked = true;
    if (rec.items.some(([c]) => c === 370)) {
      const w = rec.num(370);
      if (w > 0) l.lineWeight = penFrom(rec.temari()) ?? w / 100;
    }
    if (rec.items.some(([c]) => c === 290) && rec.num(290) === 0) l.plot = false;
    const sc = rec.temari().find((t) => t.startsWith("scale="));
    if (sc) {
      const v = Number(sc.slice(6));
      if (Number.isFinite(v) && v > 0) l.scale = v;
    }
    const nm = xJoined(rec.temari(), "name");
    if (nm) {
      l.name = unescText(nm);
      restoredName.add(l);
    }
    const col = rec.temari().find((t) => /^color=#[0-9a-fA-F]{6}$/.test(t));
    if (col) l.color = col.slice(6);
  }
  ensureLayer("0");
  // Restored `name=` tags must not collide (case-insensitively) with any other layer: " (2)", " (3)", ... until free.
  const names = new Set(layers.filter((l) => !restoredName.has(l)).map((l) => l.name.toUpperCase()));
  for (const l of layers) {
    if (!restoredName.has(l)) continue;
    const base = l.name;
    for (let n = 2; names.has(l.name.toUpperCase()); n++) l.name = `${base} (${n})`;
    names.add(l.name.toUpperCase());
  }
  taken = names;

  let nid = 0;
  /** Set while what lies on a sheet is read. `k` is then the paper's unit. */
  let paperIds = false;
  let sheetNo = 0;
  const kModel = k;
  let wallSkip = 0;
  const up = (s: string | undefined) => (s ?? "").trim().toUpperCase();
  const id = () => (paperIds ? `dxf-on-sheet-${(sheetNo++).toString(36)}` : `dxf${(nid++).toString(36)}`);
  const P = (x: number, y: number, flip = false) => ({ x: (flip ? -x : x) * k, y: y * k });

  const style = (rec: Rec): Entity["style"] | undefined => {
    const st: NonNullable<Entity["style"]> = {};
    // A 24-bit colour (420) wins over the index (62). ByLayer (256) and ByBlock (0) set nothing, so they inherit.
    const c = rec.num(62, 256);
    const tc = trueColor(rec);
    if (tc) st.color = tc;
    else if (c !== 256 && c !== 0) {
      const hex = aciToHex(c);
      if (hex) st.color = hex;
    }
    const lt = dashOfLinetype(rec.str(6));
    if (lt) st.dash = lt;
    else if (rec.str(6).toUpperCase() === "CONTINUOUS" && layerByName.get(rec.str(8, "0").toUpperCase())?.dash) st.dash = "solid";
    // Lineweight in hundredths of a millimetre; negative values are ByLayer / ByBlock / Default.
    const lw = rec.num(370, -1);
    if (lw > 0) st.penWeight = penFrom(rec.temari()) ?? lw / 100;
    const ending = (v: string): v is LineEnding => v === "arrow" || v === "open" || v === "tick" || v === "dot";
    for (const t of rec.temari()) {
      const start = t.slice(6);
      const end = t.slice(4);
      if (t.startsWith("start=") && ending(start)) st.startEnding = start;
      if (t.startsWith("end=") && ending(end)) st.endEnding = end;
      if (t.startsWith("endSize=") && Number(t.slice(8)) > 0) st.endingSize = Number(t.slice(8));
      if (t === "endSlim=1") st.slimEnding = true;
      if (t.startsWith("fill=") && patternById(t.slice(5))) st.fill = t.slice(5);
      if (t.startsWith("fillScale=")) {
        const v = Number(t.slice(10));
        if (Number.isFinite(v) && v > 0) st.fillScale = v;
      }
      if (/^color=#[0-9a-fA-F]{6}$/.test(t)) st.color = t.slice(6);
      const field = FILL_FIELDS.find((k) => t.startsWith(`${k}=`));
      if (field) {
        const v = t.slice(field.length + 1);
        (st as Record<string, unknown>)[field] = field === "fillMap" ? v.split(",").map(Number) : field === "fillAngle" ? Number(v) : v;
      }
    }
    cleanFill(st as Record<string, unknown>);
    return Object.keys(st).length ? st : undefined;
  };

  /** Dimension variables: the header's, then the DIMSTYLE's, then the dimension's own changes. */
  const headerDims = headerDimVars(hv);
  const dimStyles = new Map<string, DimVars>();
  const blockRecordName = new Map<string, string>();
  for (const r of records(tables)) {
    if (r.type === "DIMSTYLE" && r.str(2)) dimStyles.set(r.str(2).toUpperCase(), styleDimVars(r.items));
    else if (r.type === "BLOCK_RECORD" && r.str(5)) blockRecordName.set(r.str(5).toUpperCase(), r.str(2));
  }
  const dimVarsOf = (rec: Rec): DimVars => new Map([...(dimStyles.get(rec.str(3, "STANDARD").toUpperCase()) ?? headerDims), ...overrideDimVars(rec.items)]);

  /** Letter stretch, left out when it is normal. */
  const stretch = (v: number) => (v > 0 && Math.abs(v - 1) > 1e-6 ? { widthFactor: Math.min(100, Math.max(0.01, v)) } : {});
  /** Width factors of the text styles that are not 1, by upper-case name (MTEXT takes its style's). */
  const styleWidth = new Map<string, number>();
  for (const r of records(tables)) if (r.type === "STYLE" && r.str(2) && r.num(41, 1) > 0) styleWidth.set(r.str(2).toUpperCase(), r.num(41, 1));

  /** Cap for a leader: its arrow block's shape and its length in the file's units. */
  const leaderCap = (block: string | undefined, size: number, scale: number): NonNullable<Entity["style"]> => {
    const kind = arrowKind(block ?? "");
    return { startEnding: kind === "filled" ? "arrow" : kind, ...(kind === "filled" || kind === "open" ? { slimEnding: true as const } : {}), ...(size > 0 ? { endingSize: (size * k) / scale } : {}) };
  };
  /** A colour as multileaders keep it: the kind in the top byte (C0 by layer, C1 by block, C2 24-bit, C3 index). */
  const packedColor = (v: string | undefined): string | undefined => {
    const n = (parseInt(v ?? "", 10) || 0) >>> 0;
    if (n >>> 24 === 0xc2) return `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;
    return n >>> 24 === 0xc3 ? aciToHex(n & 0xff) : undefined;
  };
  const styleByHandle = new Map<string, string>();
  for (const r of records(tables)) if (r.type === "STYLE" && r.str(5)) styleByHandle.set(r.str(5).toUpperCase(), r.str(2));

  /** How the letters of each text style look, by upper-case name, when that isn't the usual way. */
  const styleLooks = new Map<string, TextLook>();
  for (const r of records(tables)) {
    if (r.type !== "STYLE" || !r.str(2)) continue;
    // The font's own name, and its bold and italic flags, are extended data when it isn't one of AutoCAD's own.
    const at = r.items.findIndex(([c, v]) => c === 1001 && v.trim().toUpperCase() === "ACAD");
    const more = at < 0 ? [] : r.items.slice(at + 1);
    const family = more.find(([c]) => c === 1000)?.[1].trim();
    const flags = parseInt(more.find(([c]) => c === 1071)?.[1] ?? "0", 10) || 0;
    const look = family && more[0][0] === 1000 && !/\.shx$/i.test(r.str(3)) ? familyLook(decodeXText(family), !!(flags & 0x2000000), !!(flags & 0x1000000)) : fileLook(decodeXText(r.str(3)));
    const name = r.str(2).toUpperCase();
    if (name === "BOLD" || (/bold|bd[a-z]?\.tt[fc]$/i.test(r.str(3)) && !look.bold)) look.bold = true;
    if (Object.keys(look).length) styleLooks.set(name, look);
  }
  /** The look of a text: its text style's, or what its own codes say ahead of all the words. */
  const lettered = (textStyle: string, e: { style?: Entity["style"] }, codes = "") => {
    const look = mtextLook(codes) ?? styleLooks.get(textStyle.toUpperCase());
    return look && Object.keys(look).length ? { style: { ...e.style, ...look } } : {};
  };

  const textHeight = (rec: Rec) => {
    const h = rec.num(40, 2.5);
    return h > 0 ? h : 2.5;
  };

  /** Convert one entity record (and following VERTEX/SEQEND for POLYLINE). */
  const convert = (rec: Rec, layerId: Id, out: Entity[], blocks: Map<string, BlockRec>, seenBlocks = new Set<string>()) => {
    /** Count a degenerate record as skipped rather than imported. */
    const degenerate = () => {
      counts[rec.type]--;
      if (!counts[rec.type]) delete counts[rec.type];
      skipped[rec.type] = (skipped[rec.type] ?? 0) + 1;
    };
    if (wallSkip > 0) {
      wallSkip--;
      return;
    }
    // DXF text heights are model size; a text entity stores paper mm that its layer's scale multiplies.
    const layerTextScale = (lid: string) => layers.find((l) => l.id === lid)?.scale || 1;
    // A custom opening block is placed like an INSERT: its text takes the wall's layer scale unless tagged.
    const openingBlock = (name: string, ow?: unknown) => {
      if (!insertScale.has(name.toUpperCase())) insertScale.set(name.toUpperCase(), blockTextScale ?? layerTextScale(layerId));
      if (typeof ow === "number" && Number.isFinite(ow) && ow > 0 && !openingWidths.has(name.toUpperCase())) openingWidths.set(name.toUpperCase(), ow * k);
      return blockId(name);
    };
    if (rec.type === "POINT" && rec.temari().includes("role=wall")) {
      const tags = rec.temari();
      const n = Number(tags.find((t) => t.startsWith("n="))?.slice(2));
      const json = tags.filter((t) => t.startsWith("wall=")).map((t) => t.slice(5)).join("");
      try {
        const w = JSON.parse(json) as { a: number[]; b: number[]; t: number; j: string; o: { at: number; w: number; s?: string; ow?: number; h: number; f: number; m?: unknown; ht?: unknown; sl?: unknown; ty?: unknown; ro?: unknown; hw?: unknown; re?: unknown }[]; st?: unknown; as?: { name: string; layers: unknown[] } };
        const pt = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x));
        const fin = (v: unknown) => typeof v === "number" && Number.isFinite(v);
        const openings = Array.isArray(w.o) ? w.o : [];
        const openingsOk = openings.every((o) => !!o && typeof o === "object" && fin(o.at) && fin(o.w) && o.w > 0);
        const asOk =
          w.as === undefined ||
          (!!w.as && typeof w.as.name === "string" && Array.isArray(w.as.layers) && w.as.layers.length > 0 && (w.as.layers as unknown[]).every((l) => {
            const q = l as { name?: unknown; thickness?: unknown; fill?: unknown } | null;
            return !!q && typeof q === "object" && typeof q.name === "string" && fin(q.thickness) && (q.thickness as number) > 0 && (q.fill === undefined || (typeof q.fill === "string" && !!patternById(q.fill)));
          }));
        if (!rec.flip && Number.isInteger(n) && n >= 0 && pt(w.a) && pt(w.b) && fin(w.t) && w.t > 0 && Array.isArray(w.o) && openingsOk && ["center", "left", "right"].includes(w.j)) {
          wallSkip = n;
          out.push({
            id: id(),
            layerId,
            kind: "wall",
            a: P(w.a[0], w.a[1]),
            b: P(w.b[0], w.b[1]),
            thickness: w.t * k,
            justify: w.j as "center" | "left" | "right",
            ...(w.o.length ? { openings: w.o.map((o) => ({ id: `op${(nid++).toString(36)}`, at: o.at * k, width: o.w * k, ...(typeof o.s === "string" && o.s.startsWith("builtin:") && BUILTIN_SYMBOLS.some((b) => b.id === o.s) ? { symbolId: o.s } : typeof o.s === "string" && blocks.has(o.s.toUpperCase()) ? { symbolId: openingBlock(o.s, o.ow) } : {}), ...(o.h ? { hingeFlip: true } : {}), ...(o.f ? { swingFlip: true } : {}), ...scheduleFields({ mark: o.m, height: fin(o.ht) ? (o.ht as number) * k : undefined, sill: fin(o.sl) ? (o.sl as number) * k : undefined, type: o.ty, roughOpening: o.ro, hardware: o.hw, remarks: o.re }) })) } : {}),
            ...(wallStyle(w.st) ? { style: wallStyle(w.st) } : {}),
            ...(w.as && asOk ? { assembly: { ...w.as, layers: (w.as.layers as { thickness: number }[]).map((l) => ({ ...l, thickness: l.thickness * k })) } as unknown as WallEntity["assembly"] } : {}),
          });
          counts.WALL = (counts.WALL ?? 0) + 1;
          return;
        }
      } catch {
        /* a damaged marker: fall back to the plain geometry that follows it */
      }
      return;
    }
    // Inside a block, text renders at the placing INSERT's layer scale: a `textScale=` tag (TemariCad export) wins, then that scale.
    const textScale = (lid: string) => {
      const tag = rec.temari().find((t) => t.startsWith("textScale="));
      const v = tag ? Number(tag.slice(10)) : NaN;
      if (Number.isFinite(v) && v > 0) return v;
      return blockTextScale ?? layerTextScale(lid);
    };
    if (rec.type === "TEXT" && rec.temari().includes("role=room")) {
      const tags = rec.temari();
      try {
        const r = JSON.parse(tags.filter((t) => t.startsWith("room=")).map((t) => t.slice(5)).join("")) as { nm: string; sd: number[]; sa: number; ar?: number; nu?: unknown; fi?: unknown; tx: string };
        const finish = readFinish(r.fi);
        const n = Number(tags.find((t) => t.startsWith("n="))?.slice(2));
        if (typeof r.nm === "string" && Array.isArray(r.sd) && r.sd.length === 2 && r.sd.every((x) => typeof x === "number" && Number.isFinite(x)) && (r.ar === undefined || (typeof r.ar === "number" && Number.isFinite(r.ar))) && typeof r.tx === "string" && Number.isInteger(n) && n >= 1) {
          const h72 = rec.num(72);
          const f = rec.flip;
          const anchor = textUsesAlignPt(rec) ? P(rec.num(11), rec.num(21), f) : P(rec.num(10), rec.num(20), f);
          wallSkip = n - 1;
          counts.TEXT = (counts.TEXT ?? 0) + 1;
          out.push({
            id: id(),
            layerId,
            ...(style(rec) ? { style: style(rec) } : {}),
            kind: "text",
            position: anchor,
            text: r.tx,
            height: (textHeight(rec) * k) / 0.72 / textScale(layerId),
            rotation: f ? normAngle(Math.PI - (rec.num(50) * Math.PI) / 180) : (rec.num(50) * Math.PI) / 180,
            align: h72 === 1 || h72 === 4 ? "center" : h72 === 2 ? "right" : "left",
            room: { name: r.nm, seed: P(r.sd[0], r.sd[1], f), ...(r.sa ? {} : { showArea: false }), ...(typeof r.ar === "number" ? { area: r.ar } : {}), ...(typeof r.nu === "string" && r.nu ? { number: r.nu } : {}), ...(finish ? { finish } : {}) },
          });
          return;
        }
      } catch {
        /* damaged tag: fall through to plain text */
      }
    }
    /** Pixels of a picture, up from its lower left corner, as a place in the drawing. */
    const imagePoint = (r: Rec, p: Pt) => P(r.num(10) + p.x * r.num(11) + p.y * r.num(12), r.num(20) + p.x * r.num(21) + p.y * r.num(22));
    const boxed = rec.type === "LWPOLYLINE" ? xJoined(rec.temari(), "picture") : undefined;
    if (boxed) {
      // The stand-in for something that couldn't be shown.
      const [xs, ys] = [rec.all(10), rec.all(20)];
      const [picture, points] = [readPlaced(parsed(unescText(boxed))), xs.map((x, i) => P(x, ys[i] ?? 0))];
      if (picture && points.length === 4) {
        out.push({ id: id(), layerId, ...(style(rec) ? { style: style(rec) } : {}), kind: "polygon", points, picture, locked: true });
        return;
      }
    }
    if (rec.temari().includes("role=ending") || rec.temari().includes("role=frame")) return;
    /** A hole belongs to the closed polyline just before it. */
    const hole = (pts: Pt[], bulges: number[] = []) => {
      const prev = out[out.length - 1];
      if (pts.length < 3 || prev?.kind !== "polyline" || !prev.closed) return degenerate();
      out[out.length - 1] = { ...prev, holes: [...(prev.holes ?? []), pts], ...(prev.holeBulges || bulges.some((b) => b) ? { holeBulges: [...(prev.holeBulges ?? (prev.holes ?? []).map(() => [])), bulges.some((b) => b) ? bulges : []] } : {}) };
      counts[rec.type]--;
      if (!counts[rec.type]) delete counts[rec.type];
    };
    const base = { id: id(), layerId, ...(style(rec) ? { style: style(rec) } : {}) };
    const f = rec.flip;
    counts[rec.type] = (counts[rec.type] ?? 0) + 1;
    switch (rec.type) {
      case "LINE":
        out.push({ ...base, kind: "line", a: P(rec.num(10), rec.num(20)), b: P(rec.num(11), rec.num(21)) });
        return;
      case "CIRCLE":
        {
          const r = rec.num(40) * k;
          if (!(r > 0)) return degenerate();
          if (rec.temari().includes("role=hole")) {
            const ring = circleRing(P(rec.num(10), rec.num(20), f), r, 0, true);
            return hole(ring.points, ring.bulges);
          }
          out.push({ ...base, kind: "circle", center: P(rec.num(10), rec.num(20), f), r });
        }
        return;
      case "ARC": {
        const r = rec.num(40) * k;
        if (!(r > 0)) return degenerate();
        let s = (rec.num(50) * Math.PI) / 180;
        let e = (rec.num(51) * Math.PI) / 180;
        // In a mirrored OCS, angles reflect and the arc runs the other way.
        if (f) [s, e] = [Math.PI - e, Math.PI - s];
        out.push({ ...base, kind: "arc", center: P(rec.num(10), rec.num(20), f), r, start: normAngle(s), end: normAngle(e) });
        return;
      }
      case "LWPOLYLINE": {
        const pts: { x: number; y: number }[] = [];
        const bulges: number[] = [];
        let cur = -1;
        for (const [c, v] of rec.items) {
          if (c === 10) {
            pts.push({ x: parseFloat(v), y: 0 });
            bulges.push(0);
            cur = pts.length - 1;
          } else if (c === 20 && cur >= 0) pts[cur].y = parseFloat(v);
          else if (c === 42 && cur >= 0) bulges[cur] = parseFloat(v);
        }
        const closed = (rec.num(70) & 1) === 1;
        if (pts.length < 2 || pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return degenerate();
        for (let i = 0; i < bulges.length; i++) if (!Number.isFinite(bulges[i])) bulges[i] = 0;
        if (rec.temari().includes("role=hole")) return hole(pts.map((p) => P(p.x, p.y, f)), bulges.map((b) => (f ? -b : b)));
        out.push({
          ...base,
          kind: "polyline",
          points: pts.map((p) => P(p.x, p.y, f)),
          closed,
          ...(bulges.some((b) => b) ? { bulges: bulges.map((b) => (f ? -b : b)) } : {}),
        });
        return;
      }
      case "POLYLINE": {
        // 3D polygon meshes (16) and polyface meshes (64) are not 2D drawing geometry: skip them, and say so.
        if (rec.num(70) & (16 | 64)) {
          counts.POLYLINE--;
          if (!counts.POLYLINE) delete counts.POLYLINE;
          skipped["3D mesh"] = (skipped["3D mesh"] ?? 0) + 1;
          return;
        }
        const v = rec.vertices ?? [];
        const closed = (rec.num(70) & 1) === 1;
        if (v.length < 2) return degenerate();
        // A 3D polyline (flag 8) stores WCS vertices; only a 2D one lives in the OCS.
        const pf = f && !(rec.num(70) & 8);
        const pts = v.map((r) => P(r.num(10), r.num(20), pf));
        const bulges = v.map((r) => (pf ? -1 : 1) * r.num(42));
        if (rec.temari().includes("role=hole")) return hole(pts, bulges);
        out.push({ ...base, kind: "polyline", points: pts, closed, ...(bulges.some((b) => b) ? { bulges } : {}) });
        return;
      }
      case "ELLIPSE": {
        // Centre and major axis are WCS. A -Z extrusion only turns the minor axis the other way, which reverses the sweep.
        const c = P(rec.num(10), rec.num(20));
        const mx = rec.num(11) * k;
        const my = rec.num(21) * k;
        const ratio = rec.num(40, 1);
        let s = rec.num(41, 0);
        let e = rec.num(42, TAU);
        if (f) [s, e] = [-e, -s];
        const rx = Math.hypot(mx, my);
        if (!(rx > 0 && ratio > 0)) return degenerate();
        const full = Math.abs(e - s - TAU * Math.round((e - s) / TAU)) < 1e-6; // files round 2π
        out.push({ ...base, kind: "ellipse", center: c, rx, ry: rx * ratio, rotation: Math.atan2(my, mx), ...(full ? {} : { start: normAngle(s), end: normAngle(e) }) });
        return;
      }
      case "SPLINE": {
        const flags = rec.num(70);
        const closed = (flags & 1) === 1;
        const xs = rec.all(10);
        const ys = rec.all(20);
        const fx = rec.all(11);
        const fy = rec.all(21);
        const ctrl = xs.map((x, i) => ({ x, y: ys[i] ?? 0 })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
        if (ctrl.length >= 2) {
          const pts = ctrl.map((p) => P(p.x, p.y));
          const weights = rec.all(41);
          const knots = rec.all(40);
          const rawDegree = rec.num(71, 3);
          out.push({
            ...base,
            kind: "spline",
            mode: "bspline",
            points: pts,
            closed: closed && pts.length >= 3,
            degree: Number.isInteger(rawDegree) && rawDegree >= 1 ? rawDegree : 3,
            ...(knots.length > 0 && knots.every(Number.isFinite) ? { knots } : {}),
            ...(weights.length === pts.length && weights.every((w) => Number.isFinite(w) && w > 0) ? { weights } : {}),
          });
          return;
        }
        const fit = fx.map((x, i) => ({ x, y: fy[i] ?? 0 })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
        if (fit.length >= 2) out.push({ ...base, kind: "spline", mode: "interpolated", points: fit.map((p) => P(p.x, p.y)), closed: closed && fit.length >= 3 });
        else return degenerate();
        return;
      }
      case "XLINE":
      case "RAY": {
        const d = { x: rec.num(11), y: rec.num(21) };
        if (!(Math.hypot(d.x, d.y) > 0)) return degenerate();
        out.push({ ...base, kind: "guide", point: P(rec.num(10), rec.num(20)), dir: d });
        return;
      }
      case "TEXT": {
        const content = unescapeText(rec.str(1));
        if (!content.trim()) return degenerate();
        const h72 = rec.num(72);
        const anchor = textUsesAlignPt(rec) ? P(rec.num(11), rec.num(21), f) : P(rec.num(10), rec.num(20), f);
        const align = h72 === 1 || h72 === 4 ? "center" : h72 === 2 ? "right" : "left";
        out.push({ ...base, kind: "text", position: anchor, text: content, height: (textHeight(rec) * k) / 0.72 / textScale(layerId), rotation: f ? normAngle(Math.PI - (rec.num(50) * Math.PI) / 180) : (rec.num(50) * Math.PI) / 180, align, ...stretch(rec.num(41, 1)), ...lettered(rec.str(7, "STANDARD"), base) });
        return;
      }
      case "MTEXT": {
        const raw = rec.items.filter(([c]) => c === 3).map(([, v]) => v).join("") + rec.str(1);
        const h = (textHeight(rec) * k) / 0.72;
        // A \W code ahead of all the words sets the stretch for the whole text; otherwise the text style does.
        const lead = /^(?:\{|\\[ACFHQTfhcaqtp][^;\\]*;|\\[LlOoKk])*\\W([\d.]+)x?;/.exec(raw)?.[1];
        const wide = stretch(lead ? parseFloat(lead) : (styleWidth.get(rec.str(7, "STANDARD").toUpperCase()) ?? 1));
        // Group 41 is the width of the paragraph: lines longer than that wrap.
        const letters = lettered(rec.str(7, "STANDARD"), base, raw);
        const lines = mtextLines(raw);
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
        while (lines.length && !lines[0].trim()) lines.shift();
        if (!lines.length) return degenerate();
        // A zero-length direction vector (11/21) has no angle: fall back to the group 50 rotation.
        const dx = rec.num(11);
        const dy = rec.num(21);
        const hasDir = rec.items.some(([c]) => c === 11) && Math.hypot(dx, dy) > 1e-12;
        const rot = hasDir
          ? Math.atan2(dy, dx)
          : f
            ? normAngle(Math.PI - (rec.num(50) * Math.PI) / 180)
            : (rec.num(50) * Math.PI) / 180;
        const att = rec.num(71, 1);
        const align = [2, 5, 8].includes(att) ? "center" : [3, 6, 9].includes(att) ? "right" : "left";
        const p0 = P(rec.num(10), rec.num(20));
        // First baseline sits about one cap height below a top-attached insertion point.
        // Without numbered notes there is nothing to hang yet; notes that get their numbers here will.
        const hang = /\\p[^;\\]*i-/.test(raw) || !lines.some((l) => NOTE_NUMBER.test(l));
        const wrap = rec.num(41) * k > 0 ? { wrap: (rec.num(41) * k) / textScale(layerId), ...(hang ? { hang: true as const } : {}) } : {};
        const words = { text: lines.join("\n"), height: h / textScale(layerId), align: align as TextEntity["align"], ...wide, ...wrap, ...letters };
        const step = LINE_HEIGHT * h * (textLines(shownText(words)).length - 1);
        const top = att <= 3 ? 0.72 * h : att <= 6 ? (0.72 * h - step) / 2 : -step;
        out.push({ ...base, kind: "text", position: { x: p0.x + Math.sin(rot) * top, y: p0.y - Math.cos(rot) * top }, rotation: rot, ...words });
        return;
      }
      case "WIPEOUT": {
        const ring = imageClip(rec, 1, 1).map((p) => imagePoint(rec, p));
        if (ring.length < 3 || !ring.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return degenerate();
        out.push({ ...base, kind: "polygon", points: ring, mask: wipeoutFrames ? { frame: true } : {} });
        return;
      }
      case "IMAGE": {
        const def = pictureDefs.get(up(rec.str(340)));
        const [w, h] = [rec.num(13) || def?.w || 0, rec.num(23) || def?.h || 0];
        const points = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => imagePoint(rec, { x, y }));
        if (!def || !(w > 0 && h > 0) || !points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return degenerate();
        const ring = rec.num(280) === 1 && rec.num(70, 7) & 4 ? imageClip(rec, w, h).map((p) => ({ x: p.x / w, y: p.y / h })) : [];
        const whole = ring.length === 4 && ring.every((p) => near(p.x * (1 - p.x), 0) && near(p.y * (1 - p.y), 0)) && rec.num(290) !== 1;
        const fade = Math.min(100, Math.max(0, rec.num(283))) / 100;
        const picture: Picture = { file: def.file, w, h, ...(ring.length >= 3 && !whole ? { clip: ring, ...(rec.num(290) === 1 ? { outside: true as const } : {}) } : {}), ...(fade ? { fade } : {}), ...(pictureFrames ? { frame: true } : {}), ...(rec.num(70, 7) & 1 ? {} : { off: true as const }) };
        out.push({ ...base, kind: "polygon", points, picture });
        return;
      }
      case "OLE2FRAME": {
        const [a, b] = [P(rec.num(10), rec.num(20)), P(rec.num(11), rec.num(21))];
        const [w, h] = [Math.abs(b.x - a.x), Math.abs(b.y - a.y)];
        if (!(w > 0 && h > 0)) return degenerate();
        // Its place is also in its own data, which we don't change, so it stays where it is.
        out.push({ ...base, kind: "polygon", points: boxOf([a, b]), picture: { file: "", w, h, note: "Embedded object" }, locked: true });
        return;
      }
      case "PDFUNDERLAY":
      case "DWFUNDERLAY":
      case "DGNUNDERLAY": {
        // How big it is only its file says, unless it is cut to a part.
        const file = pictureDefs.get(up(rec.str(340)))?.file ?? "";
        const ys = rec.all(21);
        const cut = rec.all(11).map((x, i) => ({ x: x * rec.num(41, 1), y: (ys[i] ?? 0) * rec.num(42, 1) }));
        const box = cut.length >= 2 ? boxOf(cut) : [];
        const [w, h] = box.length ? [box[1].x - box[0].x, box[3].y - box[0].y] : [0, 0];
        const kind = rec.type.slice(0, 3);
        if (!(w > 0 && h > 0)) {
          warnings.push(`${kind} underlay${file ? ` "${baseName(file)}"` : ""} isn't shown.`);
          counts[rec.type]--;
          if (!counts[rec.type]) delete counts[rec.type];
          return;
        }
        const [c, s] = [Math.cos((rec.num(50) * Math.PI) / 180), Math.sin((rec.num(50) * Math.PI) / 180)];
        out.push({ ...base, kind: "polygon", points: box.map((p) => P(rec.num(10) + p.x * c - p.y * s, rec.num(20) + p.x * s + p.y * c)), picture: { file, w, h, note: `${kind} underlay` }, locked: true });
        return;
      }
      case "ACAD_TABLE": {
        // The program that made the table keeps its picture in a block.
        const name = rec.str(2);
        if (!blocks.has(name.toUpperCase())) return degenerate();
        if (!insertScale.has(name.toUpperCase())) insertScale.set(name.toUpperCase(), blockTextScale ?? layerTextScale(layerId));
        const s = k / kModel;
        out.push({ ...base, kind: "symbol", symbolId: blockId(name), position: P(rec.num(10), rec.num(20)), rotation: Math.atan2(rec.num(21), rec.num(11, 1)), scaleX: s, scaleY: s });
        return;
      }
      case "POINT":
      case "ATTDEF": {
        // Point markers and attribute templates carry no drawing geometry: left out on purpose, without a warning.
        counts[rec.type]--;
        if (!counts[rec.type]) delete counts[rec.type];
        return;
      }
      case "LEADER": {
        const xs = rec.all(10);
        const ys = rec.all(20);
        const pts = xs.map((x, i) => P(x, ys[i] ?? 0)).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
        if (pts.length < 2) return degenerate();
        const arrow = rec.num(71, 1) !== 0; // files leave it out when it is 1
        const vars = rec.str(3) || rec.items.some(([c]) => c === 1001) ? dimVarsOf(rec) : undefined;
        const value = (code: number) => parseFloat(vars?.get(code) ?? "") || 0;
        const cap = arrow ? leaderCap(blockRecordName.get(up(vars?.get(341))), value(41) * (value(40) || 1), textScale(layerId)) : {};
        const style = { ...base.style, ...cap };
        if (rec.num(72) === 1 && pts.length > 2) out.push({ ...base, kind: "spline", points: pts, mode: "interpolated", closed: false, style });
        else out.push({ ...base, kind: "polyline", points: pts, closed: false, style });
        return;
      }
      case "MULTILEADER": {
        // The words (or a block), then for each side they are led from: where the line ends, the short level piece to them, and the lines.
        const from = rec.items.findIndex(([c, v]) => c === 300 && v.startsWith("CONTEXT_DATA"));
        const to = rec.items.findIndex(([c], i) => i > from && c === 301);
        if (from < 0 || to < 0) return degenerate();
        const inner = rec.items.slice(from + 1, to);
        const outer = new Rec(rec.type, [...rec.items.slice(0, from), ...rec.items.slice(to + 1)]);
        const first = inner.findIndex(([c]) => c === 302);
        const body = new Rec("", first < 0 ? inner : inner.slice(0, first));
        const before = out.length;
        const line = packedColor(outer.str(91));
        const pen = outer.num(171, -1);
        const cap = leaderCap(blockRecordName.get(up(outer.str(342))), body.num(140), textScale(layerId));
        const lineStyle = { ...base.style, ...(line ? { color: line } : {}), ...(pen > 0 ? { penWeight: pen / 100 } : {}), ...cap };
        for (let i = first; i >= 0 && i < inner.length; i++) {
          if (inner[i][0] !== 302) continue;
          let end = i + 1;
          while (end < inner.length && inner[end][0] !== 303) end++;
          const side = inner.slice(i + 1, end);
          const own = new Rec("", side);
          const last = { x: own.num(10), y: own.num(20) };
          const long = Math.hypot(own.num(11), own.num(21));
          const reach = outer.num(291, 1) && long > 0 ? own.num(40) / long : 0;
          const tail = own.num(290, 1) ? [last, { x: last.x + own.num(11) * reach, y: last.y + own.num(21) * reach }] : [];
          for (let j = 0; j < side.length; j++) {
            if (side[j][0] !== 304) continue;
            const pts: Pt[] = [];
            for (j++; j < side.length && side[j][0] !== 305; j++) if (side[j][0] === 10 && side[j + 1]?.[0] === 20) pts.push({ x: parseFloat(side[j][1]), y: parseFloat(side[j + 1][1]) });
            const way = [...pts, ...tail].filter((q, n, all) => Number.isFinite(q.x) && Number.isFinite(q.y) && (!n || Math.hypot(q.x - all[n - 1].x, q.y - all[n - 1].y) > 1e-9));
            if (!pts.length || way.length < 2 || outer.num(170, 1) === 0) continue; // 170: 0 is no line at all
            const points = way.map((q) => P(q.x, q.y));
            const curved = outer.num(170, 1) === 2 && points.length > 2;
            out.push(curved ? { id: id(), layerId, kind: "spline", points, mode: "interpolated", closed: false, style: lineStyle } : { id: id(), layerId, kind: "polyline", points, closed: false, style: lineStyle });
          }
          i = end;
        }
        const inside = (r: Rec) => {
          counts[r.type] = counts[r.type] ?? 0;
          const had = counts[r.type];
          convert(r, layerId, out, blocks, seenBlocks);
          counts[r.type] = had;
          if (!had) delete counts[r.type];
        };
        const shared = rec.items.slice(0, from).filter(([c]) => c === 6 || c === 8);
        if (body.num(290) && body.str(304).trim()) {
          const ink = packedColor(body.str(90));
          const turn = Math.atan2(body.num(23), body.num(13, 1)) + body.num(42);
          inside(new Rec("MTEXT", [
            ...shared,
            ...(ink ? [[420, String(parseInt(ink.slice(1), 16))] as Pair] : rec.items.slice(0, from).filter(([c]) => c === 62 || c === 420)),
            [10, body.str(12, "0")], [20, body.str(22, "0")], [40, body.str(41, "0")], [41, body.str(43, "0")], [50, String((turn * 180) / Math.PI)],
            [71, String(Math.min(3, Math.max(1, body.num(171, 1))))], [1, body.str(304)], [7, styleByHandle.get(up(body.str(340))) ?? "STANDARD"],
          ]));
        }
        const name = body.num(296) ? blockRecordName.get(up(body.str(341))) : undefined;
        if (name && blocks.has(name.toUpperCase())) {
          const [sx, sy, turn] = [body.num(16, 1), body.num(26, 1), (body.num(46) * 180) / Math.PI];
          const insert = new Rec("INSERT", [...shared, [2, name], [10, body.str(15, "0")], [20, body.str(25, "0")], [41, String(sx)], [42, String(sy)], [50, String(turn)]]);
          // The words for the block's attributes: by the handle of each attribute's definition.
          insert.attribs = [];
          const blk = blocks.get(name.toUpperCase())!;
          const [cos, sin] = [Math.cos(body.num(46)), Math.sin(body.num(46))];
          const place = (x: number, y: number) => {
            const [dx, dy] = [(x - blk.base.x) * sx, (y - blk.base.y) * sy];
            return { x: body.num(15) + dx * cos - dy * sin, y: body.num(25) + dx * sin + dy * cos };
          };
          outer.items.forEach(([c, v], i) => {
            const def = c === 330 ? blk.recs.find((r) => r.type === "ATTDEF" && up(r.str(5)) === up(v)) : undefined;
            const words = def && outer.items.slice(i + 1, i + 4).find(([x]) => x === 302)?.[1];
            if (!def || words === undefined) return;
            const at = [place(def.num(10), def.num(20)), place(def.num(11), def.num(21))];
            const items = def.items.filter(([x]) => ![1, 10, 20, 11, 21, 40, 50, 5, 70, 1001].includes(x));
            insert.attribs!.push(new Rec("ATTRIB", [...items, [1, words], [10, String(at[0].x)], [20, String(at[0].y)], ...(textUsesAlignPt(def) ? ([[11, String(at[1].x)], [21, String(at[1].y)]] as Pair[]) : []), [40, String(def.num(40) * Math.abs(sy))], [50, String(def.num(50) + turn)]]));
          });
          inside(insert);
        }
        if (out.length === before) degenerate();
        return;
      }
      case "MLEADER": {
        // Basic ASCII MLEADER: each LEADER_LINE{ ... } block is a polyline from the landing towards the arrow; the text is its own entity.
        const it = rec.items;
        let nLines = 0;
        for (let i = 0; i < it.length; i++) {
          if (it[i][0] !== 304 || it[i][1] !== "LEADER_LINE{") continue;
          const pts: { x: number; y: number }[] = [];
          for (i++; i < it.length && !(it[i][0] === 305 && it[i][1] === "}"); i++) {
            if (it[i][0] === 10 && it[i + 1]?.[0] === 20) pts.push(P(parseFloat(it[i][1]), parseFloat(it[i + 1][1])));
          }
          if (pts.length >= 2 && pts.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))) {
            // Vertices run from the content towards the arrow tip.
            out.push({ id: nLines ? id() : base.id, layerId, kind: "polyline", points: pts.slice().reverse(), closed: false, style: { ...base.style, startEnding: "arrow" } });
            nLines++;
          }
        }
        const label = it.find(([c, v]) => c === 304 && v !== "LEADER_LINE{" && !/^(CONTEXT_DATA|LEADER)\{?$/.test(v) && !v.endsWith("{") && v !== "}")?.[1];
        const text = label ? mtextLines(label).join("\n") : "";
        if (text.trim() && it.some(([c]) => c === 12)) {
          const rawTh = rec.num(140, rec.num(40, 2.5));
          const th = rawTh > 0 ? rawTh : 2.5;
          out.push({ id: id(), layerId, kind: "text", position: P(rec.num(12), rec.num(22)), text, height: (th * k) / 0.72 / textScale(layerId), rotation: 0, align: "left", ...(base.style ? { style: base.style } : {}), ...lettered(styleByHandle.get(up(rec.str(343))) ?? "STANDARD", base, label) });
          nLines++;
        }
        if (!nLines) return degenerate();
        return;
      }
      case "TRACE":
      case "3DFACE": {
        const q = [10, 11, 12, 13].map((c) => P(rec.num(c), rec.num(c + 10), rec.type === "TRACE" && f));
        // TRACE (like SOLID) lists its corners 1-2-4-3; a 3DFACE goes round 1-2-3-4, and repeats corner 3 as 4 for a triangle.
        let ring = rec.type === "TRACE" ? [q[0], q[1], q[3], q[2]] : [q[0], q[1], q[2], q[3]];
        ring = ring.filter((pt, i, a) => i === 0 || pt.x !== a[i - 1].x || pt.y !== a[i - 1].y);
        if (ring.length > 1 && ring[0].x === ring[ring.length - 1].x && ring[0].y === ring[ring.length - 1].y) ring.pop();
        if (ring.length < 3) return degenerate();
        if (rec.type === "TRACE") out.push({ ...base, kind: "polygon", points: ring, style: { ...base.style, fill: "solid" } });
        else out.push({ ...base, kind: "polyline", points: ring, closed: true });
        return;
      }
      case "SOLID": {
        const p = [10, 11, 12, 13].map((c) => P(rec.num(c), rec.num(c + 10), f));
        // SOLID corner order is 1-2-4-3.
        const poly = [p[0], p[1], p[3], p[2]].filter((q, i, a) => i === 0 || q.x !== a[i - 1].x || q.y !== a[i - 1].y);
        if (poly.length > 1 && poly[0].x === poly[poly.length - 1].x && poly[0].y === poly[poly.length - 1].y) poly.pop();
        if (poly.length < 3) return degenerate();
        out.push({ ...base, kind: "polygon", points: poly, style: { ...base.style, fill: "solid" } });
        return;
      }
      case "INSERT": {
        const name = rec.str(2);
        if (!insertScale.has(name.toUpperCase())) insertScale.set(name.toUpperCase(), blockTextScale ?? layerTextScale(layerId));
        if (!blocks.has(name.toUpperCase())) {
          warnings.push(`Block "${name}" is missing; one insert skipped.`);
          counts[rec.type]--;
          if (!counts[rec.type]) delete counts[rec.type];
          return;
        }
        // A block is read in the model's units; a sheet may have others.
        let sx = rec.num(41, 1) * (k / kModel);
        const sy = rec.num(42, 1) * (k / kModel);
        if (sx === 0 || sy === 0) return degenerate();
        const rot0 = (rec.num(50) * Math.PI) / 180;
        let rot = rot0;
        if (f) {
          sx = -sx;
          rot = normAngle(-rot);
        }
        // MINSERT: a cols x rows array, spaced along the (rotated) insertion axes; spacing is not scaled.
        const cols = Math.max(1, Math.min(10000, Math.round(rec.num(70, 1)) || 1));
        const rows = Math.max(1, Math.min(10000, Math.round(rec.num(71, 1)) || 1));
        const cs = rec.num(44);
        const rs = rec.num(45);
        const x0 = rec.num(10);
        const y0 = rec.num(20);
        const cr = Math.cos(rot0);
        const sr = Math.sin(rot0);
        const MAX_MINSERT = 10000;
        if (cols * rows > MAX_MINSERT) warnings.push(`Block "${name}" is inserted as a ${cols} x ${rows} array; only the first ${MAX_MINSERT} copies were imported.`);
        let made = 0;
        for (let r = 0; r < rows && made < MAX_MINSERT; r++) {
          for (let c = 0; c < cols && made < MAX_MINSERT; c++) {
            made++;
            const ox = c * cs;
            const oy = r * rs;
            out.push({ ...base, id: r || c ? id() : base.id, kind: "symbol", symbolId: blockId(name), position: P(x0 + ox * cr - oy * sr, y0 + ox * sr + oy * cr, f), rotation: rot, scaleX: sx, scaleY: sy });
          }
        }
        // Attributes ride on the insert as separate text, visible ones only.
        for (const att of rec.attribs ?? []) {
          if (att.num(70) & 1) continue;
          if (!att.str(1).trim()) continue;
          const before = out.length;
          // The insert's own wallSkip counts records of this list; an attribute must not eat from it.
          const savedSkip = wallSkip;
          wallSkip = 0;
          try {
            convert(attributeText(att), (att.str(8, "0") === "0" ? layerId : ensureLayer(att.str(8)).id), out, blocks, seenBlocks);
          } finally {
            wallSkip = savedSkip;
          }
          if (out.length > before) {
            if (att.at >= 0) attributeAt.set(out[before].id, att.at);
            counts.TEXT--;
            if (!counts.TEXT) delete counts.TEXT;
            counts.ATTRIB = (counts.ATTRIB ?? 0) + 1;
          }
        }
        return;
      }
      case "HATCH": {
        const tags = rec.temari();
        if (tags.includes("role=mask")) {
          const [ring] = hatchBoundary(rec);
          if (!ring) return degenerate();
          const { color: _c, ...st } = base.style ?? {};
          out.push({ ...base, style: Object.keys(st).length ? st : undefined, kind: "polygon", points: ring.map((q) => P(q.x, q.y, f)), mask: tags.includes("frame=1") ? { frame: true } : {} });
          return;
        }
        const pattern = rec.str(2, "SOLID");
        const solidFill = rec.num(70) === 1 || pattern.toUpperCase() === "SOLID";
        const stops = rec.items.filter(([c]) => c === 421).map(([, v]) => `#${(parseInt(v, 10) & 0xffffff).toString(16).padStart(6, "0")}`);
        const fade = rec.num(450) === 1 && stops.length >= 2;
        const fadeStyle = fade ? { fillColor: stops[0], fillTo: stops[stops.length - 1], ...(rec.num(460) ? { fillAngle: (rec.num(460) * 180) / Math.PI } : {}) } : {};
        const fill = fade ? FADE : solidFill ? "solid" : patternFromDxf(pattern);
        if (tags.includes("role=pattern")) {
          const prev = out[out.length - 1];
          // A pattern trails the shape it fills. An exploded wall or double line trails loose lines and arcs,
          // which can't carry a fill: those fall through and come back as their own filled polygon.
          const fillable = prev && (prev.kind === "polygon" || prev.kind === "rect" || prev.kind === "circle" || prev.kind === "ellipse" || (prev.kind === "polyline" && prev.closed));
          if (fillable) {
            // Keep a fill restored from the entity's own note (gray25, gray50, ...).
            if (!prev.style?.fill) prev.style = { ...prev.style, fill };
            // Absorbed into the shape before it, not imported as an entity of its own.
            counts.HATCH--;
            if (!counts.HATCH) delete counts.HATCH;
            return;
          }
        }
        const loops = hatchBoundary(rec, 0.1 / k);
        if (loops.length) {
          const rings = loops.map((l) => l.map((q) => P(q.x, q.y, f)));
          // Group loops by nesting depth (any winding): even depth is a solid island, odd depth a hole in its parent.
          const info = rings
            .map((r) => ({ r, area: Math.abs(ringArea(r)) }))
            .filter((x) => x.r.length >= 3 && x.area > 1e-9)
            .sort((a, b) => b.area - a.area);
          const parentOf = info.map((c, i) => {
            // A vertex can sit on the parent's edge (a hole touching its outline): probe from inside the loop instead.
            const probe = interiorPoint(c.r);
            let best = -1;
            for (let j = i - 1; j >= 0; j--) if (info[j].area > c.area && pointInRing(probe, info[j].r) && (best < 0 || info[j].area < info[best].area)) best = j;
            return best;
          });
          const depth: number[] = [];
          info.forEach((_, i) => (depth[i] = parentOf[i] < 0 ? 0 : depth[parentOf[i]] + 1));
          const solids = new Map<number, { outer: Pt[]; holes: Pt[][] }>();
          info.forEach((c, i) => {
            if (depth[i] % 2 === 0) solids.set(i, { outer: c.r, holes: [] });
            else solids.get(parentOf[i])?.holes.push(c.r);
          });
          let first = true;
          for (const s of solids.values()) {
            const sid = first ? base.id : id();
            first = false;
            if (s.holes.length) out.push({ ...base, id: sid, kind: "polyline", points: s.outer, closed: true, holes: s.holes, style: { ...base.style, ...(base.style?.fill ? {} : { fill, ...fadeStyle }), noOutline: true } });
            else out.push({ ...base, id: sid, kind: "polygon", points: s.outer, style: { ...base.style, ...(base.style?.fill ? {} : { fill, ...fadeStyle }), noOutline: true } });
          }
          if (first) {
            counts[rec.type]--;
            if (!counts[rec.type]) delete counts[rec.type];
            skipped.HATCH = (skipped.HATCH ?? 0) + 1;
          }
          return;
        }
        counts[rec.type]--;
        if (!counts[rec.type]) delete counts[rec.type];
        skipped.HATCH = (skipped.HATCH ?? 0) + 1;
        return;
      }
      case "DIMENSION": {
        const tags = rec.temari();
        const dimType = tags.find((t) => t.startsWith("dim="))?.slice(4);
        const known = dimType === "horizontal" || dimType === "vertical" || dimType === "aligned" || dimType === "angular" || dimType === "radius" || dimType === "diameter" || dimType === "centerMark";
        const pts = tags.find((t) => t.startsWith("pts="))?.slice(4) ?? "";
        const points = pts
          .split(";")
          .filter(Boolean)
          .map((s) => {
            const [x, y] = s.split(",").map(Number);
            return P(x, y, f);
          });
        const minPts = dimType === "centerMark" ? 1 : dimType === "angular" ? 4 : 2;
        const lp = tags.find((t) => t.startsWith("lp="))?.slice(3) ?? "0,0";
        const [lx, ly] = lp.split(",").map(Number);
        const pointsValid = points.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
        // Moved or stretched in another program since: our own data is out of date, the standard codes are right.
        const moved = [13, 14].some((c, i) => {
          const [p, q] = [P(rec.num(c), rec.num(c + 10)), points[i]];
          return !f && ["horizontal", "vertical", "aligned"].includes(dimType!) && rec.items.some(([x]) => x === c) && !!q && !(Math.hypot(p.x - q.x, p.y - q.y) < 1e-3 * k);
        });
        if (known && !moved && pointsValid && points.length >= minPts && Number.isFinite(lx) && Number.isFinite(ly)) {
          const rawText = xJoined(tags, "text");
          const text = rawText === undefined ? undefined : unescText(rawText);
          const shift = tags.find((t) => t.startsWith("shift="))?.slice(6);
          let textShift: { x: number; y: number } | undefined;
          if (shift) {
            const [sx, sy] = shift.split(",").map(Number);
            if (Number.isFinite(sx) && Number.isFinite(sy)) textShift = P(sx, sy, f);
          }
          let look: ReturnType<typeof readDimLook>;
          try {
            look = readDimLook(JSON.parse(xJoined(tags, "look") ?? "null"));
          } catch {
            /* damaged tag: the drawing's own dimension style */
          }
          out.push({
            ...base,
            kind: "dimension",
            dimType,
            points,
            refs: points.map(() => null),
            linePoint: P(lx, ly, f),
            ...(text !== undefined ? { textOverride: text } : {}),
            ...(textShift ? { textShift } : {}),
            ...(look ? { look } : {}),
          });
          return;
        }
        const standard = standardDimension(rec, P);
        if (standard) {
          const drawn = blocks.get(rec.str(2).toUpperCase())?.recs.find((r) => (r.type === "MTEXT" || r.type === "TEXT") && r.num(40) > 0);
          const look = dimLookFrom(dimVarsOf(rec), {
            mmPerUnit: k,
            annotationScale: textScale(layerId),
            drawnHeight: drawn?.num(40),
            drawnText: drawn && mtextLines(drawn.str(1)).join(" "),
            blockName: (h) => blockRecordName.get(h.trim().toUpperCase()),
          });
          const dim: DimensionEntity = { ...base, ...standard, ...(look ? { look } : {}) };
          // 11/21 is the middle of the text. Believe it when someone dragged the text there (group 70 bit 128) or
          // when the stored picture has its text there too; a small difference is only the fonts'.
          if (rec.items.some(([c]) => c === 11)) {
            const [tx, ty] = [rec.num(11), rec.num(21)];
            const size = drawn?.num(40) ?? 0;
            const pictured = !!drawn && drawn.num(71) === 5 && Math.hypot(drawn.num(10) - tx, drawn.num(20) - ty) < size;
            const textShift = rec.num(70) & 128 || pictured ? textShiftFor(dim, P(tx, ty), textScale(layerId), STANDARDS.ANSI, units) : undefined;
            if (textShift && Math.hypot(textShift.x, textShift.y) > (size * k) / 2) dim.textShift = textShift;
          }
          out.push(dim);
          return;
        }
        // No definition we understand: use the anonymous block's picture.
        const name = rec.str(2).toUpperCase();
        const blk = blocks.get(name);
        if (blk && !seenBlocks.has(name)) {
          // An anonymous block that draws itself would recurse forever: each block is entered once per chain.
          seenBlocks.add(name);
          // wallSkip counts records of the current list; the block's own list must not leak into (or eat from) ours.
          const savedSkip = wallSkip;
          wallSkip = 0;
          const before = out.length;
          try {
            for (const r of blk.recs) convert(r, layerId, out, blocks, seenBlocks);
          } finally {
            wallSkip = savedSkip;
            seenBlocks.delete(name);
          }
          // An empty picture imports nothing: count the dimension as skipped.
          if (out.length === before) degenerate();
        } else degenerate(); // missing or cyclic block: skipped, not imported
        return;
      }
      default:
        counts[rec.type]--;
        if (!counts[rec.type]) delete counts[rec.type];
        skipped[rec.type] = (skipped[rec.type] ?? 0) + 1;
    }
  };

  // Blocks first (inserts refer to them).
  interface BlockRec {
    name: string;
    base: { x: number; y: number };
    recs: Rec[];
  }
  const blocks = new Map<string, BlockRec>();
  /** Entities by the handle of their record, for the groups that name them. */
  const byHandle = new Map<string, number[]>();
  let cur: BlockRec | null = null;
  for (const rec of dropParts(records(sections.get("BLOCKS")))) {
    if (rec.type === "BLOCK") cur = { name: rec.str(2), base: { x: rec.num(10), y: rec.num(20) }, recs: [] };
    else if (rec.type === "ENDBLK") {
      if (cur) blocks.set(cur.name.toUpperCase(), cur); // block names are case-insensitive; BlockRec keeps the spelling
      cur = null;
    } else if (cur) cur.recs.push(rec);
  }
  /** The files of pictures and underlays, by the handle of the object that names them. */
  const pictureDefs = new Map(
    records(sections.get("OBJECTS")).flatMap((r) => (r.type === "IMAGEDEF" || /^(PDF|DWF|DGN)DEFINITION$/.test(r.type) ? [[up(r.str(5)), { file: decodeXText(r.str(1)).trim(), w: r.num(10), h: r.num(20) }] as const] : [])),
  );
  /** Whether pictures show their outline, on paper too: a setting of the whole file. */
  const pictureFrames = records(sections.get("OBJECTS")).some((r) => r.type === "RASTERVARIABLES" && r.num(70) === 1);
  /** Whether blank patches show their outline: a setting of the whole file. */
  const wipeoutFrames = records(sections.get("OBJECTS")).some((r) => r.type === "WIPEOUTVARIABLES" && r.num(70) === 1);
  const attributeAt = new Map<Id, number>();
  const blockIds = new Map<string, Id>();
  // Layer scale of the first INSERT of each block (nested inserts inherit their block's), for the block's text heights.
  const insertScale = new Map<string, number>();
  /** Door/window width each block was drawn for, from the wall markers that use it (upper-case block name). */
  const openingWidths = new Map<string, number>();
  let blockTextScale: number | undefined;
  const blockId = (raw: string) => {
    const name = raw.toUpperCase();
    let v = blockIds.get(name);
    if (!v) {
      v = `dxf-block-${blockIds.size + 1}`;
      blockIds.set(name, v);
    }
    return v;
  };

  // Semantic tags ride along as TEMARICAD extended data (`tags=a,b`).
  const restoreTags = (rec: Rec, list: Entity[], from: number) => {
    const own = rec.temari();
    if (list.length === from + 1) list[from] = withRecipe(list[from], own);
    const t = xJoined(own, "tags");
    if (!t || list.length <= from) return;
    const tags = unescText(t).split(",").map((x) => x.trim()).filter(Boolean);
    if (tags.length) for (let i = from; i < list.length; i++) list[i] = { ...list[i], tags };
  };

  const entities: Entity[] = [];
  const handleAt = new Map<number, string>();
  // The order things are drawn in, for each space or block where it isn't that of the file: handle -> sort handle.
  const drawOrder = new Map<string, Map<string, string>>();
  for (const r of records(sections.get("OBJECTS"))) {
    if (r.type !== "SORTENTSTABLE") continue;
    const at = r.items.findIndex(([c, v]) => c === 100 && v === "AcDbSortentsTable");
    const own = r.items.slice(at + 1);
    const space = blockRecordName.get(up(own.find(([c]) => c === 330)?.[1]))?.toUpperCase();
    if (!space) continue;
    const order = new Map<string, string>();
    own.forEach(([c, v], i) => {
      if (c === 331 && own[i + 1]?.[0] === 5) order.set(up(v), up(own[i + 1][1]));
    });
    if (order.size) drawOrder.set(space, order);
  }
  // Paper space (group 67 = 1) never lands on the model: title blocks and sheet borders would sit on top of full-scale geometry.
  // It makes up the layouts instead.
  let paperSkipped = 0;
  const layoutOrder: string[] = [];
  const layoutViewports = new Map<string, PaperViewport[]>();
  let vpSeq = 0;
  // One LAYOUT object per tab, in tab order. It names the paper-space block that holds the sheet.
  const allTabs = records(sections.get("OBJECTS"))
    .filter((r) => r.type === "LAYOUT")
    .flatMap((r) => {
      const from = r.items.findIndex(([c, v]) => c === 100 && v === "AcDbLayout");
      if (from < 0) return [];
      const own = new Rec("LAYOUT", r.items.slice(from));
      const space = own.items.filter(([c]) => c === 330).map(([, v]) => blockRecordName.get(v.toUpperCase())?.toUpperCase()).find((n) => n !== undefined);
      if (!space) return [];
      const turned = r.num(73) === 1 || r.num(73) === 3;
      const tags = own.temari();
      const paper = turned ? { w: r.num(45), h: r.num(44) } : { w: r.num(44), h: r.num(45) };
      return [{ name: unescapeText(own.str(1)) || "Layout", order: own.num(71), space, tags, paper, place: tags.includes("role=sheet") ? { mm: k, x: 0, y: 0 } : sheetPlace(r, own, paper, k) }];
    })
    .sort((a, b) => a.order - b.order);
  const tabs = allTabs.filter((t) => t.space.startsWith("*PAPER_SPACE"));
  const modelTab = allTabs.find((t) => t.space === "*MODEL_SPACE");
  const layoutColors = (rec: Rec): Record<string, unknown> => {
    try {
      const v: unknown = JSON.parse(xJoined(rec.temari(), "colors") ?? "{}");
      return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    } catch {
      return {}; // damaged tag: the layers' own colours
    }
  };
  /** What lies on each sheet itself. It is read after the model, whose ids then don't depend on it. */
  const onPaper = new Map<string, Rec[]>();
  /** A paper-space record: a window, or something on the sheet itself. */
  const paperRecord = (rec: Rec, name: string) => {
    if (rec.type !== "VIEWPORT") {
      if (rec.temari().includes("role=sheet")) return; // our own title block
      onPaper.set(name, [...(onPaper.get(name) ?? []), rec]);
      return;
    }
    if (rec.num(69, 0) === 1) return; // the sheet's own overall viewport
    const place = tabs.find((t) => t.name === name)?.place ?? { mm: k, x: 0, y: 0 };
    const [w, h, vh] = [rec.num(40) * place.mm, rec.num(41) * place.mm, rec.num(45) * k];
    if (!(w > 0 && h > 0 && vh > 0)) {
      paperSkipped++;
      return;
    }
    // 12/22 is the view centre in DCS, whose origin is the WCS target 17/27: AutoCAD often writes 12=0 beside a real target.
    const view = P(rec.num(17) + rec.num(12), rec.num(27) + rec.num(22));
    const overrides: Record<Id, LayerOverride> = {};
    for (const [c, v] of rec.items) {
      const l = c === 331 || c === 341 ? layerByHandle.get(v.toUpperCase()) : undefined;
      if (l) overrides[l.id] = { frozen: true };
    }
    for (const [layer, color] of Object.entries(layoutColors(rec))) {
      const l = layerByName.get(layer.toUpperCase());
      if (l && typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) overrides[l.id] = { ...overrides[l.id], color };
    }
    const list = layoutViewports.get(name) ?? [];
    if (!layoutViewports.has(name)) layoutOrder.push(name);
    from.windows.set(`dxf-vp-${vpSeq + 1}`, rec.at);
    from.papers.set(`dxf-vp-${vpSeq + 1}`, place);
    list.push({
      id: `dxf-vp-${++vpSeq}`,
      x: (rec.num(10) - place.x) * place.mm - w / 2,
      y: (rec.num(20) - place.y) * place.mm - h / 2,
      w,
      h,
      cx: view.x,
      cy: view.y,
      scale: vh / h,
      ...(rec.num(90) & 16384 ? { locked: true } : {}),
      ...(Object.keys(overrides).length ? { layerOverrides: overrides } : {}),
    });
    layoutViewports.set(name, list);
    counts.VIEWPORT = (counts.VIEWPORT ?? 0) + 1;
  };
  // Our own sheets come back even when empty; another program's empty tabs are not worth one.
  for (const t of tabs) {
    if (!t.tags.includes("role=sheet")) continue;
    layoutOrder.push(t.name);
    layoutViewports.set(t.name, []);
  }
  const openTab = tabs.find((t) => t.space === "*PAPER_SPACE")?.name ?? "Layout1";
  for (const rec of dropParts(records(sections.get("ENTITIES")))) {
    if (rec.type === "VIEWPORT" || rec.num(67) === 1) {
      paperRecord(rec, unescapeText(rec.str(410)) || openTab);
      continue;
    }
    const before = entities.length;
    convert(rec, ensureLayer(rec.str(8, "0")).id, entities, blocks);
    restoreTags(rec, entities, before);
    for (const e of entities.slice(before)) from.objects.set(e.id, rec.at);
    if (rec.str(5)) handleAt.set(rec.at, rec.str(5));
    if (rec.str(5)) byHandle.set(rec.str(5).toUpperCase(), Array.from({ length: entities.length - before }, (_, i) => before + i));
  }
  // Groups, the largest first: a group inside another one comes after it in an entity's list.
  records(sections.get("OBJECTS"))
    .filter((r) => r.type === "GROUP" && r.num(71, 1) !== 0)
    .map((r, i) => ({ id: xJoined(r.temari(), "id") || `dxf-group-${i + 1}`, at: r.at, members: r.items.filter(([c]) => c === 340).flatMap(([, h]) => byHandle.get(h.toUpperCase()) ?? []) }))
    .sort((a, b) => b.members.length - a.members.length)
    .forEach((group) => {
      from.groups.set(group.id, group.at);
      for (const i of group.members) if (!entities[i].groups?.includes(group.id)) entities[i] = { ...entities[i], groups: [...(entities[i].groups ?? []), group.id] };
    });
  // Only the sheet that was open is among the entities: the others are in their own blocks.
  for (const t of tabs) if (t.space !== "*PAPER_SPACE") for (const rec of blocks.get(t.space)?.recs ?? []) paperRecord(rec, t.name);
  // In a file's drawing order, which is that of its records unless a table says otherwise.
  const inOrder = (list: Entity[], space: string, handleOf: (e: Entity) => string | undefined): Entity[] => {
    const order = drawOrder.get(space);
    if (!order) return list;
    const key = new Map(list.map((e, i) => {
      const h = up(handleOf(e));
      const v = parseInt(order.get(h) ?? h, 16);
      return [e, Number.isFinite(v) ? v : i] as const;
    }));
    return [...list].sort((a, b) => key.get(a)! - key.get(b)!);
  };
  const modelOrder = inOrder(entities, "*MODEL_SPACE", (e) => handleAt.get(from.objects.get(e.id)!));

  // What lies on the sheets. Text there is the size it is on paper, whatever its layer's scale in the model.
  const sheetItems = new Map<string, Entity[]>();
  const sheetNotes = new Map<string, TextEntity[]>();
  for (const [name, recs] of onPaper) {
    const tab = tabs.find((t) => t.name === name);
    const place = tab?.place ?? { mm: k, x: 0, y: 0 };
    const items: Entity[] = [];
    const typed = new Set<Id>();
    const ours = tab?.tags.includes("role=sheet");
    const handle = new Map<Entity, string>();
    paperIds = true;
    k = place.mm;
    blockTextScale = 1;
    wallSkip = 0;
    for (const rec of dropParts(recs)) {
      const before = items.length;
      convert(rec, ensureLayer(rec.str(8, "0")).id, items, blocks);
      restoreTags(rec, items, before);
      for (const e of items.slice(before)) {
        handle.set(e, rec.str(5));
        from.objects.set(e.id, rec.at);
        // On a sheet of ours, words that another program added are notes too.
        if (e.kind === "text" && (ours || rec.temari().includes(SHEET_NOTE))) typed.add(e.id);
      }
    }
    paperIds = false;
    k = kModel;
    blockTextScale = undefined;
    const list = inOrder(items, tab?.space ?? "*PAPER_SPACE", (e) => handle.get(e)).filter((e) => e.kind !== "guide");
    if (!list.length) continue;
    if (!layoutViewports.has(name)) {
      layoutOrder.push(name);
      layoutViewports.set(name, []);
    }
    const placed = place.x || place.y ? list.map((e) => translateEntity(e, { x: -place.x * place.mm, y: -place.y * place.mm })) : list;
    sheetItems.set(name, placed.filter((e) => !typed.has(e.id)));
    const notes = placed.filter((e): e is TextEntity => typed.has(e.id));
    if (notes.length) sheetNotes.set(name, notes);
  }
  layoutOrder.sort((a, b) => tabs.findIndex((t) => t.name === a) - tabs.findIndex((t) => t.name === b));
  const firstTab = tabs.find((t) => t.name === layoutOrder[0]);
  const page = readPageTag(xJoined(modelTab?.tags ?? [], "page") ?? layerPage);
  const activeLayer = page && layers.find((l) => l.name === page.layer);
  const metric = units === "mm" || units === "cm" || units === "m";
  const titleBlock = titleBlockFrom(tabs.map((t) => xJoined(t.tags, "titleBlock")).find((t) => t !== undefined));
  const shownName = (name: string) => {
    const own = xJoined(tabs.find((t) => t.name === name)?.tags ?? [], "name");
    return own ? unescText(own) : name;
  };
  /** What a sheet of ours is called in its title block. */
  const sheetWords = (name: string) => {
    const tags = tabs.find((t) => t.name === name)?.tags ?? [];
    const [title, number] = ["sheetTitle", "sheetNumber"].map((k) => xJoined(tags, k));
    return { ...(title ? { title: unescText(title) } : {}), ...(number ? { number: unescText(number) } : {}) };
  };
  wallSkip = 0;

  // Symbols for every block that an INSERT used (directly or nested).
  const symbols: SymbolDef[] = [];
  const done = new Set<string>();
  for (let pass = 0; pass < 32; pass++) {
    const pending = [...blockIds.keys()].filter((n) => !done.has(n));
    if (!pending.length) break;
    for (const name of pending) {
      done.add(name);
      const blk = blocks.get(name)!;
      const ents: Entity[] = [];
      let layered: true | undefined;
      wallSkip = 0;
      blockTextScale = insertScale.get(name);
      for (const r of blk.recs) {
        const first = ents.length;
        // Words that are the same wherever the block goes are part of it. The others come with each insert.
        const fixed = r.type === "ATTDEF" && (r.num(70) & 3) === 2 && r.str(1).trim() !== "";
        convert(fixed ? attributeText(r) : r, ensureLayer(r.str(8, "0")).id, ents, blocks);
        restoreTags(r, ents, first);
        const own = r.str(8, "0") === "0" || (r.num(62, 256) === 0 && !trueColor(r)) ? undefined : layerByName.get(r.str(8).toUpperCase());
        for (let i = first; i < ents.length; i++) {
          from.objects.set(ents[i].id, r.at);
          if (r.str(8, "0") !== "0") layered = true;
          // In a block only layer 0 takes the look of the insert's layer. A symbol has no layers inside, so the shape gets its layer's look.
          if (!own || ents[i].kind === "symbol") continue;
          const look = { ...(own.color ? { color: own.color } : {}), ...(own.dash ? { dash: own.dash } : {}), ...(own.lineWeight ? { penWeight: own.lineWeight } : {}) };
          if (Object.keys(look).length) ents[i] = { ...ents[i], style: { ...look, ...ents[i].style } };
        }
      }
      blockTextScale = undefined;
      const handles = new Map(blk.recs.map((r) => [r.at, r.str(5)]));
      const drawn = inOrder(ents, name, (e) => handles.get(from.objects.get(e.id)!));
      const shown = decodeXText(blk.name);
      from.blocks.set(blockId(name), blk.name);
      symbols.push({ id: blockId(name), name: /^\*T\d/i.test(shown) ? `Table ${shown.slice(2)}` : shown.startsWith("*") ? `Block ${shown.slice(1)}` : shown, origin: { x: blk.base.x * k, y: blk.base.y * k }, entities: drawn, ...(layered ? { layered } : {}), ...(openingWidths.has(name) ? { opening: { width: openingWidths.get(name)! } } : {}) });
    }
  }

  const skippedList = Object.entries(skipped).map(([t, n]) => `${n} ${t}`);
  if (skippedList.length) warnings.push(`Not imported: ${skippedList.join(", ")}.`);
  if (paperSkipped) warnings.push(`Skipped ${paperSkipped} paper-space ${paperSkipped === 1 ? "entity" : "entities"}.`);
  const doc: CadDocument = {
    version: DOCUMENT_VERSION,
    units,
    standard,
    ...(dimStyle ? { dimStyle } : {}),
    layers,
    activeLayerId: (activeLayer ?? layers[0]).id,
    entities: modelOrder,
    symbols,
    ...(titleBlock ? { titleBlock } : {}),
    ...(layoutOrder.length ? { layouts: layoutOrder.map((name, i) => ({ id: `dxf-layout-${i + 1}`, name: shownName(name), ...sheetWords(name), viewports: layoutViewports.get(name)! })) } : {}),
  };
  const sheet = page?.sheet ?? (firstTab ? pageOfTab(firstTab.paper, layoutViewports.get(firstTab.name)!, metric) : pageOfModel(doc, modelTab?.paper, metric));
  if (sheet) doc.sheet = sheet;
  // Sheets that aren't ours keep their own paper, and say that they have nothing of ours on them.
  const usual = paperMm(normalizeSheet(sheet));
  const paperCtx: PrimContext = { symbols: new Map(symbols.map((s) => [s.id, s])) };
  doc.layouts?.forEach((l, i) => {
    const tab = tabs.find((t) => t.name === layoutOrder[i]);
    from.places.set(l.id, tab?.place ?? { mm: k, x: 0, y: 0 });
    const notes = sheetNotes.get(layoutOrder[i]);
    if (notes) l.notes = notes;
    if (tab?.tags.includes("role=sheet")) return;
    l.entities = sheetItems.get(layoutOrder[i]) ?? [];
    let own = tab?.paper;
    if (!own || !(own.w > 0 && own.h > 0)) {
      // R12 has no tabs. The sheet's limits are in the header.
      const limits = ["$PLIMMIN", "$PLIMMAX"].map((name) => {
        const at = header.findIndex(([c, v]) => c === 9 && v === name);
        return at < 0 ? [0, 0] : [1, 2].map((n) => (parseFloat(header[at + n]?.[1] ?? "") || 0) * k);
      });
      const box = [...l.viewports.map((v) => ({ maxX: v.x + v.w, maxY: v.y + v.h })), ...l.entities.flatMap((e) => entityBBox(e, paperCtx) ?? [])];
      const need = { w: Math.max(0, ...box.map((b) => b.maxX)), h: Math.max(0, ...box.map((b) => b.maxY)) };
      const said = { w: limits[1][0], h: limits[1][1] };
      const found = said.w >= need.w - 1 && said.h >= need.h - 1 ? undefined : pageOfTab(need, [], metric);
      own = found ? paperMm(found) : said.w > 0 && said.h > 0 ? said : need;
    }
    if (own.w > 0 && own.h > 0 && (Math.abs(own.w - usual.w) > 1 || Math.abs(own.h - usual.h) > 1)) l.paper = { w: own.w, h: own.h };
  });
  layoutOrder.forEach((name, i) => from.layouts.set(`dxf-layout-${i + 1}`, name));
  for (const [id, at] of attributeAt) from.objects.set(id, at);
  if (opts.keep) {
    const source = keepSource(text, doc, from, opts);
    if (source) doc.dxfSource = source;
  }
  return { doc, from, warnings, counts, unitsDetected, ...(measurement !== undefined && Number.isFinite(measurement) ? { measurement } : {}) };
}

/** An attribute as plain text. Its 73 is the field length and 74 its vertical justification, which TEXT keeps in 73. */
const attributeText = (r: Rec) => new Rec("TEXT", r.items.filter(([c]) => c !== 73).map(([c, v]): Pair => [c === 74 ? 73 : c, v]));

const parsed = (json: string): unknown => {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** The box round some points, from its lower left corner. */
function boxOf(pts: Pt[]): Pt[] {
  const [xs, ys] = [pts.map((p) => p.x), pts.map((p) => p.y)];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

/** A clipped picture's outline, or the whole of it, in pixels from its lower left corner. `w` and `h` are its size. */
function imageClip(rec: Rec, w: number, h: number): Pt[] {
  const xs = rec.all(14);
  const ys = rec.all(24);
  let ring = xs.map((x, i) => ({ x, y: ys[i] ?? 0 }));
  if (rec.num(71, 1) === 1 && ring.length >= 2) ring = [ring[0], { x: ring[1].x, y: ring[0].y }, ring[1], { x: ring[0].x, y: ring[1].y }];
  if (ring.length < 3) ring = [{ x: -0.5, y: -0.5 }, { x: w - 0.5, y: -0.5 }, { x: w - 0.5, y: h - 0.5 }, { x: -0.5, y: h - 0.5 }];
  // Pixels count down from the top, from the middle of the first one.
  return ring.map((p) => ({ x: p.x + 0.5, y: h - 0.5 - p.y }));
}

/** Where a tab's paper lies. Its own units are inches or millimetres whatever the model's, and count from inside the printer's margins. */
function sheetPlace(plot: Rec, layout: Rec, paper: { w: number; h: number }, k: number): SheetPlace {
  const unit = plot.items.find(([c]) => c === 72)?.[1];
  if (unit === undefined) return { mm: k, x: 0, y: 0 };
  const [top, bottom] = [plot.num(142, 1), plot.num(143, 1)];
  const mm = (parseInt(unit, 10) === 0 ? 25.4 : 1) * (top > 0 && bottom > 0 ? top / bottom : 1);
  if (!(paper.w > 0 && paper.h > 0)) {
    // Never set up for a printer: the tab's limits stand for the paper.
    const [x, y] = [layout.num(10), layout.num(20)];
    [paper.w, paper.h] = [(layout.num(11) - x) * mm, (layout.num(21) - y) * mm];
    return { mm, x, y };
  }
  const [left, low, right, high] = [40, 41, 42, 43].map((c) => plot.num(c));
  const [ox, oy] = [plot.num(46), plot.num(47)];
  // Turned a quarter, the paper's left margin is at the bottom.
  const [x, y] = [[left + ox, low + oy], [low + oy, left + ox], [right + ox, high + oy], [high + oy, right + ox]][plot.num(73) & 3];
  return { mm, x: -x / mm, y: -y / mm };
}

/** The title block's words from our own tag, which anyone can edit: keep only strings. */
function titleBlockFrom(tag: string | undefined): TitleBlock | undefined {
  if (!tag) return undefined;
  try {
    return readTitleBlock(JSON.parse(tag));
  } catch {
    return undefined;
  }
}

/** Group a section's pairs into entity/table records; POLYLINE collects its VERTEXes, an INSERT with attributes its ATTRIBs. */
function records(section: Section | undefined): Rec[] {
  if (!section) return [];
  const { ps, start } = section;
  const out: Rec[] = [];
  let cur: Rec | null = null;
  let poly: Rec | null = null;
  let ins: Rec | null = null;
  let inner = false;
  for (const [i, [c, v]] of ps.entries()) {
    if (c === 0) {
      inner = false;
      if (v === "VERTEX" && poly) {
        cur = new Rec(v, [], start + i);
        poly.vertices!.push(cur);
        continue;
      }
      if (v === "ATTRIB" && ins) {
        cur = new Rec(v, [], start + i);
        ins.attribs!.push(cur);
        continue;
      }
      if (v === "SEQEND" && (poly || ins)) {
        poly = null;
        ins = null;
        cur = new Rec(v, [], start + i); // swallow its codes
        continue;
      }
      // Any other record ends an open POLYLINE or INSERT: one missing its SEQEND must not swallow what follows.
      poly = null;
      ins = null;
      cur = new Rec(v, [], start + i);
      if (v === "POLYLINE") {
        cur.vertices = [];
        poly = cur;
      }
      out.push(cur);
      continue;
    }
    // Since 2018 a text carries a second object after code 101 that uses the same codes for other things.
    if (c === 101) inner = true;
    if (inner && c < 1000) continue;
    cur?.items.push([c, v]);
    // Group 66 sits among the INSERT's own codes: once seen, the attributes that follow belong to it.
    if (c === 66 && cur?.type === "INSERT" && (parseInt(v, 10) || 0) === 1) {
      cur.attribs = [];
      ins = cur;
    }
  }
  return out.filter((r) => r.type !== "SEQEND" && r.type !== "TABLE" && r.type !== "ENDTAB");
}
