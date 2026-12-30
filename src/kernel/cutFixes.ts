// Corrections to what the app reads from a PDF for a cut list (state/cutList): a size, a panel left out, confirmed or added.
// They are saved in the drawing, one entry for each PDF, and belong to a place on a page, as panel numbers follow the sizes.
import type { PdfSource } from "./underlay";
import type { Vec2 } from "./vec";

export interface CutFix {
  /** Where the panel is: "page:x,y", its middle in points of the page as it shows, from the lower left. */
  panel: string;
  /** True size, mm. */
  width?: number;
  height?: number;
  /** Left out. */
  out?: true;
  /** Right as it is: counted, and no doubt about it. */
  keep?: true;
  /** Its panel type by its code, such as M5, where several types are painted in one color (state/panelTypes). */
  type?: string;
  /** What was meant, to tell when a correction fits no panel any more. */
  color?: string;
}
/** A panel that was not found. In `box` (left, bottom, right, top, in points), or around `at` with a size. */
export interface CutAdd {
  page: number;
  /** Words of the color's name, or #rrggbb. */
  color: string;
  box?: [number, number, number, number];
  at?: [number, number];
  width?: number;
  height?: number;
}
/** One amount for each side of a face as drawn, mm. */
export type Side = "left" | "right" | "top" | "bottom";
export type PerSide = Record<Side, number>;
/**
 * What the edges folded back add to the sheet a panel is cut from, on each side of its face as drawn, mm. That is all of
 * it, so the cut size is always the face and these. `second` is how much of it folds a second time, inward behind the
 * face. Without it every edge folds once.
 */
export interface CutFold extends PerSide {
  second?: PerSide;
}
/** The sheets that panels are cut from, mm. What nobody said about cutting them is missing. */
export interface CutStock {
  width: number;
  height: number;
  /** Between two pieces, for the cutter. */
  gap?: number;
  /** Left free along every edge of the sheet. */
  margin?: number;
  /** Optional per-side free edges (overrides `margin` where specified). */
  margins?: PerSide;
  /** Whether a piece may lie turned by a quarter, across the direction of the finish. */
  turn?: boolean;
}
/** What is trimmed off each side of a full sheet, or stays free there. Undefined while nobody has said. */
export const trimOf = (s: CutStock): PerSide | undefined => s.margins ?? (s.margin === undefined ? undefined : { left: s.margin, right: s.margin, top: s.margin, bottom: s.margin });
/** A sheet as it is laid out, its long side across, and the room on it once it is trimmed. Left and right are its short ends. */
export function roomOn(s: CutStock) {
  const [long, short] = [Math.max(s.width, s.height), Math.min(s.width, s.height)];
  const off = trimOf(s) ?? { left: 0, right: 0, top: 0, bottom: 0 };
  return { long, short, off, width: long - off.left - off.right, height: short - off.top - off.bottom };
}
/** What goes on the edges of the panels, mm. What nobody said is missing; an empty list of sides says that there is none. */
export interface CutHardware {
  /** Edges with a profile of their own on every panel, or "shared": one in the joint for two panels. */
  profile?: Side[] | "shared";
  /** How long the profiles are that are bought. */
  stick?: number;
  /** Edges with clips, screws or rivets, how far apart they are at most, and the first one from a corner. */
  fasteners?: Side[];
  spacing?: number;
  end?: number;
  /** Exclude notch and slanted edges from profile and fastener counts. */
  noNotches?: boolean;
}
/** What whoever gave the job said about cutting. What nobody said is missing, which is not the same as none (0). */
export interface CutExtra {
  /** The type and color it is for. Without it: all of them that have none of their own. */
  color?: string;
  fold?: CutFold;
  /** What one fold takes off the length, mm. `fold` has it taken off already; this only says where the grooves go. */
  bend?: number;
  /** Percent of the material. */
  waste?: number;
  /** The full sheets to buy. */
  stock?: CutStock;
  hardware?: CutHardware;
}
/** Who takes up the difference between a measured length and the drawn one: the panel at its left or lower end, the one at its right or upper end, both, all alike, the joints, or some by their places. */
export type SiteTaker = "first" | "last" | "both" | "all" | "joints" | string[];
/** A length measured on site, across a row of panels or an opening in it (state/siteSpans). */
export interface SiteSize {
  /** As on the page that says what to measure: 3 is S-3. */
  no: number;
  /** Its place, in points of the page: two ends along it, and a line across that it lies on. */
  page: number;
  side: "width" | "height";
  from: number;
  to: number;
  at: number;
  opening?: true;
  /** mm. */
  measured: number;
  /** What the drawing says between the two points that were measured, when those are not the ends of the panels. */
  instead?: number;
  /** Missing as long as nobody has decided it. */
  who?: SiteTaker;
  /** What comes of it: panels, by their places, and how much larger each gets, mm. */
  moves?: [string, number][];
}
export interface CutFixes {
  pdf: Omit<PdfSource, "page">;
  panels: CutFix[];
  /** Whole areas switched by hand, by a panel in them. */
  areas: { panel: string; out: boolean }[];
  /** All plain rectangles of one size and color that are another size in truth, one after the other. */
  sizes: { color: string; from: [number, number]; to: [number, number] }[];
  added: CutAdd[];
  extras?: CutExtra[];
  site?: SiteSize[];
}

export interface CutPlace extends Vec2 {
  page: number;
}
const PANEL = /^(\d{1,5}):(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;
export function placeOf(panel: string): CutPlace | null {
  const m = PANEL.exec(panel);
  return m && Number(m[1]) > 0 ? { page: Number(m[1]), x: Number(m[2]), y: Number(m[3]) } : null;
}
export const panelAt = (page: number, at: Vec2) => `${page}:${Math.round(at.x)},${Math.round(at.y)}`;
export const middleOf = (a: CutAdd): Vec2 => (a.box ? { x: (a.box[0] + a.box[2]) / 2, y: (a.box[1] + a.box[3]) / 2 } : { x: a.at![0], y: a.at![1] });
/** Names of one panel can differ by a rounding. */
export function samePanel(a: string, b: string): boolean {
  const [p, q] = [placeOf(a), placeOf(b)];
  return !!p && !!q && p.page === q.page && Math.abs(p.x - q.x) <= 1 && Math.abs(p.y - q.y) <= 1;
}

export const noFixes = (pdf: CutFixes["pdf"]): CutFixes => ({ pdf, panels: [], areas: [], sizes: [], added: [] });
export const isEmpty = (f: CutFixes) => !f.panels.length && !f.areas.length && !f.sizes.length && !f.added.length && !f.extras?.length && !f.site?.length;
/** The corrections of a PDF, known by its contents. */
export const fixesOf = (all: CutFixes[] | undefined, pdf: { bytes: number; print: string }) => all?.find((f) => f.pdf.bytes === pdf.bytes && f.pdf.print === pdf.print);

const MOST = 20_000;
/** A folded edge is no wider than this, mm. */
export const MAX_FOLD = 1000;
/** One fold takes off no more than this, mm. */
export const MAX_BEND = 20;
export const MAX_WASTE = 100;
/** Of a full sheet: its smallest side, the room between pieces and the margin, mm. */
export const LEAST_SHEET = 100;
export const MAX_GAP = 100;
export const MAX_MARGIN = 500;
/** Lengths of a profile, and how far apart fasteners are, mm. */
export const [LEAST_STICK, MAX_STICK, LEAST_SPACING, MAX_SPACING] = [300, 20_000, 10, 3000];
export const MAX_END = 1000;
/** A panel is no larger than this, mm. */
export const MAX_SIDE = 30_000;
const side = (v: unknown): v is number => typeof v === "number" && v > 0 && v <= MAX_SIDE;
const place = (v: unknown): v is number => typeof v === "number" && Math.abs(v) < 1e5;
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
const list = <T>(v: unknown, read: (x: any) => T | null): T[] => (Array.isArray(v) ? v.slice(0, MOST).flatMap((x) => (x && typeof x === "object" ? (read(x) ?? []) : []) as T[]) : []);
const pair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(side);

export const SIDES = ["left", "right", "top", "bottom"] as const;
/** The names under which commands take the second fold of a single side. */
export const SECOND = { left: "secondLeft", right: "secondRight", top: "secondTop", bottom: "secondBottom" } as const;
/** Everything that says how edges fold, as commands and jobs name it. */
export const FOLD_KEYS = ["fold", ...SIDES, "second", ...SIDES.map((k) => SECOND[k])] as const;
/** Everything about profile and fasteners, as commands and jobs name it. */
export const HARDWARE_KEYS = ["profile", "profileLength", "fasteners", "fastenerSpacing", "fastenerEnd", "notches"] as const;
/** What the second fold of a side adds, and what the first adds without it. */
export const secondOf = (f: Partial<CutFold> | null | undefined, k: keyof PerSide) => f?.second?.[k] ?? 0;
export const firstOf = (f: Partial<CutFold>, k: keyof PerSide) => (f[k] ?? 0) - secondOf(f, k);
/** The first folds and the second ones together. A side that nobody gave stays missing. */
export function joinFolds<T extends Partial<PerSide>>(first: T, second: Partial<PerSide>): T & { second?: PerSide } {
  const all = Object.fromEntries(SIDES.flatMap((k) => (first[k] === undefined ? [] : [[k, first[k]! + (second[k] ?? 0)]]))) as T;
  return SIDES.some((k) => second[k]) ? { ...all, second: Object.fromEntries(SIDES.map((k) => [k, second[k] ?? 0])) as PerSide } : all;
}
function readFold(x: any): CutFold | null {
  if (!x || typeof x !== "object" || !SIDES.every((k) => within(x[k], MAX_FOLD))) return null;
  const fold = Object.fromEntries(SIDES.map((k) => [k, x[k]])) as PerSide;
  if (x.second === undefined) return fold;
  // A damaged second fold can't just be left out: the edges would fold in the wrong place.
  if (!x.second || typeof x.second !== "object" || !SIDES.every((k) => within(x.second[k], MAX_FOLD) && (x.second[k] === 0 || x.second[k] < fold[k]))) return null;
  return SIDES.some((k) => x.second[k]) ? { ...fold, second: Object.fromEntries(SIDES.map((k) => [k, x.second[k]])) as PerSide } : fold;
}
const within = (v: unknown, most: number): v is number => typeof v === "number" && v >= 0 && v <= most;
function readStock(x: any): CutStock | null {
  if (!x || typeof x !== "object" || ![x.width, x.height].every((v) => side(v) && v >= LEAST_SHEET)) return null;
  const rawMargins = x.margins && typeof x.margins === "object" && SIDES.every((k) => within(x.margins[k], MAX_MARGIN)) ? (Object.fromEntries(SIDES.map((k) => [k, x.margins[k]])) as PerSide) : undefined;
  const margins = rawMargins && rawMargins.left + rawMargins.right < Math.max(x.width, x.height) && rawMargins.top + rawMargins.bottom < Math.min(x.width, x.height) ? rawMargins : undefined;
  return { width: x.width, height: x.height, ...(within(x.gap, MAX_GAP) ? { gap: x.gap } : {}), ...(within(x.margin, MAX_MARGIN) ? { margin: x.margin } : {}), ...(margins ? { margins } : {}), ...(typeof x.turn === "boolean" ? { turn: x.turn } : {}) };
}
const sides = (v: unknown): v is Side[] => Array.isArray(v) && v.length <= SIDES.length && v.every((k) => SIDES.includes(k));
function readHardware(x: any): CutHardware | null {
  if (!x || typeof x !== "object") return null;
  const between = (v: unknown, least: number, most: number): v is number => within(v, most) && v >= least;
  const out: CutHardware = { ...(x.profile === "shared" ? { profile: "shared" as const } : sides(x.profile) ? { profile: [...new Set<Side>(x.profile)] } : {}), ...(between(x.stick, LEAST_STICK, MAX_STICK) ? { stick: x.stick } : {}), ...(sides(x.fasteners) ? { fasteners: [...new Set<Side>(x.fasteners)] } : {}), ...(between(x.spacing, LEAST_SPACING, MAX_SPACING) ? { spacing: x.spacing } : {}), ...(within(x.end, MAX_END) ? { end: x.end } : {}), ...(typeof x.noNotches === "boolean" ? { noNotches: x.noNotches } : {}) };
  return Object.keys(out).length ? out : null;
}
function readExtra(x: any): CutExtra | null {
  // One that lost its color would count for every other one too.
  if (x.color !== undefined && !text(x.color)) return null;
  const fold = readFold(x.fold);
  const stock = readStock(x.stock);
  const hardware = readHardware(x.hardware);
  const out: CutExtra = { ...(x.color ? { color: x.color } : {}), ...(fold ? { fold } : {}), ...(within(x.bend, MAX_BEND) ? { bend: x.bend } : {}), ...(within(x.waste, MAX_WASTE) ? { waste: x.waste } : {}), ...(stock ? { stock } : {}), ...(hardware ? { hardware } : {}) };
  return out.fold || out.stock || out.hardware || out.waste !== undefined || out.bend !== undefined ? out : null;
}

/** A difference between a wall and its drawing is no larger than this, mm. More is a slip of the pen, or another wall. */
export const MAX_SITE = 1000;
const TAKERS = ["first", "last", "both", "all", "joints"];
export function readSite(x: any): SiteSize | null {
  if (!x || typeof x !== "object" || !Number.isInteger(x.no) || x.no < 1 || !Number.isInteger(x.page) || x.page < 1 || (x.side !== "width" && x.side !== "height") || ![x.from, x.to, x.at].every(place) || x.to <= x.from) return null;
  const long = (v: unknown): v is number => typeof v === "number" && v > 0 && v < 1e6;
  if (!long(x.measured) || (x.instead !== undefined && !long(x.instead))) return null;
  const keys = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= MOST && v.every((k) => text(k) && !!placeOf(k));
  const who: SiteTaker | undefined = TAKERS.includes(x.who) ? x.who : keys(x.who) ? [...x.who] : undefined;
  const moves = Array.isArray(x.moves) ? x.moves.slice(0, MOST).filter((m: any) => Array.isArray(m) && text(m[0]) && placeOf(m[0]) && typeof m[1] === "number" && Math.abs(m[1]) <= MAX_SITE).map((m: any): [string, number] => [m[0], m[1]]) : [];
  return { no: x.no, page: x.page, side: x.side, from: x.from, to: x.to, at: x.at, ...(x.opening === true ? { opening: true } : {}), measured: x.measured, ...(x.instead === undefined ? {} : { instead: x.instead }), ...(who ? { who } : {}), ...(who && moves.length ? { moves } : {}) };
}

/** Saved corrections, checked again. What is damaged is left out. */
export function readCutFixes(raw: unknown): CutFixes[] {
  return list(raw, (f): CutFixes | null => {
    const p = f.pdf;
    if (!p || !text(p.name) || !Number.isInteger(p.bytes) || p.bytes <= 0 || typeof p.print !== "string" || !/^[0-9a-f]{16}$/.test(p.print)) return null;
    const extras = list(f.extras, readExtra);
    const site = list(f.site, readSite);
    const out: CutFixes = {
      pdf: { name: p.name, ...(typeof p.path === "string" && p.path && p.path.length <= 4000 ? { path: p.path } : {}), bytes: p.bytes, print: p.print },
      panels: list(f.panels, (x): CutFix | null => {
        if (!text(x.panel) || !placeOf(x.panel)) return null;
        const fix: CutFix = { panel: x.panel, ...(side(x.width) ? { width: x.width } : {}), ...(side(x.height) ? { height: x.height } : {}), ...(x.out === true ? { out: true } : {}), ...(x.keep === true ? { keep: true } : {}), ...(text(x.type) ? { type: x.type } : {}), ...(text(x.color) ? { color: x.color } : {}) };
        return fix.width || fix.height || fix.out || fix.keep || fix.type ? fix : null;
      }),
      areas: list(f.areas, (x) => (text(x.panel) && placeOf(x.panel) && typeof x.out === "boolean" ? { panel: x.panel, out: x.out } : null)),
      sizes: list(f.sizes, (x) => (text(x.color) && pair(x.from) && pair(x.to) ? { color: x.color, from: [...x.from] as [number, number], to: [...x.to] as [number, number] } : null)),
      added: list(f.added, (x): CutAdd | null => {
        if (!text(x.color) || !Number.isInteger(x.page) || x.page < 1) return null;
        const size = { ...(side(x.width) ? { width: x.width } : {}), ...(side(x.height) ? { height: x.height } : {}) };
        if (Array.isArray(x.box) && x.box.length === 4 && x.box.every(place) && x.box[2] > x.box[0] && x.box[3] > x.box[1]) return { page: x.page, color: x.color, box: [...x.box] as CutAdd["box"], ...size };
        return Array.isArray(x.at) && x.at.length === 2 && x.at.every(place) && size.width && size.height ? { page: x.page, color: x.color, at: [...x.at] as [number, number], ...size } : null;
      }),
      ...(extras.length ? { extras } : {}),
      ...(site.length ? { site } : {}),
    };
    return isEmpty(out) ? null : out;
  });
}
