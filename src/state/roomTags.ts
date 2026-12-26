// Associative room tags: text entities carrying `room` data whose label (name + net area)
// is recomputed from the surrounding walls after every committed change, in the same undo step.
import { findEnclosedRegionWithHoles, pointInRings, ringArea } from "../kernel/regionOps";
import { type PrimContext, bandOffsets } from "../kernel/prims";
import { isPlanNote } from "../kernel/openingTags";
import { formatRoomArea } from "../kernel/units";
import type { CadDocument, Entity, RoomTag, TextEntity, WallEntity } from "../kernel/types";
import { type Vec2, dist, dot, normalize, perp, sub } from "../kernel/vec";
import type { Op } from "./ops";

type EntityLike = Pick<CadDocument, "entities" | "layers" | "units">;

export const isRoomTag = (e: Entity): e is TextEntity & { room: RoomTag } => e.kind === "text" && !!e.room;

type Drawing = Pick<CadDocument, "entities" | "layers">;

/** What can close a room: the drawn objects the user sees, without notes and guides. */
export function roomBoundaries(doc: Drawing): Entity[] {
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  const editing = new Set(doc.entities.flatMap((e) => (e.bufferInst ? [e.bufferInst] : [])));
  return doc.entities.filter((e) => e.kind !== "dimension" && e.kind !== "text" && e.kind !== "guide" && !isPlanNote(e) && e.revision === undefined && !e.bufferOf && !editing.has(e.id) && layers.get(e.layerId)?.visible !== false && !layers.get(e.layerId)?.frozen);
}

/** How far a line may end from a wall and still reach it, mm. */
const REACH = 5;

/** Does this point lie in the wall, or at its face? */
function touches(w: WallEntity, p: Vec2): boolean {
  const d = normalize(sub(w.b, w.a));
  const [u, off] = [dot(sub(p, w.a), d), dot(sub(p, w.a), perp(d))];
  const [lo, hi] = bandOffsets(w.thickness, w.justify);
  return u > -w.thickness && u < dist(w.a, w.b) + w.thickness && off > lo - REACH && off < hi + REACH;
}

/**
 * Outline of the room that walls make around `seed`, or null when they don't close one. A bathtub, a kitchen counter or
 * a porch slab is no wall and takes nothing off a room. A single straight line from wall to wall does divide one.
 */
export function walledRings(seed: Vec2, doc: Drawing, ctx?: PrimContext): Vec2[][] | null {
  const all = roomBoundaries(doc);
  const walls = all.filter((e): e is WallEntity => e.kind === "wall");
  if (!walls.length) return null;
  const lines = all.filter((e) => e.kind === "line" && [e.a, e.b].every((p) => walls.some((w) => touches(w, p))));
  return findEnclosedRegionWithHoles(seed, [...walls, ...lines], ctx, "faces");
}

/**
 * Outline of the closed room around `seed` (then its islands), measured to the wall faces, doorways too. Null when it is
 * not enclosed. Where walls alone don't close it, everything drawn counts: a plan made of lines, or a porch.
 */
export const roomRings = (seed: Vec2, doc: Drawing, ctx?: PrimContext): Vec2[][] | null =>
  walledRings(seed, doc, ctx) ?? findEnclosedRegionWithHoles(seed, roomBoundaries(doc), ctx, "faces");

/** The labels that stand in the same closed room as `at`. */
export function tagsAt(at: Vec2, doc: Drawing, ctx?: PrimContext): (TextEntity & { room: RoomTag })[] {
  const rings = roomRings(at, doc, ctx);
  return rings ? doc.entities.filter(isRoomTag).filter((e) => !e.bufferOf && pointInRings(e.room.seed, rings)) : [];
}

/** Net area (mm²) of the closed region around `seed`, or undefined when it is not enclosed. */
export function roomArea(seed: Vec2, doc: Drawing, ctx?: PrimContext): number | undefined {
  const rings = roomRings(seed, doc, ctx);
  if (!rings) return undefined;
  const [outer, ...holes] = rings;
  return Math.max(0, Math.abs(ringArea(outer)) - holes.reduce((s, h) => s + Math.abs(ringArea(h)), 0));
}

/** Width and height of a room between its walls, in mm. For a room that is not a plain rectangle, the overall size. */
export function roomSize(seed: Vec2, doc: Drawing, ctx?: PrimContext): { width: number; height: number; rectangle: boolean } | undefined {
  const outer = roomRings(seed, doc, ctx)?.[0];
  if (!outer) return undefined;
  const xs = outer.map((p) => p.x);
  const ys = outer.map((p) => p.y);
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  return { width, height, rectangle: Math.abs(Math.abs(ringArea(outer)) - width * height) <= width * height * 1e-4 };
}

/** The label a tag shows for a computed area. */
export function roomLabel(room: RoomTag, area: number | undefined, units: CadDocument["units"]): string {
  return [room.name, ...(room.number ? [room.number] : []), ...(room.showArea === false || area === undefined ? [] : [formatRoomArea(area, units)])].join("\n");
}

/** Recompute one tag; returns the same entity when nothing changed. */
export function refreshRoomTag(e: TextEntity & { room: RoomTag }, doc: EntityLike, ctx?: PrimContext): TextEntity {
  const area = roomArea(e.room.seed, doc, ctx);
  const text = roomLabel(e.room, area, doc.units);
  if (area === e.room.area && text === e.text) return e;
  const room: RoomTag = { ...e.room };
  if (area === undefined) delete room.area;
  else room.area = area;
  return { ...e, text, room };
}

/**
 * Replace ops that bring every room tag of `doc` (the document after the patch) up to date.
 * `ops` is the patch that was just applied: a tag moved by it takes its seed point along.
 */
export function roomTagOps(doc: CadDocument, ops: readonly Op[], ctx?: PrimContext): Op[] {
  if (!doc.entities.some(isRoomTag)) return [];
  const shift = new Map<string, Vec2>();
  for (const o of ops) {
    if (o.op !== "replace" || !isRoomTag(o.after) || o.before.kind !== "text") continue;
    // A transform already carried the seed with the tag; only plain edits (grip drags) shift it here.
    if (o.transform) continue;
    const dx = o.after.position.x - o.before.position.x;
    const dy = o.after.position.y - o.before.position.y;
    const sameSeed = o.before.room && o.before.room.seed.x === o.after.room.seed.x && o.before.room.seed.y === o.after.room.seed.y;
    if (sameSeed && (dx || dy)) shift.set(o.after.id, { x: dx, y: dy });
  }
  const out: Op[] = [];
  for (const e of doc.entities) {
    if (!isRoomTag(e)) continue;
    const d = shift.get(e.id);
    const moved = d ? { ...e, room: { ...e.room, seed: { x: e.room.seed.x + d.x, y: e.room.seed.y + d.y } } } : e;
    const after = refreshRoomTag(moved, doc, ctx);
    if (after !== e) out.push({ op: "replace", before: e, after });
  }
  return out;
}
