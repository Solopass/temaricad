// Doors that can't open: the leaf, or the quarter circle it sweeps, runs into a wall, or a wall ends in the doorway.
// And doors that get in each other's way: two swings that cross, or a leaf that opens across another doorway.
// The swing is read from the arcs of the door's symbol, so it works for a double door and for a symbol the user drew.
// A sliding door has no arc, so only its doorway has to be free.
import { type PrimContext, bandOffsets, flattenPrim, toPrims, transformPrim } from "../kernel/prims";
import { booleanPolygons, ringArea } from "../kernel/regionOps";
import { multiply, scaling, translation } from "../kernel/transform";
import type { CadDocument, Id, WallEntity, WallOpening } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { fitOpening, solveWalls } from "../kernel/wallSolver";
import { roomBoundaries, roomRings } from "./roomTags";
import { findSymbol } from "./symbols";

/** Where a door sits in its wall and which way it opens. */
export type DoorPlace = Pick<WallOpening, "at" | "hingeFlip" | "swingFlip">;

export interface DoorProblem {
  problem: "door_hits_wall" | "door_hits_door";
  wall: Id;
  opening: Id;
  /** The middle of the doorway. */
  position: Vec2;
  /** The walls it runs into, or the wall of the other door. */
  hits: Id[];
  /** door_hits_door: the middle of the other doorway. */
  other?: Vec2;
  /** The nearest way to hang it that is clear. `position` is on the side of the wall it then swings to. */
  fix?: DoorPlace & { position: Vec2 };
}

/** Is this the symbol of a window? No way in, and it takes no floor. */
export const isWindow = (doc: CadDocument, id: Id | undefined) => !!id && /window/i.test(`${id} ${findSymbol(doc, id)?.name ?? ""}`);

/** The swing is made this much smaller first, about 12 mm all round for a usual door, so that touching a wall is no hit. */
const SHRINK = 0.97;
/** Arcs smaller than this are knobs and rounded corners, mm. */
const SMALLEST = 300;
/** How much floor has to be free in front of a doorway on both sides, mm. */
const STEP_THROUGH = 50;
/** How far apart the places are that are tried for a better one, mm. */
const STEP = 50;

/** Something in the way: a piece of wall, or with `door` the floor that a door needs. */
type Solid = { wall: Id; ring: Vec2[]; door?: Id };

/** The point on a wall `u` mm along it and `off` mm to its left. */
function onWall(w: WallEntity, u: number, off: number): Vec2 {
  const l = dist(w.a, w.b) || 1;
  const d = { x: (w.b.x - w.a.x) / l, y: (w.b.y - w.a.y) / l };
  return { x: w.a.x + d.x * u - d.y * off, y: w.a.y + d.y * u + d.x * off };
}

/** The floor a door needs, as outlines in the drawing: the doorway and what its leaves sweep. */
function needs(doc: CadDocument, wall: WallEntity, door: WallOpening): Vec2[][] {
  const def = door.symbolId ? findSymbol(doc, door.symbolId) : undefined;
  if (!def || isWindow(doc, door.symbolId)) return [];
  const frame = solveWalls([{ ...wall, openings: [door] }]).get(wall.id)?.frames[0];
  if (!frame) return [];
  const M = multiply(frame.T, multiply(scaling(def.opening?.width ? door.width / def.opening.width : 1), translation(-def.origin.x, -def.origin.y)));
  const symbols = new Map(doc.symbols.map((s) => [s.id, s]));
  const smaller = (ring: Vec2[]) => {
    const c = { x: ring.reduce((s, q) => s + q.x, 0) / ring.length, y: ring.reduce((s, q) => s + q.y, 0) / ring.length };
    return ring.map((q) => ({ x: c.x + (q.x - c.x) * SHRINK, y: c.y + (q.y - c.y) * SHRINK }));
  };
  const [u0, u1] = [door.at - door.width / 2, door.at + door.width / 2];
  const [lo, hi] = bandOffsets(wall.thickness, wall.justify);
  const doorway = [onWall(wall, u0, lo - STEP_THROUGH), onWall(wall, u1, lo - STEP_THROUGH), onWall(wall, u1, hi + STEP_THROUGH), onWall(wall, u0, hi + STEP_THROUGH)];
  const swung = def.entities.flatMap((e) => toPrims(e, { symbols }, 1)).map((p) => transformPrim(p, M)).flatMap((p) => {
    if (p.t !== "arc" || p.r < SMALLEST || p.sweep > Math.PI + 1e-6) return [];
    return [smaller([p.c, ...flattenPrim(p, 2).pts])];
  });
  return [smaller(doorway), ...swung];
}

const boxOf = (r: Vec2[]) => { const xs = r.map((p) => p.x), ys = r.map((p) => p.y); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
function meet(a: Vec2[], b: Vec2[]): boolean {
  const [p, q] = [boxOf(a), boxOf(b)];
  if (p[0] >= q[2] || q[0] >= p[2] || p[1] >= q[3] || q[1] >= p[3]) return false;
  return booleanPolygons([a], [b], "intersect").some((r) => Math.abs(ringArea(r)) > 100);
}

const wallsOf = (doc: CadDocument) => roomBoundaries(doc).filter((e): e is WallEntity => e.kind === "wall");
/** The solid parts of the walls: a door may swing through the doorway of another wall. */
const solidsOf = (walls: WallEntity[]): Solid[] => [...solveWalls(walls)].flatMap(([wall, s]) => s.fill.map((ring) => ({ wall, ring })));

/** The floor that every door needs, except `not`. */
const doorsOf = (doc: CadDocument, walls: WallEntity[], not?: Id): Solid[] => walls.flatMap((w) => (w.openings ?? []).filter((o) => o.id !== not).flatMap((o) => needs(doc, w, o).map((ring) => ({ wall: w.id, ring, door: o.id }))));

/** The walls and doors this door runs into. Its own wall doesn't count. */
function hitsOf(doc: CadDocument, wall: WallEntity, door: WallOpening, solids: Solid[]): Solid[] {
  const floor = needs(doc, wall, door);
  return solids.filter((s) => (s.door ? s.door !== door.id : s.wall !== wall.id) && floor.some((r) => meet(r, s.ring)));
}

/** The nearest place, at most `reach` mm along the wall, where the door is clear. Turning it round comes before moving it, and its side of the wall is kept if it can be. */
function clearPlace(doc: CadDocument, wall: WallEntity, door: WallOpening, solids: Solid[], reach: number, otherSide: boolean): DoorPlace | undefined {
  const rest = { ...wall, openings: (wall.openings ?? []).filter((o) => o.id !== door.id) };
  const [hinge, swing] = [!!door.hingeFlip, !!door.swingFlip];
  for (let d = 0; d <= reach; d += STEP)
    for (const swingFlip of otherSide ? [swing, !swing] : [swing])
      for (const at of d ? [door.at - d, door.at + d] : [door.at]) {
        if (d && fitOpening(rest, at, door.width) !== at) continue;
        for (const hingeFlip of [hinge, !hinge]) if (!hitsOf(doc, wall, { ...door, at, hingeFlip, swingFlip }, solids).length) return { at, hingeFlip, swingFlip };
      }
  return undefined;
}

/** A door from one room to another, not one to outside. */
function isInside(doc: CadDocument, wall: WallEntity, door: WallOpening, ctx?: PrimContext): boolean {
  const [lo, hi] = bandOffsets(wall.thickness, wall.justify);
  return [lo - STEP_THROUGH, hi + STEP_THROUGH].every((off) => roomRings(onWall(wall, door.at, off), doc, ctx));
}

/** Every door that can't open freely, and every pair of doors that get in each other's way. */
export function doorProblems(doc: CadDocument, ctx?: PrimContext): DoorProblem[] {
  const walls = wallsOf(doc);
  if (!walls.some((w) => w.openings?.some((o) => o.symbolId))) return [];
  const solids = solidsOf(walls);
  const doors = doorsOf(doc, walls);
  const middle = (w: WallEntity, o: WallOpening) => { const [lo, hi] = bandOffsets(w.thickness, w.justify); return onWall(w, o.at, (lo + hi) / 2); };
  const fixOf = (w: WallEntity, o: WallOpening, among: Solid[]) => {
    const [lo, hi] = bandOffsets(w.thickness, w.justify);
    const place = clearPlace(doc, w, o, among, dist(w.a, w.b), true);
    return place && { ...place, position: onWall(w, place.at, place.swingFlip ? lo : hi) };
  };
  const all = walls.flatMap((w) => (w.openings ?? []).map((o) => ({ w, o })));
  const stuck = new Set<Id>();
  const out = all.flatMap(({ w, o }): DoorProblem[] => {
    const hits = [...new Set(hitsOf(doc, w, o, solids).map((s) => s.wall))];
    if (!hits.length) return [];
    stuck.add(o.id);
    const fix = fixOf(w, o, [...solids, ...doors]) ?? fixOf(w, o, solids);
    return [{ problem: "door_hits_wall", wall: w.id, opening: o.id, position: middle(w, o), hits, ...(fix ? { fix } : {}) }];
  });
  // One that hits a wall has to be hung another way anyhow, clear of the other doors.
  all.forEach(({ w, o }, i) => {
    if (stuck.has(o.id)) return;
    const met = new Set(hitsOf(doc, w, o, doors).map((s) => s.door));
    for (const b of all.slice(i + 1)) {
      if (!met.has(b.o.id) || stuck.has(b.o.id)) continue;
      // Of the two, the one that has to move least. A front door goes on opening into the building.
      const cost = (d: { w: WallEntity; o: WallOpening; fix: DoorPlace }) => Math.abs(d.fix.at - d.o.at) + (!!d.fix.swingFlip === !!d.o.swingFlip ? 0 : isInside(doc, d.w, d.o, ctx) ? 1 : 1e6);
      const moved = [{ w, o }, b].flatMap((d) => { const fix = fixOf(d.w, d.o, [...solids, ...doors]); return fix ? [{ ...d, fix }] : []; }).sort((p, q) => cost(p) - cost(q))[0];
      const [one, two] = moved?.o === b.o ? [b, { w, o }] : [{ w, o }, b];
      out.push({ problem: "door_hits_door", wall: one.w.id, opening: one.o.id, position: middle(one.w, one.o), hits: [two.w.id], other: middle(two.w, two.o), ...(moved ? { fix: moved.fix } : {}) });
    }
  });
  return out;
}

/**
 * Hang a door that was just placed on its other side, or up to `reach` mm further along, when it would hit a wall or
 * another door as it is. It keeps the side of the wall it swings to, unless only another door is in its way and it is an inside door.
 */
export function hangClear(doc: CadDocument, wall: WallEntity, door: WallOpening, reach: number, ctx?: PrimContext): WallOpening {
  const walls = wallsOf(doc);
  const solids = solidsOf(walls);
  const all = [...solids, ...doorsOf(doc, walls, door.id)];
  const hits = hitsOf(doc, wall, door, all);
  if (!hits.length) return door;
  const turned = clearPlace(doc, wall, door, all, 0, false);
  if (turned) return { ...door, ...turned };
  if (hits.every((s) => s.door) && isInside(doc, wall, door, ctx)) {
    const other = clearPlace(doc, wall, door, all, 0, true);
    if (other) return { ...door, ...other };
  }
  const place = clearPlace(doc, wall, door, all, reach, false) ?? (hits.some((s) => !s.door) ? clearPlace(doc, wall, door, solids, reach, false) : undefined);
  return place ? { ...door, ...place } : door;
}
