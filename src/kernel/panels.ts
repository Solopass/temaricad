// Panel layouts: a wall face seen flat, divided into panels with joints between them. This file works out
// where every panel goes and what size it is; state/panels.ts draws it. The sizes are used to make real
// panels, so nothing is rounded without saying so. Everything is in mm from the lower left corner of the wall.
import { materialById } from "./materials";
import type { TableSpec, UnitSystem } from "./types";
import { MM_PER } from "./units";
import type { Vec2 } from "./vec";

/** Where the full panels start, and where the cut ones end up. */
export const ACROSS = ["left", "center", "right", "even"] as const;
export const UP = ["bottom", "center", "top", "even"] as const;
export const MAX_PANELS = 2000;
export const MAX_OPENINGS = 200;

export interface PanelOpening {
  /** Lower left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
  name?: string;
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
}

export const PANEL_FIELDS = ["width", "height", "panelWidth", "panelHeight", "joint", "edge", "gap", "across", "up", "columns", "rows", "around", "openings", "numbers", "prefix", "start", "sizes", "dims", "color", "material", "textHeight"] as const;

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
  mark: string;
  count: number;
  width: number;
  height: number;
  /** Area of one. */
  area: number;
  cuts: CutOut[] | null;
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
  for (const q of panels) {
    let i = p.numbers === "same" ? firsts.findIndex((f) => same(f, q)) : -1;
    if (i < 0) {
      i = types.length;
      firsts.push(q);
      types.push({ mark: `${p.prefix ?? ""}${(p.start ?? 1) + i}`, count: 0, width: q.width, height: q.height, area: q.area, cuts: q.cuts });
    }
    types[i].count++;
    q.mark = types[i].mark;
  }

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
  if (types.some((t) => !t.cuts)) warnings.push(`Not a simple cut-out, see the drawing: ${types.filter((t) => !t.cuts).map((t) => t.mark).join(", ")}.`);
  return { panels, types, columns: x.spans, rows: y.spans, warnings };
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

const cutText = (c: CutOut, units: UnitSystem) => `${sizeText(c.width, units)} x ${sizeText(c.height, units)}, ${sizeText(c.x, units)} from left, ${sizeText(c.y, units)} from bottom`;
/** In the drawing's large unit: sq ft or m². */
const areaOf = (mm2: number, units: UnitSystem) => (isImperial(units) ? mm2 / MM_PER.ft ** 2 : mm2 / 1e6);

/** The list of panels, for the table. */
export function panelRows(pic: PanelPicture, units: UnitSystem): string[][] {
  const cut = pic.types.some((t) => !t.cuts || t.cuts.length);
  const unit = isImperial(units) ? "" : " (MM)";
  const total = pic.types.reduce((s, t) => s + t.count * t.area, 0);
  const area = (mm2: number) => areaOf(mm2, units).toFixed(isImperial(units) ? 1 : 2);
  return [
    ["PANEL", "QTY", `WIDTH${unit}`, `HEIGHT${unit}`, isImperial(units) ? "SQ FT" : "M²", ...(cut ? ["CUT-OUTS (W x H)"] : [])],
    ...pic.types.map((t) => [t.mark, String(t.count), sizeText(t.width, units), sizeText(t.height, units), area(t.count * t.area), ...(cut ? [t.cuts ? t.cuts.map((c) => cutText(c, units)).join("\n") : "SEE DRAWING"] : [])]),
    ["TOTAL", String(pic.panels.length), "", "", area(total), ...(cut ? [""] : [])],
  ];
}

export function panelTable(pic: PanelPicture, units: UnitSystem, look?: TableSpec): TableSpec {
  const rows = panelRows(pic, units);
  const fits = look && look.rows[0].length === rows[0].length;
  const align = rows[0].map((_, i) => (i === 5 ? "left" : i === 0 ? "center" : "right") as "left");
  if (!look) return { rows, height: 3, lines: "grid", title: "PANEL LIST", header: true, align };
  const { widths: _w, align: _a, ...rest } = look;
  return { ...rest, rows, ...(fits && look.widths ? { widths: look.widths } : {}), align: fits && look.align ? look.align : align };
}
