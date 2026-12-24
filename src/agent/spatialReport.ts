// Compact, deterministic spatial facts for a blind (text-only) AI model.
// Returned by view_drawing so the model can catch overlapping labels, off-sheet
// coverage, misplaced titles, and room-to-room flow without seeing the picture.
import { bandOffsets, entityBBox, type PrimContext } from "../kernel/prims";
import { pointInRings } from "../kernel/regionOps";
import type { BBox, CadDocument, Entity, Layout, TextEntity, WallEntity } from "../kernel/types";
import { dist } from "../kernel/vec";
import { isWindow } from "../state/doorSwing";
import { isRoomTag, roomBoundaries, roomRings } from "../state/roomTags";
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

/** Pairs of visible text entities whose bounding boxes overlap (excluding buffered copies). */
export function textOverlaps(doc: CadDocument, ctx?: PrimContext): string[] {
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  const texts = doc.entities.flatMap((e) => {
    if (e.kind !== "text" || e.bufferOf || hidden.has(e.layerId) || !e.text.trim()) return [];
    const b = entityBBox(e, ctx);
    return b ? [{ e, b }] : [];
  });
  const out: string[] = [];
  for (let i = 0; i < texts.length && out.length < MAX_COLLISIONS; i++) {
    for (let j = i + 1; j < texts.length && out.length < MAX_COLLISIONS; j++) {
      const [a, b] = [texts[i], texts[j]];
      if (overlaps(a.b, b.b, 0.1)) {
        out.push(`"${shortText(a.e)}" (${labelOf(a.e)}) overlaps "${shortText(b.e)}" (${labelOf(b.e)})`);
      }
    }
  }
  return out;
}

/** How well the drawing fills the first viewport of a layout, plus any clipped entities. */
export function viewportCoverage(doc: CadDocument, layout: Layout, ctx?: PrimContext): string[] {
  const hidden = new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));
  if (!layout.viewports.length) return [];
  const out: string[] = [];
  for (const v of layout.viewports) {
    const vpHidden = v.layerOverrides
      ? new Set([...hidden, ...Object.entries(v.layerOverrides).filter(([, ov]) => ov.frozen).map(([id]) => id)])
      : hidden;
    const ents = doc.entities.filter((e) => e.kind !== "guide" && !e.bufferOf && !vpHidden.has(e.layerId));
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
    out.push(`Viewport ${v.id} (1:${+v.scale.toFixed(4)}): drawing covers ${pct}%${clipped ? " (partly outside viewport)" : ""}`);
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
  const mainCx = (main.minX + main.maxX) / 2;
  const out: string[] = [];
  for (const e of doc.entities) {
    if (out.length >= MAX_LABELS) break;
    if (e.kind !== "text" || e.bufferOf || hidden.has(e.layerId) || isRoomTag(e) || e.table || e.callout || !e.text.trim()) continue;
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

export interface SpatialReport {
  textOverlaps?: string[];
  coverage?: string[];
  labels?: string[];
  roomConnections?: string[];
}

/** Combined compact spatial report for view_drawing. Omits empty sections to save tokens. */
export function buildSpatialReport(doc: CadDocument, ctx?: PrimContext, layout?: Layout | null): SpatialReport | null {
  const overlapsFound = textOverlaps(doc, ctx);
  const coverage = layout ? viewportCoverage(doc, layout, ctx) : [];
  const labels = layout ? [] : relativeLabels(doc, ctx);
  const roomConnections = layout ? [] : roomAdjacency(doc, ctx);
  if (!overlapsFound.length && !coverage.length && !labels.length && !roomConnections.length) return null;
  return {
    ...(overlapsFound.length ? { textOverlaps: overlapsFound } : {}),
    ...(coverage.length ? { coverage } : {}),
    ...(labels.length ? { labels } : {}),
    ...(roomConnections.length ? { roomConnections } : {}),
  };
}
