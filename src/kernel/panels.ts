// Panel layouts: a wall face seen flat, divided into panels with joints between them. This file works out
// where every panel goes and what size it is; state/panels.ts draws it. The sizes are used to make real
// panels, so nothing is rounded without saying so. Everything is in mm from the lower left corner of the wall.
import { materialById } from "./materials";
import { textWidth } from "./textMetrics";
import { flatPattern } from "./flatPattern";
import { type Box, anglesOf, boxOn, cutCell, inset, isLevel, isSlanted, isUpright, readOutline, ringArea, shapeWords } from "./panelShape";
import { sheetOrder } from "./panelOrder";
import type { TableSpec, UnitSystem } from "./types";
import { MM_PER, formatLength } from "./units";
import type { Vec2 } from "./vec";

/** Where the full panels start, and where the cut ones end up. */
export const ACROSS = ["left", "center", "right", "even"] as const;
export const UP = ["bottom", "center", "top", "even"] as const;
export const MAX_PANELS = 2000;
export const MAX_OPENINGS = 200;

/**
 * What the panels are made of, as far as sizes go. The numbers come from the makers' published guides and are only
 * where a layout starts: every one is a setting. Composite: 1" folded edges and joints of 5/8" for routed and folded
 * panels, 1.55 lb/sq ft (Reynobond fabrication guidelines); 0.08" taken off for each fold (Carter EVO flat patterns);
 * sheets of 62" x 196". Phenolic: joints of 8 mm, sheets of 1300 x 4100 mm that lose about 10 mm to trimming (FunderMax).
 */
export const SYSTEMS = {
  composite: { joint: 0.625 * MM_PER.in, returns: [MM_PER.in], fold: 0.08 * MM_PER.in, sheet: [62 * MM_PER.in, 196 * MM_PER.in], trim: 0.25 * MM_PER.in, weight: 7.57 },
  phenolic: { joint: 8, sheet: [1300, 4100], trim: 5, weight: 13.5 },
  plain: { joint: 0.5 * MM_PER.in },
} as const;
export type PanelSystem = keyof typeof SYSTEMS;
export const SYSTEM_IDS = Object.keys(SYSTEMS) as PanelSystem[];
const SYSTEM_FIELDS = ["joint", "returns", "fold", "sheet", "trim", "weight"] as const;

/** The settings that come with a kind of panel; null where it has none. */
export function systemSettings(system: PanelSystem, units: UnitSystem): Record<string, unknown> {
  // The same guide gives 16 and 25 mm for 5/8" and 1".
  const round = system === "composite" && !isImperial(units) ? { joint: 16, returns: [25] } : {};
  return { system, ...Object.fromEntries(SYSTEM_FIELDS.map((k) => [k, (SYSTEMS[system] as Record<string, unknown>)[k] ?? null])), ...round };
}

/** What a layout covers: a wall, or the underside of an overhang. */
export const FACES = ["wall", "soffit"] as const;

/**
 * How a new layout starts: joints in line with the sides of windows and doors, equal panels and so no slivers, and a
 * number of its own for every panel, as shop drawings have it. Own columns, rows or places need the older ways.
 */
export function newLayoutSettings(a: { columns?: unknown; rows?: unknown; panelWidth?: unknown; panelHeight?: unknown; face?: unknown }, units: UnitSystem, system: PanelSystem = "composite"): Record<string, unknown> {
  const own = (v: unknown) => Array.isArray(v) && v.length > 0;
  const { panelWidth: w, panelHeight: h } = a;
  const usual = systemSettings(system, units);
  return {
    ...Object.fromEntries(Object.entries(usual).filter(([, v]) => v !== null)),
    // A soffit runs into a wall or a fascia at every side, and needs a joint there too (Fundermax: 8 mm "at other conditions").
    ...(a.face === "soffit" ? { edge: usual.joint } : {}),
    around: own(a.columns) || own(a.rows) ? "notch" : "joints",
    across: own(a.columns) ? "left" : "even",
    up: own(a.rows) ? "bottom" : "even",
    numbers: "each",
    ...(system === "plain" ? {} : { direction: typeof w === "number" && typeof h === "number" && w > h ? "across" : "up" }),
  };
}

export interface PanelOpening {
  /** Lower left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  name?: string;
  /** For the close-up details. Missing: a door when it starts at the bottom of the wall. */
  kind?: "window" | "door";
}
export const isDoor = (o: PanelOpening) => (o.kind ? o.kind === "door" : o.y <= 1);

/**
 * What happens at an end of the wall. Missing: the wall just ends there. The width of the wall runs to the outside
 * face of the panels around an outside corner, and to the face of the other wall's panels at an inside one.
 * wraps: the last panels go on around an outside corner for `size`, in one piece. covered: the next wall's panels do,
 * and take the first `size` of this wall. inside: an inside corner; both walls stop a joint short of it. meets: no
 * corner: panels of another kind go on in the same plane, and these stop a joint short of them.
 */
export type PanelCorner = { kind: "wraps" | "covered"; size: number } | { kind: "inside" } | { kind: "meets" };
export const CORNER_KINDS = ["wraps", "covered", "inside", "meets"] as const;
export type End = "left" | "right";
export const ENDS: readonly End[] = ["left", "right"];

/** A gridline of the building that crosses the wall. */
export interface PanelGrid {
  name: string;
  /** From the left end of the wall. */
  x: number;
}
/** A floor of the building. */
export interface PanelLevel {
  name: string;
  /** From the bottom of the wall. */
  y: number;
}

/** Where the wall is cut from top to bottom for a section. */
export interface PanelCut {
  name: string;
  /** From the left end of the wall. */
  x: number;
  /** Number of the sheet with the section. */
  sheet?: string;
}

export interface PanelLayout {
  /** Of the wall, or of the rectangle around it when it has an outline. */
  width: number;
  height: number;
  /** A wall that isn't a rectangle: its corners, counter-clockwise from the lowest one. See kernel/panelShape. */
  outline?: Vec2[];
  /**
   * soffit: the underside of an overhang, drawn as a reflected ceiling plan: as in a mirror on the floor, so that it lies
   * the way the floor plan does. From below, left and right change places; flat patterns are turned over for that.
   */
  face?: "soffit";
  /** Degrees a wall leans, outwards at the top when positive, or a soffit slopes. All sizes are along the face, except the heights of floors. */
  tilt?: number;
  /** A full panel: its face, without the joint. With "even" it is the largest one allowed. */
  panelWidth: number;
  panelHeight: number;
  /** Space between two panels. */
  joint: number;
  /** Space between the panels and the edge of the wall. Missing: 0. */
  edge?: number;
  /** Space between the panels and an opening. Missing: the joint. */
  gap?: number;
  across: (typeof ACROSS)[number];
  up: (typeof UP)[number];
  /** Widths of the first columns, from the left; full panels follow. */
  columns?: number[];
  /** Heights of the first rows, from the bottom. */
  rows?: number[];
  /** notch: panels are cut around openings. joints: joints run along the sides of openings, so panels stay rectangles. */
  around: "notch" | "joints";
  openings: PanelOpening[];
  /** same: panels of one size and shape share a number. each: every panel has its own. */
  numbers: "same" | "each";
  prefix?: string;
  /** First number. Missing: 1. */
  start?: number;
  /** Write the size under the number. */
  sizes?: true;
  /** Leave the dimensions out. */
  dims?: false;
  color?: string;
  material?: string;
  /** Height of the numbers in paper mm. */
  textHeight?: number;
  /** Name of the wall, for the title under the drawing. */
  name?: string;
  /** Finish and colour, in words. */
  finish?: string;
  system?: PanelSystem;
  /** Depth of the edges folded back, from the face outwards: one fold, or two. Measured on the outside. Missing: flat panels. */
  returns?: number[];
  /** What the flat sheet is shorter for each fold than the outside sizes added up. Found with a test bend. */
  fold?: number;
  /** Width and length of the sheets the panels are cut from. */
  sheet?: [number, number];
  /** Lost along every edge of the sheet. */
  trim?: number;
  /** Which way the finish runs. It runs along the length of a sheet. Missing: it doesn't matter. */
  direction?: "up" | "across";
  /** kg per m² of sheet. */
  weight?: number;
  /** Leave out the title and the notes. */
  notes?: false;
  /** The sizes were measured on the building. Until then the drawing says not to make anything. */
  verified?: true;
  /** Letters of the close-up details, A to M without I, shown in circles where they are cut. See kernel/panelDetails. */
  marks?: string;
  /** Number of the sheet with those details, written under the letters. */
  detailSheet?: string;
  /** From left to right. They may lie a little beside the wall. */
  grids?: PanelGrid[];
  /** From the bottom up. */
  levels?: PanelLevel[];
  /** Height of the bottom of the wall in the building's own levels. Missing: levels count from the bottom of the wall. */
  elevation?: number;
  corners?: { left?: PanelCorner; right?: PanelCorner };
  /** Sections through the wall, shown as cut lines. See kernel/wallSection. */
  cuts?: PanelCut[];
}

export const PANEL_FIELDS = ["detailSheet", "width", "height", "outline", "face", "tilt", "panelWidth", "panelHeight", "joint", "edge", "gap", "across", "up", "columns", "rows", "around", "openings", "numbers", "prefix", "start", "sizes", "dims", "color", "material", "textHeight", "name", "finish", "system", "returns", "fold", "sheet", "trim", "direction", "weight", "notes", "verified", "marks", "grids", "levels", "elevation", "corners", "cuts"] as const;

const EPS = 1e-6;
const fail = (message: string): never => {
  throw new Error(message);
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const plain = (v: unknown, name: string): number => (typeof v === "number" ? v : fail(`"${name}" must be a length.`));

/** Checks a layout from outside. Throws with what is wrong. `len` reads a length that may be text. */
export function readPanels(raw: unknown, len: (v: unknown, name: string) => number = plain): PanelLayout {
  if (!isObj(raw)) return fail("A panel layout must be an object.");
  const size = (k: string, v: unknown = raw[k], zero = false): number => {
    if (v === undefined || v === null) return fail(`"${k}" is missing.`);
    const n = len(v, k);
    return Number.isFinite(n) && (zero ? n >= 0 : n > 0) && n <= 1e7 ? n : fail(`"${k}" must be ${zero ? "zero or more" : "greater than zero"}.`);
  };
  const maybe = (k: string) => (raw[k] === undefined ? {} : { [k]: size(k, raw[k], true) });
  const pick = <T extends string>(k: string, from: readonly T[], or: T): T => (raw[k] === undefined ? or : from.includes(raw[k] as T) ? (raw[k] as T) : fail(`"${k}" must be ${from.join(", ")}.`));
  const list = (k: string) => {
    const v = raw[k];
    if (v === undefined || (Array.isArray(v) && !v.length)) return {};
    return Array.isArray(v) && v.length <= MAX_PANELS ? { [k]: v.map((x, i) => size(`${k}[${i}]`, x)) } : fail(`"${k}" must be a list of sizes.`);
  };
  let shape: { width: number; height: number; outline: Vec2[] | null } | null = null;
  if (raw.outline !== undefined && raw.outline !== null) {
    if (!Array.isArray(raw.outline)) return fail('"outline" must be a list of corners [x, y].');
    shape = readOutline(raw.outline.map((v, i) => {
      const [x, y] = Array.isArray(v) && v.length === 2 ? v : isObj(v) ? [v.x, v.y] : [undefined, undefined];
      return { x: size(`outline[${i}].x`, x, true), y: size(`outline[${i}].y`, y, true) };
    }));
  }
  const p = {
    width: shape ? shape.width : size("width"),
    height: shape ? shape.height : size("height"),
    ...(shape?.outline ? { outline: shape.outline } : {}),
    panelWidth: size("panelWidth"),
    panelHeight: size("panelHeight"),
    joint: size("joint", raw.joint, true),
    ...maybe("edge"),
    ...maybe("gap"),
    across: pick("across", ACROSS, "left"),
    up: pick("up", UP, "bottom"),
    ...list("columns"),
    ...list("rows"),
    around: pick("around", ["notch", "joints"] as const, "notch"),
    numbers: pick("numbers", ["same", "each"] as const, "same"),
    openings: [],
  } as PanelLayout;
  if (pick("face", FACES, "wall") === "soffit") p.face = "soffit";
  if (raw.tilt !== undefined && raw.tilt !== null && raw.tilt !== 0) {
    const v = raw.tilt;
    const [least, most] = p.face ? [0, 60] : [-60, 60];
    p.tilt = typeof v === "number" && v >= least && v <= most ? v : fail(`"tilt" must be from ${least} to ${most} degrees.`);
  }
  const edge = p.edge ?? 0;
  if (2 * edge >= Math.min(p.width, p.height)) fail('"edge" leaves no room for panels.');
  if (p.outline) inset(p.outline, edge);
  if (p.joint >= Math.min(p.panelWidth, p.panelHeight)) fail('"joint" must be smaller than a panel.');
  for (const [k, room, fit] of [["columns", p.width - 2 * edge, p.across], ["rows", p.height - 2 * edge, p.up]] as const) {
    const l = p[k];
    if (!l) continue;
    if (fit !== (k === "columns" ? "left" : "bottom")) fail(`"${k}" goes with ${k === "columns" ? "across: left" : "up: bottom"} only.`);
    if (p.around === "joints") fail(`"${k}" can't be used with around: joints, which places the joints by the openings.`);
    const sum = l.reduce((a, b) => a + b, 0) + (l.length - 1) * p.joint;
    if (sum > room + EPS) fail(`"${k}" add up to ${+sum.toFixed(2)} mm with their joints, but there is only ${+room.toFixed(2)} mm.`);
  }
  if (raw.openings !== undefined) {
    if (!Array.isArray(raw.openings) || raw.openings.length > MAX_OPENINGS) return fail(`"openings" must be a list of at most ${MAX_OPENINGS}.`);
    p.openings = raw.openings.map((o, i) => {
      if (!isObj(o)) return fail(`openings[${i}] must be {x, y, width, height, name}.`);
      const odd = Object.keys(o).find((k) => !["x", "y", "width", "height", "name", "kind"].includes(k));
      if (odd) return fail(`openings[${i}] has no "${odd}". It takes x, y, width, height, name and kind.`);
      const at = (k: string, zero: boolean) => size(`openings[${i}].${k}`, o[k], zero);
      if (o.name !== undefined && typeof o.name !== "string") return fail(`openings[${i}].name must be text.`);
      if (o.kind !== undefined && o.kind !== "window" && o.kind !== "door") return fail(`openings[${i}].kind must be window or door.`);
      const r: PanelOpening = { x: at("x", true), y: at("y", true), width: at("width", false), height: at("height", false), ...(typeof o.name === "string" && o.name.trim() ? { name: o.name.trim() } : {}), ...(p.face ? { kind: "window" } : o.kind ? { kind: o.kind as "window" } : {}) };
      if (r.x + r.width > p.width + EPS || r.y + r.height > p.height + EPS) return fail(`${r.name ?? `openings[${i}]`} sticks out of the ${p.face ?? "wall"}.`);
      if (p.outline && boxOn(p.outline, { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height }) !== "in") return fail(`${r.name ?? `openings[${i}]`} sticks out of the ${p.face ?? "wall"}, which isn't a rectangle.`);
      return r;
    });
    p.openings.forEach((a, i) =>
      p.openings.slice(0, i).forEach((b, j) => {
        if (a.x < b.x + b.width - EPS && b.x < a.x + a.width - EPS && a.y < b.y + b.height - EPS && b.y < a.y + a.height - EPS) fail(`${b.name ?? `openings[${j}]`} and ${a.name ?? `openings[${i}]`} overlap.`);
      }),
    );
  }
  if (raw.prefix !== undefined) {
    if (typeof raw.prefix !== "string" || raw.prefix.length > 20) fail('"prefix" must be a short text.');
    if (raw.prefix) p.prefix = raw.prefix as string;
  }
  if (raw.start !== undefined) p.start = Number.isInteger(raw.start) && (raw.start as number) >= 0 && (raw.start as number) < 1e6 ? (raw.start as number) : fail('"start" must be a whole number.');
  for (const k of ["sizes", "dims"]) if (raw[k] !== undefined && typeof raw[k] !== "boolean") fail(`"${k}" must be true or false.`);
  if (raw.sizes === true) p.sizes = true;
  if (raw.dims === false) p.dims = false;
  if (raw.color !== undefined) p.color = typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : fail('"color" must be #rrggbb.');
  if (raw.material !== undefined) p.material = materialById(raw.material)?.id ?? fail(`There is no material "${String(raw.material)}".`);
  if (raw.textHeight !== undefined) {
    const h = raw.textHeight;
    p.textHeight = typeof h === "number" && h > 0 && h <= 100 ? h : fail('"textHeight" must be greater than zero (paper mm).');
  }
  for (const k of ["name", "finish"] as const) {
    const v = raw[k];
    if (v !== undefined && (typeof v !== "string" || v.length > 200)) fail(`"${k}" must be a short text.`);
    if (typeof v === "string" && v.trim()) p[k] = v.trim();
  }
  if (raw.system !== undefined) p.system = pick("system", SYSTEM_IDS, "plain");
  if (raw.direction !== undefined) p.direction = pick("direction", ["up", "across"] as const, "up");
  if (raw.returns !== undefined && !(Array.isArray(raw.returns) && !raw.returns.length)) p.returns = Array.isArray(raw.returns) && raw.returns.length <= 2 ? raw.returns.map((v, i) => size(`returns[${i}]`, v)) : fail('"returns" must be a list of one or two depths.');
  Object.assign(p, maybe("fold"), maybe("trim"));
  if (p.returns?.some((r) => r <= (p.fold ?? 0))) fail('"returns" must be deeper than what a fold takes off.');
  if (raw.sheet !== undefined) {
    const v = raw.sheet;
    if (!Array.isArray(v) || v.length !== 2) return fail('"sheet" must be [width, length].');
    const [a, b] = v.map((x, i) => size(`sheet[${i}]`, x));
    p.sheet = [Math.min(a, b), Math.max(a, b)];
    if (2 * (p.trim ?? 0) >= p.sheet[0]) fail('"trim" leaves nothing of the sheet.');
  }
  if (raw.weight !== undefined) p.weight = typeof raw.weight === "number" && raw.weight > 0 && raw.weight < 1000 ? raw.weight : fail('"weight" must be greater than zero (kg per m²).');
  for (const k of ["notes", "verified"]) if (raw[k] !== undefined && typeof raw[k] !== "boolean") fail(`"${k}" must be true or false.`);
  if (raw.notes === false) p.notes = false;
  if (raw.verified === true) p.verified = true;
  if (raw.marks !== undefined && raw.marks !== "") p.marks = typeof raw.marks === "string" && /^[A-HJ-M]{1,12}$/.test(raw.marks) ? raw.marks : fail('"marks" must be letters from A to M, without I.');
  if (raw.detailSheet !== undefined && raw.detailSheet !== "") p.detailSheet = typeof raw.detailSheet === "string" && raw.detailSheet.length <= 12 ? raw.detailSheet : fail('"detailSheet" must be a sheet number.');
  const lines = (k: "grids" | "levels", at: "x" | "y", total: number, longest: number) => {
    const v = raw[k];
    if (v === undefined || (Array.isArray(v) && !v.length)) return [];
    if (!Array.isArray(v) || v.length > 200) return fail(`"${k}" must be a list of at most 200 {name, ${at}}.`);
    const out = v.map((g, i) => {
      if (!isObj(g) || Object.keys(g).some((n) => n !== "name" && n !== at)) return fail(`${k}[${i}] must be {name, ${at}}.`);
      const name = typeof g.name === "number" ? String(g.name) : g.name;
      if (typeof name !== "string" || !name.trim() || name.trim().length > longest) return fail(`${k}[${i}].name must be a text of at most ${longest} letters.`);
      const n = len(g[at], `${k}[${i}].${at}`);
      if (!Number.isFinite(n) || n < -0.5 * total || n > 1.5 * total) return fail(`${k === "grids" ? "Gridline " : /^level\b/i.test(name.trim()) ? "" : "Level "}${name.trim()} is too far from the ${p.face ?? "wall"}. Give its distance from the ${at === "x" ? "left end" : "bottom"} of the ${p.face ?? "wall"}.`);
      return { name: name.trim(), at: n };
    });
    out.sort((a, b) => a.at - b.at);
    out.forEach((g, i) => {
      if (out.slice(0, i).some((o) => o.name === g.name)) fail(`"${k}" has ${g.name} twice.`);
      if (i && g.at - out[i - 1].at < 1) fail(`"${k}": ${out[i - 1].name} and ${g.name} are in the same place.`);
    });
    return out;
  };
  const grids = lines("grids", "x", p.width, 8);
  if (grids.length) p.grids = grids.map((g) => ({ name: g.name, x: g.at }));
  const levels = lines("levels", "y", p.height, 40);
  if (levels.length && p.face) return fail("Floors don't cross a soffit. Give the height of its underside with elevation.");
  if (levels.length) p.levels = levels.map((g) => ({ name: g.name, y: g.at }));
  if (raw.elevation !== undefined) {
    const n = len(raw.elevation, "elevation");
    p.elevation = Number.isFinite(n) && Math.abs(n) <= 1e7 ? n : fail('"elevation" must be a height.');
  }
  const only = uprightOnly(p);
  if (only && (p.marks || (Array.isArray(raw.cuts) && raw.cuts.length))) return fail(only);
  if (raw.cuts !== undefined && raw.cuts !== null) {
    if (!Array.isArray(raw.cuts) || raw.cuts.length > 12) return fail('"cuts" must be a list of at most 12 {name, x}.');
    const cuts = raw.cuts.map((c, i): PanelCut => {
      if (!isObj(c) || Object.keys(c).some((k) => !["name", "x", "sheet"].includes(k))) return fail(`cuts[${i}] must be {name, x}.`);
      const name = typeof c.name === "number" ? String(c.name) : c.name;
      if (typeof name !== "string" || !name.trim() || name.trim().length > 4) return fail(`cuts[${i}].name must be a text of at most 4 letters.`);
      if (c.sheet !== undefined && (typeof c.sheet !== "string" || c.sheet.length > 12)) return fail(`cuts[${i}].sheet must be a sheet number.`);
      const x = size(`cuts[${i}].x`, c.x);
      if (x >= p.width) return fail(`Section ${name.trim()} lies beyond the end of the wall.`);
      return { name: name.trim(), x, ...(c.sheet ? { sheet: c.sheet as string } : {}) };
    });
    const twice = cuts.find((c, i) => cuts.slice(0, i).some((o) => o.name === c.name));
    if (twice) return fail(`"cuts" has ${twice.name} twice.`);
    if (cuts.length) p.cuts = cuts;
  }
  if (raw.corners !== undefined && raw.corners !== null) {
    const v = raw.corners;
    if (!isObj(v) || Object.keys(v).some((k) => k !== "left" && k !== "right")) return fail('"corners" must be {left, right}, each {kind, size}.');
    const corners: NonNullable<PanelLayout["corners"]> = {};
    for (const end of ENDS) {
      const c = v[end];
      if (c === undefined || c === null) continue;
      if (!isObj(c) || Object.keys(c).some((k) => k !== "kind" && k !== "size")) return fail(`corners.${end} must be {kind, size}.`);
      if (c.kind === "inside" || c.kind === "meets") corners[end] = { kind: c.kind };
      else if (c.kind === "wraps" || c.kind === "covered") corners[end] = { kind: c.kind, size: size(`corners.${end}.size`, c.size) };
      else return fail(`corners.${end}.kind must be ${CORNER_KINDS.join(", ")}.`);
      const now = corners[end]!;
      const x = end === "left" ? 0 : p.width;
      if (p.outline && !p.outline.some((a, i) => { const b = p.outline![(i + 1) % p.outline!.length]; return isUpright(a, b) && Math.abs(a.x - x) < EPS; })) return fail(`The ${end} end of this wall runs to a point, so it can't be a corner of the building.`);
      if (now.kind === "wraps") {
        if (p.face) return fail("A panel of a soffit can't go on around a corner in one piece. Give the panels of the wall as covering its edge instead, with covered, or end the soffit there.");
        if (!p.returns) return fail("Only panels with folded edges can wrap a corner in one piece. Phenolic boards meet at the corner with a joint.");
        const least = 2 * p.returns.reduce((a, b) => a + b, 0);
        if (now.size < least) return fail(`A panel must go around the corner for at least ${+least.toFixed(1)} mm, twice the depth of its folded edges.`);
      }
      if (now.kind === "covered") {
        const from = now.size + p.joint;
        const hit = p.openings.find((o) => (end === "left" ? o.x < from - EPS : o.x + o.width > p.width - from + EPS));
        if (hit) return fail(`${hit.name ?? "An opening"} lies in the part of the wall that the next wall's panels cover.`);
      }
    }
    const [a, b] = wallEnds({ ...p, corners });
    if (b - a <= p.joint) return fail("The corners leave no room for panels.");
    if (Object.keys(corners).length) p.corners = corners;
  }
  return p;
}

/** Why there are no sections and close-ups of this layout, which are drawn for upright walls. Null when there are. */
export function uprightOnly(p: Pick<PanelLayout, "face" | "tilt">): string | null {
  return p.face ? "Wall sections and close-up details are drawn for walls, not for soffits. The fastening layout and the flat patterns do cover soffits." : p.tilt ? "Wall sections and close-up details are drawn for upright walls, not for walls that lean. The fastening layout and the flat patterns do cover them." : null;
}
/** How far up the face a floor lies: along a leaning wall it is further than its height. */
export const upTheFace = (p: Pick<PanelLayout, "tilt">, height: number) => height / Math.cos(((p.tilt ?? 0) * Math.PI) / 180);

// ------------------------------------------------------------- one direction

export const isImperial = (u: UnitSystem) => u !== "mm" && u !== "cm" && u !== "m";
/** Equal panels get a size that can be measured; the joints take up what is left. */
const stepOf = (u: UnitSystem) => (isImperial(u) ? MM_PER.in / 32 : 0.5);

type Span = [number, number];
/** Where the panels of this wall start and stop. */
function wallEnds(p: PanelLayout): Span {
  const from = (c: PanelCorner | undefined) => (!c ? (p.edge ?? 0) : c.kind === "wraps" ? 0 : c.kind === "covered" ? c.size + p.joint : p.joint);
  return [from(p.corners?.left), p.width - from(p.corners?.right)];
}
interface Axis {
  spans: Span[];
  /** Widest joint when equal panels were rounded down to a size that can be measured. */
  joint?: number;
  /** Strips too narrow for a joint and a panel. */
  left: number;
}

/** Panels in a stretch from a to b. */
function divide(a: number, b: number, panel: number, joint: number, fit: "start" | "center" | "end" | "even", step: number): Axis {
  const room = b - a;
  const run = (sizes: number[], from: number, j = joint): Span[] => {
    let at = from;
    return sizes.map((s) => {
      const span: Span = [at, at + s];
      at += s + j;
      return span;
    });
  };
  if (fit === "even") {
    const n = Math.max(1, Math.ceil((room + joint) / (panel + joint) - EPS));
    if (n === 1) return { spans: [[a, b]], left: 0 };
    const exact = (room - (n - 1) * joint) / n;
    const size = Math.floor(exact / step + EPS) * step;
    if (size < step || exact - size < EPS) return { spans: run(Array(n).fill(exact), a), left: 0 };
    const j = (room - n * size) / (n - 1);
    return { spans: run(Array(n).fill(size), a, j), joint: j, left: 0 };
  }
  const n = Math.floor((room + joint) / (panel + joint) + EPS);
  const rest = room - n * panel - Math.max(0, n - 1) * joint;
  if (n > 0 && rest <= EPS) return { spans: run(Array(n).fill(panel), a), left: 0 };
  if (n === 0) return { spans: [[a, b]], left: 0 };
  if (fit === "center") {
    // One full panel less leaves both ends at least about half a panel: no slivers.
    const end = (rest + panel - joint) / 2;
    return { spans: run([end, ...Array(n - 1).fill(panel), end], a), left: 0 };
  }
  // Too narrow for a joint and a piece: said in a warning, never covered up.
  const cut = rest - joint > EPS ? [rest - joint] : [];
  const left = cut.length ? 0 : rest;
  return fit === "start" ? { spans: run([...Array(n).fill(panel), ...cut], a), left } : { spans: run([...cut, ...Array(n).fill(panel)], a + left), left };
}

function axis([a, b]: Span, panel: number, fit: Parameters<typeof divide>[4], p: PanelLayout, first: number[] | undefined, sides: Span[], step: number, steps: Span[] = []): Axis {
  if (first) {
    const spans: Span[] = [];
    let at = a;
    for (const s of first) {
      spans.push([at, at + s]);
      at += s + p.joint;
    }
    if (b - at > EPS) {
      const more = divide(at, b, panel, p.joint, "start", step);
      return { spans: [...spans, ...more.spans], left: more.left };
    }
    return { spans, left: Math.max(0, b - at + p.joint) };
  }
  // Joints along the sides of openings come first; each stretch between them is divided by itself.
  const gap = p.gap ?? p.joint;
  const fixed: Span[] = [];
  if (p.around === "joints") {
    const want = [...steps, ...sides.flatMap(([lo, hi]): Span[] => [[lo - gap, lo - gap + p.joint], [hi + gap - p.joint, hi + gap]])].sort((m, n) => m[0] - n[0]);
    for (const j of want) if (j[0] > a + EPS && j[1] < b - EPS && (!fixed.length || j[0] > fixed.at(-1)![1] + EPS)) fixed.push(j);
  }
  const out: Axis = { spans: [], left: 0 };
  let from = a;
  for (const j of [...fixed, [b, b] as Span]) {
    const part = divide(from, j[0], panel, p.joint, fit, step);
    out.spans.push(...part.spans);
    out.left = Math.max(out.left, part.left);
    if (part.joint) out.joint = Math.max(out.joint ?? 0, part.joint);
    from = j[1];
  }
  return out;
}

/** Cut-outs shallower than this are a joint that just misses the side of an opening: 1". */
const SHALLOW = MM_PER.in;

/**
 * Moves joints that just miss a side of an opening onto it, so that no panel gets a cut-out or a strip a few
 * millimetres deep. The joint keeps its width; the panels beside it get a size that can be measured.
 */
function lineUp({ spans }: Axis, sides: number[], most: number, step: number) {
  for (let i = 1; i < spans.length; i++) {
    const [before, after] = [spans[i - 1], spans[i]];
    const near = sides.filter((v) => v > before[1] - SHALLOW && v < after[0] + SHALLOW);
    const [lo, hi] = [Math.min(...near), Math.max(...near)];
    if (!near.length || (lo >= before[1] - EPS && hi <= after[0] + EPS)) continue;
    const width = after[0] - before[1];
    const by = hi > after[0] ? hi - after[0] : lo - before[1];
    let [from, to] = [before[1] + by, after[0] + by];
    if (lo < from) from = lo;
    if (hi > to) to = hi;
    const down = (v: number) => Math.floor(Math.min(v, most) / step + EPS) * step;
    [from, to] = [before[0] + down(from - before[0]), after[1] - down(after[1] - to)];
    // No panel grows past the largest size allowed; a joint much wider than the others would be worse than the cut-out.
    if (to - from <= width + SHALLOW / 4) [before[1], after[0]] = [from, to];
  }
}

/** The narrowest and widest joint between panels. */
const jointsOf = (spans: Span[]): Span | null => {
  const all = spans.slice(1).map((s, i) => s[0] - spans[i][1]);
  return all.length ? [Math.min(...all), Math.max(...all)] : null;
};

// ------------------------------------------------------------- cutting around openings

export interface CutOut extends PanelOpening {}

export interface Panel {
  mark: string;
  /** Lower left corner and size of the panel as it is ordered: around its cut-outs. */
  x: number;
  y: number;
  width: number;
  height: number;
  outer: Vec2[];
  holes: Vec2[][];
  /** Face area, mm², without cut-outs. */
  area: number;
  /** What is cut out of it, from its own lower left corner. null: a shape that needs its own drawing. */
  cuts: CutOut[] | null;
  /** The largest rectangle inside it, for the number. */
  label: Box;
  /** How far it goes on around the corner at that end of the wall, in one piece. */
  wrap?: { left?: number; right?: number };
  /** The outline of the wall cuts it, so it isn't a rectangle with cut-outs. */
  shaped?: true;
}
/** Everything it goes around corners, mm. */
export const wrapped = (q: Pick<Panel, "wrap">) => (q.wrap?.left ?? 0) + (q.wrap?.right ?? 0);
/** Size of the flat piece around a panel, before its edges and corners are folded. */
export function flatSize(p: PanelLayout, q: Panel): [number, number] {
  const more = 2 * edgeExtra(p);
  if (q.shaped && more) {
    // Folded edges stand square to a slanted side, so they reach out further than beside an upright one.
    const { box } = flatPattern(p, q);
    return [box.x1 - box.x0, box.y1 - box.y0];
  }
  return [q.width + more + wrapped(q) - Object.keys(q.wrap ?? {}).length * (p.fold ?? 0), q.height + more];
}

/** Sorted, with values that are the same but for rounding taken together. */
const levels = (v: number[]) => v.sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] > EPS);

/** What is left of a panel after taking the openings out: one piece, several, or none. */
function pieces(cell: Box, holes: Box[]): Omit<Panel, "mark">[] {
  const hits = holes.map((h) => ({ x0: Math.max(h.x0, cell.x0), y0: Math.max(h.y0, cell.y0), x1: Math.min(h.x1, cell.x1), y1: Math.min(h.y1, cell.y1) })).filter((h) => h.x1 - h.x0 > EPS && h.y1 - h.y0 > EPS);
  const whole = (b: Box): Vec2[] => [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
  if (!hits.length) return [{ x: cell.x0, y: cell.y0, width: cell.x1 - cell.x0, height: cell.y1 - cell.y0, outer: whole(cell), holes: [], area: (cell.x1 - cell.x0) * (cell.y1 - cell.y0), cuts: [], label: cell }];
  const xs = levels([cell.x0, cell.x1, ...hits.flatMap((h) => [h.x0, h.x1])]);
  const ys = levels([cell.y0, cell.y1, ...hits.flatMap((h) => [h.y0, h.y1])]);
  const [nx, ny] = [xs.length - 1, ys.length - 1];
  const free = (i: number, j: number) => {
    const [x, y] = [(xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2];
    return !hits.some((h) => x > h.x0 && x < h.x1 && y > h.y0 && y < h.y1);
  };
  const owner = new Int32Array(nx * ny).fill(-1);
  const open = Array.from({ length: nx * ny }, (_, k) => free(k % nx, Math.floor(k / nx)));
  const out: Omit<Panel, "mark">[] = [];
  let n = 0;
  for (let s = 0; s < nx * ny; s++) {
    if (!open[s] || owner[s] >= 0) continue;
    const id = n++;
    const mine = [s];
    owner[s] = id;
    for (let q = 0; q < mine.length; q++) {
      const [i, j] = [mine[q] % nx, Math.floor(mine[q] / nx)];
      for (const [a, b] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) {
        const k = b * nx + a;
        if (a < 0 || b < 0 || a >= nx || b >= ny || !open[k] || owner[k] >= 0) continue;
        owner[k] = id;
        mine.push(k);
      }
    }
    const has = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && owner[j * nx + i] === id;
    // Edges with the piece on their left, from corner to corner of the grid.
    const next = new Map<string, [number, number][]>();
    const edge = (a: [number, number], b: [number, number]) => next.set(a.join(), [...(next.get(a.join()) ?? []), b]);
    for (const k of mine) {
      const [i, j] = [k % nx, Math.floor(k / nx)];
      if (!has(i, j - 1)) edge([i, j], [i + 1, j]);
      if (!has(i + 1, j)) edge([i + 1, j], [i + 1, j + 1]);
      if (!has(i, j + 1)) edge([i + 1, j + 1], [i, j + 1]);
      if (!has(i - 1, j)) edge([i, j + 1], [i, j]);
    }
    const rings: Vec2[][] = [];
    for (;;) {
      const first = [...next.entries()].find(([, to]) => to.length);
      if (!first) break;
      const start = first[0].split(",").map(Number) as [number, number];
      const ring: [number, number][] = [];
      let at = start;
      let dir: [number, number] = [0, 0];
      do {
        ring.push(at);
        const ways = next.get(at.join())!;
        // Where two corners of the piece touch, the left turn keeps them apart.
        const w = ways.length > 1 ? Math.max(0, ways.findIndex((b) => dir[0] * (b[1] - at[1]) - dir[1] * (b[0] - at[0]) > 0)) : 0;
        const [to] = ways.splice(w, 1);
        dir = [to[0] - at[0], to[1] - at[1]];
        at = to;
      } while (at[0] !== start[0] || at[1] !== start[1]);
      const corner = ring.filter((p, i) => {
        const [a, b] = [ring[(i + ring.length - 1) % ring.length], ring[(i + 1) % ring.length]];
        return (p[0] - a[0]) * (b[1] - p[1]) !== (p[1] - a[1]) * (b[0] - p[0]);
      });
      rings.push(corner.map(([i, j]) => ({ x: xs[i], y: ys[j] })));
    }
    const outer = rings.find((r) => ringArea(r) > 0)!;
    const box = { x0: Math.min(...outer.map((p) => p.x)), y0: Math.min(...outer.map((p) => p.y)), x1: Math.max(...outer.map((p) => p.x)), y1: Math.max(...outer.map((p) => p.y)) };
    const area = mine.reduce((t, k) => t + (xs[(k % nx) + 1] - xs[k % nx]) * (ys[Math.floor(k / nx) + 1] - ys[Math.floor(k / nx)]), 0);
    let within = 0;
    for (let k = 0; k < nx * ny; k++) {
      const [i, j] = [k % nx, Math.floor(k / nx)];
      if (open[k] && xs[i] > box.x0 - EPS && xs[i + 1] < box.x1 + EPS && ys[j] > box.y0 - EPS && ys[j + 1] < box.y1 + EPS) within += (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j]);
    }
    const cuts = hits.map((h) => ({ x0: Math.max(h.x0, box.x0), y0: Math.max(h.y0, box.y0), x1: Math.min(h.x1, box.x1), y1: Math.min(h.y1, box.y1) })).filter((h) => h.x1 - h.x0 > EPS && h.y1 - h.y0 > EPS);
    // Largest rectangle that is all panel.
    let label = box;
    let best = 0;
    for (let i0 = 0; i0 < nx; i0++)
      for (let i1 = i0; i1 < nx; i1++) {
        let from = -1;
        for (let j = 0; j <= ny; j++) {
          let ok = j < ny;
          for (let i = i0; ok && i <= i1; i++) ok = has(i, j);
          if (ok && from < 0) from = j;
          if (!ok && from >= 0) {
            const a = (xs[i1 + 1] - xs[i0]) * (ys[j] - ys[from]);
            if (a > best + EPS) [best, label] = [a, { x0: xs[i0], y0: ys[from], x1: xs[i1 + 1], y1: ys[j] }];
            from = -1;
          }
        }
      }
    out.push({ x: box.x0, y: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0, outer, holes: rings.filter((r) => r !== outer), area, cuts: Math.abs(within - area) > 1e-3 ? null : cuts.map((h) => ({ x: h.x0 - box.x0, y: h.y0 - box.y0, width: h.x1 - h.x0, height: h.y1 - h.y0 })), label });
  }
  return out.sort((a, b) => b.y + b.height - a.y - a.height || a.x - b.x);
}

/** The same for a cell that the outline of the wall cuts through. */
function cutPieces(cell: Box, outline: Vec2[], holes: Box[]): Omit<Panel, "mark">[] {
  const where = boxOn(outline, cell);
  if (where !== "cut") return where === "in" ? pieces(cell, holes) : [];
  const list = cutCell(cell, outline, holes).map((c): Omit<Panel, "mark"> => {
    const [xs, ys] = [c.outer.map((v) => v.x), c.outer.map((v) => v.y)];
    const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    const hits = holes.map((h) => ({ x0: Math.max(h.x0, box.x0), y0: Math.max(h.y0, box.y0), x1: Math.min(h.x1, box.x1), y1: Math.min(h.y1, box.y1) })).filter((h) => h.x1 - h.x0 > EPS && h.y1 - h.y0 > EPS);
    // Its cut-outs can be listed when they and the piece make up what the wall has there.
    const whole = cutCell(box, outline, []);
    const listed = !hits.length || (whole.length === 1 && Math.abs(whole[0].area - c.area - hits.reduce((s, h) => s + (h.x1 - h.x0) * (h.y1 - h.y0), 0)) < 1e-3);
    return { x: box.x0, y: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0, outer: c.outer, holes: c.holes, area: c.area, cuts: listed ? hits.map((h) => ({ x: h.x0 - box.x0, y: h.y0 - box.y0, width: h.x1 - h.x0, height: h.y1 - h.y0 })) : null, label: c.label, shaped: true };
  });
  return list.sort((a, b) => b.y + b.height - a.y - a.height || a.x - b.x);
}

/** Joints at the steps of a wall: beside the higher part, and above the lower one, so that both end with whole panels. */
function stepJoints(outline: Vec2[], p: PanelLayout): { across: Span[]; up: Span[] } {
  const e = p.edge ?? 0;
  const out: { across: Span[]; up: Span[] } = { across: [], up: [] };
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length];
    // The wall lies at the left of its outline.
    if (isUpright(a, b) && a.x > EPS && a.x < p.width - EPS) out.across.push(b.y > a.y ? [a.x - e, a.x - e + p.joint] : [a.x + e - p.joint, a.x + e]);
    if (isLevel(a, b) && a.y > EPS && a.y < p.height - EPS) out.up.push(b.x < a.x ? [a.y - e, a.y - e + p.joint] : [a.y + e - p.joint, a.y + e]);
  });
  return out;
}

// ------------------------------------------------------------- the whole wall

/** Panels that are made the same way. */
export interface PanelType {
  /** The numbers of all of them, in words: "1 to 4, 7". */
  mark: string;
  count: number;
  width: number;
  height: number;
  /** Area of one. */
  area: number;
  cuts: CutOut[] | null;
  wrap?: Panel["wrap"];
  /** The first one of them. */
  panel: Panel;
  /** Size of the flat piece around it, before its edges are folded. */
  flat: [number, number];
  /** kg of one, without frames and clips. */
  weight?: number;
}

export interface PanelPicture {
  /** Top row first, each row from left to right. */
  panels: Panel[];
  types: PanelType[];
  /** Panels in each direction before openings are cut out, for the dimensions. */
  columns: Span[];
  rows: Span[];
  /** Narrowest and widest joint as drawn, side by side and one above the other. Null: there is none. */
  joints: { across: Span | null; up: Span | null };
  warnings: string[];
}

/** Closer than this is the same panel, mm. */
const SAME = 0.05;
const near = (a: number, b: number) => Math.abs(a - b) < SAME;
/** Same outline, not turned or mirrored: the face and the grain have a direction. */
export function samePanel(a: Panel, b: Panel): boolean {
  if (!near(a.width, b.width) || !near(a.height, b.height) || a.outer.length !== b.outer.length || a.holes.length !== b.holes.length) return false;
  if (ENDS.some((e) => !near(a.wrap?.[e] ?? 0, b.wrap?.[e] ?? 0))) return false;
  const rings = (p: Panel) => [p.outer, ...p.holes].map((r) => r.map((q) => ({ x: q.x - p.x, y: q.y - p.y })));
  const left = rings(b);
  return rings(a).every((r) => {
    const i = left.findIndex((q) => q.length === r.length && r.every((p) => q.some((s) => near(p.x, s.x) && near(p.y, s.y))));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
}

export function layoutPanels(p: PanelLayout, units: UnitSystem): PanelPicture {
  const step = stepOf(units);
  const fitX = ({ left: "start", center: "center", right: "end", even: "even" } as const)[p.across];
  const fitY = ({ bottom: "start", center: "center", top: "end", even: "even" } as const)[p.up];
  const least = (n: number, panel: number) => Math.floor(n / (panel + p.joint));
  if (least(p.width, p.panelWidth) * least(p.height, p.panelHeight) > MAX_PANELS) fail(`That makes more than ${MAX_PANELS} panels. Use larger panels, or lay out the ${p.face ?? "wall"} in parts.`);
  const steps = p.outline ? stepJoints(p.outline, p) : { across: [], up: [] };
  const x = axis(wallEnds(p), p.panelWidth, fitX, p, p.columns, p.openings.map((o) => [o.x, o.x + o.width]), step, steps.across);
  const y = axis([p.edge ?? 0, p.height - (p.edge ?? 0)], p.panelHeight, fitY, p, p.rows, p.openings.map((o) => [o.y, o.y + o.height]), step, steps.up);
  // Only where the program chose the sizes. Panels of a size that was asked for keep it, and a warning says what happens.
  if (p.around === "notch") {
    const off = p.gap ?? p.joint;
    if (p.across === "even") lineUp(x, [...p.openings.flatMap((o) => [o.x - off, o.x + o.width + off]), ...steps.across.flat()], p.panelWidth, step);
    if (p.up === "even") lineUp(y, [...p.openings.flatMap((o) => [o.y - off, o.y + o.height + off]), ...steps.up.flat()], p.panelHeight, step);
  }
  const joints = { across: jointsOf(x.spans), up: jointsOf(y.spans) };
  if (x.spans.length * y.spans.length > MAX_PANELS) fail(`That makes more than ${MAX_PANELS} panels. Use larger panels, or lay out the ${p.face ?? "wall"} in parts.`);
  const gap = p.gap ?? p.joint;
  const holes = p.openings.map((o) => ({ x0: o.x - gap, y0: o.y - gap, x1: o.x + o.width + gap, y1: o.y + o.height + gap }));
  const outline = p.outline && inset(p.outline, p.edge ?? 0);
  const cut = (cell: Box) => (outline ? cutPieces(cell, outline, holes) : pieces(cell, holes));
  const panels: Panel[] = [];
  const cells = y.spans.map(([y0, y1]) => x.spans.map(([x0, x1]) => cut({ x0, y0, x1, y1 })));
  /** Panels that took in a point of the one above or below. */
  const grown = new Set<object>();
  if (outline && p.up === "even") {
    // A slope leaves small points beside its joints. They become part of the panel next to them, as long as a sheet is large enough.
    const poor = (q: Omit<Panel, "mark">) => !!q.shaped && (Math.min(q.width, q.height) < SLIVER || (q.height < p.panelHeight / 3 && anglesOf(q.outer).some((a) => a < SHARP)));
    x.spans.forEach(([x0, x1], i) => {
      for (const [from, to] of [...y.spans.map((_, r) => [r, r - 1]).reverse(), ...y.spans.map((_, r) => [r, r + 1])]) {
        const [small, large] = [cells[from][i], cells[to]?.[i]];
        if (!large?.length || !small.some(poor) || large.some((q) => grown.has(q))) continue;
        const both = cut({ x0, y0: Math.min(y.spans[from][0], y.spans[to][0]), x1, y1: Math.max(y.spans[from][1], y.spans[to][1]) });
        const fits = both.every((q) => (p.sheet ? fitsSheet(flatSize(p, { ...q, mark: "" }), p) : q.height < 1.34 * p.panelHeight));
        if (both.length !== small.length + large.length - 1 || !fits || both.some(poor)) continue;
        [cells[from][i], cells[to][i]] = [[], both];
        for (const q of both) if (q.height > y.spans[to][1] - y.spans[to][0] + EPS) grown.add(q);
      }
    });
  }
  const taller: Panel[] = [];
  for (const row of [...cells].reverse())
    for (const q of row.flat()) {
      const made = { ...q, mark: "" };
      if (grown.has(q)) taller.push(made);
      panels.push(made);
    }
  if (!panels.length) fail("The openings leave no room for panels.");
  if (panels.length > MAX_PANELS) fail(`That makes more than ${MAX_PANELS} panels. Use larger panels, or lay out the ${p.face ?? "wall"} in parts.`);

  for (const end of ENDS) {
    const c = p.corners?.[end];
    if (c?.kind !== "wraps") continue;
    const at = end === "left" ? 0 : p.width;
    for (const q of panels) {
      // Its end at the corner, bottom to top: it can only be folded there when it is straight all the way.
      const ys = q.outer.filter((v) => Math.abs(v.x - at) < EPS).map((v) => v.y);
      if (!ys.length) continue;
      if (q.shaped && q.outer.some((v, i) => { const b = q.outer[(i + 1) % q.outer.length]; return isSlanted(v, b) && (Math.abs(v.x - at) < EPS || Math.abs(b.x - at) < EPS); })) fail(`The wall slopes at the ${end} corner, so the panel there can't be folded around it in one piece. Put a joint at the corner: let the panels stop there.`);
      if (ys.length !== 2 || Math.abs(Math.abs(ys[0] - ys[1]) - q.height) > EPS) fail(`An opening reaches the ${end} corner, so the panel beside it can't be folded around it. Use joints along the sides of openings, or a joint at the corner.`);
      q.wrap = { ...q.wrap, [end]: c.size };
    }
  }

  const types: PanelType[] = [];
  const firsts: Panel[] = [];
  const places: number[][] = [];
  panels.forEach((q, n) => {
    let i = firsts.findIndex((f) => samePanel(f, q));
    if (i < 0) {
      i = types.length;
      firsts.push(q);
      places.push([]);
      types.push({ mark: "", count: 0, width: q.width, height: q.height, area: faceArea(q), cuts: q.cuts, ...(q.wrap ? { wrap: q.wrap } : {}), panel: q, flat: flatSize(p, q), ...(p.weight ? { weight: panelWeight(p, q) } : {}) });
    }
    types[i].count++;
    const number = (p.start ?? 1) + (p.numbers === "same" ? i : n);
    if (places[i].at(-1) !== number) places[i].push(number);
    q.mark = `${p.prefix ?? ""}${number}`;
  });
  types.forEach((t, i) => (t.mark = numberList(places[i], p.prefix ?? "")));

  const text = (mm: number) => sizeText(mm, units);
  const warnings: string[] = [];
  for (const [a, dir] of [[x, "across"], [y, "up"]] as const) {
    const j = joints[dir];
    if (j && j[1] - p.joint > 0.1) warnings.push(`The joints ${dir} are ${j[1] - j[0] > 0.1 ? `${text(j[0])} to ${text(j[1])}` : text(j[1])} instead of ${text(p.joint)}, so that the panels get sizes that can be measured.`);
    if (a.left > EPS) warnings.push(`A strip of ${text(a.left)} is left open ${dir === "across" ? `at the ${p.across === "right" ? "left" : "right"}` : `at the ${p.up === "top" ? "bottom" : "top"}`}: too narrow for a joint and a panel.`);
  }
  const thin = types.filter((t) => Math.min(t.width, t.height) < SLIVER);
  if (thin.length) warnings.push(`Very narrow: ${thin.slice(0, 8).map((t) => `${t.mark} (${text(t.width)} x ${text(t.height)})`).join(", ")}${thin.length > 8 ? " and more" : ""}.`);
  // What stays beside a cut-out can be too thin to make, though the panel itself is large.
  const legs = types.filter((t) => t.cuts?.some((c) => [c.x, t.width - c.x - c.width, c.y, t.height - c.y - c.height].some((v) => v > EPS && v < SLIVER)));
  if (legs.length) warnings.push(`Less than ${text(SLIVER)} is left beside a cut-out: ${legs.map((t) => t.mark).join(", ")}.`);
  const shallow = types.filter((t) => t.cuts?.some((c) => Math.min(c.width, c.height) < SHALLOW));
  if (shallow.length) warnings.push(`A cut-out less than ${text(SHALLOW)} deep: ${shallow.map((t) => t.mark).join(", ")}. Move the joint to the side of the opening: another panel size, or joints along the sides of openings.`);
  if (taller.length) warnings.push(`Taller than the others, because ${taller.length === 1 ? "it takes" : "they take"} in a point that the slope would have left: ${taller.map((q) => q.mark).join(", ")}.`);
  const sharp = types.filter((t) => t.panel.shaped && anglesOf(t.panel.outer).some((a) => a < SHARP));
  if (sharp.length) warnings.push(`A corner sharper than ${SHARP} degrees, which is hard to fold and easy to damage: ${sharp.map((t) => t.mark).join(", ")}. Another panel height moves the joint, so that the panel under the slope takes the point in.`);
  if (p.around === "joints") {
    for (const [a, size, word, sides] of [[y, p.panelHeight, "tall", "the tops or bottoms"], [x, p.panelWidth, "wide", "the sides"]] as const) {
      const thin = a.spans.slice(1, -1).map(([lo, hi]) => hi - lo).filter((v) => v < size / 4);
      if (thin.length) warnings.push(`${thin.length === 1 ? "One row or column is" : `${thin.length} rows or columns are`} only ${text(Math.min(...thin))} ${word}, because ${sides} of openings are close together. Line the openings up, or cut the panels to fit around them.`);
    }
  }
  const big = p.sheet ? types.filter((t) => !fitsSheet(t.flat, p)) : [];
  if (big.length) warnings.push(`Too large for a sheet of ${text(p.sheet![0])} x ${text(p.sheet![1])}${p.direction ? ` with the finish running ${p.direction}` : ""}: ${big.map((t) => t.mark).join(", ")}.`);
  // Windows cut the panels smaller than was asked for, so a size nobody makes would go unnoticed until a window moves.
  if (p.sheet && !big.length) {
    const [short, long] = [...p.sheet].sort((a, b) => a - b);
    const tall = p.panelHeight >= p.panelWidth;
    if (Math.max(p.panelWidth, p.panelHeight) > long || Math.min(p.panelWidth, p.panelHeight) > short)
      warnings.push(`Panels up to ${text(p.panelWidth)} x ${text(p.panelHeight)} are allowed, which is too large to make from a sheet of ${text(p.sheet[0])} x ${text(p.sheet[1])}. Openings and joints keep them smaller here (up to ${text(Math.max(...types.map((t) => (tall ? t.height : t.width))))} ${tall ? "high" : "wide"}), but give a largest size that can be made.`);
  }
  for (const [door, window] of touching(p, gap)) warnings.push(`${door} and ${window} stand right against each other, with no panel between them. That is right when they are one unit; if not, move one so that a panel fits between.`);
  const widest = p.system ? SYSTEMS[p.system].joint : 0;
  if (p.system && p.system !== "plain" && p.joint < widest - 0.01) warnings.push(`The joint is ${text(p.joint)}. Makers of ${p.system} panels ask for ${text(widest)} or more, so that the panels can grow in the heat.`);
  if (types.some((t) => !t.cuts)) warnings.push(`Not a simple cut-out, see the drawing: ${types.filter((t) => !t.cuts).map((t) => t.mark).join(", ")}.`);
  return { panels, types, columns: x.spans, rows: y.spans, joints, warnings };
}
/** Doors with a window beside them and no room for a panel between the two, by name. */
function touching(p: PanelLayout, gap: number): [string, string][] {
  // Lights in a soffit are neither.
  if (p.face === "soffit") return [];
  const called = (o: PanelOpening) => o.name || (isDoor(o) ? "A door" : "a window");
  return p.openings.filter(isDoor).flatMap((d) =>
    p.openings
      .filter((o) => !isDoor(o) && o.y < d.y + d.height - EPS && d.y < o.y + o.height - EPS && Math.max(o.x - d.x - d.width, d.x - o.x - o.width) <= 2 * gap + EPS)
      .map((o): [string, string] => [called(d), called(o)]),
  );
}
/** Face of a panel on both sides of a corner, mm². */
export const faceArea = (q: Panel) => q.area + wrapped(q) * q.height;
/** kg of one panel, cut-outs taken off. */
export const panelWeight = (p: PanelLayout, q: Panel) => (flatPattern(p, q).area * (p.weight ?? 0)) / 1e6;
/** What the folded edge adds to the flat piece at one side. */
export const edgeExtra = (p: PanelLayout) => (p.returns ?? []).reduce((s, r) => s + r - (p.fold ?? 0), 0);

function fitsSheet([w, h]: [number, number], p: PanelLayout): boolean {
  const [a, b] = p.sheet!.map((v) => v - 2 * (p.trim ?? 0) + EPS);
  return (p.direction !== "across" && w <= a && h <= b) || (p.direction !== "up" && h <= a && w <= b);
}

/** 1, 2, 3, 7 as "1 to 3, 7". */
function numberList(n: number[], prefix: string): string {
  const runs: [number, number][] = [];
  for (const v of n) {
    const last = runs.at(-1);
    if (last && v === last[1] + 1) last[1] = v;
    else runs.push([v, v]);
  }
  return runs.flatMap(([a, b]) => (a === b ? [`${prefix}${a}`] : b === a + 1 ? [`${prefix}${a}`, `${prefix}${b}`] : [`${prefix}${a} to ${prefix}${b}`])).join(", ");
}

/** Corners sharper than this are pointed out. Our own choice: no maker's guide we found gives a number. */
const SHARP = 30;
/** Panels narrower than this are pointed out: 4". */
const SLIVER = 4 * MM_PER.in;

// ------------------------------------------------------------- words

/** A size for the shop: inches and fractions, to 1/64" when 1/16" isn't exact, or mm. */
export function sizeText(mm: number, units: UnitSystem): string {
  if (!isImperial(units)) return `${+mm.toFixed(1)}`;
  const inches = mm / MM_PER.in;
  const den = [16, 32].find((d) => Math.abs(Math.round(inches * d) / d - inches) * MM_PER.in < 0.02) ?? 64;
  const n = Math.round(inches * den);
  const whole = Math.floor(n / den);
  let [a, b] = [n - whole * den, den];
  while (a && a % 2 === 0) [a, b] = [a / 2, b / 2];
  return `${whole || !a ? whole : ""}${whole && a ? " " : ""}${a ? `${a}/${b}` : ""}"`;
}

export const cutText = (c: CutOut, units: UnitSystem) => `${sizeText(c.width, units)} x ${sizeText(c.height, units)}, ${sizeText(c.x, units)} from left, ${sizeText(c.y, units)} from bottom`;
/** What the outline of the wall makes of a panel: "top slopes: left side 24", right side 36"". Empty for a rectangle. */
export const shapeText = (q: Pick<Panel, "shaped" | "outer">, units: UnitSystem) => (q.shaped ? (shapeWords(q.outer, (mm) => sizeText(mm, units)) ?? "see flat pattern") : "");
/** How far a panel goes around the corners: 6" at the left. */
export const wrapText = (w: Panel["wrap"], units: UnitSystem) => ENDS.flatMap((e) => (w?.[e] ? [`${sizeText(w[e]!, units)} at the ${e}`] : [])).join(", ");
/** In the drawing's large unit: sq ft or m². */
const areaOf = (mm2: number, units: UnitSystem) => (isImperial(units) ? mm2 / MM_PER.ft ** 2 : mm2 / 1e6);

/** Flat sizes go to a saw or router, so inches are in decimals. */
export const flatText = (mm: number, units: UnitSystem) => (isImperial(units) ? `${(mm / MM_PER.in).toFixed(3)}"` : mm.toFixed(1));
const LB = 2.2046226;

/** The list of panels, for the table: the columns that have something to say. */
export function panelRows(pic: PanelPicture, units: UnitSystem, p?: PanelLayout): string[][] {
  const imperial = isImperial(units);
  const unit = imperial ? "" : " (MM)";
  const sum = (f: (t: PanelType) => number) => pic.types.reduce((s, t) => s + t.count * f(t), 0);
  const area = (mm2: number) => areaOf(mm2, units).toFixed(imperial ? 1 : 2);
  const kilos = (kg: number) => (imperial ? kg * LB : kg).toFixed(1);
  const columns: [string, (t: PanelType) => string, string][] = [
    [pic.panels.length > pic.types.length ? "PANELS" : "PANEL", (t) => t.mark, "TOTAL"],
    ["QTY", (t) => String(t.count), String(pic.panels.length)],
    [`WIDTH${unit}`, (t) => sizeText(t.width, units), ""],
    [`HEIGHT${unit}`, (t) => sizeText(t.height, units), ""],
  ];
  if (pic.types.some((t) => t.wrap)) columns.push(["AROUND CORNER", (t) => wrapText(t.wrap, units).toUpperCase(), ""]);
  if (pic.types.some((t) => t.panel.shaped)) columns.push(["SHAPE", (t) => shapeText(t.panel, units).toUpperCase(), ""]);
  if (p?.returns) columns.push([`FLAT WIDTH${unit}`, (t) => flatText(t.flat[0], units), ""], [`FLAT HEIGHT${unit}`, (t) => flatText(t.flat[1], units), ""]);
  if (p?.weight) columns.push([imperial ? "LB EACH" : "KG EACH", (t) => kilos(t.weight ?? 0), ""]);
  columns.push([imperial ? "SQ FT" : "M²", (t) => area(t.count * t.area), area(sum((t) => t.area))]);
  if (pic.types.some((t) => !t.cuts || t.cuts.length)) columns.push(["CUT-OUTS (W x H)", (t) => (t.cuts ? t.cuts.map((c) => cutText(c, units)).join("\n") : "SEE DRAWING"), ""]);
  return [columns.map((c) => c[0]), ...pic.types.map((t) => columns.map((c) => c[1](t))), columns.map((c) => c[2])];
}

/** Widest the column of numbers gets, paper mm at letters of 3 mm; longer lists wrap. */
const NUMBERS_WIDE = 36;

export function panelTable(pic: PanelPicture, units: UnitSystem, p?: PanelLayout, look?: TableSpec): TableSpec {
  const rows = panelRows(pic, units, p);
  // A look given by hand stays as long as the columns are the same ones.
  const fits = look && look.rows[0].join() === rows[0].join();
  const height = look?.height ?? 3;
  const wide = rows.some((r) => textWidth(r[0], height) > (NUMBERS_WIDE * height) / 3 - 1.2 * height);
  const auto = { align: rows[0].map((c, i) => (i === 0 || c.startsWith("CUT-OUTS") || c === "SHAPE" ? "left" : "right")), ...(wide ? { widths: rows[0].map((_, i) => (i ? 0 : (NUMBERS_WIDE * height) / 3)) } : {}) } as Pick<TableSpec, "align" | "widths">;
  if (!look) return { rows, height, lines: "grid", title: p?.name ? `PANEL SCHEDULE: ${p.name.toUpperCase()}` : "PANEL SCHEDULE", header: true, ...auto };
  const { widths: _w, align: _a, ...rest } = look;
  return { ...rest, rows, ...(fits ? { ...(look.widths ? { widths: look.widths } : {}), ...(look.align ? { align: look.align } : {}) } : auto) };
}

const widened = (p: PanelLayout, pic?: PanelPicture) => [pic?.joints.across, pic?.joints.up].some((j) => j && Math.max(Math.abs(j[0] - p.joint), Math.abs(j[1] - p.joint)) > 0.1);
/** The joints as they are drawn: equal panels of a size that can be measured leave them a little wider than asked for. */
function jointText(p: PanelLayout, units: UnitSystem, pic?: PanelPicture): string {
  const t = (mm: number) => `${sizeText(mm, units)}${isImperial(units) ? "" : " MM"}`;
  if (!widened(p, pic)) return `JOINTS ${t(p.joint)}`;
  const words = (j: Span) => (j[1] - j[0] > 0.1 ? `${t(j[0])} TO ${t(j[1])}` : t(j[1]));
  const { across, up } = pic!.joints;
  return `JOINTS BETWEEN PANELS SIDE BY SIDE ${across ? words(across) : "NONE"}, ONE ABOVE THE OTHER ${up ? words(up) : "NONE"}`.replace("SIDE BY SIDE NONE, ", "").replace(", ONE ABOVE THE OTHER NONE", "");
}

/** The notes under the drawing. They say what the sizes mean and what has to be checked, since they go to a shop. */
export function panelNotes(p: PanelLayout, units: UnitSystem, pic?: PanelPicture): string[] {
  const t = (mm: number) => `${sizeText(mm, units)}${isImperial(units) ? "" : " MM"}`;
  const gap = p.gap ?? p.joint;
  const order = pic && sheetOrder(p, pic);
  const wall = p.face ? "SOFFIT" : "WALL";
  const lean = p.tilt && `${+Math.abs(p.tilt).toFixed(2)} DEGREES`;
  return [
    ...(p.finish ? [`FINISH: ${p.finish.toUpperCase()}`] : []),
    ...(p.face
      ? [
          "REFLECTED PLAN: THE SOFFIT AS IN A MIRROR ON THE FLOOR, SO IT LIES THE WAY THE FLOOR PLAN DOES. SEEN FROM BELOW, LEFT AND RIGHT CHANGE PLACES.",
          "WIDTH IS ACROSS THIS DRAWING AND HEIGHT IS UP IT, OF THE FINISHED FACE OF THE PANEL, WITHOUT JOINTS. FLAT PATTERNS SHOW THE FINISHED FACE, SO THEY ARE TURNED OVER FROM THIS PLAN.",
          ...(p.elevation !== undefined ? [`UNDERSIDE OF THE SOFFIT: EL. ${formatLength(p.elevation, units)}.`] : []),
          ...(lean ? [`THE SOFFIT SLOPES ${lean}. SIZES ARE ALONG ITS FACE, SO THEY ARE LONGER THAN ON THE FLOOR PLAN.`] : []),
        ]
      : ["WALL SEEN FROM OUTSIDE. WIDTH AND HEIGHT ARE THE FINISHED FACE OF THE PANEL, WITHOUT JOINTS.", ...(lean ? [`THE WALL LEANS ${p.tilt! > 0 ? "OUTWARDS" : "BACK"} BY ${lean} FROM UPRIGHT. IT IS DRAWN SQUARE TO ITS FACE, SO SIZES ARE ALONG THE FACE AND NOT HEIGHTS.${p.levels ? " THE FLOORS ARE DRAWN WHERE THEY MEET THE FACE." : ""}`] : [])]),
    ...(pic?.panels.some((q) => q.shaped) ? ["PANELS WITH A SLANTED SIDE: WIDTH AND HEIGHT ARE OF THE RECTANGLE AROUND THE PANEL. THE FLAT PATTERNS GIVE EVERY CORNER."] : []),
    ...(p.returns ? [`EDGES FOLDED BACK ${p.returns.map(t).join(", THEN ")}. FLAT SIZE = FACE + ${flatText(edgeExtra(p), units)}${isImperial(units) ? "" : " MM"} AT EACH SIDE, WITH ${flatText(p.fold ?? 0, units)}${isImperial(units) ? "" : " MM"} TAKEN OFF FOR EACH FOLD. CONFIRM WITH A TEST BEND.`, "CUT-OUT SIZES ARE FACE SIZES. THE FLAT PATTERNS SHOW THE FOLDED EDGES AROUND THEM."] : []).filter((n) => !n.startsWith("CUT-OUT") || p.around === "notch"),
    ...ENDS.flatMap((e) => {
      const c = p.corners?.[e];
      if (!c) return [];
      const end = e.toUpperCase();
      if (c.kind === "meets") return [`AT THE ${end} ANOTHER KIND OF PANEL GOES ON IN THE SAME PLANE. THESE PANELS STOP ${t(p.joint)} BEFORE IT.`];
      if (c.kind === "inside") return [`INSIDE CORNER AT THE ${end}. THE PANELS STOP ${t(p.joint)} FROM THE FACE OF THE OTHER WALL.`];
      return [c.kind === "wraps" ? `AT THE ${end} THE PANELS GO ON ${t(c.size)} AROUND THE CORNER, IN ONE PIECE. THEIR WIDTH IS THE FACE ON THIS WALL.` : `THE FIRST ${t(c.size)} AT THE ${end} ARE COVERED BY THE PANELS OF THE NEXT WALL.`];
    }),
    `${jointText(p, units, pic)}${gap === p.joint && !widened(p, pic) ? (p.openings.length ? ", ALSO AROUND OPENINGS" : "") : p.openings.length ? `. ${t(gap)} AROUND OPENINGS` : ""}${p.edge ? `, ${t(p.edge)} AT THE EDGES OF THE ${wall}` : ""}. DIMENSIONS ${units === "mm" ? "ARE IN MM AND " : ""}RUN TO THE MIDDLE OF JOINTS.`,
    ...(p.direction ? ["ARROWS SHOW THE DIRECTION OF THE FINISH. KEEP IT THE SAME ON EVERY PANEL."] : []),
    ...(p.levels ? [p.elevation === undefined ? "HEIGHTS OF THE FLOORS COUNT FROM THE BOTTOM OF THE WALL." : `BOTTOM OF THE WALL: EL. ${formatLength(p.elevation, units)}.`] : []),
    ...(p.marks ? [p.detailSheet ? `CIRCLES: THE LETTER OF A DETAIL OVER THE NUMBER OF ITS SHEET, ${p.detailSheet}.` : "LETTERS IN CIRCLES: SEE THE PANEL DETAILS."] : []),
    ...(p.cuts ? ["TRIANGLES WITH A LINE: WHERE THE WALL IS CUT FOR A SECTION, WITH THE NUMBER OF THE SECTION" + (p.cuts.some((c) => c.sheet) ? " OVER THE NUMBER OF ITS SHEET." : ".")] : []),
    ...(p.weight ? ["WEIGHTS ARE ESTIMATES, OF THE SHEET ONLY, WITHOUT FRAMES AND CLIPS."] : []),
    ...(order?.sheets.length ? [`ORDER ${order.sheets.length} ${order.sheets.length === 1 ? "SHEET" : "SHEETS"} OF ${t(order.sheet[0])} x ${t(order.sheet[1])}, ${Math.round(order.used * 100)}% USED${order.tooLarge.length ? `, WITHOUT PANELS ${order.tooLarge.slice(0, 6).join(", ")}${order.tooLarge.length > 6 ? " AND MORE" : ""}, WHICH ARE TOO LARGE` : ""}, PLUS SPARES.`] : []),
    p.face ? "FASTENERS, CLIPS, STIFFENERS AND WIND LOADS: BY THE PROJECT ENGINEER. THE PANELS HANG, SO THEIR FASTENERS CARRY THE WEIGHT AS WELL AS THE WIND." : "FASTENERS, CLIPS, STIFFENERS AND WIND LOADS: BY THE PROJECT ENGINEER.",
    p.verified ? `SIZES OF THE ${wall} AND OPENINGS WERE MEASURED ON SITE.` : `DO NOT FABRICATE: MEASURE THE ${wall} AND OPENINGS ON SITE FIRST.`,
  ];
}
