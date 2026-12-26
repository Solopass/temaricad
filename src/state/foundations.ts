// Foundation plans of houses, from the walls of the floor plan and the porches of the roof plan. The outside of the first
// foundation wall carries what the plan was made with (PolylineEntity.foundation), so that it can be drawn again.
import { porchPosts } from "../kernel/elevation";
import { type FoundationPlan, foundationPlan } from "../kernel/foundation";
import { BASE } from "../kernel/framedWall";
import { isImperial, sizeText } from "../kernel/panels";
import { buildingSolids } from "../kernel/planDims";
import { booleanPolygons, pointInRing } from "../kernel/regionOps";
import { type Rect, type RoofSide, roofParts } from "../kernel/roof";
import { textWidth } from "../kernel/textMetrics";
import type { CadDocument, Entity, Id, PolylineEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { POST } from "./elevations";
import { planWalls } from "./planDims";
import { type PlanAt, TEXT, planPen } from "./planViews";
import type { FoundRoof } from "./roof";
import { usualSection } from "./sections";

export const FOUNDATION = "foundation plan";
export interface FoundationLook {
  /** Ground below the floor, and bottom of the footings below the ground. */
  ground: number;
  footing: number;
  notes: boolean;
}
/** `roof` and `title` are groups, `made` a fingerprint of the building, `foot` where the title goes, by the floor plan. */
export type FoundationRecipe = FoundationLook & { origin: Vec2; foot: Vec2; shapes: number; made: string; roof: string; title?: string };
export const usualFoundation = (units: CadDocument["units"]): FoundationLook => ({ ground: usualSection(units).ground, footing: usualSection(units).footing, notes: true });

export interface FoundFoundation {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: FoundationRecipe;
  by: Vec2;
}
export function foundationsOf(doc: Pick<CadDocument, "entities">): FoundFoundation[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.foundation || e.bufferOf) return [];
    const group = e.groups?.at(-1);
    const { origin } = e.foundation;
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], recipe: e.foundation, by: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

export interface FoundationSet {
  plan: FoundationPlan;
  outers: Vec2[][];
  porches: { rect: Rect; name: string; side: RoofSide }[];
  roof: string;
  made: string;
}
const hash = (v: unknown) => {
  const s = JSON.stringify(v, (_k, x) => (typeof x === "number" ? Math.round(x) : x));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};
const IN = 25.4;
const pier = (imperial: boolean) => (imperial ? { round: 12 * IN, pad: 20 * IN, joint: 144 * IN } : { round: 300, pad: 500, joint: 3600 });
/** The foundation below the walls under a roof, or below all walls of a drawing without one. Null when there are none. */
export function foundationSet(doc: CadDocument, roof?: FoundRoof): FoundationSet | null {
  const outers = buildingSolids(planWalls(doc)).map((b) => b.outer).filter((o) => !roof || roof.spec.rings.some((r) => booleanPolygons([r], [o], "intersect").length));
  if (!outers.length) return null;
  const imperial = isImperial(doc.units);
  const [{ STEM, PAST }, P] = [BASE(imperial), pier(imperial)];
  const porches = !roof ? [] : porchPosts(roof.spec, roofParts(roof.spec), POST).map(({ x, joined, post, posts }) => {
    const mid = { x: (x.minX + x.maxX) / 2, y: (x.minY + x.maxY) / 2 };
    const facing: Record<RoofSide, RoofSide> = { bottom: "top", top: "bottom", left: "right", right: "left" };
    return {
      rect: { minX: x.minX, minY: x.minY, maxX: x.maxX, maxY: x.maxY },
      name: (x.name ?? "PORCH").toUpperCase(),
      side: joined.length ? facing[joined[0]] : ("bottom" as const),
      posts: posts.map((c) => ({ x: c.x + (Math.sign(mid.x - c.x) * post) / 2, y: c.y + (Math.sign(mid.y - c.y) * post) / 2 })),
    };
  });
  return {
    plan: foundationPlan({ outers, porches, stem: STEM, past: PAST, pier: P.round, pad: P.pad, joint: P.joint }),
    outers, porches,
    roof: roof ? (roof.carrier.groups?.at(-1) ?? roof.carrier.id) : "",
    made: hash([outers, porches.map((p) => [p.rect, p.name, p.posts])]),
  };
}

/** Foundation plans that no longer fit the building, for check. */
export function foundationProblems(doc: CadDocument, roofs: FoundRoof[]): { ids: Id[]; message: string }[] {
  const old = foundationsOf(doc);
  if (!old.length) return [];
  const now = new Set((roofs.length ? roofs : [undefined]).map((r) => foundationSet(doc, r)?.made));
  const ids = old.filter((e) => !now.has(e.recipe.made)).map((e) => e.carrier.id);
  return ids.length ? [{ ids, message: "The outside walls or the porches have changed since this foundation plan was drawn. Call draw.foundation again, which keeps its place and settings." }] : [];
}

/** Paper mm from the dimensions down to the title, and from there to the notes. */
const TITLE = 12;
const NOTES = 14;

export interface MadeFoundation {
  shapes: Entity[];
  group: Id;
  carrier: PolylineEntity;
  /** On the drawing. */
  box: Rect;
  title: Vec2;
}
export function foundationShapes(doc: CadDocument, set: FoundationSet, look: FoundationLook, o: PlanAt): MadeFoundation {
  const pen = planPen(o, FOUNDATION);
  const { k, line, circle } = pen;
  const { plan, outers, porches } = set;
  const { units } = doc;
  const imperial = isImperial(units);
  const pick = (inches: string, metric: string) => (imperial ? inches : metric);
  const size = (mm: number) => sizeText(imperial ? Math.round(mm / IN) * IN : Math.round(mm), units) + pick("", " MM");
  const { SLAB, GRAVEL, STEM, PAST, HIGH, EDGE, DOWN } = BASE(imperial);
  const P = pier(imperial);
  // Below the ground and the slab: hidden lines, as foundation plans show them.
  const hidden = { dash: "hidden", penWeight: 0.25 } as const;
  const walls = plan.walls.map((r) => line(r, { penWeight: 0.7 }, true));
  for (const r of plan.inside) line(r, { penWeight: 0.35 }, true);
  for (const r of plan.footings) line(r, hidden, true);
  for (const s of plan.slabs) for (const r of s.rings) line(r, { penWeight: 0.35 }, true);
  for (const c of plan.piers) {
    circle(c, P.round / 2, hidden);
    line([{ x: c.x - P.pad / 2, y: c.y - P.pad / 2 }, { x: c.x + P.pad / 2, y: c.y - P.pad / 2 }, { x: c.x + P.pad / 2, y: c.y + P.pad / 2 }, { x: c.x - P.pad / 2, y: c.y + P.pad / 2 }], hidden, true);
  }
  for (const j of plan.joints) line(j, { dash: "dashdot", penWeight: 0.18 });

  // What is measured: on every side its own corners and porches, and the whole length at the bottom and the left.
  const whole = { ...pen.box };
  const pts = outers.flat();
  const ends = (v: number[]) => [Math.min(...v), Math.max(...v)];
  const [[x0, x1], [y0, y1]] = [ends(pts.map((p) => p.x)), ends(pts.map((p) => p.y))];
  const near = (a: number, b: number) => Math.abs(a - b) < 5;
  const at: Record<RoofSide, number[]> = { bottom: [], top: [], left: [], right: [] };
  for (const r of outers)
    r.forEach((p, i) => {
      const q = r[(i + 1) % r.length];
      if (near(p.x, q.x)) at[near(Math.max(p.y, q.y), y1) && !near(Math.min(p.y, q.y), y0) ? "top" : "bottom"].push(p.x);
      else at[near(Math.max(p.x, q.x), x1) && !near(Math.min(p.x, q.x), x0) ? "right" : "left"].push(p.y);
    });
  for (const { rect: r, side } of porches) {
    const level = side === "bottom" || side === "top";
    at[side].push(...(level ? [r.minX, r.maxX] : [r.minY, r.maxY]));
    // How far it comes out, at the nearer side when it stands in a corner of the house.
    if (level) {
      const y = side === "bottom" ? r.minY : r.maxY;
      at[y > y0 && y < y1 && x1 - r.maxX < r.minX - x0 ? "right" : "left"].push(y);
    } else {
      const x = side === "left" ? r.minX : r.maxX;
      at[x > x0 && x < x1 && y1 - r.maxY < r.minY - y0 ? "top" : "bottom"].push(x);
    }
  }
  const measured = (side: RoofSide, from: number) => {
    const all = side === "bottom" || side === "top" ? [x0, x1] : [y0, y1];
    const list = [...at[side], ...all].sort((a, b) => a - b).filter((v, i, l) => !i || !near(v, l[i - 1]));
    const own = list.length > 2;
    if (own) pen.string(side, list, from, 1.2);
    // The whole length, unless the first string tells it already.
    const total = (side === "bottom" || side === "left") && !(own && list.findIndex((v) => near(v, all[1])) - list.findIndex((v) => near(v, all[0])) === 1);
    if (total) pen.string(side, all, from, own ? 2.2 : 1.2);
    return +own + +total;
  };
  const rows = { bottom: measured("bottom", whole.minY), left: measured("left", whole.minX), top: measured("top", whole.maxY), right: measured("right", whole.maxX) };
  const deep = (n: number) => (n ? (n * 8 + 5) * k : 0);

  // The words point at the right end of what they are about, next to them.
  const [right] = plan.panels.map((r) => ({ r, x: r.maxX })).sort((a, b) => b.x - a.x || a.r.minY - b.r.minY);
  const free = porches.filter((p) => p.side === "right").map((p) => p.rect);
  /** A place on the outside at the right, without a porch in front of it. */
  const edges = outers.flatMap((r) => r.map((a, i): [Vec2, Vec2] => [a, r[(i + 1) % r.length]])).filter(([a, b]) => Math.abs(a.x - b.x) < 5 && Math.abs(a.y - b.y) > 100).sort((a, b) => b[0].x - a[0].x || Math.abs(b[0].y - b[1].y) - Math.abs(a[0].y - a[1].y));
  const [e0, e1] = edges[0].map((p) => p.y).sort((a, b) => a - b);
  const spots = Array.from({ length: 19 }, (_, i) => e0 + ((e1 - e0) * (i + 1)) / 20);
  const open = spots.filter((y) => !free.some((r) => y > r.minY - P.pad && y < r.maxY + P.pad));
  const spot = (t: number) => (open.length ? open : spots)[Math.floor(t * ((open.length ? open : spots).length - 1))];
  const wallX = edges[0][0].x;
  // The last upright one, so that the line to it crosses it instead of running along.
  const upright = ([p, q]: [Vec2, Vec2]) => (near(p.x, q.x) ? 1 : 0);
  const joint = [...plan.joints].sort((a, b) => upright(b) - upright(a) || b[0].x - a[0].x)[0];
  const words = [
    { text: `CONCRETE FOOTING ${size(STEM + 2 * PAST)} WIDE x ${size(HIGH)}, ${pick("2 #4 BARS", "2 BARS 12 MM")}`, tip: { x: wallX + PAST * 0.6, y: spot(0.9) } },
    { text: `CONCRETE WALL, ${size(STEM)}`, tip: { x: wallX - STEM / 2, y: spot(0.7) } },
    { text: `CONCRETE SLAB, ${size(SLAB)}, ON ${pick("10 MIL", "0.25 MM")} VAPOR RETARDER AND ${size(GRAVEL)} OF CLEAN GRAVEL`, tip: { x: right.r.maxX - (right.r.maxX - right.r.minX) * 0.25, y: right.r.minY + (right.r.maxY - right.r.minY) * 0.6 } },
    ...(joint ? [{ text: `CONTROL JOINT, CUT ${size(SLAB / 4)} DEEP`, tip: { x: joint[0].x + (joint[1].x - joint[0].x) * 0.4, y: joint[0].y + (joint[1].y - joint[0].y) * 0.4 } }] : []),
  ];
  if (plan.piers.length) {
    const c = [...plan.piers].sort((a, b) => b.x - a.x || a.y - b.y)[0];
    words.push({ text: `ROUND PIER ${size(P.round)} ON A FOOTING ${size(P.pad)} SQUARE x ${size(HIGH)}, ${plan.piers.length} ${plan.piers.length === 1 ? "PLACE" : "PLACES"}`, tip: { x: c.x + P.round * 0.35, y: c.y + P.round * 0.2 } });
  }
  // The name of a porch slab stands in it where it fits.
  for (const p of porches) {
    const { minX, minY, maxX, maxY } = p.rect;
    const mid = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    if (outers.some((r) => pointInRing(mid, r))) continue;
    const said = `${p.name} SLAB, ${size(SLAB)}`;
    if (textWidth(said, TEXT) * k < maxX - minX - 2 * k && maxY - minY > 5 * k) pen.text(said, { x: mid.x, y: mid.y - 0.36 * TEXT * k }, { align: "center" });
    else words.push({ text: said, tip: { x: maxX - (maxX - minX) * 0.3, y: mid.y } });
  }
  const column = pen.column(whole.maxX + deep(rows.right), words, whole.minY, whole.maxY);

  let low = Math.min(whole.minY - deep(rows.bottom), column.low);
  const title = { x: whole.minX, y: low - TITLE * k };
  if (look.notes) {
    const top = title.y - NOTES * k;
    low = top - pen.notes("FOUNDATION NOTES", [
      `BOTTOM OF ALL FOOTINGS ${size(look.footing)} OR MORE BELOW THE FINISHED GROUND, BELOW THE FROST, ON UNDISTURBED SOIL. THE FLOOR IS ${size(look.ground)} ABOVE THE GROUND.`,
      `ANCHOR BOLTS ${pick('1/2" AT MOST 6\'-0" APART, 7" INTO THE CONCRETE, ONE WITHIN 12" OF EACH END OF EVERY PLATE', "12 MM, AT MOST 1.8 M APART, 180 MM INTO THE CONCRETE, ONE WITHIN 300 MM OF EACH END OF EVERY PLATE")}, TWO PER PLATE AT LEAST.`,
      `RIGID INSULATION ${size(EDGE)}${pick(" (R-10)", "")} ON THE INSIDE OF THE CONCRETE WALL, ${size(DOWN)} DOWN.`,
      "THE JOINTS ARE CUT AS SOON AS THE SLAB CAN CARRY THE SAW, WITHIN A DAY. PIPES AND SLEEVES ARE SET BEFORE THE CONCRETE IS POURED.",
      "INSIDE WALLS STAND ON THE SLAB. ONE THAT CARRIES THE ROOF OR A FLOOR NEEDS A FOOTING OF ITS OWN.",
      "SIZES ARE USUAL ONES FOR A SMALL WOOD-FRAMED HOUSE. SOIL, FROST, WIND AND EARTHQUAKES AT THE PLACE CAN ASK FOR MORE. AN ENGINEER OR THE BUILDING DEPARTMENT CONFIRMS THEM.",
    ], title.x, top, Math.min(170, Math.max(110, (whole.maxX - whole.minX) / k)));
  } else low = title.y;

  const carrier = walls[0];
  carrier.foundation = { ...look, origin: outers[0][0], foot: title, shapes: pen.shapes.length, made: set.made, roof: set.roof };
  const there = (r: Rect): Rect => ({ minX: r.minX + o.by.x, minY: r.minY + o.by.y, maxX: r.maxX + o.by.x, maxY: r.maxY + o.by.y });
  return {
    shapes: pen.shapes, group: pen.group, carrier,
    title: { x: title.x + o.by.x, y: title.y + o.by.y },
    box: there({ minX: whole.minX - deep(rows.left), minY: low, maxX: column.right, maxY: Math.max(whole.maxY + deep(rows.top), column.high) }),
  };
}

/** A saved foundation plan, or null when it is damaged. */
export function readFoundation(raw: unknown): FoundationRecipe | null {
  const r = raw as FoundationRecipe | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!r || typeof r !== "object" || ![r.ground, r.footing, r.shapes].every((v) => num(v) && v >= 0) || typeof r.notes !== "boolean" || typeof r.made !== "string" || typeof r.roof !== "string" || !r.origin || !num(r.origin.x) || !num(r.origin.y) || !r.foot || !num(r.foot.x) || !num(r.foot.y)) return null;
  const { ground, footing, notes, origin, foot, shapes, made, roof, title } = r;
  return { ground, footing, notes, origin: { x: origin.x, y: origin.y }, foot: { x: foot.x, y: foot.y }, shapes, made, roof, ...(typeof title === "string" ? { title } : {}) };
}
