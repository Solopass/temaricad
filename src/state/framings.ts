// Roof framing plans of houses, from the floor plan and the roof plan. The outside of the first building carries what the
// plan was made with (PolylineEntity.framing), so that it can be drawn again.
import type { ElevationOpening } from "../kernel/elevation";
import { box } from "../kernel/elevation";
import { type Bay, type Frame, type FramingPlan, framingPlan, headerFor } from "../kernel/framing";
import { isImperial, sizeText } from "../kernel/panels";
import { buildingSolids } from "../kernel/planDims";
import { booleanPolygons, pointInRing } from "../kernel/regionOps";
import type { Rect, RoofSide } from "../kernel/roof";
import { textWidth } from "../kernel/textMetrics";
import type { CadDocument, Entity, Id, PolylineEntity, StyleRef } from "../kernel/types";
import { formatLength } from "../kernel/units";
import type { Vec2 } from "../kernel/vec";
import { openingsOf } from "./elevations";
import { planWalls } from "./planDims";
import { type PlanAt, type PorchPlace, TEXT, fingerprint, planPen, porchPlaces } from "./planViews";
import { type FoundRoof, type RoofDrawing, roofDrawing, slopeWords } from "./roof";

export const FRAMING = "roof framing plan";
export interface FramingLook {
  frame: Frame;
  /** From one truss, rafter or joist to the next. */
  spacing: number;
  notes: boolean;
}
/** `roof` and `title` are groups, `made` a fingerprint of the building, `foot` where the title goes, by the floor plan. */
export type FramingRecipe = FramingLook & { origin: Vec2; foot: Vec2; shapes: number; made: string; roof: string; title?: string };
export const FRAMES: Frame[] = ["trusses", "rafters"];
const IN = 25.4;
export const usualSpacing = (units: CadDocument["units"]) => (isImperial(units) ? 24 * IN : 600);

export interface FoundFraming {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: FramingRecipe;
  by: Vec2;
}
export function framingsOf(doc: Pick<CadDocument, "entities">): FoundFraming[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.framing || e.bufferOf) return [];
    const group = e.groups?.at(-1);
    const { origin } = e.framing;
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], recipe: e.framing, by: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

export interface FramingSet {
  outers: Vec2[][];
  /** Rooms: what the walls leave open. */
  rooms: Vec2[][];
  porches: PorchPlace[];
  drawing: RoofDrawing;
  spec: FoundRoof["spec"];
  plan(look: FramingLook): FramingPlan;
  roof: string;
  made: string;
}
/** Null when the walls under the roof are gone. */
export function framingSet(doc: CadDocument, roof: FoundRoof): FramingSet | null {
  const { spec } = roof;
  const solids = buildingSolids(planWalls(doc)).filter((b) => spec.rings.some((r) => booleanPolygons([r], [b.outer], "intersect").length));
  if (!solids.length) return null;
  const drawing = roofDrawing(spec);
  const n = drawing.parts.length - (spec.extras?.length ?? 0);
  const { list } = openingsOf(doc, spec.rings, true);
  const outers = solids.map((b) => b.outer);
  const bands = solids.flatMap((b) => b.bands.map((x) => x.pts));
  return {
    outers, drawing, spec,
    rooms: solids.flatMap((b) => b.holes),
    porches: porchPlaces(spec),
    plan: (l) => framingPlan({ form: spec.form, frame: l.frame, spacing: l.spacing, main: drawing.parts.slice(0, n), porches: drawing.parts.slice(n), faces: drawing.faces, outline: drawing.outline, rings: outers, bands, openings: list, overhang: spec.rake }),
    roof: roof.carrier.groups?.at(-1) ?? roof.carrier.id,
    made: fingerprint([spec, bands, list.map((o) => [o.mid, o.width])]),
  };
}

/** Framing plans that no longer fit the building, for check. */
export function framingProblems(doc: CadDocument, roofs: FoundRoof[]): { ids: Id[]; message: string }[] {
  const old = framingsOf(doc);
  if (!old.length) return [];
  const now = new Set(roofs.map((r) => framingSet(doc, r)?.made));
  const ids = old.filter((e) => !now.has(e.recipe.made)).map((e) => e.carrier.id);
  return ids.length ? [{ ids, message: "The walls, their openings or the roof have changed since this roof framing plan was drawn. Call draw.framing again, which keeps its place and settings." }] : [];
}

/** Paper mm from the dimensions down to the title, from there to the schedule, and from one block to the next. */
const TITLE = 12;
const NEXT = 14;
const GAP = 7;
/** Beam of a porch, and what a header reaches past its opening onto the jack studs. */
const BEAM = 90;
const BEARING = 38;
const BLACK: StyleRef = { fill: "solid", penWeight: 0.18 };

export interface MadeFraming {
  shapes: Entity[];
  group: Id;
  carrier: PolylineEntity;
  /** On the drawing. */
  box: Rect;
  title: Vec2;
  /** For the answer: how many of each, and marks with their sizes. */
  counts: Record<string, number>;
  marks: { mark: string; size: string; where: string; count: number }[];
}
export function framingShapes(doc: CadDocument, set: FramingSet, look: FramingLook, o: PlanAt): MadeFraming {
  const pen = planPen(o, FRAMING);
  const { k, line } = pen;
  const { outers, porches, drawing, spec } = set;
  const { units } = doc;
  const imperial = isImperial(units);
  const pick = (inches: string, metric: string) => (imperial ? inches : metric);
  const long = (mm: number) => (imperial ? formatLength(mm, units) : `${Math.round(mm)} MM`);
  const size = (mm: number) => sizeText(imperial ? Math.round(mm / IN) * IN : Math.round(mm), units) + pick("", " MM");
  const plan = set.plan(look);
  const flat = spec.form === "flat";
  const trusses = look.frame === "trusses" && !flat;
  const every = `AT ${size(look.spacing)} ON CENTER`;

  // Walls below, light, then what stands on them.
  const walls = outers.map((r) => line(r, { penWeight: 0.5 }, true));
  for (const r of set.rooms) line(r, { penWeight: 0.13 }, true);
  for (const r of drawing.outline) line(r, { dash: "hidden", penWeight: 0.25 }, true);
  const style: Record<FramingPlan["members"][number]["kind"], StyleRef> = {
    truss: { dash: "dashdot", penWeight: 0.25 }, rafter: { penWeight: 0.18 }, joist: { penWeight: 0.18 }, porch: { penWeight: 0.18 }, valley: { penWeight: 0.18 }, end: { penWeight: 0.5 },
  };
  for (const m of plan.members) line([m.a, m.b], style[m.kind]);
  const inner = drawing.edges.filter((e) => !e.outer && (e.kind === "ridge" || e.kind === "hip" || e.kind === "valley"));
  for (const e of inner) line([e.a, e.b], trusses ? { dash: e.kind === "ridge" ? "center" : "solid", penWeight: 0.35 } : { penWeight: 0.7 });

  // Porch beams from post to post and to the house, just inside the edge.
  const beamRects = porches.flatMap(({ rect: r, joined, post }) => {
    const b = Math.min(BEAM, post);
    const at = (post - b) / 2;
    const all: Record<RoofSide, Vec2[]> = {
      bottom: box(r.minX, r.minY + at, r.maxX, r.minY + at + b), top: box(r.minX, r.maxY - at - b, r.maxX, r.maxY - at),
      left: box(r.minX + at, r.minY, r.minX + at + b, r.maxY), right: box(r.maxX - at - b, r.minY, r.maxX - at, r.maxY),
    };
    return (Object.keys(all) as RoofSide[]).filter((s) => !joined.includes(s)).map((side) => ({ side, ring: all[side], long: side === "bottom" || side === "top" ? r.maxX - r.minX : r.maxY - r.minY, rect: r }));
  });
  for (const b of beamRects) line(b.ring, { fill: "gray50", penWeight: 0.25 }, true);
  for (const p of porches) for (const c of p.posts) line(box(c.x - p.post / 2, c.y - p.post / 2, c.x + p.post / 2, c.y + p.post / 2), BLACK, true);
  for (const [a, b] of plan.beams) line([a, b], { penWeight: 1.4 });

  // Headers, with one mark for each size.
  const sized = plan.headers.map((h) => ({ ...h, header: headerFor(h.opening.width, h.span) }));
  const kinds = [...new Set(sized.map((h) => h.header?.index ?? 99))].sort((a, b) => a - b);
  const markOf = (h: (typeof sized)[number]) => `H${kinds.indexOf(h.header?.index ?? 99) + 1}`;
  const away = (o: ElevationOpening): Vec2 => {
    const n = { x: -o.along.y, y: o.along.x };
    const d = o.deep / 2 + 50;
    const out = !outers.some((r) => pointInRing({ x: o.mid.x + n.x * d, y: o.mid.y + n.y * d }, r));
    return out ? n : { x: -n.x, y: -n.y };
  };
  const labels: (() => void)[] = [];
  for (const h of sized) {
    const { mid, along, width, deep } = h.opening;
    const [u, v] = [width / 2 + BEARING, deep / 2];
    const at = (s: number, t: number): Vec2 => ({ x: mid.x + along.x * s - along.y * t, y: mid.y + along.y * s + along.x * t });
    line([at(-u, -v), at(u, -v), at(u, v), at(-u, v)], BLACK, true);
    const n = away(h.opening);
    const d = v + (Math.abs(n.x) > 0.5 ? textWidth("H1", TEXT, { bold: true }) / 2 + 1.2 : TEXT / 2 + 1.2) * k;
    labels.push(() => pen.label([markOf(h)], { x: mid.x + n.x * d, y: mid.y + n.y * d }, { bold: true }));
  }
  const longest = Math.max(0, ...beamRects.map((b) => b.long));
  const porchBeam = beamRects.length ? headerFor(Math.max(longest, 73 * IN), 144 * IN) : null;
  let beams = 0;
  const [B, G] = [beamRects.length ? `B${++beams}` : "", plan.beams.length ? `B${++beams}` : ""];
  // One mark for every porch, on its front.
  for (const p of porches) {
    const b = beamRects.filter((x) => x.rect === p.rect).sort((x, y) => Number(y.side === p.side) - Number(x.side === p.side))[0];
    if (!b) continue;
    const [cx, cy] = [(b.ring[0].x + b.ring[2].x) / 2, (b.ring[0].y + b.ring[2].y) / 2];
    const level = b.side === "bottom" || b.side === "top";
    // Inside of the beam, beside its middle, where a ridge ends.
    const step = (b.side === "bottom" || b.side === "left" ? 1 : -1) * 3.6 * k;
    labels.push(() => pen.label([B], level ? { x: cx + b.long / 4, y: cy + step } : { x: cx + step * 1.2, y: cy + b.long / 4 }, { bold: true }));
  }
  for (const [p, q] of plan.beams) labels.push(() => pen.label([G], { x: p.x + (q.x - p.x) * 0.25 + (Math.abs(p.x - q.x) < 5 ? 4 * k : 0), y: p.y + (q.y - p.y) * 0.25 + (Math.abs(p.x - q.x) < 5 ? 0 : 3.2 * k) }, { bold: true }));

  // What goes across every part of the house, and which way.
  const name = trusses ? "ROOF TRUSSES" : flat ? "ROOF JOISTS" : "RAFTERS";
  const words: { text: string; tip: Vec2 }[] = [];
  let told = false;
  const say = (b: Bay) => {
    const { rect: r, run } = b;
    const [w, h] = [r.maxX - r.minX, r.maxY - r.minY];
    const lines = [`${name} ${every}`, `${trusses || flat ? "SPAN" : "WALL TO WALL"} ${long(b.span)}${flat ? "" : `, SLOPE ${slopeWords(spec.slope, units).toUpperCase()}`}`, ...(trusses ? [`${size(spec.heel)} HEEL AT THE OUTSIDE OF THE WALL`] : [])];
    const wide = Math.max(...lines.map((l) => textWidth(l, TEXT))) * k + 6 * k;
    const T = (s: number, t: number): Vec2 => (run === "x" ? { x: r.minX + s * w, y: r.minY + t * h } : { x: r.minX + t * w, y: r.minY + s * h });
    // The arrow stands clear of the words, between two members.
    const arrow = 0.08 * (run === "x" ? h : w);
    const t = Math.max(look.spacing * 1.5, arrow - (arrow % look.spacing) + look.spacing / 2) / (run === "x" ? h : w);
    if (t < 0.5) line([T(0, t), T(1, t)], { penWeight: 0.25, startEnding: "arrow", endEnding: "arrow", endingSize: 2.5 });
    if (wide < w * 0.8 && h > 16 * k) {
      labels.push(() => pen.label(lines, run === "y" ? { x: (r.minX + r.maxX) / 2 + 2 * k, y: r.minY + h * 0.3 } : { x: (r.minX + r.maxX) / 2, y: r.minY + h * 0.45 }, { frame: true }));
      told = true;
    }
  };
  for (const b of plan.bays) say(b);
  for (const l of labels) l();

  const whole = { ...pen.box };
  const rows = pen.measure(outers, porches, whole);

  // The words at the right, each with a tip on the last of its kind.
  const last = (kind: FramingPlan["members"][number]["kind"]) => plan.members.filter((m) => m.kind === kind).sort((a, b) => Math.max(b.a.x, b.b.x) - Math.max(a.a.x, a.b.x) || Math.hypot(b.a.x - b.b.x, b.a.y - b.b.y) - Math.hypot(a.a.x - a.b.x, a.a.y - a.b.y))[0];
  const on = (m: { a: Vec2; b: Vec2 }, t: number): Vec2 => ({ x: m.a.x + (m.b.x - m.a.x) * t, y: m.a.y + (m.b.y - m.a.y) * t });
  const end = last("end");
  if (end) words.push({ text: trusses ? "GABLE END TRUSS, BRACED TO THE ROOF" : "RAFTERS OVER THE GABLE WALL", tip: on(end, 0.72) });
  const main = last(trusses ? "truss" : flat ? "joist" : "rafter");
  if (!told && main) words.push({ text: `${name} ${every}`, tip: on(main, 0.6) });
  const valley = last("valley");
  if (valley) words.push({ text: `VALLEY RAFTERS ${every} ON THE SHEATHING OF THE ROOF BELOW`, tip: on(valley, 0.7) });
  const porch = last("porch");
  if (porch) words.push({ text: `RAFTERS OF THE PORCH ${every}, SIZE BY SPAN`, tip: on(porch, 0.75) });
  if (!trusses) {
    const edge = (kind: string) => inner.filter((e) => e.kind === kind).sort((a, b) => Math.max(b.a.x, b.b.x) - Math.max(a.a.x, a.b.x))[0];
    const [ridge, hip, dip] = [edge("ridge"), edge("hip"), edge("valley")];
    if (ridge) words.push({ text: "RIDGE BEAM, OR A RIDGE BOARD WHERE CEILING JOISTS TIE THE RAFTERS TOGETHER", tip: ridge.b.x > ridge.a.x ? ridge.b : ridge.a });
    if (hip) words.push({ text: "HIP RAFTER, SIZE BY SPAN", tip: on(hip, 0.5) });
    if (dip) words.push({ text: "VALLEY RAFTER, SIZE BY SPAN", tip: on(dip, 0.5) });
  }
  const top = Math.max(...outers.flat().map((p) => p.y));
  const right = Math.max(...drawing.outline.flat().filter((p) => p.y > top - 1).map((p) => p.x));
  words.push({ text: `EDGE OF THE ROOF, ${size(flat ? spec.rake : spec.eave)} PAST THE WALLS${spec.form === "gable" && Math.abs(spec.eave - spec.rake) > 5 ? `, ${size(spec.rake)} AT GABLES` : ""}`, tip: { x: right, y: top } });
  const column = pen.column(whole.maxX + rows.right, words, whole.minY, whole.maxY);

  let low = Math.min(whole.minY - rows.bottom, column.low);
  const title = { x: whole.minX, y: low - TITLE * k };
  low = title.y - NEXT * k;

  const support = (jacks: number) => `${jacks} JACK ${jacks === 1 ? "STUD" : "STUDS"}, 1 KING STUD`;
  const marks: MadeFraming["marks"] = [];
  const table = [["MARK", "SIZE", "WHERE", "NO.", "SUPPORT AT EACH END"]];
  const put = (mark: string, words: string, where: string, count: number, ends: string) => {
    marks.push({ mark, size: words, where, count });
    table.push([mark, words, where, String(count), ends]);
  };
  for (const kind of kinds) {
    const list = sized.filter((h) => (h.header?.index ?? 99) === kind);
    const widest = Math.max(...list.map((h) => h.opening.width));
    const { header } = list[0];
    put(markOf(list[0]), header ? pick(header.size.imperial, `${header.size.metric} MM`) : "BY AN ENGINEER", `OPENINGS UP TO ${long(widest)}`, list.length, header ? support(Math.max(...list.map((h) => h.header!.jacks))) : "BY AN ENGINEER");
  }
  if (B) put(B, porchBeam ? pick(porchBeam.size.imperial, `${porchBeam.size.metric} MM`) : "BY AN ENGINEER", `PORCH, UP TO ${long(longest)}`, beamRects.length, `${pick("6x6", "140x140 MM")} POST WITH POST CAP`);
  if (G) put(G, "BY AN ENGINEER", trusses ? "TRUSSES END OVER NO WALL" : "ROOF ENDS OVER NO WALL", plan.beams.length, "BY AN ENGINEER");
  if (table.length > 1) low -= pen.table("HEADERS AND BEAMS", table, title.x, low);
  if (look.notes) {
    if (table.length > 1) low -= GAP * k;
    low -= pen.notes("ROOF FRAMING NOTES", [
      trusses
        ? "THE TRUSS MAKER DESIGNS THE TRUSSES AND THEIR BRACING FOR THE SNOW AND WIND AT THE PLACE. TRUSSES ARE NOT CUT OR CHANGED."
        : `${flat ? "ROOF JOISTS" : "RAFTERS"} ARE SIZED BY SPAN, WOOD AND SNOW FROM THE TABLES OF THE BUILDING CODE.${flat ? " THE ROOF FALLS TO ITS DRAINS BY TAPERED INSULATION OR SLOPED JOISTS." : " WITHOUT CEILING JOISTS THE RIDGE IS A BEAM ON POSTS DOWN TO THE FOUNDATION."}`,
      `EVERY ${trusses ? "TRUSS" : flat ? "JOIST" : "RAFTER"} IS TIED TO THE TOP PLATE WITH A METAL CONNECTOR AGAINST THE WIND.`,
      `SHEATHING ${pick('7/16"', "12 MM")}, ITS LONG SIDE ACROSS THE FRAMING, WITH STAGGERED ENDS${look.spacing > 500 ? " AND CLIPS BETWEEN SUPPORTS" : ""}.`,
      ...(kinds.some((x) => x < 99) ? [`HEADERS AFTER TABLE R602.7(1) OF THE RESIDENTIAL CODE 2018: ROOF AND CEILING ONLY, GROUND SNOW UP TO ${pick("30 PSF", "1.4 KN/M2")}${pick("", ", NEXT LARGER METRIC SIZES")}. MORE SNOW OR A FLOOR ABOVE TAKES LARGER ONES.`] : []),
      "SIZES ARE USUAL ONES FOR A SMALL WOOD-FRAMED HOUSE. AN ENGINEER OR THE BUILDING DEPARTMENT CONFIRMS THEM.",
    ], title.x, low, Math.min(170, Math.max(120, (whole.maxX - whole.minX) / k)));
  }

  const carrier = walls[0];
  carrier.framing = { ...look, origin: outers[0][0], foot: title, shapes: pen.shapes.length, made: set.made, roof: set.roof };
  const there = (r: Rect): Rect => ({ minX: r.minX + o.by.x, minY: r.minY + o.by.y, maxX: r.maxX + o.by.x, maxY: r.maxY + o.by.y });
  const counts: Record<string, number> = {};
  for (const m of plan.members) counts[m.kind] = (counts[m.kind] ?? 0) + 1;
  return {
    shapes: pen.shapes, group: pen.group, carrier, counts, marks,
    title: { x: title.x + o.by.x, y: title.y + o.by.y },
    box: there({ minX: whole.minX - rows.left, minY: low, maxX: column.right, maxY: Math.max(whole.maxY + rows.top, column.high) }),
  };
}

/** A saved framing plan, or null when it is damaged. */
export function readFraming(raw: unknown): FramingRecipe | null {
  const r = raw as FramingRecipe | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!r || typeof r !== "object" || !FRAMES.includes(r.frame) || !num(r.spacing) || r.spacing < 100 || !num(r.shapes) || typeof r.notes !== "boolean" || typeof r.made !== "string" || typeof r.roof !== "string" || ![r.origin, r.foot].every((p) => p && num(p.x) && num(p.y))) return null;
  const { frame, spacing, notes, origin, foot, shapes, made, roof, title } = r;
  return { frame, spacing, notes, origin: { x: origin.x, y: origin.y }, foot: { x: foot.x, y: foot.y }, shapes, made, roof, ...(typeof title === "string" ? { title } : {}) };
}
