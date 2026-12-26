// What is wrong with the rooms of a floor plan: two names in one space (a wall is missing), a closed room
// nobody can get into, rooms that only lead to each other or to the garden, rooms behind a bathroom or a bedroom, no
// front door, windows between two rooms, a bedroom without a window, and outside walls that nearly line up. Looks at
// named rooms (room tags) only; a hall without a name still counts as a way through.
import { type PrimContext, bandOffsets } from "../kernel/prims";
import { pointInRings, ringArea } from "../kernel/regionOps";
import type { CadDocument, Id, WallEntity } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { fitOpening, wallParam } from "../kernel/wallSolver";
import { isWindow } from "./doorSwing";
import { isRoomTag, roomBoundaries, roomRings, walledRings } from "./roomTags";

export interface RoomProblem {
  problem: "shared_space" | "no_door" | "cut_off" | "through_bathroom" | "through_bedroom" | "only_outdoors" | "no_front_door" | "bath_outdoors" | "window_inside" | "no_window" | "small_step";
  /** The room tags concerned. */
  ids: Id[];
  names: string[];
  /** A place in a wall to another named room, or to outside for no_front_door, where a door fits. For more rooms than one, `from` is the one it is in. */
  doorSpot?: { wall: Id; position: Vec2; to: string; from?: string };
  /** through_bathroom and through_bedroom: the rooms one has to walk through. */
  through?: string[];
  /** bath_outdoors: the door. */
  door?: { wall: Id; position: Vec2 };
  /** window_inside: the window. */
  window?: { wall: Id; position: Vec2 };
  /** window_inside and no_window: a place for it in an outside wall of the room. */
  windowSpot?: { wall: Id; position: Vec2; room: string };
  /** small_step: how far apart the outside walls of the two rooms are, along which axis, and where the inner face of each is, in the order of `names`. `out` is the one that stands farther out. */
  step?: { by: number; axis: "x" | "y"; at: [number, number]; out: 0 | 1 };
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
/** A usual window, mm. */
const WINDOW = 1200;
/** Outside walls of neighbours that are this close to being in line were meant to be, mm. Less is a rounding. */
const STEP = [5, 350];
/** The most between two neighbouring rooms: the thickest wall. */
const APART = 650;
/** Bits of an outside wall shorter than this don't count, mm. */
const SHORT = 500;

const words = (list: string) => new RegExp(`\\b(${list})s?\\b`, "i");
const BATH = words("bath|bathroom|washroom|restroom|powder room|shower|shower room|toilet|lavatory|wc|w\\.c|ensuite|en-suite");
const BED = words("bed|bedroom|master|guest room|nursery");
/** A name with one of these is no mere bathroom: "Hall / Bath" is a way through. */
const LIVED_IN = words("bed|bedroom|living|kitchen|dining|hall|hallway|corridor|lobby|foyer|entry|office|studio");
/** A bedroom with one of these in its name, such as a studio, is a way through. */
const LIVING = words("living|family|great room|kitchen|dining|kitchenette|hall|hallway|corridor|lobby|foyer|entry|studio|office|lounge");
/** Where people sleep and nothing else. */
const onlyBed = (names: string[]) => names.some((n) => BED.test(n)) && !names.some((n) => LIVING.test(n) || BATH.test(n) || SIDE_ROOM.test(n));
/** Rooms of a home. A shop, a garage or "Flat 2" may well be reached from outside only. */
const HOME = words("bath|bathroom|washroom|powder room|shower|shower room|toilet|wc|ensuite|en-suite|bed|bedroom|living|living room|family room|kitchen|dining|dining room|nursery");
/** Belongs to one bedroom by its name. */
const EN_SUITE = /\ben-?\s?suite\b/i;
/** Rooms nobody should have to cross a bedroom for. */
const SHARED = words("kitchen|living|living room|family room|dining|dining room|hall|hallway|corridor");
/** A short text that names a room of a home or an office, such as "BEDROOM 2". */
export const isRoomName = (text: string) => text.length <= 30 && !/\d\s*(mm|cm|m|ft|in|["'])/i.test(text) && (HOME.test(text) || LIVING.test(text));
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

/** A piece of the outline of a room with outside on the other side of the wall. */
interface OuterEdge {
  room: Room;
  wall: WallEntity;
  p: Vec2;
  q: Vec2;
}

/** What lies at a point: a named room, a closed space without a name, or outside. */
interface Plan {
  spaces: { rooms: Room[]; rings: Vec2[][]; bath: boolean }[];
  /** The number of the space, or OUTSIDE. */
  at(p: Vec2): number;
}
const OUTSIDE = -1;

function planOf(doc: CadDocument, named: Room[][], ctx?: PrimContext): Plan {
  const spaces: Plan["spaces"] = named.map((rooms) => ({ rooms, rings: rooms[0].rings, bath: isBath(rooms.map((r) => r.name)) }));
  return {
    spaces,
    at(p) {
      const known = spaces.findIndex((s) => pointInRings(p, s.rings));
      if (known >= 0) return known;
      // A porch drawn in front of a door is still outside.
      const rings = walledRings(p, doc, ctx);
      // A frame drawn round the whole plan doesn't make a room of the garden.
      if (!rings || named.some((s) => pointInRings(s[0].seed, [rings[0]]))) return OUTSIDE;
      return spaces.push({ rooms: [], rings, bath: false }) - 1;
    },
  };
}

function outerEdges(rooms: Room[], walls: WallEntity[], plan: Plan): OuterEdge[] {
  return rooms.flatMap((room) => {
    const ring = room.rings[0];
    return ring.flatMap((p, i): OuterEdge[] => {
      const q = ring[(i + 1) % ring.length];
      if (dist(p, q) < SHORT) return [];
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      for (const w of walls) {
        const sides = bothSides(w, wallParam(w, mid));
        const from = sides.findIndex((s) => dist(s, mid) < PROBE * 2);
        if (from >= 0) return plan.at(sides[1 - from]) === OUTSIDE ? [{ room, wall: w, p, q }] : [];
      }
      return [];
    });
  });
}

/** The middle of the longest outside wall of a room where something this wide fits. */
function outerSpot(edges: OuterEdge[], room: Room, width: number): { wall: Id; position: Vec2 } | undefined {
  for (const { wall, p, q } of edges.filter((e) => e.room === room).sort((a, b) => dist(b.p, b.q) - dist(a.p, a.q))) {
    for (const t of [0.5, 0.25, 0.75]) {
      const position = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
      const u = wallParam(wall, position);
      if (Math.min(t, 1 - t) * dist(p, q) > width / 2 && fitOpening(wall, u, width) === u) return { wall: wall.id, position };
    }
  }
  return undefined;
}

/** Outside walls of two neighbours that miss each other by a few inches. */
function smallSteps(edges: OuterEdge[]): RoomProblem[] {
  const out: RoomProblem[] = [];
  edges.forEach((a, i) => {
    for (const b of edges.slice(i + 1)) {
      if (a.room === b.room) continue;
      for (const [axis, along] of [["y", "x"], ["x", "y"]] as const) {
        const level = (e: OuterEdge) => Math.abs(e.p[axis] - e.q[axis]) < 1;
        if (!level(a) || !level(b)) continue;
        const by = Math.abs(a.p[axis] - b.p[axis]);
        // Outlines run the same way round, so the same direction is the same side of the building.
        if (by < STEP[0] || by > STEP[1] || (a.q[along] - a.p[along]) * (b.q[along] - b.p[along]) < 0) continue;
        const [lo, hi] = [Math.max(Math.min(a.p[along], a.q[along]), Math.min(b.p[along], b.q[along])), Math.min(Math.max(a.p[along], a.q[along]), Math.max(b.p[along], b.q[along]))];
        if (lo - hi < 0 || lo - hi > APART) continue;
        // Walls of different thickness may be flush outside.
        const face = (e: OuterEdge) => Math.max(...bothSides(e.wall, wallParam(e.wall, e.p)).map((s) => Math.abs(s[axis] - e.p[axis])));
        const same = Math.abs(face(a) - face(b));
        if (same > 1 && Math.abs(same - by) < 1) continue;
        const seed = a.room.seed[axis];
        const farther = (a.p[axis] - b.p[axis]) * (a.p[axis] - seed) > 0 ? 0 : 1;
        out.push({ problem: "small_step", ids: [a.room.id, b.room.id], names: [a.room.name, b.room.name], step: { by, axis, at: [a.p[axis], b.p[axis]], out: farther } });
      }
    }
  });
  return out;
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
  const plan = planOf(doc, spaces, ctx);
  const edges = outerEdges(spaces.map((s) => s[0]), walls, plan);
  out.push(...smallSteps(edges));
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
  const ways = wayProblems(spaces.filter((s) => !closed.has(s)), plan, doors, walls, closed.size ? null : edges);
  const known = new Set(ways.flatMap((p) => p.ids));
  return [...out, ...ways, ...bathDoors(doc, plan, walls).filter((p) => !p.ids.some((id) => known.has(id))), ...windowProblems(doc, plan, walls, edges)];
}

/** Doors from a bathroom of a home straight to outside. */
function bathDoors(doc: CadDocument, plan: Plan, walls: WallEntity[]): RoomProblem[] {
  if (!plan.spaces.some((s) => !s.bath && s.rooms.some((r) => HOME.test(r.name)))) return [];
  return walls.flatMap((w) => (w.openings ?? []).flatMap((o): RoomProblem[] => {
    if (isWindow(doc, o.symbolId)) return [];
    const sides = bothSides(w, o.at);
    const [a, b] = sides.map(plan.at);
    const bath = plan.spaces[a === OUTSIDE ? b : a];
    if ((a !== OUTSIDE && b !== OUTSIDE) || !bath?.bath) return [];
    const position = { x: (sides[0].x + sides[1].x) / 2, y: (sides[0].y + sides[1].y) / 2 };
    return [{ problem: "bath_outdoors", ids: bath.rooms.map((r) => r.id), names: bath.rooms.map((r) => r.name), door: { wall: w.id, position } }];
  }));
}

/** What lies on the two sides of a door or window: the name of a room, "outside", or a room without a name. Null in a plan without room names. */
export function besideOpening(doc: CadDocument, wall: WallEntity, at: number, ctx?: PrimContext): [string, string] | null {
  const tags = doc.entities.filter(isRoomTag).filter((e) => !e.bufferOf);
  if (!tags.length) return null;
  return bothSides(wall, at).map((p) => {
    const rings = walledRings(p, doc, ctx);
    if (!rings) return "outside";
    return tags.find((t) => pointInRings(t.room.seed, rings))?.room.name ?? "a room without a name";
  }) as [string, string];
}

/** Windows that look into another room, and bedrooms without one in a plan that has windows. */
function windowProblems(doc: CadDocument, plan: Plan, walls: WallEntity[], edges: OuterEdge[]): RoomProblem[] {
  const out: RoomProblem[] = [];
  const lit = new Set<number>();
  let windows = 0;
  for (const w of walls)
    for (const o of w.openings ?? []) {
      if (!isWindow(doc, o.symbolId)) continue;
      windows++;
      const sides = bothSides(w, o.at);
      const [a, b] = sides.map(plan.at);
      if (a === OUTSIDE || b === OUTSIDE) { lit.add(a === OUTSIDE ? b : a); continue; }
      const rooms = [a, b].flatMap((i) => plan.spaces[i].rooms.slice(0, 1));
      if (a === b || !rooms.length) continue;
      const spots = rooms.flatMap((r) => { const s = outerSpot(edges, r, o.width); return s ? [{ ...s, room: r.name }] : []; });
      const position = { x: (sides[0].x + sides[1].x) / 2, y: (sides[0].y + sides[1].y) / 2 };
      out.push({ problem: "window_inside", ids: rooms.map((r) => r.id), names: rooms.map((r) => r.name), window: { wall: w.id, position }, ...(spots.length ? { windowSpot: spots[0] } : {}) });
    }
  // Windows may still be on their way: with one it is time to say which bedroom has none.
  if (windows)
    plan.spaces.forEach(({ rooms }, i) => {
      if (lit.has(i) || !rooms.some((r) => BED.test(r.name) && !BATH.test(r.name) && !SIDE_ROOM.test(r.name))) return;
      const spot = outerSpot(edges, rooms[0], WINDOW);
      out.push({ problem: "no_window", ids: rooms.map((r) => r.id), names: rooms.map((r) => r.name), ...(spot ? { windowSpot: { ...spot, room: rooms[0].name } } : {}) });
    });
  return out;
}

/** Rooms that have a door, but no good way to them from the rest of the plan. `edges` is null while rooms still wait for a door. */
function wayProblems(named: Room[][], plan: Plan, doors: Vec2[][], walls: WallEntity[], edges: OuterEdge[] | null): RoomProblem[] {
  if (named.length < 2) return [];
  const { spaces } = plan;
  const links = doors.map((sides) => sides.map(plan.at));
  const all = spaces.map((_, i) => i).filter((i) => !spaces[i].rooms.length || named.includes(spaces[i].rooms));
  const hasFrontDoor = (i: number) => links.some((l) => l.includes(i) && l.includes(OUTSIDE));
  const size = (part: number[]) => part.reduce((t, i) => t + Math.abs(ringArea(spaces[i].rings[0])), 0);
  /** The rooms in groups that are joined by doors. Going round through the garden doesn't join them. */
  const parts = (use: (i: number) => boolean): number[][] => {
    const seen = new Set<number>();
    return all.flatMap((start) => {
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
  const mainOf = (from: number[][]) => [...from].filter((p) => roomsOf(p).length).sort((a, b) => Number(b.some(hasFrontDoor)) - Number(a.some(hasFrontDoor)) || size(b) - size(a))[0];
  const report = (problem: RoomProblem["problem"], rooms: Room[], main: number[], through?: string[]): RoomProblem => {
    const others = main.flatMap((i) => spaces[i].rooms.slice(0, 1));
    // From one bedroom into another is no better: then the plan has to change, which no spot can solve.
    const spots = rooms.flatMap((r) => { const s = doorSpot(r, isBath([r.name]) && problem !== "through_bedroom" ? others : others.filter((o) => !BED.test(o.name)), walls); return s ? [{ ...s, ...(rooms.length > 1 ? { from: r.name } : {}) }] : []; });
    return { problem, ids: rooms.map((r) => r.id), names: rooms.map((r) => r.name), ...(through ? { through } : {}), ...(spots.length ? { doorSpot: spots[0] } : {}) };
  };

  const out: RoomProblem[] = [];
  const whole = parts(() => true);
  /** A home of its own: a bathroom and somewhere to live or sleep. */
  const isHome = (p: number[]) => p.some((i) => spaces[i].bath) && roomsOf(p).some((r) => HOME.test(r.name) && !BATH.test(r.name));
  const main = mainOf(whole);
  if (main)
    for (const p of whole) {
      if (p === main || !roomsOf(p).length) continue;
      if (!p.some(hasFrontDoor)) out.push(report("cut_off", roomsOf(p), main));
      // A part with a door of its own to outside is another flat or a shed, but not when it is half of a home.
      else if (edges && !(isHome(p) && isHome(main)) && roomsOf(main).some((r) => HOME.test(r.name))) {
        const rooms = roomsOf(p).filter((r) => HOME.test(r.name));
        if (rooms.length) out.push(report("only_outdoors", rooms, main));
      }
    }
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
  if (!edges) return out;
  for (const joined of whole) out.push(...behindBedrooms(joined, new Set(out.flatMap((p) => p.ids))));

  // An upper floor has no front door either, so this is only said when nothing else is wrong with the ways.
  if (!out.length && !links.some((l) => l.includes(OUTSIDE)) && !roomsOf(all).some((r) => /\bstair/i.test(r.name))) {
    const rank = (r: Room) => (/\b(hall|hallway|entry|foyer|lobby|reception)\b/i.test(r.name) ? 2 : /\bliving\b/i.test(r.name) ? 1 : 0) * 1e12 + (isBath([r.name]) || BED.test(r.name) || SIDE_ROOM.test(r.name) ? -1e13 : 0) + Math.abs(ringArea(r.rings[0]));
    const best = roomsOf(all).sort((a, b) => rank(b) - rank(a));
    const room = best.find((r) => outerSpot(edges, r, DOOR));
    const at = room && outerSpot(edges, room, DOOR);
    out.push({ problem: "no_front_door", ids: (room ? [room] : best.slice(0, 1)).map((r) => r.id), names: (room ? [room] : best.slice(0, 1)).map((r) => r.name), ...(at ? { doorSpot: { ...at, to: "outside" } } : {}) });
  }
  return out;

  /** Shared rooms, other bedrooms and the only bathroom that one can't get to without crossing a bedroom. */
  function behindBedrooms(joined: number[], known: Set<Id>): RoomProblem[] {
    const inside = new Set(joined);
    const bed = (i: number) => onlyBed(spaces[i].rooms.map((r) => r.name));
    const awake = parts((i) => inside.has(i) && !bed(i));
    // A hotel room has nothing but a bedroom and a bathroom.
    const home = mainOf(awake.filter((p) => p.some((i) => !spaces[i].bath && (!spaces[i].rooms.length || spaces[i].rooms.some((r) => !SIDE_ROOM.test(r.name))))));
    if (!home) return [];
    const free = new Set(home);
    const baths = joined.filter((i) => spaces[i].bath);
    const bathFree = baths.some((i) => free.has(i));
    const found = joined.filter((i) => {
      const rooms = spaces[i].rooms.filter((r) => !known.has(r.id));
      if (free.has(i) || !rooms.length) return false;
      if (spaces[i].bath) return !bathFree && !rooms.some((r) => EN_SUITE.test(r.name));
      if (!bed(i)) return rooms.some((r) => SHARED.test(r.name));
      return !rooms.some((r) => /\bnursery\b/i.test(r.name)) && !parts((x) => inside.has(x) && (!bed(x) || x === i)).find((p) => p.includes(i))!.some((x) => free.has(x));
    });
    return found.map((i) => {
      // The bedrooms next to the rooms on this side of them.
      const side = parts((x) => inside.has(x) && (!bed(x) || x === i)).find((p) => p.includes(i))!;
      const through = joined.filter((b) => bed(b) && b !== i && links.some((l) => l.includes(b) && l.some((x) => x !== b && side.includes(x))));
      return report("through_bedroom", spaces[i].rooms, home, through.flatMap((b) => spaces[b].rooms.map((r) => r.name)));
    });
  }
}
