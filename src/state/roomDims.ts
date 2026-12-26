// Dimensions inside the rooms of a floor plan: the width and the length of every room between its wall faces, on lines
// that keep clear of names, doors and furniture. Run again, it replaces its own dimensions.
import { type DimStyle, dimGeometry, dimStyleOf, textBox } from "../kernel/dimensions";
import { buildingSolids } from "../kernel/planDims";
import { type PrimContext, textCorners } from "../kernel/prims";
import { pointInRings } from "../kernel/regionOps";
import type { BBox, CadDocument, DimensionEntity, Entity, Id, Layer, WallEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { type Segment, linesOf } from "./openingSchedule";
import type { Op } from "./ops";
import { planNumbers, planWalls } from "./planDims";
import { isRoomTag } from "./roomTags";

/** The name of the dimensions made here, so that they can be found and replaced. */
export const ROOM_DIMS = "room dimensions";

/** Rooms and parts of rooms narrower than this are shafts and corners, mm. */
const NARROW = 450;
/** Between a dimension line and the wall beside it at least, and from one place that is tried to the next, paper mm. */
const FROM_WALL = 4;
const STEP = 1.5;
/** Room kept around a number, paper mm. */
const PAD = 0.6;
const SAME = 1;

export interface RoomDims {
  ops: Op[];
  made: DimensionEntity[];
  rooms: number;
  replaced: number;
  wholeMm: boolean;
  /** Sizes that found no clear place, by room. */
  leftOut: string[];
}

const isOurs = (e: Entity): e is DimensionEntity => e.kind === "dimension" && !!e.tags?.includes(ROOM_DIMS);
const boxOf = (pts: Vec2[]): BBox => ({ minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) });
const meet = (a: BBox, b: BBox) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
/** Does the segment run through the box? */
function through(b: BBox, s: Segment): boolean {
  if (!meet(b, { minX: s.box.minX - 1e-6, minY: s.box.minY - 1e-6, maxX: s.box.maxX + 1e-6, maxY: s.box.maxY + 1e-6 })) return false;
  let [t0, t1] = [0, 1];
  for (const [p, d, lo, hi] of [[s.a.x, s.b.x - s.a.x, b.minX, b.maxX], [s.a.y, s.b.y - s.a.y, b.minY, b.maxY]]) {
    if (Math.abs(d) < 1e-9) {
      if (p < lo || p > hi) return false;
      continue;
    }
    const [u, v] = [(lo - p) / d, (hi - p) / d];
    [t0, t1] = [Math.max(t0, Math.min(u, v)), Math.min(t1, Math.max(u, v))];
  }
  return t0 <= t1;
}

type Way = "x" | "y";
const along = (w: Way, p: Vec2) => p[w];
const across = (w: Way, p: Vec2) => (w === "x" ? p.y : p.x);
const at = (w: Way, u: number, v: number): Vec2 => (w === "x" ? { x: u, y: v } : { x: v, y: u });

/** A size of a room: from face to face, and where across the room it can be read. */
export interface RoomSpan {
  way: Way;
  from: number;
  to: number;
  /** Stretches across, where the room is this wide. */
  bands: [number, number][];
}
/** The widths and lengths of a room, the longest first. A room with a corner cut out has more than one of each. */
export function roomSpans(ring: Vec2[]): RoomSpan[] {
  const out: RoomSpan[] = [];
  for (const way of ["x", "y"] as const) {
    const levels = [...new Set(ring.map((p) => Math.round(across(way, p) * 100) / 100))].sort((a, b) => a - b);
    for (let i = 1; i < levels.length; i++) {
      const [lo, hi] = [levels[i - 1], levels[i]];
      if (hi - lo < SAME) continue;
      const mid = (lo + hi) / 2;
      const hits = ring.flatMap((p, n) => {
        const q = ring[(n + 1) % ring.length];
        const [a, b] = [across(way, p), across(way, q)];
        if (a > mid === b > mid) return [];
        // Only between two walls that stand square to the line.
        return [{ u: along(way, p) + ((mid - a) / (b - a)) * (along(way, q) - along(way, p)), square: Math.abs(along(way, p) - along(way, q)) < SAME }];
      }).sort((a, b) => a.u - b.u);
      for (let n = 0; n + 1 < hits.length; n += 2) {
        const [a, b] = [hits[n], hits[n + 1]];
        if (!a.square || !b.square || b.u - a.u < NARROW) continue;
        const old = out.find((s) => s.way === way && Math.abs(s.from - a.u) < SAME && Math.abs(s.to - b.u) < SAME);
        if (!old) out.push({ way, from: a.u, to: b.u, bands: [[lo, hi]] });
        else if (Math.abs(old.bands.at(-1)![1] - lo) < SAME) old.bands.at(-1)![1] = hi;
        else old.bands.push([lo, hi]);
      }
    }
  }
  return out.filter((s) => s.bands.some(([a, b]) => b - a >= NARROW)).sort((a, b) => b.to - b.from - (a.to - a.from));
}

export function roomDims(drawing: CadDocument, ctx: PrimContext | undefined, opts: { layer: Layer; newId(): Id; walls?: WallEntity[] }): RoomDims {
  const k = opts.layer.scale || 1;
  const numbers = planNumbers(drawing);
  const doc = numbers?.op === "docProps" ? { ...drawing, ...numbers.after } : drawing;
  const style: DimStyle = dimStyleOf(doc);
  const buildings = buildingSolids(opts.walls ?? planWalls(doc));
  const writable = new Set(doc.layers.filter((l) => l.visible && !l.locked && !l.frozen).map((l) => l.id));
  const old = new Set(doc.entities.filter((e) => isOurs(e) && !e.locked && writable.has(e.layerId) && (!opts.walls || buildings.some((b) => pointInRings(mid(e), [b.outer])))).map((e) => e.id));
  const lines = linesOf(doc, ctx, old);
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const words = doc.entities.flatMap((e): BBox[] => (e.kind === "text" && !e.bufferOf && shown.has(e.layerId) && e.text.trim() ? [boxOf(textCorners(e, ctx))] : []));
  const others = doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension" && !old.has(e.id) && !e.solid && !e.slant && !e.bufferOf && shown.has(e.layerId) && e.points.length > 1);
  const names = doc.entities.filter(isRoomTag).filter((e) => !e.bufferOf);

  const rooms = buildings.flatMap((b) => b.holes.map((ring) => ({ ring, box: boxOf(ring), spans: roomSpans(ring) }))).filter((r) => r.spans.length);
  // The largest first: the lines of the smaller ones then go on from theirs.
  rooms.sort((a, b) => (b.box.maxX - b.box.minX) * (b.box.maxY - b.box.minY) - (a.box.maxX - a.box.minX) * (a.box.maxY - a.box.minY));
  const made: { d: DimensionEntity; way: Way; level: number; span: RoomSpan; line: Segment; number: BBox }[] = [];
  const missing: { name: string; span: RoomSpan }[] = [];
  const groupId = opts.newId();
  for (const room of rooms) {
    const near = lines.filter((l) => meet(l.box, { minX: room.box.minX - 5, minY: room.box.minY - 5, maxX: room.box.maxX + 5, maxY: room.box.maxY + 5 }) || meet({ ...l.box, maxX: l.box.maxX + 1, maxY: l.box.maxY + 1 }, room.box));
    for (const span of room.spans) {
      const { way, from, to } = span;
      const same = (a: number, b: number) => Math.abs(Math.min(a, b) - from) < SAME && Math.abs(Math.max(a, b) - to) < SAME;
      // The same two walls are measured once, in this room or in the next.
      if (made.some((m) => m.way === way && same(m.span.from, m.span.to))) continue;
      if (others.some((e) => (e.dimType === (way === "x" ? "horizontal" : "vertical") || (e.dimType === "aligned" && Math.abs(across(way, e.points[0]) - across(way, e.points[1])) < SAME)) && same(along(way, e.points[0]), along(way, e.points[1])))) continue;
      const make = (v: number): DimensionEntity => ({ id: "", layerId: opts.layer.id, kind: "dimension", dimType: way === "x" ? "horizontal" : "vertical", points: [at(way, from, v), at(way, to, v)], refs: [null, null], linePoint: at(way, (from + to) / 2, v), groupId, tags: [ROOM_DIMS] });
      let best: { cost: number; v: number; d: DimensionEntity; number: BBox } | undefined;
      for (const [lo, hi] of span.bands) {
        const clear = Math.min(FROM_WALL * k, (hi - lo) / 2);
        // A quarter of the way in keeps the middle free for the name.
        const wish = lo + (hi - lo) / 4;
        const places = new Set([wish, hi - (hi - lo) / 4, (lo + hi) / 2, ...made.filter((m) => m.way === way && m.level >= lo + clear && m.level <= hi - clear).map((m) => m.level)]);
        for (let v = lo + clear; v <= hi - clear + 1e-6; v += STEP * k) places.add(v);
        for (const v of places) {
          const d = make(v);
          const text = dimGeometry(d, k, style, doc.units).text;
          if (!text) continue;
          const [a, z] = d.points;
          // What the line itself runs through, wherever its number stands.
          const beside = PAD * 2.5 * k;
          const line = { minX: Math.min(a.x, z.x) + (way === "x" ? 2 : -beside), maxX: Math.max(a.x, z.x) + (way === "x" ? -2 : beside), minY: Math.min(a.y, z.y) + (way === "y" ? 2 : -beside), maxY: Math.max(a.y, z.y) + (way === "y" ? -2 : beside) };
          let base = Math.abs(v - wish) / (hi - lo);
          if (words.some((w) => meet(w, line)) || made.some((m) => through(m.number, segment(a, z)))) base += 100;
          base += near.filter((l) => through(line, l)).length * 2;
          // An arrow that points into a doorway shows nothing.
          for (const p of [a, z]) if (!near.some((l) => l.wall && touches(l, p))) base += 8;
          // Two lines of the same direction side by side are hard to tell apart.
          if (made.some((m) => m.way === way && Math.abs(m.level - v) > SAME && Math.abs(m.level - v) < 3 * k && m.span.from < to && m.span.to > from)) base += 3;
          if (made.some((m) => m.way === way && Math.abs(m.level - v) < SAME)) base -= 1;
          if (best && base >= best.cost) continue;
          const flat = boxOf(textBox(text));
          const width = way === "x" ? flat.maxX - flat.minX : flat.maxY - flat.minY;
          const slack = Math.max(0, (to - from - width) / 2 - (style.textGap + style.arrowSize) * k);
          for (let u = 0; u <= slack; u += STEP * k)
            for (const by of u ? [u, -u] : [0]) {
              const move = at(way, by, 0);
              const number = { minX: flat.minX + move.x - PAD * k, minY: flat.minY + move.y - PAD * k, maxX: flat.maxX + move.x + PAD * k, maxY: flat.maxY + move.y + PAD * k };
              // Out of the room, on words or on another number there is no place at all.
              const inside = number.minX > room.box.minX && number.maxX < room.box.maxX && number.minY > room.box.minY && number.maxY < room.box.maxY;
              let cost = base + (inside ? 0 : 100) + u / (to - from);
              if (words.some((w) => meet(w, number)) || made.some((m) => meet(m.number, number) || through(number, m.line))) cost += 100;
              cost += near.filter((l) => through(number, l)).length * 20;
              if (!best || cost < best.cost - 1e-9) best = { cost, v, d: by ? { ...d, textShift: move } : d, number };
            }
        }
      }
      if (!best || best.cost >= 90) {
        missing.push({ span, name: names.find((n) => pointInRings(n.room.seed, [room.ring]))?.room.name.replace(/\s+/g, " ") ?? "a room without a name" });
        continue;
      }
      made.push({ d: { ...best.d, id: opts.newId() }, way, level: best.v, span, line: segment(best.d.points[0], best.d.points[1]), number: best.number });
    }
  }
  // A smaller room between the same walls may have had the place.
  const leftOut = missing.filter(({ span }) => !made.some((m) => m.way === span.way && Math.abs(m.span.from - span.from) < SAME && Math.abs(m.span.to - span.to) < SAME)).map((m) => m.name);
  const base = doc.entities.length - old.size;
  // Taken out from the back, so that every index still holds when it is used.
  const removed = doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((o) => old.has(o.entity.id)).reverse();
  const dims = made.map((m) => m.d);
  return { ops: [...(numbers && dims.length ? [numbers] : []), ...removed, ...dims.map((entity, n) => ({ op: "add" as const, entity, index: base + n }))], made: dims, rooms: rooms.length, replaced: old.size, wholeMm: !!numbers && dims.length > 0, leftOut };
}

const mid = (e: Entity): Vec2 => (e.kind === "dimension" ? { x: (e.points[0].x + e.points[1].x) / 2, y: (e.points[0].y + e.points[1].y) / 2 } : { x: 0, y: 0 });
const segment = (a: Vec2, b: Vec2): Segment => ({ a, b, wall: false, box: boxOf([a, b]) });
const touches = (l: Segment, p: Vec2) => p.x > l.box.minX - 1 && p.x < l.box.maxX + 1 && p.y > l.box.minY - 1 && p.y < l.box.maxY + 1;

/** Dimensions whose ends no longer stand on a wall, after a wall has moved. */
export function roomDimProblems(doc: CadDocument): { ids: Id[]; message: string }[] {
  const ours = doc.entities.filter(isOurs);
  if (!ours.length) return [];
  const rings = buildingSolids(planWalls(doc)).flatMap((b) => b.holes);
  const sides = rings.flatMap((r) => r.map((p, i) => segment(p, r[(i + 1) % r.length])));
  const lost = ours.filter((e) => !e.points.every((p) => sides.some((s) => touches(s, p))));
  return lost.length ? [{ ids: lost.map((e) => e.id), message: `${lost.length === 1 ? "A dimension inside a room doesn't" : `${lost.length} dimensions inside rooms don't`} reach from wall to wall any more. Run draw.roomDims again.` }] : [];
}

export const roomDimNotes = (r: RoomDims): string[] => (r.leftOut.length ? [`No clear place was found for ${r.leftOut.length === 1 ? "a size" : `${r.leftOut.length} sizes`} in ${[...new Set(r.leftOut)].slice(0, 12).join(", ")}, so ${r.leftOut.length === 1 ? "it was" : "they were"} left out. A larger scale or smaller words make room.`] : []);
