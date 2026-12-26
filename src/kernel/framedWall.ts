// An outside wall of a wood-framed house, cut from its footing to its roof: the wall section of a set of house plans, and
// close-ups of the same cut. Everything is worked out once in real mm; a close-up is a piece of it with more words.
// Outside is at the left: u runs from the outside of the sheathing inwards, z up from the floor.
// The usual sizes come from the wall section guides of building departments (Minneapolis MN, Noble County IN) and the IRC.
import { sizeText } from "./panels";
import { booleanPolygons } from "./regionOps";
import type { UnitSystem } from "./types";
import type { Vec2 } from "./vec";

export const WALL_VIEWS = ["wall", "base", "sill", "head", "eave"] as const;
export type WallView = (typeof WALL_VIEWS)[number];

export interface FramedWallSpec {
  units: UnitSystem;
  imperial: boolean;
  /** As drawn on the floor plan. */
  thick: number;
  /** Top of the wall over the floor. */
  plate: number;
  slope: number;
  /** From the top of the wall to the top of the roof, at the outside of the wall. */
  heel: number;
  eave: number;
  fascia: number;
  siding: string;
  roofing: string;
  ground: number;
  footing: number;
  ceiling: "flat" | "open";
  /** Over a flat ceiling. */
  insulation: number;
  /** Rafters with what lies on them, where the rooms go up to the roof. */
  roofDepth: number;
  opening?: { kind: "window" | "door" | "gap"; sill: number; height: number };
}

export type WallLook = "earth" | "concrete" | "gravel" | "wood" | "seen" | "batt" | "rigid" | "sheathing" | "board" | "siding" | "brick" | "trim" | "frame" | "glass" | "steel" | "flashing" | "membrane" | "roofing" | "retarder" | "grade" | "white" | "thin";
export interface WallPiece {
  look: WallLook;
  closed: boolean;
  pts: Vec2[];
}
export interface WallNote {
  tip: Vec2;
  text: string;
  /** The views that say it. */
  in: WallView[];
}
export interface WallBox {
  u0: number;
  u1: number;
  z0: number;
  z1: number;
}
export interface FramedWall {
  pieces: WallPiece[];
  notes: WallNote[];
  /** Heights from bottom to top, one row for each. */
  heights: number[][];
  /** Level sizes: from u to u, at a height. */
  widths: { a: number; b: number; z: number; in: WallView }[];
  box: Partial<Record<WallView, WallBox>> & { wall: WallBox };
}

/** Real depths of the usual studs. */
const STUDS: [string, number][] = [["2x4", 88.9], ["2x6", 139.7], ["2x8", 184.15], ["2x10", 234.95]];
const METRIC_STUDS = [95, 120, 145, 170, 195, 220];
const PLATE = 38;
const IN = 25.4;
/** Slab, gravel, foundation wall, how far the footing goes past it, its height, and the insulation beside the slab. */
export const BASE = (imperial: boolean) => (imperial ? { SLAB: 4 * IN, GRAVEL: 4 * IN, STEM: 8 * IN, PAST: 6 * IN, HIGH: 8 * IN, EDGE: 2 * IN, DOWN: 24 * IN } : { SLAB: 100, GRAVEL: 100, STEM: 200, PAST: 150, HIGH: 200, EDGE: 50, DOWN: 600 });
const DECK = 12;
const CEILING = 16;
/** Brick with the air behind it. */
const BRICK = { deep: 90, air: 25 };
const INSIDE = 650;
/** The same in a close-up. */
const NEAR = 420;

/** What the plan's thickness is made of. */
export function wallLayers(thick: number, imperial: boolean) {
  const [sheathing, board] = imperial ? [11.1, 12.7] : [12, 12.5];
  const list = imperial ? STUDS.map(([, d]) => d) : METRIC_STUDS;
  const near = (d: number) => list.reduce((p, q) => (Math.abs(q - d) < Math.abs(p - d) ? q : p));
  const inside = thick - sheathing - board;
  // Most plans show the finished wall; some only its studs.
  const bare = Math.abs(near(thick) - thick) < 3 && Math.abs(near(inside) - inside) >= 3;
  const studs = bare ? thick : Math.max(40, inside);
  const known = near(studs);
  const name = imperial ? STUDS.find(([, d]) => d === known && Math.abs(d - studs) < 10)?.[0] : undefined;
  return { sheathing, board, studs, bare, ...(name ? { name } : {}) };
}

/** Closed shapes are cut to the box, lines end at it. */
export function clipPieces(pieces: WallPiece[], b: WallBox): WallPiece[] {
  const frame = rect(b.u0, b.z0, b.u1, b.z1);
  return pieces.flatMap((p): WallPiece[] => {
    if (p.pts.every((q) => q.x >= b.u0 && q.x <= b.u1 && q.y >= b.z0 && q.y <= b.z1)) return [p];
    if (p.closed) return booleanPolygons([p.pts], [frame], "intersect").map((pts) => ({ ...p, pts }));
    const out: Vec2[][] = [];
    for (let i = 1; i < p.pts.length; i++) {
      const [a, c] = [p.pts[i - 1], p.pts[i]];
      let [t0, t1] = [0, 1];
      for (const [from, by, lo, hi] of [[a.x, c.x - a.x, b.u0, b.u1], [a.y, c.y - a.y, b.z0, b.z1]]) {
        if (Math.abs(by) < 1e-9) {
          if (from < lo || from > hi) t0 = 2;
          continue;
        }
        const [m, n] = [(lo - from) / by, (hi - from) / by].sort((x, y) => x - y);
        [t0, t1] = [Math.max(t0, m), Math.min(t1, n)];
      }
      if (t1 - t0 < 1e-9) continue;
      const on = (t: number) => ({ x: a.x + (c.x - a.x) * t, y: a.y + (c.y - a.y) * t });
      const last = out.at(-1)?.at(-1);
      if (last && t0 === 0 && Math.hypot(last.x - a.x, last.y - a.y) < 1e-6) out.at(-1)!.push(on(t1));
      else out.push([on(t0), on(t1)]);
    }
    return out.map((pts) => ({ ...p, pts }));
  });
}
const rect = (u0: number, z0: number, u1: number, z1: number): Vec2[] => [{ x: u0, y: z0 }, { x: u1, y: z0 }, { x: u1, y: z1 }, { x: u0, y: z1 }];

const SIDINGS: Record<string, { words: string; deep: number; step?: number }> = {
  "lap-siding": { words: "LAP SIDING", deep: 26, step: 152.4 },
  shingles: { words: "WALL SHINGLES", deep: 22, step: 127 },
  "board-batten": { words: "BOARDS WITH BATTENS OVER THE JOINTS", deep: 38 },
  "brick-veneer": { words: "BRICK VENEER, AIR SPACE BEHIND IT, TIES TO THE STUDS", deep: BRICK.deep + BRICK.air },
  "standing-seam": { words: "METAL SIDING", deep: 14 },
  tile: { words: "TILE ON A MORTAR BED", deep: 25 },
  none: { words: "OUTSIDE FINISH AS CHOSEN", deep: 20 },
};
const ROOFINGS: Record<string, { words: string; deep: number }> = {
  shingles: { words: "ASPHALT SHINGLES", deep: 18 },
  "standing-seam": { words: "STANDING SEAM METAL ROOF", deep: 12 },
  tile: { words: "ROOF TILES ON BATTENS", deep: 55 },
  none: { words: "ROOFING AS CHOSEN", deep: 18 },
};

export function framedWall(s: FramedWallSpec): FramedWall {
  const { plate, slope, opening: o } = s;
  const size = (mm: number) => sizeText(mm, s.units) + (s.imperial ? "" : " MM");
  const pick = (a: string, b: string) => (s.imperial ? a : b);
  const { SLAB, GRAVEL, STEM, PAST, HIGH, EDGE, DOWN } = BASE(s.imperial);
  const layers = wallLayers(s.thick, s.imperial);
  /** Outside of the sheathing, studs from and to, inside of the board. */
  const x0 = layers.bare ? -layers.sheathing : 0;
  const s0 = x0 + layers.sheathing;
  const s1 = s0 + layers.studs;
  const x1 = s1 + layers.board;
  const R = x1 + INSIDE;
  const siding = SIDINGS[s.siding] ?? SIDINGS.none;
  const roofing = ROOFINGS[s.roofing] ?? ROOFINGS.none;
  const brick = s.siding === "brick-veneer";
  const face = x0 - siding.deep;

  const pieces: WallPiece[] = [];
  const notes: WallNote[] = [];
  const poly = (look: WallLook, pts: Vec2[]) => pieces.push({ look, closed: true, pts });
  const bar = (look: WallLook, u0: number, z0: number, u1: number, z1: number) => u1 - u0 > 0.5 && z1 - z0 > 0.5 && poly(look, rect(u0, z0, u1, z1));
  const line = (look: WallLook, ...pts: [number, number][]) => pieces.push({ look, closed: false, pts: pts.map(([x, y]) => ({ x, y })) });
  const cutTo = (look: WallLook, ring: Vec2[], away: Vec2[][]) => {
    let left = [ring];
    for (const a of away) left = left.flatMap((r) => booleanPolygons([r], [a], "subtract"));
    for (const r of left) if (r.length > 2) poly(look, r);
  };
  const note = (u: number, z: number, text: string, ...views: WallView[]) => notes.push({ tip: { x: u, y: z }, text, in: views });

  // ---- heights of the roof
  const up = Math.hypot(1, slope);
  const flat = slope < 1e-6;
  const top = (u: number) => plate + (flat ? s.fascia : s.heel) + slope * u;
  const cover = (roofing.deep + DECK) * up;
  // A truss has thin chords; rafters are as deep as the roof.
  const open = s.ceiling === "open" || flat;
  const deep = flat ? Math.max(40, s.fascia - cover) : (open ? Math.max(60, s.roofDepth - DECK - roofing.deep) : 89) * up;
  const under = (u: number) => top(u) - cover - deep;
  const E = -Math.max(s.eave, siding.deep + 25);
  const soffit = top(E) - s.fascia;
  const roomy = -E + face > 80;
  const wallTop = Math.max(plate, Math.min(under(s0), top(s0) - cover));

  // ---- the ground, the foundation and the floor
  const so = brick ? face : x0;
  const si = x0 + STEM;
  const foot = -s.ground - s.footing;
  const [f0, f1] = [so - PAST, si + PAST];
  const L = Math.min(E - 180, f0 - 120, -500);
  const footing = rect(f0, foot, f1, foot + HIGH);
  const low = foot - 60;
  cutTo("earth", rect(L, low, so, -s.ground), [footing]);
  cutTo("earth", rect(si + EDGE, low, R, -SLAB - GRAVEL), [footing]);
  bar("earth", f0, low, f1, foot);
  poly("concrete", footing);
  bar("concrete", so, foot + HIGH, si, brick ? -SLAB : 0);
  // Under brick the wall is wider: the brick stands on a ledge.
  if (brick) bar("concrete", x0, -SLAB, si, 0);
  for (const u of [f0 + 90, f1 - 90]) poly("steel", Array.from({ length: 10 }, (_, i) => ({ x: u + 7 * Math.cos((i * Math.PI) / 5), y: foot + 85 + 7 * Math.sin((i * Math.PI) / 5) })));
  const down = Math.max(foot + HIGH, -SLAB - DOWN);
  bar("rigid", si, down, si + EDGE, -SLAB);
  if (down > foot + HIGH) bar("earth", si, foot + HIGH, si + EDGE, down);
  bar("gravel", si + EDGE, -SLAB - GRAVEL, R, -SLAB);
  bar("concrete", si, -SLAB, R, 0);
  line("retarder", [si + 4, -SLAB - 5], [R, -SLAB - 5]);
  line("grade", [L, -s.ground], [so, -s.ground]);

  // ---- the wall: studs with insulation, plates, sheathing and boards, less the opening
  const [z0, z1] = o ? [o.kind === "window" ? o.sill : 0, Math.min(o.sill + o.height, plate - 2 * PLATE)] : [Infinity, Infinity];
  const through = !!o;
  const windowed = o?.kind === "window" && z0 > 60;
  const spans: [number, number][] = through ? [[0, z0], [z1, plate]] : [[0, plate]];
  // Down to the edge of the slab, so that water runs off below the floor.
  const LAP = 25;
  for (const [a, b] of spans) {
    if (b - a < 1) continue;
    bar("sheathing", x0, a ? a : -LAP, s0, b === plate ? wallTop : b);
    bar("batt", s0, a, s1, b);
    bar("board", s1, a ? a : 10, x1, b === plate ? plate - CEILING : b);
  }
  if (!through || windowed) {
    bar("wood", s0, 0, s1, PLATE);
    line("steel", [s0 + layers.studs / 2, PLATE + 28], [s0 + layers.studs / 2, -178], [s0 + layers.studs / 2 + 45, -178]);
    bar("steel", s0 + layers.studs / 2 - 20, PLATE, s0 + layers.studs / 2 + 20, PLATE + 10);
    bar("trim", x1, 0, x1 + 13, 90);
  }
  for (const n of [1, 2]) bar("wood", s0, plate - n * PLATE, s1, plate - (n - 1) * PLATE);
  let header = 0;
  if (through) {
    const room = plate - 2 * PLATE - z1;
    header = Math.min(235, room);
    if (room - header < PLATE + 10) header = Math.max(0, room);
    if (layers.studs > 100) {
      bar("wood", s0, z1, s0 + PLATE, z1 + header);
      bar("wood", s1 - PLATE, z1, s1, z1 + header);
    } else bar("wood", s0, z1, s1, z1 + header);
    if (room - header > PLATE) bar("wood", s0, z1 + header, s1, z1 + header + PLATE);
    if (windowed) bar("wood", s0, z0 - PLATE, s1, z0);
  }
  line("membrane", [x0 - 2, -LAP], [x0 - 2, through && !windowed ? -LAP : Math.min(z0, wallTop)]);
  if (through) line("membrane", [x0 - 2, z1], [x0 - 2, wallTop]);

  // ---- what covers it outside
  const TRIM = 90;
  const end = roomy ? soffit : Math.max(plate, soffit);
  const covers: [number, number][] = through ? [...(windowed ? [[-LAP, z0 - (brick ? 0 : TRIM + 8)] as [number, number]] : []), [z1 + (brick ? 0 : TRIM), end]] : [[-LAP, end]];
  for (const [a0, b] of covers) {
    const a = brick && a0 < 0 ? -SLAB : a0;
    if (b - a < 5) continue;
    if (siding.step) {
      for (let z = a; z < b - 5; z += siding.step) {
        const t = Math.min(z + siding.step + 32, b);
        poly("siding", [{ x: face, y: z }, { x: face + 8, y: z }, { x: x0 - 3, y: t }, { x: x0 - 11, y: t }]);
      }
    } else if (brick) bar("brick", face, a, face + BRICK.deep, b);
    else {
      if (s.siding === "board-batten") bar("white", face, a, face + 19, b);
      bar("siding", s.siding === "board-batten" ? face + 19 : face, a, x0 - 3, b);
    }
  }

  // ---- the window or door
  if (o && through) {
    const [w0, w1] = [x0 + 5, x0 + 88];
    if (o.kind !== "gap") bar("frame", w0, z1 - 52, w1, z1 - 10);
    if (windowed) {
      bar("frame", w0, z0 + 10, w1, z0 + 56);
      bar("glass", x0 + 34, z0 + 50, x0 + 56, z1 - 46);
      bar("trim", w1, z0, x1 + 30, z0 + 19);
      bar("trim", x1, z0 - 70, x1 + 17, z0);
      poly("trim", [{ x: face - 18, y: z0 - 22 }, { x: w0, y: z0 - 6 }, { x: w0, y: z0 + 12 }, { x: face - 18, y: z0 - 4 }]);
      line("flashing", [x0 - 4, z0 - 60], [x0 - 4, z0 + 3], [s1 - 8, z0 + 3], [s1 - 8, z0 + 24]);
      if (!brick) bar("trim", Math.min(face, x0 - 19) - 6, z0 - TRIM - 8, x0 - 3, z0 - 14);
    } else if (o.kind === "door") {
      bar("glass", x0 + 25, 22, x0 + 69, z1 - 46);
      bar("frame", w0 - 25, 0, w1 + 20, 18);
    }
    bar("trim", w1, z1 - 16, x1, z1);
    bar("trim", x1, z1 - 8, x1 + 17, z1 + 62);
    if (brick) line("steel", [face + 4, z1], [face + BRICK.deep + 8, z1], [face + BRICK.deep + 8, z1 + 90]);
    else bar("trim", Math.min(face, x0 - 19) - 6, z1 - 12, x0 - 3, z1 + TRIM);
    const f = brick ? face : Math.min(face, x0 - 19) - 12;
    const h = brick ? z1 + 6 : z1 + TRIM + 3;
    line("flashing", [f, h - 14], [f, h], [x0 - 4, h + 8], [x0 - 4, h + 75]);
  }

  // ---- the ceiling and the roof
  // Where the insulation over the ceiling begins, how high it is, and where it has its whole height.
  const reach = (z: number) => s0 + Math.max(0, z + 30 - under(s0)) / (slope || 1);
  const [start, turn] = [reach(plate), reach(plate + s.insulation)];
  const lid = (u: number) => Math.min(plate + s.insulation, under(u) - 30);
  const inner = (z: (u: number) => number, by = 0) => [{ x: x1, y: z(x1) + by }, { x: R, y: z(R) + by }];
  if (!open) {
    // As deep as it is over the room, thinner at the eave, where the air has to get past it.
    if (s.insulation && start < R) {
      poly("batt", [{ x: start, y: plate }, { x: R, y: plate }, { x: R, y: lid(R) }, ...(turn < R && turn > start ? [{ x: turn, y: lid(turn) }] : []), { x: start, y: lid(start) }]);
      const last = Math.min(R, turn + 150);
      line("thin", [start, under(start) - 18], [last, under(last) - 18]);
    }
    bar("seen", s0, plate, R, plate + 89);
    bar("board", x1, plate - CEILING, R, plate);
    bar("board", s1, plate - CEILING, x1, plate);
  }
  // The end of the rafter: cut upright behind the boards, level over the soffit, and seated on the wall.
  const tail = E + 19 + PLATE;
  cutTo(open && !flat ? "seen" : "seen", [{ x: tail, y: under(tail) }, { x: R, y: under(R) }, { x: R, y: top(R) - cover }, { x: tail, y: top(tail) - cover }], [rect(s0, plate - 1e5, R, plate), ...(roomy ? [rect(tail - 1, soffit - 1e5, s0, soffit + 10)] : [])]);
  if (open) {
    const a = s1;
    const ring = [{ x: a, y: Math.max(plate, under(a)) }, { x: R, y: under(R) }, { x: R, y: top(R) - cover - 25 * up }, { x: a, y: top(a) - cover - 25 * up }];
    poly("batt", ring);
    if (flat) bar("board", s1, plate - CEILING, R, plate);
    else poly("board", [...inner(under, -CEILING * up), ...inner(under).reverse()]);
  }
  const strip = (look: WallLook, from: number, a: number, b: number) => poly(look, [{ x: from, y: top(from) - a * up }, { x: R, y: top(R) - a * up }, { x: R, y: top(R) - b * up }, { x: from, y: top(from) - b * up }]);
  strip("sheathing", E + 19, roofing.deep + DECK, roofing.deep);
  strip("roofing", E - 12, roofing.deep, 0);
  bar("wood", E + 19, soffit + (roomy ? 0 : 0), tail, top(E + 19) - cover);
  bar("trim", E, soffit - 6, E + 19, top(E) - roofing.deep * up);
  if (roomy) {
    bar("trim", E + 19, soffit, face, soffit + 8);
    line("retarder", [E + 90, soffit + 4], [Math.min(E + 220, face - 20), soffit + 4]);
  }
  if (!flat) {
    const h = top(E) - roofing.deep * up - 18;
    line("flashing", [E - 2, h], [E - 2, h - 105], [E - 85, h - 105], [E - 122, h - 40], [E - 122, h - 8], [E - 112, h - 8]);
  }

  // ---- words
  /** What the close-ups show of the inside too. */
  const Q = x1 + NEAR;
  const mid = (a: number, b: number) => (a + b) / 2;
  // The longest solid part tells what the wall is made of.
  const [wa, wb] = windowed && z0 > plate - z1 ? [0, z0] : through ? [z1 + header, plate] : [0, plate];
  const at = (f: number) => wa + (wb - wa) * f;
  const studs = layers.name ? `${layers.name} STUDS AT 16" ON CENTER` : `STUDS ${size(layers.studs)} DEEP AT ${pick('16" ON CENTER', "400 MM")}`;
  const wallR = Math.round((layers.studs / IN) * 3.75);
  const roofWords = `${roofing.words}${s.roofing === "standing-seam" ? "" : " ON UNDERLAYMENT"}, ${pick('1/2"', "12 MM")} ROOF SHEATHING`;
  const solid = !(o && !windowed);
  note(Q - 60, top(Q - 60) - 4, roofWords, "wall", "eave");
  if (open) {
    note(Q - 160, mid(under(Q - 160), top(Q - 160) - cover), `${flat ? "ROOF JOISTS" : "RAFTERS"}, SIZE BY SPAN, INSULATION BETWEEN, AIR SPACE ABOVE IT`, "wall", "eave");
    note(Q - 240, flat ? plate - 8 : under(Q - 240) - 8, `${pick('5/8"', "15 MM")} GYPSUM CEILING`, "wall", "eave");
  } else {
    note(Q - 140, mid(under(Q - 140), top(Q - 140) - cover), `ROOF TRUSSES AT ${pick('24" ON CENTER', "600 MM")}, TIED DOWN AT EVERY TRUSS`, "wall", "eave");
    if (s.insulation) note(Q - 60, (plate + Math.min(89, s.insulation / 2) + Math.max(lid(Q - 60), plate)) / 2, `INSULATION, ${size(s.insulation)}${s.imperial ? `, ABOUT R-${Math.round((s.insulation / IN) * 3.5)}` : ""}`, "wall", "eave");
    if (s.insulation && start + 60 < Q) note(start + 60, under(start + 60) - 18, "BAFFLE KEEPS THE AIR PATH FROM THE SOFFIT OPEN", "eave");
    note(Q - 300, plate - 8, `${pick('5/8"', "15 MM")} GYPSUM CEILING`, "wall", "eave");
  }
  note(mid(s0, s1) + 10, plate - PLATE, "DOUBLE TOP PLATE", "wall", "eave");
  if (roomy) note(E + 150, soffit + 2, "VENTED SOFFIT", "wall", "eave");
  note(E + 9, soffit + s.fascia * 0.4, `FASCIA${flat ? "" : " AND GUTTER"}`, "eave");
  note(s1 + 6, at(0.86), `${pick('1/2"', "12.5 MM")} GYPSUM BOARD`, "wall");
  note(mid(s0, s1) + 15, at(0.74), `${studs}, INSULATION${s.imperial ? ` R-${layers.name === "2x4" ? 13 : layers.name === "2x6" ? 21 : wallR}` : ""}`, "wall");
  note(mid(x0, s0), at(0.6), `${pick('7/16"', "12 MM")} SHEATHING WITH WEATHER BARRIER`, "wall");
  note(mid(face, x0 - 3), at(0.45), siding.words, "wall");
  if (o && through) {
    if (header > 60) note(s1 - 15, z1 + header * 0.6, "HEADER, SIZE BY SPAN AND LOAD", "wall", "head");
    if (o.kind !== "gap") note(x0 + 45, windowed ? mid(z0, z1) : 1100, windowed ? "WINDOW, SEE SCHEDULE" : "DOOR, SEE SCHEDULE", "wall");
    note(x0 + 30, z1 - 30, `${o.kind === "gap" ? "FINISHED" : windowed ? "WINDOW" : "DOOR"} FRAME IN THE ROUGH OPENING, GAP SEALED WITH FOAM`, "head");
    note(brick ? face + 30 : Math.min(face, x0 - 19) - 8, z1 + (brick ? 8 : TRIM + 4), "DRIP CAP, WEATHER BARRIER LAPPED OVER IT", "head");
    note(x1 + 10, z1 + 30, "TRIM INSIDE", "head");
    if (brick) note(face + 40, z1, "STEEL ANGLE CARRIES THE BRICK", "head");
    if (windowed) {
      note(x1 + 15, z0 + 12, "STOOL AND APRON", "sill");
      note(s0 + 60, z0 + 4, "SILL PAN FLASHING, TURNED UP INSIDE", "sill");
      note(mid(s0, s1) + 20, z0 - PLATE / 2, "ROUGH SILL", "sill");
      note(x0 + 40, z0 + 35, "WINDOW FRAME", "sill");
      note(face - 5, z0 - 8, "SLOPED SILL, LETS WATER RUN OFF", "sill");
    }
  }
  if (solid) {
    note(mid(s0, s1) + 25, PLATE / 2, `PRESSURE-TREATED PLATE ON SILL SEALER`, "wall", "base");
    note(s0 + layers.studs / 2 + 8, -130, `ANCHOR BOLTS ${pick('1/2" AT 6\'-0" ON CENTER, 7" INTO THE CONCRETE', "12 MM, AT MOST 1.8 M APART, 180 MM INTO THE CONCRETE")}`, "wall", "base");
    note(x1 + 7, 60, "BASEBOARD", "base");
  }
  note(Q - 120, -SLAB / 2, `CONCRETE SLAB, ${size(SLAB)}`, "wall", "base");
  note(Q - 180, -SLAB - 5, `VAPOR RETARDER, ${pick("10 MIL", "0.25 MM")}`, "wall", "base");
  note(Q - 240, -SLAB - GRAVEL * 0.7, `CLEAN GRAVEL, ${size(GRAVEL)}`, "wall", "base");
  note(si + EDGE / 2, Math.max(down + 60, -SLAB - 260), `RIGID INSULATION ${size(EDGE)}${pick(", R-10", "")}, ${size(s.imperial ? Math.round((-SLAB - down) / IN) * IN : Math.round((-SLAB - down) / 10) * 10)} DOWN`, "wall", "base");
  note(so + 70, Math.max(mid(foot + HIGH, -s.ground), -s.ground - 300), `CONCRETE WALL, ${size(s.imperial ? Math.round((si - so) / IN) * IN : si - so)}`, "wall", "base");
  note(f1 - 90, foot + 85, `CONCRETE FOOTING ${size(s.imperial ? Math.round((f1 - f0) / IN) * IN : f1 - f0)} x ${size(HIGH)}, ${pick("2 #4 BARS", "2 BARS 12 MM")}`, "wall");
  note(so - 100, -s.ground, "GROUND SLOPES AWAY FROM THE HOUSE", "base");
  if (brick) note(face + 45, -SLAB + 10, "BRICK ON A LEDGE, FLASHING AND WEEP HOLES ABOVE IT", "base");

  // ---- sizes
  const list = [foot, -s.ground, 0, ...(windowed ? [z0] : []), ...(through ? [z1] : []), plate];
  const widths: FramedWall["widths"] = [{ a: f0, b: f1, z: foot, in: "wall" }];
  if (roomy) widths.push({ a: E, b: x0, z: top(x1) + 60, in: "eave" });
  const zTop = Math.max(top(R), top(E) + 60);
  const box: FramedWall["box"] = {
    wall: { u0: L, u1: R, z0: low, z1: zTop },
    base: { u0: Math.min(-330, so - 150), u1: x1 + NEAR, z0: Math.max(low, Math.min(-s.ground, -SLAB - GRAVEL) - 330), z1: solid ? 340 : 200 },
    eave: { u0: E - 190, u1: x1 + NEAR, z0: Math.min(soffit, plate) - 190, z1: top(x1 + NEAR) + 40 },
  };
  if (through) box.head = { u0: face - 130, u1: x1 + 130, z0: z1 - 200, z1: Math.min(z1 + header + 110, plate - 5) };
  if (windowed) box.sill = { u0: face - 130, u1: x1 + 130, z0: z0 - 260, z1: z0 + 190 };
  return { pieces, notes, heights: [list.sort((a, b) => a - b), ...(through ? [[0, plate]] : [])], widths, box };
}
