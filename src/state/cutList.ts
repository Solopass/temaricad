// Arrange ▸ Cut List from PDF and `tcad cutlist`: all panels of one type and color on the pages of a PDF, one number for each
// size, how many of each, and their area. Reading is in kernel/colorFaces; here come true sizes, numbers and totals.
//
// People order and cut material from this. What was not certain is in `checks`, with the place to look at.
import { type Box, type Face, type PageLook, type Rgb, boxOf, colorFaces, colorIn, lookAt, outlinesOn, textBox } from "../kernel/colorFaces";
import { type CutAdd, type CutFix, type CutFixes, type CutFold, type CutHardware, type CutStock, SIDES, firstOf, middleOf, panelAt, placeOf, samePanel, secondOf } from "../kernel/cutFixes";
import { lengthText, unreadable } from "../kernel/readPanels";
import { booleanPolygons, pointInRing, ringArea } from "../kernel/regionOps";
import { type SheetDim, type SheetUnits, SAME_SLOPE, joinTexts, lengthIn, readDims, slack, spin, turnedPage, unitsOf } from "../kernel/sheetDims";
import { POINT_MM, type SheetPage, type SheetText } from "../kernel/sheetPage";
import { type Vec2, dist } from "../kernel/vec";
import { EVERY_LINE } from "../io/pdfSheet";
import { cornerCut, evened, linesEndPast, linesRunDown, linesRunOn, unevenStacks } from "./cutEnds";
import { edgeLines } from "./edgeParts";
import { type OutlinedPanel, outlinedPanels } from "./outlined";
import { codesIn, colorWord, panelTypes, typeMarks } from "./panelTypes";
import type { OpenPdf } from "./pdfFile";
import { type Repeat, copiesOf, repeatsOf } from "./repeats";

export const openCutList = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "cutList.open" }));

/** What it takes to tell the scale of a page. */
export type Scaled = Pick<CutPage, "sheet" | "scales">;
export interface CutPage {
  /** From 1. */
  page: number;
  sheet: SheetPage;
  look: PageLook;
  /** The scales written on it. */
  scales: number[];
}
export interface SheetColor {
  /** What the color key calls it. */
  name: string | null;
  /** Other names the color key has for the same color, when all of them are counted as one. */
  also?: string[];
  rgb: Rgb;
  spread: number;
  /** Its sample in the color key, which is no panel. */
  sample?: { page: number; box: Box };
}
export interface CutListOptions {
  /** Model mm per mm of paper. Default: what the dimensions of each page say, else the scale written on it. */
  scale?: number;
  /** Letters of areas to leave out, and of those to count although they were left out by themselves. */
  skip?: string[];
  keep?: string[];
  /** Corrections that the drawing keeps for this PDF. */
  fixes?: CutFixes;
  /** Folded edges, waste in percent, and the sheets to cut from, before those that the drawing keeps. */
  fold?: CutFold;
  waste?: number;
  stock?: CutStock;
  /** Profile and fasteners. Each part goes before what the drawing keeps. */
  hardware?: CutHardware;
  /** What panel numbers begin with. Default "P-". */
  prefix?: string;
  /** Sizes that get the first numbers, in this order, mm: whoever gave the job said that this one is P-1. */
  first?: [number, number][];
  /** Numbers that panels have already, on the drawing. They keep them as long as their size stays. */
  numbers?: CutNumber[];
}
/** The number a panel has, by its place on the PDF, and the size it had with it, mm. */
export interface CutNumber {
  key: string;
  id: string;
  width: number;
  height: number;
}
export interface CutPiece {
  /** Where it is on the page, as "page:x,y": what corrections name it by. */
  key: string;
  page: number;
  area: string;
  /** In points of the page. */
  ring: Vec2[];
  box: Box;
  /** True size, mm. */
  width: number;
  height: number;
  /** Real face, mm². */
  face: number;
  /** Where width and height come from: a dimension on the sheet, or its lines. */
  written: [boolean, boolean];
  /** A label covers all of it. */
  hidden: boolean;
  /** Left out by hand or with its area. */
  out: boolean;
  /** Panel number. Empty for one that is left out. */
  id: string;
  /** Corners from its lower left one, mm. */
  shape: Vec2[];
  /** How far it is turned on the page, when it lies on a slope. `shape` is straightened. */
  angle?: number;
  /** Why it is not certain. One that is `out` as well was found but not counted. */
  doubt?: string;
  /** Which type it is, where several are painted in this color: "M5", or "M5 or M6" when nothing says. */
  type?: string;
  /** It is `out` because it is of a type that this list isn't about. */
  elsewhere?: true;
  /** What was done by hand: its size, left out, added, or said to be right. */
  hand?: "size" | "out" | "added" | "right";
  /** Its size as it was read, when another one was given. */
  read?: [number, number];
  /** Its size by the sheet and the corrections, when a size measured on site made it another one. */
  drawnSize?: [number, number];
}
export interface CutArea {
  letter: string;
  page: number;
  /** What the sheet calls the wall it is on: the title below it, such as "WEST ELEVATION". Missing when no title is surely its own. */
  title?: string;
  box: Box;
  pieces: number;
  face: number;
  out: boolean;
  /** Why it was left out by itself. */
  why?: string;
}
export interface CutSize {
  id: string;
  /** As CutPiece.type. */
  type?: string;
  /** Of the visible face. */
  width: number;
  height: number;
  /** The rectangle one is cut from: the face with its folded edges, and nothing taken off for notches. */
  cutWidth: number;
  cutHeight: number;
  count: number;
  /** Of one, mm². */
  face: number;
  /** Wall covered by all of them, with half of the joint around each, mm². */
  cover: number;
  rect: boolean;
  /** What is cut out of it, or how its corners lie. */
  words: string;
  written: "written" | "drawn" | "width written" | "height written" | "by hand" | "on site";
  areas: [string, number][];
  /** How many of them are not certain. */
  unsure: number;
}
export interface CutCheck {
  text: string;
  /** What it is about, for those that a whole job says in its own way (state/panelJob). */
  kind?: "given" | "unsure" | "hatched" | "thin" | "between" | "differ" | "two-kinds" | "match-line" | "first" | "scale" | "area-out" | "page-out" | "loose" | "outlined" | "repeat";
  page?: number;
  box?: Box;
  ids?: string[];
  /** What settles it with a yes: panels to leave out, or outlines to count. */
  leave?: string[];
  count?: OutlinedPanel[];
  /** The panels that may be wrong because of it, where no doubt stands at the panel itself. */
  keys?: string[];
  /** Nothing on its page, or in the whole list, is sure because of it. */
  unsure?: "page" | "all";
}
/** A place where the sheet says one size and shows another. */
export interface CutDiffer {
  /** Panels with the same number and the same two sizes. */
  id: string;
  pieces: string[];
  page: number;
  area: string;
  box: Box;
  side: "width" | "height";
  /** As written, as drawn, and the one that is in the list, mm. */
  written: number;
  drawn: number;
  used: number;
  why: string;
}
export interface CutList {
  units: SheetUnits;
  /** What the color key calls it, which may name the material. */
  said?: string;
  sizes: CutSize[];
  pieces: CutPiece[];
  areas: CutArea[];
  /** Joint between panels, mm. */
  joint: number;
  scales: { page: number; scale: number }[];
  checks: CutCheck[];
  /** Every place where written and drawn sizes don't agree, for whoever gave the job to decide. */
  differ: CutDiffer[];
  /** Panels that are only outlined, without the color. Not counted. */
  outlined: OutlinedPanel[];
  /** Parts of a wall that are probably drawn twice. Both are counted. */
  repeats: Repeat[];
  /** Corrections of single panels that fit nothing here. They can be for another color or page. */
  unused: string[];
  /** Totals: panels, face and wall covered, mm². */
  count: number;
  face: number;
  cover: number;
  /** As given, or null when nobody said. */
  fold: CutFold | null;
  waste: number | null;
  /** state/cutStock counts how many of them are needed. */
  stock: CutStock | null;
  /** state/edgeParts counts them. Empty when nobody said anything. */
  hardware: CutHardware;
  /** The rectangles that all panels are cut from, mm², and the same with waste. */
  sheet: number;
  order: number;
}
export class CutListProblem extends Error {}

const wide = (b: Box) => b.maxX - b.minX;
const high = (b: Box) => b.maxY - b.minY;
const mid = (b: Box): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const alike = (a: { rgb: Rgb }, b: { rgb: Rgb }, off = 14) => a.rgb.every((v, i) => Math.abs(v - b.rgb[i]) <= off);
const MAX_PANEL = 6500;
/** Narrower than this is a joint or a line, mm. */
const LEAST = 19;

// ---- Colors ----

/** The color key of a page: small filled boxes in a column, each with its name to the right. */
const keys = new WeakMap<CutPage, SheetColor[]>();
export const colorKey = (p: CutPage): SheetColor[] => keys.get(p) ?? keys.set(p, readKey(p)).get(p)!;
function readKey(p: CutPage): SheetColor[] {
  const texts = joinTexts(p.sheet.texts).filter((t) => Math.abs(t.angle) < 0.05);
  const boxes = outlinesOn(p.sheet, { least: 4, most: 60 }).filter(({ box }) => wide(box) / high(box) < 4 && wide(box) / high(box) > 0.4);
  const named = boxes.flatMap(({ box, pts }) => {
    const beside = texts.map((t) => ({ t, b: textBox(t) })).filter(({ t, b }) => Math.abs(t.c.y - mid(box).y) < 0.6 * high(box) && b.minX > box.maxX - 1).sort((a, b) => a.b.minX - b.b.minX);
    if (!beside.length || beside[0].b.minX - box.maxX > 2.5 * wide(box) + 10) return [];
    const c = colorIn(p.look, pts, p.sheet);
    // White boxes are check boxes and labels.
    if (!c || c.rgb.every((v) => v > 250)) return [];
    // The name can come in several pieces: "COLOR A:" and "BLUE".
    let name = beside[0].t.text;
    let end = beside[0].b.maxX;
    for (const { t, b } of beside.slice(1)) {
      if (b.minX - end > 4 * t.h) break;
      name += ` ${t.text}`;
      end = b.maxX;
    }
    // A name has words; a length or a detail's number beside a box is something else.
    if (!/[a-z]{3}/i.test(name)) return [];
    return [{ of: beside[0].t, off: Math.abs(beside[0].t.c.y - mid(box).y), color: { name: name.replace(/\s+/g, " ").trim(), ...c, sample: { page: p.page, box } } }];
  });
  // A name belongs to one box. Boards of a wall that end beside a label all reach the same name.
  const found = named.filter((f) => !named.some((g) => g.of === f.of && g.off < f.off)).map((f) => f.color);
  // Alone it is something else; a key has at least two in a column. The same box drawn twice counts once.
  const once = found.filter((f, i) => !found.slice(0, i).some((g) => dist(mid(f.sample.box), mid(g.sample.box)) < 2));
  return once.filter((f) => once.some((g) => g !== f && Math.abs(g.sample.box.minX - f.sample.box.minX) < 3 && Math.abs(wide(g.sample.box) / wide(f.sample.box) - 1) < 0.2 && Math.abs(high(g.sample.box) / high(f.sample.box) - 1) < 0.2 && Math.abs(mid(g.sample.box).y - mid(f.sample.box).y) < 8 * high(f.sample.box))).sort((a, b) => b.sample.box.maxY - a.sample.box.maxY);
}

/** The colors to choose from: those of the color key first, then others that several shapes have. */
export function sheetColors(pages: CutPage[]): SheetColor[] {
  const out: SheetColor[] = [];
  for (const p of pages) for (const c of colorKey(p)) if (!out.some((q) => q.name === c.name || (q.sample!.page !== p.page && alike(q, c, 3)))) out.push(c);
  const more: (SheetColor & { area: number; count: number })[] = [];
  for (const p of pages) {
    const shapes = outlinesOn(p.sheet, { least: 5, most: 1500 }).sort((a, b) => wide(b.box) * high(b.box) - wide(a.box) * high(a.box)).slice(0, 600);
    for (const { pts, box } of shapes) {
      const c = colorIn(p.look, pts, p.sheet);
      if (!c || c.rgb.every((v) => v > 244) || c.rgb.every((v) => v < 40)) continue;
      const known = more.find((q) => alike(q, c));
      if (known) {
        known.count++;
        known.area += wide(box) * high(box);
      } else more.push({ name: null, ...c, area: wide(box) * high(box), count: 1 });
    }
  }
  for (const { area: _a, count, ...c } of more.sort((a, b) => b.area - a.area)) if (count > 1 && out.length < 24 && !out.some((q) => alike(q, c))) out.push(byCode(c));
  return out;
}

/** The color at a place someone points to: that of the smallest shape there, or of the spot itself. */
export function colorAt(p: CutPage, at: Vec2): SheetColor | null {
  const spot = (r: number) => [{ x: at.x - r, y: at.y - r }, { x: at.x + r, y: at.y - r }, { x: at.x + r, y: at.y + r }, { x: at.x - r, y: at.y + r }];
  const here = colorIn(p.look, spot(1.5), p.sheet);
  const shapes = outlinesOn(p.sheet, { least: 3, most: 1500 }).filter(({ box }) => at.x > box.minX && at.x < box.maxX && at.y > box.minY && at.y < box.maxY).sort((a, b) => wide(a.box) * high(a.box) - wide(b.box) * high(b.box));
  const whole = shapes.length ? colorIn(p.look, shapes[0].pts, p.sheet) : null;
  const c = whole && (!here || alike(whole, here, 40)) ? whole : here;
  if (!c) return null;
  const named = colorKey(p).filter((k) => alike(k, c)).sort((a, b) => off(a, c) - off(b, c))[0];
  return named ?? byCode({ name: null, ...c });
}
/**
 * A color without a name goes by its code, and a job knows it by nothing else. So the window counts with exactly what the code
 * says too: browsers paint a page a little differently, and the shade read from the pixels could give another list than the job.
 */
const byCode = (c: SheetColor): SheetColor => ({ ...c, ...ofCode(hexOf(c.rgb))! });
const ofCode = (ask: string): Pick<SheetColor, "rgb" | "spread"> | null => {
  const hex = /^#?([0-9a-f]{6})$/i.exec(ask.trim());
  return hex && { rgb: [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as Rgb, spread: 12 };
};
const off = (a: { rgb: Rgb }, b: { rgb: Rgb }) => a.rgb.reduce((s, v, i) => s + Math.abs(v - b.rgb[i]), 0);

// ---- The list ----

/** A length written on the page. */
interface Said {
  at: Vec2;
  v: number;
  h: number;
}
const lengthsOf = (texts: SheetText[], units: SheetUnits): Said[] =>
  texts.flatMap((t) => {
    const v = lengthIn(t.text, units);
    return v === null ? [] : [{ at: t.c, v, h: t.h }];
  });
/** A panel's own axes: its middle, how it is turned, and its size along them, in points. */
interface Frame {
  c: Vec2;
  angle: number;
  w: number;
  h: number;
  /** How high its ends are when they are plumb on a slope: more than `h`, which is square to the slope. */
  plumb?: number;
}
const upright = (b: Box): Frame => ({ c: mid(b), angle: 0, w: wide(b), h: high(b) });
/** Whether a length stands over the middle of a panel and close to it, as the text of a dimension from edge to edge does. How far away, or null. */
function over(s: Said, f: Frame, up: boolean): number | null {
  const [dx, dy, cos, sin] = [s.at.x - f.c.x, s.at.y - f.c.y, Math.cos(f.angle), Math.sin(f.angle)];
  const [x, y] = [dx * cos + dy * sin, dy * cos - dx * sin];
  const [lo, hi, a, c, along, cross] = up ? [-f.h / 2, f.h / 2, -f.w / 2, f.w / 2, y, x] : [-f.w / 2, f.w / 2, -f.h / 2, f.h / 2, x, y];
  const far = Math.max(0, a - cross, cross - c);
  return Math.abs(along - (lo + hi) / 2) < Math.max(1, Math.min(0.06 * (hi - lo), 0.6 * s.h)) && far < 80 ? far : null;
}

/** The scale that most lengths over the middle of an outline agree on. Texts by chance over something else spread out, true ones pile up. */
function scaleOfOutlines(p: Scaled, said: Said[]): { value: number; agree: number; of: number } | null {
  const seen = new Set<string>();
  const ratios: number[] = [];
  for (const { box } of outlinesOn(p.sheet, { least: 4, most: 1500 })) {
    const key = [box.minX, box.minY, box.maxX, box.maxY].map(Math.round).join();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const s of said) for (const up of [false, true]) {
      const span = up ? high(box) : wide(box);
      if (span < 15 || over(s, upright(box), up) === null) continue;
      const v = s.v / span / POINT_MM;
      if (!p.scales.length || p.scales.some((k) => v > 0.8 * k && v < 1.25 * k)) ratios.push(v);
    }
  }
  ratios.sort((a, b) => a - b);
  const best = (v: number[]) => {
    let top = { from: 0, n: 0 };
    let j = 0;
    v.forEach((q, i) => {
      while (j < v.length && v[j] <= q * 1.008) j++;
      if (j - i > top.n) top = { from: i, n: j - i };
    });
    return top;
  };
  const top = best(ratios);
  const value = ratios[top.from + (top.n >> 1)];
  const rest = best(ratios.filter((v) => Math.abs(v / value - 1) > 0.012));
  return top.n >= 5 && top.n >= 2 * rest.n ? { value, agree: top.n, of: top.n + rest.n } : null;
}

/** The scale as exactly as the page tells it: a tenth of a percent is an eighth of an inch on a long panel. `named` is the one written on it. */
function closely(p: Scaled, texts: SheetText[], said: Said[], units: SheetUnits, about: number, named?: number): number {
  const pairs = readDims(p.sheet, texts, about, units).dims.map((d) => ({ v: d.value / (d.b - d.a) / POINT_MM, span: d.b - d.a }));
  for (const { box } of outlinesOn(p.sheet, { least: 4, most: 1500 })) for (const s of said) for (const up of [false, true]) {
    const span = up ? high(box) : wide(box);
    if (Math.abs(s.v / span / POINT_MM / about - 1) < 0.01 && (over(s, upright(box), up) ?? 99) < 40) pairs.push({ v: s.v / span / POINT_MM, span });
  }
  // Long ones tell it best, as lines are rounded by the same bit whatever their length.
  const good = pairs.filter((q) => Math.abs(q.v / about - 1) < 0.01 && q.span > 20).sort((a, b) => a.v - b.v);
  const half = good.reduce((t, q) => t + q.span, 0) / 2;
  let sum = 0;
  const middle = good.find((q) => (sum += q.span) >= half)?.v;
  if (middle === undefined || good.length < 12) return named ?? about;
  return named !== undefined && Math.abs(middle / named - 1) < 0.0015 ? named : middle;
}

interface Framed {
  frame: Frame;
  /** From the lower left of the frame, in points, straightened. */
  ring: Vec2[];
  /** How much its long sides climb, for a panel on a slope with plumb ends. */
  slope?: number;
}
/** The axes a panel is measured along: level and plumb, or along its longest side when it lies on a slope. */
export function framed(ring: Vec2[]): Framed {
  const side = ring.map((p, i) => { const q = ring[(i + 1) % ring.length]; return { p, q, l: dist(p, q), a: Math.atan2(q.y - p.y, q.x - p.x) }; });
  const square = (a: number) => Math.min(Math.abs(Math.sin(a)), Math.abs(Math.cos(a))) < 0.012;
  const b = boxOf(ring);
  const plain: Framed = { frame: upright(b), ring: ring.map((p) => ({ x: p.x - b.minX, y: p.y - b.minY })) };
  const skew = side.filter((s) => !square(s.a));
  if (!skew.length) return plain;
  const plumb = side.filter((s) => Math.abs(Math.cos(s.a)) < 0.012);
  if (ring.length === 4 && plumb.length === 2 && skew.length === 2 && Math.abs(plumb[0].l - plumb[1].l) < 0.3) {
    // Its length along the slope. Its height is square to that, as a shop cuts it and as the panels beside it with square ends have it.
    const [w, h] = [(skew[0].l + skew[1].l) / 2, (plumb[0].l + plumb[1].l) / 2];
    const low = skew.find((s) => s.q.x > s.p.x) ?? skew[0];
    const angle = Math.atan2(low.q.y - low.p.y, low.q.x - low.p.x);
    // Across the slope it is as wide as the ends are apart.
    const lean = h * Math.sin(angle);
    const [hx, hy] = [lean, h * Math.cos(angle)];
    const left = Math.min(0, hx);
    return { frame: { c: mid(b), angle, w, h: hy, plumb: h }, ring: [{ x: -left, y: 0 }, { x: w - left, y: 0 }, { x: w + hx - left, y: hy }, { x: hx - left, y: hy }], slope: angle };
  }
  const long = side.reduce((p, q) => (q.l > p.l ? q : p));
  if (square(long.a) || plumb.length === 2) return plain;
  let angle = long.a;
  while (angle > Math.PI / 4) angle -= Math.PI / 2;
  while (angle < -Math.PI / 4) angle += Math.PI / 2;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const turned = ring.map((p) => ({ x: p.x * cos + p.y * sin, y: p.y * cos - p.x * sin }));
  const t = boxOf(turned);
  const c = mid(t);
  return { frame: { c: { x: c.x * cos - c.y * sin, y: c.x * sin + c.y * cos }, angle, w: wide(t), h: high(t) }, ring: turned.map((p) => ({ x: p.x - t.minX, y: p.y - t.minY })) };
}

/** A piece while its size is being worked out. */
interface Found extends CutPiece {
  drawn: [number, number];
  dims: [number | null, number | null];
  own: Framed;
  r: Read;
  fix?: CutFix;
  /** Drawn as the boards of its wall are, however little of it shows. */
  board?: true;
  /** It is drawn with ribs. */
  ribbed?: true;
  crossed?: true;
  /** The box of all panels side by side with the same height, and of those above each other with the same width. */
  row?: [Box | null, Box | null];
}

const cutAcross = (p: Found, whole: Box) => (wide(whole) - wide(p.box) > high(whole) - high(p.box) ? 0 : 1);
/** Whether a written size fits the whole outline of a panel that is partly covered, and none fits what shows of it. */
function settled(p: Found, ring: Vec2[]): boolean {
  const box = boxOf(ring);
  const i = cutAcross(p, box);
  return p.dims[i] === null && written(p.r, box, upright(box), i === 1) !== null;
}

/** Something is drawn over a side of it. Where a written size settles its whole outline that counts, else what shows. */
function covered(p: Found, ring: Vec2[], sure: Box[]) {
  const box = boxOf(ring);
  const i = cutAcross(p, box);
  const [lo, hi] = i ? (["minY", "maxY"] as const) : (["minX", "maxX"] as const);
  if (p.dims[i] === null && sure.some((b) => Math.abs(b[lo] - box[lo]) < 0.12 && Math.abs(b[hi] - box[hi]) < 0.12)) {
    const own = framed(ring);
    Object.assign(p, { ring, box, own, dims: [written(p.r, box, own.frame, false, ring), written(p.r, box, own.frame, true, ring)], drawn: [own.frame.w * p.r.K, own.frame.h * p.r.K], doubt: "Something is drawn over a part of it. A size on the sheet fits its whole outline, and that is counted." });
  } else if ([wide(box) - wide(p.box), high(box) - high(p.box)].every((v) => v * p.r.K < 38)) {
    // Under 1 1/2": a trim or the panel around the corner laps over its edge.
    const own = framed(ring);
    Object.assign(p, { ring, box, own, dims: [written(p.r, box, own.frame, false, ring), written(p.r, box, own.frame, true, ring)], drawn: [own.frame.w * p.r.K, own.frame.h * p.r.K], doubt: "Something laps a little over its edge. Its outline goes on beneath, and the whole of it is counted." });
  } else p.doubt = `Something is drawn over a part of it. Its outline goes on beneath, to ${[wide(box), high(box)].map((v) => { const step = p.r.units === "in" ? 25.4 / 8 : 1; return lengthText(Math.round((v * p.r.K) / step) * step, p.r.units); }).join(" x ")}. What shows is counted.`;
}

/** The dimensions that some lines on the page fit, by where their texts stand. */
function fitting(dims: SheetDim[], K: number): (s: Said) => boolean {
  return (s) => dims.some((d) => Math.abs(d.value - s.v) < 0.1 && Math.abs(d.value - (d.b - d.a) * K) < 0.5 * K && Math.abs((d.up ? s.at.y : s.at.x) - (d.a + d.b) / 2) < 0.5 * (d.b - d.a) + 2 * s.h && Math.abs((d.up ? s.at.x : s.at.y) - d.at) < 2.5 * s.h);
}

/** How far a written size can be from the drawn one when both mean the same, mm. */
const rounded = (r: Read) => Math.min(COARSE * r.K, r.off * r.K + (r.units === "in" ? 25.4 / 16 : 2.5));
/** Whether a panel's written size in the list is another one than its lines show. */
const unlike = (p: Found, i: 0 | 1) => p.written[i] && Math.abs((i ? p.height : p.width) - p.drawn[i]) > (p.r.off < COARSE ? Math.max(rounded(p.r), p.r.units === "in" ? 4.4 : 2.5) : 0.6 * p.r.K);

/** A size written over the middle of a panel, or of its row, that is close to what is drawn and not it. */
function misfit(p: Found, i: 0 | 1): number | null {
  const drawn = p.drawn[i];
  const ends = i && p.own.frame.plumb ? p.own.frame.plumb * p.r.K : null;
  const near = (f: Frame, far: number) => p.r.said.filter((q) => { if (ends !== null && Math.abs(q.v - ends) <= slack(ends, p.r.scale)) return false; const off = Math.abs(q.v - drawn); return off < 0.1 * drawn && off > 0.2 * p.r.K && (over(q, f, i === 1) ?? 99) < far && !p.r.fits(q); }).map((q) => q.v);
  const all = [...near(p.own.frame, 30), ...(p.row?.[i] ? near(upright(p.row[i]!), 40) : [])];
  return all.sort((a, b) => Math.abs(a - drawn) - Math.abs(b - drawn))[0] ?? null;
}

/** Another size written right at a panel than the one in the list, that no lines explain. */
function second(p: Found, i: 0 | 1): number | null {
  const v = i ? p.height : p.width;
  const joint = p.r.joint * p.r.K;
  return p.r.said.find((q) => { const off = Math.abs(q.v - v); return off > 2.5 && off < 0.05 * v && Math.abs(off - joint) > 1.6 && (over(q, p.own.frame, i === 1) ?? 99) < 30 && !p.r.fits(q); })?.v ?? null;
}

/**
 * Dimensions beside panels that don't end where the panels do: copied from another wall, or the panels were changed later.
 * Only those that are nearly as long as the panel next to them; others are for doors, piers and whole walls.
 */
function beside(r: Read, ps: Found[]): { p: Found; i: 0 | 1; v: number; why: string }[] {
  const plain = ps.filter((p) => !p.out && !p.own.frame.angle);
  return r.dims.flatMap((d) => {
    if (!d.inside) return [];
    const [lo, hi, a, b] = d.up ? (["minY", "maxY", "minX", "maxX"] as const) : (["minX", "maxX", "minY", "maxY"] as const);
    const far = (p: Found) => Math.max(0, p.box[a] - d.at, d.at - p.box[b]);
    const near = plain.filter((p) => far(p) < 90);
    const ends = (v: number) => near.some((p) => Math.abs(p.box[lo] - v) < 1 || Math.abs(p.box[hi] - v) < 1);
    if (ends(d.a) && ends(d.b)) return [];
    const i = d.up ? 1 : 0;
    const p = near.filter((p) => { const off = Math.abs(d.value - p.drawn[i]); return far(p) < 40 && Math.min(d.b, p.box[hi]) - Math.max(d.a, p.box[lo]) > 0.6 * Math.max(d.b - d.a, p.box[hi] - p.box[lo]) && off < 0.15 * p.drawn[i] && off > rounded(r); }).sort((p, q) => far(p) - far(q))[0];
    return p ? [{ p, i, v: d.value, why: "This size is written beside it, but its line doesn't end where the panel does." }] : [];
  });
}

/** Panels in a row share their height, and those above each other their width: a dimension at the end of a row is for all of it. */
function alongRows(ps: Found[]) {
  for (const i of [0, 1] as const) {
    const [lo, hi, a, b] = i ? (["minY", "maxY", "minX", "maxX"] as const) : (["minX", "maxX", "minY", "maxY"] as const);
    const plain = ps.filter((p) => !p.own.frame.angle).sort((p, q) => p.box[a] - q.box[a]);
    const seen = new Set<Found>();
    for (const first of plain) {
      if (seen.has(first)) continue;
      seen.add(first);
      const row = [first];
      let end = first.box[b];
      for (const q of plain) {
        if (seen.has(q) || q.box[a] < end - 0.5) continue;
        if (q.box[a] > end + 3 * first.r.joint + 1) break;
        if (Math.abs(q.box[lo] - first.box[lo]) > 0.12 || Math.abs(q.box[hi] - first.box[hi]) > 0.12) continue;
        row.push(q);
        seen.add(q);
        end = q.box[b];
      }
      if (row.length < 2 || row.every((p) => p.dims[i] !== null)) continue;
      const box = boxOf(row.flatMap((p) => p.ring));
      for (const p of row) (p.row ??= [null, null])[i] = box;
      const told = row.map((p) => p.dims[i]).filter((v) => v !== null);
      const v = told.length ? told.sort((x, y) => told.filter((q) => q === y).length - told.filter((q) => q === x).length)[0] : written(first.r, box, upright(box), i === 1);
      for (const p of row) p.dims[i] ??= v;
    }
    // Further along, between the same two lines, it is the same size as well.
    const told = plain.filter((p) => p.dims[i] !== null);
    const fair = (p: Found, v: number) => Math.abs(v - p.drawn[i]) < 0.03 * p.drawn[i];
    for (const p of plain) if (p.dims[i] === null) p.dims[i] = told.find((q) => Math.abs(q.box[lo] - p.box[lo]) < 0.12 && Math.abs(q.box[hi] - p.box[hi]) < 0.12 && fair(p, q.dims[i]!))?.dims[i] ?? null;
    // The same size is written at every panel of a row, and the lines of some are further off than those of the others.
    const [from, to] = i ? (["minX", "maxX"] as const) : (["minY", "maxY"] as const);
    for (const p of plain) if (p.dims[i] === null) {
      const v = p.r.said.filter((q) => fair(p, q.v) && !p.r.fits(q) && (over(q, p.own.frame, i === 1) ?? 99) < 40).sort((q, s) => Math.abs(q.v - p.drawn[i]) - Math.abs(s.v - p.drawn[i]))[0]?.v;
      if (v !== undefined && told.filter((q) => Math.abs(q.dims[i]! - v) < 0.1 && Math.abs(q.box[from] - p.box[from]) < 0.12 && Math.abs(q.box[to] - p.box[to]) < 0.12).length > 1) p.dims[i] = v;
    }
  }
}

/** Color inside a picture that has other things in it too, without lines of its own: the logo in a title block, a photo. */
function inLogo(page: SheetPage, fs: Face[]): boolean {
  if (fs.length > 6 || fs.some((f) => f.own)) return false;
  const b = boxOf(fs.flatMap((f) => f.ring));
  const area = fs.reduce((s, f) => s + Math.abs(ringArea(f.ring)), 0);
  return (page.pictures ?? []).some((p) => { const q = boxOf(p); return b.minX > q.minX - 1 && b.maxX < q.maxX + 1 && b.minY > q.minY - 1 && b.maxY < q.maxY + 1 && area < 0.6 * Math.abs(ringArea(p)); });
}

/** Two kinds of panels in one color: boards laid in rows, and others several times as wide. The areas of each. */
function twoKinds(areas: CutArea[], pieces: CutPiece[]): { boards: CutArea[]; large: CutArea[]; size: number } | null {
  const short = (p: CutPiece) => Math.min(p.width, p.height);
  const of = areas.filter((a) => !a.out).map((a) => { const v = pieces.filter((p) => !p.out && p.area === a.letter).map(short).sort((x, y) => x - y); const mid = v[v.length >> 1] ?? 0; return { a, n: v.length, mid, even: v.filter((x) => Math.abs(x - mid) < 0.05 * mid).length }; }).filter((q) => q.n);
  const main = [...of].sort((p, q) => q.n - p.n)[0];
  // Boards in rows are all as high.
  if (!main || main.n < 20 || main.even < 0.7 * main.n) return null;
  const large = of.filter((q) => q.mid > 2.5 * main.mid);
  return large.length ? { boards: of.filter((q) => !large.includes(q)).map((q) => q.a), large: large.map((q) => q.a), size: main.mid } : null;
}

/** Panels whose outlines share more than an inch both ways, so that both can't be right. */
function overOneAnother(ps: Found[]): Set<Found> {
  const out = new Set<Found>();
  const least = (p: Found) => 25.4 / p.r.K;
  const order = ps.filter((p) => !p.out).sort((a, b) => a.box.minX - b.box.minX);
  order.forEach((p, i) => {
    for (let j = i + 1; j < order.length && order[j].box.minX < p.box.maxX - least(p); j++) {
      const q = order[j];
      if (Math.min(p.box.maxY, q.box.maxY) - Math.max(p.box.minY, q.box.minY) < least(p) || Math.min(p.box.maxX, q.box.maxX) - q.box.minX < least(p)) continue;
      const both = booleanPolygons([p.ring], [q.ring], "intersect").map(boxOf);
      if (both.some((b) => wide(b) > least(p) && high(b) > least(p))) out.add(p).add(q);
    }
  });
  return out;
}

/** Bits of the color too small for a panel: the edge of a gray letter, a hinge. One that is in line with a panel beside it is a cut piece. */
function specks(ps: Found[], all: Found[]) {
  for (const p of ps) {
    const [short, long] = [Math.min(...p.drawn), Math.max(...p.drawn)];
    if (!(long < 150 || short < 64) || p.board) continue;
    // Both ways this small, it is no panel, in line with one or not.
    if (short < 50 && long < 75) {
      Object.assign(p, { out: true, doubt: p.r.units === "in" ? SLIVER_IN : SLIVER_MM });
      continue;
    }
    const reach = 2 * p.r.joint + 0.8;
    const beside = all.some((q) => {
      if (q === p || q.drawn[0] * q.drawn[1] < 2 * p.drawn[0] * p.drawn[1] || Math.max(...q.drawn) < 150) return false;
      const level = Math.abs(q.box.minY - p.box.minY) < 0.6 && Math.abs(q.box.maxY - p.box.maxY) < 0.6;
      // The end of a row beyond a window: exactly as high as the boards of that row.
      if (q.area === p.area && Math.abs(q.box.minY - p.box.minY) < 0.12 && Math.abs(q.box.maxY - p.box.maxY) < 0.12) return true;
      const plumb = Math.abs(q.box.minX - p.box.minX) < 0.6 && Math.abs(q.box.maxX - p.box.maxX) < 0.6;
      const [x, y] = [Math.max(q.box.minX - p.box.maxX, p.box.minX - q.box.maxX), Math.max(q.box.minY - p.box.maxY, p.box.minY - q.box.maxY)];
      // Cut low by a window beneath or above it: one side still runs on along the board next to it.
      const [row, column] = [["minY", "maxY"], ["minX", "maxX"]].map((e) => (e as (keyof Box)[]).some((v) => Math.abs(q.box[v] - p.box[v]) < 0.12) && short > 38 && long > 250);
      return ((level || row) && Math.abs(x) < reach && y < 0) || ((plumb || column) && Math.abs(y) < reach && x < 0);
    });
    if (beside) continue;
    p.out = true;
    p.doubt = SPECK;
  }
}

interface Read {
  units: SheetUnits;
  page: CutPage;
  texts: SheetText[];
  dims: SheetDim[];
  said: Said[];
  /** Places of texts that look like a size and can't be read as one. */
  blurred: Said[];
  /** Mm of the building for a point of paper. */
  K: number;
  scale: number;
  faces: Face[];
  loose: { box: Box; area: number }[];
  joint: number;
  /** Whether a written length is that of lines on the page. */
  fits(s: Said): boolean;
  /** The dimensions that run along a slope, read with the page turned until that slope is level. One for each slope met. */
  turned: Turned[];
  /** How far a length of its lines can be off because the program that made the PDF rounded them, in points. */
  off: number;
}

/** A length between two lines is off by no more than this where a page doesn't tell, in points. */
const COARSE = 0.2;
/**
 * How far a drawn length can be off, in points. Programs that make PDFs put all points on a fine grid, and its step shows in
 * the smallest distances between them. Sizes that are further apart than that are drawn as different sizes.
 */
export function lineError(page: SheetPage): number {
  const steps = (["x", "y"] as const).map((k) => {
    const v = Float64Array.from(page.shapes.flatMap((s) => (s.curved ? [] : s.pts.map((p) => p[k])))).sort();
    const gaps: number[] = [];
    for (let i = 1; i < v.length; i++) if (v[i] - v[i - 1] > 0.002) gaps.push(v[i] - v[i - 1]);
    if (gaps.length < 200) return null;
    gaps.sort((a, b) => a - b);
    const step = gaps[Math.floor(gaps.length / 20)];
    // Two grids on one page, as with a sheet put together from several files, don't show how coarse either one is.
    return gaps.filter((g) => Math.abs(g / step - Math.round(g / step)) < 0.15).length > 0.9 * gaps.length ? step : null;
  });
  return steps.some((v) => v === null) ? COARSE : Math.min(COARSE, Math.max(0.02, 1.4 * Math.max(...(steps as number[]))));
}

/** What was read from a page, by color. Leaving an area or a panel out needs no new reading, also when all colors are counted. */
const lastRead = new WeakMap<CutPage, Map<string, { got: Read | null; checks: CutCheck[] }>>();
/** More than a color key has, so that a page never holds all that was ever pointed at. */
const KEPT = 16;
function read(p: CutPage, color: SheetColor, scale: number | undefined, units: SheetUnits, checks: CutCheck[], must: boolean): Read[] {
  const key = JSON.stringify([color.rgb, color.spread, scale, units, must]);
  const kept = lastRead.get(p) ?? new Map<string, { got: Read | null; checks: CutCheck[] }>();
  lastRead.set(p, kept);
  let last = kept.get(key);
  if (!last) {
    const told: CutCheck[] = [];
    last = { got: readAnew(p, color, scale, units, told, must), checks: told };
    if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
    kept.set(key, last);
  }
  // A page without this color, like a cover sheet, needs no word about its scale.
  if (!last.got) return [];
  checks.push(...last.checks);
  return [last.got];
}

const near = (a: number, b: number) => Math.abs(a / b - 1) < 0.012;
/**
 * The scale of a page. `told` is what its written sizes agree on, null when too few could be read; `named` are those written on
 * it. `scale` comes from the sizes, else it is the only one named, else it is missing. `texts` are those of `joinTexts`, and
 * `units` are those of all pages together.
 */
export function pageScale(p: Scaled, texts: SheetText[], units: SheetUnits): { scale?: number; told: { value: number; agree: number; of: number } | null; named: number[] } {
  const said = lengthsOf(texts, units);
  const told = readDims(p.sheet, texts, undefined, units).scale ?? scaleOfOutlines(p, said);
  const named = [...new Set(p.scales)];
  const scale = told ? closely(p, texts, said, units, told.value, named.find((v) => near(v, told.value))) : named.length === 1 ? named[0] : undefined;
  return { ...(scale === undefined ? {} : { scale }), told, named };
}

function readAnew(p: CutPage, color: SheetColor, given: number | undefined, units: SheetUnits, checks: CutCheck[], must: boolean): Read | null {
  const texts = joinTexts(p.sheet.texts);
  const said = lengthsOf(texts, units);
  const { told, named, scale: own } = pageScale(p, texts, units);
  let scale = given;
  const facesAt = (K: number) => colorFaces(p.sheet, p.look, color, texts, { least: LEAST / K, most: MAX_PANEL / K });
  // The samples of the color key are no panels.
  const samples = colorKey(p).map((k) => k.sample!.box);
  const isSample = (b: Box) => samples.some((s) => dist(mid(s), mid(b)) < 3 && Math.abs(wide(s) - wide(b)) < 4);
  const ratio = (v: number) => `1:${+v.toFixed(1)}`;
  if (scale === undefined) {
    scale = own;
    if (scale === undefined && !must && !facesAt(64 * POINT_MM).faces.some((f) => !isSample(f.box))) return null;
    if (scale === undefined) throw new CutListProblem(`Page ${p.page}: ${named.length ? "the page names several scales, and" : "no scale is written on the page, and"} too few dimensions could be read to tell which one is right. Give the scale.`);
    if (!told) checks.push({ kind: "scale", unsure: "page", page: p.page, text: `Page ${p.page}: too few dimensions could be read to check the scale. ${ratio(scale)} is what the page says. Measure one known size before you use the list.` });
    else if (named.length && !named.some((v) => near(v, scale!))) checks.push({ kind: "scale", page: p.page, text: `Page ${p.page} says ${named.map(ratio).join(" and ")}, but its written sizes fit ${ratio(scale)} (${told.agree} of ${told.of} agree). It was probably printed smaller or larger than it was drawn. ${ratio(scale)} was used.` });
  } else if (told && !near(told.value, scale)) checks.push({ page: p.page, text: `Page ${p.page} was read at the scale you gave, ${ratio(scale)}, but its written sizes fit ${ratio(told.value)}.` });
  const K = scale * POINT_MM;
  const found = facesAt(K);
  const [faces, loose] = [found.faces.filter((f) => !isSample(f.box)), found.loose.filter((l) => !isSample(l.box))];
  if (!faces.length && !loose.length && !must) return null;
  if (p.sheet.more) checks.push({ unsure: "page", page: p.page, text: `Page ${p.page} has more lines than could be read. Panels can be missing.` });
  const dims = readDims(p.sheet, texts, scale, units).dims;
  const turned: Turned[] = [];
  const level = fitting(dims, K);
  const fits = (q: Said) => level(q) || turned.some((t) => t.fits({ ...q, at: spin(q.at, -t.angle) }));
  return { units, page: p, texts, dims, fits, turned, off: lineError(p.sheet), said, blurred: units === "in" ? texts.filter((t) => /^[\d\s/"”″+-]+$/.test(t.text) && /\d\/\d/.test(t.text) && lengthIn(t.text, units) === null).map((t) => ({ at: t.c, v: 0, h: t.h })) : [], K, scale, faces, loose, joint: found.joint };
}

/** Panels near to each other are one area. */
export function together(boxes: Box[], reach: number): number[] {
  const of = boxes.map((_, i) => i);
  const root = (i: number): number => (of[i] === i ? i : (of[i] = root(of[i])));
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].minX - boxes[b].minX);
  const open: number[] = [];
  for (const i of order) {
    const b = boxes[i];
    for (let j = open.length - 1; j >= 0; j--) {
      const q = boxes[open[j]];
      if (q.maxX + reach < b.minX) open.splice(j, 1);
      else if (q.minY - reach < b.maxY && q.maxY + reach > b.minY) of[root(open[j])] = root(i);
    }
    open.push(i);
  }
  return boxes.map((_, i) => root(i));
}

/** Sizes a hair apart are one size. The one most of them have comes first and takes all within `tol` of it, then the next. For each value the group it is in. */
function groups(values: number[], tol: number): number[] {
  let order = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(values.length);
  for (let g = 0; order.length; g++) {
    let [from, most] = [0, 0];
    for (let i = 0, j = 0; i < order.length; i++) {
      while (j < order.length && values[order[j]] - values[order[i]] <= tol) j++;
      if (j - i > most) [from, most] = [i, j - i];
    }
    const middle = values[order[from + (most >> 1)]];
    const mine = (i: number) => Math.abs(values[i] - middle) <= tol;
    for (const i of order) if (mine(i)) out[i] = g;
    order = order.filter((i) => !mine(i));
  }
  return out;
}

/**
 * Panels by a length of them that is drawn alike, each on its page first: sizes that differ by more than the lines are rounded
 * are not the same. From page to page the scales are a little off too, by about a thousandth.
 */
function drawnAlike(ps: Found[], i: 0 | 1): Found[][] {
  type Set1 = { of: Found[]; at: number; pages: Set<number> };
  const all: Set1[] = [];
  for (const r of new Set(ps.map((p) => p.r))) {
    // A size along a slope says nothing about a level panel that happens to be nearly as large.
    const mine = ps.filter((p) => p.r === r).map((p) => ({ p, v: p.drawn[i] + (p.own.frame.angle ? 1e6 : 0) }));
    const tol = 0.75 * r.off * r.K;
    const by = new Map<number, typeof mine>();
    const no = groups(mine.map((q) => q.v), tol);
    mine.forEach((q, j) => (by.get(no[j]) ?? by.set(no[j], []).get(no[j])!).push(q));
    // One size can lie across two groups when its values run on without a break.
    const runs: (typeof mine)[] = [];
    for (const g of [...by.values()].map((v) => v.sort((a, b) => a.v - b.v)).sort((a, b) => a[0].v - b[0].v)) {
      const last = runs.at(-1);
      if (last && g[0].v - last.at(-1)!.v <= tol && g.at(-1)!.v - last[0].v <= Math.max(2 * tol, r.units === "in" ? 25.4 / 8 : 1)) last.push(...g);
      else runs.push(g);
    }
    for (const g of runs) all.push({ of: g.map((q) => q.p), at: g[g.length >> 1].v, pages: new Set([r.page.page]) });
  }
  const out: Set1[] = [];
  for (const g of all.sort((a, b) => b.of.length - a.of.length)) {
    const near = out.filter((q) => ![...g.pages].some((k) => q.pages.has(k)) && Math.abs(q.at - g.at) < 0.75 * Math.max(...[q, g].map((s) => s.of[0].r.off * s.of[0].r.K)) + 0.001 * (g.at % 1e6)).sort((a, b) => Math.abs(a.at - g.at) - Math.abs(b.at - g.at))[0];
    if (near) {
      near.of.push(...g.of);
      for (const k of g.pages) near.pages.add(k);
    } else out.push(g);
  }
  return out.map((g) => g.of);
}

/**
 * Boards come in one length, and whole ones lie all over a wall. A few of them come out a hair shorter or longer where the
 * program that drew the sheet rounded its joints. Nobody cuts that off a board, so they are whole ones too. Gives how many.
 */
function wholeBoards(sets: Found[][], i: 0 | 1): { sets: Found[][]; off: Found[] } {
  const all = sets.reduce((s, q) => s + q.length, 0);
  const at = (q: Found[]) => q.reduce((s, p) => s + p.drawn[i], 0) / q.length;
  const main = sets.reduce((a, q) => (q.length > a.length ? q : a), sets[0]);
  const across = main?.map((p) => p.drawn[1 - i]).sort((a, b) => a - b) ?? [];
  const usual = across[across.length >> 1];
  if (!main || main.length < 20 || main.length < 0.2 * all || at(main) < 5 * usual || across.filter((v) => Math.abs(v - usual) < 3).length < 0.7 * main.length) return { sets, off: [] };
  const close = sets.filter((q) => q !== main && !q[0].own.frame.angle === !main[0].own.frame.angle && Math.abs(at(q) - at(main)) < 25.4 / 8);
  return { sets: [[...main, ...close.flat()], ...sets.filter((q) => q !== main && !close.includes(q))], off: close.flat() };
}

/** Whether a color is the one that words or #rrggbb mean. */
const called = (c: SheetColor): SheetColor[] => [c, ...(c.also ?? []).map((name) => ({ ...c, name }))];
const isColor = (c: SheetColor, words: string) => (/^#[0-9a-f]{6}$/i.test(words.trim()) ? alike(colorNamed([], words)[0], c) : colorNamed(called(c), words).length > 0);
const namedOn = (pages: CutPage[]) => pages.filter((p) => !unreadable(p.sheet)).flatMap(colorKey);
/** Whether words mean this color, and other colors of the color key that they fit as well. A whole name fits only its own. */
function meant(c: SheetColor, words: string, names: SheetColor[]): { mine: boolean; others: SheetColor[] } {
  if (!isColor(c, words) || /^#/.test(words)) return { mine: isColor(c, words), others: [] };
  const own = called(c);
  const fit = colorNamed([...own, ...names.filter((q) => !own.some((m) => m.name === q.name))], words);
  return { mine: fit.some((q) => own.includes(q)), others: fit.filter((q) => !own.includes(q)) };
}
const bothFit = (c: SheetColor, words: string, others: SheetColor[]) => `"${words}" fits ${[c, ...others].slice(0, 3).map((q) => `"${q.name}"`).join(" and ")}.`;

/** What was given for this color goes before what was given for all. */
/**
 * Gives areas the title of the elevation they are part of. It stands below the drawing, mostly at its left or middle, so one
 * that starts to the right of an area belongs to the next drawing.
 */
export function nameWalls(areas: (Pick<CutArea, "box" | "title"> & Partial<Pick<CutArea, "out">>)[], p: Pick<CutPage, "sheet">) {
  const titles = joinTexts(p.sheet.texts).filter((t) => Math.abs(t.angle) < 0.05 && /\bELEVATIONS?\b/i.test(t.text) && /[a-z]{3,}.*\s.*[a-z]{3,}/i.test(t.text));
  // The same words small are a remark that points to one.
  const large = 0.8 * Math.max(0, ...titles.map((t) => t.h));
  for (const a of areas) {
    if (a.out) continue;
    const off = (t: SheetText) => Math.max(0, a.box.minX - t.c.x) + a.box.minY - t.c.y;
    const below = titles.filter((t) => t.h >= large && t.c.y < a.box.minY);
    const best = below.filter((t) => t.c.x <= a.box.maxX).sort((q, t) => off(q) - off(t))[0] ?? (below.length === 1 ? below[0] : undefined);
    if (best) a.title = best.text.replace(/\s+/g, " ").trim();
  }
}

function extrasFor(o: CutListOptions, pages: CutPage[], color: SheetColor, checks: CutCheck[]): { fold: CutFold | null; waste: number | null; stock: CutStock | null; hardware: CutHardware } {
  const names = namedOn(pages);
  const mine = (o.fixes?.extras ?? []).filter((e) => {
    if (e.color === undefined) return false;
    const { mine: yes, others } = meant(color, e.color, names);
    if (yes && others.length) checks.push({ unsure: "all", text: `The folded edges, waste, sheet size, profile and fasteners given for "${e.color}" were not used: ${bothFit(color, e.color, others)}` });
    return yes && !others.length;
  });
  const all = o.fixes?.extras?.find((e) => e.color === undefined);
  const pick = <K extends "fold" | "waste" | "stock">(k: K, what: string) => {
    const given = mine.filter((e) => e[k] !== undefined);
    if (o[k] === undefined && given.some((e) => JSON.stringify(e[k]) !== JSON.stringify(given[0][k]))) checks.push({ unsure: "all", text: `${what} given more than once for this color, and not the same. The last ones are in the list: those for "${given.at(-1)!.color}".` });
    return o[k] ?? given.at(-1)?.[k] ?? all?.[k] ?? null;
  };
  return { fold: pick("fold", "Folded edges were") as CutFold | null, waste: pick("waste", "Waste was") as number | null, stock: pick("stock", "A sheet size was") as CutStock | null, hardware: { ...all?.hardware, ...Object.assign({}, ...mine.map((e) => e.hardware)), ...o.hardware } };
}

/** How far a panel's folded edges reach out over the rectangle around its face. */
function reach(shape: Vec2[], fold: CutFold | null): [number, number] {
  if (!fold || shape.length < 3) return [0, 0];
  const turn = ringArea(shape) < 0 ? -1 : 1;
  // Each edge folds out square to itself, so beside a slanted one the strip also reaches sideways.
  const strips = shape.flatMap((a, i) => {
    const b = shape[(i + 1) % shape.length];
    const long = dist(a, b);
    if (long < 1e-6) return [a];
    const [x, y] = [(turn * (b.y - a.y)) / long, (turn * (a.x - b.x)) / long];
    const f = fold[Math.abs(x) > Math.abs(y) ? (x > 0 ? "right" : "left") : y > 0 ? "top" : "bottom"];
    return [a, b, { x: a.x + x * f, y: a.y + y * f }, { x: b.x + x * f, y: b.y + y * f }];
  });
  const [out, face] = [boxOf(strips), boxOf(shape)];
  return [wide(out) - wide(face), high(out) - high(face)];
}
/** Folded edges in words. */
export function foldText(f: CutFold, units: SheetUnits): string {
  if (SIDES.every((k) => f[k] === f.left && secondOf(f, k) === secondOf(f, "left"))) return f.left ? `${edgeText(f, "left", units)} on every side` : "none";
  return SIDES.map((k) => `${k} ${edgeText(f, k, units)}`).join(", ");
}
const THEN = ", then again ";
/** One side of it: 1", or 1", then again 1/2". */
export function edgeText(f: Partial<CutFold>, k: (typeof SIDES)[number], units: SheetUnits): string {
  const second = secondOf(f, k);
  return f[k] ? `${lengthText(firstOf(f, k), units)}${second ? `${THEN}${lengthText(second, units)}` : ""}` : "none";
}
/** Do these words speak of a second fold? */
export const foldsTwice = (text: string) => text.includes(THEN);

/** Panels added by hand to the pages, in this color. Words that fit two colors of the color key count for neither. */
function addedOf(fixes: CutFixes | undefined, pages: CutPage[], color: SheetColor, checks: CutCheck[]): CutAdd[] {
  const names = namedOn(pages);
  return (fixes?.added ?? []).filter((a) => {
    if (!pages.some((p) => p.page === a.page)) return false;
    const { mine, others } = meant(color, a.color, names);
    if (!mine) return false;
    if (others.length) checks.push({ page: a.page, text: `The panel added at ${panelAt(a.page, middleOf(a))} was not counted: ${bothFit(color, a.color, others)}` });
    return !others.length;
  });
}

/** Which corrections belong to which outline of a page: the one whose middle is there, else the smallest one around the place. */
function byHand(r: Read, fixes: CutFixes | undefined, used: Set<string>): [Map<Face, CutFix>, Map<Face, boolean>] {
  const [fixed, switched] = [new Map<Face, CutFix>(), new Map<Face, boolean>()];
  const find = (panel: string): Face | undefined => {
    const at = placeOf(panel)!;
    if (at.page !== r.page.page) return undefined;
    const face = r.faces.find((f) => samePanel(panelAt(at.page, mid(f.box)), panel)) ?? r.faces.filter((f) => pointInRing(at, f.ring)).sort((a, b) => wide(a.box) * high(a.box) - wide(b.box) * high(b.box))[0];
    if (face) used.add(panel);
    return face;
  };
  for (const f of fixes?.panels ?? []) {
    const face = find(f.panel);
    if (face) fixed.set(face, f);
  }
  for (const a of fixes?.areas ?? []) {
    const face = find(a.panel);
    if (face) switched.delete(face);
    if (face) switched.set(face, a.out);
  }
  return [fixed, switched];
}

/** A panel added by hand, in the area it is in or next to. */
function putIn(a: CutAdd, r: Read, areas: CutArea[]): Found {
  const c = middleOf(a);
  const [w, h] = a.box ? [a.box[2] - a.box[0], a.box[3] - a.box[1]] : [a.width! / r.K, a.height! / r.K];
  const box = { minX: c.x - w / 2, minY: c.y - h / 2, maxX: c.x + w / 2, maxY: c.y + h / 2 };
  const ring = [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }];
  const far = (b: Box) => Math.max(b.minX - box.maxX, box.minX - b.maxX, b.minY - box.maxY, box.minY - b.maxY, 0);
  let area = areas.filter((q) => q.page === a.page && far(q.box) < 900 / r.K).sort((p, q) => far(p.box) - far(q.box))[0];
  if (area) area.box = boxOf([{ x: area.box.minX, y: area.box.minY }, { x: area.box.maxX, y: area.box.maxY }, ...ring]);
  else areas.push((area = { letter: letterOf(areas.length), page: a.page, box, pieces: 0, face: 0, out: false }));
  const step = r.units === "in" ? 25.4 / 8 : 1;
  const drawn: [number, number] = [w * r.K, h * r.K];
  const size = [a.width, a.height].map((v, i) => v ?? Math.max(step, Math.round(drawn[i] / step) * step));
  return { key: panelAt(a.page, c), page: a.page, area: area.letter, ring, box, width: size[0], height: size[1], face: 0, written: [true, true], hidden: false, out: area.out, id: "", shape: [], hand: "added", drawn, dims: [null, null], own: framed(ring), r };
}

/** Does to a panel what was said by hand. */
function correct(p: Found, fix: CutFix) {
  if (fix.out) return void (p.hand = "out");
  const [w, h] = [fix.width ?? p.width, fix.height ?? p.height];
  if (!fix.width && !fix.height) return void (fix.type && !fix.keep ? 0 : (p.hand ??= "right"));
  p.read ??= [p.width, p.height];
  p.hand = "size";
  resize(p, w, h);
}
/** Its cutouts keep their size and stay at the side they are at. */
function resize(p: Found, w: number, h: number) {
  const level = p.shape.every((a, i) => { const b = p.shape[(i + 1) % p.shape.length]; return Math.abs(a.x - b.x) < 3 || Math.abs(a.y - b.y) < 3; });
  p.shape = p.shape.map((q) => (level ? { x: q.x > p.width / 2 ? q.x + w - p.width : q.x, y: q.y > p.height / 2 ? q.y + h - p.height : q.y } : { x: (q.x * w) / p.width, y: (q.y * h) / p.height }));
  [p.width, p.height] = [w, h];
  p.face = Math.abs(ringArea(p.shape));
}

/** Drawn, but not in the way the panels of its color are. Someone has to say whether it belongs to them. */
const SPECK = "Very small, and not in line with a panel beside it. Not counted.";
const SLIVER_IN = 'Smaller than 2" by 3", so probably no panel but an edge of a trim or a corner. Not counted.';
const SLIVER_MM = "Smaller than 50 by 75 mm, so probably no panel but an edge of a trim or a corner. Not counted.";
const HATCHED = "Hatched with lines, not painted in the color as the other panels are. It may be flashing or something further back. Not counted.";
/** Whether a piece was left out because it is hatched. */
export const isHatched = (p: CutPiece) => p.out && p.doubt === HATCHED;
const letterOf = (i: number): string => (i >= 26 ? letterOf(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

/** A doubt without the sizes in it, so that many panels share one line. */
export const reasonOf = (doubt: string) => doubt.replace(/ Its outline goes on .*?\. /, " ").replace(/^The sheet says both.*$/, "Two different sizes are written there. One of them is in the list.").replace(/^(The sheet says).*$/, "$1 another size than its lines do. The lines are in the list.").replace(/ end at the same place: .*? The outline/, " end at the same place. The outline").replace(/^It is written .*$/, "The written size is not the one drawn. The written one is in the list.").replace(/ Its lines say .*$/, " Its lines are in the list.");

/** A plain rectangle, without notches or slanted sides. */
export const isRect = (p: CutPiece) => p.shape.length === 4 && p.face > 0.9999 * wide(boxOf(p.shape)) * high(boxOf(p.shape));

export function makeCutList(pages: CutPage[], color: SheetColor, o: CutListOptions = {}): CutList {
  const checks: CutCheck[] = [];
  const usable = pages.filter((p) => {
    const no = unreadable(p.sheet);
    if (no && pages.length === 1) throw new CutListProblem(no);
    if (no) checks.push({ kind: "page-out", page: p.page, text: `Page ${p.page} was left out: it is a picture without lines, or empty.` });
    return !no;
  });
  const units = unitsOf(usable.flatMap((p) => joinTexts(p.sheet.texts)));
  // A page whose scale can't be told is left out, unless it is the only one with this color.
  const untold: CutListProblem[] = [];
  const { fixes } = o;
  const added = addedOf(fixes, pages, color, checks);
  const reads = usable.flatMap((p) => {
    try {
      return read(p, color, o.scale, units, checks, added.some((a) => a.page === p.page));
    } catch (e) {
      if (!(e instanceof CutListProblem)) throw e;
      untold.push(e);
      checks.push({ kind: "page-out", page: p.page, text: `Page ${p.page} was left out, although it shows this color: its scale could not be told. Count it by itself and give the scale, if it has panels.` });
      return [];
    }
  });
  if (!reads.length && untold.length) throw untold[0];
  const [skip, keep] = [o.skip, o.keep].map((v) => new Set(v?.map((s) => s.toUpperCase())));
  const hit = new Set<string>();
  const say = (mm: number) => lengthText(mm, units);

  // ---- Areas ----
  const areas: CutArea[] = [];
  const pieces: Found[] = [];
  let tiny = 0;
  for (const r of reads) {
    const [fixed, switched] = byHand(r, fixes, hit);
    const of = together(r.faces.map((f) => f.box), 900 / r.K);
    const sets = new Map<number, Face[]>();
    r.faces.forEach((f, i) => (sets.get(of[i]) ?? sets.set(of[i], []).get(of[i])!).push(f));
    // Specks of the color far from any panel: the edge of a gray letter, a mark.
    for (const [i, fs] of sets) if (fs.reduce((s, f) => s + Math.abs(ringArea(f.ring)), 0) * r.K * r.K < 46_000 && !fs.some((f) => fixed.has(f) && !fixed.get(f)!.out)) {
      tiny += fs.length;
      sets.delete(i);
    }
    const sorted = [...sets.values()].map((fs) => ({ fs, box: boxOf(fs.flatMap((f) => f.ring)) })).sort((a, b) => Math.round((b.box.maxY - a.box.maxY) / 60) || a.box.minX - b.box.minX);
    for (const { fs, box } of sorted) {
      const letter = letterOf(areas.length);
      // A detail beside the elevations has its own, larger scale, and its boards are on the walls already.
      const own = [...r.dims.filter((d) => d.inside && inBox(d, box, 60)).map((d) => d.value / ((d.b - d.a) * r.K)), ...fs.slice(0, 400).flatMap((f) => r.said.flatMap((s) => [false, true].flatMap((up) => (over(s, upright(f.box), up) === null ? [] : [s.v / ((up ? high(f.box) : wide(f.box)) * r.K)]))))].sort((a, b) => a - b);
      const near1 = own.filter((v) => Math.abs(v - 1) < 0.03).length;
      const fit = own.reduce((top, v) => { const c = own.filter((q) => Math.abs(q / v - 1) < 0.03).length; return c > top.c ? { v, c } : top; }, { v: 1, c: 0 });
      const other = fit.c >= 3 && fit.c > 2 * near1 && Math.abs(fit.v - 1) > 0.05 && [...r.page.scales, ...r.page.scales.map((k) => (k * r.scale) / nearest(r.page.scales, r.scale))].some((k) => Math.abs((r.scale * fit.v) / k - 1) < 0.03);
      const why = other ? `its written sizes fit 1:${+(r.scale * fit.v).toFixed(1)}, not 1:${+r.scale.toFixed(1)}, so it is probably a detail` : inLogo(r.page.sheet, fs) ? "it lies in a picture of which it is only a small part, so it is probably a logo" : undefined;
      const told = [...switched].filter(([f]) => fs.includes(f)).at(-1)?.[1];
      const out = skip.has(letter) || (!keep.has(letter) && (told ?? !!why));
      areas.push({ letter, page: r.page.page, box, pieces: 0, face: 0, out, ...(why ? { why } : {}) });
      if (why && out) checks.push({ kind: "area-out", page: r.page.page, box, text: `Area ${letter} was left out: ${why}.` });
      fs.sort((a, b) => Math.round((b.box.maxY - a.box.maxY) / 3) || a.box.minX - b.box.minX);
      const wholes: [Found, Vec2[]][] = [];
      for (const f of fs) {
        const key = panelAt(r.page.page, mid(f.box));
        const own = framed(f.ring);
        const drawn: [number, number] = [own.frame.w * r.K, own.frame.h * r.K];
        pieces.push({ key, page: r.page.page, area: letter, ring: f.ring, box: f.box, width: drawn[0], height: drawn[1], face: 0, written: [false, false], hidden: f.seen === null, out: out || !!fixed.get(f)?.out, id: "", shape: [], ...(fixed.has(f) ? { fix: fixed.get(f)! } : {}), drawn, dims: [written(r, f.box, own.frame, false, f.ring), written(r, f.box, own.frame, true, f.ring)], own, r, ...(f.board ? { board: true as const } : {}), ...(f.ribbed ? { ribbed: true as const } : {}), ...(f.crossed ? { crossed: true as const } : {}) });
        const it = pieces[pieces.length - 1];
        if (f.whole) wholes.push([it, f.whole]);
        else if (f.hatched && !fixed.has(f)) Object.assign(it, { out: true, doubt: HATCHED });
        else if (f.seen === null) it.doubt = "It lies completely under a label. The lines around it show.";
        else if (f.colorEnd) it.doubt = `Its outline and its color don't end at the same place: ${[f.box, f.colorEnd].map((b) => [wide(b), high(b)].map((v) => lengthText(Math.round((v * r.K) / (units === "in" ? 25.4 / 8 : 1)) * (units === "in" ? 25.4 / 8 : 1), units)).join(" x ")).join(" and ")}. The outline is in the list.`;
        else if (!f.own && f.ring.length > 8) it.doubt = "Its outline is not closed on the sheet and could not be followed. Measure it by hand.";
      }
      const mine = pieces.filter((p) => p.area === letter);
      // One that a written size settles does so for the others of its row.
      const sure = wholes.filter(([p, ring]) => settled(p, ring)).map(([, ring]) => boxOf(ring));
      for (const [p, ring] of wholes) covered(p, ring, sure);
      for (const [p, box] of evened(mine.filter((p) => p.board && !p.fix && p.doubt?.endsWith("What shows is counted.")), mine, r.K)) {
        const ring = [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }];
        const own = framed(ring);
        Object.assign(p, { ring, box, own, dims: [written(r, box, own.frame, false, ring), written(r, box, own.frame, true, ring)], drawn: [own.frame.w * r.K, own.frame.h * r.K] });
      }
      for (const p of overOneAnother(mine)) p.doubt ??= "Its outline and the one beside it lie partly over each other on the sheet. Ask where the joint is.";
      alongRows(mine);
      specks(mine.filter((p) => !p.out && !p.fix), mine);
      if (mine.length < 3 && !r.dims.some((d) => inBox(d, box, 60)) && !r.said.some((s) => s.at.x > box.minX - 60 && s.at.x < box.maxX + 60 && s.at.y > box.minY - 60 && s.at.y < box.maxY + 60)) for (const p of mine) p.doubt ??= "It stands alone, without any size near it. It may be a logo or a symbol.";
    }
  }
  const handmade = added.flatMap((a) => reads.filter((r) => r.page.page === a.page).map((r) => putIn(a, r, areas)));
  if (!pieces.length && !handmade.length) throw new CutListProblem("No panels of this color were found: nothing closed in by lines or by the end of the color. Point at a panel to choose its color, or check that the page is not a scan.");

  // ---- True sizes ----
  const between: { of: Found[]; text: string }[] = [];
  /** Counted as whole boards, although drawn a hair shorter or longer. */
  const nearly: Found[] = [];
  const step = units === "in" ? 25.4 / 8 : 1;
  for (const i of [0, 1] as const) {
    // Written sizes are rounded as well.
    const near1 = Math.max(...reads.map(rounded));
    const { sets, off } = wholeBoards(drawnAlike(pieces, i), i);
    nearly.push(...off.filter((p) => !p.out));
    for (const set of sets) {
      // Lines are rounded up as often as down, so the average of many tells a size closer than any one of them.
      const drawn = set.reduce((s, p) => s + p.drawn[i], 0) / set.length;
      const votes = new Map<number, number>();
      for (const p of set) if (p.dims[i] !== null) votes.set(Math.round(p.dims[i]! * 100) / 100, (votes.get(Math.round(p.dims[i]! * 100) / 100) ?? 0) + 1);
      const [best, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
      // One written size stands for all panels of a size, but not when it is one lucky fit among dozens.
      const cast = [...votes.values()].reduce((s, c) => s + c, 0);
      const all = count > 0 && (set.length < 5 || count >= 0.2 * set.length || (count >= 3 && count >= 0.75 * cast));
      for (const p of set) {
        const own = p.dims[i];
        // What is written for others counts here too when it is what is drawn, or when they are on the same wall.
        const near = set.filter((q) => q.dims[i] !== null && q.area === p.area).map((q) => q.dims[i]!);
        const beside = near.length && near.every((q) => Math.abs(q - near[0]) < 0.3) ? near[0] : null;
        // Among dozens drawn alike, what is written at one or two belongs to something else beside them.
        const rare = own !== null && set.length >= 20 && votes.get(Math.round(own * 100) / 100)! < 0.05 * set.length && Math.abs(own - drawn) > step / 2;
        const v = own !== null && !rare && (atEdges(p.r, p.box, p.own.frame, p.ring, i === 1) === own || votes.get(Math.round(own * 100) / 100)! > 1 || set.length < 5 || Math.abs(own - drawn) < near1) ? own : all && Math.abs(best - drawn) < near1 ? best : near.length >= 0.2 * set.filter((q) => q.area === p.area).length ? beside : null;
        p[i ? "height" : "width"] = v ?? Math.round(drawn / step) * step;
        p.written[i] = v !== null;
      }
      // Just between two eighths another sheet may give the other one.
      const free = set.filter((p) => !p.out && !p.written[i]);
      const low = Math.floor(drawn / step) * step;
      if (units === "in" && free.length > 4 && Math.abs((drawn - low) / step - 0.5) < 0.15) between.push({ of: free, text: `${free.length} between ${lengthText(low, units)} and ${lengthText(low + step, units)} ${i ? "high" : "wide"}` });
    }
  }
  const odds: { p: Found; i: 0 | 1; v: number; why: string }[] = [];
  for (const p of pieces) if (!p.out) for (const i of [0, 1] as const) {
    if (p.written[i]) {
      const two = second(p, i);
      if (unlike(p, i)) odds.push({ p, i, v: i ? p.height : p.width, why: "The size written for it is not what its lines show." });
      if (two !== null) odds.push({ p, i, v: two, why: "Another size is written there too." });
    } else {
      const at = misfit(p, i);
      if (at !== null) odds.push({ p, i, v: at, why: "A size is written there that its lines don't fit." });
    }
  }
  odds.push(...reads.flatMap((r) => beside(r, pieces.filter((p) => p.r === r))));
  for (const p of pieces) for (const i of [0, 1] as const) {
    if (p.doubt) continue;
    if (p.written[i]) {
      const two = second(p, i);
      if (two !== null) p.doubt = `The sheet says both ${say(i ? p.height : p.width)} and ${say(two)} ${i ? "high" : "wide"} here. The first is in the list.`;
      else if (Math.abs((i ? p.height : p.width) - p.drawn[i]) > (p.r.off < COARSE ? 1.5 * Math.max(rounded(p.r), step) : Math.max(0.5 * p.r.K, step))) p.doubt = `It is written ${say(i ? p.height : p.width)} ${i ? "high" : "wide"}, but drawn ${say(Math.round(p.drawn[i] / step) * step)}. The written size is in the list.`;
      continue;
    }
    if (p.r.blurred.some((q) => (over(q, p.own.frame, i === 1) ?? 99) < 30)) {
      p.doubt = `The ${i ? "height" : "width"} written at it could not be read, as other words lie on it. Its lines say ${lengthText(Math.round(p.drawn[i] / step) * step, units)}.`;
      continue;
    }
    // Right at the panel stands a size that doesn't fit its lines: it runs from joint to joint, or the drawing is off.
    const at = misfit(p, i);
    if (at !== null) p.doubt = `The sheet says ${lengthText(at, units)} ${i ? "high" : "wide"}, its lines ${lengthText(Math.round(p.drawn[i] / step) * step, units)}. The lines are in the list.`;
    else if (p.r.off < COARSE) {
      // Its neighbor ends at nearly the same lines, and has a written size that is not what is drawn here.
      const [lo, hi] = i ? (["minY", "maxY"] as const) : (["minX", "maxX"] as const);
      const q = pieces.find((q) => q !== p && !q.out && q.area === p.area && q.written[i] && !q.own.frame.angle && Math.abs(q.box[lo] - p.box[lo]) < 0.5 && Math.abs(q.box[hi] - p.box[hi]) < 0.5 && Math.abs((i ? q.height : q.width) - p.drawn[i]) > 1.5 * Math.max(rounded(p.r), step));
      // Boards of a row are as high as each other. A line's width off is how the sheet was drawn.
      if (q && i === 1 && p.drawn[0] > p.drawn[1] && Math.abs(q.height - p.drawn[1]) <= 0.33 * p.r.K) {
        p.height = q.height;
        p.doubt = `Its own lines say ${say(Math.round(p.drawn[i] / step) * step)} ${i ? "high" : "wide"}, a line's width off the panel in line with it. That one's size is in the list.`;
        continue;
      }
      if (q) odds.push({ p, i, v: i ? q.height : q.width, why: "This is written for a panel in line with it." });
      if (q) p.doubt = `The sheet says ${say(i ? q.height : q.width)} ${i ? "high" : "wide"} for a panel in line with it, but its own lines ${lengthText(Math.round(p.drawn[i] / step) * step, units)}. Its lines are in the list.`;
    }
  }
  for (const p of pieces) if (!p.out && Math.min(...p.drawn) < 50) p.doubt ??= `Narrower than ${units === "in" ? '2"' : "50 mm"}. It may be a trim, a joint or a shadow.`;
  // Where the color and the lines don't end a board at the same place, only the wall itself can tell.
  for (const r of reads) {
    const mine = pieces.filter((p) => p.r === r && !p.out && !p.own.frame.angle);
    for (const p of mine) {
      // Only of panels laid like boards: long ones, level.
      if (p.doubt || p.drawn[0] < 1.4 * p.drawn[1]) continue;
      const say = (v: number) => lengthText(Math.round(v / step) * step, units);
      // A panel cut out at a corner can end short of its lines like any board.
      const on = p.board || p.ring.length > 4 ? linesRunOn(r.page.sheet, p, color.rgb, r.K) : null;
      if (on !== null) p.doubt = `Its lines run on ${say(on)} past where its color ends. The color's end is in the list. Measure it on site.`;
      const past = on === null ? linesEndPast(r.page.sheet, p, r.K) : null;
      if (past !== null) p.doubt = `Its lines end ${say(past)} past where it is counted to. Measure it on site.`;
      const down = p.doubt || p.ring.length !== 4 ? null : linesRunDown(r.page.sheet, p, r.K);
      if (down !== null) p.doubt = `Its lines run on ${say(down)} above or below where its color ends. The color's end is in the list. Measure it on site.`;
      const corner = p.doubt ? null : cornerCut(r.page.sheet, p, mine, r.K);
      if (corner) p.doubt = `A window or the like seems to cut a corner out of it, ${say(corner[0])} x ${say(corner[1])}, as out of the panel beside it. It is listed whole. Check whether it needs the notch.`;
    }
    for (const [p, other] of unevenStacks(mine, r.K)) p.doubt ??= `It is drawn ${lengthText(Math.round(p.drawn[0] / step) * step, units)} wide, and one right above or below it ${lengthText(Math.round(other / step) * step, units)}, between about the same ends. Measure it on site.`;
  }
  // All panels of one size that is another in truth, one correction after the other.
  for (const { color: c, from, to } of fixes?.sizes ?? []) if (isColor(color, c)) for (const p of pieces) if (!p.out && p.ring.length === 4 && !p.own.frame.angle && Math.abs(p.width - from[0]) < 0.5 && Math.abs(p.height - from[1]) < 0.5) {
    p.read ??= [p.width, p.height];
    [p.width, p.height, p.hand] = [to[0], to[1], "size"];
  }
  pieces.push(...handmade);
  for (const p of pieces) {
    const [sx, sy] = [p.width / p.own.frame.w, p.height / p.own.frame.h];
    p.shape = p.own.ring.map((q) => ({ x: q.x * sx, y: q.y * sy }));
    // Lines a hair out of square are rounded ones. A long panel with a slanted end fills nearly all of its box too, so its corners tell.
    const hair = Math.max(step, 1.5 * p.r.off * p.r.K);
    if (p.ring.length === 4 && !p.own.slope && p.shape.every((q) => Math.min(q.x, p.width - q.x) < hair && Math.min(q.y, p.height - q.y) < hair)) p.shape = [{ x: 0, y: 0 }, { x: p.width, y: 0 }, { x: p.width, y: p.height }, { x: 0, y: p.height }];
    p.face = Math.abs(ringArea(p.shape));
    if (p.fix) correct(p, p.fix);
    if (p.hand === "size" || p.hand === "added") p.written = [true, true];
  }
  // The wall is not quite what is drawn, and someone said which panels take up the difference.
  for (const [i, k] of (["width", "height"] as const).entries()) for (const [key, by] of (fixes?.site ?? []).flatMap((s) => (s.side === k ? (s.moves ?? []) : []))) {
    const p = pieces.find((q) => !q.out && samePanel(q.key, key));
    if (!p) continue;
    const to: [number, number] = [p.width, p.height];
    to[i] += by;
    if (to[i] < LEAST) continue;
    p.drawnSize ??= [p.width, p.height];
    resize(p, ...to);
  }

  // ---- Types that share the color ----
  typesOf(pages, color, pieces, areas, checks);

  // A short end of a long panel, drawn again on the next sheet past the match line, is that panel.
  const shown = pieces.filter((p) => !p.out);
  for (const q of repeatsOf(reads.map((r) => ({ p: r.page, K: r.K })), shown)) {
    if (q.a.page === q.b.page) continue;
    const ends = shown.filter((p) => q.b.keys.includes(p.key));
    const long = shown.filter((p) => q.a.keys.includes(p.key));
    if (!ends.every((p) => !p.fix && !p.hand && long.some((w) => w.width > 3 * p.width && Math.abs(w.height - p.height) < 3.3))) continue;
    for (const p of ends) Object.assign(p, { out: true, doubt: `It is the short end of a panel that is counted on page ${q.a.page}, drawn again past the match line. Not counted.` });
  }

  // Corrugated sheet is seldom notched, so a shape on such a wall that is no rectangle is likely a line read wrong, and the
  // panel beside it with it.
  const bent = pieces.filter((p) => p.ribbed && !p.out && !p.hand && !isRect(p));
  const touching = (a: Box, b: Box) => (Math.abs(a.minY - b.minY) < 1 && Math.abs(a.maxY - b.maxY) < 1 && Math.min(Math.abs(a.maxX - b.minX), Math.abs(b.maxX - a.minX)) < 1.5) || (Math.abs(a.minX - b.minX) < 1 && Math.abs(a.maxX - b.maxX) < 1 && Math.min(Math.abs(a.maxY - b.minY), Math.abs(b.maxY - a.minY)) < 1.5);
  for (const p of pieces) if (p.ribbed && !p.out && !p.hand && !p.doubt && bent.some((q) => q === p || (q.page === p.page && touching(p.box, q.box)))) p.doubt = "A notched panel on a corrugated wall, or the one beside it. Check on the sheet whether it is one straight panel.";

  for (const p of pieces) if (p.crossed && !p.out && !p.hand && !p.doubt) p.doubt = "A double line crosses it from side to side. Check on the sheet whether it is two panels.";

  // ---- One number for each size ----
  const same = (a: CutPiece, b: CutPiece) => a.type === b.type && Math.abs(a.width - b.width) < 0.05 && Math.abs(a.height - b.height) < 0.05 && isRect(a) === isRect(b) && (isRect(a) || (a.shape.length === b.shape.length && a.shape.some((_, s) => a.shape.every((q, i) => dist(q, b.shape[(i + s) % b.shape.length]) < 9.6))));
  const kinds: (typeof pieces)[] = [];
  for (const p of pieces) {
    if (p.out) continue;
    const k = kinds.find((q) => same(q[0], p));
    if (k) k.push(p);
    else kinds.push([p]);
  }
  // Where most pieces are full boards of one size, a longer one of the same height lacks a joint, or needs a bigger board.
  const board = [...kinds].sort((a, b) => b.length - a.length)[0];
  if (board && board.length > 9 && board.length > 0.2 * pieces.filter((p) => !p.out).length && isRect(board[0])) {
    const [w, h] = [board[0].width, board[0].height];
    const wall = new Set(board.map((p) => p.area));
    for (const p of pieces) if (!p.out && wall.has(p.area) && ((w >= h && Math.abs(p.height - h) < 5 && p.width > w + 25) || (h >= w && Math.abs(p.width - w) < 5 && p.height > h + 25))) p.doubt ??= `Longer than a full panel, which is ${say(Math.max(w, h))}. A joint may be missing on the sheet.`;
  }
  // Someone looked at these.
  for (const p of pieces) if (p.hand === "added" || (p.fix && !p.fix.out && (p.fix.keep || p.fix.width || p.fix.height))) delete p.doubt;
  // The most common whole size is number 1; then the rest from large to small, those with something cut out last.
  const common = kinds.filter((k) => isRect(k[0])).sort((a, b) => b.length - a.length || b[0].face - a[0].face)[0];
  kinds.sort((a, b) => Number(b === common) - Number(a === common) || Number(isRect(b[0])) - Number(isRect(a[0])) || b[0].height - a[0].height || b[0].width - a[0].width);
  // Whoever gave the job may have said which size is number 1. Either way round, as people name them both ways.
  const wanted = (o.first ?? []).map(([w, h]) => {
    const fits = kinds.filter((k) => isRect(k[0]) && [[w, h], [h, w]].some(([a, b]) => Math.abs(k[0].width - a) < 1.6 && Math.abs(k[0].height - b) < 1.6));
    return { w, h, of: fits.sort((a, b) => b.length - a.length)[0] as typeof pieces | undefined };
  });
  const named = wanted.flatMap((q) => (q.of ? [q.of] : []));
  kinds.sort((a, b) => (named.includes(b) ? named.length - named.indexOf(b) : 0) - (named.includes(a) ? named.length - named.indexOf(a) : 0));
  for (const { w, h, of } of wanted) if (!of) checks.push({ kind: "first", text: `${say(w)} x ${say(h)} was to get one of the first numbers, but no plain panel of this color has that size.` });
  const given = numbered(kinds, o.numbers ?? [], o.prefix ?? "P-");
  const joint = median(reads.filter((r) => r.joint).map((r) => r.joint * r.K)) ?? 0;
  const said: CutCheck[] = [];
  const { fold, waste, stock, hardware } = extrasFor(o, pages, color, said);
  const sizes = given.map(({ id, of: k }): CutSize => {
    for (const p of k) p.id = id;
    const face = k.reduce((s, p) => s + p.face, 0) / k.length;
    const [w, h] = [k.every((p) => p.written[0]), k.every((p) => p.written[1])];
    const in_ = new Map<string, number>();
    for (const p of k) in_.set(p.area, (in_.get(p.area) ?? 0) + 1);
    const q = k[0];
    const [dw, dh] = reach(q.shape, fold);
    return { id, ...(q.type ? { type: q.type } : {}), width: q.width, height: q.height, cutWidth: wide(boxOf(q.shape)) + dw, cutHeight: q.height + dh, count: k.length, face, cover: k.length * (face + joint * (q.width + q.height) + joint * joint), rect: isRect(q), words: isRect(q) ? "" : q.own.slope ? `slanted, its ends plumb and ${say(Math.round((q.height / Math.cos(q.own.slope)) / step) * step)} high, down to the ${q.own.slope > 0 ? "left" : "right"}` : shapeWords(q.shape, q.width, q.height, say), written: k.every((p) => p.drawnSize) ? "on site" : k.every((p) => p.hand === "size" || p.hand === "added") ? "by hand" : w && h ? "written" : w ? "width written" : h ? "height written" : "drawn", areas: [...in_], unsure: k.filter((p) => p.doubt).length };
  });
  for (const a of areas) {
    const mine = pieces.filter((p) => p.area === a.letter && (a.out || !p.out));
    a.pieces = mine.length;
    a.face = mine.reduce((s, p) => s + p.face, 0);
  }

  for (const r of reads) nameWalls(areas.filter((a) => a.page === r.page.page), r.page);

  // ---- What to look at ----
  const used = pieces.filter((p) => !p.out);
  const ids = (ps: CutPiece[]) => [...new Set(ps.map((p) => p.id))];
  const list = (ps: CutPiece[]) => { const all = ids(ps); return all.length > 8 ? `${all.slice(0, 8).join(", ")} and ${all.length - 8} more` : all.join(", "); };
  // One line for each reason, with sizes in it left to the pieces themselves.
  const reasons = new Map<string, typeof pieces>();
  for (const p of pieces) if (p.doubt && !areas.find((a) => a.letter === p.area)!.out && p.hand !== "out") {
    const why = reasonOf(p.doubt);
    (reasons.get(why) ?? reasons.set(why, []).get(why)!).push(p);
  }
  // Those far from any panel are not even drawn on the marked page.
  const bits = [...reasons.values()].find((ps) => ps[0].doubt === SPECK)?.length ?? 0;
  if (tiny) checks.push({ text: `${n(tiny, bits ? "more small bit" : "small bit")} of this color, far from any panel, ${tiny === 1 ? "was" : "were"} not counted.` });
  for (const [why, ps] of reasons) checks.push({ kind: ps[0].doubt === HATCHED ? "hatched" : "unsure", page: ps[0].page, box: ps[0].box, ids: ids(ps), text: ps[0].doubt === HATCHED ? `${n(ps.length, "piece")} of about this color ${ps.length === 1 ? "is" : "are"} hatched with lines, not painted as the other panels are: ${ps.slice(0, 6).map((p) => `${say(p.width)} x ${say(p.height)}`).join("; ")}${ps.length > 6 ? `; and ${ps.length - 6} more` : ""}. ${ps.length === 1 ? "It was" : "They were"} not counted. Ask whether they belong to this order, or are flashing or something further back.` : ps[0].out && ps[0].doubt !== SPECK ? `${n(ps.length, "piece")} (${ps.slice(0, 6).map((p) => `${say(p.width)} x ${say(p.height)} on page ${p.page}`).join("; ")}) ${ps.length === 1 ? "was" : "were"} not counted. ${why}` : ps[0].out ? `${n(ps.length, "small bit")} of this color ${ps.length === 1 ? "was" : "were"} not counted: too small for a panel, and not in line with one.` : `Not sure about ${n(ps.length, "panel")} (${list(ps)}). ${why}` });
  const thin = used.filter((p) => Math.min(p.width, p.height) < 100);
  if (thin.length) checks.push({ kind: "thin", page: thin[0].page, box: thin[0].box, ids: ids(thin), text: `${n(thin.length, "piece")} (${list(thin)}) ${thin.length === 1 ? "is" : "are"} narrower than ${units === "in" ? '4"' : "100 mm"}. Ask whether joints should move.` });
  const hair = nearly.filter((p) => !p.out && !p.hand);
  if (hair.length) checks.push({ page: hair[0].page, box: hair[0].box, ids: ids(hair), text: `${n(hair.length, "board")} (${list(hair)}) ${hair.length === 1 ? "is" : "are"} drawn up to ${units === "in" ? '1/8"' : "3 mm"} shorter or longer than the whole boards. Nobody cuts that little off, so ${hair.length === 1 ? "it was" : "they were"} counted as ${hair.length === 1 ? "a whole one" : "whole ones"}.` });
  const free = used.filter((p) => !p.written.every(Boolean));
  if (free.length) checks.push({ page: free[0].page, box: free[0].box, text: `${free.length === used.length ? "No panel has" : `${free.length} of ${used.length} panels don't have`} both sizes written on the sheet. ${free.length === used.length ? "All sizes" : "Theirs"} were measured from its lines, to the nearest ${units === "in" ? '1/8"' : "millimeter"}.` });
  for (const b of between) b.of = b.of.filter((p) => !p.hand);
  between.sort((a, b) => b.of.length - a.of.length);
  if (between[0]?.of.length) checks.push({ kind: "between", keys: between.flatMap((b) => b.of.map((p) => p.key)), page: between[0].of[0].page, box: between[0].of[0].box, text: `Some panels measure just between two eighths, and no size is written for them. The nearer one is in the list; ask for the true size before you order: ${between.filter((b) => b.of.length).slice(0, 4).map((b) => b.text).join("; ")}${between.filter((b) => b.of.length).length > 4 ? `; and ${between.filter((b) => b.of.length).length - 4} more sizes` : ""}.` });
  const differ: CutDiffer[] = [];
  for (const { p, i, v, why } of odds) {
    // Someone gave this size, so it is settled.
    if (p.out || p.read || p.hand) continue;
    const [side, written, drawn] = [i ? ("height" as const) : ("width" as const), v, Math.round(p.drawn[i] / step) * step];
    const same = differ.find((q) => q.id === p.id && q.page === p.page && q.area === p.area && q.side === side && Math.abs(q.written - written) < 0.1 && Math.abs(q.drawn - drawn) < 0.1);
    if (same) { if (!same.pieces.includes(p.key)) same.pieces.push(p.key); }
    else if (Math.abs(written - drawn) > 0.1) differ.push({ id: p.id, pieces: [p.key], page: p.page, area: p.area, box: p.box, side, written, drawn, used: p.drawnSize?.[i] ?? p[side], why });
  }
  differ.sort((a, b) => a.page - b.page || a.area.localeCompare(b.area) || a.id.localeCompare(b.id, "en", { numeric: true }));
  if (differ.length) {
    const words = differ.slice(0, 6).map((d) => `${d.id} is written ${say(d.written)} ${d.side === "height" ? "high" : "wide"} and drawn ${say(d.drawn)}${Math.abs(d.used - d.written) < 0.1 ? "" : " (drawn size in the list)"}`);
    checks.push({ kind: "differ", page: differ[0].page, box: differ[0].box, ids: [...new Set(differ.map((d) => d.id))], text: `Written and drawn sizes differ. Ask which are right: ${words.join("; ")}${differ.length > 6 ? `; and ${differ.length - 6} more` : ""}. The written ones are in the list unless it says otherwise.` });
  }
  const slips = used.filter((p) => p.hand && p.hand !== "right" && [0, 1].some((i) => { const v = i ? p.height : p.width; return Math.abs(v - p.drawn[i]) > Math.max(0.05 * p.drawn[i], 1.5 * p.r.K); }));
  if (slips.length) checks.push({ keys: slips.map((p) => p.key), page: slips[0].page, box: slips[0].box, ids: ids(slips), text: `The size given by hand is far from what is drawn for ${n(slips.length, "panel")} (${[...new Map(slips.map((p) => [p.id, p])).values()].slice(0, 6).map((p) => `${p.id}: ${say(p.width)} x ${say(p.height)}, drawn ${p.drawn.map((v) => say(Math.round(v / step) * step)).join(" x ")}`).join("; ")}). Look whether it is a slip.` });
  const above = handmade.filter((p) => !p.out && used.some((q) => q !== p && q.page === p.page && Math.min(q.box.maxX, p.box.maxX) - Math.max(q.box.minX, p.box.minX) > 0.3 * Math.min(wide(q.box), wide(p.box)) && Math.min(q.box.maxY, p.box.maxY) - Math.max(q.box.minY, p.box.minY) > 0.3 * Math.min(high(q.box), high(p.box))));
  const homeless = added.filter((a) => !reads.some((r) => r.page.page === a.page));
  if (homeless.length) checks.push({ page: homeless[0].page, text: `${n(homeless.length, "panel")} added by hand on page ${homeless[0].page} ${homeless.length === 1 ? "was" : "were"} not counted, as that page was left out.` });
  if (above.length) checks.push({ keys: above.map((p) => p.key), page: above[0].page, box: above[0].box, ids: ids(above), text: `${n(above.length, "panel")} added by hand (${list(above)}) ${above.length === 1 ? "lies" : "lie"} over another one that counts too.` });
  const counted = new Set(usable.map((p) => p.page));
  const unused = [...(fixes?.panels ?? []), ...(fixes?.areas ?? [])].filter((f) => !hit.has(f.panel) && counted.has(placeOf(f.panel)!.page));
  const lost = unused.filter((f) => "color" in f && f.color && isColor(color, f.color));
  if (lost.length) checks.push({ unsure: "all", page: placeOf(lost[0].panel)!.page, text: `${n(lost.length, "correction")} for this color ${lost.length === 1 ? "fits" : "fit"} no panel here any more: ${lost.slice(0, 6).map((f) => f.panel).join("; ")}.` });
  for (const r of reads) {
    const areaOut = areas.filter((a) => a.out && a.page === r.page.page).map((a) => a.box);
    const lost = r.loose.filter((l) => !areaOut.some((b) => mid(l.box).x > b.minX && mid(l.box).x < b.maxX && mid(l.box).y > b.minY && mid(l.box).y < b.maxY));
    const total = lost.reduce((s, l) => s + l.area, 0) * r.K * r.K;
    if (total > 20_000) checks.push({ kind: "loose", page: r.page.page, box: lost[0].box, text: `Page ${r.page.page} shows ${areaText(total, units)} of this color where no panel was made out, the largest piece at the marked place.` });
  }
  const two = twoKinds(areas, pieces);
  if (two) {
    const many = (as: CutArea[]) => n(as.reduce((s, a) => s + a.pieces, 0), "panel");
    checks.push({ kind: "two-kinds", unsure: "all", page: two.large[0].page, box: two.large[0].box, text: `Two kinds of panels have this color: ${many(two.boards)} about ${say(Math.round(two.size / step) * step)} across, laid like boards, and ${many(two.large)} much wider. If they are different types, make a list of each: leave out areas ${two.large.map((a) => a.letter).join(",")} for the boards, or ${two.boards.map((a) => a.letter).join(",")} for the others.` });
  }
  const outlined = reads.flatMap((r) => outlinedPanels(r.page, r.K, joint / r.K, pieces.filter((p) => p.page === r.page.page))).map((p) => ({ ...p, width: Math.round(p.width / step) * step, height: Math.round(p.height / step) * step }));
  if (outlined.length) checks.push({ kind: "outlined", page: outlined[0].page, box: outlined[0].box, count: outlined, text: `${n(outlined.length, "panel")} beside the others ${outlined.length === 1 ? "is" : "are"} only outlined, without the color: ${outlined.slice(0, 6).map((p) => `${say(p.width)} x ${say(p.height)}`).join("; ")}${outlined.length > 6 ? `; and ${outlined.length - 6} more` : ""}. ${outlined.length === 1 ? "It was" : "They were"} not counted. Ask whether ${outlined.length === 1 ? "it belongs" : "they belong"} to this type.` });
  const repeats = repeatsOf(reads.map((r) => ({ p: r.page, K: r.K })), used);
  for (const q of repeats) {
    const those = used.filter((p) => q.b.keys.includes(p.key));
    checks.push({ kind: "repeat", page: q.b.page, box: q.b.box, ids: ids(those), leave: q.b.keys, text: `${q.a.page === q.b.page ? `Page ${q.a.page} probably shows the same part of a wall twice` : `Pages ${q.a.page} and ${q.b.page} probably both show the same part of a wall`}, at grid line${q.grids.length > 1 ? "s" : ""} ${q.grids.join(", ")}. Both are counted. If it is the same wall, leave out the ${n(those.length, "panel")} marked on page ${q.b.page} (${list(those)}), ${areaText(those.reduce((s, p) => s + p.face, 0), units)}.` });
  }
  // A copy that a wall on two sheets has already isn't asked about twice.
  for (const q of copiesOf(reads.map((r) => ({ p: r.page, K: r.K })), pieces)) {
    if (repeats.some((r) => q.b.keys.some((k) => r.b.keys.includes(k)))) continue;
    repeats.push(q);
    const those = used.filter((p) => q.b.keys.includes(p.key));
    checks.push({ kind: "repeat", page: q.b.page, box: q.b.box, ids: ids(those), leave: q.b.keys, text: `Panel ${q.mark} is drawn a second time on its own, on page ${q.b.page}, as details are. Both are counted. If it is the same panel, leave the second drawing out (${list(those)}).` });
  }
  if (usable.length > 1) checks.push({ kind: "match-line", text: "Sheets often show the end of a wall twice, on both sides of a match line. Leave one of the two areas out." });
  const total = (f: (s: CutSize) => number) => sizes.reduce((s, q) => s + f(q), 0);
  // Only whoever gave the job knows these, so they are never assumed.
  const odd = sizes.some((s) => !s.rect) ? " A notched or slanted panel's cut size is the rectangle it comes out of; folded edges inside notches are not worked out." : "";
  said.push({ kind: "given", text: fold ? `Folded edges, as given: ${foldText(fold, units)}. The cut size is the visible face with them. Ask the shop whether the amount already allows for the bend.${odd}` : `Nobody has said whether edges fold back, so no folded edges are in the cut size: it is the same as the visible face. Ask before anyone cuts.${odd}` });
  said.push({ kind: "given", text: `${waste === null ? "No waste was given, so none is added to the material." : `Waste, as given: ${waste}%, added to the material.`} The material is the area of all cut sizes together, not how many full sheets to buy.${stock ? "" : " Give the size of a full sheet to count those."}` });
  const edges = { units, hardware, sizes, pieces };
  said.push(...edgeLines(edges).map((text): CutCheck => ({ kind: "given", text })));
  checks.unshift(...said);
  const sheet = total((s) => s.cutWidth * s.cutHeight * s.count);
  // Measured, so no closer than a sixteenth.
  const told = units === "in" ? Math.round(joint / 1.5875) * 1.5875 : Math.round(joint * 2) / 2;
  return { units, said: nameOf(color), sizes, pieces: pieces.map(({ drawn: _d, dims: _m, own, r: _r, row: _w, fix: _f, board: _b, ...p }) => (own.frame.angle ? { ...p, angle: own.frame.angle } : p)), areas, unused: unused.map((f) => f.panel), joint: told, scales: reads.map((r) => ({ page: r.page.page, scale: r.scale })), checks, differ, outlined, repeats, count: used.length, face: total((s) => s.face * s.count), cover: total((s) => s.cover), fold, waste, stock, hardware, sheet, order: sheet * (1 + (waste ?? 0) / 100) };
}

/**
 * A number for every kind of panel. Those on the drawing stay, because lists and cutting files with them may be out already:
 * a panel keeps its number while it keeps its size, and a new size gets one that nothing had. Panels of one size can have
 * several numbers there, when their holes differ.
 */
function numbered<P extends CutPiece>(kinds: P[][], known: CutNumber[], prefix: string): { id: string; of: P[] }[] {
  if (!known.length) return kinds.map((of, i) => ({ id: `${prefix}${i + 1}`, of }));
  const at = new Map(known.map((q) => [q.key, q]));
  // The middle of a panel moves a little when its outline is read better, so a place inside it with its size will do.
  const inside = (q: CutNumber, p: P) => { const v = placeOf(q.key); return !!v && v.page === p.page && Math.abs(q.width - p.width) < 0.5 && Math.abs(q.height - p.height) < 0.5 && pointInRing(v, p.ring); };
  const had = (p: P) => at.get(p.key) ?? known.find((q) => samePanel(q.key, p.key)) ?? known.find((q) => inside(q, p));
  const kept = new Map<string, P[][]>();
  const split = kinds.map((of) => {
    const by = new Map<string, P[]>();
    const rest: P[] = [];
    for (const p of of) {
      const q = had(p);
      if (q && Math.abs(q.width - p.width) < 0.5 && Math.abs(q.height - p.height) < 0.5) (by.get(q.id) ?? by.set(q.id, []).get(q.id)!).push(p);
      else rest.push(p);
    }
    for (const [id, ps] of by) (kept.get(id) ?? kept.set(id, []).get(id)!).push(ps);
    return { of, by, rest };
  });
  let last = Math.max(0, ...known.map((q) => Number(/(\d+)[A-Z]?$/i.exec(q.id)?.[1] ?? 0)));
  const out = split.flatMap(({ of, by, rest }) => {
    const mine: { id: string; of: P[] }[] = [];
    for (const [id, ps] of by) {
      // One number that two kinds have, such as two notches alike in size, stays with the larger group.
      if (kept.get(id)!.reduce((a, b) => (b.length > a.length ? b : a)) === ps) mine.push({ id, of: ps });
      else rest.push(...ps);
    }
    mine.sort((a, b) => b.of.length - a.of.length || a.id.length - b.id.length);
    if (!mine.length) return [{ id: `${prefix}${++last}`, of }];
    mine[0].of.push(...rest);
    return mine;
  });
  return out.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
}

const nearest = (all: number[], v: number) => all.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), all[0] ?? v);
const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1] as number | undefined;
const inBox = (d: SheetDim, b: Box, by: number) => {
  const [x, y] = d.up ? [d.at, (d.a + d.b) / 2] : [(d.a + d.b) / 2, d.at];
  return x > b.minX - by && x < b.maxX + by && y > b.minY - by && y < b.maxY + by;
};

/** How far from the panels on a slope their dimensions can stand, in points. */
const NEAR_SLOPE = 150;
interface Turned {
  angle: number;
  dims: SheetDim[];
  fits(s: Said): boolean;
}
/** The dimensions along one slope. Only what is near panels on a slope is turned, as a page has tens of thousands of lines. */
function along(r: Read, angle: number): Turned {
  const known = r.turned.find((t) => Math.abs(t.angle - angle) < SAME_SLOPE);
  if (known) return known;
  const slopes = r.faces.filter((f) => framed(f.ring).frame.angle).map((f) => f.box);
  const near = (p: Vec2) => slopes.some((b) => p.x > b.minX - NEAR_SLOPE && p.x < b.maxX + NEAR_SLOPE && p.y > b.minY - NEAR_SLOPE && p.y < b.maxY + NEAR_SLOPE);
  const turned = turnedPage(r.page.sheet, r.texts, angle, near);
  const dims = readDims(turned.page, turned.texts, r.scale, r.units).dims;
  const got = { angle, dims, fits: fitting(dims, r.K) };
  r.turned.push(got);
  return got;
}
/**
 * The dimensions that can be those of an outline, and the stretches they would run over, along x or y. On a slope they are
 * turned with it, and its two long sides don't start at the same place where the ends are plumb.
 */
function sides(r: Read, b: Box, f: Frame, ring: Vec2[] | undefined, up: boolean): { dims: SheetDim[]; over: [number, number][]; cross: [number, number] } {
  const t = f.angle && ring ? along(r, f.angle) : null;
  const pts = t ? ring!.map((p) => spin(p, -t.angle)) : null;
  const box = pts ? boxOf(pts) : b;
  const [lo, hi] = up ? [box.minY, box.maxY] : [box.minX, box.maxX];
  const cross: [number, number] = up ? [box.minX, box.maxX] : [box.minY, box.maxY];
  if (!pts) return { dims: f.angle ? [] : r.dims, over: [[lo, hi]], cross };
  if (up) return { dims: t!.dims, over: [[lo, hi]], cross };
  const over = [box.minY, box.maxY].flatMap((y): [number, number][] => {
    const on = pts.filter((p) => Math.abs(p.y - y) < 0.5).map((p) => p.x);
    return on.length > 1 ? [[Math.min(...on), Math.max(...on)]] : [];
  });
  return { dims: t!.dims, over: over.length ? over : [[lo, hi]], cross };
}

/** What a dimension says whose line ends right at both edges of a panel: that is its size, although something else is drawn. */
function atEdges(r: Read, b: Box, f: Frame, ring: Vec2[] | undefined, up: boolean): number | null {
  const { dims, over, cross: [c0, c1] } = sides(r, b, f, ring, up);
  // Closer than the joint, as one from joint to joint is no size of a panel.
  const tight = r.joint ? Math.min(0.2, 0.4 * r.joint) : 0.2;
  const far = (d: SheetDim) => Math.max(0, c0 - d.at, d.at - c1);
  const fits = (d: SheetDim) => over.some(([lo, hi]) => Math.abs(d.a - lo) < tight && Math.abs(d.b - hi) < tight && Math.abs(d.value - (hi - lo) * r.K) < 0.1 * (hi - lo) * r.K);
  return dims.filter((d) => d.inside && d.up === up && far(d) < 90 && fits(d)).sort((p, q) => far(p) - far(q))[0]?.value ?? null;
}
/** The size a dimension gives for a panel: from edge to edge, and near to it. `ring` is its outline, needed on a slope. */
function written(r: Read, b: Box, f: Frame, up: boolean, ring?: Vec2[]): number | null {
  const { dims, over: stretch, cross } = sides(r, b, f, ring, up);
  let best: { off: number; v: number } | null = null;
  for (const d of dims) {
    const on = d.up === up && stretch.find(([lo, hi]) => Math.abs(d.a - lo) <= 0.6 && Math.abs(d.b - hi) <= 0.6);
    if (!on || Math.abs(d.value - (on[1] - on[0]) * r.K) > slack(d.value, r.scale)) continue;
    const far = Math.max(0, cross[0] - d.at, d.at - cross[1]);
    if (far < 90 && (!best || far < best.off)) best = { off: far, v: d.value };
  }
  if (best) return best.v;
  const own = atEdges(r, b, f, ring, up);
  if (own !== null) return own;
  // The height of plumb ends on a slope, as it is square to the slope.
  const ends = up && f.plumb ? f.plumb * r.K : null;
  const square = (v: number) => (ends !== null && Math.abs(v - ends) < Math.abs(v - f.h * r.K) ? (v * f.h) / f.plumb! : v);
  // Dimension lines that can't be followed: the text alone, when it stands over the middle and says what is drawn.
  for (const s of r.said) {
    const far = over(s, f, up);
    if (far !== null && Math.abs(square(s.v) - (up ? f.h : f.w) * r.K) <= slack(s.v, r.scale) && (!best || far < (best as { off: number }).off)) best = { off: far, v: square(s.v) };
  }
  if (best) return (best as { v: number }).v;
  // Written sizes go before drawn ones. A little further off than lines are rounded it still counts when it stands right at
  // the panel, but not when it is longer by just the joint: then it goes from joint to joint.
  const drawn = (up ? f.h : f.w) * r.K;
  const near = r.said.filter((s) => (over(s, f, up) ?? 99) <= 30 && Math.abs(square(s.v) - drawn) <= Math.min(1.1 * r.K, 0.03 * drawn)).map((s) => square(s.v)).sort((p, q) => Math.abs(p - drawn) - Math.abs(q - drawn))[0];
  return near !== undefined && !(r.joint && Math.abs(near - drawn - r.joint * r.K) < 0.12 * r.K) ? near : null;
}

/** Square feet, or square meters. */
export const inArea = (mm2: number, units: SheetUnits) => (units === "in" ? mm2 / 92_903.04 : mm2 / 1e6);
export const areaText = (mm2: number, units: SheetUnits) => `${inArea(mm2, units).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${units === "in" ? "sq ft" : "m²"}`;

/** What is missing from the rectangle around a shape: its notches, or its corners when a side is slanted. */
function shapeWords(shape: Vec2[], w: number, h: number, say: (mm: number) => string): string {
  const round = (v: number) => say(Math.round(v / 3.175) * 3.175);
  const level = shape.every((p, i) => { const q = shape[(i + 1) % shape.length]; return Math.abs(p.x - q.x) < 3 || Math.abs(p.y - q.y) < 3; });
  // A long panel cut off along a slope: one end leans, and top and bottom are not the same length.
  const [low, top] = [0, h].map((y) => shape.filter((p) => Math.abs(p.y - y) < 3).map((p) => p.x).sort((p, q) => p - q));
  if (!level && shape.length === 4 && low.length === 2 && top.length === 2) {
    const [left, right] = [0, 1].map((i) => Math.abs(low[i] - top[i]) > 3);
    if (left !== right) return `${left ? "left" : "right"} end slanted: ${round(low[1] - low[0])} along the bottom, ${round(top[1] - top[0])} along the top`;
  }
  if (!level) return `corners from the lower left: ${shape.map((p) => `${round(p.x)} right ${round(p.y)} up`).join("; ")}`;
  // Going around counterclockwise, what lies between two corners of the rectangle's edge is cut out.
  const xs = [...new Set(shape.map((p) => Math.round(p.x)))].sort((a, b) => a - b);
  const ys = [...new Set(shape.map((p) => Math.round(p.y)))].sort((a, b) => a - b);
  const inside = (x: number, y: number) => shape.reduce((s, a, i) => { const b = shape[(i + 1) % shape.length]; return (a.y > y) !== (b.y > y) && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y) ? !s : s; }, false);
  let cuts: Box[] = [];
  for (let j = 1; j < ys.length; j++) for (let i = 1; i < xs.length; i++) {
    if (inside((xs[i] + xs[i - 1]) / 2, (ys[j] + ys[j - 1]) / 2)) continue;
    const cell = { minX: xs[i - 1], maxX: xs[i], minY: ys[j - 1], maxY: ys[j] };
    const beside = cuts.find((c) => c.maxX === cell.minX && c.minY === cell.minY && c.maxY === cell.maxY);
    if (beside) beside.maxX = cell.maxX;
    else cuts.push(cell);
  }
  cuts = cuts.reduce<Box[]>((out, c) => { const under = out.find((q) => q.minX === c.minX && q.maxX === c.maxX && q.maxY === c.minY); if (under) under.maxY = c.maxY; else out.push(c); return out; }, []);
  return cuts.map((c) => `${round(wide(c))} wide x ${round(high(c))} high cut out, ${c.minY < 3 ? "bottom" : h - c.maxY < 3 ? "top" : "middle"} ${c.minX < 3 ? "left" : w - c.maxX < 3 ? "right" : "middle"}${c.minX < 3 || w - c.maxX < 3 ? "" : `, ${round(c.minX)} from the left`}`).join("; ");
}

/** Reads pages of a PDF for `sheetColors` and `makeCutList`. */
export async function readCutPage(pdf: OpenPdf, page: number): Promise<CutPage> {
  const { sheet, scales } = await pdf.sheet(page, EVERY_LINE);
  const px = await pdf.pixels(page, lookAt(sheet.width, sheet.height));
  return { page, sheet, scales, look: px };
}

/** The colors whose name has these words, or the one written as #rrggbb. */
export function colorNamed(colors: SheetColor[], ask: string): SheetColor[] {
  const code = ofCode(ask);
  if (code) return [{ name: null, ...code }];
  const plain = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const exact = colors.filter((c) => c.name && plain(c.name) === plain(ask));
  return exact.length ? exact : colors.filter((c) => c.name && plain(ask).trim().split(" ").every((w) => plain(c.name!).includes(` ${w}`)));
}
export const hexOf = (rgb: Rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const CODE = /^#[0-9a-f]{6}$/i;
/** Whether a type and color has no name, only its value on the sheets. */
export const isCode = (name: string) => CODE.test(name.trim());
/** What goes on paper for a shop: a color value by itself tells nobody which material to take. */
export const shownName = (name: string) => (isCode(name) ? `No name given, color ${name.trim()}` : name);

/** What a color is called on the drawing and in corrections. */
export const wordsOf = (c: SheetColor) => c.name ?? hexOf(c.rgb);

// ---- Every color of a set ----

/** One type and color of a set with its list, or why it has none. */
export interface ColorList {
  color: SheetColor;
  name: string;
  list: CutList | null;
  problem?: string;
}
export interface CutLists {
  colors: ColorList[];
  units: SheetUnits;
  checks: CutCheck[];
}
// ---- Types that share a color ----

/** A type of the color key, by its codes: "M5", or "P1,P2" for one entry with two. */
interface KeyType {
  label: string;
  codes: string[];
  name: string;
}
const typeFor = (c: SheetColor): KeyType => ({ label: codesIn(c.name!).join(",") || c.name!, codes: codesIn(c.name!), name: c.name! });
const keyEntries = (pages: CutPage[]) => namedOn(pages).filter((c) => c.name);
/** The types that the color key has for this color, in its order, each once. */
function keyTypes(pages: CutPage[], color: { rgb: Rgb }): KeyType[] {
  const out: KeyType[] = [];
  for (const c of keyEntries(pages)) if (alike(c, color, 3) && !out.some((t) => t.label === typeFor(c).label)) out.push(typeFor(c));
  return out;
}
const codesOfKey = (pages: CutPage[]) => new Set(keyEntries(pages).flatMap((c) => codesIn(c.name!)));
/** Whether types of one color can be listed apart: each has its code, and the walls name at least one of them. */
function apart(pages: CutPage[], types: KeyType[]): boolean {
  if (types.length < 2 || types.some((t) => !t.codes.length)) return false;
  const known = codesOfKey(pages);
  return pages.some((p) => typeMarks(p.sheet, known).some((m) => types.some((t) => t.codes.includes(m.code))));
}
const orList = (all: string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`);

/**
 * Says of each panel which type it is, where several share the color. When only some of them were asked for, those of the
 * others are left out, and those that nothing settles are counted with the first of the key, so that none counts twice.
 */
function typesOf(pages: CutPage[], color: SheetColor, pieces: Found[], areas: CutArea[], checks: CutCheck[]) {
  const given = pieces.some((p) => p.fix?.type);
  const inKey = keyTypes(pages, color);
  const split = apart(pages, inKey);
  if (inKey.length > 1 && !split && !given) {
    checks.push({ text: `The color key has ${inKey.map((t) => `"${t.name}"`).join(" and ")} in the same color, and nothing on the walls says which is which. All of the color is counted here; ask which panels are which.` });
    return;
  }
  const known = codesOfKey(pages);
  const others = new Set(keyEntries(pages).filter((c) => !alike(c, color, 3)).flatMap((c) => codesIn(c.name!)));
  const typeOf = (code: string) => inKey.find((t) => t.codes.includes(code))?.label ?? (others.has(code) ? null : code);
  const marks = new Map(pages.filter((p) => !unreadable(p.sheet)).map((p) => [p.page, typeMarks(p.sheet, known)]));
  const clean = (s: string) => s.toUpperCase().replace(/\s+/g, "");
  const types = panelTypes(pieces.map((p) => ({ page: p.page, area: p.area, ring: p.ring, width: p.width, height: p.height, ribbed: p.ribbed, ...(p.fix?.type ? { given: typeOf(clean(p.fix.type)) ?? clean(p.fix.type) } : {}) })), inKey.map((t) => t.label), typeOf, marks);
  if (!types) return;
  const all = [...new Set([...inKey.map((t) => t.label), ...types.flatMap((t) => (t === null ? [] : [t]))])];
  const either = orList(inKey.length > 1 ? inKey.map((t) => t.label) : all);
  // The types asked for, by their names. A color chosen by its value asks for all of them.
  const asked = color.name === null ? inKey : inKey.filter((t) => called(color).some((c) => typeFor(c).label === t.label));
  const part = split && asked.length > 0 && asked.length < inKey.length;
  // A type the key doesn't have goes with the one of the color its callout names, else with the first, as one that nothing settles.
  const owner = (t: string | null) => {
    const own = inKey.find((k) => k.label === t);
    if (own) return own;
    const color = [...marks.values()].flat().find((m) => m.code === t && m.color)?.color;
    return inKey.find((k) => color && colorWord(k.name) === color) ?? inKey[0];
  };
  const count = new Map<string, number>();
  let [elsewhere, unsettled] = [0, 0];
  pieces.forEach((p, i) => {
    const t = types[i];
    const skipped = areas.find((a) => a.letter === p.area)!.out || p.out;
    if (!skipped && t !== null) count.set(t, (count.get(t) ?? 0) + 1);
    const other = part && !asked.includes(owner(t));
    p.type = t ?? either;
    if (other) {
      if (!skipped) t === null ? unsettled++ : elsewhere++;
      p.out = true;
      p.elsewhere = true;
      delete p.doubt;
    } else if (t === null && !skipped) {
      p.doubt = [p.doubt, `It can be ${either}: they are painted alike, and no callout on the sheet settles it. Ask, and give its type.`].filter(Boolean).join(" ");
    }
  });
  if (count.size) checks.push({ text: `This color stands for ${all.join(" and ")}. By the callouts on the sheet${given ? " and what was given by hand" : ""}: ${[...count].map(([t, k]) => `${n(k, "panel")} ${t}`).join(", ")}. Compare a few with the sheet.` });
  if (elsewhere) checks.push({ text: `${n(elsewhere, "panel")} of this color ${elsewhere === 1 ? "is" : "are"} of another type, so not in this list.` });
  if (unsettled) checks.push({ unsure: "all", text: `${n(unsettled, "panel")} of this color could be ${either}. ${unsettled === 1 ? "It is" : "They are"} counted with ${inKey[0].label}, not here, until someone says which.` });
  if (pieces.every((p) => p.out) && (elsewhere || unsettled)) throw new CutListProblem(`No panel of this color is settled as ${asked.map((t) => t.label).join(" or ")}.${unsettled ? ` ${n(unsettled, "panel")} could be, and ${unsettled === 1 ? "is" : "are"} counted with ${inKey[0].label} until someone says which.` : ""}`);
}

/** The colors of the color key, each once. Two names for one color are one here, unless the walls tell their types apart. */
export function namedColors(pages: CutPage[]): SheetColor[] {
  const out: SheetColor[] = [];
  const plain = (s: string | null) => s!.toLowerCase().replace(/[^a-z0-9]+/g, "");
  for (const p of pages) for (const c of colorKey(p)) {
    if (out.some((q) => [q.name, ...(q.also ?? [])].some((s) => plain(s) === plain(c.name)))) continue;
    const same = apart(pages, keyTypes(pages, c)) ? undefined : out.find((q) => alike(q, c, 3));
    if (same) (same.also ??= []).push(c.name!);
    else out.push({ ...c });
  }
  return out;
}
export const nameOf = (c: SheetColor) => (c.name ? [c.name, ...(c.also ?? [])].join(" / ") : hexOf(c.rgb));

/** The list of one color of a set. A color without panels is no mistake there. */
export function oneOfAll(pages: CutPage[], color: SheetColor, o: CutListOptions): ColorList {
  try {
    return { color, name: nameOf(color), list: makeCutList(pages, color, o) };
  } catch (e) {
    if (!(e instanceof CutListProblem)) throw e;
    return { color, name: nameOf(color), list: null, problem: e.message };
  }
}

/** Panels of two lists that lie at one place, so that one of them is counted twice. */
export const samePlaces = (a: CutList, b: CutList): [CutPiece, CutPiece][] =>
  a.pieces.flatMap((p): [CutPiece, CutPiece][] => {
    const other = !p.out && b.pieces.find((q) => !q.out && q.page === p.page && Math.min(p.box.maxX, q.box.maxX) - Math.max(p.box.minX, q.box.minX) > 0.5 * Math.min(wide(p.box), wide(q.box)) && Math.min(p.box.maxY, q.box.maxY) - Math.max(p.box.minY, q.box.minY) > 0.5 * Math.min(high(p.box), high(q.box)));
    return other ? [[p, other]] : [];
  });

/** Puts the lists of all colors together, with what only shows when they lie side by side. `chosen`: only these were asked for, so others are no gap. */
export function togetherLists(pages: CutPage[], colors: ColorList[], fixes?: CutFixes, chosen = false): CutLists {
  const checks: CutCheck[] = [];
  const lists = colors.flatMap((c) => (c.list ? [{ ...c, list: c.list }] : []));
  for (const c of colors) if (c.color.also) checks.push({ text: `The color key shows ${[c.color.name, ...c.color.also].map((s) => `"${s}"`).join(" and ")} in the same color. They are counted as one; ask which panels are which.` });
  for (const c of colors) if (!c.list) checks.push({ text: `${c.name}: ${c.problem}` });
  // Two colors that are nearly the same, or a panel of two colors.
  for (const [i, a] of lists.entries()) for (const b of lists.slice(i + 1)) {
    const twice = samePlaces(a.list, b.list).map(([p]) => p);
    if (twice.length) checks.push({ page: twice[0].page, box: twice[0].box, ids: [...new Set(twice.map((p) => p.id))], text: `${n(twice.length, "panel")} of ${a.name} ${twice.length === 1 ? "lies" : "lie"} at the same place as panels of ${b.name}, so ${twice.length === 1 ? "it is" : "they are"} counted twice. Leave ${twice.length === 1 ? "it" : "them"} out of one of the two.` });
  }
  const nowhere = (fixes?.extras ?? []).filter((e) => e.color !== undefined && !colors.some((c) => isColor(c.color, e.color!)));
  for (const e of nowhere) checks.push({ text: `Folded edges, waste, a sheet size, a profile or fasteners were given for "${e.color}", which is ${chosen ? "none of the colors that were counted" : "no color of the color key"}.` });
  const none = sheetColors(pages).filter((c) => !c.name && !colors.some((q) => alike(q.color, c)));
  if (none.length && !chosen) checks.push({ text: `${n(none.length, "color")} on the sheets ${none.length === 1 ? "is" : "are"} not in the color key, so nothing of ${none.length === 1 ? "it" : "them"} was counted: ${none.slice(0, 8).map((c) => hexOf(c.rgb)).join(", ")}${none.length > 8 ? " and more" : ""}. Most often these are windows, doors or shading.` });
  if (lists.length > 1) checks.push({ text: "Panel numbers start again for each type and color, so give the color along with the number." });
  return { colors, units: lists[0]?.list.units ?? unitsOf(pages.flatMap((p) => joinTexts(p.sheet.texts))), checks };
}
export const NO_KEY = "No color key with names was found on these pages, so it isn't known which colors are panels. Choose the colors one by one.";
