// Canvas drawing of entities and overlay marks. All points go through the
// camera in float64; the canvas only ever sees screen pixels.
import { paintOf } from "../kernel/materials";
import { canvasPaint } from "./materialPaint";
import type { BBox, CadDocument, DimensionEntity, Entity, Layer, Layout, PaperViewport, SymbolDef, Id, UnitSystem } from "../kernel/types";
import { type DimStyle, dimGeometry } from "../kernel/dimensions";
import { TEXT_FONT, cssFont, faceOf } from "../kernel/fonts";
import { LINE_HEIGHT, shownText, textLines, textWidth } from "../kernel/textMetrics";
import { type GripCtx, gripsOf } from "../kernel/handles";
import { hasLayerOverrides, layersForViewport } from "../kernel/viewportLayers";
import { entityHatch, hatchScale, outlineOf, patternById, symbolFill } from "../kernel/hatch";
import { wallLayerFills } from "../kernel/wallSolver";
import { drawnWith, type Prim, type PrimContext, type SymbolPart, entityBBox, flattenPrim, paintSymbol, primsOf, symbolTexts } from "../kernel/prims";
import type { Vec2 } from "../kernel/vec";
import { calloutLine } from "../kernel/callout";
import { type Cover, hasOutline, isCover, placedCover, isPicture } from "../kernel/cover";
import { type PictureEntity, pictureBox, pictureRings } from "../kernel/picture";
import { endingKind, endingOutline, pathEnds, endingSize } from "../kernel/endings";
import { effectiveDash, effectivePen } from "../kernel/linetype";
import { type Camera, viewBox, worldToScreen } from "./camera";
import { scaleLinesAt } from "../state/scaleLines";
import { type PlottedAt, layoutTitle, titleBlockLocal } from "../state/titleBlock";
import { activeScale, layoutPaper, onSheet, paperLayers, sheetPages } from "../state/sheetModel";

export const DASH_PATTERNS: Record<string, number[]> = {
  solid: [],
  dashed: [8, 4],
  dotted: [1.5, 3],
  dashdot: [10, 3, 2, 3],
  center: [16, 4, 4, 4],
  hidden: [5, 3],
};

export interface Theme {
  paper: string;
  /** The area outside the page, like the gray pasteboard around a Claris drawing. */
  pasteboard: string;
  ink: string;
  grid: string;
  gridMajor: string;
  guide: string;
  select: string;
  preview: string;
  snap: string;
  axis: string;
}

export const CLASSIC: Theme = {
  paper: "#ffffff",
  pasteboard: "#c4c4c4",
  ink: "#000000",
  grid: "#d8d8d8",
  gridMajor: "#b0b0b0",
  guide: "#3a7bd5",
  select: "#000000",
  preview: "#000000",
  snap: "#d6001c",
  axis: "#9a9a9a",
};

/** Paper pen weight (mm) at 96 dpi, ignoring zoom. Prefer the zoom-aware width in strokeEntity. */
export const penPx = (mm = 0.25) => Math.max(1, (mm * 96) / 25.4);

export interface PageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function setupCanvas(canvas: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return ctx;
}

// ---------------------------------------------------------------- grid

/** Is a length a whole number of 1/16 inches (i.e. an imperial grid)? */
const isImperial = (mm: number) => Math.abs(mm / (25.4 / 16) - Math.round(mm / (25.4 / 16))) < 1e-9;

/**
 * Displayed grid step: the snap spacing times the smallest multiplier that keeps
 * lines at least `minPx` apart, so grid lines always land on snap points.
 */
export function displayGridStep(base: number, zoom: number, minPx = 12): { step: number; major: number } {
  if (!Number.isFinite(base) || !Number.isFinite(zoom) || base <= 0 || zoom <= 0) return { step: 1, major: 10 };
  const imperial = isImperial(base);
  const mults = imperial ? [1, 2, 4, 12, 24, 48, 120, 240, 480, 1200] : [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  let step = base * mults[mults.length - 1];
  for (const m of mults) {
    if (base * m * zoom >= minPx) {
      step = base * m;
      break;
    }
  }
  while (step * zoom < minPx) step *= 10;
  const inchBased = imperial && Math.abs(304.8 / step - Math.round(304.8 / step)) < 1e-9 && step < 304.8;
  return { step, major: inchBased ? 304.8 : step * 10 };
}

function pageScreenRect(cam: Camera, p: PageRect) {
  const a = worldToScreen(cam, { x: p.x, y: p.y + p.h });
  const b = worldToScreen(cam, { x: p.x + p.w, y: p.y });
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/**
 * Pasteboard, white pages, then the grid (clipped to the pages when a sheet is given).
 * `pages` are model-space rectangles; omit them to fill the whole view with paper.
 */
export function drawGrid(ctx: CanvasRenderingContext2D, cam: Camera, theme: Theme, base: number, visible: boolean, pages?: PageRect[]) {
  ctx.fillStyle = pages?.length ? theme.pasteboard : theme.paper;
  ctx.fillRect(0, 0, cam.width, cam.height);
  if (pages?.length) {
    ctx.fillStyle = "#8c8c8c";
    for (const p of pages) {
      const r = pageScreenRect(cam, p);
      ctx.fillRect(r.x + 4, r.y + 4, r.w, r.h);
    }
    ctx.fillStyle = theme.paper;
    for (const p of pages) {
      const r = pageScreenRect(cam, p);
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
  }
  if (visible && base > 0) {
    const { step, major } = displayGridStep(base, cam.zoom, 12);
    const vb = viewBox(cam);
    ctx.save();
    if (pages?.length) {
      ctx.beginPath();
      for (const p of pages) {
        const r = pageScreenRect(cam, p);
        ctx.rect(r.x, r.y, r.w, r.h);
      }
      ctx.clip();
    }
    const draw = (s: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const x0 = Math.ceil(vb.minX / s) * s;
      for (let x = x0, n = 0; x <= vb.maxX && n < 5000; x += s, n++) {
        if (x + s <= x) break;
        const sx = Math.round(worldToScreen(cam, { x, y: 0 }).x) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, cam.height);
      }
      const y0 = Math.ceil(vb.minY / s) * s;
      for (let y = y0, n = 0; y <= vb.maxY && n < 5000; y += s, n++) {
        if (y + s <= y) break;
        const sy = Math.round(worldToScreen(cam, { x: 0, y }).y) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(cam.width, sy);
      }
      ctx.stroke();
    };
    draw(step, theme.grid);
    if (Number.isFinite(major) && major * cam.zoom > 40) draw(major, theme.gridMajor);
    ctx.restore();
  }
  if (pages?.length) {
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const p of pages) {
      const r = pageScreenRect(cam, p);
      ctx.rect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, Math.round(r.w), Math.round(r.h));
    }
    ctx.stroke();
  }
  // Origin cross — the lower-left corner of page 1.
  const o = worldToScreen(cam, { x: 0, y: 0 });
  ctx.strokeStyle = theme.axis;
  ctx.beginPath();
  ctx.moveTo(Math.round(o.x) + 0.5, o.y - 10);
  ctx.lineTo(Math.round(o.x) + 0.5, o.y + 10);
  ctx.moveTo(o.x - 10, Math.round(o.y) + 0.5);
  ctx.lineTo(o.x + 10, Math.round(o.y) + 0.5);
  ctx.stroke();
}

// ---------------------------------------------------------------- entities

/** Add a primitive's outline to the current path. */
export function tracePrim(ctx: CanvasRenderingContext2D, cam: Camera, p: Prim) {
  switch (p.t) {
    case "seg": {
      const a = worldToScreen(cam, p.a);
      const b = worldToScreen(cam, p.b);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      return;
    }
    case "arc": {
      const c = worldToScreen(cam, p.c);
      const r = p.r * cam.zoom;
      if (r > 1e5) {
        // Huge on-screen radius: canvas arc precision breaks down; draw the visible part as a polyline.
        const { pts } = flattenPrim(p, 0.25 / cam.zoom);
        pts.forEach((q, i) => {
          const s = worldToScreen(cam, q);
          if (i === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        return;
      }
      // y flips, so world CCW is screen anticlockwise with negated angles.
      const s = { x: c.x + r * Math.cos(-p.start), y: c.y + r * Math.sin(-p.start) };
      ctx.moveTo(s.x, s.y);
      ctx.arc(c.x, c.y, r, -p.start, -(p.start + p.sweep), true);
      return;
    }
    case "ell": {
      const c = worldToScreen(cam, p.c);
      const start = worldToScreen(cam, {
        x: p.c.x + p.rx * Math.cos(p.start) * Math.cos(p.rot) - p.ry * Math.sin(p.start) * Math.sin(p.rot),
        y: p.c.y + p.rx * Math.cos(p.start) * Math.sin(p.rot) + p.ry * Math.sin(p.start) * Math.cos(p.rot),
      });
      ctx.moveTo(start.x, start.y);
      ctx.ellipse(c.x, c.y, p.rx * cam.zoom, p.ry * cam.zoom, -p.rot, -p.start, -(p.start + p.sweep), true);
      return;
    }
    case "xline": {
      const far = (Math.hypot(cam.width, cam.height) / cam.zoom) * 2 + Math.hypot(p.p.x - cam.cx, p.p.y - cam.cy);
      const a = worldToScreen(cam, { x: p.p.x - p.d.x * far, y: p.p.y - p.d.y * far });
      const b = worldToScreen(cam, { x: p.p.x + p.d.x * far, y: p.p.y + p.d.y * far });
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      return;
    }
    case "curve": {
      p.pts.forEach((q, i) => {
        const s = worldToScreen(cam, q);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      return;
    }
  }
}

export interface DrawContext {
  cam: Camera;
  theme: Theme;
  layers: Map<Id, Layer>;
  symbols: PrimContext;
  /** Show pen weights at their paper width (otherwise every line is a hairline). */
  showWeights: boolean;
  dimStyle: DimStyle;
  units: UnitSystem;
  /**
   * Screen pixels per paper millimetre. Set while drawing through a paper-space
   * viewport so a pen stays the same thickness in every viewport. Absent in model space.
   */
  paperZoom?: number;
  /** Leave out the padlock drawn on locked entities (exports: it is an editing aid, not part of the drawing). */
  hideLocks?: boolean;
  /** A placed picture's file, read; "loading" while it is being read, undefined when it is missing. See `pictureReader`. */
  picture?: (file: string) => HTMLImageElement | "loading" | undefined;
}

/** The files of the pictures of the open drawing, as images. */
const placed = new Map<string, HTMLImageElement>();

/** Finds pictures to draw. `again` is called when one that wasn't read yet is. */
export function pictureReader(doc: CadDocument, again: () => void): DrawContext["picture"] {
  const files = doc.pictures;
  if (!files) return undefined;
  const wanted = new Set(Object.values(files));
  for (const url of placed.keys()) if (!wanted.has(url)) placed.delete(url);
  return (file) => {
    const url = Object.hasOwn(files, file) ? files[file] : undefined;
    if (!url) return undefined;
    let img = placed.get(url);
    if (!img) {
      img = new Image();
      img.src = url;
      placed.set(url, img);
    }
    if (!img.complete) {
      img.addEventListener("load", again, { once: true });
      img.addEventListener("error", again, { once: true });
      return "loading";
    }
    return img.naturalWidth ? img : undefined;
  };
}

/** Read every picture of the drawing first, for a drawing that is made once. */
export async function picturesRead(doc: CadDocument): Promise<DrawContext["picture"]> {
  const read = pictureReader(doc, () => {});
  if (read)
    for (const file of Object.keys(doc.pictures!)) {
      read(file);
      await placed.get(doc.pictures![file])?.decode().catch(() => {});
    }
  return read;
}

export function strokeEntity(ctx: CanvasRenderingContext2D, e: Entity, dc: DrawContext, override?: { color?: string; width?: number; dash?: number[] }, prims?: Prim[]) {
  if (e.kind === "dimension") return drawDimension(ctx, e, dc, override?.color);
  if (e.kind === "text") {
    const line = calloutLine(e, dc.layers.get(e.layerId)?.scale ?? 1);
    if (line) strokeEntity(ctx, line, dc, override);
    return drawText(ctx, e, dc, override?.color);
  }
  const layer = dc.layers.get(e.layerId);
  const isGuide = e.kind === "guide";
  ctx.strokeStyle = override?.color || (isGuide ? dc.theme.guide : (e.style?.color || layer?.color || dc.theme.ink));
  // Pen weight is a paper size. On screen it grows and shrinks with the zoom, the way a printed line would.
  const paperPx = effectivePen(e.style?.penWeight, layer?.lineWeight) * (dc.paperZoom ?? dc.cam.zoom * (layer?.scale ?? 1));
  ctx.lineWidth = override?.width ?? (!isGuide && dc.showWeights ? Math.max(0.75, paperPx) : 1);
  const dashName = effectiveDash(e.style?.dash, dc.layers.get(e.layerId)?.dash);
  ctx.setLineDash(override?.dash ?? (isGuide ? [4, 4] : (DASH_PATTERNS[dashName] ?? [])));
  ctx.beginPath();
  for (const p of prims ?? primsOf(e, dc.symbols)) tracePrim(ctx, dc.cam, p);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawEndings(ctx: CanvasRenderingContext2D, e: Entity, dc: DrawContext) {
  if (e.kind === "text") {
    const line = calloutLine(e, dc.layers.get(e.layerId)?.scale ?? 1);
    if (line) drawEndings(ctx, line, dc);
    return;
  }
  if (!e.style?.startEnding && !e.style?.endEnding) return;
  const k = dc.layers.get(e.layerId)?.scale ?? 1;
  const size = endingSize(e) * k;
  const color = e.style?.color || dc.layers.get(e.layerId)?.color || dc.theme.ink;
  for (const end of pathEnds(e)) {
    const kind = endingKind(e, end.at);
    if (!kind) continue;
    const shape = endingOutline(end.tip, end.dir, kind, size, e.style?.slimEnding);
    ctx.beginPath();
    shape.pts.forEach((p, i) => {
      const s = worldToScreen(dc.cam, p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    if (shape.fill) {
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    } else {
      ctx.strokeStyle = color;
      // Same pen as the line the ending sits on.
      const layer = dc.layers.get(e.layerId);
      const paperPx = effectivePen(e.style?.penWeight, layer?.lineWeight) * (dc.paperZoom ?? dc.cam.zoom * (layer?.scale ?? 1));
      ctx.lineWidth = dc.showWeights ? Math.max(0.75, paperPx) : 1;
      ctx.stroke();
    }
  }
}

export function drawEntities(ctx: CanvasRenderingContext2D, entities: Iterable<Entity>, dc: DrawContext) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const inBlocks = drawnWith(dc.symbols, dc.layers.values(), (l) => !l.visible || l.frozen === true || (dc.hideLocks === true && l.plot === false));
  for (const e of entities) {
    const layer = dc.layers.get(e.layerId);
    if (layer && (!layer.visible || layer.frozen)) continue;
    if (e.style?.fill) fillEntity(ctx, e, dc);
    if (isCover(e)) drawCover(ctx, e, dc);
    if (e.kind === "wall" && e.assembly) for (const v of wallLayerFills(e, outlineOf(e, dc.symbols))) fillEntity(ctx, v, dc);
    if (e.kind === "symbol") paintSymbol(e, inBlocks, (part) => fillSymbolPart(ctx, e, part, dc), (prims, as) => strokeEntity(ctx, as, dc, undefined, prims));
    else if (hasOutline(e)) strokeEntity(ctx, e, dc);
    drawEndings(ctx, e, dc);
    if (e.locked && !dc.hideLocks) {
      const b = entityBBox(e, dc.symbols);
      if (b) {
        const c = worldToScreen(dc.cam, { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
        ctx.strokeStyle = "#000";
        ctx.lineWidth = 1;
        ctx.strokeRect(c.x - 3, c.y - 4, 6, 5);
        ctx.beginPath();
        ctx.arc(c.x, c.y - 4, 2, Math.PI, 0);
        ctx.stroke();
      }
    }
    if (e.kind === "symbol")
      for (const t of symbolTexts(e, inBlocks)) {
        strokeEntity(ctx, t, dc, { color: t.style?.color || e.style?.color });
        drawEndings(ctx, t, dc);
      }
  }
}

/** Fill of one shape in a symbol (patterns at the instance's layer scale). */
function fillSymbolPart(ctx: CanvasRenderingContext2D, inst: Extract<Entity, { kind: "symbol" }>, part: SymbolPart, dc: DrawContext) {
  if (isCover(part.e)) return drawCover(ctx, placedCover(inst, { ...part, e: part.e }), dc);
  const shape = symbolFill(inst, part, part.color || dc.layers.get(inst.layerId)?.color || dc.theme.ink, dc.symbols);
  if (shape) fillEntity(ctx, shape, dc);
}

function drawPicture(ctx: CanvasRenderingContext2D, e: PictureEntity, dc: DrawContext) {
  const trace = (rings: Vec2[][]) => {
    ctx.beginPath();
    for (const r of rings) r.forEach((p, i) => {
      const s = worldToScreen(dc.cam, p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
  };
  const rings = pictureRings(e);
  const frame = () => {
    if (!e.picture.frame || !e.picture.clip) return; // the frame of a whole picture is drawn as its outline
    const ring = rings[rings.length - 1];
    trace([[...ring, ring[0]]]);
    ctx.strokeStyle = e.style?.color || dc.layers.get(e.layerId)?.color || dc.theme.ink;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  if (e.picture.off) return frame();
  const img = e.picture.note ? undefined : dc.picture?.(e.picture.file);
  if (img === "loading") return;
  if (!img) {
    const { lines, text } = pictureBox(e);
    trace(lines);
    ctx.strokeStyle = "#808080";
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    const px = text.height * dc.cam.zoom;
    if (px < 3) return;
    const at = worldToScreen(dc.cam, text.pos);
    ctx.save();
    ctx.translate(at.x, at.y);
    ctx.rotate(-text.angle);
    ctx.font = `${px}px ${TEXT_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#808080";
    ctx.fillText(text.str, 0, 0);
    ctx.restore();
    return;
  }
  const [o, u, v] = [e.points[0], e.points[1], e.points[3]].map((p) => worldToScreen(dc.cam, p));
  ctx.save();
  trace(rings);
  ctx.clip("evenodd");
  ctx.globalAlpha *= 1 - (e.picture.fade ?? 0);
  // One picture across and one down, from its upper left corner.
  ctx.transform(u.x - o.x, u.y - o.y, o.x - v.x, o.y - v.y, v.x, v.y);
  ctx.drawImage(img, 0, 0, 1, 1);
  ctx.restore();
  frame();
}

/** A blank patch over what was drawn before it. */
function drawCover(ctx: CanvasRenderingContext2D, e: Cover, dc: DrawContext) {
  if (isPicture(e)) return drawPicture(ctx, e, dc);
  ctx.beginPath();
  e.points.forEach((p, i) => {
    const s = worldToScreen(dc.cam, p);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.closePath();
  ctx.fillStyle = dc.theme.paper;
  ctx.fill();
}

/** Fill pattern or solid fill inside a closed entity, under its outline. */
export function fillEntity(ctx: CanvasRenderingContext2D, e: Entity, dc: DrawContext) {
  const pat = patternById(e.style?.fill);
  if (!pat) return;
  const layer = dc.layers.get(e.layerId);
  const k = hatchScale(pat, layer?.scale ?? 1, e.style?.fillScale);
  const { rings, result } = entityHatch(e, pat.id, k, dc.symbols);
  if (!rings) return;
  const path = () => {
    ctx.beginPath();
    for (const r of rings) {
      r.forEach((p, i) => {
        const s = worldToScreen(dc.cam, p);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
    }
  };
  const ink = e.style?.color || layer?.color || dc.theme.ink;
  const finest = pat.families ? Math.min(...pat.families.map((f) => f.spacing)) * k * dc.cam.zoom : Infinity;
  if (pat.solid || !result || result.dense || finest < 1.5) {
    const painted = pat.painted ? paintOf(e.style, rings, ink) : null;
    path();
    ctx.fillStyle = painted?.color ?? (pat.solid ? (pat.solid === "#000000" ? (e.style?.fillColor ?? ink) : pat.solid) : "#c8c8c8");
    ctx.fill("evenodd");
    const look = painted && canvasPaint(ctx, painted.paint, (p) => worldToScreen(dc.cam, p));
    if (look) {
      ctx.fillStyle = look;
      ctx.fill("evenodd");
    }
    return;
  }
  // Lines closer than ~1.5 px read as a tint; draw them as one.
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.75;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const [a, b] of result.segs) {
    const p = worldToScreen(dc.cam, a);
    const q = worldToScreen(dc.cam, b);
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
  }
  ctx.stroke();
  ctx.fillStyle = ink;
  for (const d of result.dots) {
    const s = worldToScreen(dc.cam, d);
    ctx.fillRect(s.x - 0.75, s.y - 0.75, 1.5, 1.5);
  }
}

// ---------------------------------------------------------------- overlay marks

/** Classic black square selection handles at an entity's key points (the grip handles). */
export function handlePoints(e: Entity, ctx?: GripCtx): Vec2[] {
  return gripsOf(e, ctx).map((h) => h.p);
}

/** A text entity at its paper height × layer scale. */
export function drawText(ctx: CanvasRenderingContext2D, e: Extract<Entity, { kind: "text" }>, dc: DrawContext, color?: string) {
  const layer = dc.layers.get(e.layerId);
  const px = e.height * (layer?.scale ?? 1) * dc.cam.zoom;
  const s = worldToScreen(dc.cam, e.position);
  if (px < 2) {
    // Too small to read: a grey bar the size of the text keeps its place visible.
    const w = textWidth(shownText(e), e.height * (layer?.scale ?? 1), e.style) * (e.widthFactor ?? 1) * dc.cam.zoom;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(-e.rotation);
    ctx.fillStyle = "#bbb";
    ctx.fillRect(e.align === "left" ? 0 : e.align === "center" ? -w / 2 : -w, -Math.max(1, px * 0.7), Math.max(1, w), Math.max(1, px * 0.7));
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(-e.rotation);
  const stretch = (e.widthFactor ?? 1) * faceOf(e.style?.font).squeeze;
  if (stretch !== 1) ctx.scale(stretch, 1);
  ctx.font = cssFont(e.style, px);
  ctx.textAlign = e.align;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = color || e.style?.color || layer?.color || dc.theme.ink;
  const lines = textLines(shownText(e));
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], 0, i * LINE_HEIGHT * px);
  ctx.restore();
}

/** Dimension: extension/dimension lines, arrowheads and upright text. */
export function drawDimension(ctx: CanvasRenderingContext2D, e: DimensionEntity, dc: DrawContext, color?: string) {
  const layer = dc.layers.get(e.layerId);
  const g = dimGeometry(e, layer?.scale ?? 1, dc.dimStyle, dc.units);
  const ink = color || e.style?.color || layer?.color || dc.theme.ink;
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.beginPath();
  for (const [a, b] of g.lines) {
    const p = worldToScreen(dc.cam, a);
    const q = worldToScreen(dc.cam, b);
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
  }
  for (const a of g.arcs) tracePrim(ctx, dc.cam, { t: "arc", c: a.c, r: a.r, start: a.start, sweep: a.sweep });
  ctx.stroke();
  for (const poly of g.arrows) {
    ctx.beginPath();
    poly.forEach((p, i) => {
      const s = worldToScreen(dc.cam, p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    if (g.filledArrows) {
      ctx.closePath();
      ctx.fill();
    } else ctx.stroke();
  }
  const t = g.text;
  const px = t ? t.height * dc.cam.zoom : 0;
  if (t && px >= 3) {
    const s = worldToScreen(dc.cam, t.pos);
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(-t.angle); // world y-up → screen y-down
    ctx.font = `${px}px "Geneva", "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // Multi-line overrides (DXF \P or \n) stack around the text position.
    const lines = textLines(t.str);
    const step = LINE_HEIGHT * px;
    const y0 = -((lines.length - 1) * step) / 2;
    for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], 0, y0 + i * step);
    ctx.restore();
  }
}

export function drawHandles(ctx: CanvasRenderingContext2D, cam: Camera, pts: Vec2[], color = "#000") {
  ctx.fillStyle = color;
  for (const p of pts) {
    const s = worldToScreen(cam, p);
    ctx.fillRect(Math.round(s.x) - 2, Math.round(s.y) - 2, 5, 5);
  }
}

export function drawSnapBadge(ctx: CanvasRenderingContext2D, cam: Camera, p: Vec2, label: string, theme: Theme) {
  const s = worldToScreen(cam, p);
  ctx.strokeStyle = theme.snap;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(Math.round(s.x) - 4.5, Math.round(s.y) - 4.5, 9, 9);
  if (!label) return;
  ctx.font = "bold 10px ui-monospace, Menlo, Consolas, monospace";
  const w = ctx.measureText(label).width + 6;
  const x = s.x + 10;
  const y = s.y - 20;
  ctx.fillStyle = "#fff";
  ctx.fillRect(x, y, w, 14);
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, w, 14);
  ctx.fillStyle = theme.snap;
  ctx.fillText(label, x + 3, y + 11);
}

export function drawGuides(ctx: CanvasRenderingContext2D, cam: Camera, guides: { a: Vec2; b: Vec2 }[], theme: Theme) {
  if (!guides.length) return;
  ctx.strokeStyle = theme.guide;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  for (const g of guides) {
    const a = worldToScreen(cam, g.a);
    const b = worldToScreen(cam, g.b);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

export function drawCrosshair(ctx: CanvasRenderingContext2D, cam: Camera, p: Vec2) {
  const s = worldToScreen(cam, p);
  const x = Math.round(s.x) + 0.5;
  const y = Math.round(s.y) + 0.5;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x - 12, y);
  ctx.lineTo(x + 12, y);
  ctx.moveTo(x, y - 12);
  ctx.lineTo(x, y + 12);
  ctx.stroke();
}

export const symbolsCtx = (defs: SymbolDef[]): PrimContext => ({ symbols: new Map(defs.map((d) => [d.id, d])) });

/** Title block in the lower-right of every page. Same geometry the plot uses. `paperSpace` draws it at 1:1 on the sheet. */
const pictures = new Map<string, HTMLImageElement>();

/** The picture behind the drawing. `again` is called once it has been read, the first time. */
export function drawUnderlay(ctx: CanvasRenderingContext2D, cam: Camera, doc: CadDocument, again: () => void) {
  const { underlay: u, underlayImage: src } = doc;
  if (!u || !src || u.hidden) return;
  let img = pictures.get(src);
  if (!img) {
    pictures.clear(); // one drawing at a time is open, and pictures are big
    img = new Image();
    img.src = src;
    pictures.set(src, img);
  }
  if (!img.complete) return void img.addEventListener("load", again, { once: true });
  if (!img.naturalWidth) return;
  const p = worldToScreen(cam, { x: u.at.x, y: u.at.y + u.h * u.size });
  ctx.save();
  ctx.globalAlpha = 1 - u.fade;
  ctx.imageSmoothingQuality = "high"; // thin lines of a large sheet would break up
  ctx.drawImage(img, p.x, p.y, u.w * u.size * cam.zoom, u.h * u.size * cam.zoom);
  ctx.restore();
}

/** Where the number of a note stands on the screen. */
const NOTE_R = 9;
export const noteBadge = (cam: Camera, box: BBox): Vec2 => worldToScreen(cam, { x: box.minX, y: box.maxY });
export const onNoteBadge = (cam: Camera, box: BBox, p: Vec2): boolean => {
  const c = noteBadge(cam, box);
  return Math.hypot(p.x - c.x, p.y - c.y) <= NOTE_R + 1;
};
/** A note for the AI: a dashed frame around what it is about, and its number. */
export function drawNote(ctx: CanvasRenderingContext2D, cam: Camera, box: BBox, look: { label: string; color: string; strong?: boolean }) {
  const a = noteBadge(cam, box);
  const b = worldToScreen(cam, { x: box.maxX, y: box.minY });
  ctx.save();
  ctx.strokeStyle = look.color;
  ctx.lineWidth = look.strong ? 3 : 1.5;
  ctx.setLineDash([7, 4]);
  if (b.x > a.x || b.y > a.y) ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  ctx.setLineDash([]);
  ctx.fillStyle = look.color;
  ctx.beginPath();
  ctx.arc(a.x, a.y, look.strong ? NOTE_R + 2 : NOTE_R, 0, 2 * Math.PI);
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#fff";
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = `bold ${look.label.length > 2 ? 9 : 11}px ${TEXT_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(look.label, a.x, a.y + 0.5);
  ctx.restore();
}

export function drawTitleBlock(ctx: CanvasRenderingContext2D, cam: Camera, doc: CadDocument, layout?: Layout, at?: PlottedAt) {
  const local = layout ? layoutTitle(doc, layout) : titleBlockLocal(doc, null, false, at);
  if (!local) return;
  const paperSpace = !!layout;
  const k = paperSpace ? 1 : activeScale(doc);
  const pages = paperSpace ? [{ x: 0, y: 0, ...layoutPaper(doc, layout) }] : sheetPages(doc);
  ctx.save();
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#000";
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.lineJoin = "miter";
  for (const page of pages) {
    const ox = page.x + page.w - (local.w + 8) * k;
    const oy = page.y + 8 * k;
    const W = (p: Vec2) => worldToScreen(cam, { x: ox + p.x * k, y: oy + p.y * k });
    ctx.beginPath();
    for (const [a, b] of local.lines) {
      const A = W(a);
      const B = W(b);
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
    }
    ctx.stroke();
    for (const t of local.texts) {
      const px = t.h * k * cam.zoom;
      if (px < 2) continue;
      const p = W(t.pos);
      ctx.font = `${t.bold ? "bold " : ""}${px}px ${TEXT_FONT}`;
      ctx.fillStyle = t.color ?? "#000";
      ctx.textAlign = t.align;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(t.str, p.x, p.y);
    }
  }
  ctx.restore();
}

/** Model geometry through each viewport, clipped, then the viewport frames, what lies on the sheet itself and the title block. */
export function drawPaperSpace(ctx: CanvasRenderingContext2D, paperCam: Camera, doc: CadDocument, layout: Layout, entities: Entity[], base: Omit<DrawContext, "cam" | "paperZoom">, { frames = true }: { frames?: boolean } = {}) {
  for (const vp of layout.viewports) {
    const origin = worldToScreen(paperCam, { x: vp.x, y: vp.y + vp.h });
    const sw = vp.w * paperCam.zoom;
    const sh = vp.h * paperCam.zoom;
    ctx.save();
    ctx.beginPath();
    ctx.rect(origin.x, origin.y, sw, sh);
    ctx.clip();
    ctx.translate(origin.x, origin.y);
    const cam: Camera = { cx: vp.cx, cy: vp.cy, zoom: paperCam.zoom / vp.scale, width: sw, height: sh };
    const layers = hasLayerOverrides(vp) ? new Map(layersForViewport([...base.layers.values()], vp).map((l) => [l.id, l] as const)) : base.layers;
    drawEntities(ctx, scaleLinesAt(doc, entities, { scale: vp.scale }), { ...base, layers, cam, paperZoom: paperCam.zoom });
    ctx.restore();
  }
  ctx.save();
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  for (const vp of frames ? layout.viewports : []) {
    const r = pageScreenRect(paperCam, vp);
    ctx.strokeRect(Math.round(r.x) + 0.5, Math.round(r.y) + 0.5, r.w, r.h);
  }
  ctx.restore();
  const sheet = onSheet(layout);
  if (sheet.length)
    drawEntities(ctx, base.hideLocks ? sheet.filter((e) => base.layers.get(e.layerId)?.plot !== false) : sheet, {
      ...base,
      cam: paperCam,
      paperZoom: paperCam.zoom,
      hideLocks: true,
      layers: new Map(paperLayers(base.layers.values()).map((l) => [l.id, l])),
      symbols: { symbols: base.symbols.symbols },
    });
  drawTitleBlock(ctx, paperCam, doc, layout);
}

/** Screen rectangle of one viewport, for overlay clipping. */
export function viewportScreen(paperCam: Camera, vp: PaperViewport) {
  const origin = worldToScreen(paperCam, { x: vp.x, y: vp.y + vp.h });
  return { x: origin.x, y: origin.y, w: vp.w * paperCam.zoom, h: vp.h * paperCam.zoom, cam: { cx: vp.cx, cy: vp.cy, zoom: paperCam.zoom / vp.scale, width: vp.w * paperCam.zoom, height: vp.h * paperCam.zoom } as Camera };
}
