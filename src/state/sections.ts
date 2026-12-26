// Building sections: the house cut through, worked out from its floor plan, the heights of its doors and windows and its
// roof plan. The line of the ground carries what a section was made with (PolylineEntity.section), so that it can be drawn again.
import type { PieceRole } from "../kernel/elevation";
import { isImperial } from "../kernel/panels";
import { buildingSolids } from "../kernel/planDims";
import { booleanPolygons, pointInRings } from "../kernel/regionOps";
import { type Look, type SectionSpec, bestCut, sectionOf } from "../kernel/section";
import { textWidth } from "../kernel/textMetrics";
import type { CadDocument, DimensionEntity, Entity, Id, PolylineEntity, StyleRef } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { BEAM, type DrawAt, POST, drawView, openingsOf, signature } from "./elevations";
import { PLAIN, SOLID } from "./looks";
import { planWalls } from "./planDims";
import type { FoundRoof } from "./roof";
import { isRoomTag, roomRings } from "./roomTags";

export const SECTION = "building section";
export interface SectionLook {
  look: Look;
  /** Where the cut runs: y on the plan when looking up or down, x when looking left or right. */
  cut: number;
  ground: number;
  footing: number;
  roofDepth: number;
  ceiling: "flat" | "open";
  insulation: number;
}
/** `roof` and `title` are groups, `made` a fingerprint of the building. */
export type SectionRecipe = SectionLook & { origin: Vec2; shapes: number; made: string; roof: string; title?: string };

const IN = 25.4;
export const LOOK_WAYS: Look[] = ["up", "down", "left", "right"];
export const usualSection = (units: CadDocument["units"]) =>
  isImperial(units) ? { ground: 8 * IN, footing: 36 * IN, roofDepth: 5.5 * IN, ceiling: "flat" as const, insulation: 14 * IN } : { ground: 200, footing: 900, roofDepth: 140, ceiling: "flat" as const, insulation: 350 };

export interface FoundSection {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: SectionRecipe;
  at: Vec2;
}
export function sectionsOf(doc: Pick<CadDocument, "entities">): FoundSection[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.section || e.bufferOf) return [];
    const group = e.groups?.at(-1);
    const { origin } = e.section;
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], recipe: e.section, at: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

export interface SectionSet {
  spec(look: SectionLook): SectionSpec;
  assumed: number;
  made: string;
  roof: string;
  /** The usual way to look: across the ridge, which shows the shape of the roof. */
  way: Look;
  best(look: Look): number;
}
/** Null when the walls under the roof are gone. */
export function sectionSet(doc: CadDocument, roof: FoundRoof): SectionSet | null {
  const { rings } = roof.spec;
  const buildings = buildingSolids(planWalls(doc))
    .filter((b) => rings.some((r) => booleanPolygons([r], [b.outer], "intersect").length))
    .map((b) => ({ outer: b.outer, holes: b.holes, bands: b.bands.map((x) => x.pts) }));
  if (!buildings.length) return null;
  const { list, assumed } = openingsOf(doc, rings, true);
  const xs = rings.flat().map((p) => p.x);
  const ys = rings.flat().map((p) => p.y);
  const ridge = roof.spec.ridge ?? (Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys) ? "x" : "y");
  return {
    assumed,
    made: signature(roof, list, buildings.map((b) => b.bands)),
    roof: roof.carrier.groups?.at(-1) ?? roof.carrier.id,
    way: ridge === "x" ? "right" : "up",
    best: (look) => bestCut({ buildings, openings: list }, look),
    spec: (l) => ({ roof: roof.spec, buildings, openings: list, ground: l.ground, trim: 0, post: POST, beam: BEAM, deep: l.roofDepth, footing: l.footing, ceiling: l.ceiling, insulation: l.ceiling === "flat" ? l.insulation : 0 }),
  };
}

/** Sections that no longer show the building as it is, for check. */
export function sectionProblems(doc: CadDocument, roofs: FoundRoof[]): { ids: Id[]; message: string }[] {
  const old = sectionsOf(doc);
  if (!old.length) return [];
  const now = new Set(roofs.map((r) => sectionSet(doc, r)?.made));
  const ids = old.filter((e) => !now.has(e.recipe.made)).map((e) => e.carrier.id);
  return ids.length ? [{ ids, message: `The walls, doors, windows or roof have changed since ${ids.length === 1 ? "this building section was" : "these building sections were"} drawn. Call draw.section again, which keeps their places and settings.` }] : [];
}

const STYLES: Partial<Record<PieceRole, StyleRef>> = {
  ...PLAIN,
  // Heavy lines and a tone for what is cut, light lines for what stands behind it.
  cut: SOLID("#b8b8b8", 0.5),
  concrete: { fill: "concrete", penWeight: 0.5 },
  gravel: { fill: "sand", penWeight: 0.18 },
  insulation: { fill: "insulation", penWeight: 0.18 },
  inside: SOLID("#ffffff", 0.18),
  outside: SOLID("#ffffff", 0.25),
  roof: SOLID("#ffffff", 0.25),
  trim: SOLID("#ffffff", 0.18),
  door: SOLID("#ffffff", 0.18),
  base: SOLID("#ececec", 0.18),
  post: SOLID("#ffffff", 0.18),
  board: SOLID("#ffffff", 0.18),
};

export interface MadeSection {
  shapes: Entity[];
  group: Id;
  /** Carries the recipe. */
  ground: PolylineEntity;
  box: { minX: number; minY: number; maxX: number; maxY: number };
  walls: [number, number];
  /** The cut line on the plan, from left to right in the picture. */
  line: [Vec2, Vec2];
}
export function sectionShapes(doc: CadDocument, set: SectionSet, look: SectionLook, o: DrawAt): MadeSection {
  const view = sectionOf(set.spec(look), look.look, look.cut);
  const { plate } = set.spec(look).roof;
  const footing = look.footing > 0;
  const { k, group, shapes, line, text, x0 } = drawView(doc, view, o, SECTION, STYLES, [
    ["TOP OF ROOF", view.top],
    ["TOP OF WALL", plate],
    ["FLOOR", 0],
    ["GROUND", -look.ground],
    ...(footing ? [["BOTTOM OF FOOTING", view.footing] as [string, number]] : []),
  ]);
  const [left, right] = view.ends;
  const z = -look.ground;
  const earth = [
    [left - 12 * k, view.soil[0]],
    [view.soil[1], right + 12 * k],
  ].map(([a, b]) => line([{ x: a, y: z }, { x: b, y: z }], { penWeight: 0.7 }));
  shapes.push(...earth);

  // The names of the rooms, over the doors where nothing else is.
  const size = 2.5;
  const names = doc.entities.flatMap((e) => (isRoomTag(e) && !e.bufferOf ? [{ name: e.room.name.replace(/\s+/g, " ").toUpperCase(), rings: roomRings(e.room.seed, doc) }] : []));
  for (const r of view.rooms) {
    const name = names.filter((n) => n.rings && pointInRings(r.at, n.rings)).map((n) => n.name).join(" / ");
    if (name && textWidth(name, size) * k < r.u1 - r.u0 - 2 * k) shapes.push(text(name, { x: (r.u0 + r.u1) / 2, y: Math.max(plate - 210, plate - 6 * k) - 0.36 * size * k }, size, "center"));
  }
  if (view.attic) shapes.push(text("ATTIC", { x: view.attic.x, y: view.attic.y }, size, "center"));

  // How wide the building is, below it.
  const low = footing ? view.footing : Math.min(z, -200);
  const [a, b] = view.walls;
  const at = (x: number, y: number): Vec2 => ({ x: x + o.at.x, y: y + o.at.y });
  const wide: DimensionEntity = { id: o.newId(), layerId: o.layer.id, kind: "dimension", dimType: "horizontal", points: [at(a, low), at(b, low)], refs: [null, null], linePoint: at((a + b) / 2, low - 8 * k), groups: [group], tags: [SECTION] };
  shapes.push(wide);

  const ground = earth[0];
  ground.section = { ...look, origin: { x: left - 12 * k, y: z }, shapes: shapes.length, made: set.made, roof: set.roof };
  return { group, shapes, ground, box: { minX: x0, minY: low - 11 * k, maxX: right + 12 * k, maxY: view.top + 8 * k }, walls: view.walls, line: view.line };
}

/** A saved section, or null when it is damaged. */
export function readSection(raw: unknown): SectionRecipe | null {
  const r = raw as SectionRecipe | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!r || typeof r !== "object" || !LOOK_WAYS.includes(r.look) || !num(r.cut) || ![r.ground, r.footing, r.roofDepth, r.insulation, r.shapes].every((v) => num(v) && v >= 0) || !["flat", "open"].includes(r.ceiling) || typeof r.made !== "string" || typeof r.roof !== "string" || !r.origin || !num(r.origin.x) || !num(r.origin.y)) return null;
  const { look, cut, ground, footing, roofDepth, ceiling, insulation, origin, shapes, made, roof, title } = r;
  return { look, cut, ground, footing, roofDepth, ceiling, insulation, origin: { x: origin.x, y: origin.y }, shapes, made, roof, ...(typeof title === "string" ? { title } : {}) };
}
