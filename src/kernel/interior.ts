// The inside walls of a room as somebody in it sees them: what stands against each wall on the floor plan, how high that
// usually is, and the lines of the picture. Across the picture goes `u`, from left to right; heights are above the floor.
import { type ElevationOpening, type PieceRole, box, openingPieces } from "./elevation";
import { pointInRings } from "./regionOps";
import { type Vec2, dot } from "./vec";

export type InsideWay = "up" | "right" | "down" | "left";
export const INSIDE_WAYS: InsideWay[] = ["up", "right", "down", "left"];
const LOOK: Record<InsideWay, Vec2> = { up: { x: 0, y: 1 }, right: { x: 1, y: 0 }, down: { x: 0, y: -1 }, left: { x: -1, y: 0 } };

export type FixtureKind = "tub" | "shower" | "toilet" | "vanity" | "sink" | "stove" | "fridge" | "dishwasher" | "washer" | "dryer" | "water-heater";
export interface Fixture {
  kind: FixtureKind;
  min: Vec2;
  max: Vec2;
  /** Where its back is, as a unit vector on the plan. */
  back: Vec2;
  /** The drain of a tub, or the middle of a basin. */
  drain?: Vec2;
}
export interface InsideRoom {
  rings: Vec2[][];
  fixtures: Fixture[];
  /** Straight lines that may be the edges of counters. */
  lines: [Vec2, Vec2][];
  openings: ElevationOpening[];
  use: "kitchen" | "bath" | "other";
  ceiling: number;
  /** A board along the floor. */
  base: boolean;
}
/** Sizes that the plan doesn't show, mm. */
export interface InsideSizes {
  counter: number;
  vanity: number;
  top: number;
  toe: number;
  /** Bottom and top of the wall cabinets, and how high a cabinet over the range or the refrigerator begins. */
  upper: number;
  upperTop: number;
  over: number;
  hood: number;
  tile: number;
  tub: number;
  shower: number;
  fridge: number;
  laundry: number;
  heater: number;
  mirror: [number, number];
  /** The widest door of a cabinet. */
  door: number;
}
const IN = 25.4;
export const usualInside = (imperial: boolean, ceiling: number): InsideSizes => {
  const v = (inches: number, mm: number) => (imperial ? inches * IN : mm);
  // Cabinets of 30", or of 36" where the ceiling is high enough.
  const upper = v(54, 1370);
  const tall = ceiling >= v(102, 2590) ? v(36, 900) : v(30, 760);
  return {
    counter: v(36, 900), vanity: v(34.5, 860), top: v(1.5, 40), toe: v(4, 100),
    upper, upperTop: Math.min(ceiling, upper + tall), over: v(72, 1830), hood: v(66, 1680),
    tile: Math.min(ceiling, v(84, 2100)), tub: v(18, 460), shower: v(78, 1980), fridge: v(70, 1780), laundry: v(39, 990), heater: v(60, 1520),
    mirror: [v(42, 1070), Math.min(ceiling - 50, v(78, 1980))], door: v(24, 600),
  };
};

type Span = [number, number];
export interface InsideThing {
  kind: FixtureKind | "counter";
  at: Span;
  /** Turned to the viewer, or seen from its side because it stands against another wall. */
  front: boolean;
  /** From the wall into the room. */
  depth: number;
  /** Middle of a basin, or where the drain is. */
  drain?: number;
}
export interface InsideWall {
  way: InsideWay;
  /** All of the wall, and the parts of it that lie at different depths. */
  at: Span;
  steps: { at: Span; depth: number }[];
  things: InsideThing[];
  openings: { o: ElevationOpening; u: number }[];
}

const across = (way: InsideWay): Vec2 => ({ x: LOOK[way].y, y: -LOOK[way].x });
/** Back from the picture to the plan. */
export const onPlan = (way: InsideWay, u: number, d: number): Vec2 => {
  const [l, r] = [LOOK[way], across(way)];
  return { x: r.x * u + l.x * d, y: r.y * u + l.y * d };
};
const less = (from: Span[], cut: Span[]): Span[] => cut.reduce<Span[]>((all, [a, b]) => all.flatMap(([p, q]): Span[] => (b <= p || a >= q ? [[p, q]] : [[p, Math.max(p, a)], [Math.min(q, b), q]]).filter((x): x is Span => x[1] - x[0] > 1)), from);
const joined = (spans: Span[]): Span[] => [...spans].sort((a, b) => a[0] - b[0]).reduce<Span[]>((all, [a, b]) => (all.length && a <= all.at(-1)![1] + 1 ? (all.at(-1)![1] = Math.max(all.at(-1)![1], b), all) : [...all, [a, b]]), []);

/** How far something may stand from the wall and still belong to it, and how deep counters are. */
const NEAR = 160;
const COUNTER: Span = [430, 720];

/** One wall of a room, or null when the room has none on that side that is square to the page. */
export function insideWall(room: InsideRoom, way: InsideWay): InsideWall | null {
  const [l, r] = [LOOK[way], across(way)];
  const U = (p: Vec2) => dot(p, r);
  const D = (p: Vec2) => dot(p, l);
  const steps = room.rings
    .flatMap((ring) => ring.map((a, i): { at: Span; depth: number } | null => {
      const b = ring[(i + 1) % ring.length];
      if (Math.abs(D(a) - D(b)) > 1 || Math.abs(U(a) - U(b)) < 20) return null;
      const m = { x: (a.x + b.x) / 2 - l.x * 5, y: (a.y + b.y) / 2 - l.y * 5 };
      return pointInRings(m, room.rings) ? { at: [Math.min(U(a), U(b)), Math.max(U(a), U(b))], depth: D(a) } : null;
    }))
    .filter((x) => x !== null)
    .sort((a, b) => a.at[0] - b.at[0])
    // The outline of a room has corners at every door and window.
    .reduce<InsideWall["steps"]>((all, s) => {
      const last = all.at(-1);
      if (last && Math.abs(last.depth - s.depth) < 2 && s.at[0] - last.at[1] < 2) last.at[1] = Math.max(last.at[1], s.at[1]);
      else all.push(s);
      return all;
    }, []);
  if (!steps.length) return null;
  const things: InsideThing[] = [];
  const span = (p: Vec2, q: Vec2): { u: Span; d: Span } => ({ u: [Math.min(U(p), U(q)), Math.max(U(p), U(q))], d: [Math.min(D(p), D(q)), Math.max(D(p), D(q))] });
  const wallAt = (u: Span, far: number) => steps.find((s) => Math.min(s.at[1], u[1]) - Math.max(s.at[0], u[0]) > (u[1] - u[0]) / 2 && s.depth - far > -NEAR && s.depth - far < NEAR);
  for (const f of room.fixtures) {
    const { u, d } = span(f.min, f.max);
    if (f.kind === "sink") continue;
    const wall = wallAt(u, d[1]);
    if (!wall) continue;
    // A tub lies along its wall; everything else turns its back to it.
    const front = f.kind === "tub" || f.kind === "shower" ? u[1] - u[0] >= d[1] - d[0] : dot(f.back, l) > 0.9;
    // The drain is told only to the wall it is at.
    const drain = !f.drain ? {} : front ? (f.kind === "vanity" ? { drain: U(f.drain) } : {}) : (f.kind === "tub" || f.kind === "shower") && D(f.drain) > (d[0] + d[1]) / 2 ? { drain: U(f.drain) } : {};
    things.push({ kind: f.kind, at: u, front, depth: wall.depth - d[0], ...drain });
  }

  // Counters: a line at the depth of a counter along the wall is its front.
  if (room.use !== "other" || room.fixtures.length) {
    const lines = room.lines.map(([p, q]) => span(p, q));
    const blocks = things.filter((t) => t.front && ["stove", "fridge", "washer", "dryer", "water-heater", "tub", "shower", "toilet"].includes(t.kind)).map((t) => t.at);
    const fronts: InsideThing[] = [];
    for (const { u, d } of lines) {
      if (d[1] - d[0] > 1 || u[1] - u[0] < 230) continue;
      const wall = steps.find((s) => s.depth - d[0] >= COUNTER[0] && s.depth - d[0] <= COUNTER[1] && Math.min(s.at[1], u[1]) - Math.max(s.at[0], u[0]) > (u[1] - u[0]) * 0.9);
      if (!wall) continue;
      const ends = (at: number) => lines.some((x) => x.u[1] - x.u[0] < 1 && Math.abs(x.u[0] - at) < 2 && Math.abs(x.d[0] - d[0]) < 2 && x.d[1] > d[0] + 200);
      // A counter that turns the corner is drawn by its front only, and goes on to the other wall.
      const turns = (at: number) => lines.some((x) => x.u[1] - x.u[0] < 1 && Math.abs(x.u[0] - at) < 2 && Math.abs(x.d[1] - d[0]) < 2);
      const reach = (at: number, to: number): number => {
        const gap: Span = [Math.min(at, to), Math.max(at, to)];
        return gap[1] - gap[0] > 1 && gap[1] - gap[0] <= COUNTER[1] && turns(at) && !ends(at) && !blocks.some((b) => b[0] < gap[1] - 20 && b[1] > gap[0] + 20) ? to : at;
      };
      const at: Span = [reach(Math.max(u[0], wall.at[0]), wall.at[0]), reach(Math.min(u[1], wall.at[1]), wall.at[1])];
      // Both ends stop at something: a wall, a line to the wall or away from it, or a machine. The line in a mark doesn't.
      const stops = (x: number) => Math.abs(x - wall.at[0]) < 60 || Math.abs(x - wall.at[1]) < 60 || ends(x) || turns(x) || blocks.some((b) => Math.min(Math.abs(b[0] - x), Math.abs(b[1] - x)) < 100);
      if (!at.every(stops)) continue;
      if (fronts.some((x) => x.at[0] < at[1] - 1 && x.at[1] > at[0] + 1)) continue;
      fronts.push({ kind: "counter", at, front: true, depth: wall.depth - d[0] });
    }
    // One that ends at this wall is seen from its side.
    const sides: InsideThing[] = [];
    for (const { u, d } of lines) {
      if (u[1] - u[0] > 1 || d[1] - d[0] < 230) continue;
      const step = steps.find((s) => u[0] > s.at[0] && u[0] < s.at[1]);
      if (!step) continue;
      const deep = [u[0] - step.at[0], step.at[1] - u[0]];
      const left = deep[0] <= deep[1];
      const at: Span = left ? [step.at[0], u[0]] : [u[0], step.at[1]];
      const depth = step.depth - d[0];
      if (Math.abs(step.depth - d[1]) > 40 || Math.min(...deep) < COUNTER[0] || Math.min(...deep) > COUNTER[1]) continue;
      if ([...fronts, ...sides, ...things].some((x) => x.at[0] < at[1] - 1 && x.at[1] > at[0] + 1)) continue;
      sides.push({ kind: "counter", at, front: false, depth });
    }
    things.push(...fronts, ...sides);
  }
  for (const f of room.fixtures) {
    if (f.kind !== "sink") continue;
    const { u, d } = span(f.min, f.max);
    const mid = (u[0] + u[1]) / 2;
    const under = things.find((t) => t.kind === "counter" && t.front && mid > t.at[0] && mid < t.at[1]);
    const step = steps.find((q) => mid > q.at[0] && mid < q.at[1]);
    // A basin without a counter hangs on the wall, or stands on a foot.
    if (step && (under ? step.depth - (d[0] + d[1]) / 2 < 450 : wallAt(u, d[1]) && dot(f.back, l) > 0.9)) things.push({ kind: "sink", at: u, front: true, depth: step.depth - d[0], drain: mid });
  }

  const openings = room.openings.flatMap((o) => {
    const [u, d] = [U(o.mid), D(o.mid)];
    const at = Math.abs(dot(o.along, r)) > 0.99 && steps.some((s) => u > s.at[0] && u < s.at[1] && d - s.depth > 0 && d - s.depth < o.deep + 30);
    return at ? [{ o, u }] : [];
  });
  return { way, at: [Math.min(...steps.map((s) => s.at[0])), Math.max(...steps.map((s) => s.at[1]))], steps, things: things.sort((a, b) => a.at[0] - b.at[0]), openings: openings.sort((a, b) => a.u - b.u) };
}

export type InsideRole = PieceRole | "room" | "break" | "cabinet" | "front" | "counter" | "tile" | "appliance" | "mirror" | "pipe" | "skirt";
export interface InsidePiece {
  role: InsideRole;
  ring: Vec2[];
  open?: boolean;
}
export interface InsideView {
  way: InsideWay;
  /** The part of the wall that is drawn. */
  at: Span;
  pieces: InsidePiece[];
  words: { text: string; at: Vec2; wide: number }[];
  /** Places to measure along the floor, and heights to measure at the side. */
  along: number[];
  heights: number[];
  /** The side where the heights belong: next to what they measure. */
  side: "left" | "right";
  /** What was drawn that the plan doesn't show. */
  cabinets: boolean;
  tile: boolean;
}

const round = (c: Vec2, r: number): Vec2[] => Array.from({ length: 36 }, (_, i) => ({ x: c.x + r * Math.cos((i * Math.PI) / 18), y: c.y + r * Math.sin((i * Math.PI) / 18) }));

export function insideView(room: InsideRoom, wall: InsideWall, s: InsideSizes, look: { cabinets: boolean; trim: number }): InsideView {
  const pieces: InsidePiece[] = [];
  const words: InsideView["words"] = [];
  const put = (role: InsideRole, x0: number, y0: number, x1: number, y1: number) => void pieces.push({ role, ring: box(x0, y0, x1, y1) });
  const line = (role: InsideRole, ...ring: Vec2[]) => void pieces.push({ role, ring, open: true });
  const p = (x: number, y: number): Vec2 => ({ x, y });
  const word = (text: string, at: Span, y: number) => void words.push({ text, at: p((at[0] + at[1]) / 2, y), wide: at[1] - at[0] });
  const H = room.ceiling;
  const { things, openings } = wall;
  const fronts = things.filter((t) => t.front);
  const of = (...kinds: InsideThing["kind"][]) => fronts.filter((t) => kinds.includes(t.kind));
  const inKitchen = room.use === "kitchen";
  const counterTop = inKitchen || room.use === "other" ? s.counter : s.vanity;

  // A long wall with little at it is drawn only as far as that goes.
  let at = wall.at;
  if (things.length) {
    const used: Span = [Math.min(...things.map((t) => t.at[0])), Math.max(...things.map((t) => t.at[1]))];
    if (used[1] - used[0] < 0.65 * (at[1] - at[0]) && at[1] - at[0] > 3500) {
      const cut = (want: number, end: number, way: 1 | -1) => {
        let v = way * (end - want) < 600 ? end : want;
        // Not through the middle of a door or window.
        for (const { o, u } of openings) if (Math.abs(v - u) < o.width / 2 + 200) v = u + way * (o.width / 2 + 200);
        return way * (end - v) < 300 ? end : v;
      };
      at = [cut(used[0] - 300, at[0], -1), cut(used[1] + 300, at[1], 1)];
    }
  }
  const [x0, x1] = at;

  put("room", x0, 0, x1, H);
  for (const q of wall.steps.slice(1)) if (q.at[0] > x0 + 1 && q.at[0] < x1 - 1) line("line", p(q.at[0], 0), p(q.at[0], H));

  // Tile: around tubs and showers, and in a kitchen from the counter up to the wall cabinets.
  let tiled = false;
  for (const t of things) if (t.kind === "tub" || t.kind === "shower") { put("tile", t.at[0], 0, t.at[1], s.tile); tiled = true; }
  const counters = less(joined([...of("counter", "vanity").map((t) => t.at)]), of("stove", "fridge").map((t) => t.at));
  const cooking = of("stove").map((t) => t.at);
  if (inKitchen) for (const [a, b] of joined([...counters, ...cooking])) { put("tile", a, counterTop, b, s.upper); tiled = true; }
  if (inKitchen) for (const [a, b] of cooking) put("tile", a, s.upper, b, s.hood);

  if (room.base) {
    const taken: Span[] = [...things.filter((t) => t.kind !== "toilet" && t.kind !== "sink").map((t) => t.at), ...openings.filter(({ o }) => o.sill < 100).map(({ o, u }): Span => [u - o.width / 2 - look.trim, u + o.width / 2 + look.trim])];
    for (const [a, b] of less([at], taken)) line("line", p(a, 90), p(b, 90));
  }

  for (const { o, u } of openings) {
    if (u < x0 || u > x1) continue;
    const right = dot(o.along, across(wall.way)) * o.hinge > 0;
    for (const x of openingPieces(o, u, look.trim, right)) pieces.push(x);
  }

  // Doors of cabinets over a stretch, each about as wide as the next.
  const doors = (a: number, b: number, y0: number, y1: number) => {
    const n = Math.max(1, Math.ceil((b - a) / s.door - 0.05));
    for (let i = 0; i < n; i++) put("front", a + ((b - a) * i) / n + 12, y0 + 12, a + ((b - a) * (i + 1)) / n - 12, y1 - 12);
    return n;
  };

  const windows = openings.filter(({ o }) => o.sill + o.height > s.upper && o.sill < s.upperTop).map(({ o, u }): Span => [u - o.width / 2 - look.trim, u + o.width / 2 + look.trim]);
  const cabinets = look.cabinets && inKitchen && counters.length > 0 && s.upperTop - s.upper > 200;
  if (cabinets) {
    for (const [a, b] of less(less(counters, windows), of("fridge").map((t) => t.at))) {
      if (b - a < 200) continue;
      put("cabinet", a, s.upper, b, s.upperTop);
      doors(a, b, s.upper, s.upperTop);
    }
    for (const [a, b] of [...cooking, ...of("fridge").map((t) => t.at)]) {
      if (windows.some((w) => w[0] < b && w[1] > a) || s.upperTop - s.over < 150) continue;
      put("cabinet", a, s.over, b, s.upperTop);
      doors(a, b, s.over, s.upperTop);
    }
  }
  for (const [a, b] of cooking) {
    if (windows.some((w) => w[0] < b && w[1] > a)) continue;
    put("appliance", a, s.hood, b, s.over);
    word("HOOD", [a, b], (s.hood + s.over) / 2);
  }

  // Counters with what is below them: drawers over doors, doors only below a basin, and the dishwasher.
  const basins = [...of("sink").map((t) => t.drain!), ...of("vanity").map((t) => t.drain ?? (t.at[0] + t.at[1]) / 2)];
  const machines = of("dishwasher").map((t) => t.at);
  const under = counterTop - s.top;
  for (const [a, b] of counters) {
    put("cabinet", a, 0, b, under);
    line("front", p(a, s.toe), p(b, s.toe));
    const here = basins.filter((u) => u > a && u < b);
    const wet = less(here.map((u): Span => {
      const half = Math.min(s.door * 0.75, u - a, b - u);
      return [u - half, u + half];
    }), machines);
    // What is too narrow for a cabinet of its own belongs to the one with the basin.
    const rest = less(less([[a, b]], machines), wet);
    for (const w of wet) for (const q of rest) if (q[1] - q[0] < 230) { if (Math.abs(q[1] - w[0]) < 1) { w[0] = q[0]; q[1] = q[0]; } else if (Math.abs(q[0] - w[1]) < 1) { w[1] = q[1]; q[0] = q[1]; } }
    for (const w of wet) doors(w[0], w[1], s.toe, under);
    for (const q of rest) {
      if (q[1] - q[0] < 60) continue;
      doors(q[0], q[1], s.toe, under - 160);
      doors(q[0], q[1], under - 160, under);
    }
    put("counter", a, under, b, counterTop);
  }
  for (const [a, b] of machines) {
    put("appliance", a, s.toe, b, under);
    line("front", p(a, under - 110), p(b, under - 110));
    word("DW", [a, b], (s.toe + under) / 2);
  }
  for (const u of basins) {
    const h = room.use === "bath" ? 140 : 250;
    line("pipe", p(u, counterTop), p(u, counterTop + h), p(u + 90, counterTop + h), p(u + 90, counterTop + h - 50));
  }

  if (room.use === "bath")
    for (const u of basins) {
      const own = [...of("counter", "vanity"), ...of("sink")].find((t) => u >= t.at[0] && u <= t.at[1])!.at;
      const half = Math.min(u - own[0], own[1] - u, 380) - 50;
      if (half < 100 || openings.some(({ o, u: v }) => Math.abs(u - v) < half + o.width / 2 && o.sill < s.mirror[1])) continue;
      put("mirror", u - half, s.mirror[0], u + half, s.mirror[1]);
      word("MIRROR", [u - half, u + half], (s.mirror[0] + s.mirror[1]) / 2);
    }

  for (const t of things) {
    const [a, b] = t.at;
    const mid = (a + b) / 2;
    const w = b - a;
    if (t.kind === "tub") {
      put("appliance", a, 0, b, s.tub);
      if (t.front) line("front", p(a, s.tub - 50), p(b, s.tub - 50));
      word("TUB", t.at, s.tub / 2);
    }
    if (t.kind === "tub" || t.kind === "shower") {
      // Below a window over the tub, and between the handle and the head of the shower.
      word("TILE", t.at, t.front ? s.tub + 0.25 * (s.tile - s.tub) : (s.tub + s.tile) / 2);
      if (t.drain !== undefined) {
        // The shower head, the handle and the spout are at the end with the drain.
        put("appliance", t.drain - 20, s.shower - 60, t.drain + 20, s.shower + 40);
        pieces.push({ role: "appliance", ring: round(p(t.drain, s.shower - 80), 60) }, { role: "appliance", ring: round(p(t.drain, s.tub + 500), 70) });
        if (t.kind === "tub") put("appliance", t.drain - 30, s.tub + 110, t.drain + 30, s.tub + 170);
      }
      continue;
    }
    if (!t.front) {
      // From its side: only the outline.
      const top = { counter: counterTop, vanity: s.vanity, fridge: s.fridge, stove: s.counter, washer: s.laundry, dryer: s.laundry, dishwasher: s.counter, "water-heater": s.heater, toilet: 760, sink: 0 }[t.kind];
      if (t.kind === "counter" || t.kind === "vanity") { put("cabinet", a, 0, b, top - s.top); put("counter", a, top - s.top, b, top); }
      else if (top && t.kind !== "toilet") put("appliance", a, 0, b, top);
      continue;
    }
    if (t.kind === "toilet") {
      pieces.push({ role: "appliance", ring: [p(mid - 110, 0), p(mid + 110, 0), p(mid + 130, 180), p(mid + 180, 380), p(mid - 180, 380), p(mid - 130, 180)] });
      put("appliance", mid - 190, 380, mid + 190, 420);
      put("appliance", mid - 220, 420, mid + 220, 740);
      put("appliance", mid - 230, 740, mid + 230, 765);
    }
    if (t.kind === "fridge") {
      put("appliance", a, 0, b, s.fridge);
      line("front", p(a, s.fridge * 0.35), p(b, s.fridge * 0.35));
      line("pipe", p(b - 70, s.fridge * 0.42), p(b - 70, s.fridge * 0.85));
      word("REF", t.at, s.fridge * 0.62);
    }
    if (t.kind === "stove") {
      put("appliance", a, 0, b, s.counter);
      put("front", a + 0.1 * w, 230, b - 0.1 * w, s.counter - 230);
      line("pipe", p(a + 0.1 * w, s.counter - 170), p(b - 0.1 * w, s.counter - 170));
      for (let i = 0; i < 4; i++) pieces.push({ role: "front", ring: round(p(a + w * (0.2 + 0.2 * i), s.counter - 80), 25) });
      word("RANGE", t.at, (s.counter - 0) / 2);
    }
    if (t.kind === "washer" || t.kind === "dryer") {
      put("appliance", a, 0, b, s.laundry);
      line("front", p(a, s.laundry - 130), p(b, s.laundry - 130));
      pieces.push({ role: "front", ring: round(p(mid, 440), w * 0.3) });
      word(t.kind === "washer" ? "W" : "D", t.at, 440);
    }
    if (t.kind === "water-heater") {
      put("appliance", a, 0, b, s.heater);
      word("WH", t.at, s.heater / 2);
    }
    if (t.kind === "sink" && !counters.some((c) => mid > c[0] && mid < c[1])) {
      put("appliance", mid - 80, 0, mid + 80, counterTop - 170);
      put("appliance", a, counterTop - 170, b, counterTop);
    }
  }
  for (const [x, wallEnd] of [[x0, wall.at[0]], [x1, wall.at[1]]]) {
    if (Math.abs(x - wallEnd) < 1) continue;
    // The wall goes on: a broken line in place of its end.
    line("break", p(x, -80), p(x, H * 0.48), p(x - 60, H * 0.49), p(x + 60, H * 0.51), p(x, H * 0.52), p(x, H + 80));
  }

  // Along the floor: where things begin and end, and the middle of the toilet, which is what a plumber needs.
  const marks = things.flatMap((t) => (t.kind === "toilet" ? (t.front ? [(t.at[0] + t.at[1]) / 2] : []) : t.kind === "sink" ? [] : t.kind === "counter" ? less([t.at], cooking).flat() : t.at));
  const ends = things.length ? [] : openings.flatMap(({ o, u }) => [u - o.width / 2, u + o.width / 2]);
  const along = [...marks, ...ends].filter((x) => x > x0 + 75 && x < x1 - 75).sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > 75);
  // Where the wall goes on, only what stands there is measured.
  const measured = [...(x0 > wall.at[0] + 1 && along.length ? [] : [x0]), ...along, ...(x1 < wall.at[1] - 1 && along.length ? [] : [x1])];
  const hasCounter = things.some((t) => t.kind === "counter" || t.kind === "vanity");
  const heights = [0, ...(hasCounter ? [counterTop] : []), ...(cabinets ? [s.upper, s.upperTop] : []), ...(tiled && !inKitchen ? [s.tile] : []), H].filter((h, i, all) => all.indexOf(h) === i).sort((a, b) => a - b);
  const heavy = things.filter((t) => (hasCounter ? t.kind === "counter" || t.kind === "vanity" : t.kind === "tub" || t.kind === "shower")).map((t) => (t.at[0] + t.at[1]) / 2);
  const middle = heavy.length ? heavy.reduce((a, b) => a + b, 0) / heavy.length : x0;
  return { way: wall.way, at, pieces, words, along: measured, heights, side: middle > (x0 + x1) / 2 ? "right" : "left", cabinets, tile: tiled };
}

/** Sides of a room that something stands at. */
export const furnished = (w: InsideWall): boolean => w.things.some((t) => t.front);
export const spanOf = (w: InsideWall, v: InsideView) => ({ mid: (v.at[0] + v.at[1]) / 2, depth: Math.min(...w.steps.filter((q) => q.at[0] < v.at[1] && q.at[1] > v.at[0]).map((q) => q.depth)) });
