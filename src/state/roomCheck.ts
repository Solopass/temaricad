// What is wrong with the rooms of a floor plan: two names in one space (a wall is missing), and a
// closed room nobody can get into. Looks at named rooms (room tags) only.
import { type PrimContext, bandOffsets } from "../kernel/prims";
import { pointInRings, ringArea } from "../kernel/regionOps";
import type { CadDocument, Id, WallEntity } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { fitOpening, wallParam } from "../kernel/wallSolver";
import { isRoomTag, roomBoundaries, roomRings } from "./roomTags";

export interface RoomProblem {
  problem: "shared_space" | "no_door";
  /** The room tags concerned. */
  ids: Id[];
  names: string[];
  /** no_door: a place in a wall to another named room where a door fits. */
  doorSpot?: { wall: Id; position: Vec2; to: string };
}

interface Room {
  id: Id;
  name: string;
  rings: Vec2[][];
}

/** How far past a wall's face to look for the room on that side, mm. */
const PROBE = 5;
/** A usual single door, mm. */
const DOOR = 914.4;

/** The points just outside both faces of a wall, `u` mm along it. */
function bothSides(w: WallEntity, u: number): Vec2[] {
  const len = dist(w.a, w.b) || 1;
  const d = { x: (w.b.x - w.a.x) / len, y: (w.b.y - w.a.y) / len };
  const [lo, hi] = bandOffsets(w.thickness, w.justify);
  return [lo - PROBE, hi + PROBE].map((o) => ({ x: w.a.x + d.x * u - d.y * o, y: w.a.y + d.y * u + d.x * o }));
}

/** A spot for a door between `room` and the largest named room next to it. */
function doorSpot(room: Room, others: Room[], walls: WallEntity[]): RoomProblem["doorSpot"] {
  const size = (r: Room) => Math.abs(ringArea(r.rings[0]));
  let best: { spot: NonNullable<RoomProblem["doorSpot"]>; size: number } | undefined;
  const ring = room.rings[0];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    if (dist(p, q) < DOOR) return;
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    for (const w of walls) {
      const u = wallParam(w, mid);
      const sides = bothSides(w, u);
      const from = sides.findIndex((s) => dist(s, mid) < PROBE * 2);
      if (from < 0 || fitOpening(w, u, DOOR) !== u) continue;
      const to = others.find((o) => pointInRings(sides[1 - from], o.rings));
      if (to && (!best || size(to) > best.size)) best = { spot: { wall: w.id, position: mid, to: to.name }, size: size(to) };
    }
  });
  return best?.spot;
}

export function roomProblems(doc: CadDocument, ctx?: PrimContext): RoomProblem[] {
  const spaces: Room[][] = [];
  for (const e of doc.entities) {
    if (!isRoomTag(e) || e.bufferOf) continue;
    const same = spaces.find((s) => pointInRings(e.room.seed, s[0].rings));
    const rings = same ? same[0].rings : roomRings(e.room.seed, doc, ctx);
    if (!rings) continue;
    const room = { id: e.id, name: e.room.name, rings };
    if (same) same.push(room);
    else spaces.push([room]);
  }
  if (!spaces.length) return [];
  const out: RoomProblem[] = spaces.filter((s) => s.length > 1).map((s) => ({ problem: "shared_space", ids: s.map((r) => r.id), names: s.map((r) => r.name) }));

  const walls = roomBoundaries(doc).filter((e): e is WallEntity => e.kind === "wall");
  // Rooms sketched with plain lines have no openings to look for.
  if (!walls.length) return out;
  const isWindow = (id: Id | undefined) => !!id && /window/i.test(`${id} ${doc.symbols.find((s) => s.id === id)?.name ?? ""}`);
  // An opening without a symbol is a plain way through, so it counts.
  const waysIn = walls.flatMap((w) => (w.openings ?? []).filter((o) => !isWindow(o.symbolId)).flatMap((o) => bothSides(w, o.at)));
  for (const s of spaces) {
    if (waysIn.some((p) => pointInRings(p, s[0].rings))) continue;
    const spot = doorSpot(s[0], spaces.filter((x) => x !== s).map((x) => x[0]), walls);
    out.push({ problem: "no_door", ids: s.map((r) => r.id), names: s.map((r) => r.name), ...(spot ? { doorSpot: spot } : {}) });
  }
  return out;
}
