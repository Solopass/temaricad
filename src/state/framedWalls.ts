// Wall sections of a house: one outside wall cut from the footing to the roof, and close-ups of the same cut. The wall, its
// window and the roof over it come from the floor plan and the roof plan. Every view carries what it was made with
// (PolylineEntity.wallCut), so that it can be drawn again.
import { type ElevationOpening, TURN } from "../kernel/elevation";
import { type FramedWall, type FramedWallSpec, WALL_VIEWS, type WallLook, type WallView, clipPieces } from "../kernel/framedWall";
import { isImperial } from "../kernel/panels";
import { buildingSolids } from "../kernel/planDims";
import { booleanPolygons } from "../kernel/regionOps";
import { ROOF_SIDES, type RoofSide, roofAt, roofParts } from "../kernel/roof";
import { spansAt } from "../kernel/section";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import type { CadDocument, DimensionEntity, Entity, Id, Layer, PolylineEntity, StyleRef, TextEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { openingsOf } from "./elevations";
import { LOOKS } from "./looks";
import { wordColumn } from "./panelDetails";
import { planWalls } from "./planDims";
import type { FoundRoof } from "./roof";
import { usualSection } from "./sections";

export const WALL_CUT = "wall section";
export interface WallCutLook {
  /** Side of the building by the page. */
  side: RoofSide;
  /** Where along the wall it is cut: x on the plan for bottom and top, y for left and right. */
  cut: number;
  siding: string;
  roofing: string;
  ground: number;
  footing: number;
  ceiling: "flat" | "open";
  insulation: number;
  roofDepth: number;
}
/** `roof` and `title` are groups, `made` a fingerprint of the wall. */
export type WallCutRecipe = WallCutLook & { view: WallView; origin: Vec2; shapes: number; made: string; roof: string; title?: string };

export const usualWallCut = (units: CadDocument["units"]) => ({ ...usualSection(units), siding: "lap-siding", roofing: "shingles" });
export const VIEW_NAMES: Record<WallView, string> = { wall: "WALL SECTION", base: "SLAB EDGE", sill: "WINDOW SILL", head: "HEAD OF THE OPENING", eave: "EAVE" };
export const viewName = (v: WallView, windowed: boolean) => (v === "head" ? (windowed ? "WINDOW HEAD" : "DOOR HEAD") : VIEW_NAMES[v]);

export interface FoundWallCut {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: WallCutRecipe;
  at: Vec2;
}
export function wallCutsOf(doc: Pick<CadDocument, "entities">): FoundWallCut[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.wallCut || e.bufferOf) return [];
    const group = e.groups?.at(-1);
    const { origin } = e.wallCut;
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], recipe: e.wallCut, at: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

/** One place along an outside wall, with what is there. */
export interface WallPlace {
  side: RoofSide;
  cut: number;
  thick: number;
  /** On the plan, at the outside and the inside of the wall. */
  out: Vec2;
  in: Vec2;
  opening?: ElevationOpening;
  made: string;
}
const UNTURN: Record<RoofSide, (p: Vec2) => Vec2> = { bottom: (p) => p, top: (p) => ({ x: -p.x, y: -p.y }), left: (p) => ({ x: p.y, y: -p.x }), right: (p) => ({ x: -p.y, y: p.x }) };
const swap = (r: Vec2[]) => r.map((p) => ({ x: p.y, y: p.x }));
const hash = (v: unknown) => {
  const s = JSON.stringify(v, (_k, x) => (typeof x === "number" ? Math.round(x * 10) / 10 : x));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

export interface WallCutSet {
  roof: string;
  /** How many doors and windows of the house have no height yet. */
  assumed: number;
  /** Why it can't be cut there, or what is there. */
  place(side: RoofSide, cut: number): WallPlace | string;
  /** Through a window in a wall under an eave where there is one, else through the solid wall. */
  best(side?: RoofSide): WallPlace | string;
  spec(p: WallPlace, l: WallCutLook): FramedWallSpec;
}
/** Null when the walls under the roof are gone. */
export function wallCutSet(doc: CadDocument, roof: FoundRoof): WallCutSet | null {
  const { spec } = roof;
  const buildings = buildingSolids(planWalls(doc)).filter((b) => spec.rings.some((r) => booleanPolygons([r], [b.outer], "intersect").length));
  if (!buildings.length) return null;
  const { list, assumed } = openingsOf(doc, spec.rings);
  const parts = roofParts({ ...spec, extras: undefined });

  const place = (side: RoofSide, cut: number): WallPlace | string => {
    const [T, back] = [TURN[side], UNTURN[side]];
    // Turned so that somebody who looks at the wall stands at the bottom, and swapped to run a line inwards.
    const u = T(side === "bottom" || side === "top" ? { x: cut, y: 0 } : { x: 0, y: cut }).x + 0.37;
    const outer = buildings.flatMap((b) => spansAt(swap(b.outer.map(T)), u)).sort((a, b) => a[0] - b[0])[0];
    if (!outer) return "misses the building";
    const walls = buildings.flatMap((b) => b.bands.flatMap((x) => spansAt(swap(x.pts.map(T)), u))).filter(([a, b]) => a < outer[0] + 5 && b > outer[0] + 5);
    const thick = Math.min(...walls.map(([a, b]) => b - a));
    if (walls.some(([a, b]) => b - a > 600)) return "runs along another wall";
    if (!Number.isFinite(thick) || thick < 40) return "finds no wall";
    const [out, inside] = [back({ x: u - 0.37, y: outer[0] }), back({ x: u - 0.37, y: outer[0] + thick })];
    const over = roofAt(parts, inside);
    if (!over) return "finds no roof over the wall";
    const [p, q] = [back({ x: 0, y: 0 }), back({ x: 0, y: 1 })];
    const rise = over.plane.a * (q.x - p.x) + over.plane.b * (q.y - p.y);
    const slope = Math.hypot(over.plane.a, over.plane.b);
    if (slope > 1e-6 && rise < slope * 0.99) return "is at a gable, where the roof runs along the wall instead of resting on it";
    const opening = list.find((o) => {
      const m = T(o.mid);
      return Math.abs(T(o.along).y) < 0.02 && Math.abs(m.y - outer[0]) < o.deep && Math.abs(m.x - u) < o.width / 2 - 1;
    });
    const { form, plate, heel, eave, fascia } = spec;
    return { side, cut, thick, out, in: inside, ...(opening ? { opening } : {}), made: hash([form, slope, plate, heel, eave, fascia, thick, opening ? [opening.kind, opening.sill, opening.height] : 0]) };
  };

  const best = (only?: RoofSide): WallPlace | string => {
    let why = "finds no wall";
    let solid: WallPlace | undefined;
    for (const side of only ? [only] : ROOF_SIDES) {
      const level = side === "bottom" || side === "top";
      const along = (v: Vec2) => (level ? v.x : v.y);
      const ends = buildings.flatMap((b) => b.outer.map(along));
      const middle = (Math.min(...ends) + Math.max(...ends)) / 2;
      const near = (a: ElevationOpening, b: ElevationOpening) => Math.abs(along(a.mid) - middle) - Math.abs(along(b.mid) - middle);
      const windows = list.filter((o) => o.kind === "window" && Math.abs(TURN[side](o.along).y) < 0.02).sort(near);
      for (const o of windows) {
        // Beside the middle, where the dimensions of the plan have their lines.
        const p = place(side, Math.round(along(o.mid) + o.width / 4));
        if (typeof p !== "string" && p.opening === o) return p;
      }
      if (solid) continue;
      for (let i = 0; i <= 20; i++) {
        const p = place(side, Math.round(middle + ((i % 2 ? 1 : -1) * Math.ceil(i / 2) * (Math.max(...ends) - middle)) / 11));
        if (typeof p === "string") why = p;
        else if (!p.opening) {
          solid = p;
          break;
        }
      }
    }
    return solid ?? why;
  };

  return {
    roof: roof.carrier.groups?.at(-1) ?? roof.carrier.id,
    place,
    best,
    assumed,
    spec: (p, l) => ({
      units: doc.units, imperial: isImperial(doc.units), thick: p.thick, plate: spec.plate, slope: spec.form === "flat" ? 0 : spec.slope, heel: spec.heel, eave: spec.eave, fascia: spec.fascia,
      siding: l.siding, roofing: l.roofing, ground: l.ground, footing: l.footing, ceiling: l.ceiling, insulation: l.insulation, roofDepth: l.roofDepth,
      ...(p.opening ? { opening: { kind: p.opening.kind, sill: p.opening.sill, height: p.opening.height } } : {}),
    }),
  };
}

/** Wall sections that no longer show the wall as it is, for check. */
export function wallCutProblems(doc: CadDocument, roofs: FoundRoof[]): { ids: Id[]; message: string }[] {
  const old = wallCutsOf(doc);
  if (!old.length) return [];
  const sets = roofs.map((r) => wallCutSet(doc, r));
  const ids = old
    .filter((e) => !sets.some((s) => { const p = s?.place(e.recipe.side, e.recipe.cut); return p && typeof p !== "string" && p.made === e.recipe.made; }))
    .map((e) => e.carrier.id);
  return ids.length ? [{ ids, message: "The wall, its window or the roof has changed since this wall section and its details were drawn. Call draw.wallSection again, which keeps their places and settings." }] : [];
}

const { earth, concrete, wood, seen, sheathing, board, glass, flashing, membrane } = LOOKS;
const PAINT: Record<WallLook, StyleRef> = {
  earth, wood, seen, sheathing, board, glass, flashing, membrane,
  concrete: { ...concrete, penWeight: 0.5 },
  gravel: { fill: "sand", penWeight: 0.18 },
  batt: { fill: "insulation", penWeight: 0.18 },
  rigid: { ...LOOKS.insulation, penWeight: 0.25 },
  siding: { fill: "solid", fillColor: "#ffffff", penWeight: 0.25 },
  brick: { fill: "brick", penWeight: 0.35 },
  trim: { fill: "solid", fillColor: "#ffffff", penWeight: 0.25 },
  frame: LOOKS.frame,
  steel: { fill: "solid", fillColor: "#3c4046", penWeight: 0.5 },
  roofing: { fill: "solid", fillColor: "#5b5f66", penWeight: 0.18 },
  retarder: { dash: "dashed", penWeight: 0.5 },
  grade: { penWeight: 0.7 },
  white: { fill: "solid", fillColor: "#ffffff", penWeight: 0.13 },
  thin: { penWeight: 0.18, dash: "dashed" },
};

const TEXT = 2.5;
const WORDS = 52;
/** Paper mm from the picture to the words, and from one row of dimensions to the next. */
const AWAY = 8;
const DIM = 8;

export interface WallCutAt {
  at: Vec2;
  layer: Layer;
  newId(prefix?: string): Id;
  group?: Id;
}
export interface MadeWallCut {
  shapes: Entity[];
  group: Id;
  carrier: PolylineEntity;
  box: { minX: number; minY: number; maxX: number; maxY: number };
  /** Left end of the picture itself, for its title. */
  left: number;
}
/** One view of a wall, at real size; the scale of the layer sets the size of the words. `at` is the floor at the outside of the sheathing. */
export function wallCutShapes(wall: FramedWall, view: WallView, recipe: Omit<WallCutRecipe, "origin" | "shapes" | "view">, o: WallCutAt): MadeWallCut {
  const k = o.layer.scale || 1;
  const b = wall.box[view]!;
  const group = o.group ?? o.newId("g");
  const base = () => ({ id: o.newId(), layerId: o.layer.id, groups: [group], tags: [WALL_CUT] });
  const to = (p: Vec2): Vec2 => ({ x: p.x + o.at.x, y: p.y + o.at.y });
  const line = (pts: Vec2[], style: StyleRef, closed = false): PolylineEntity => ({ ...base(), kind: "polyline", points: pts.map(to), closed, style });
  const shapes: Entity[] = [];
  for (const p of clipPieces(wall.pieces, b)) {
    shapes.push(line(p.pts, PAINT[p.look], p.closed));
    if (p.look === "rigid") shapes.push(line(p.pts, { fill: "crosshatch", noOutline: true, color: "#cdb56a", penWeight: 0.13, fillScale: 1.5 }, true));
  }
  // Where the picture ends and the house goes on.
  const breakLine = (u: number, z0: number, z1: number) => shapes.push(line([{ x: u, y: z0 - 3 * k }, { x: u, y: z1 + 3 * k }], { dash: "dashdot", penWeight: 0.18 }));
  const all = wall.pieces.flatMap((p) => p.pts);
  breakLine(b.u1, b.z0, b.z1);
  if (view !== "wall") for (const z of view === "eave" ? [b.z0] : [b.z0, b.z1]) if (all.some((p) => p.y < z - 5) && all.some((p) => p.y > z + 5)) shapes.push(line([{ x: b.u0, y: z }, { x: b.u1 + 3 * k, y: z }], { dash: "dashdot", penWeight: 0.18 }));

  const words = wall.notes.filter((n) => n.in.includes(view) && n.tip.x > b.u0 && n.tip.x < b.u1 && n.tip.y > b.z0 && n.tip.y < b.z1).map((n) => ({ text: wrapText(n.text, TEXT, WORDS), tip: { x: n.tip.x / k, y: n.tip.y / k }, y: 0 }));
  const [low, high] = wordColumn(words, b.z0 / k, b.z1 / k);
  const x = b.u1 + AWAY * k;
  for (const n of words) {
    const t: TextEntity = { ...base(), kind: "text", position: to({ x, y: n.y * k }), text: n.text.join("\n"), height: TEXT, rotation: 0, align: "left", callout: { points: [to({ x: n.tip.x * k, y: n.tip.y * k })] }, style: { penWeight: 0.18, endingSize: 2.2 } };
    shapes.push(t);
  }
  const dim = (p: Vec2, q: Vec2, linePoint: Vec2, dimType: "vertical" | "horizontal"): DimensionEntity => ({ ...base(), kind: "dimension", dimType, points: [to(p), to(q)], refs: [null, null], linePoint: to(linePoint) });
  let left = b.u0;
  if (view === "wall")
    wall.heights.forEach((row, i) => {
      left = b.u0 - (i + 1) * DIM * k;
      row.forEach((z, j) => j && shapes.push(dim({ x: b.u0, y: row[j - 1] }, { x: b.u0, y: z }, { x: left, y: (z + row[j - 1]) / 2 }, "vertical")));
    });
  let [bottom, top] = [Math.min(b.z0, low * k), Math.max(b.z1, high * k)];
  for (const w of wall.widths) {
    if (w.in !== view) continue;
    const over = view === "eave";
    const y = over ? w.z + 4 * k : b.z0 - 5 * k;
    shapes.push(dim({ x: w.a, y: over ? w.z : b.z0 }, { x: w.b, y: over ? w.z : b.z0 }, { x: (w.a + w.b) / 2, y }, "horizontal"));
    if (over) top = Math.max(top, y + 4 * k);
    else bottom = Math.min(bottom, y - 4 * k);
  }
  if (view === "wall") {
    const t = wrapText("SIZES OF THE FOUNDATION, HEADERS AND ROOF FRAMING ARE USUAL ONES. AN ENGINEER OR THE BUILDING DEPARTMENT CONFIRMS THEM.", TEXT, 100);
    bottom -= 4 * k;
    shapes.push({ ...base(), kind: "text", position: to({ x: b.u0, y: bottom - TEXT * k }), text: t.join("\n"), height: TEXT, rotation: 0, align: "left" });
    bottom -= t.length * TEXT * LINE_HEIGHT * k;
  }
  // One with an outline: a DXF keeps nothing else about the others than their hatch.
  const carrier = shapes.find((e): e is PolylineEntity => e.kind === "polyline" && !e.style?.noOutline)!;
  const first = carrier.points[0];
  carrier.wallCut = { ...recipe, view, origin: { x: first.x - o.at.x, y: first.y - o.at.y }, shapes: shapes.length };
  const wide = Math.max(0, ...words.flatMap((n) => n.text.map((l) => textWidth(l, TEXT))));
  return { shapes, group, carrier, left: b.u0, box: { minX: left - 5 * k, minY: bottom, maxX: x + wide * k, maxY: top } };
}

/** A saved view, or null when it is damaged. */
export function readWallCut(raw: unknown): WallCutRecipe | null {
  const r = raw as WallCutRecipe | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!r || typeof r !== "object" || !WALL_VIEWS.includes(r.view) || !ROOF_SIDES.includes(r.side) || !num(r.cut) || ![r.ground, r.footing, r.insulation, r.roofDepth, r.shapes].every((v) => num(v) && v >= 0) || !["flat", "open"].includes(r.ceiling) || ![r.siding, r.roofing, r.made, r.roof].every((v) => typeof v === "string") || !r.origin || !num(r.origin.x) || !num(r.origin.y)) return null;
  const { view, side, cut, siding, roofing, ground, footing, ceiling, insulation, roofDepth, origin, shapes, made, roof, title } = r;
  return { view, side, cut, siding, roofing, ground, footing, ceiling, insulation, roofDepth, origin: { x: origin.x, y: origin.y }, shapes, made, roof, ...(typeof title === "string" ? { title } : {}) };
}
