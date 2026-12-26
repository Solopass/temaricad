// Outside views of a building, worked out from the walls of its floor plan, the heights of its doors and windows and its
// roof plan. The line of the ground carries what a view was made with (PolylineEntity.elevation), so that it can be drawn again.
import { type Elevation, type ElevationOpening, type ElevationSpec, type PieceRole, elevationOf } from "../kernel/elevation";
import { REAL_PATTERNS } from "../kernel/hatch";
import { isImperial } from "../kernel/panels";
import { ROOF_SIDES, type RoofSide } from "../kernel/roof";
import { textWidth } from "../kernel/textMetrics";
import type { CadDocument, Entity, Id, Layer, PolylineEntity, StyleRef } from "../kernel/types";
import { formatLength } from "../kernel/units";
import { type Vec2, add, dot, normalize, perp, scale, sub } from "../kernel/vec";
import { bandOffsets } from "../kernel/prims";
import { pointInRing, pointInRings } from "../kernel/regionOps";
import { openingsIn, usualHeights } from "./openingSchedule";
import { planWalls } from "./planDims";
import { type FoundRoof, slopeWords } from "./roof";

export const ELEVATION = "elevation";
/** What the outside can be covered with: the hatches in real sizes, or none. */
export const COVERS = [...REAL_PATTERNS, "none"];
export interface ElevationLook {
  side: RoofSide;
  ground: number;
  trim: number;
  siding: string;
  roofing: string;
}
/** `roof` is the group of the roof plan, `made` a fingerprint of the building. */
export type ElevationRecipe = ElevationLook & { origin: Vec2; shapes: number; made: string; roof: string };

const IN = 25.4;
export const usualLook = (units: CadDocument["units"]) => (isImperial(units) ? { ground: 8 * IN, trim: 3.5 * IN } : { ground: 200, trim: 90 });
export const POST = 140;
export const BEAM = 290;

/** Whether a point lies at one of the outside walls. */
const atOutside = (rings: Vec2[][], p: Vec2, within: number) =>
  rings.some((r) =>
    r.some((a, i) => {
      const b = r[(i + 1) % r.length];
      return p.x > Math.min(a.x, b.x) - within && p.x < Math.max(a.x, b.x) + within && p.y > Math.min(a.y, b.y) - within && p.y < Math.max(a.y, b.y) + within;
    }),
  );
/** Doors, windows and gaps in the outside walls of a building, or in all of them, with usual heights where none are given. `assumed` counts those. */
export function openingsOf(doc: CadDocument, rings: Vec2[][], inner = false): { list: ElevationOpening[]; assumed: number } {
  const usual = usualHeights(doc.units);
  const known = new Map(openingsIn(doc).list.map((x) => [x.o, x]));
  let assumed = 0;
  const list = planWalls(doc).flatMap((w) => {
    const along = normalize(sub(w.b, w.a));
    const [lo, hi] = bandOffsets(w.thickness, w.justify);
    return (w.openings ?? []).flatMap((o): ElevationOpening[] => {
      const mid = add(add(w.a, scale(along, o.at)), scale(perp(along), (lo + hi) / 2));
      if (!atOutside(rings, mid, w.thickness * 0.6) && !(inner && rings.some((r) => pointInRing(mid, r)))) return [];
      const x = known.get(o);
      const kind = x?.kind ?? "gap";
      if (o.height === undefined || (kind === "window" && o.sill === undefined)) assumed++;
      const right = x?.leaf ? dot(sub(x.leaf.hinge, mid), along) > 0 : !!o.hingeFlip;
      return [{ kind, type: x?.type ?? "", mid, along, width: o.width, height: o.height ?? usual[kind === "window" ? "window" : "door"], sill: o.sill ?? (kind === "window" ? usual.sill : 0), deep: w.thickness, hinge: right ? 1 : -1 }];
    });
  });
  return { list, assumed };
}
/** Short words for what the views were made from, to notice a change later. */
export function signature(roof: FoundRoof, list: ElevationOpening[], more?: unknown): string {
  const s = JSON.stringify([roof.spec, list, ...(more === undefined ? [] : [more])], (_k, v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export interface FoundElevation {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: ElevationRecipe;
  /** Where the middle of the plan at floor height stands in the drawing. */
  at: Vec2;
}
export function elevationsOf(doc: Pick<CadDocument, "entities">): FoundElevation[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.elevation || e.bufferOf) return [];
    const group = e.groups?.at(-1);
    const { origin } = e.elevation;
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], recipe: e.elevation, at: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

/** Views that no longer show the building as it is, for check. */
export function elevationProblems(doc: CadDocument, roofs: FoundRoof[]): { ids: Id[]; message: string }[] {
  const old = elevationsOf(doc);
  if (!old.length) return [];
  const now = new Set(roofs.map((r) => signature(r, openingsOf(doc, r.spec.rings).list)));
  const ids = old.filter((e) => !now.has(e.recipe.made)).map((e) => e.carrier.id);
  return ids.length ? [{ ids, message: `The walls, doors, windows or roof have changed since ${ids.length === 1 ? "this outside view was" : "these outside views were"} drawn. Call draw.elevations again, which keeps their places and settings.` }] : [];
}

const COMPASS = ["NORTH", "EAST", "SOUTH", "WEST"];
/** Side of the building by the compass. North is up on the page unless a north arrow says otherwise. */
export function sideName(doc: CadDocument, side: RoofSide): string {
  const arrow = doc.entities.find((e) => e.kind === "symbol" && e.symbolId === "builtin:north" && !e.bufferOf);
  const turns = arrow?.kind === "symbol" ? Math.round(arrow.rotation / (Math.PI / 2)) : 0;
  const at = { top: 0, right: 1, bottom: 2, left: 3 }[side];
  return COMPASS[(((at + turns) % 4) + 4) % 4];
}

export interface MadeElevation {
  shapes: Entity[];
  group: Id;
  /** Around the building and its marks, measured from `at`. */
  box: { minX: number; minY: number; maxX: number; maxY: number };
  walls: [number, number];
}
export interface ElevationSet {
  spec(look: ElevationLook): ElevationSpec;
  assumed: number;
  made: string;
  roof: string;
}
export function elevationSet(doc: CadDocument, roof: FoundRoof): ElevationSet {
  const { list, assumed } = openingsOf(doc, roof.spec.rings);
  return { assumed, made: signature(roof, list), roof: roof.carrier.groups?.at(-1) ?? roof.carrier.id, spec: (look) => ({ roof: roof.spec, openings: list, ground: look.ground, trim: look.trim, post: POST, beam: BEAM }) };
}

export const SOLID = (fillColor: string, penWeight: number): StyleRef => ({ fill: "solid", fillColor, penWeight });
/** Room for the marks with the heights at the left, paper mm. */
export const LEVELS = 40;

/** The looks of pieces that outside views and sections share. */
export const PLAIN = {
  base: SOLID("#ececec", 0.35),
  trim: SOLID("#ffffff", 0.25),
  glass: SOLID("#e4ebf0", 0.18),
  door: SOLID("#ffffff", 0.35),
  post: SOLID("#ffffff", 0.35),
  board: SOLID("#ffffff", 0.35),
  line: { penWeight: 0.18 },
  dash: { penWeight: 0.13, dash: "hidden" },
} satisfies Partial<Record<PieceRole, StyleRef>>;

export interface DrawAt {
  at: Vec2;
  layer: Layer;
  newId(prefix?: string): Id;
  group?: Id;
}
/** Draws the pieces of a view, the heights at its left and the slope of the roof. */
export function drawView(doc: CadDocument, view: Elevation, o: DrawAt, tag: string, styles: Partial<Record<PieceRole, StyleRef>>, levels: [string, number][]) {
  const k = o.layer.scale || 1;
  const group = o.group ?? o.newId("g");
  const base = () => ({ id: o.newId(), layerId: o.layer.id, groups: [group], tags: [tag] });
  const to = (p: Vec2): Vec2 => ({ x: p.x + o.at.x, y: p.y + o.at.y });
  const line = (points: Vec2[], style: StyleRef, closed = false): PolylineEntity => ({ ...base(), kind: "polyline", points: points.map(to), closed, style });
  const text = (words: string, at: Vec2, height: number, align: "left" | "center" | "right" = "left"): Entity => ({ ...base(), kind: "text", text: words, position: to(at), height, rotation: 0, align });
  const [left] = view.ends;
  const shapes: Entity[] = view.pieces.map((p) => {
    const e = line(p.rings[0], styles[p.role] ?? {}, p.role !== "dash" && p.rings[0].length > 2);
    return p.rings.length > 1 ? { ...e, holes: p.rings.slice(1).map((r) => r.map(to)) } : e;
  });

  const x0 = left - LEVELS * k;
  // The heights beside it.
  let last = Infinity;
  for (const [name, z] of levels) {
    shapes.push(line([{ x: x0, y: z }, { x: left - 4 * k, y: z }], { penWeight: 0.18, dash: "dashdot" }));
    // Two heights close together get their words above and below their lines.
    const below = last - z < 4.5 * k;
    shapes.push(text(`${name}  ${z > 0 ? "+" : ""}${formatLength(z, doc.units)}`, { x: x0, y: z + (below ? -3 : 1) * k }, 2));
    last = z;
  }

  // The slope of the roof, as a small triangle over it: 12 along, and how far it rises.
  const told = new Set<string>();
  for (const s of [...view.slopes].sort((a, b) => Math.hypot(b.high.x - b.low.x, b.high.y - b.low.y) - Math.hypot(a.high.x - a.low.x, a.high.y - a.low.y))) {
    const words = slopeWords(s.slope, doc.units);
    const dir = s.high.x > s.low.x ? 1 : -1;
    const long = Math.abs(s.high.x - s.low.x);
    if (told.has(words) || long < 14 * k) continue;
    told.add(words);
    const up = Math.hypot(1, s.slope);
    // Parallel to the roof, 3 mm above it, around the middle of the slope.
    const a = { x: (s.low.x + s.high.x) / 2 - dir * 4 * k, y: (s.low.y + s.high.y) / 2 - 4 * k * s.slope + 3 * k * up };
    const crowded = view.pieces.some((x) => x.role === "roof" && [a, { x: a.x + dir * 8 * k, y: a.y + 8 * k * s.slope }].some((q) => pointInRings(q, x.rings)));
    // In front of another roof it gets a white ground, so that it can be read, clear of the edge below.
    if (crowded) a.y += Math.max(0, 9 * s.slope - 3 * up + 1.5) * k;
    const b = { x: a.x + dir * 8 * k, y: a.y + 8 * k * s.slope };
    const c = { x: a.x, y: b.y };
    const rise = words.split(":")[0];
    const [near, far] = [a.x - dir * (isImperial(doc.units) ? textWidth(rise, 2) + 2 : 1) * k, b.x + dir * k];
    if (crowded)
      shapes.push(line([{ x: near, y: a.y - k }, { x: far, y: a.y - k }, { x: far, y: c.y + 3.5 * k }, { x: near, y: c.y + 3.5 * k }], { ...SOLID("#ffffff", 0.13), color: "#ffffff" }, true));
    shapes.push(line([a, b, c], { penWeight: 0.25 }, true));
    if (isImperial(doc.units)) {
      shapes.push(text("12", { x: (b.x + c.x) / 2, y: c.y + 0.8 * k }, 2, "center"));
      shapes.push(text(rise, { x: a.x - dir * 0.8 * k, y: (a.y + c.y) / 2 - 0.7 * k }, 2, dir > 0 ? "right" : "left"));
    } else shapes.push(text(words, { x: (b.x + c.x) / 2, y: c.y + 0.8 * k }, 2, "center"));
  }
  return { k, group, shapes, line, text, x0 };
}

export function elevationShapes(doc: CadDocument, set: ElevationSet, look: ElevationLook, o: DrawAt): MadeElevation {
  const spec = set.spec(look);
  const view = elevationOf(spec, look.side);
  const cover = (pattern: string): StyleRef => (pattern === "none" ? SOLID("#ffffff", 0.35) : { fill: pattern, penWeight: 0.35 });
  const { k, group, shapes, line, x0 } = drawView(doc, view, o, ELEVATION, { ...PLAIN, wall: cover(look.siding), roof: { ...cover(look.roofing), penWeight: 0.5 } }, [["TOP OF ROOF", view.top], ["TOP OF WALL", spec.roof.plate], ["FLOOR", 0], ["GROUND", -look.ground]]);
  const [left, right] = view.ends;
  const ground = line([{ x: left - 12 * k, y: -look.ground }, { x: right + 12 * k, y: -look.ground }], { penWeight: 0.7 });
  shapes.push(ground);
  ground.elevation = { ...look, origin: { x: left - 12 * k, y: -look.ground }, shapes: shapes.length, made: set.made, roof: set.roof };
  return { group, shapes, box: { minX: x0, minY: -look.ground, maxX: right + 12 * k, maxY: view.top + 8 * k }, walls: view.walls };
}

/** A saved view, or null when it is damaged. */
export function readElevation(raw: unknown): ElevationRecipe | null {
  const r = raw as ElevationRecipe | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!r || typeof r !== "object" || !ROOF_SIDES.includes(r.side) || !num(r.ground) || r.ground < 0 || !num(r.trim) || r.trim < 0 || !num(r.shapes) || typeof r.made !== "string" || typeof r.roof !== "string" || !COVERS.includes(r.siding) || !COVERS.includes(r.roofing) || !r.origin || !num(r.origin.x) || !num(r.origin.y)) return null;
  const { side, ground, trim, siding, roofing, origin, shapes, made, roof } = r;
  return { side, ground, trim, siding, roofing, origin: { x: origin.x, y: origin.y }, shapes, made, roof };
}
