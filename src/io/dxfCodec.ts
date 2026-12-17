// DXF import/export.
//  Writer: AutoCAD 2000 ASCII (AC1015). R2000 is the oldest release that has real
//  HATCH entities and DIMENSION subclasses. Units are inches
//  for imperial drawings and millimetres otherwise. No handles.
//  Reader: R12 and R2000+ ASCII: LINE, CIRCLE, ARC, LWPOLYLINE, POLYLINE/VERTEX,
//  ELLIPSE, SPLINE, XLINE/RAY, TEXT, MTEXT, SOLID, INSERT (+BLOCKS), HATCH,
//  DIMENSION (as a dimension when TemariCAD wrote it, otherwise its block),
//  layers, colours, linetypes and line-ending extended data.
import type { CadDocument, Entity, Id, Layer, SymbolDef, UnitSystem } from "../kernel/types";
import { DOCUMENT_VERSION } from "../kernel/types";
import { type PrimContext, flattenPrim, primsOf } from "../kernel/prims";
import { STANDARDS, dimGeometry } from "../kernel/dimensions";
import { endingKind, endingOutline, pathEnds } from "../kernel/endings";
import { outlineOf } from "../kernel/hatch";
import { wallLayerFills } from "../kernel/wallSolver";
import { toPath } from "../kernel/path";
import type { DimensionEntity, LineEnding, WallEntity } from "../kernel/types";
import { LINE_HEIGHT, textLines } from "../kernel/textMetrics";
import { TAU, normAngle } from "../kernel/vec";

// ---------------------------------------------------------------- colours

/** A few AutoCAD Colour Index entries (the ones we can name), as RGB. */
const ACI: [number, string][] = [
  [1, "#ff0000"],
  [2, "#ffff00"],
  [3, "#00ff00"],
  [4, "#00ffff"],
  [5, "#0000ff"],
  [6, "#ff00ff"],
  [7, "#000000"], // white-on-black / black-on-white
  [8, "#808080"],
  [9, "#c0c0c0"],
  [30, "#ff7f00"],
  [200, "#7f00ff"],
];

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

const LTYPES: Record<string, { dxf: string; desc: string; pattern: number[] }> = {
  dashed: { dxf: "DASHED", desc: "Dashed __ __ __", pattern: [12.7, -6.35] },
  hidden: { dxf: "HIDDEN", desc: "Hidden _ _ _", pattern: [6.35, -3.175] },
  center: { dxf: "CENTER", desc: "Center ____ _ ____", pattern: [31.75, -6.35, 6.35, -6.35] },
  dotted: { dxf: "DOT", desc: "Dot . . . .", pattern: [0, -6.35] },
  dashdot: { dxf: "DASHDOT", desc: "Dash dot __ . __", pattern: [12.7, -6.35, 0, -6.35] },
};
const DXF_TO_DASH: Record<string, string> = { DASHED: "dashed", HIDDEN: "hidden", CENTER: "center", DOT: "dotted", DASHDOT: "dashdot" };

// ---------------------------------------------------------------- writer

const IMPERIAL: UnitSystem[] = ["architectural", "engineering", "inches", "feet"];

/** DXF-safe, unique names (31 chars of A-Z 0-9 $ - _). */
function nameMaker() {
  const used = new Set<string>();
  return (raw: string) => {
    let base = raw.toUpperCase().replace(/[^A-Z0-9$_-]+/g, "_").slice(0, 31) || "LAYER";
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base.slice(0, 28)}_${i}`;
    used.add(name);
    return name;
  };
}

function isIntCode(c: number): boolean {
  return (c >= 60 && c <= 79) || (c >= 90 && c <= 99) || (c >= 170 && c <= 179) || (c >= 270 && c <= 299) || (c >= 370 && c <= 389);
}

export function exportDxf(doc: CadDocument, ctx: PrimContext): string {
  const imperial = IMPERIAL.includes(doc.units);
  const u = imperial ? 1 / 25.4 : 1;
  const out: string[] = [];
  let sink = out;
  const g = (code: number, value: string | number) => {
    sink.push(String(code));
    sink.push(typeof value === "number" ? (isIntCode(code) ? String(Math.round(Number.isFinite(value) ? value : 0)) : fmt(value)) : value.replace(/[\r\n]+/g, " "));
  };
  const fmt = (v: number) => {
    if (!Number.isFinite(v)) return "0.0";
    const s = (Math.abs(v) > 9e7 ? v : Math.round(v * 1e8) / 1e8).toString();
    return s.includes(".") || s.includes("e") ? s : `${s}.0`;
  };
  const X = (v: number) => v * u;

  // Layer names.
  const layerName = nameMaker();
  const layerNames = new Map<Id, string>();
  for (const l of doc.layers) layerNames.set(l.id, layerName(l.name));
  const hasZero = [...layerNames.values()].includes("0");
  const blockName = nameMaker();
  const blockNames = new Map<Id, string>();
  for (const s of doc.symbols) blockNames.set(s.id, blockName(s.name || s.id));

  // Header.
  g(0, "SECTION");
  g(2, "HEADER");
  g(9, "$ACADVER");
  g(1, "AC1015");
  g(9, "$INSUNITS");
  g(70, imperial ? 1 : 4);
  g(9, "$MEASUREMENT");
  g(70, imperial ? 0 : 1);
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
  for (const l of doc.layers) {
    g(0, "LAYER");
    g(2, layerNames.get(l.id)!);
    g(70, (l.locked ? 4 : 0) | (l.frozen ? 1 : 0));
    const c = l.color ? hexToAci(l.color) : 7;
    g(62, l.visible ? c : -c); // negative colour = layer off
    g(6, l.dash && LTYPES[l.dash] ? LTYPES[l.dash].dxf : "CONTINUOUS");
    if (l.lineWeight && l.lineWeight > 0) g(370, Math.round(l.lineWeight * 100));
    if (l.plot === false) g(290, 0);
    // Annotation scale: text, dimensions and hatch patterns are sized from it, so it has to survive a round trip.
    // The exact name and colour go along too: the DXF name is upper-cased and ASCII-only, the colour snaps to the AutoCAD palette.
    const tags: string[] = [];
    if (Number.isFinite(l.scale) && l.scale > 0 && l.scale !== 1) tags.push(`scale=${fmt(l.scale)}`);
    if (layerNames.get(l.id) !== l.name) tags.push(`name=${escText(l.name)}`);
    if (l.color && aciToHex(hexToAci(l.color))?.toLowerCase() !== l.color.toLowerCase()) tags.push(`color=${escText(l.color)}`);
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

  const style = STANDARDS[doc.standard] ?? STANDARDS.ANSI;
  const layerScale = (id: Id) => doc.layers.find((l) => l.id === id)?.scale ?? 1;
  const tol = 0.1; // mm, for curves exported as polylines

  const common = (e: Entity, layer: string) => {
    g(8, layer);
    if (e.style?.dash && LTYPES[e.style.dash]) g(6, LTYPES[e.style.dash].dxf);
    if (e.style?.color) g(62, hexToAci(e.style.color));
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
    if (annotate || e.tags?.length) note(e);
  };
  const polyline = (e: Entity, layer: string, pts: { x: number; y: number }[], closed: boolean, bulges?: number[], tail?: () => void) => {
    if (pts.length < 2) return;
    g(0, "POLYLINE");
    common(e, layer);
    g(66, 1);
    g(10, 0);
    g(20, 0);
    g(30, 0);
    g(70, closed ? 1 : 0);
    tail?.();
    pts.forEach((p, i) => {
      g(0, "VERTEX");
      g(8, layer);
      g(10, X(p.x));
      g(20, X(p.y));
      g(30, 0);
      if (bulges?.[i]) g(42, bulges[i]);
    });
    g(0, "SEQEND");
    g(8, layer);
  };
  const noteTags = (e: Entity) => {
    const tags: string[] = [];
    if (e.style?.startEnding) tags.push(`start=${e.style.startEnding}`);
    if (e.style?.endEnding) tags.push(`end=${e.style.endEnding}`);
    if (e.style?.fill) tags.push(`fill=${e.style.fill}`);
    if (e.tags?.length) tags.push(`tags=${escText(e.tags.join(","))}`);
    if (e.style?.color && aciToHex(hexToAci(e.style.color))?.toLowerCase() !== e.style.color.toLowerCase()) tags.push(`color=${escText(e.style.color)}`);
    return tags;
  };
  const note = (e: Entity) => {
    const tags = noteTags(e);
    if (!tags.length) return;
    g(1001, "TEMARICAD");
    for (const t of tags) g(1000, t);
  };
  const emitEndings = (e: Entity, layer: string) => {
    const k = layerScale(e.layerId);
    for (const end of pathEnds(e)) {
      const kind = endingKind(e, end.at);
      if (!kind) continue;
      const shape = endingOutline(end.tip, end.dir, kind, 3.2 * k);
      polyline(e, layer, shape.pts, !!shape.fill, undefined, () => {
        g(1001, "TEMARICAD");
        g(1000, "role=ending");
      });
    }
  };
  const emitHatch = (e: Entity, layer: string) => {
    const fill = e.style?.fill;
    if (!fill) return;
    const rings = outlineOf(e, ctx);
    if (!rings?.length) return;
    const solid = fill === "solid" || fill.startsWith("gray");
    g(0, "HATCH");
    g(100, "AcDbEntity");
    common(e, layer);
    g(100, "AcDbHatch");
    g(10, 0);
    g(20, 0);
    g(30, 0);
    g(210, 0);
    g(220, 0);
    g(230, 1);
    g(2, solid ? "SOLID" : fill.toUpperCase());
    g(70, solid ? 1 : 0);
    g(71, 0);
    g(91, rings.length);
    for (const ring of rings) {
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
    g(75, 1);
    g(76, 1);
    if (!solid) {
      g(52, 0);
      g(41, 1);
      g(77, 0);
      g(78, 1);
      g(53, 45);
      g(43, 0);
      g(44, 0);
      g(45, 0);
      g(46, 1);
      g(79, 0);
    }
    g(98, 0);
    g(1001, "TEMARICAD");
    g(1000, "role=pattern");
  };
  const picture = (e: DimensionEntity, layer: string) => {
    const geo = dimGeometry(e, layerScale(e.layerId), style, doc.units);
    for (const [a, b] of geo.lines) line(e, layer, a, b);
    for (const a of geo.arcs) polyline(e, layer, flattenPrim({ t: "arc", ...a }, tol).pts, false);
    for (const poly of geo.arrows) polyline(e, layer, poly, geo.filledArrows);
    if (geo.text) {
      const down = 0.28 * geo.text.height;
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
    picture(e, "0");
    sink = prev;
    dimBlocks.push({ name, body });
    dimName.set(e.id, name);
    return name;
  };
  const text = (e: Entity, layer: string, p: { x: number; y: number }, str: string, em: number, angle: number, align: "left" | "center" | "right") => {
    const lines = textLines(str);
    const step = LINE_HEIGHT * em;
    const s = Math.sin(angle);
    const c = Math.cos(angle);
    lines.forEach((line, i) => {
      const px = p.x + s * step * i;
      const py = p.y - c * step * i;
      g(0, "TEXT");
      common(e, layer);
      g(10, X(px));
      g(20, X(py));
      g(30, 0);
      g(40, X(em * 0.72)); // DXF height is the cap height
      g(1, line.replace(/[\r\n]+/g, " "));
      if (angle) g(50, (normAngle(angle) * 180) / Math.PI);
      if (align !== "left") {
        g(72, align === "center" ? 1 : 2);
        g(11, X(px));
        g(21, X(py));
        g(31, 0);
      }
      // A room tag is several TEXT lines: the first carries the tag (and the full label), the rest are skipped on import.
      if (i === 0 && e.kind === "text" && e.room) {
        const payload = JSON.stringify({ n: String(lines.length), nm: e.room.name, sd: [X(e.room.seed.x), X(e.room.seed.y)], sa: e.room.showArea === false ? 0 : 1, ar: e.room.area, tx: str });
        g(1001, "TEMARICAD");
        g(1000, "role=room");
        g(1000, `n=${lines.length}`);
        for (let j = 0; j < payload.length; j += 200) g(1000, `room=${payload.slice(j, j + 200)}`);
        // One TEMARICAD block per entity: tags and exact colour join the room payload.
        for (const t of noteTags(e)) g(1000, t);
      } else if (i === 0 && e.kind === "text") note(e);
    });
  };

  const emit = (e: Entity, layer: string) => {
    switch (e.kind) {
      case "guide":
        return; // construction lines are not exported
      case "line":
        line(e, layer, e.a, e.b, true);
        emitEndings(e, layer);
        return;
      case "circle":
        g(0, "CIRCLE");
        common(e, layer);
        g(10, X(e.center.x));
        g(20, X(e.center.y));
        g(30, 0);
        g(40, X(e.r));
        note(e);
        emitHatch(e, layer);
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
        polyline(e, layer, pts, path.closed, bulges, () => note(e));
        if (e.kind === "polyline" && path.closed) for (const h of e.holes ?? []) polyline(e, layer, h, true, undefined, () => {
          g(1001, "TEMARICAD");
          g(1000, "role=hole");
        });
        if (!path.closed) emitEndings(e, layer);
        else emitHatch(e, layer);
        return;
      }
      case "text":
        return text(e, layer, e.position, e.text, e.height * layerScale(e.layerId), e.rotation, e.align);
      case "symbol": {
        const name = blockNames.get(e.symbolId);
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
        if (e.textOverride) g(1, e.textOverride.replace(/\r\n|\r|\n/g, "\\P"));
        g(70, code);
        if (e.dimType === "aligned") {
          g(100, "AcDbAlignedDimension");
          if (e.points[0]) pt(13, e.points[0]);
          if (e.points[1]) pt(14, e.points[1]);
        } else if (e.dimType === "angular") {
          g(100, "AcDb3PointAngularDimension");
          if (e.points[0]) pt(13, e.points[0]);
          if (e.points[1]) pt(14, e.points[1]);
          if (e.points[2]) pt(15, e.points[2]);
          if (e.points[3]) pt(16, e.points[3]);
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
        g(1001, "TEMARICAD");
        g(1000, `dim=${e.dimType}`);
        g(1000, `pts=${e.points.map((p) => `${fmt(X(p.x))},${fmt(X(p.y))}`).join(";")}`);
        g(1000, `lp=${fmt(X(e.linePoint.x))},${fmt(X(e.linePoint.y))}`);
        if (e.textOverride !== undefined) g(1000, `text=${escText(e.textOverride)}`);
        if (e.textShift) g(1000, `shift=${fmt(X(e.textShift.x))},${fmt(X(e.textShift.y))}`);
        if (e.tags?.length) g(1000, `tags=${escText(e.tags.join(","))}`);
        if (e.style?.color && aciToHex(hexToAci(e.style.color))?.toLowerCase() !== e.style.color.toLowerCase()) g(1000, `color=${escText(e.style.color)}`);
        return;
      }
      default: {
        const explode = () => {
          // Walls (solved faces + door swings), double lines, ellipses, splines: geometry.
          // XDATA may only follow a single exported entity (never trail a POLYLINE's SEQEND or a multi-part entity).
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
          emitHatch(e, layer);
          if (e.kind === "wall" && e.assembly) for (const v of wallLayerFills(e, outlineOf(e, ctx))) emitHatch(v, layer);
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
          o: (e.openings ?? []).map((o) => ({ at: X(o.at), w: X(o.width), s: o.symbolId, h: o.hingeFlip ? 1 : 0, f: o.swingFlip ? 1 : 0 })),
          ...(e.style ? { st: e.style } : {}),
          ...(e.assembly ? { as: e.assembly } : {}),
        });
        g(0, "POINT");
        common(e, layer);
        g(10, X(e.a.x));
        g(20, X(e.a.y));
        g(30, 0);
        g(1001, "TEMARICAD");
        g(1000, "role=wall");
        g(1000, `n=${n}`);
        for (let i = 0; i < payload.length; i += 200) g(1000, `wall=${payload.slice(i, i + 200)}`);
        if (e.tags?.length) g(1000, `tags=${escText(e.tags.join(","))}`);
        real.push(...buf);
        return;
      }
    }
  };

  for (const e of doc.entities) if (e.kind === "dimension" && !e.bufferOf) ensureDim(e);
  for (const s of doc.symbols) for (const e of s.entities) if (e.kind === "dimension") ensureDim(e);

  // Blocks (symbols), with their own origin as the base point.
  g(0, "SECTION");
  g(2, "BLOCKS");
  for (const s of doc.symbols) {
    const name = blockNames.get(s.id)!;
    g(0, "BLOCK");
    g(8, "0");
    g(2, name);
    g(70, 0);
    g(10, X(s.origin.x));
    g(20, X(s.origin.y));
    g(30, 0);
    g(3, name);
    for (const c of s.entities) emit(c, "0");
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
  for (const e of doc.entities) if (!e.bufferOf) emit(e, layerNames.get(e.layerId) ?? "0");
  g(0, "ENDSEC");
  g(0, "EOF");
  return out.join("\r\n") + "\r\n";
}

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
  return new TextDecoder(ver >= 1021 ? "utf-8" : "windows-1252").decode(bytes);
}

type Pair = [number, string];

function pairs(text: string): Pair[] {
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
class Rec {
  /** POLYLINE only: its VERTEX records. */
  vertices?: Rec[];
  constructor(
    public type: string,
    public items: Pair[],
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
      else if (on && c === 1000) out.push(v);
    }
    return out;
  }
}

/**
 * Outer boundary path of a HATCH, read strictly after the path count (group 91) so the
 * elevation point (10/20/30) and the trailing seed points (after 98) are never vertices.
 */
function hatchBoundary(rec: Rec): { x: number; y: number }[][] {
  const it = rec.items;
  const start = it.findIndex(([c]) => c === 91);
  if (start < 0) return [];
  const loops: { x: number; y: number }[][] = [];
  for (let k = start + 1; k < it.length; k++) {
    if (it[k][0] === 98) break;
    if (it[k][0] !== 92) continue;
    const pts = hatchLoop(it, k);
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
function hatchLoop(it: [number, string][], i: number): { x: number; y: number }[] {
  const flags = parseInt(it[i][1], 10) || 0;
  i++;
  const pts: { x: number; y: number }[] = [];
  const stop = (c: number) => c === 92 || c === 97 || c === 75 || c === 98;
  if (flags & 2) {
    // Polyline path: 72 has-bulge, 73 closed, 93 count, then (10, 20[, 42]) per vertex.
    while (i < it.length && it[i][0] !== 93 && !stop(it[i][0])) i++;
    if (i >= it.length || it[i][0] !== 93) return pts;
    const n = parseInt(it[i]?.[1] ?? "0", 10) || 0;
    i++;
    while (i < it.length && pts.length < n && !stop(it[i][0])) {
      if (it[i][0] === 10) {
        const x = parseFloat(it[i][1]);
        const y = it[i + 1]?.[0] === 20 ? parseFloat(it[i + 1][1]) : 0;
        pts.push({ x, y });
      }
      i++;
    }
    return pts;
  }
  // Edge path: 93 edge count; each edge has a type (72). Lines and arcs are supported.
  while (i < it.length && it[i][0] !== 93 && !stop(it[i][0])) i++;
  const edges = parseInt(it[i]?.[1] ?? "0", 10) || 0;
  i++;
  for (let n = 0; n < edges && i < it.length; n++) {
    while (i < it.length && it[i][0] !== 72 && !stop(it[i][0])) i++;
    if (i >= it.length || it[i][0] !== 72) break;
    const type = parseInt(it[i]?.[1] ?? "0", 10);
    i++;
    const vals = new Map<number, number>();
    while (i < it.length && it[i][0] !== 72 && !stop(it[i][0])) {
      if (!vals.has(it[i][0])) vals.set(it[i][0], parseFloat(it[i][1]));
      i++;
    }
    if (type === 1) pts.push({ x: vals.get(10) ?? 0, y: vals.get(20) ?? 0 });
    else if (type === 2) {
      const [cx, cy, r] = [vals.get(10) ?? 0, vals.get(20) ?? 0, vals.get(40) ?? 0];
      const a0 = ((vals.get(50) ?? 0) * Math.PI) / 180;
      let a1 = ((vals.get(51) ?? 0) * Math.PI) / 180;
      const ccw = (vals.get(73) ?? 1) !== 0;
      if (ccw) while (a1 <= a0) a1 += TAU;
      else while (a1 >= a0) a1 -= TAU;
      const steps = 12;
      for (let s = 0; s < steps; s++) {
        const a = a0 + ((a1 - a0) * s) / steps;
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
    }
  }
  return pts;
}

/** Keep dimension text on one DXF line: backslash, CR and LF are escaped in XDATA. */
const escText = (t: string) => t.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
const unescText = (t: string) => t.replace(/\\([\\rn])/g, (_m, c: string) => (c === "n" ? "\n" : c === "r" ? "\r" : "\\"));

/** A DIMENSION written by another program, from the standard group codes. */
function standardDimension(rec: Rec, P: (x: number, y: number, flip?: boolean) => { x: number; y: number }, f: boolean) {
  const has = (code: number) => rec.items.some(([c]) => c === code);
  if (!has(13) || !has(14)) {
    const t = rec.num(70) & 7;
    if (t !== 3 && t !== 4 && t !== 5) return null;
  }
  const type = rec.num(70) & 7;
  const ang = rec.num(50);
  const text = has(1) ? rec.str(1).replace(/\\P/g, "\n") : undefined;
  const linePoint = P(rec.num(10), rec.num(20), f);
  const p1 = P(rec.num(13), rec.num(23), f);
  const p2 = P(rec.num(14), rec.num(24), f);
  const common = { refs: [null, null] as (null)[], linePoint, ...(text ? { textOverride: text } : {}) };
  if (type === 1) return { ...common, kind: "dimension" as const, dimType: "aligned" as const, points: [p1, p2] };
  if (type === 0 && Math.abs(((ang % 180) + 180) % 180 - 90) < 1) return { ...common, kind: "dimension" as const, dimType: "vertical" as const, points: [p1, p2] };
  if (type === 0) return { ...common, kind: "dimension" as const, dimType: "horizontal" as const, points: [p1, p2] };
  if (type === 3 || type === 4) {
    const q = has(15) ? P(rec.num(15), rec.num(25), f) : p1;
    const center = type === 4 ? linePoint : { x: (linePoint.x + q.x) / 2, y: (linePoint.y + q.y) / 2 };
    const edge = q;
    return { ...common, kind: "dimension" as const, dimType: type === 4 ? ("radius" as const) : ("diameter" as const), points: [center, edge], refs: [null, null], ...(type === 4 ? { linePoint: edge } : {}) };
  }
  if (type === 5) {
    if (!has(15)) return null;
    const v = P(rec.num(15), rec.num(25), f);
    return { kind: "dimension" as const, dimType: "angular" as const, points: [v, p1, v, p2], refs: [null, null, null, null], linePoint, ...(text ? { textOverride: text } : {}) };
  }
  if (type === 2) {
    if (!has(15) || !has(16)) return null;
    const p3 = P(rec.num(15), rec.num(25), f);
    const p4 = P(rec.num(16), rec.num(26), f);
    return { kind: "dimension" as const, dimType: "angular" as const, points: [p1, p2, p3, p4], refs: [null, null, null, null], linePoint, ...(text ? { textOverride: text } : {}) };
  }
  return null;
}

const unescapeText = (s: string) =>
  s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%[dD]/g, "°")
    .replace(/%%[pP]/g, "±")
    .replace(/%%[cC]/g, "⌀")
    .replace(/%%%/g, "%");

/** Strip MTEXT formatting codes; returns lines. */
function mtextLines(raw: string): string[] {
  const BS = "\u0001";
  const s = raw
    .replace(/\\\\/g, BS)
    .replace(/\\[Pp]/g, "\n")
    .replace(/\\[ACFHQTWfhcaqtw][^;]*;/g, "")
    .replace(/\\[LlOoKk]/g, "")
    .replace(/\\S([^^;]*)\^([^;]*);/g, "$1/$2")
    .replace(/[{}]/g, "")
    .replaceAll(BS, "\\");
  return unescapeText(s).split("\n");
}

export interface DxfImportResult {
  doc: CadDocument;
  warnings: string[];
  /** Entities read, by DXF type. */
  counts: Record<string, number>;
}

export function importDxf(text: string, opts: { units?: UnitSystem } = {}): DxfImportResult {
  const ps = pairs(text);
  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  const skipped: Record<string, number> = {};

  // Split into sections.
  const sections = new Map<string, Pair[]>();
  for (let i = 0; i < ps.length; i++) {
    if (ps[i][0] === 0 && ps[i][1] === "SECTION" && ps[i + 1]?.[0] === 2) {
      const name = ps[i + 1][1];
      const start = i + 2;
      let j = start;
      while (j < ps.length && !(ps[j][0] === 0 && ps[j][1] === "ENDSEC")) j++;
      sections.set(name, ps.slice(start, j));
      i = j;
    }
  }

  // Units.
  const header = sections.get("HEADER") ?? [];
  const hv = (name: string) => {
    const i = header.findIndex(([c, v]) => c === 9 && v === name);
    return i >= 0 ? header[i + 1]?.[1] : undefined;
  };
  const insunits = hv("$INSUNITS") !== undefined ? parseInt(hv("$INSUNITS")!, 10) : undefined;
  const measurement = hv("$MEASUREMENT") !== undefined ? parseInt(hv("$MEASUREMENT")!, 10) : undefined;
  const UNIT_MM: Record<number, number> = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 };
  let k = 1;
  let units: UnitSystem = opts.units ?? "mm";
  if (insunits && UNIT_MM[insunits]) {
    k = UNIT_MM[insunits];
    if (!opts.units) units = insunits === 1 ? "architectural" : insunits === 2 ? "engineering" : insunits === 5 ? "cm" : insunits === 6 ? "m" : "mm";
  } else if (measurement === 0) {
    k = 25.4;
    if (!opts.units) units = "architectural";
    warnings.push("The file doesn't state its units; imperial (inches) assumed from $MEASUREMENT.");
  } else if (opts.units) {
    k = opts.units === "architectural" || opts.units === "inches" || opts.units === "feet" || opts.units === "engineering" ? (opts.units === "feet" || opts.units === "engineering" ? 304.8 : 25.4) : opts.units === "cm" ? 10 : opts.units === "m" ? 1000 : 1;
  } else {
    warnings.push("The file doesn't state its units; millimetres assumed.");
  }

  // Layers.
  const layers: Layer[] = [];
  const layerByName = new Map<string, Layer>();
  const ensureLayer = (name: string) => {
    const key = name || "0";
    let l = layerByName.get(key.toUpperCase());
    if (!l) {
      l = { id: `dxf-layer-${layers.length + 1}`, name: key, visible: true, locked: false, scale: 1 };
      layers.push(l);
      layerByName.set(key.toUpperCase(), l);
    }
    return l;
  };
  const tables = sections.get("TABLES") ?? [];
  for (const rec of records(tables)) {
    if (rec.type !== "LAYER") continue;
    const l = ensureLayer(rec.str(2, "0"));
    const c = rec.num(62, 7);
    l.visible = c >= 0;
    const hex = aciToHex(c);
    if (hex && hex !== "#000000") l.color = hex;
    const dash = DXF_TO_DASH[rec.str(6).toUpperCase()];
    if (dash) l.dash = dash;
    if (rec.num(70) & 1) l.frozen = true;
    if (rec.num(70) & 4) l.locked = true;
    if (rec.items.some(([c]) => c === 370)) {
      const w = rec.num(370);
      if (w > 0) l.lineWeight = w / 100;
    }
    if (rec.items.some(([c]) => c === 290) && rec.num(290) === 0) l.plot = false;
    const sc = rec.temari().find((t) => t.startsWith("scale="));
    if (sc) {
      const v = Number(sc.slice(6));
      if (Number.isFinite(v) && v > 0) l.scale = v;
    }
    const nm = rec.temari().find((t) => t.startsWith("name="));
    if (nm && nm.length > 5) l.name = unescText(nm.slice(5));
    const col = rec.temari().find((t) => /^color=#[0-9a-fA-F]{6}$/.test(t));
    if (col) l.color = col.slice(6);
  }
  ensureLayer("0");

  let nid = 0;
  let wallSkip = 0;
  const id = () => `dxf${(nid++).toString(36)}`;
  const P = (x: number, y: number, flip = false) => ({ x: (flip ? -x : x) * k, y: y * k });

  const style = (rec: Rec): Entity["style"] | undefined => {
    const st: NonNullable<Entity["style"]> = {};
    const c = rec.num(62, 256);
    if (c !== 256 && c !== 0) {
      const hex = aciToHex(c);
      if (hex) st.color = hex;
    }
    const lt = DXF_TO_DASH[rec.str(6).toUpperCase()];
    if (lt) st.dash = lt;
    const ending = (v: string): v is LineEnding => v === "arrow" || v === "open" || v === "tick" || v === "dot";
    for (const t of rec.temari()) {
      const start = t.slice(6);
      const end = t.slice(4);
      if (t.startsWith("start=") && ending(start)) st.startEnding = start;
      if (t.startsWith("end=") && ending(end)) st.endEnding = end;
      if (t.startsWith("fill=") && t.length > 5) st.fill = t.slice(5);
      if (/^color=#[0-9a-fA-F]{6}$/.test(t)) st.color = t.slice(6);
    }
    return Object.keys(st).length ? st : undefined;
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
    if (rec.type === "POINT" && rec.temari().includes("role=wall")) {
      const tags = rec.temari();
      const n = Number(tags.find((t) => t.startsWith("n="))?.slice(2));
      const json = tags.filter((t) => t.startsWith("wall=")).map((t) => t.slice(5)).join("");
      try {
        const w = JSON.parse(json) as { a: number[]; b: number[]; t: number; j: string; o: { at: number; w: number; s?: string; h: number; f: number }[]; st?: Entity["style"]; as?: { name: string; layers: unknown[] } };
        if (!rec.flip && Number.isInteger(n) && n >= 0 && w.a.length === 2 && w.b.length === 2 && w.t > 0 && ["center", "left", "right"].includes(w.j)) {
          wallSkip = n;
          out.push({
            id: id(),
            layerId,
            kind: "wall",
            a: P(w.a[0], w.a[1]),
            b: P(w.b[0], w.b[1]),
            thickness: w.t * k,
            justify: w.j as "center" | "left" | "right",
            ...(w.o.length ? { openings: w.o.map((o) => ({ id: `op${(nid++).toString(36)}`, at: o.at * k, width: o.w * k, ...(o.s && o.s.startsWith("builtin:") ? { symbolId: o.s } : {}), ...(o.h ? { hingeFlip: true } : {}), ...(o.f ? { swingFlip: true } : {}) })) } : {}),
            ...(w.st ? { style: w.st } : {}),
            ...(w.as && typeof w.as.name === "string" && Array.isArray(w.as.layers) ? { assembly: w.as as unknown as WallEntity["assembly"] } : {}),
          });
          counts.WALL = (counts.WALL ?? 0) + 1;
          return;
        }
      } catch {
        /* a damaged marker: fall back to the plain geometry that follows it */
      }
      return;
    }
    if (rec.type === "TEXT" && rec.temari().includes("role=room")) {
      const tags = rec.temari();
      try {
        const r = JSON.parse(tags.filter((t) => t.startsWith("room=")).map((t) => t.slice(5)).join("")) as { nm: string; sd: number[]; sa: number; ar?: number; tx: string };
        const n = Number(tags.find((t) => t.startsWith("n="))?.slice(2));
        if (typeof r.nm === "string" && r.sd?.length === 2 && typeof r.tx === "string" && Number.isInteger(n) && n >= 1) {
          const h72 = rec.num(72);
          const f = rec.flip;
          const anchor = textUsesAlignPt(rec) ? P(rec.num(11), rec.num(21), f) : P(rec.num(10), rec.num(20), f);
          const lid = layers.find((l) => l.id === layerId)?.scale || 1;
          wallSkip = n - 1;
          counts.TEXT = (counts.TEXT ?? 0) + 1;
          out.push({
            id: id(),
            layerId,
            ...(style(rec) ? { style: style(rec) } : {}),
            kind: "text",
            position: anchor,
            text: r.tx,
            height: (textHeight(rec) * k) / 0.72 / lid,
            rotation: f ? normAngle(Math.PI - (rec.num(50) * Math.PI) / 180) : (rec.num(50) * Math.PI) / 180,
            align: h72 === 1 || h72 === 4 ? "center" : h72 === 2 ? "right" : "left",
            room: { name: r.nm, seed: P(r.sd[0], r.sd[1], f), ...(r.sa ? {} : { showArea: false }), ...(typeof r.ar === "number" ? { area: r.ar } : {}) },
          });
          return;
        }
      } catch {
        /* damaged tag: fall through to plain text */
      }
    }
    if (rec.temari().includes("role=ending")) return;
    const base = { id: id(), layerId, ...(style(rec) ? { style: style(rec) } : {}) };
    // DXF text heights are model size; a text entity stores paper mm that its layer's scale multiplies.
    const textScale = (lid: string) => layers.find((l) => l.id === lid)?.scale || 1;
    const f = rec.flip;
    counts[rec.type] = (counts[rec.type] ?? 0) + 1;
    switch (rec.type) {
      case "LINE":
        out.push({ ...base, kind: "line", a: P(rec.num(10), rec.num(20), f), b: P(rec.num(11), rec.num(21), f) });
        return;
      case "CIRCLE":
        {
          const r = rec.num(40) * k;
          if (!(r > 0)) return degenerate();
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
        const v = rec.vertices ?? [];
        const closed = (rec.num(70) & 1) === 1;
        if (v.length < 2) return degenerate();
        const pts = v.map((r) => P(r.num(10), r.num(20), f));
        if (rec.temari().includes("role=hole")) {
          // A hole belongs to the closed polyline just before it, so a following HATCH still fills that one.
          const prev = out[out.length - 1];
          if (pts.length < 3 || prev?.kind !== "polyline" || !prev.closed) return degenerate();
          out[out.length - 1] = { ...prev, holes: [...(prev.holes ?? []), pts] };
          counts.POLYLINE--;
          if (!counts.POLYLINE) delete counts.POLYLINE;
          return;
        }
        const bulges = v.map((r) => (f ? -1 : 1) * r.num(42));
        out.push({ ...base, kind: "polyline", points: pts, closed, ...(bulges.some((b) => b) ? { bulges } : {}) });
        return;
      }
      case "ELLIPSE": {
        const c = P(rec.num(10), rec.num(20), f);
        let mx = rec.num(11) * k;
        const my = rec.num(21) * k;
        if (f) mx = -mx;
        const ratio = rec.num(40, 1);
        let s = rec.num(41, 0);
        let e = rec.num(42, TAU);
        if (f) [s, e] = [-e, -s];
        const rx = Math.hypot(mx, my);
        if (!(rx > 0 && ratio > 0)) return degenerate();
        const full = Math.abs(normAngle(e - s)) < 1e-9 || Math.abs(e - s - TAU) < 1e-9;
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
          const pts = ctrl.map((p) => P(p.x, p.y, f));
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
        if (fit.length >= 2) out.push({ ...base, kind: "spline", mode: "interpolated", points: fit.map((p) => P(p.x, p.y, f)), closed: closed && fit.length >= 3 });
        else return degenerate();
        return;
      }
      case "XLINE":
      case "RAY": {
        const d = { x: rec.num(11) * (f ? -1 : 1), y: rec.num(21) };
        if (Math.hypot(d.x, d.y) > 0) out.push({ ...base, kind: "guide", point: P(rec.num(10), rec.num(20), f), dir: d });
        return;
      }
      case "TEXT": {
        const h72 = rec.num(72);
        const anchor = textUsesAlignPt(rec) ? P(rec.num(11), rec.num(21), f) : P(rec.num(10), rec.num(20), f);
        const align = h72 === 1 || h72 === 4 ? "center" : h72 === 2 ? "right" : "left";
        out.push({ ...base, kind: "text", position: anchor, text: unescapeText(rec.str(1)), height: (textHeight(rec) * k) / 0.72 / textScale(layerId), rotation: f ? normAngle(Math.PI - (rec.num(50) * Math.PI) / 180) : (rec.num(50) * Math.PI) / 180, align });
        return;
      }
      case "MTEXT": {
        const raw = rec.items.filter(([c]) => c === 3).map(([, v]) => v).join("") + rec.str(1);
        const lines = mtextLines(raw);
        const h = (textHeight(rec) * k) / 0.72;
        const rot = rec.items.some(([c]) => c === 11)
          ? Math.atan2(rec.num(21), f ? -rec.num(11) : rec.num(11))
          : f
            ? normAngle(Math.PI - (rec.num(50) * Math.PI) / 180)
            : (rec.num(50) * Math.PI) / 180;
        const att = rec.num(71, 1);
        const align = [2, 5, 8].includes(att) ? "center" : [3, 6, 9].includes(att) ? "right" : "left";
        const p0 = P(rec.num(10), rec.num(20), f);
        // First baseline sits about one cap height below a top-attached insertion point.
        const top = att <= 3 ? 0.72 * h : att <= 6 ? (0.72 * h - (lines.length - 1) * 1.4 * h) / 2 : -(lines.length - 1) * 1.4 * h;
        lines.forEach((ln, i) => {
          if (!ln.trim()) return;
          const dy = top + i * 1.4 * h;
          out.push({ ...base, id: i ? id() : base.id, kind: "text", position: { x: p0.x + Math.sin(rot) * dy, y: p0.y - Math.cos(rot) * dy }, text: ln, height: h / textScale(layerId), rotation: rot, align });
        });
        return;
      }
      case "SOLID": {
        const p = [10, 11, 12, 13].map((c) => P(rec.num(c), rec.num(c + 10), f));
        // SOLID corner order is 1-2-4-3.
        const poly = [p[0], p[1], p[3], p[2]].filter((q, i, a) => i === 0 || q.x !== a[i - 1].x || q.y !== a[i - 1].y);
        if (poly.length < 3) return degenerate();
        out.push({ ...base, kind: "polygon", points: poly, style: { ...base.style, fill: "solid" } });
        return;
      }
      case "INSERT": {
        const name = rec.str(2);
        if (!blocks.has(name)) {
          warnings.push(`Block "${name}" is missing; one insert skipped.`);
          return;
        }
        let sx = rec.num(41, 1);
        const sy = rec.num(42, 1);
        if (sx === 0 || sy === 0) return degenerate();
        let rot = (rec.num(50) * Math.PI) / 180;
        if (f) {
          sx = -sx;
          rot = normAngle(-rot);
        }
        out.push({ ...base, kind: "symbol", symbolId: blockId(name), position: P(rec.num(10), rec.num(20), f), rotation: rot, scaleX: sx, scaleY: sy });
        return;
      }
      case "HATCH": {
        const tags = rec.temari();
        const pattern = rec.str(2, "SOLID");
        const fill = pattern.toUpperCase() === "SOLID" ? "solid" : pattern.toLowerCase();
        if (tags.includes("role=pattern")) {
          const prev = out[out.length - 1];
          // A pattern trails the shape it fills. An exploded wall or double line trails loose lines and arcs,
          // which can't carry a fill: those fall through and come back as their own filled polygon.
          const fillable = prev && (prev.kind === "polygon" || prev.kind === "rect" || prev.kind === "circle" || prev.kind === "ellipse" || (prev.kind === "polyline" && prev.closed));
          if (fillable) {
            // Keep a fill restored from the entity's own note (gray25, gray50, ...).
            if (!prev.style?.fill) prev.style = { ...prev.style, fill };
            return;
          }
        }
        const loops = hatchBoundary(rec);
        if (loops.length) {
          const rings = loops.map((l) => l.map((q) => P(q.x, q.y, f)));
          if (rings.length > 1) out.push({ ...base, kind: "polyline", points: rings[0], closed: true, holes: rings.slice(1), style: { ...base.style, fill } });
          else out.push({ ...base, kind: "polygon", points: rings[0], style: { ...base.style, fill } });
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
        if (known && points.length) {
          const lp = tags.find((t) => t.startsWith("lp="))?.slice(3) ?? "0,0";
          const [lx, ly] = lp.split(",").map(Number);
          const rawText = tags.find((t) => t.startsWith("text="))?.slice(5);
          const text = rawText === undefined ? undefined : unescText(rawText);
          const shift = tags.find((t) => t.startsWith("shift="))?.slice(6);
          let textShift: { x: number; y: number } | undefined;
          if (shift) {
            const [sx, sy] = shift.split(",").map(Number);
            if (Number.isFinite(sx) && Number.isFinite(sy)) textShift = P(sx, sy, f);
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
          });
          return;
        }
        const standard = standardDimension(rec, P, f);
        if (standard) {
          out.push({ ...base, ...standard });
          return;
        }
        // No definition we understand: use the anonymous block's picture.
        const blk = blocks.get(rec.str(2));
        const name = rec.str(2);
        if (blk && !seenBlocks.has(name)) {
          // An anonymous block that draws itself would recurse forever: each block is entered once per chain.
          seenBlocks.add(name);
          // wallSkip counts records of the current list; the block's own list must not leak into (or eat from) ours.
          const savedSkip = wallSkip;
          wallSkip = 0;
          try {
            for (const r of blk.recs) convert(r, layerId, out, blocks, seenBlocks);
          } finally {
            wallSkip = savedSkip;
            seenBlocks.delete(name);
          }
        } else skipped.DIMENSION = (skipped.DIMENSION ?? 0) + 1;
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
  let cur: BlockRec | null = null;
  for (const rec of records(sections.get("BLOCKS") ?? [])) {
    if (rec.type === "BLOCK") cur = { name: rec.str(2), base: { x: rec.num(10), y: rec.num(20) }, recs: [] };
    else if (rec.type === "ENDBLK") {
      if (cur) blocks.set(cur.name, cur);
      cur = null;
    } else if (cur) cur.recs.push(rec);
  }
  const blockIds = new Map<string, Id>();
  const blockId = (name: string) => {
    let v = blockIds.get(name);
    if (!v) {
      v = `dxf-block-${blockIds.size + 1}`;
      blockIds.set(name, v);
    }
    return v;
  };

  const entities: Entity[] = [];
  for (const rec of records(sections.get("ENTITIES") ?? [])) {
    const before = entities.length;
    convert(rec, ensureLayer(rec.str(8, "0")).id, entities, blocks);
    // Semantic tags ride along as TEMARICAD extended data (`tags=a,b`).
    const t = rec.temari().find((x) => x.startsWith("tags="));
    if (t && entities.length > before) {
      const list = unescText(t.slice(5)).split(",").map((x) => x.trim()).filter(Boolean);
      if (list.length) for (let i = before; i < entities.length; i++) entities[i] = { ...entities[i], tags: list };
    }
  }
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
      wallSkip = 0;
      for (const r of blk.recs) convert(r, ensureLayer(r.str(8, "0")).id, ents, blocks);
      symbols.push({ id: blockId(name), name: name.startsWith("*") ? `Block ${name.slice(1)}` : name, origin: { x: blk.base.x * k, y: blk.base.y * k }, entities: ents });
    }
  }

  const skippedList = Object.entries(skipped).map(([t, n]) => `${n} ${t}`);
  if (skippedList.length) warnings.push(`Not imported: ${skippedList.join(", ")}.`);
  const doc: CadDocument = {
    version: DOCUMENT_VERSION,
    units,
    standard: "ANSI",
    layers,
    activeLayerId: layers[0].id,
    entities,
    symbols,
  };
  return { doc, warnings, counts };
}

/** Group a section's pairs into entity/table records; POLYLINE collects its VERTEXes. */
function records(ps: Pair[]): (Rec & { vertices?: Rec[] })[] {
  const out: (Rec & { vertices?: Rec[] })[] = [];
  let cur: (Rec & { vertices?: Rec[] }) | null = null;
  let poly: (Rec & { vertices?: Rec[] }) | null = null;
  for (const [c, v] of ps) {
    if (c === 0) {
      if (v === "VERTEX" && poly) {
        cur = new Rec(v, []);
        poly.vertices!.push(cur);
        continue;
      }
      if (v === "SEQEND" && poly) {
        poly = null;
        cur = new Rec(v, []); // swallow its codes
        continue;
      }
      cur = new Rec(v, []);
      if (v === "POLYLINE") {
        cur.vertices = [];
        poly = cur;
      }
      out.push(cur);
      continue;
    }
    cur?.items.push([c, v]);
  }
  return out.filter((r) => r.type !== "SEQEND" && r.type !== "TABLE" && r.type !== "ENDTAB");
}
