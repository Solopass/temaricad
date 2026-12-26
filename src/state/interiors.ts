// Views of the inside walls of rooms, worked out from the floor plan: its walls, doors and windows, fixtures and counters.
// The outline of a wall carries what its view was made with (PolylineEntity.interior), so that it can be drawn again.
import { type Fixture, type FixtureKind, INSIDE_WAYS, type InsideRoom, type InsideRole, type InsideWall, type InsideWay, furnished, insideView, insideWall, onPlan, spanOf, usualInside } from "../kernel/interior";
import { isPlanNote } from "../kernel/openingTags";
import { isImperial } from "../kernel/panels";
import { type PrimContext, entityBBox } from "../kernel/prims";
import { pointInRings } from "../kernel/regionOps";
import type { Rect } from "../kernel/roof";
import { textWidth } from "../kernel/textMetrics";
import type { BBox, CadDocument, Entity, Id, PolylineEntity, StyleRef } from "../kernel/types";
import { type Vec2, add } from "../kernel/vec";
import { openingsOf, sideName, usualLook } from "./elevations";
import { PLAIN, SOLID } from "./looks";
import { openingsIn } from "./openingSchedule";
import { planWalls } from "./planDims";
import { type PlanAt, fingerprint, planPen } from "./planViews";
import { ceilingFromRoof, listedRooms } from "./roomSchedule";
import { roomRings, walledRings } from "./roomTags";
import { LOOKS, SMALL_R } from "./viewMarks";

export const INTERIOR = "interior elevation";

/** `room` is the room's name on the plan, `title` a group, `made` a fingerprint of what stands at the wall. */
export interface InteriorRecipe {
  room: Id;
  look: InsideWay;
  cabinets: boolean;
  origin: Vec2;
  shapes: number;
  made: string;
  title?: string;
}
export interface FoundInterior {
  carrier: PolylineEntity;
  members: Entity[];
  recipe: InteriorRecipe;
  by: Vec2;
}
export function interiorsOf(doc: Pick<CadDocument, "entities">): FoundInterior[] {
  return doc.entities.flatMap((e) => {
    if (e.kind !== "polyline" || !e.interior || e.bufferOf) return [];
    const group = e.groups?.at(-1);
    const { origin } = e.interior;
    return [{ carrier: e, members: group ? doc.entities.filter((x) => x.groups?.at(-1) === group) : [e], recipe: e.interior, by: { x: e.points[0].x - origin.x, y: e.points[0].y - origin.y } }];
  });
}

const KINDS: [FixtureKind, RegExp][] = [
  ["dishwasher", /dish ?washer/i], ["water-heater", /water.?heater|boiler/i], ["washer", /washer|washing machine/i], ["dryer", /dryer/i],
  ["tub", /\btub\b|bath ?tub/i], ["shower", /shower/i], ["toilet", /toilet|\bwc\b/i], ["vanity", /vanity/i], ["sink", /\bsink\b|basin|lavatory/i],
  ["stove", /stove|\brange\b|cook ?top|cooker/i], ["fridge", /fridge|refrigerator/i],
];
const MACHINES: FixtureKind[] = ["stove", "fridge", "dishwasher"];

/** Everything on the plan that can stand at a wall. */
function plan(doc: CadDocument, ctx?: PrimContext) {
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const names = new Map(doc.symbols.map((s) => [s.id, s.name]));
  const fixtures: Fixture[] = [];
  const lines: [Vec2, Vec2][] = [];
  const string = (pts: Vec2[], closed: boolean) => pts.forEach((p, i) => (i < pts.length - 1 || closed) && lines.push([p, pts[(i + 1) % pts.length]]));
  for (const e of doc.entities) {
    if (e.bufferOf || !shown.has(e.layerId) || isPlanNote(e)) continue;
    if (e.kind === "symbol") {
      const kind = KINDS.find(([, words]) => words.test(`${e.symbolId} ${names.get(e.symbolId) ?? ""}`))?.[0];
      const turns = e.rotation / (Math.PI / 2);
      const b = kind && Math.abs(turns - Math.round(turns)) < 0.01 ? entityBBox(e, ctx) : null;
      if (!kind || !b) continue;
      const turn = (x: number, y: number): Vec2 => ({ x: Math.round(x * Math.cos(e.rotation) - y * Math.sin(e.rotation)), y: Math.round(x * Math.sin(e.rotation) + y * Math.cos(e.rotation)) });
      // The drain of the program's own tub is at its left end; the basin of a vanity is in its middle.
      const drain = kind === "vanity" ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : e.symbolId === "builtin:tub" ? add(e.position, turn(-520 * e.scaleX, 0)) : undefined;
      fixtures.push({ kind, min: { x: b.minX, y: b.minY }, max: { x: b.maxX, y: b.maxY }, back: turn(0, Math.sign(e.scaleY)), ...(drain ? { drain } : {}) });
    } else if ((e.kind === "ellipse" || e.kind === "circle") && !e.groups?.length) {
      // Drawn into a counter it is a basin.
      const b = entityBBox(e, ctx);
      if (b && [b.maxX - b.minX, b.maxY - b.minY].every((v) => v > 230 && v < 650)) fixtures.push({ kind: "sink", min: { x: b.minX, y: b.minY }, max: { x: b.maxX, y: b.maxY }, back: { x: 0, y: 0 } });
    } else if (e.style?.dash && e.style.dash !== "solid") continue;
    else if (e.kind === "line") lines.push([e.a, e.b]);
    else if (e.kind === "polyline" && !e.bulges?.some(Boolean)) string(e.points, e.closed);
    else if (e.kind === "polygon" && !e.mask && !e.picture) string(e.points, true);
    else if (e.kind === "rect") {
      const [c, s] = [Math.cos(e.rotation), Math.sin(e.rotation)];
      string([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: e.center.x + (x * e.width * c - y * e.height * s) / 2, y: e.center.y + (x * e.width * s + y * e.height * c) / 2 })), true);
    }
  }
  return { fixtures, lines };
}

const plain = (s: string) => s.replace(/\s+/g, " ").trim().toUpperCase();
export interface RoomInside {
  tag: Id;
  layerId: Id;
  /** As the plan has it, and what the views are called. */
  name: string;
  title: string;
  room: InsideRoom;
  walls: InsideWall[];
  /** The height of the ceiling is not known. */
  assumed: boolean;
  /** Doors and windows without a height, by wall. */
  bare: Set<InsideWay>;
}
export function roomsInside(doc: CadDocument, ctx?: PrimContext): RoomInside[] {
  const tags = listedRooms(doc, ctx);
  if (!tags.length) return [];
  const { fixtures, lines } = plan(doc, ctx);
  const usual = isImperial(doc.units) ? 96 * 25.4 : 2440;
  const roof = ceilingFromRoof(doc);
  const walls = planWalls(doc);
  const bareAt = walls.flatMap((w) => (w.openings ?? []).filter((o) => o.height === undefined).map((o) => {
    const long = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    return { x: w.a.x + ((w.b.x - w.a.x) * o.at) / long, y: w.a.y + ((w.b.y - w.a.y) * o.at) / long };
  }));
  return tags.flatMap((tag): RoomInside[] => {
    const rings = (walls.length ? walledRings : roomRings)(tag.room.seed, doc, ctx);
    if (!rings) return [];
    const name = plain(tag.room.name);
    const inside = (p: Vec2) => pointInRings(p, rings);
    const mine = fixtures.filter((f) => inside({ x: (f.min.x + f.max.x) / 2, y: (f.min.y + f.max.y) / 2 }));
    const kinds = new Set(mine.map((f) => f.kind));
    const use = kinds.has("stove") || /KITCHEN/.test(name) || [...kinds].some((k) => MACHINES.includes(k)) ? "kitchen" : kinds.has("tub") || kinds.has("shower") || kinds.has("toilet") || /BATH|POWDER|TOILET|\bWC\b/.test(name) ? "bath" : "other";
    const height = tag.room.finish?.height ?? roof;
    const room: InsideRoom = {
      rings, fixtures: mine, use,
      lines: lines.filter(([p, q]) => inside({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })),
      openings: openingsOf(doc, rings).list,
      ceiling: height ?? usual,
      base: !!tag.room.finish?.base && !/^(NONE|-+)$/i.test(tag.room.finish.base),
    };
    const found = INSIDE_WAYS.flatMap((way) => insideWall(room, way) ?? []);
    const bare = new Set(found.filter((w) => w.openings.some(({ o }) => bareAt.some((p) => Math.hypot(p.x - o.mid.x, p.y - o.mid.y) < o.deep))).map((w) => w.way));
    return [{ tag: tag.id, layerId: tag.layerId, name, title: use === "kitchen" && !/KITCHEN/.test(name) ? "KITCHEN" : name, room, walls: found, assumed: height === undefined, bare }];
  });
}
/** Rooms that a set shows from inside: those with a kitchen, a bath or machines. */
export const worthDrawing = (r: RoomInside) => r.walls.filter(furnished);
const madeOf = (r: RoomInside, w: InsideWall) => fingerprint([w.at, w.steps, w.things, w.openings.map(({ o, u }) => [u, o.kind, o.type, o.width, o.height, o.sill, o.hinge]), r.room.ceiling, r.room.use, r.room.base]);

/** Views of walls that have changed, for check. */
export function interiorProblems(doc: CadDocument, ctx?: PrimContext): { ids: Id[]; message: string }[] {
  const old = interiorsOf(doc);
  if (!old.length) return [];
  const rooms = roomsInside(doc, ctx);
  const ids = old.filter(({ recipe: r }) => {
    const room = rooms.find((x) => x.tag === r.room);
    const wall = room?.walls.find((w) => w.way === r.look);
    return !room || !wall || madeOf(room, wall) !== r.made;
  }).map((x) => x.carrier.id);
  return ids.length ? [{ ids, message: `The walls, fixtures or cabinets on the plan have changed since ${ids.length === 1 ? "this view of an inside wall was" : "these views of inside walls were"} drawn. Call draw.interiors again, which keeps their places.` }] : [];
}

const STYLES: Partial<Record<InsideRole, StyleRef>> = {
  ...PLAIN,
  room: SOLID("#ffffff", 0.5),
  break: { penWeight: 0.35 },
  tile: { fill: "tile", fillScale: 0.5, penWeight: 0.13 },
  cabinet: SOLID("#ffffff", 0.35),
  front: { penWeight: 0.18 },
  counter: SOLID("#b8b8b8", 0.35),
  appliance: SOLID("#ffffff", 0.35),
  mirror: SOLID("#eef3f6", 0.25),
  pipe: { penWeight: 0.6 },
};

export interface MadeInterior {
  shapes: Entity[];
  group: Id;
  carrier: PolylineEntity;
  /** Around the view and its dimensions, before it is moved to its place. */
  box: Rect;
  /** Left end of the wall. */
  left: number;
  name: string;
  assumes: { cabinets: boolean; tile: boolean };
  /** Where on the plan the mark may stand: the middle of what is drawn, its ends, and the face of the wall. */
  stand: { from: number; to: number; depth: number };
}
export function interiorShapes(doc: CadDocument, r: RoomInside, w: InsideWall, look: { cabinets: boolean }, o: PlanAt): MadeInterior {
  const pen = planPen(o, INTERIOR);
  const { k } = pen;
  const v = insideView(r.room, w, usualInside(isImperial(doc.units), r.room.ceiling), { cabinets: look.cabinets, trim: usualLook(doc.units).trim });
  // The picture begins at zero, wherever the wall is.
  const [x0, x1] = v.at;
  const move = (p: Vec2): Vec2 => ({ x: p.x - x0, y: p.y });
  const lines = v.pieces.map((p) => pen.line(p.ring.map(move), STYLES[p.role] ?? {}, !p.open));
  for (const t of v.words) if (textWidth(t.text, 2.2) * k < t.wide - k) {
    const at = { x: t.at.x - x0, y: t.at.y };
    // Blank paper under a word on tiles.
    if (t.text === "TILE") {
      const [w2, h2] = [(textWidth(t.text, 2.2) / 2 + 1) * k, 1.8 * k];
      pen.line([{ x: at.x - w2, y: at.y - h2 }, { x: at.x + w2, y: at.y - h2 }, { x: at.x + w2, y: at.y + h2 }, { x: at.x - w2, y: at.y + h2 }], { ...SOLID("#ffffff", 0.13), noOutline: true }, true);
    }
    pen.text(t.text, { x: at.x, y: at.y - 0.36 * 2.2 * k }, { height: 2.2, align: "center" });
  }
  const wide = x1 - x0;
  const side = v.side === "left" ? 0 : wide;
  pen.string("bottom", v.along.map((x) => x - x0), 0, 1);
  if (v.along.length > 2) pen.string("bottom", [v.along[0] - x0, v.along.at(-1)! - x0], 0, 2);
  pen.string(v.side, v.heights, side, 1);
  if (v.heights.length > 2) pen.string(v.side, [0, r.room.ceiling], side, 2);
  const carrier = lines[0];
  carrier.interior = { room: r.tag, look: w.way, cabinets: look.cabinets, origin: { x: 0, y: 0 }, shapes: pen.shapes.length, made: madeOf(r, w) };
  const rows = (v.heights.length > 2 ? 2 : 1) * 8 + 4;
  const s = spanOf(w, v);
  return {
    shapes: pen.shapes, group: pen.group, carrier, name: `${r.title}, ${sideName(doc, ({ up: "top", down: "bottom", left: "left", right: "right" } as const)[w.way])}`,
    box: { minX: v.side === "left" ? -rows * k : -3 * k, minY: -((v.along.length > 2 ? 2 : 1) * 8 + 3) * k, maxX: wide + (v.side === "right" ? rows * k : 3 * k), maxY: r.room.ceiling + 4 * k },
    left: 0, assumes: { cabinets: v.cabinets, tile: v.tile }, stand: { from: x0, to: x1, depth: s.depth },
  };
}

/** A clear place in the room for the mark that points to a wall, or null where there is none. */
export function markPlace(doc: CadDocument, ctx: PrimContext | undefined, r: RoomInside, way: InsideWay, stand: MadeInterior["stand"], k: number, taken: BBox[]): Vec2 | null {
  const [R, tip] = [SMALL_R * k, SMALL_R * 1.42 * k];
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const boxes = doc.entities.flatMap((e) => {
    if (e.kind === "wall" || e.kind === "guide" || e.bufferOf || !shown.has(e.layerId)) return [];
    // A dimension is in the way with its lines, not with all that is between them.
    const b = entityBBox(e, ctx);
    return b && b.maxX - b.minX < 8000 && b.maxY - b.minY < 8000 ? [b] : [];
  }).concat(taken);
  // Better not where a door swings, but in a small bath there may be no other place.
  const swings = openingsIn(doc, ctx).list.flatMap(({ leaf, mid: m, o }) => {
    if (!leaf) return [];
    const pts = [leaf.hinge, { x: 2 * m.x - leaf.hinge.x, y: 2 * m.y - leaf.hinge.y }].flatMap((p) => [p, { x: p.x + leaf.to.x * o.width, y: p.y + leaf.to.y * o.width }]);
    return [{ minX: Math.min(...pts.map((p) => p.x)), maxX: Math.max(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxY: Math.max(...pts.map((p) => p.y)) }];
  });
  const over = (a: BBox, b: BBox) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
  const mid = (stand.from + stand.to) / 2;
  const l = LOOKS[way];
  const step = R / 2;
  const n = Math.ceil((stand.to - stand.from) / 2 / step);
  let best: { at: Vec2; cost: number } | null = null;
  for (let i = -n; i <= n; i++)
    for (let j = 0; j < 40; j++) {
      const at = onPlan(way, mid + i * step, stand.depth - tip - 60 - j * step);
      const b = { minX: at.x - (l.x > 0 ? R : tip), maxX: at.x + (l.x < 0 ? R : tip), minY: at.y - (l.y > 0 ? R : tip), maxY: at.y + (l.y < 0 ? R : tip) };
      // The arrow is as wide as it is long; only its back is short.
      const corners = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map(([x, y]) => ({ x, y }));
      const cost = Math.abs(i) + Math.abs(j - 700 / step) + (swings.some((q) => over(q, b)) ? 1000 : 0);
      if (best && cost >= best.cost) continue;
      if (!corners.every((p) => pointInRings(p, r.room.rings)) || boxes.some((q) => over(q, { minX: b.minX - 30, maxX: b.maxX + 30, minY: b.minY - 30, maxY: b.maxY + 30 }))) continue;
      best = { at, cost };
    }
  return best?.at ?? null;
}

/** Saved settings of a view, or null when they are damaged. */
export function readInterior(raw: unknown): InteriorRecipe | null {
  const r = raw as InteriorRecipe | null;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!r || typeof r !== "object" || typeof r.room !== "string" || !INSIDE_WAYS.includes(r.look) || typeof r.cabinets !== "boolean" || !num(r.shapes) || typeof r.made !== "string" || !r.origin || !num(r.origin.x) || !num(r.origin.y)) return null;
  const { room, look, cabinets, origin, shapes, made, title } = r;
  return { room, look, cabinets, origin: { x: origin.x, y: origin.y }, shapes, made, ...(typeof title === "string" ? { title } : {}) };
}
export const notesFor = (a: { cabinets: boolean; tile: boolean }): string[] => [
  "HEIGHTS OF COUNTERS, FIXTURES AND TILE ARE USUAL ONES. THE SHEETS OF THE MAKERS GO FIRST.",
  ...(a.cabinets ? ["WALL CABINETS ARE A PROPOSAL. THE CABINET MAKER MEASURES THE FINISHED ROOM BEFORE BUILDING."] : []),
];
