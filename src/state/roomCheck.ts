// What is wrong with the rooms of a floor plan: two names in one space (a wall is missing), a closed room
// nobody can get into, rooms that only lead to each other, and rooms behind a bathroom. Looks at named rooms
// (room tags) only; a hall without a name still counts as a way through.
import { type PrimContext, bandOffsets } from "../kernel/prims";
import { pointInRings, ringArea } from "../kernel/regionOps";
import type { CadDocument, Id, WallEntity } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { fitOpening, wallParam } from "../kernel/wallSolver";
import { isWindow } from "./doorSwing";
import { isRoomTag, roomBoundaries, roomRings } from "./roomTags";

export interface RoomProblem {
  problem: "shared_space" | "no_door" | "cut_off" | "through_bathroom";
  /** The room tags concerned. */
  ids: Id[];
  names: string[];
  /** Not for shared_space: a place in a wall to another named room where a door fits. For more rooms than one, `from` is the one it is in. */
  doorSpot?: { wall: Id; position: Vec2; to: string; from?: string };
  /** through_bathroom: the bathrooms one has to walk through. */
  through?: string[];
}

interface Room {
  id: Id;
  name: string;
  seed: Vec2;
  rings: Vec2[][];
}

/** How far past a wall's face to look for the room on that side, mm. */
const PROBE = 5;
/** A usual single door, mm. */
const DOOR = 914.4;

const words = (list: string) => new RegExp(`\\b(${list})s?\\b`, "i");
const BATH = words("bath|bathroom|washroom|restroom|powder room|shower|shower room|toilet|lavatory|wc|w\\.c|ensuite|en-suite");
const BED = words("bed|bedroom|master|guest room|nursery");
/** A name with one of these is no mere bathroom: "Hall / Bath" is a way through. */
const LIVED_IN = words("bed|bedroom|living|kitchen|dining|hall|hallway|corridor|lobby|foyer|entry|office|studio");
/** Rooms that are fine behind a bathroom. */
const SIDE_ROOM = words("closet|wardrobe|dressing|dressing room|robe|walk-in|wic|linen|storage|store|laundry|utility|sauna|steam room|mechanical|plant room|shaft");

const isBath = (names: string[]) => names.some((n) => BATH.test(n)) && !names.some((n) => LIVED_IN.test(n));

/** The points just outside both faces of a wall, `u` mm along it. */
function bothSides(w: WallEntity, u: number): Vec2[] {
  const len = dist(w.a, w.b) || 1;
  const d = { x: (w.b.x - w.a.x) / len, y: (w.b.y - w.a.y) / len };
  const [lo, hi] = bandOffsets(w.thickness, w.justify);
  return [lo - PROBE, hi + PROBE].map((o) => ({ x: w.a.x + d.x * u - d.y * o, y: w.a.y + d.y * u + d.x * o }));
}

/** A spot for a door between `room` and the best named room next to it: a living room or hall before a bedroom, then the largest. */
function doorSpot(room: Room, others: Room[], walls: WallEntity[]): RoomProblem["doorSpot"] {
  const rank = (r: Room) => (isBath([r.name]) ? 0 : BED.test(r.name) ? 1 : 2) * 1e12 + Math.abs(ringArea(r.rings[0]));
  // Through a bathroom is no way to a bedroom or a kitchen.
  if (!isBath([room.name]) && !SIDE_ROOM.test(room.name)) others = others.filter((o) => !isBath([o.name]));
  let best: { spot: NonNullable<RoomProblem["doorSpot"]>; rank: number } | undefined;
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
      if (to && (!best || rank(to) > best.rank)) best = { spot: { wall: w.id, position: mid, to: to.name }, rank: rank(to) };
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
    const room = { id: e.id, name: e.room.name, seed: e.room.seed, rings };
    if (same) same.push(room);
    else spaces.push([room]);
  }
  if (!spaces.length) return [];
  const out: RoomProblem[] = spaces.filter((s) => s.length > 1).map((s) => ({ problem: "shared_space", ids: s.map((r) => r.id), names: s.map((r) => r.name) }));

  const walls = roomBoundaries(doc).filter((e): e is WallEntity => e.kind === "wall");
  // Rooms sketched with plain lines have no openings to look for.
  if (!walls.length) return out;
  // An opening without a symbol is a plain way through, so it counts.
  const doors = walls.flatMap((w) => (w.openings ?? []).filter((o) => !isWindow(doc, o.symbolId)).map((o) => bothSides(w, o.at)));
  const waysIn = doors.flat();
  const closed = new Set<Room[]>();
  for (const s of spaces) {
    if (waysIn.some((p) => pointInRings(p, s[0].rings))) continue;
    closed.add(s);
    const spot = doorSpot(s[0], spaces.filter((x) => x !== s).map((x) => x[0]), walls);
    out.push({ problem: "no_door", ids: s.map((r) => r.id), names: s.map((r) => r.name), ...(spot ? { doorSpot: spot } : {}) });
  }
  return [...out, ...wayProblems(doc, spaces.filter((s) => !closed.has(s)), doors, walls, ctx)];
}

/** Rooms that have a door, but no good way to them from the rest of the plan. */
function wayProblems(doc: CadDocument, named: Room[][], doors: Vec2[][], walls: WallEntity[], ctx?: PrimContext): RoomProblem[] {
  if (named.length < 2) return [];
  const spaces: { rooms: Room[]; rings: Vec2[][]; bath: boolean }[] = named.map((rooms) => ({ rooms, rings: rooms[0].rings, bath: isBath(rooms.map((r) => r.name)) }));
  const OUTSIDE = -1;
  const spaceAt = (p: Vec2): number => {
    const known = spaces.findIndex((s) => pointInRings(p, s.rings));
    if (known >= 0) return known;
    const rings = roomRings(p, doc, ctx);
    // A frame drawn round the whole plan doesn't make a room of the garden.
    if (!rings || named.some((s) => pointInRings(s[0].seed, [rings[0]]))) return OUTSIDE;
    return spaces.push({ rooms: [], rings, bath: false }) - 1;
  };
  const links = doors.map((sides) => sides.map(spaceAt));
  const hasFrontDoor = (i: number) => links.some((l) => l.includes(i) && l.includes(OUTSIDE));
  const size = (part: number[]) => part.reduce((t, i) => t + Math.abs(ringArea(spaces[i].rings[0])), 0);
  /** The rooms in groups that are joined by doors. Going round through the garden doesn't join them. */
  const parts = (use: (i: number) => boolean): number[][] => {
    const seen = new Set<number>();
    return spaces.flatMap((_, start) => {
      if (seen.has(start) || !use(start)) return [];
      const part = [start];
      seen.add(start);
      for (const at of part)
        for (const l of links) if (l.includes(at)) for (const next of l) if (next !== OUTSIDE && use(next) && !seen.has(next)) (seen.add(next), part.push(next));
      return [part];
    });
  };
  const roomsOf = (part: number[]) => part.flatMap((i) => spaces[i].rooms);
  /** The part people live in: the largest one, with a front door if there is one. */
  const mainOf = (all: number[][]) => [...all].filter((p) => roomsOf(p).length).sort((a, b) => Number(b.some(hasFrontDoor)) - Number(a.some(hasFrontDoor)) || size(b) - size(a))[0];
  const report = (problem: RoomProblem["problem"], rooms: Room[], main: number[], through?: string[]): RoomProblem => {
    const others = main.flatMap((i) => spaces[i].rooms.slice(0, 1));
    // From one bedroom into another is no better: then the plan has to change, which no spot can solve.
    const spots = rooms.flatMap((r) => { const s = doorSpot(r, isBath([r.name]) ? others : others.filter((o) => !BED.test(o.name)), walls); return s ? [{ ...s, ...(rooms.length > 1 ? { from: r.name } : {}) }] : []; });
    return { problem, ids: rooms.map((r) => r.id), names: rooms.map((r) => r.name), ...(through ? { through } : {}), ...(spots.length ? { doorSpot: spots[0] } : {}) };
  };

  const out: RoomProblem[] = [];
  const whole = parts(() => true);
  const main = mainOf(whole);
  // A part with a door of its own to outside is another flat or a shed.
  if (main) for (const p of whole) if (p !== main && roomsOf(p).length && !p.some(hasFrontDoor)) out.push(report("cut_off", roomsOf(p), main));
  for (const joined of whole) {
    const inside = new Set(joined);
    const dry = parts((i) => inside.has(i) && !spaces[i].bath);
    const home = mainOf(dry);
    if (!home) continue;
    for (const p of dry) {
      const rooms = roomsOf(p).filter((r) => !SIDE_ROOM.test(r.name));
      if (p === home || !rooms.length) continue;
      const baths = joined.filter((i) => spaces[i].bath && links.some((l) => l.includes(i) && l.some((x) => p.includes(x))));
      out.push(report("through_bathroom", rooms, home, baths.flatMap((i) => spaces[i].rooms.map((r) => r.name))));
    }
  }
  return out;
}
