// Close-up sections of how wall panels meet and attach: joints, bottom, top, corner and window. Everything is
// worked out from a few sizes, in real mm; state/panelDetails.ts draws it. The arrangements are the general ones that
// makers' published details have in common, drawn plainly. No maker's own part is copied, so the parts of the
// chosen product replace them, and what carries load is marked for an engineer.
import { SYSTEMS, isImperial, sizeText } from "./panels";
import type { UnitSystem } from "./types";
import { MM_PER } from "./units";
import type { Vec2 } from "./vec";

/** In the order of their letters. A letter always means the same place. */
export const DETAIL_KINDS = ["joint-across", "joint-up", "base", "top", "corner", "head", "sill", "jamb", "inside-corner", "door-head", "door-jamb", "transition"] as const;
/** Without I, which looks like a 1 on a drawing. */
const LETTERS = "ABCDEFGHJKLM";
export type DetailKind = (typeof DETAIL_KINDS)[number];
export const DETAIL_TITLES: Record<DetailKind, string> = {
  "joint-across": "HORIZONTAL JOINT",
  "joint-up": "VERTICAL JOINT",
  base: "BOTTOM OF WALL",
  top: "TOP OF WALL",
  corner: "OUTSIDE CORNER",
  head: "TOP OF WINDOW",
  sill: "BOTTOM OF WINDOW",
  jamb: "SIDE OF WINDOW",
  "inside-corner": "INSIDE CORNER",
  "door-head": "TOP OF DOOR",
  "door-jamb": "SIDE OF DOOR",
  transition: "COMPOSITE TO PHENOLIC",
};
export const detailLetter = (kind: DetailKind) => LETTERS[DETAIL_KINDS.indexOf(kind)];
/** Cut level, seen from above. The others are cut upright, seen from the side. */
const PLAN: readonly DetailKind[] = ["joint-up", "corner", "jamb", "inside-corner", "door-jamb", "transition"];

export const DETAIL_SYSTEMS = ["composite", "phenolic"] as const;
export const JOINT_FILLS = ["strip", "sealant"] as const;
export const FRAMINGS = ["steel", "wood"] as const;

export interface PanelDetails {
  system: (typeof DETAIL_SYSTEMS)[number];
  details: DetailKind[];
  joint: number;
  /** Composite: the folded edges, as in a panel layout. */
  returns: number[];
  /** Thickness of the panel. */
  panel: number;
  /** Composite: a strip in the joint keeps it dry but lets it drain; or it is sealed. */
  fill: (typeof JOINT_FILLS)[number];
  insulation: number;
  sheathing: number;
  /** Phenolic: air behind the panels. */
  cavity: number;
  framing: (typeof FRAMINGS)[number];
  /** 2 draws at half size on paper. */
  scale: number;
  /** Details side by side. */
  columns: number;
  color?: string;
  name?: string;
  /** Group id of the panel layout these belong to; its kind of panel, joint and folds are followed. */
  layout?: string;
  /** Composite: the panel at an outside corner goes this far around it, in one piece. Missing: two panels meet there. */
  wrap?: number;
  /** Widest joint in the layout, where equal panels leave some wider than asked for. */
  widest?: number;
  /** Narrowest and widest joint as laid out, where they aren't as asked for: level ones and upright ones. Goes before `widest`, which older drawings have. */
  joints?: { level?: [number, number]; upright?: [number, number] };
}
export const DETAIL_FIELDS = ["system", "details", "joint", "returns", "panel", "fill", "insulation", "sheathing", "cavity", "framing", "scale", "columns", "color", "name", "layout", "wrap", "widest", "joints"] as const;

const IN = MM_PER.in;
const fail = (message: string): never => {
  throw new Error(message);
};
/** What a set starts with; the joint and folds are those of panel layouts. */
export function detailDefaults(system: PanelDetails["system"], units: UnitSystem): PanelDetails {
  const imperial = isImperial(units);
  return {
    system,
    details: DETAIL_KINDS.filter((k) => system === "composite" || k !== "transition"),
    joint: system === "phenolic" ? SYSTEMS.phenolic.joint : imperial ? SYSTEMS.composite.joint : 16,
    returns: system === "phenolic" ? [] : [imperial ? IN : 25],
    panel: system === "phenolic" ? 10 : 4,
    fill: "strip",
    insulation: imperial ? 2 * IN : 50,
    sheathing: imperial ? 0.625 * IN : 16,
    cavity: imperial ? IN : 25,
    framing: "steel",
    scale: 2,
    columns: 4,
  };
}

/** Checks settings from outside; `base` fills in what isn't given. Throws with what is wrong. */
export function readDetails(raw: unknown, base: PanelDetails, len: (v: unknown, name: string) => number = (v, name) => (typeof v === "number" ? v : fail(`"${name}" must be a length.`))): PanelDetails {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("Panel details must be an object.");
  const r = raw as Record<string, unknown>;
  const size = (k: "joint" | "panel" | "insulation" | "sheathing" | "cavity", least: number, most: number): number => {
    if (r[k] === undefined) return base[k];
    const n = len(r[k], k);
    return Number.isFinite(n) && n >= least - 1e-9 && n <= most ? n : fail(`"${k}" must be from ${least} to ${most} mm.`);
  };
  const pick = <T extends string>(k: string, from: readonly T[], or: T): T => (r[k] === undefined ? or : from.includes(r[k] as T) ? (r[k] as T) : fail(`"${k}" must be ${from.join(" or ")}.`));
  const number = (k: "scale" | "columns", least: number, most: number, whole: boolean) => {
    const v = r[k] ?? base[k];
    return typeof v === "number" && v >= least && v <= most && (!whole || Number.isInteger(v)) ? v : fail(`"${k}" must be ${whole ? "a whole number " : ""}from ${least} to ${most}.`);
  };
  const p: PanelDetails = {
    system: pick("system", DETAIL_SYSTEMS, base.system),
    details: base.details,
    joint: size("joint", 5, 50),
    returns: base.returns,
    panel: size("panel", 2, 25),
    fill: pick("fill", JOINT_FILLS, base.fill),
    insulation: size("insulation", 0, 400),
    sheathing: size("sheathing", 6, 60),
    cavity: size("cavity", 20, 200),
    framing: pick("framing", FRAMINGS, base.framing),
    scale: number("scale", 0.5, 20, false),
    columns: number("columns", 1, 8, true),
  };
  if (r.details !== undefined) {
    const list = r.details;
    if (!Array.isArray(list) || !list.length || list.some((k) => !DETAIL_KINDS.includes(k))) return fail(`"details" must be a list of ${DETAIL_KINDS.join(", ")}.`);
    p.details = DETAIL_KINDS.filter((k) => list.includes(k));
  }
  // It is drawn with the composite panels, which stop short of the boards.
  if (p.system === "phenolic" && p.details.length > 1) p.details = p.details.filter((k) => k !== "transition");
  else if (p.system === "phenolic" && p.details[0] === "transition") return fail("The change to phenolic boards is drawn with the details of the composite panels.");
  if (p.system === "phenolic") p.returns = [];
  else {
    if (r.returns !== undefined) p.returns = Array.isArray(r.returns) && r.returns.length <= 2 ? r.returns.map((v, i) => len(v, `returns[${i}]`)) : fail('"returns" must be a list of one or two depths.');
    if (!p.returns.length || p.returns.some((v, i) => !(v >= (i ? 10 : 15) && v <= 100))) fail('Composite details need folded edges ("returns") of 15 to 100 mm, and a second fold of at least 10 mm.');
  }
  const color = r.color === undefined ? base.color : r.color;
  if (color !== undefined) p.color = typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : fail('"color" must be #rrggbb.');
  for (const k of ["name", "layout"] as const) {
    const v = r[k] === undefined ? base[k] : r[k];
    if (v !== undefined && (typeof v !== "string" || v.length > 200)) fail(`"${k}" must be a short text.`);
    if (typeof v === "string" && v.trim()) p[k] = v.trim();
  }
  for (const k of ["wrap", "widest"] as const) {
    const v = r[k] === undefined ? base[k] : r[k];
    if (v === undefined || v === null || (k === "wrap" && p.system === "phenolic")) continue;
    const n = len(v, k);
    p[k] = Number.isFinite(n) && n > 0 && n <= 1e5 ? n : fail(`"${k}" must be greater than zero.`);
  }
  const spans = r.joints === undefined ? base.joints : r.joints;
  if (spans !== undefined && spans !== null) {
    if (typeof spans !== "object" || Array.isArray(spans)) return fail('"joints" must be {level, upright}.');
    const read: NonNullable<PanelDetails["joints"]> = {};
    for (const k of ["level", "upright"] as const) {
      const v = (spans as Record<string, unknown>)[k];
      if (v === undefined || v === null) continue;
      if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === "number" && n > 0 && n <= 1e5) || v[0] > v[1]) return fail(`"joints.${k}" must be [narrowest, widest].`);
      read[k] = [v[0], v[1]];
    }
    if (read.level || read.upright) p.joints = read;
  }
  if (p.wrap !== undefined && p.wrap < 2 * p.returns.reduce((a, b) => a + b, 0)) fail('"wrap" must be at least twice the depth of the folded edges.');
  return p;
}

// ------------------------------------------------------------- one detail

export type Look = "panel" | "metal" | "seen" | "insulation" | "sheathing" | "wood" | "concrete" | "sealant" | "rod" | "strip" | "frame" | "glass" | "fastener" | "membrane" | "flashing" | "hidden" | "thin" | "perforated" | "earth" | "board";
export interface Piece {
  look: Look;
  pts: Vec2[];
  closed: boolean;
  /** A circle around pts[0]. */
  r?: number;
}
export interface DetailNote {
  tip: Vec2;
  text: string;
  /** An engineer decides its size, number and strength. */
  engineer?: true;
  /** The building's own parts: their words go on its side. */
  inside?: true;
}
export interface DetailDim {
  a: Vec2;
  b: Vec2;
  /** Which side the dimension line stands on. */
  off: "top" | "bottom";
}
export interface DetailPicture {
  kind: DetailKind;
  pieces: Piece[];
  notes: DetailNote[];
  dims: DetailDim[];
  /** Around the pieces. */
  box: { x0: number; y0: number; x1: number; y1: number };
}

/** Metal of clips and rails, girts, and what is left for shims, mm. */
const CLIP = 3.2;
const GIRT = 2;
const SHIM = 3.2;
/** Half of what is shown along the wall, and what is shown of the framing. */
const HALF = 100;
const DEEP = 65;
/** Rivets of phenolic boards, from the edge of the board: makers ask for 20 to 80 mm. */
const RIVET_IN = 38;
const FLANGE = 38;
/** Window frame: gap to the opening, and depth. */
const SPACE = 10;
const FRAME = 100;

/** The planes of the wall, by their distance behind the face of the panels. */
export function detailPlanes(p: Pick<PanelDetails, "system" | "returns" | "panel" | "cavity" | "insulation" | "sheathing">) {
  const back = p.system === "composite" ? p.returns[0] : p.panel;
  const front = p.system === "composite" ? back + CLIP + SHIM : p.panel + p.cavity;
  // Without insulation the panels still stand on furring of 7/8".
  const deep = p.insulation || (p.system === "composite" ? 0.875 * IN : 0);
  const wall = front + deep;
  return { back, front, wall, frame: wall + p.sheathing, end: wall + p.sheathing + DEEP };
}

const older = (p: PanelDetails): [number, number] | undefined => (!p.joints && p.widest && p.widest - p.joint > 0.1 ? [p.joint, p.widest] : undefined);

export function drawDetail(p: PanelDetails, kind: DetailKind, units: UnitSystem): DetailPicture {
  const plan = PLAN.includes(kind);
  const composite = p.system === "composite";
  const { back, front, wall, frame, end } = detailPlanes(p);
  const { joint: j, panel: t } = p;
  const pieces: Piece[] = [];
  const notes: DetailNote[] = [];
  const dims: DetailDim[] = [];
  const text = (mm: number) => sizeText(mm, units) + (isImperial(units) ? "" : " MM");
  // Between two panels of the wall; at its ends and at openings the joint is always as asked for.
  const span: [number, number] | undefined = kind === "joint-across" ? (p.joints?.level ?? older(p)) : kind === "joint-up" || (kind === "corner" && p.wrap) ? (p.joints?.upright ?? older(p)) : undefined;
  const joint = !span ? text(j) : span[1] - span[0] > 0.1 ? `${text(span[0])} TO ${text(span[1])}` : text(span[1]);
  // Makers give the thickness of panels in mm everywhere.
  const thick = `${+t.toFixed(1)} MM`;

  /** d: behind the face of the panels. s: along the wall, up or to the right. */
  type At = (d: number, s: number) => Vec2;
  const main: At = plan ? (d, s) => ({ x: s, y: d }) : (d, s) => ({ x: d, y: s });
  let at = main;
  const poly = (look: Look, list: [number, number][]) => pieces.push({ look, closed: true, pts: list.map(([d, s]) => at(d, s)) });
  const line = (look: Look, list: [number, number][]) => pieces.push({ look, closed: false, pts: list.map(([d, s]) => at(d, s)) });
  const bar = (look: Look, d0: number, d1: number, s0: number, s1: number) => poly(look, [[d0, s0], [d1, s0], [d1, s1], [d0, s1]]);
  const round = (look: Look, d: number, s: number, r: number) => pieces.push({ look, closed: true, pts: [at(d, s)], r });
  const note = (d: number, s: number, words: string, engineer = false) => notes.push({ tip: at(d, s), text: words, ...(engineer ? { engineer: true as const } : {}) });
  /** Measured in the direction of the wall's depth, or along it. */
  const measure = (a: [number, number], b: [number, number], off: DetailDim["off"]) => dims.push({ a: at(...a), b: at(...b), off });

  /** A screw or rivet going into the wall at s: its head ends at d0. */
  const screw = (d0: number, d1: number, s: number, head = 2.5, wide = 9, r = 2.2) => {
    bar("fastener", d0 - head, d0, s - wide / 2, s + wide / 2);
    poly("fastener", [[d0, s - r], [d1 - 2 * r, s - r], [d1, s], [d1 - 2 * r, s + r], [d0, s + r]]);
  };

  // ---- composite: a panel that ends at s0 and goes on in direction g
  const edge = (s0: number, g: 1 | -1, to = g * HALF) => {
    const [r, f] = p.returns;
    const s = (v: number) => s0 + g * v;
    if (!composite) return bar("panel", 0, t, s0, to);
    poly("panel", f ? [[0, s0], [r, s0], [r, s(f)], [r - t, s(f)], [r - t, s(t)], [t, s(t)], [t, to], [0, to]] : [[0, s0], [r, s0], [r, s(t)], [t, s(t)], [t, to], [0, to]]);
  };
  /** The clip of that panel, with its foot in the joint. The one of the second panel stands beside it, not in this cut. */
  const clip = (s0: number, g: 1 | -1, hidden = false) => {
    const [r, f] = p.returns;
    const s = (v: number) => s0 + g * v;
    const foot = s(-(j - 2));
    if (hidden) return line("hidden", [[r + CLIP / 2, s(f ? f - 2 : t + CLIP)], [r + CLIP / 2, foot]]);
    if (f) {
      bar("metal", r, r + CLIP, foot, s(f - 2));
      bar("fastener", r - t - 2, r + CLIP + 3, s(0.6 * f) - 1.6, s(0.6 * f) + 1.6);
    } else {
      poly("metal", [[t + 3, s(t)], [r, s(t)], [r, foot], [r + CLIP, foot], [r + CLIP, s(t + CLIP)], [t + 3, s(t + CLIP)]]);
      // A rivet through the folded edge.
      const [d, w] = [t + 0.5 * (r - t), 1.6];
      poly("fastener", [[d - w, s(-1.5)], [d + w, s(-1.5)], [d + w, s(t + CLIP + 3)], [d - w, s(t + CLIP + 3)]]);
    }
  };
  /** Screw, shim and what closes the joint, around the middle of the joint. */
  const closeJoint = (mid: number, open = false) => {
    bar("thin", back + CLIP, front, mid - j / 2 + 2, mid + j / 2 - 2);
    screw(back, front + GIRT + 12, mid, 2.5, Math.min(9, j - 3));
    if (open) return;
    const room = back - 2.5;
    if (p.fill === "strip") bar("strip", room - t, room, mid - j / 2 + 0.75, mid + j / 2 - 0.75);
    else {
      const seal = Math.min(6, room / 3);
      const r = Math.min(j / 2, (room - seal - 1) / 2);
      bar("sealant", 0.8, 0.8 + seal, mid - j / 2, mid + j / 2);
      round("rod", 0.8 + seal + r, mid, r);
    }
  };

  // ---- the wall behind
  /** From s0 to s1; `wrap`: the membrane turns into an opening at that end. */
  const behind = (s0: number, s1: number, o: { from?: number; to?: number; wrap?: number; membrane?: [number, number] } = {}) => {
    const [a, b] = [o.from ?? s0, o.to ?? s1];
    if (p.insulation) bar("insulation", front + (composite ? GIRT : 0), wall, a, b);
    bar("sheathing", wall, frame, s0, s1);
    const [m0, m1] = o.membrane ?? [s0, s1];
    line("membrane", [...(o.wrap === m0 ? ([[end, m0]] as [number, number][]) : []), [wall, m0], [wall, m1], ...(o.wrap === m1 ? ([[end, m1]] as [number, number][]) : [])]);
  };
  /** Studs: seen from the side in an upright cut, cut through in a level one. */
  const stud = (s: number, g: 1 | -1 = 1) => {
    if (p.framing === "wood") bar("wood", frame, end, s, s + g * 38);
    else poly("metal", [[end, s], [frame, s], [frame, s + g * 41], [frame + 12, s + g * 41], [frame + 12, s + g * 39.5], [frame + 1.5, s + g * 39.5], [frame + 1.5, s + g * 1.5], [end, s + g * 1.5]]);
  };
  const framingBehind = (s0: number, s1: number) => bar(p.framing === "wood" ? "wood" : "seen", frame, end, s0, s1);
  /** Bent sheet between the clips and the wall. Z: its flanges point apart. Otherwise it closes the edge at s, pointing in direction g. */
  const girt = (s: number, g: 1 | -1, z = false) => {
    const e = (v: number) => s + g * v;
    if (z) poly("metal", [[front, e(0)], [front, e(FLANGE)], [front + GIRT, e(FLANGE)], [front + GIRT, e(GIRT)], [wall, e(GIRT)], [wall, e(-FLANGE)], [wall - GIRT, e(-FLANGE)], [wall - GIRT, e(0)]]);
    else poly("metal", [[front, e(0)], [front, e(FLANGE)], [front + GIRT, e(FLANGE)], [front + GIRT, e(GIRT)], [wall - GIRT, e(GIRT)], [wall - GIRT, e(FLANGE)], [wall, e(FLANGE)], [wall, e(0)]]);
    screw(wall - GIRT, frame + 22, z ? e(-0.6 * FLANGE) : e(0.6 * FLANGE));
  };
  /** In a level cut the girt runs along the wall. */
  const girtAlong = (s0: number, s1: number) => {
    bar("metal", front, front + GIRT, s0, s1);
    bar("metal", wall - GIRT, wall, s0, s1);
  };
  /** Phenolic: the upright rail behind the boards, in an upright cut. */
  const railUp = (s0: number, s1: number, bracket: number) => {
    const web = Math.min(front + Math.max(12, 0.3 * (wall - front)), wall - 4);
    bar("seen", t + GIRT, web, s0, s1);
    bar("metal", t, t + GIRT, s0, s1);
    bar("seen", (t + web) / 2, wall - 3, bracket - 25, bracket + 25);
    bar("metal", wall - 3, wall, bracket - 25, bracket + 45);
    for (const v of [-12, 12]) round("fastener", ((t + web) / 2 + web) / 2, bracket + v, 2.5);
    screw(wall - 3, frame + 25, bracket + 35);
  };
  /** The same rail in a level cut: flange from s0 to s1, web at s, bracket on side g of the web. */
  const railAlong = (s0: number, s1: number, s: number, g: 1 | -1, off = 32, long = 50) => {
    const web = Math.min(front + Math.max(12, 0.3 * (wall - front)), wall - 4);
    bar("metal", t, t + GIRT, s0, s1);
    bar("metal", t + GIRT, web, s, s + g * GIRT);
    const b = s + g * GIRT;
    poly("metal", [[(t + web) / 2, b], [(t + web) / 2, b + g * 3], [wall - 3, b + g * 3], [wall - 3, b + g * long], [wall, b + g * long], [wall, b]]);
    screw(wall - 3, frame + 25, b + g * off);
  };
  const rivet = (s: number) => {
    poly("fastener", [[0, s - 8], [-2, s - 5], [-2, s + 5], [0, s + 8]]);
    bar("fastener", 0, t + GIRT + 5, s - 2.4, s + 2.4);
  };
  /** Where a view goes on. */
  const ends = (sides: number[], d0 = -8, d1 = end) => {
    for (const s of sides) {
      const m = (d0 + d1) / 2;
      const g = Math.sign(s);
      line("thin", [[d0, s], [m - 6, s], [m - 2, s + g * 6], [m + 2, s - g * 6], [m + 6, s], [d1, s]]);
    }
  };
  /** Bent sheet metal drawn as one heavy line. */
  const sheet = (list: [number, number][]) => line("flashing", list);
  const windowFrame = (g: 1 | -1) => {
    // Its near side at g * SPACE, going on in direction g.
    const s = (v: number) => g * (SPACE + v);
    bar("frame", front, front + FRAME, s(0), s(45));
    const mid = front + FRAME * 0.4;
    for (const d of [mid - 12, mid + 8]) bar("glass", d, d + 5, s(38), s(80));
    ends([g * (SPACE + 80)], mid - 20, mid + 22);
  };

  /** A door in its frame, in place of a window. */
  const doorFrame = (g: 1 | -1) => {
    const s = (v: number) => g * (SPACE + v);
    poly("frame", [[front, s(0)], [front + FRAME + 12, s(0)], [front + FRAME + 12, s(50)], [front + 58, s(50)], [front + 58, s(34)], [front, s(34)]]);
    bar("seen", front + 8, front + 53, s(38), s(84));
    ends([g * (SPACE + 84)], front, front + 61);
  };

  // Words used in several details.
  const W = {
    panel: composite ? `COMPOSITE PANEL, ${thick}, EDGES FOLDED BACK ${p.returns.map(text).join(", THEN ")}` : `PHENOLIC BOARD, ${thick}`,
    clip: "ALUMINUM CLIP RIVETED TO THE PANEL",
    screw: composite ? "STAINLESS SCREW THROUGH THE CLIP INTO THE GIRT, SHIM AS NEEDED" : "",
    girt: "GIRT SCREWED TO THE FRAMING",
    insulation: `INSULATION, ${text(p.insulation)}`,
    membrane: "AIR AND WATER BARRIER, CONTINUOUS",
    sheathing: `SHEATHING, ${text(p.sheathing)}`,
    framing: p.framing === "wood" ? "WOOD FRAMING" : "STEEL STUD FRAMING",
    rail: "UPRIGHT ALUMINUM RAIL",
    bracket: "BRACKET SCREWED TO THE FRAMING",
    rivet: `RIVET IN PANEL COLOR, ${text(RIVET_IN)} FROM THE EDGE. ONE FIXED HOLE PER BOARD, THE OTHERS LARGER SO IT CAN MOVE`,
    fill: p.fill === "strip" ? `${joint} JOINT WITH A FILLER STRIP IN PANEL COLOR. NOT SEALED, SO IT DRAINS` : `${joint} JOINT, SEALANT ON BACKER ROD`,
    door: `DOOR AND FRAME, BY OTHERS. PANELS STOP ${text(j)} FROM THE OPENING`,
    window: `WINDOW, BY OTHERS. PANELS STOP ${text(j)} FROM THE OPENING`,
  };
  const wallNotes = (s: number, o: { insulation?: number; framing?: number } = {}) => {
    if (p.insulation) note(front + (composite ? 0.5 : 0.8) * (wall - front), o.insulation ?? s, W.insulation);
    note(wall, s - 8, W.membrane);
    note((wall + frame) / 2, s - 16, W.sheathing);
    note(frame + (plan ? 1 : 0.5 * DEEP), o.framing ?? s - 24, W.framing, true);
    for (const n of notes.slice(p.insulation ? -4 : -3)) n.inside = true;
  };

  const H = HALF;
  if (kind === "joint-across" || kind === "joint-up") {
    behind(-H, H);
    // The bracket of a rail is screwed to a stud; a girt crosses them.
    if (plan) stud(composite ? -21 : 14);
    else framingBehind(-H, H);
    if (composite) {
      if (plan) girtAlong(-H, H);
      else girt(-FLANGE / 2, 1, true);
      edge(j / 2, 1);
      edge(-j / 2, -1);
      clip(-j / 2, -1);
      clip(j / 2, 1, true);
      closeJoint(0);
      note(back + CLIP / 2, -j / 2 - (p.returns[1] ? 8 : 0), `${W.clip}. CLIPS OF THE TWO PANELS STAND SIDE BY SIDE`, true);
      note(front + 6, 0, W.screw, true);
      note(p.fill === "strip" ? back - 2.5 - t / 2 : 3, 0, W.fill);
      note(plan ? front + 1 : (front + wall) / 2, plan ? 45 : -FLANGE / 2 + 1, plan ? "GIRT ACROSS THE STUDS" : W.girt, true);
      if (!plan && p.fill === "strip") note(back / 2, j / 2 + 1, `WEEP HOLES IN THE BOTTOM EDGE`);
      if (!plan) measure([0, H], [back, H], "top");
    } else {
      if (plan) {
        railAlong(-60, 60, 0, 1);
        for (const g of [1, -1]) rivet(g * (j / 2 + RIVET_IN));
        measure([0, j / 2], [0, j / 2 + RIVET_IN], "bottom");
        note(t + 1, -52, W.rail, true);
        note(wall - 1.5, 42, W.bracket, true);
        note(-1, -j / 2 - RIVET_IN, W.rivet, true);
      } else {
        railUp(-H, H, -48);
        for (const g of [1, -1]) rivet(g * (j / 2 + RIVET_IN));
        note(t + 1, 24, W.rail, true);
        note(wall - 20, -58, W.bracket, true);
        note(-1, -j / 2 - RIVET_IN, W.rivet, true);
      }
      edge(j / 2, 1);
      edge(-j / 2, -1);
      note(t / 2, 0, `OPEN JOINT, ${joint}`);
      note((t + front) / 2 + 2, plan ? 75 : 78, `AIR SPACE, ${text(p.cavity)}, OPEN AT THE BOTTOM AND TOP`);
      if (!plan) measure([t, H], [front, H], "top");
    }
    // Too narrow on paper for its words: a note says it anyway.
    if (plan && j / p.scale > 7 && joint === text(j)) measure([0, -j / 2], [0, j / 2], "bottom");
    if (p.insulation && !plan) measure([front, H], [wall, H], "top");
    note(t / 2, plan ? -72 : 62, W.panel);
    if (plan) wallNotes(88, { framing: composite ? 8 : 24 });
    else wallNotes(80, { insulation: 88 });
    ends([-H, H]);
  }

  const door = kind === "door-head" || kind === "door-jamb";
  if (kind === "base" || kind === "head" || kind === "door-head") {
    // The panel ends at s0; below it a sheet metal flashing leads water out.
    const head = kind !== "base";
    const s0 = head ? j : 0;
    const web = head ? 4 : -j + 2;
    const under = web - 3;
    const low = head ? 0 : under - 12;
    behind(low, H, { from: composite ? web + GIRT : web, ...(head ? { wrap: 0 } : { membrane: [under + 14, H] as [number, number] }) });
    framingBehind(low, H);
    if (composite) {
      girt(web, 1);
      edge(s0, 1);
      clip(s0, 1);
      closeJoint(s0 - j / 2, true);
      note(back / 2, s0 + 1, "WEEP HOLES IN THE BOTTOM EDGE");
      note(back + CLIP / 2, s0 + (p.returns[1] ? 8 : t), W.clip, true);
      note(front + 6, s0 - j / 2, W.screw, true);
      note((front + wall) / 2, web + 1, W.girt, true);
    } else {
      railUp(s0 + 4, H, s0 + 36);
      edge(s0, 1);
      rivet(s0 + RIVET_IN);
      line("perforated", [[t + GIRT, s0 + 2], [front, s0 + 2]]);
      note(-1, s0 + RIVET_IN, W.rivet, true);
      note(t + 1, s0 + 14, W.rail, true);
      note(wall - 20, s0 + 46, W.bracket, true);
      note((t + front) / 2 + 2, s0 + 2, "PERFORATED CLOSURE: AIR IN, INSECTS OUT");
    }
    // Behind the barrier, so that water running down it lands on the metal.
    const leg = wall + (head ? -1 : 2);
    sheet([[leg, under + 48], [leg, under], [-10, under - 5], [-10, under - 15], [-15, under - 20]]);
    if (head) line("membrane", [[wall - 2.5, under + 40], [wall - 2.5, under + 62]]);
    note(-10, under - 10, head ? "METAL FLASHING WITH A DRIP, ITS TOP EDGE SEALED TO THE BARRIER" : "METAL FLASHING WITH A DRIP, UNDER THE BARRIER");
    if (head) {
      (door ? doorFrame : windowFrame)(-1);
      note(front + 0.7 * FRAME, -SPACE - 22, door ? W.door : W.window);
    } else {
      bar("concrete", wall, end, -75, low);
      note(wall + 30, low - 20, "FOUNDATION OR FLOOR, BY OTHERS. HEIGHT ABOVE THE GROUND BY THE ARCHITECT");
      ends([-75], wall - 8, end + 8);
    }
    note(t / 2, 80, W.panel);
    wallNotes(composite ? 88 : 99, { insulation: 88, framing: 62 });
    if (composite) measure([0, H], [back, H], "top");
    else measure([t, H], [front, H], "top");
    if (p.insulation) measure([front, H], [wall, H], "top");
    ends([H]);
  }

  if (kind === "top" || kind === "sill") {
    const sill = kind === "sill";
    const s0 = sill ? -j : 0;
    const web = sill ? -4 : j - 2;
    const high = sill ? 0 : j + 10;
    behind(-H, high, { to: composite ? web - GIRT : web, ...(sill ? { wrap: 0 } : {}) });
    framingBehind(-H, high);
    if (composite) {
      girt(web, -1);
      edge(s0, -1);
      clip(s0, -1);
      closeJoint(s0 + j / 2, true);
      note(back + CLIP / 2, s0 - (p.returns[1] ? 8 : t), W.clip, true);
      note(front + 6, s0 + j / 2, W.screw, true);
      note((front + wall) / 2, web - 1, W.girt, true);
    } else {
      railUp(-H, s0 - 4, s0 - 58);
      edge(s0, -1);
      rivet(s0 - RIVET_IN);
      note(-1, s0 - RIVET_IN, W.rivet, true);
      note(t + 1, s0 - 14, W.rail, true);
      note(wall - 20, s0 - 66, W.bracket, true);
    }
    if (sill) {
      windowFrame(1);
      sheet([[wall + 25, 7], [wall + 25, 3], [-12, -3], [-12, s0 - 22], [-17, s0 - 27]]);
      note(-12, s0 - 12, "METAL SILL WITH A DRIP, SLOPED OUT, TURNED UP AT THE BACK AND ENDS");
      note(front + 0.7 * FRAME, SPACE + 22, W.window);
    } else {
      const top = high + 38;
      bar("wood", front, end, high, top);
      line("membrane", [[wall, high], [front - 1.5, high], [front - 1.5, top + 1.5], [end, top + 1.5]]);
      sheet([[-9, -14], [-9, top + 9], [front + 20, top + 7.5]]);
      sheet([[-17, -25], [-12, -20], [-12, top + 12], [end, top + 4]]);
      note(front + 45, top - 14, "WOOD BLOCKING", true);
      note(front + 25, top + 1.5, "MEMBRANE OVER THE BLOCKING, LAPPED ONTO THE BARRIER");
      note(-12, 22, "METAL COPING, SLOPED TO THE ROOF, BY OTHERS");
      note(-9, 40, "CONTINUOUS CLEAT", true);
      if (!composite) note((t + front) / 2, 12, "AIR LEAVES BEHIND THE COPING");
    }
    note(t / 2, -84, W.panel);
    wallNotes(composite || !sill ? -68 : -80, { insulation: composite ? -78 : s0 - 20, ...(composite || !sill ? {} : { framing: -60 }) });
    ends([-H]);
  }

  if (kind === "corner") {
    // Wall one runs to the right with its outside below, wall two runs up with its outside at the left.
    const one: At = (d, s) => ({ x: s, y: d });
    const two: At = (d, s) => ({ x: d, y: s });
    const wrap = composite ? p.wrap : undefined;
    // A joint further along the second wall lies outside the picture.
    const shown = !!wrap && wrap <= 220;
    const far = Math.max(H + 40, end + 30, shown ? wrap + j + 60 : 0);
    at = one;
    const ell = (look: Look, a: number, b: number) => poly(look, [[a, a], [a, far], [b, far], [b, b], [far, b], [far, a]]);
    if (p.insulation) ell("insulation", front + (composite ? GIRT : 0), wall);
    ell("sheathing", wall, frame);
    line("membrane", [[wall, far], [wall, wall], [far, wall]]);
    stud(frame);
    at = two;
    stud(frame + 45);
    at = one;
    const start = back + j;
    if (composite) {
      ell("metal", front, front + GIRT);
      ell("metal", wall - GIRT, wall);
      if (wrap) {
        const [r, f] = p.returns;
        const w = (v: number) => wrap - v;
        // The leg on the second wall, with its folded edge, and the face on the first one: one piece.
        const leg: [number, number][] = shown ? (f ? [[0, wrap], [r, wrap], [r, w(f)], [r - t, w(f)], [r - t, w(t)], [t, w(t)]] : [[0, wrap], [r, wrap], [r, w(t)], [t, w(t)]]) : [[0, far], [t, far]];
        at = two;
        poly("panel", [[0, 0], ...leg, [t, t], [far, t], [far, 0]]);
        const c = CLIP;
        const a = Math.max(20, back - 2);
        poly("metal", [[t, t], [t, a], [t + c, a], [t + c, t + c], [a, t + c], [a, t]]);
        note(t + c, a - 6, "ALUMINUM ANGLE INSIDE THE CORNER, HOLDS THE FOLD", true);
        if (shown) {
          clip(wrap, -1);
          edge(wrap + j, 1, far);
          clip(wrap + j, 1, true);
          closeJoint(wrap + j / 2);
          note(p.fill === "strip" ? back - 2.5 - t / 2 : 3, wrap + j / 2, W.fill);
          note(front + 6, wrap + j / 2, W.screw, true);
        }
        note(front + 1, far - 30, "GIRTS MEET AT THE CORNER", true);
      } else {
        edge(0, 1, far);
        at = two;
        edge(start, 1, far);
        clip(start, 1, true);
        // The first panel's clip steps back into the joint, where one screw holds it.
        at = one;
        const c = CLIP;
        poly("metal", [[t + 4, t], [back + 1 + c, t], [back + 1 + c, back], [start - 2, back], [start - 2, back + c], [back + 1, back + c], [back + 1, t + c], [t + 4, t + c]]);
        at = two;
        closeJoint(start - j / 2);
        note(p.fill === "strip" ? back - 2.5 - t / 2 : 3, start - j / 2, W.fill);
        note(back, start - 3, "CLIP AT THE CORNER, RIVETED TO THE FIRST PANEL", true);
        note(front + 1, far - 45, "GIRTS MEET AT THE CORNER", true);
        note(front + 6, start - j / 2, W.screw, true);
      }
    } else {
      railAlong(t, wall + 10, wall + 8, 1);
      edge(0, 1, far);
      rivet(RIVET_IN);
      at = two;
      // Its screw goes into the next stud, clear of the one of the first wall.
      railAlong(t, wall + 10, wall + 8, 1, 60, 72);
      edge(start, 1, far);
      rivet(start + RIVET_IN);
      note(t / 2, start - j / 2, `OPEN JOINT, ${joint}, CLOSED BEHIND BY THE RAIL`);
      note(-1, start + RIVET_IN, W.rivet, true);
      note(t + 1, t + 24, "RAILS JOINED AT THE CORNER", true);
      note(wall - 1.5, wall + 50, W.bracket, true);
    }
    note(t / 2, far - 22, W.panel);
    at = one;
    note(t / 2, 60, wrap ? `ONE PANEL FOLDED AROUND THE CORNER, ${text(wrap)} ON THE SECOND WALL` : "PANEL OF THE FIRST WALL COVERS THE CORNER");
    wallNotes(far - 6, { framing: frame + 30 });
    ends([far]);
    at = two;
    ends([far]);
  }

  if (kind === "inside-corner") {
    // Wall one runs to the left with its outside below, wall two runs down with its outside at the left.
    const one: At = (d, s) => ({ x: -s, y: d });
    const two: At = (d, s) => ({ x: d, y: -s });
    const far = H + 40;
    at = one;
    const ell = (look: Look, a: number, b: number) => poly(look, [[a, far], [a, -a], [-far, -a], [-far, -b], [b, -b], [b, far]]);
    if (p.insulation) ell("insulation", front + (composite ? GIRT : 0), wall);
    ell("sheathing", wall, frame);
    line("membrane", [[wall, far], [wall, -wall], [-far, -wall]]);
    for (const w of [one, two]) {
      at = w;
      stud(20);
    }
    at = one;
    if (composite) {
      ell("metal", front, front + GIRT);
      ell("metal", wall - GIRT, wall);
      for (const w of [one, two]) {
        at = w;
        edge(j, 1, far);
        clip(j, 1);
        bar("thin", back + CLIP, front, 2, j - 2);
        screw(back, front + GIRT + 12, j / 2, 2.5, Math.min(9, j - 3));
      }
      // One bent strip closes the joints of both panels.
      at = one;
      const room = back - 2.5;
      const [a, b] = [room - t, j - 0.75];
      poly("strip", [[a, b], [a, -a], [-b, -a], [-b, -room], [room, -room], [room, b]]);
      if (p.fill === "sealant") {
        bar("sealant", a - 5, a, j - 6, j);
        at = two;
        bar("sealant", a - 5, a, j - 6, j);
        at = one;
      }
      note((a + room) / 2, 0, p.fill === "strip" ? "STRIP IN PANEL COLOR, BENT TO THE CORNER. NOT SEALED, SO IT DRAINS" : "STRIP IN PANEL COLOR, BENT TO THE CORNER, SEALED TO BOTH PANELS");
      note(back + CLIP / 2, j + (p.returns[1] ? 8 : t), W.clip, true);
      note(front + 6, j / 2, W.screw, true);
      note(front + 1, far - 30, "GIRTS MEET AT THE CORNER", true);
    } else {
      for (const w of [one, two]) {
        at = w;
        railAlong(4, 64, 4, 1, 20);
        edge(j, 1, far);
        rivet(j + RIVET_IN);
      }
      at = one;
      poly("strip", [[t, 4], [t, -t], [-4, -t], [-4, -t - GIRT], [t + GIRT, -t - GIRT], [t + GIRT, 4]]);
      note(t + 1, -t / 2, "BENT METAL STRIP CLOSES THE CORNER, DARK SO IT ISN'T SEEN");
      note(t / 2, 0, `OPEN JOINT, ${text(j)}, AT BOTH WALLS`);
      note(-1, j + RIVET_IN, W.rivet, true);
      note(t + 1, 58, W.rail, true);
      note(wall - 1.5, 46, W.bracket, true);
    }
    note(t / 2, far - 14, W.panel);
    if (j / p.scale > 7) measure([0, 0], [0, j], "bottom");
    ends([far]);
    at = two;
    wallNotes(far - 10, { framing: 45 });
    ends([far]);
  }

  if (kind === "jamb" || kind === "door-jamb") {
    // The opening is at the left, the wall at the right.
    behind(0, H, { from: composite ? 4 + GIRT : 4, wrap: 0 });
    stud(1.5);
    if (composite) {
      girt(4, 1);
      edge(j, 1);
      clip(j, 1);
      closeJoint(j / 2, true);
      note(back + CLIP / 2, j + (p.returns[1] ? 8 : t), W.clip, true);
      note(front + 6, j / 2, W.screw, true);
      note((front + wall) / 2, 5, "GIRT CLOSES THE EDGE OF THE OPENING", true);
    } else {
      railAlong(4, 64, 4, 1, 20);
      edge(j, 1);
      rivet(j + RIVET_IN);
      note(-1, j + RIVET_IN, W.rivet, true);
      note(t + 1, 26, "RAIL CLOSES THE EDGE OF THE OPENING", true);
      note(wall - 1.5, 46, W.bracket, true);
      measure([0, j], [0, j + RIVET_IN], "bottom");
      // From the rail to the wall, beside the insulation.
      bar("metal", t + GIRT, wall, 2, 4);
    }
    const seal = composite ? 4 : 2;
    bar("sealant", front + 3, front + 9, -SPACE, seal);
    round("rod", front + 9 + (SPACE + seal) / 2, (seal - SPACE) / 2, (SPACE + seal) / 2);
    (door ? doorFrame : windowFrame)(-1);
    note(front + 0.7 * FRAME, -SPACE - 22, door ? W.door : W.window);
    note(front + 5, (seal - SPACE) / 2, "SEALANT ON BACKER ROD");
    if (j / p.scale > 7) measure([0, 0], [0, j], "bottom");
    note(t / 2, 74, W.panel);
    wallNotes(88, { framing: 30 });
    ends([H]);
  }

  if (kind === "transition") {
    // Composite panels at the left, phenolic boards at the right, with their faces in one plane.
    const thickness = 10;
    behind(-H, H);
    stud(-21);
    girtAlong(-H, j / 2 + 2);
    edge(-j / 2, -1);
    clip(-j / 2, -1);
    screw(back, front + GIRT + 12, -2, 2.5, Math.min(9, j - 3));
    bar("thin", back + CLIP, front, -j / 2 + 2, j / 2 - 4);
    bar("panel", 0, thickness, j / 2, H);
    // The rail reaches back to its bracket; its flange stands behind the board.
    const web = Math.min(front + Math.max(12, 0.3 * (wall - front)), wall - 4);
    const [s, b] = [j / 2 + 30, j / 2 + 30 + GIRT];
    bar("metal", thickness, thickness + GIRT, j / 2 + 8, j / 2 + 68);
    bar("metal", thickness + GIRT, web, s, b);
    poly("metal", [[(thickness + web) / 2, b], [(thickness + web) / 2, b + 3], [wall - 3, b + 3], [wall - 3, b + 50], [wall, b + 50], [wall, b]]);
    screw(wall - 3, frame + 25, b + 32);
    poly("fastener", [[0, j / 2 + RIVET_IN - 8], [-2, j / 2 + RIVET_IN - 5], [-2, j / 2 + RIVET_IN + 5], [0, j / 2 + RIVET_IN + 8]]);
    bar("fastener", 0, thickness + GIRT + 5, j / 2 + RIVET_IN - 2.4, j / 2 + RIVET_IN + 2.4);
    // A bent strip keeps the air behind the boards out of the composite wall.
    poly("flashing", [[thickness + GIRT + 1, j / 2 + 26], [thickness + GIRT + 1, j / 2 + 4], [wall, j / 2 + 4], [wall, j / 2 + 5.5], [thickness + GIRT + 2.5, j / 2 + 5.5], [thickness + GIRT + 2.5, j / 2 + 26]]);
    note(t / 2, -72, W.panel);
    note(back + CLIP / 2, -j / 2 - (p.returns[1] ? 8 : 0), W.clip, true);
    note(front + 1, -52, "GIRT ACROSS THE STUDS, STOPS AT THE CHANGE OF PANELS", true);
    note(t / 2, 0, `OPEN JOINT, ${text(j)}. THE FACES OF BOTH PANELS LINE UP`);
    note(-1, j / 2 + RIVET_IN, `RIVET IN PANEL COLOR, ${text(RIVET_IN)} FROM THE EDGE`, true);
    note((front + wall) / 2, j / 2 + 4.8, "BENT METAL STRIP, DARK, CLOSES THE AIR SPACE BESIDE THE COMPOSITE PANELS");
    note(thickness / 2, 84, `PHENOLIC BOARD, ${thickness} MM, AIR SPACE BEHIND IT`);
    note(thickness + 1, j / 2 + 62, "UPRIGHT ALUMINUM RAIL, SET SO THAT THE FACES LINE UP", true);
    note(wall - 1.5, b + 46, W.bracket, true);
    wallNotes(92, { framing: -8 });
    ends([-H, H]);
  }

  const all = pieces.flatMap((q) => (q.r ? [{ x: q.pts[0].x - q.r, y: q.pts[0].y - q.r }, { x: q.pts[0].x + q.r, y: q.pts[0].y + q.r }] : q.pts));
  return { kind, pieces, notes, dims, box: { x0: Math.min(...all.map((q) => q.x)), y0: Math.min(...all.map((q) => q.y)), x1: Math.max(...all.map((q) => q.x)), y1: Math.max(...all.map((q) => q.y)) } };
}

/** The notes under a set of details. The last one is a warning. */
export function detailNotes(p: PanelDetails): string[] {
  return [
    "THESE DETAILS SHOW THE GENERAL ARRANGEMENT. USE THE CLIPS, RAILS AND TRIMS OF THE CHOSEN PANEL SYSTEM, AS ITS MAKER'S GUIDE SHOWS THEM.",
    "* THE PROJECT ENGINEER DECIDES THE SIZE, SPACING AND STRENGTH OF EVERYTHING MARKED WITH A STAR, FOR THE WIND AND THE WEIGHT AT THIS BUILDING.",
    "THE AIR AND WATER BARRIER KEEPS THE WALL DRY, NOT THE PANELS. SEAL IT AT EVERY SCREW, BRACKET AND OPENING, AS ITS MAKER ASKS.",
    p.system === "composite" ? "LEAVE ROOM FOR THE PANELS TO GROW IN THE HEAT: SLOTTED HOLES IN THE CLIPS, EXCEPT WHERE A PANEL IS FIXED." : "LEAVE ROOM FOR THE BOARDS TO MOVE. NO BOARD CROSSES A JOINT BETWEEN TWO RAILS.",
    "KEEP DIFFERENT METALS APART, AND KEEP DRAINS AND AIR OPENINGS CLEAR.",
    "NOT FOR CONSTRUCTION UNTIL THE PANEL MAKER AND THE PROJECT ENGINEER HAVE CHECKED THESE DETAILS.",
  ];
}
