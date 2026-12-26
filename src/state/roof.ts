// Roof plans: the roof over the walls of a floor plan with its ridges, hips, valleys and slopes, drawn beside the plan or on it.
// The outline carries what the roof is made from (PolylineEntity.roof), so that it can be drawn again after a change.
import { isImperial } from "../kernel/panels";
import { buildingOutlines } from "../kernel/planDims";
import { booleanPolygons, pointInRing, ringArea } from "../kernel/regionOps";
import { type RoofEdge, type RoofFace, type RoofPart, type Rect, type RoofSpec, coverOf, ringOf, roofEdges, roofFaces, roofParts } from "../kernel/roof";
import { textWidth } from "../kernel/textMetrics";
import type { CadDocument, Entity, Id, Layer, PolylineEntity, StyleRef, UnitSystem } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { planWalls } from "./planDims";

export const ROOF_PLAN = "roof plan";
const IN = 25.4;

/** Usual sizes for a house, for what a floor plan doesn't show. */
export const usualRoof = (units: UnitSystem) =>
  isImperial(units)
    ? { slope: 0.5, plate: 97.125 * IN, heel: 6 * IN, eave: 16 * IN, rake: 12 * IN, fascia: 5.5 * IN }
    : { slope: Math.tan((30 * Math.PI) / 180), plate: 2500, heel: 150, eave: 400, rake: 300, fascia: 140 };

/** 6:12 as American plans have it, 30° elsewhere. */
export const slopeWords = (slope: number, units: UnitSystem) => (isImperial(units) ? `${+(slope * 12).toFixed(2)}:12` : `${+((Math.atan(slope) * 180) / Math.PI).toFixed(1)}°`);

export interface FoundRoof {
  carrier: PolylineEntity;
  members: Entity[];
  spec: RoofSpec;
  /** From the floor plan to the roof plan. */
  by: Vec2;
}
/** The roof plans of a drawing. One that was changed by hand is found too, and can be drawn again. */
export function roofsOf(doc: Pick<CadDocument, "entities">): FoundRoof[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.roof || e.bufferOf) return [];
    const { origin, shapes: _s, ...spec } = e.roof;
    const group = e.groups?.at(-1);
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], spec, by: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

export const outlinesOf = (doc: CadDocument) => buildingOutlines(planWalls(doc));

const areaOf = (rings: Vec2[][]) => rings.reduce((s, r, i) => s + (i ? -1 : 1) * Math.abs(ringArea(r)), 0);
/** Roofs over walls that have moved since, for check. */
export function roofProblems(doc: CadDocument): { ids: Id[]; message: string }[] {
  const roofs = roofsOf(doc).filter((r) => r.spec.walls);
  if (!roofs.length) return [];
  const all = outlinesOf(doc);
  const total = (l: Vec2[][]) => l.reduce((s, r) => s + Math.abs(ringArea(r)), 0);
  return roofs.flatMap((r) => {
    // Another building in the drawing is none of its business.
    const now = all.filter((b) => r.spec.rings.some((a) => booleanPolygons([a], [b], "intersect").length));
    const both = r.spec.rings.reduce((s, a) => s + now.reduce((t, b) => t + total(booleanPolygons([a], [b], "intersect")), 0), 0);
    // A tenth of a square metre: more than rounding, less than any change that matters.
    return Math.abs(total(r.spec.rings) - both) + Math.abs(total(now) - both) < 1e5 ? [] : [{ ids: [r.carrier.id], message: "The walls have changed since this roof plan was drawn. Call draw.roof again, which keeps its settings." }];
  });
}

export interface RoofDrawing {
  parts: RoofPart[];
  faces: RoofFace[];
  edges: RoofEdge[];
  /** Outlines of the whole roof from above. */
  outline: Vec2[][];
}
export function roofDrawing(spec: RoofSpec): RoofDrawing {
  const parts = roofParts(spec);
  const faces = roofFaces(parts);
  let outline: Vec2[][] = [];
  for (const p of parts) outline = outline.length ? booleanPolygons(outline, [ringOf(coverOf(p))], "union") : [ringOf(coverOf(p))];
  return { parts, faces, edges: roofEdges(parts, faces), outline: outline.sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a))) };
}

/** The point of a face that is farthest from its edges, and how far. */
function roomiest(rings: Vec2[][]): { at: Vec2; room: number } {
  const pts = rings[0];
  const [x0, x1, y0, y1] = [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x)), Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))];
  const segs = rings.flatMap((r) => r.map((a, i) => [a, r[(i + 1) % r.length]] as const));
  const depth = (p: Vec2) => {
    let inside = false;
    let d = Infinity;
    for (const [a, b] of segs) {
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (l || 1)));
      d = Math.min(d, Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y)));
    }
    return inside ? d : -d;
  };
  const N = 24;
  // Of places with nearly the same room, the one nearest the middle.
  const mid = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  const all = Array.from({ length: (N + 1) ** 2 }, (_, i) => ({ x: x0 + ((x1 - x0) * (i % (N + 1))) / N, y: y0 + ((y1 - y0) * Math.floor(i / (N + 1))) / N })).map((at) => ({ at, room: depth(at) }));
  const most = Math.max(...all.map((c) => c.room));
  return all.filter((c) => c.room >= most * 0.95).sort((a, b) => Math.hypot(a.at.x - mid.x, a.at.y - mid.y) - Math.hypot(b.at.x - mid.x, b.at.y - mid.y))[0];
}

/** The rectangle around the posts, without the side at the house, where the wall is drawn already. */
function postLines(x: Rect, rings: Vec2[][]): Vec2[][] {
  const ring = ringOf(x);
  const mid = { x: (x.minX + x.maxX) / 2, y: (x.minY + x.maxY) / 2 };
  const free = ring.map((a, i) => {
    const b = ring[(i + 1) % 4];
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const l = Math.hypot(m.x - mid.x, m.y - mid.y);
    return !rings.some((r) => pointInRing({ x: m.x + ((m.x - mid.x) * 60) / l, y: m.y + ((m.y - mid.y) * 60) / l }, r));
  });
  const start = free.indexOf(false);
  if (start < 0) return [[...ring, ring[0]]];
  const lines: Vec2[][] = [];
  let open: Vec2[] | null = null;
  for (let n = 1; n <= 4; n++) {
    const i = (start + n) % 4;
    if (!free[i]) open = null;
    else if (open) open.push(ring[(i + 1) % 4]);
    else lines.push((open = [ring[i], ring[(i + 1) % 4]]));
  }
  return lines;
}

/** The shapes of a roof plan, moved by `by` from the floor plan it covers. Line weights and arrows in paper mm. */
export function roofShapes(d: RoofDrawing, spec: RoofSpec, o: { by: Vec2; layer: Layer; units: UnitSystem; newId(prefix?: string): Id; group?: Id; color?: string }): { group: Id; shapes: Entity[] } {
  const k = o.layer.scale || 1;
  const group = o.group ?? o.newId("g");
  const base = () => ({ id: o.newId(), layerId: o.layer.id, groups: [group], tags: [ROOF_PLAN] });
  const to = (p: Vec2): Vec2 => ({ x: p.x + o.by.x, y: p.y + o.by.y });
  const line = (points: Vec2[], style: StyleRef, closed = false): PolylineEntity => ({ ...base(), kind: "polyline", points: points.map(to), closed, style: { ...(o.color ? { color: o.color } : {}), ...style } });
  const dashed: StyleRef = { penWeight: 0.25, dash: "hidden" };
  const outline = d.outline.map((r) => line(r, { penWeight: 0.5 }, true));
  const shapes: Entity[] = [
    ...outline,
    ...d.edges.filter((e) => !e.outer).map((e) => line([e.a, e.b], { penWeight: e.kind === "ridge" ? 0.5 : 0.35 })),
    // The walls and posts below, as roof plans show them.
    ...spec.rings.map((r) => line(r, dashed, true)),
    ...(spec.extras ?? []).flatMap((x) => postLines(x, spec.rings).map((l) => line(l, dashed))),
  ];
  for (const f of d.faces) {
    const steep = Math.hypot(f.plane.a, f.plane.b);
    const { at, room } = roomiest(f.rings);
    const words = steep ? slopeWords(steep, o.units) : "FLAT";
    const size = 2.5;
    const wide = textWidth(words, size) * k;
    if (!steep) {
      if (room > size * k) shapes.push({ ...base(), kind: "text", text: words, position: to({ x: at.x, y: at.y - 0.36 * size * k }), height: size, rotation: 0, align: "center", ...(o.color ? { style: { color: o.color } } : {}) });
      continue;
    }
    // Downhill, with the slope beside the arrow.
    const u = { x: -f.plane.a / steep, y: -f.plane.b / steep };
    const long = Math.min(14 * k, room * 1.5);
    if (long < 5 * k) continue;
    const p = (s: number): Vec2 => ({ x: at.x + u.x * s, y: at.y + u.y * s });
    shapes.push({ ...line([p(-long / 2), p(long / 2)], { penWeight: 0.25 }), style: { ...(o.color ? { color: o.color } : {}), penWeight: 0.25, endEnding: "arrow", endingSize: 2.5 } });
    const level = Math.abs(u.x) > Math.abs(u.y);
    if (level ? room > 2 * size * k : room > wide)
      shapes.push({ ...base(), kind: "text", text: words, position: to(level ? { x: at.x, y: at.y + 1.2 * k } : { x: at.x + 1.6 * k, y: at.y - 0.36 * size * k }), height: size, rotation: 0, align: level ? "center" : "left", ...(o.color ? { style: { color: o.color } } : {}) });
  }
  outline[0].roof = { ...spec, origin: d.outline[0][0], shapes: shapes.length };
  return { group, shapes };
}

/** What a roofer asks for: surfaces along the slope, and lengths along it too. */
export function roofSizes(d: RoofDrawing) {
  const long = (kind: RoofEdge["kind"][]) => d.edges.filter((e) => kind.includes(e.kind)).reduce((s, e) => s + Math.hypot(e.a.x - e.b.x, e.a.y - e.b.y, e.za - e.zb), 0);
  return {
    plan: d.faces.reduce((s, f) => s + areaOf(f.rings), 0),
    surface: d.faces.reduce((s, f) => s + areaOf(f.rings) * Math.hypot(1, f.plane.a, f.plane.b), 0),
    top: Math.max(...d.edges.flatMap((e) => [e.za, e.zb])),
    ridge: long(["ridge"]),
    hip: long(["hip"]),
    valley: long(["valley"]),
    eave: long(["eave"]),
    rake: long(["rake", "high"]),
  };
}
