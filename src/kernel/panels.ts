// Panel layouts: a wall face seen flat, divided into panels with joints between them. This file works out
// where every panel goes and what size it is; state/panels.ts draws it. The sizes are used to make real
// panels, so nothing is rounded without saying so. Everything is in mm from the lower left corner of the wall.
import { materialById } from "./materials";
import { textWidth } from "./textMetrics";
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

/**
 * How a new layout starts: joints in line with the sides of windows and doors, equal panels and so no slivers, and a
 * number of its own for every panel, as shop drawings have it. Own columns, rows or places need the older ways.
 */
export function newLayoutSettings(a: { columns?: unknown; rows?: unknown; panelWidth?: unknown; panelHeight?: unknown }, units: UnitSystem, system: PanelSystem = "composite"): Record<string, unknown> {
  const own = (v: unknown) => Array.isArray(v) && v.length > 0;
  const { panelWidth: w, panelHeight: h } = a;
  return {
    ...Object.fromEntries(Object.entries(systemSettings(system, units)).filter(([, v]) => v !== null)),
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
}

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

export interface PanelLayout {
  width: number;
  height: number;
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
  /** Letters of the close-up details, A to H, shown in circles where they are cut. See kernel/panelDetails. */
  marks?: string;
  /** From left to right. They may lie a little beside the wall. */
  grids?: PanelGrid[];
  /** From the bottom up. */
  levels?: PanelLevel[];
  /** Height of the bottom of the wall in the building's own levels. Missing: levels count from the bottom of the wall. */
  elevation?: number;
}

export const PANEL_FIELDS = ["width", "height", "panelWidth", "panelHeight", "joint", "edge", "gap", "across", "up", "columns", "rows", "around", "openings", "numbers", "prefix", "start", "sizes", "dims", "color", "material", "textHeight", "name", "finish", "system", "returns", "fold", "sheet", "trim", "direction", "weight", "notes", "verified", "marks", "grids", "levels", "elevation"] as const;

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
  const p = {
    width: size("width"),
    height: size("height"),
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
  const edge = p.edge ?? 0;
  if (2 * edge >= Math.min(p.width, p.height)) fail('"edge" leaves no room for panels.');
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
      const odd = Object.keys(o).find((k) => !["x", "y", "width", "height", "name"].includes(k));
      if (odd) return fail(`openings[${i}] has no "${odd}". It takes x, y, width, height and name.`);
      const at = (k: string, zero: boolean) => size(`openings[${i}].${k}`, o[k], zero);
      if (o.name !== undefined && typeof o.name !== "string") return fail(`openings[${i}].name must be text.`);
      const r = { x: at("x", true), y: at("y", true), width: at("width", false), height: at("height", false), ...(typeof o.name === "string" && o.name.trim() ? { name: o.name.trim() } : {}) };
      if (r.x + r.width > p.width + EPS || r.y + r.height > p.height + EPS) return fail(`${r.name ?? `openings[${i}]`} sticks out of the wall.`);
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
  if (raw.marks !== undefined && raw.marks !== "") p.marks = typeof raw.marks === "string" && /^[A-H]{1,8}$/.test(raw.marks) ? raw.marks : fail('"marks" must be letters from A to H.');
  const lines = (k: "grids" | "levels", at: "x" | "y", total: number, longest: number) => {
    const v = raw[k];
    if (v === undefined || (Array.isArray(v) && !v.length)) return [];
    if (!Array.isArray(v) || v.length > 200) return fail(`"${k}" must be a list of at most 200 {name, ${at}}.`);
    const out = v.map((g, i) => {
      if (!isObj(g) || Object.keys(g).some((n) => n !== "name" && n !== at)) return fail(`${k}[${i}] must be {name, ${at}}.`);
      const name = typeof g.name === "number" ? String(g.name) : g.name;
      if (typeof name !== "string" || !name.trim() || name.trim().length > longest) return fail(`${k}[${i}].name must be a text of at most ${longest} letters.`);
      const n = len(g[at], `${k}[${i}].${at}`);
      if (!Number.isFinite(n) || n < -0.5 * total || n > 1.5 * total) return fail(`${k === "grids" ? "Gridline" : "Level"} ${name.trim()} is too far from the wall. Give its distance from the ${at === "x" ? "left end" : "bottom"} of the wall.`);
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
  if (levels.length) p.levels = levels.map((g) => ({ name: g.name, y: g.at }));
  if (raw.elevation !== undefined) {
    const n = len(raw.elevation, "elevation");
    p.elevation = Number.isFinite(n) && Math.abs(n) <= 1e7 ? n : fail('"elevation" must be a height.');
  }
  return p;
}

// ------------------------------------------------------------- one direction

export const isImperial = (u: UnitSystem) => u !== "mm" && u !== "cm" && u !== "m";
/** Equal panels get a size that can be measured; the joints take up what is left. */
const stepOf = (u: UnitSystem) => (isImperial(u) ? MM_PER.in / 32 : 0.5);

type Span = [number, number];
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

function axis(total: number, panel: number, fit: Parameters<typeof divide>[4], p: PanelLayout, first: number[] | undefined, sides: Span[], step: number): Axis {
  const edge = p.edge ?? 0;
  const [a, b] = [edge, total - edge];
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
    const want = sides.flatMap(([lo, hi]): Span[] => [[lo - gap, lo - gap + p.joint], [hi + gap - p.joint, hi + gap]]).sort((m, n) => m[0] - n[0]);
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

// ------------------------------------------------------------- cutting around openings

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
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
}

/** Sorted, with values that are the same but for rounding taken together. */
const levels = (v: number[]) => v.sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i - 1] > EPS);
const ringArea = (r: Vec2[]) => r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * p.y, 0) / 2;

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
  warnings: string[];
}

/** Closer than this is the same panel, mm. */
const SAME = 0.05;
const near = (a: number, b: number) => Math.abs(a - b) < SAME;
/** Same outline, not turned or mirrored: the face and the grain have a direction. */
function same(a: Panel, b: Panel): boolean {
  if (!near(a.width, b.width) || !near(a.height, b.height) || a.outer.length !== b.outer.length || a.holes.length !== b.holes.length) return false;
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
  if (least(p.width, p.panelWidth) * least(p.height, p.panelHeight) > MAX_PANELS) fail(`That makes more than ${MAX_PANELS} panels. Use larger panels, or lay out the wall in parts.`);
  const x = axis(p.width, p.panelWidth, fitX, p, p.columns, p.openings.map((o) => [o.x, o.x + o.width]), step);
  const y = axis(p.height, p.panelHeight, fitY, p, p.rows, p.openings.map((o) => [o.y, o.y + o.height]), step);
  if (x.spans.length * y.spans.length > MAX_PANELS) fail(`That makes more than ${MAX_PANELS} panels. Use larger panels, or lay out the wall in parts.`);
  const gap = p.gap ?? p.joint;
  const holes = p.openings.map((o) => ({ x0: o.x - gap, y0: o.y - gap, x1: o.x + o.width + gap, y1: o.y + o.height + gap }));
  const panels: Panel[] = [];
  for (const [y0, y1] of [...y.spans].reverse()) for (const [x0, x1] of x.spans) panels.push(...pieces({ x0, y0, x1, y1 }, holes).map((q) => ({ ...q, mark: "" })));
  if (!panels.length) fail("The openings leave no room for panels.");
  if (panels.length > MAX_PANELS) fail(`That makes more than ${MAX_PANELS} panels. Use larger panels, or lay out the wall in parts.`);

  const types: PanelType[] = [];
  const firsts: Panel[] = [];
  const places: number[][] = [];
  const more = 2 * edgeExtra(p);
  panels.forEach((q, n) => {
    let i = firsts.findIndex((f) => same(f, q));
    if (i < 0) {
      i = types.length;
      firsts.push(q);
      places.push([]);
      const flat: [number, number] = [q.width + more, q.height + more];
      types.push({ mark: "", count: 0, width: q.width, height: q.height, area: q.area, cuts: q.cuts, flat, ...(p.weight ? { weight: ((q.area + flat[0] * flat[1] - q.width * q.height) * p.weight) / 1e6 } : {}) });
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
    if (a.joint && a.joint - p.joint > 0.1) warnings.push(`The joints ${dir} are ${text(a.joint)} instead of ${text(p.joint)}, so that the equal panels get a size that can be measured.`);
    if (a.left > EPS) warnings.push(`A strip of ${text(a.left)} is left open ${dir === "across" ? `at the ${p.across === "right" ? "left" : "right"}` : `at the ${p.up === "top" ? "bottom" : "top"}`}: too narrow for a joint and a panel.`);
  }
  const thin = types.filter((t) => Math.min(t.width, t.height) < SLIVER);
  if (thin.length) warnings.push(`Very narrow: ${thin.slice(0, 8).map((t) => `${t.mark} (${text(t.width)} x ${text(t.height)})`).join(", ")}${thin.length > 8 ? " and more" : ""}.`);
  // What stays beside a cut-out can be too thin to make, though the panel itself is large.
  const legs = types.filter((t) => t.cuts?.some((c) => [c.x, t.width - c.x - c.width, c.y, t.height - c.y - c.height].some((v) => v > EPS && v < SLIVER)));
  if (legs.length) warnings.push(`Less than ${text(SLIVER)} is left beside a cut-out: ${legs.map((t) => t.mark).join(", ")}.`);
  const big = p.sheet ? types.filter((t) => !fitsSheet(t.flat, p)) : [];
  if (big.length) warnings.push(`Too large for a sheet of ${text(p.sheet![0])} x ${text(p.sheet![1])}${p.direction ? ` with the finish running ${p.direction}` : ""}: ${big.map((t) => t.mark).join(", ")}.`);
  const widest = p.system ? SYSTEMS[p.system].joint : 0;
  if (p.system && p.system !== "plain" && p.joint < widest - 0.01) warnings.push(`The joint is ${text(p.joint)}. Makers of ${p.system} panels ask for ${text(widest)} or more, so that the panels can grow in the heat.`);
  if (types.some((t) => !t.cuts)) warnings.push(`Not a simple cut-out, see the drawing: ${types.filter((t) => !t.cuts).map((t) => t.mark).join(", ")}.`);
  return { panels, types, columns: x.spans, rows: y.spans, warnings };
}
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
  const auto = { align: rows[0].map((c, i) => (i === 0 || c.startsWith("CUT-OUTS") ? "left" : "right")), ...(wide ? { widths: rows[0].map((_, i) => (i ? 0 : (NUMBERS_WIDE * height) / 3)) } : {}) } as Pick<TableSpec, "align" | "widths">;
  if (!look) return { rows, height, lines: "grid", title: p?.name ? `PANEL SCHEDULE: ${p.name.toUpperCase()}` : "PANEL SCHEDULE", header: true, ...auto };
  const { widths: _w, align: _a, ...rest } = look;
  return { ...rest, rows, ...(fits ? { ...(look.widths ? { widths: look.widths } : {}), ...(look.align ? { align: look.align } : {}) } : auto) };
}

/** The notes under the drawing. They say what the sizes mean and what has to be checked, since they go to a shop. */
export function panelNotes(p: PanelLayout, units: UnitSystem, pic?: PanelPicture): string[] {
  const t = (mm: number) => `${sizeText(mm, units)}${isImperial(units) ? "" : " MM"}`;
  const gap = p.gap ?? p.joint;
  const order = pic && sheetOrder(p, pic);
  return [
    ...(p.finish ? [`FINISH: ${p.finish.toUpperCase()}`] : []),
    "WALL SEEN FROM OUTSIDE. WIDTH AND HEIGHT ARE THE FINISHED FACE OF THE PANEL, WITHOUT JOINTS.",
    ...(p.returns ? [`EDGES FOLDED BACK ${p.returns.map(t).join(", THEN ")}. FLAT SIZE = FACE + ${flatText(edgeExtra(p), units)}${isImperial(units) ? "" : " MM"} AT EACH SIDE, WITH ${flatText(p.fold ?? 0, units)}${isImperial(units) ? "" : " MM"} TAKEN OFF FOR EACH FOLD. CONFIRM WITH A TEST BEND.`, "CUT-OUT SIZES ARE FACE SIZES. ADD THE FOLDED EDGES AROUND THEM."] : []).filter((n) => !n.startsWith("CUT-OUT") || p.around === "notch"),
    `JOINTS ${t(p.joint)} UNLESS NOTED${gap === p.joint ? ", ALSO AROUND OPENINGS" : `. ${t(gap)} AROUND OPENINGS`}${p.edge ? `, ${t(p.edge)} AT THE EDGES OF THE WALL` : ""}. DIMENSIONS RUN TO THE MIDDLE OF JOINTS.`,
    ...(p.direction ? ["ARROWS SHOW THE DIRECTION OF THE FINISH. KEEP IT THE SAME ON EVERY PANEL."] : []),
    ...(p.levels ? [p.elevation === undefined ? "HEIGHTS OF THE FLOORS COUNT FROM THE BOTTOM OF THE WALL." : `BOTTOM OF THE WALL: EL. ${formatLength(p.elevation, units)}.`] : []),
    ...(p.marks ? ["LETTERS IN CIRCLES: SEE THE PANEL DETAILS."] : []),
    ...(p.weight ? ["WEIGHTS ARE OF THE SHEET ONLY, WITHOUT FRAMES AND CLIPS."] : []),
    ...(order?.sheets.length ? [`ORDER ${order.sheets.length} ${order.sheets.length === 1 ? "SHEET" : "SHEETS"} OF ${t(order.sheet[0])} x ${t(order.sheet[1])}, ${Math.round(order.used * 100)}% USED${order.tooLarge.length ? `, WITHOUT PANELS ${order.tooLarge.slice(0, 6).join(", ")}${order.tooLarge.length > 6 ? " AND MORE" : ""}, WHICH ARE TOO LARGE` : ""}, PLUS SPARES.`] : []),
    "FASTENERS, CLIPS, STIFFENERS AND WIND LOADS: BY THE PROJECT ENGINEER.",
    p.verified ? "SIZES OF THE WALL AND OPENINGS WERE MEASURED ON SITE." : "DO NOT FABRICATE: MEASURE THE WALL AND OPENINGS ON SITE FIRST.",
  ];
}
