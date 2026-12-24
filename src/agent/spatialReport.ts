// Compact, deterministic spatial facts for a blind (text-only) AI model.
// Returned by view_drawing so the model can catch overlapping labels, off-sheet
// coverage, misplaced titles, and room-to-room flow without seeing the picture.
import { wordsOverlap } from "../api/commands/check";
import { dimGeometry, dimStyleOf, textBox } from "../kernel/dimensions";
import { bandOffsets, entityBBox, textCorners, type PrimContext } from "../kernel/prims";
import { pointInRings } from "../kernel/regionOps";
import type { BBox, CadDocument, DimensionEntity, Entity, Layout, TextEntity, WallEntity } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { isWindow } from "../state/doorSwing";
import { isRoomTag, roomBoundaries, roomRings } from "../state/roomTags";
import { layoutPaper, setOnSheet } from "../state/sheetModel";
import { TITLE_AT, layoutTitle } from "../state/titleBlock";
import { round } from "./common";

const MAX_COLLISIONS = 8;
const MAX_LABELS = 6;
const PROBE = 5;

const overlaps = (a: BBox, b: BBox, pad = 0) =>
  a.minX < b.maxX - pad && b.minX < a.maxX - pad && a.minY < b.maxY - pad && b.minY < a.maxY - pad;

const labelOf = (e: Entity) => e.tags?.[0] ?? e.id;

const shortText = (t: TextEntity) => {
  const s = t.text.replace(/\s+/g, " ").trim();
  return s.length > 32 ? `${s.slice(0, 31)}…` : s;
};

const union = (boxes: BBox[]): BBox | null =>
  boxes.length
    ? boxes.reduce((a, b) => ({
        minX: Math.min(a.minX, b.minX),
        minY: Math.min(a.minY, b.minY),
        maxX: Math.max(a.maxX, b.maxX),
        maxY: Math.max(a.maxY, b.maxY),
      }))
    : null;

/** Two shapes, whichever comes first. */
export const pairKey = (a: string, b: string) => [a, b].sort().join(" ");

/** Where words stand: their corners, and the box around those for a quick look. */
const wordsAt = (corners: Vec2[]) => {
  const [xs, ys] = [corners.map((p) => p.x), corners.map((p) => p.y)];
  return { corners, box: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) } };
};
type Words = ReturnType<typeof wordsAt>;
const wordsHit = (a: Words, b: Words) => overlaps(a.box, b.box) && wordsOverlap(a.corners, b.corners);

const modelCtx = (doc: CadDocument, ctx?: PrimContext): PrimContext => {
  if (ctx?.layerScale) return ctx;
  const scales = new Map(doc.layers.map((l) => [l.id, l.scale]));
  return { ...ctx, layerScale: (id) => scales.get(id) ?? 1 };
};

/** Pairs of visible texts whose words overlap, by the measure of `check` (excluding buffered copies). The arrow of a callout may cross other words. `told`: pairs that a warning already names. */
export function textOverlaps(doc: CadDocument, ctx?: PrimContext, told?: Set<string>): string[] {
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  const effCtx = modelCtx(doc, ctx);
  const texts = doc.entities.flatMap((e) => {
    if (e.kind !== "text" || e.bufferOf || hidden.has(e.layerId) || !e.text.trim()) return [];
    return [{ e, b: wordsAt(textCorners(e, effCtx)) }];
  });
  const out: string[] = [];
  for (let i = 0; i < texts.length && out.length < MAX_COLLISIONS; i++) {
    for (let j = i + 1; j < texts.length && out.length < MAX_COLLISIONS; j++) {
      const [a, b] = [texts[i], texts[j]];
      if (wordsHit(a.b, b.b) && !told?.has(pairKey(a.e.id, b.e.id))) {
        out.push(`"${shortText(a.e)}" (${labelOf(a.e)}) overlaps "${shortText(b.e)}" (${labelOf(b.e)})`);
      }
    }
  }
  return out;
}

/** How well the drawing fills each viewport of a layout, plus any clipped entities. */
export function viewportCoverage(doc: CadDocument, layout: Layout, ctx?: PrimContext): string[] {
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  if (!layout.viewports.length) return [];
  const ownSet = setOnSheet(doc, layout);
  const ownGroup = ownSet?.groups?.at(-1);
  const otherGroups = ownGroup
    ? null
    : new Set((doc.layouts ?? []).flatMap((l) => setOnSheet(doc, l)?.groups?.at(-1) ?? []));
  const out: string[] = [];
  for (const v of layout.viewports) {
    const vpHidden = v.layerOverrides
      ? new Set([...hidden, ...Object.entries(v.layerOverrides).filter(([, ov]) => ov.frozen).map(([id]) => id)])
      : hidden;
    const base = doc.entities.filter((e) => e.kind !== "guide" && !e.bufferOf && !vpHidden.has(e.layerId));
    const scoped = ownGroup
      ? base.filter((e) => e.groups?.at(-1) === ownGroup)
      : otherGroups && otherGroups.size
        ? base.filter((e) => !otherGroups.has(e.groups?.at(-1) ?? ""))
        : base;
    const ents = scoped.length ? scoped : base;
    const full = union(ents.map((e) => entityBBox(e, ctx)).filter((b): b is BBox => b !== null));
    if (!full) continue;
    const hw = (v.w * v.scale) / 2;
    const hh = (v.h * v.scale) / 2;
    const win: BBox = { minX: v.cx - hw, maxX: v.cx + hw, minY: v.cy - hh, maxY: v.cy + hh };
    const fillX = (full.maxX - full.minX) / Math.max(1e-6, win.maxX - win.minX);
    const fillY = (full.maxY - full.minY) / Math.max(1e-6, win.maxY - win.minY);
    const pct = Math.round(Math.max(fillX, fillY) * 100);
    const clipped =
      full.minX < win.minX - v.scale * 0.5 ||
      full.maxX > win.maxX + v.scale * 0.5 ||
      full.minY < win.minY - v.scale * 0.5 ||
      full.maxY > win.maxY + v.scale * 0.5;
    const note = clipped ? (v.locked && !ownGroup && pct > 120 ? " (cropped detail view)" : " (partly outside viewport)") : "";
    out.push(`Viewport ${v.id} (1:${+v.scale.toFixed(4)}): drawing covers ${pct}%${note}`);
  }
  return out;
}

/** Concise placement notes for standalone text labels outside the main non-text geometry. */
export function relativeLabels(doc: CadDocument, ctx?: PrimContext): string[] {
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  const shapes = doc.entities.flatMap((e) => {
    if (e.bufferOf || hidden.has(e.layerId) || e.kind === "text" || e.kind === "dimension" || e.kind === "guide") return [];
    const b = entityBBox(e, ctx);
    return b ? [b] : [];
  });
  const main = union(shapes);
  if (!main) return [];
  // The title and notes of a panel layout stand where the program puts them, and moving one would break the set.
  const drawn = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" && (e.panels || e.panelDetails || e.panelFlats || e.panelView || e.view3d) ? (e.groups?.slice(-1) ?? []) : [])));
  const mainCx = (main.minX + main.maxX) / 2;
  const out: string[] = [];
  for (const e of doc.entities) {
    if (out.length >= MAX_LABELS) break;
    if (e.kind !== "text" || e.bufferOf || hidden.has(e.layerId) || isRoomTag(e) || e.table || e.callout || drawn.has(e.groups?.at(-1) ?? "") || !e.text.trim()) continue;
    const b = entityBBox(e, ctx);
    if (!b || overlaps(b, main, 0)) continue;
    const cx = (b.minX + b.maxX) / 2;
    const dx = round(cx - mainCx);
    const where =
      b.maxY <= main.minY
        ? `${round(main.minY - b.maxY)} mm below`
        : b.minY >= main.maxY
          ? `${round(b.minY - main.maxY)} mm above`
          : b.maxX <= main.minX
            ? `${round(main.minX - b.maxX)} mm left of`
            : b.minX >= main.maxX
              ? `${round(b.minX - main.maxX)} mm right of`
              : "beside";
    const align =
      b.maxY <= main.minY || b.minY >= main.maxY
        ? Math.abs(dx) <= 1
          ? "centered"
          : `offset ${dx > 0 ? "+" : ""}${dx} mm from center`
        : "";
    out.push(`"${shortText(e)}" is ${where} drawing${align ? `, ${align}` : ""}`);
  }
  return out;
}

/** Room-to-room adjacency summary through doors (for floor plans). */
export function roomAdjacency(doc: CadDocument, ctx?: PrimContext): string[] {
  const rooms: { name: string; rings: { x: number; y: number }[][] }[] = [];
  for (const e of doc.entities) {
    if (!isRoomTag(e) || e.bufferOf) continue;
    const rings = roomRings(e.room.seed, doc, ctx);
    if (rings) rooms.push({ name: e.room.name, rings });
  }
  if (rooms.length < 2) return [];
  const walls = roomBoundaries(doc).filter((e): e is WallEntity => e.kind === "wall");
  if (!walls.length) return [];
  const links = new Map<string, Set<string>>();
  const addLink = (a: string, b: string) => {
    if (a === b) return;
    if (!links.has(a)) links.set(a, new Set());
    links.get(a)!.add(b);
  };
  for (const w of walls) {
    const len = dist(w.a, w.b) || 1;
    const d = { x: (w.b.x - w.a.x) / len, y: (w.b.y - w.a.y) / len };
    const [lo, hi] = bandOffsets(w.thickness, w.justify);
    for (const o of w.openings ?? []) {
      if (isWindow(doc, o.symbolId)) continue;
      const sides = [lo - PROBE, hi + PROBE].map((off) => ({
        x: w.a.x + d.x * o.at - d.y * off,
        y: w.a.y + d.y * o.at + d.x * off,
      }));
      const names = sides.map((p) => rooms.find((r) => pointInRings(p, r.rings))?.name ?? "outside");
      if (names[0] !== names[1]) {
        if (names[0] !== "outside") addLink(names[0], names[1]);
        if (names[1] !== "outside") addLink(names[1], names[0]);
      }
    }
  }
  return [...links].map(([name, to]) => `${name} -> ${[...to].join(", ")}`);
}

const shortLabel = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 32 ? `${t.slice(0, 31)}…` : t;
};

/** Words typed on a sheet that hit a viewport frame or the title block, or run off the paper. What came with another program's sheet can't be changed here, so it isn't told. */
export function sheetOverlaps(doc: CadDocument, layout: Layout, ctx?: PrimContext): string[] {
  const ents = layout.notes ?? [];
  if (!ents.length) return [];
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  const paper = layoutPaper(doc, layout);
  const paperCtx: PrimContext = { ...ctx, layerScale: () => 1 };
  const mark = layoutTitle(doc, layout);
  const tbBox: BBox | null = mark ? {
    minX: paper.w - TITLE_AT - mark.w,
    minY: TITLE_AT,
    maxX: paper.w - TITLE_AT,
    maxY: TITLE_AT + mark.h,
  } : null;
  const out: string[] = [];
  for (const e of ents) {
    if (out.length >= MAX_COLLISIONS) break;
    if (hidden.has(e.layerId) || !e.text.trim()) continue;
    const b = entityBBox(e, paperCtx);
    if (!b) continue;
    const name = `"${shortText(e)}" (${labelOf(e)})`;
    if (b.minX < -0.1 || b.minY < -0.1 || b.maxX > paper.w + 0.1 || b.maxY > paper.h + 0.1) {
      out.push(`${name} runs off sheet (${round(paper.w)}×${round(paper.h)} mm)`);
    }
    if (out.length < MAX_COLLISIONS && tbBox && overlaps(b, tbBox, 0.1)) {
      out.push(`${name} overlaps title block`);
    }
    for (const v of layout.viewports) {
      if (out.length >= MAX_COLLISIONS) break;
      const vpBox: BBox = { minX: v.x, minY: v.y, maxX: v.x + v.w, maxY: v.y + v.h };
      if (overlaps(b, vpBox, 0.1)) {
        out.push(`${name} overlaps viewport ${v.id}`);
      }
    }
  }
  return out;
}

/** Visible dimension text boxes overlapping a visible text entity or another dimension's text box. `told`: pairs that a warning already names. */
export function dimensionOverlaps(doc: CadDocument, ctx?: PrimContext, told?: Set<string>): string[] {
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  const effCtx = modelCtx(doc, ctx);
  const style = dimStyleOf(doc);
  const dims: { e: DimensionEntity; text: string; b: Words }[] = [];
  const texts: { e: TextEntity; b: Words }[] = [];
  for (const e of doc.entities) {
    if (e.bufferOf || hidden.has(e.layerId)) continue;
    if (e.kind === "dimension") {
      const k = effCtx.layerScale!(e.layerId);
      const g = dimGeometry(e, k, style, doc.units);
      if (!g.text || !g.text.str.trim()) continue;
      dims.push({ e, text: g.text.str, b: wordsAt(textBox(g.text)) });
    } else if (e.kind === "text" && e.text.trim()) {
      texts.push({ e, b: wordsAt(textCorners(e, effCtx)) });
    }
  }
  const out: string[] = [];
  for (let i = 0; i < dims.length && out.length < MAX_COLLISIONS; i++) {
    const a = dims[i];
    for (let j = i + 1; j < dims.length && out.length < MAX_COLLISIONS; j++) {
      const b = dims[j];
      if (wordsHit(a.b, b.b) && !told?.has(pairKey(a.e.id, b.e.id))) {
        out.push(`dim "${shortLabel(a.text)}" (${labelOf(a.e)}) overlaps dim "${shortLabel(b.text)}" (${labelOf(b.e)})`);
      }
    }
    for (let j = 0; j < texts.length && out.length < MAX_COLLISIONS; j++) {
      const t = texts[j];
      if (wordsHit(a.b, t.b) && !told?.has(pairKey(a.e.id, t.e.id))) {
        out.push(`dim "${shortLabel(a.text)}" (${labelOf(a.e)}) overlaps "${shortText(t.e)}" (${labelOf(t.e)})`);
      }
    }
  }
  return out;
}

export interface SpatialReport {
  textOverlaps?: string[];
  dimensionOverlaps?: string[];
  sheetOverlaps?: string[];
  coverage?: string[];
  labels?: string[];
  roomConnections?: string[];
}

/** Combined compact spatial report for view_drawing. Omits empty sections to save tokens. */
export function buildSpatialReport(doc: CadDocument, ctx?: PrimContext, layout?: Layout | null, told?: Set<string>): SpatialReport | null {
  const overlapsFound = textOverlaps(doc, ctx, told);
  const dimOverlaps = dimensionOverlaps(doc, ctx, told);
  const sheetHits = layout ? sheetOverlaps(doc, layout, ctx) : [];
  const coverage = layout ? viewportCoverage(doc, layout, ctx) : [];
  const labels = layout ? [] : relativeLabels(doc, ctx);
  const roomConnections = layout ? [] : roomAdjacency(doc, ctx);
  if (!overlapsFound.length && !dimOverlaps.length && !sheetHits.length && !coverage.length && !labels.length && !roomConnections.length) return null;
  return {
    ...(overlapsFound.length ? { textOverlaps: overlapsFound } : {}),
    ...(dimOverlaps.length ? { dimensionOverlaps: dimOverlaps } : {}),
    ...(sheetHits.length ? { sheetOverlaps: sheetHits } : {}),
    ...(coverage.length ? { coverage } : {}),
    ...(labels.length ? { labels } : {}),
    ...(roomConnections.length ? { roomConnections } : {}),
  };
}
