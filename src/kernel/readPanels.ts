// Reads panels and holes from what a PDF page shows (kernel/sheetPage): real outlines with their numbers, and holes with
// their sizes, in mm of the building. People drill from the result, so nothing is guessed silently: where the sheet leaves
// something open, or says one thing and draws another, there is a doubt that names the panel and the place.
//
// Sheets draw holes as dots larger than the hole, and programs round lines when they print. So sizes come from the texts
// where there are any (dimensions, and the legend for the holes), and from the lines only where nothing is written.
import RBush from "rbush";
import { sizeText } from "./panels";
import { MARK } from "./panelNumber";
import { booleanPolygons, enclosedRegions, interiorPoint, pointInRing, ringArea } from "./regionOps";
import { type SheetDim, type SheetUnits, type Stretch, joinTexts, lengthIn, readDims, slack, unitsOf } from "./sheetDims";
import { POINT_MM, type SheetDot, type SheetPage, type SheetText } from "./sheetPage";
import type { Entity } from "./types";
import { type Vec2, dist } from "./vec";

export interface ReadOptions {
  /** Model mm per mm of paper. Missing: what the dimensions say, else the only scale written on the page. */
  scale?: number;
  /** The scales written on the page. */
  named?: number[];
  /** Only numbers that begin with this are panels, such as "M-". */
  numbers?: string;
  /** Widths of the holes, mm, by the color of the dots; "all" for every color. */
  holes?: Record<string, number>;
  /** Take sizes from the lines, not from the dimensions. */
  drawn?: boolean;
}

export interface HoleKind {
  /** black, blue, ... or "open" for a circle that isn't filled. */
  color: string;
  count: number;
  /** Width of the dots as they are drawn, mm of the building. */
  drawn: number;
  /** Width of the hole, mm. Null when the sheet doesn't say and the dots are too large to be true. */
  size: number | null;
  from: "given" | "legend" | "note" | "drawn" | null;
  /** What the legend calls it. */
  words?: string;
  fixed?: true;
}
export interface ReadHole {
  at: Vec2;
  /** Index into `kinds`. */
  kind: number;
  /** Its distances come from dimensions, along x and along y. */
  written: [boolean, boolean];
}
export interface ReadPanel {
  mark: string | null;
  /** From the lower left corner of the page, mm of the building, counterclockwise. */
  ring: Vec2[];
  width: number;
  height: number;
  /** As the lines have it. */
  drawn: { width: number; height: number };
  /** The size comes from dimensions, across and up. */
  written: [boolean, boolean];
  holes: ReadHole[];
  /** The text that says it gets no holes. */
  none?: string;
  /** Put together from single lines, not drawn as one shape. */
  traced?: true;
  /** Where the number stands, and how high the letters are, mm of the building. */
  label?: { at: Vec2; height: number };
}
export interface ReadDoubt {
  type:
    | "scale" | "hole-size" | "no-outline" | "no-number" | "same-number" | "size-differs" | "sums" | "hole-outside" | "hole-on-edge" | "holes-though-none" | "two-outlines" | "traced" | "numbers" | "unread" | "not-measured";
  panels: string[];
  text: string;
  at?: Vec2;
  /** Index of the panel it is about, when it is one. */
  panel?: number;
  /** Of a size that differs, mm. `whole`: from edge to edge of the panel. */
  sizes?: { written: number; drawn: number; up: boolean; whole: boolean };
}
export interface PanelReading {
  scale: number;
  units: SheetUnits;
  panels: ReadPanel[];
  kinds: HoleKind[];
  /** What a person has to look at before anyone cuts or drills. */
  doubts: ReadDoubt[];
  /** How it was read, and what was left out on purpose. */
  notes: string[];
  /** Dimensions on the page: found, and those that agree with the lines. */
  dims: { found: number; agree: number };
}
/** Why a page can't be read. */
export class SheetProblem extends Error {}

/** Narrower than this is no panel but a label, mm. Our own choice, as are the next ones. */
const MIN_PANEL = 60;
/** Larger than this no panel is sold, mm: Trespa's longest board is 4270. With some room. */
const MAX_PANEL = 6500;
const MAX_HOLE = 30;
const MIN_HOLE = 1;
/** Dots wider than this on paper (points) are not holes on an elevation. */
const MAX_DOT = 9;
/** Lines whose ends miss each other by less than this on paper meet. */
const REACH = 0.45;
/** Places nearer to each other than this on paper are the same line. */
const SAME = 0.3;
/** A dimension ends at a line when it is no farther from it than this on paper. */
const TOUCH = 0.6;
/** Rows of dimensions that add up to within this are right: 1/16". */
const SUM = 1.6;

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
const boxOf = (pts: Vec2[]): Box => pts.reduce((b, p) => ({ minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
const wide = (b: Box) => b.maxX - b.minX;
const high = (b: Box) => b.maxY - b.minY;
const middle = (b: Box): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const within = (a: Box, b: Box, by = 0.5) => a.minX >= b.minX - by && a.maxX <= b.maxX + by && a.minY >= b.minY - by && a.maxY <= b.maxY + by;
/** How much of `a` lies in `b`, 0 to 1. */
const share = (a: Box, b: Box) => (Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY))) / Math.max(1e-9, wide(a) * high(a));
const textBox = (t: SheetText): Box => {
  const [c, s] = [Math.abs(Math.cos(t.angle)), Math.abs(Math.sin(t.angle))];
  const [x, y] = [(t.w * c + t.h * 0.72 * s) / 2, (t.w * s + t.h * 0.72 * c) / 2];
  return { minX: t.c.x - x, maxX: t.c.x + x, minY: t.c.y - y, maxY: t.c.y + y };
};
const family = (mark: string) => (/^[a-z]+/i.exec(mark)?.[0] ?? "").toUpperCase();

/** How a person calls a color. */
export function colorName(c: string | null): string {
  const m = c && /^#(..)(..)(..)$/.exec(c);
  if (!m) return c === null ? "open" : "patterned";
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16) / 255);
  const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
  if (hi - lo < 0.12) return hi < 0.3 ? "black" : hi > 0.93 ? "white" : "gray";
  const hue = ((hi === r ? (g - b) / (hi - lo) : hi === g ? 2 + (b - r) / (hi - lo) : 4 + (r - g) / (hi - lo)) * 60 + 360) % 360;
  return hue < 18 || hue >= 340 ? "red" : hue < 45 ? "orange" : hue < 70 ? "yellow" : hue < 165 ? "green" : hue < 200 ? "cyan" : hue < 262 ? "blue" : "purple";
}

interface Outline {
  pts: Vec2[];
  box: Box;
  area: number;
  order: number;
  fill: string | null;
  filled: boolean;
  traced?: true;
}
interface Mark {
  text: string;
  t: SheetText;
  box: Box;
}

/** Points on a straight side say nothing. */
function corners(pts: Vec2[]): Vec2[] {
  const out = pts.filter((p, i) => {
    const [a, b] = [pts[(i + pts.length - 1) % pts.length], pts[(i + 1) % pts.length]];
    const l = dist(a, b);
    return l < 1e-6 || Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / l > 0.05;
  });
  return ringArea(out) < 0 ? out.reverse() : out;
}

/** 26 11/16", and 28.333" where no 64th fits. */
export function lengthText(mm: number, units: SheetUnits): string {
  if (units === "mm") return `${+mm.toFixed(1)} mm`;
  const fine = (mm / 25.4) * 64;
  return Math.abs(Math.round(fine) - fine) < 0.04 ? sizeText(mm, "inches") : `${+(mm / 25.4).toFixed(3)}"`;
}

/** Why there is nothing to read, or null. */
export function unreadable(page: SheetPage): string | null {
  const lines = page.shapes.length + page.dots.length;
  if (page.pictured > 0.4 && lines < 200) return "This page is a scan or a photo: a picture with no lines or texts in it, so there is nothing to read panels and holes from. Ask for the PDF that the drawing program made, or put this one behind the drawing and trace it.";
  if (lines < 5) return "This page has no lines to read panels from.";
  return null;
}

/** Reads a page. Throws a SheetProblem when there is nothing to read, or no scale. */
export function readPanels(page: SheetPage, o: ReadOptions = {}): PanelReading {
  const no = unreadable(page);
  if (no) throw new SheetProblem(no);
  const texts = joinTexts(page.texts);
  const units = unitsOf(texts);
  const doubts: ReadDoubt[] = [];
  const notes: string[] = [];
  const say = (mm: number) => lengthText(mm, units);

  // ---- The scale ----
  const named = [...new Set(o.named ?? [])];
  const told = readDims(page, texts, undefined, units).scale;
  const near = (a: number, b: number) => Math.abs(a / b - 1) < 0.012;
  let scale = o.scale;
  if (scale === undefined) {
    scale = (told && (named.find((k) => near(k, told.value)) ?? told.value)) || (named.length === 1 ? named[0] : undefined);
    if (scale === undefined) throw new SheetProblem(named.length ? "The page names several scales, and too few dimensions could be read to tell which one is right. Say which scale the panels are drawn at." : "No scale is written on the page, and too few dimensions could be read to work it out. Say at which scale it was printed.");
    if (told && !near(told.value, scale)) scale = told.value;
  }
  const words = (k: number) => `1:${+k.toFixed(k < 10 ? 2 : 1)}`;
  if (told && !near(told.value, scale)) doubts.push({ type: "scale", panels: [], text: `The page was read at ${words(scale)}, but its dimensions fit ${words(told.value)} (${told.agree} of ${told.of} agree). All sizes that come from lines would be wrong by that much.` });
  else if (told && o.scale === undefined && named.length && !named.some((k) => near(k, scale!))) doubts.push({ type: "scale", panels: [], text: `The page says ${named.map(words).join(" and ")}, but its dimensions fit ${words(scale)} (${told.agree} of ${told.of} agree). It was probably printed smaller or larger than it was drawn. ${words(scale)} was used.` });
  else if (!told) doubts.push({ type: "scale", panels: [], text: `Too few dimensions could be read to check the scale. ${words(scale)} is ${o.scale === undefined ? "what the page says" : "the scale you gave"}. Measure one known size before you use anything.` });
  const K = scale * POINT_MM;
  const read = readDims(page, texts, scale, units);
  const mm = (p: Vec2): Vec2 => ({ x: p.x * K, y: p.y * K });

  // ---- Outlines that are drawn as one shape ----
  const boxes = texts.map((t) => ({ t, ...textBox(t) }));
  const textTree = new RBush<(typeof boxes)[number]>().load(boxes);
  const light = (c: string | null) => c === null || c === "#ffffff";
  const shapes: Outline[] = [];
  /** Small shapes around a text: labels. Their sides are no joints. */
  const labels = new Set<number>();
  page.shapes.forEach((s, order) => {
    if (!s.closed) return;
    const box = boxOf(s.pts);
    if (textTree.search(box).some((t) => within(t, box, 1) && wide(t) * high(t) * (MARK.test(t.t.text) ? 4 : 9) > wide(box) * high(box))) return void labels.add(order);
    if (s.cut || s.dashed || s.pts.length > 80 || (light(s.fill) && light(s.stroke))) return;
    if (Math.min(wide(box), high(box)) * K < MIN_PANEL || Math.max(wide(box), high(box)) * K > MAX_PANEL) return;
    const pts = corners(s.pts);
    if (pts.length < 3) return;
    shapes.push({ pts, box, area: Math.abs(ringArea(pts)), order, fill: s.fill, filled: s.fill !== null && s.fill !== "pattern" });
  });
  // What is drawn later covers what is under it.
  const tree = new RBush<Box & { s: Outline }>().load(shapes.map((s) => ({ ...s.box, s })));
  const covered = new Map<Outline, Outline>();
  for (const s of shapes)
    for (const { s: q } of tree.search(s.box)) {
      if (q.order <= s.order || covered.has(s)) continue;
      const over = share(s.box, q.box);
      if (over < 0.6) continue;
      const area = s.pts.length === 4 && q.pts.length === 4 ? over : booleanPolygons([s.pts], [q.pts], "intersect").reduce((sum, r) => sum + ringArea(r), 0) / s.area;
      if ((q.filled && area > 0.6 && q.area < 30 * s.area) || (area > 0.97 && q.area < 1.03 * s.area)) covered.set(s, q);
    }
  const seen = shapes.filter((s) => !covered.has(s));
  const seenTree = new RBush<Box & { s: Outline }>().load(seen.map((s) => ({ ...s.box, s })));
  const around = (p: Vec2) => seenTree.search({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }).map((x) => x.s).filter((s) => pointInRing(p, s.pts)).sort((a, b) => a.area - b.area);

  // ---- Panel numbers ----
  const tagged = (t: SheetText) => page.dots.some((d) => d.r > 0.4 * t.h && dist(d.c, t.c) < d.r) || page.shapes.some((s) => s.curved && s.closed && s.pts.length < 80 && wide(boxOf(s.pts)) < 4 * t.w && pointInRing(t.c, s.pts));
  const collect = (is: (s: string) => boolean): Mark[] => {
    const out: Mark[] = [];
    for (const t of texts) if (is(t.text) && !out.some((m) => m.text === t.text && dist(m.t.c, t.c) < t.h) && !tagged(t)) out.push({ text: t.text, t, box: textBox(t) });
    return out;
  };
  const begins = o.numbers?.trim().toUpperCase();
  let marks = collect(begins ? (s) => s.toUpperCase().startsWith(begins) && /^[A-Z]*[-. ]?\d{1,4}[A-Z]?$/i.test(s) : (s) => MARK.test(s));

  // ---- Which outline belongs to which number ----
  const dimLines = new Map<number, Stretch[]>();
  for (const l of read.lines) for (const k of [Math.floor(l.at), Math.floor(l.at) + 1]) dimLines.set(k * 2 + Number(l.up), [...(dimLines.get(k * 2 + Number(l.up)) ?? []), l]);
  const isDim = (p: Vec2, q: Vec2) => {
    const up = Math.abs(p.x - q.x) < 0.06;
    if (!up && Math.abs(p.y - q.y) >= 0.06) return false;
    const [at, a, b] = up ? [p.x, Math.min(p.y, q.y), Math.max(p.y, q.y)] : [p.y, Math.min(p.x, q.x), Math.max(p.x, q.x)];
    return (dimLines.get(Math.round(at) * 2 + Number(up)) ?? []).some((l) => Math.abs(l.at - at) < 0.3 && a > l.a - 6 && b < l.b + 6);
  };
  let joints: Entity[] | null = null;
  /** Every line that can be the edge of a panel, a little longer than drawn, so that corners close. */
  const lines = (): Entity[] => {
    if (joints) return joints;
    joints = [];
    /** Shapes that meet are often drawn with the same line twice, and the time grows with every line that lies on another. */
    const had = new Set<string>();
    page.shapes.forEach((s, order) => {
      if (s.dashed || labels.has(order) || (light(s.fill) && light(s.stroke))) return;
      const box = boxOf(s.pts);
      if (Math.max(wide(box), high(box)) < 2 || (s.fill === null && s.pts.length === 2 && isDim(s.pts[0], s.pts[1]))) return;
      const n = s.pts.length;
      for (let i = 0; i < (s.closed ? n : n - 1); i++) {
        const [p, q] = [s.pts[i], s.pts[(i + 1) % n]];
        const l = dist(p, q);
        if (l < 0.5) continue;
        const [from, to] = [`${p.x},${p.y}`, `${q.x},${q.y}`];
        const key = from < to ? `${from} ${to}` : `${to} ${from}`;
        if (had.has(key)) continue;
        had.add(key);
        const e = { x: ((q.x - p.x) / l) * REACH, y: ((q.y - p.y) / l) * REACH };
        joints!.push({ id: `l${joints!.length}`, kind: "line", layerId: "0", a: mm({ x: p.x - e.x, y: p.y - e.y }), b: mm({ x: q.x + e.x, y: q.y + e.y }) } as Entity);
      }
    });
    return joints;
  };
  /** The spaces between those lines, worked out once: a sheet can have hundreds of numbers without an outline. */
  let spaces: ReturnType<typeof enclosedRegions> | null = null;
  const place = (list: Mark[]): Map<Mark, Outline> => {
    const out = new Map<Mark, Outline>();
    const used = new Map<Outline, Mark[]>();
    const loose: Mark[] = [];
    for (const m of list) {
      const s = around(m.t.c)[0];
      if (s) used.set(s, [...(used.get(s) ?? []), m]);
      else loose.push(m);
    }
    for (const [s, ms] of used) {
      const inside = ms.filter((m) => share(m.box, s.box) > 0.9);
      // Several whole numbers in one shape: it is the wall behind the panels.
      if (new Set(inside.map((m) => m.text)).size > 1) {
        loose.push(...ms);
        continue;
      }
      const best = ms.reduce((a, b) => (share(b.box, s.box) > share(a.box, s.box) + 1e-6 ? b : a));
      out.set(best, s);
      loose.push(...ms.filter((m) => m !== best && !(m.text === best.text)));
    }
    // A number wider than its panel, or written across the joint, belongs to the one beside it that has none.
    const taken = new Set(out.values());
    const pairs = loose.flatMap((m) => seenTree.search(m.box).map(({ s }) => ({ m, s, part: share(m.box, s.box) }))).filter((x) => !taken.has(x.s) && x.part > 0.04 && !(used.get(x.s) && x.part > 0.9)).sort((a, b) => b.part - a.part);
    for (const { m, s } of pairs)
      if (!out.has(m) && !taken.has(s)) {
        out.set(m, s);
        taken.add(s);
      }
    // The rest: the smallest space between lines around the number.
    for (const m of loose) {
      if (out.has(m)) continue;
      const ring = (spaces ??= enclosedRegions(lines()))(mm(m.t.c));
      if (!ring) continue;
      const pts = corners(ring.map((p) => ({ x: p.x / K, y: p.y / K })));
      const box = boxOf(pts);
      if (pts.length < 3 || Math.min(wide(box), high(box)) * K < MIN_PANEL || Math.max(wide(box), high(box)) * K > MAX_PANEL) continue;
      if (list.some((q) => q !== m && q.text !== m.text && pointInRing(q.t.c, pts))) continue;
      if ([...out.values()].some((s) => share(box, s.box) > 0.9 && share(s.box, box) > 0.5)) continue;
      out.set(m, { pts, box, area: Math.abs(ringArea(pts)), order: Infinity, fill: null, filled: false, traced: true });
    }
    return out;
  };
  let placed = place(marks);
  if (!begins) {
    if (!placed.size) {
      // Some sheets number panels 1, 2, 3.
      const bare = collect((s) => /^\d{1,4}[A-Z]?$/i.test(s) && !/^0/.test(s) && !read.dims.some((d) => d.text === s));
      const got = place(bare);
      if (got.size > 1 && got.size * 2 > bare.length) [marks, placed] = [[...got.keys()], got];
      if (got.size > 1 && got.size * 2 > bare.length) doubts.push({ type: "numbers", panels: [], text: `The panels have plain numbers (${[...got.keys()].slice(0, 5).map((m) => m.text).join(", ")}). A size without a unit looks the same, so look at each one.` });
    } else {
      // The kind of number that most panels have. Others, such as W3 for a window, only count when they have their own outlines.
      const kinds = new Map<string, { all: number; own: number }>();
      for (const m of marks) {
        const k = kinds.get(family(m.text)) ?? { all: 0, own: 0 };
        kinds.set(family(m.text), { all: k.all + 1, own: k.own + Number(placed.has(m)) });
      }
      const main = [...kinds].sort((a, b) => b[1].own - a[1].own)[0][0];
      const holesIn = (s: Outline) => page.dots.filter((d) => pointInRing(d.c, s.pts)).length;
      const keep = (f: string) => f === main || marks.every((m) => family(m.text) !== f || (placed.has(m) && holesIn(placed.get(m)!) > 1));
      const out = [...kinds.keys()].filter((f) => !keep(f));
      if (out.length) {
        const gone = marks.filter((m) => out.includes(family(m.text)));
        notes.push(`Taken for something else than panel numbers: ${[...new Set(gone.map((m) => m.text))].slice(0, 12).join(", ")}.`);
        marks = marks.filter((m) => !gone.includes(m));
        placed = place(marks);
      }
    }
  }

  // ---- Panels ----
  type P = { mark: Mark | null; s: Outline; dots: { d: SheetDot; kind: number }[] };
  const ps: P[] = [...placed].map(([mark, s]) => ({ mark, s, dots: [] }));
  // Dots that can be holes. A ring around one is there to see it better; of two filled ones the upper one shows.
  const spots = new Map<string, SheetDot>();
  const spot = (p: Vec2, i = 0, j = 0) => `${Math.round(p.x) + i},${Math.round(p.y) + j}`;
  for (const d of page.dots) {
    if ((light(d.fill) && light(d.stroke)) || 2 * d.r > 60) continue;
    if (textTree.search({ minX: d.c.x - d.r, minY: d.c.y - d.r, maxX: d.c.x + d.r, maxY: d.c.y + d.r }).some((t) => dist(t.t.c, d.c) < d.r && t.t.h > 0.4 * d.r)) continue;
    const key = [0, -1, 1].flatMap((i) => [0, -1, 1].map((j) => spot(d.c, i, j))).find((k) => spots.has(k) && dist(spots.get(k)!.c, d.c) < 0.5);
    const old = key && spots.get(key)!;
    // A black dot that was made a colored one by its line alone: the line is most of what shows.
    if (old && light(d.fill) && !light(d.stroke) && (d.edge ?? 0) >= 0.5 * d.r && Math.abs(d.r / old.r - 1) < 0.1 && colorName(old.fill) === "black" && colorName(d.stroke) !== "black") {
      spots.set(key, { ...old, fill: d.stroke });
      continue;
    }
    if (old && (light(d.fill) ? !light(old.fill) || old.r <= d.r : !light(old.fill) && d.r < 0.8 * old.r && d.fill === old.fill)) continue;
    spots.set(key || spot(d.c), d);
  }
  const dots = [...spots.values()];
  const small = dots.filter((d) => 2 * d.r <= MAX_DOT && 2 * d.r * K <= 150);
  const colorOf = (d: SheetDot) => (light(d.fill) ? "open" : colorName(d.fill));
  const holder = (d: SheetDot) => ps.filter((p) => d.c.x >= p.s.box.minX && d.c.x <= p.s.box.maxX && d.c.y >= p.s.box.minY && d.c.y <= p.s.box.maxY && pointInRing(d.c, p.s.pts)).sort((a, b) => a.s.area - b.s.area)[0];

  // Outlines without a number: panels when they have holes, or look like the others and stand beside them.
  const own = new Set(ps.map((p) => p.s));
  const looks = new Map<string, number>();
  for (const p of ps) if (p.s.fill && !light(p.s.fill)) looks.set(p.s.fill, (looks.get(p.s.fill) ?? 0) + 1);
  const bare = seen.filter((s) => !own.has(s) && !ps.some((p) => share(p.s.box, s.box) > 0.5 || share(s.box, p.s.box) > 0.5));
  for (const s of bare.sort((a, b) => a.area - b.area)) {
    if (ps.some((p) => share(p.s.box, s.box) > 0.5)) continue;
    const mine = small.filter((d) => pointInRing(d.c, s.pts));
    const reach = 60 / K;
    const alike = (looks.get(s.fill ?? "") ?? 0) >= 3 && ps.some((p) => p.mark && share({ minX: s.box.minX - reach, maxX: s.box.maxX + reach, minY: s.box.minY - reach, maxY: s.box.maxY + reach }, p.s.box) > 0);
    // Holes stand near the corners; a dot somewhere in a shape is something else.
    const corner = mine.length >= 4 && [s.box.minX, s.box.maxX].every((x) => mine.some((d) => Math.abs(d.c.x - x) * K < 160)) && [s.box.minY, s.box.maxY].every((y) => mine.some((d) => Math.abs(d.c.y - y) * K < 160));
    if (alike || corner) ps.push({ mark: null, s, dots: [] });
  }
  if (!ps.length) throw new SheetProblem(marks.length ? `Numbers such as ${marks.slice(0, 3).map((m) => m.text).join(", ")} were found, but no closed outline around any of them, so no panel could be read. The page can still be traced.` : page.texts.length < 5 ? "This page has lines but hardly any text that can be read (some programs draw letters as lines), and no outlines with holes in them. The page can still be traced." : "No panels were found: no closed outline with a panel number such as M-12 in it. If the numbers look different, say how they begin.");
  ps.sort((a, b) => Math.round((b.s.box.maxY - a.s.box.maxY) / 4) || a.s.box.minX - b.s.box.minX);

  // ---- Holes ----
  const kinds: HoleKind[] = [];
  const outside: SheetDot[] = [];
  const kindOf = (d: SheetDot) => {
    const color = colorOf(d);
    const drawn = 2 * d.r * K;
    const i = kinds.findIndex((k) => k.color === color && Math.abs(k.drawn / drawn - 1) < 0.25);
    return i >= 0 ? i : kinds.push({ color, count: 0, drawn, size: null, from: null }) - 1;
  };
  for (const d of small) {
    const p = holder(d);
    if (!p) {
      outside.push(d);
      continue;
    }
    const kind = kindOf(d);
    kinds[kind].count++;
    p.dots.push({ d, kind });
  }
  holeSizes(kinds, dots.filter((d) => !ps.some((p) => p.dots.some((x) => x.d === d))), texts, units, o.holes, colorOf);
  // Dots of one color and one hole, drawn in two sizes, are one kind.
  const alike = kinds.map((k, i) => kinds.findIndex((q, j) => j === i || (k.size !== null && q.color === k.color && q.size === k.size && q.from !== "drawn")));
  const kept = [...new Set(alike)];
  kinds.forEach((k, i) => alike[i] !== i && (kinds[alike[i]].count += k.count));
  for (const p of ps) for (const d of p.dots) d.kind = kept.indexOf(alike[d.kind]);
  kinds.splice(0, kinds.length, ...kept.map((i) => kinds[i]));
  const dotsOf = (k: HoleKind) => (k.color === "open" ? "open circles" : `${k.color} dots`);
  for (const k of kinds) {
    if (k.size === null) doubts.push({ type: "hole-size", panels: [], text: `How wide the holes are that the ${dotsOf(k)} stand for (${k.count}) is not on the sheet in a way that could be read. The dots are ${say(k.drawn)} wide at this scale, which is no hole for a rivet or screw. Give the size.` });
    else if (k.from === "legend" || k.from === "note") doubts.push({ type: "hole-size", panels: [], text: `The ${dotsOf(k)} (${k.count}) were taken for ${say(k.size)} holes${k.words ? `, from ${k.from === "legend" ? "the legend" : "the note"} "${k.words}"` : ""}.${(k as { others?: string }).others ?? ""} Check that this is right.` });
    else if (k.from === "drawn") doubts.push({ type: "hole-size", panels: [], text: `The ${dotsOf(k)} (${k.count}) were taken for ${say(k.size)} holes, as wide as they are drawn. No size is written.` });
    delete (k as { others?: string }).others;
  }

  // ---- True sizes ----
  const walls = wallsOf(ps.map((p) => p.s.box), 250 / K);
  const panels = ps.map((p, i) => measure(p, i));
  function measure(p: P, i: number): ReadPanel {
    const { box, pts } = p.s;
    const wall = walls[i];
    const name = p.mark?.text ?? "";
    const axis = (up: boolean) => {
      const k = up ? "y" : "x";
      const [lo, hi] = up ? [box.minY, box.maxY] : [box.minX, box.maxX];
      const cross = up ? [box.minX, box.maxX] : [box.minY, box.maxY];
      const reach = up ? [wall.minX, wall.maxX] : [wall.minY, wall.maxY];
      const away = (d: SheetDim) => Math.max(0, cross[0] - d.at, d.at - cross[1]);
      // Of several for one stretch the one counts that fits best and stands nearest. Lines are rounded to an eighth of a point.
      const cost = (d: SheetDim) => Math.abs(d.value - (d.b - d.a) * K) / (0.125 * K) + away(d) / 250;
      const mine = o.drawn ? [] : read.dims.filter((d) => d.up === up && d.a > lo - TOUCH && d.b < hi + TOUCH && d.at > reach[0] - 260 && d.at < reach[1] + 260).sort((a, b) => cost(a) - cost(b));
      // The places that matter: the edges, the corners of notches, and the rows of holes.
      const places = [lo, ...[...pts.map((v) => v[k]), ...p.dots.map(({ d }) => d.c[k])].filter((v) => v > lo + SAME && v < hi - SAME).sort((a, b) => a - b).filter((v, j, all) => !j || v - all[j - 1] > SAME), hi];
      const n = places.length;
      const drawn = places.map((v) => (v - lo) * K);
      type Step = { i: number; j: number; v: number; d: SheetDim };
      const steps: Step[] = [];
      /** Other dimensions for the same stretches, such as those of a window behind the panel. */
      const others: Step[] = [];
      for (const d of mine) {
        const at = (v: number) => places.reduce((best, x, j) => (Math.abs(x - v) < Math.abs(places[best] - v) ? j : best), 0);
        const [a, b] = [at(d.a), at(d.b)];
        if (a === b || Math.abs(places[a] - d.a) > TOUCH || Math.abs(places[b] - d.b) > TOUCH ) continue;
        const off = d.value - (drawn[b] - drawn[a]);
        const there = steps.find((s) => s.i === a && s.j === b);
        if (Math.abs(off) <= slack(d.value, scale!) * 1.4) {
          const step = { i: a, j: b, v: d.value, d };
          if (!there) steps.push(step);
          else if (Math.abs(there.v - d.value) > 0.5) others.push(step);
        } else if (there) continue;
        else if (d.inside && !mine.some((q) => q !== d && Math.abs(q.a - d.a) < TOUCH && Math.abs(q.b - d.b) < TOUCH && Math.abs(q.value - (q.b - q.a) * K) <= slack(q.value, scale!)))
          doubts.push({ type: "size-differs", panels: [name], panel: i, sizes: { written: d.value, drawn: drawn[b] - drawn[a], up, whole: a === 0 && b === n - 1 }, at: mm(up ? { x: d.at, y: (d.a + d.b) / 2 } : { x: (d.a + d.b) / 2, y: d.at }), text: `${a === 0 && b === n - 1 ? (up ? "Its height" : "Its width") : up ? "A distance up it" : "A distance across it"} is written as ${d.text}, but drawn as ${say(drawn[b] - drawn[a])}. The drawn one was used.` });
      }
      // Dimensions tie places together. Where they form a ring they have to agree; the nearer ones count more.
      const tie = (list: Step[]) => {
        const tied = places.map((_, j) => ({ to: j, off: 0 }));
        /** Seen from its root each place has an offset. */
        const root = (j: number): { to: number; off: number } => {
          if (tied[j].to === j) return tied[j];
          const up = root(tied[j].to);
          return (tied[j] = { to: up.to, off: tied[j].off + up.off });
        };
        let [wrong, used] = [0, 60];
        for (const s of [...list].sort((p, q) => Number(q.i === 0 && q.j === n - 1) - Number(p.i === 0 && p.j === n - 1))) {
          const [a, b] = [root(s.i), root(s.j)];
          if (a.to !== b.to) {
            tied[b.to] = { to: a.to, off: a.off + s.v - b.off };
            used = Math.max(used, away(s.d));
          } else if (away(s.d) <= used) wrong = Math.max(wrong, Math.abs(b.off - a.off - s.v));
        }
        return { root, wrong, near: list.filter((s) => away(s.d) <= used) };
      };
      let best = tie(steps);
      if (best.wrong > SUM)
        for (const x of others) {
          const t = tie(steps.map((s) => (s.i === x.i && s.j === x.j ? x : s)));
          if (t.wrong <= SUM) {
            best = t;
            break;
          }
        }
      const { root, wrong, near } = best;
      if (wrong > SUM) doubts.push({ type: "sums", panels: [name], panel: i, at: mm(middle(box)), text: `The dimensions ${up ? "up" : "across"} it don't add up: they differ by ${say(wrong)} (${[...new Set(near.map((s) => s.d.text))].slice(0, 8).join(", ")}). Holes there can be wrong by that much.` });
      const first = root(0);
      const sure = root(n - 1).to === first.to;
      const total = sure ? root(n - 1).off - first.off : drawn[n - 1];
      const pos: (number | null)[] = places.map((_, j) => (root(j).to === first.to ? root(j).off - first.off : !sure && root(j).to === root(n - 1).to ? total + root(j).off - root(n - 1).off : null));
      const known = pos.map((v) => v !== null);
      // Holes whose distances to each other are written but not those to the edges: in the middle, when they are drawn there.
      const groups = new Map<number, number[]>();
      pos.forEach((v, j) => v === null && groups.set(root(j).to, [...(groups.get(root(j).to) ?? []), j]));
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        const [a, b] = [g[0], g[g.length - 1]];
        const [before, after] = [drawn[a], drawn[n - 1] - drawn[b]];
        if (Math.abs(before - after) > 0.55 * K) continue;
        const start = (total - (root(b).off - root(a).off)) / 2;
        for (const j of g) pos[j] = start + root(j).off - root(a).off;
      }
      for (let j = 1; j < n - 1; j++) {
        if (pos[j] !== null) continue;
        let [a, b] = [j, j];
        while (pos[a] === null) a--;
        while (pos[b] === null) b++;
        pos[j] = pos[a]! + ((drawn[j] - drawn[a]) / (drawn[b] - drawn[a])) * (pos[b]! - pos[a]!);
      }
      if (pos.some((v, j) => j && v! <= pos[j - 1]!)) {
        pos.splice(0, n, ...drawn);
        known.fill(false);
      }
      const start = ((lo + hi) / 2) * K - pos[n - 1]! / 2;
      const find = (v: number) => places.reduce((best, x, j) => (Math.abs(x - v) < Math.abs(places[best] - v) ? j : best), 0);
      return { to: (v: number) => start + pos[find(v)]!, known: (v: number) => known[find(v)], size: pos[n - 1]!, sure, drawn: drawn[n - 1] };
    };
    const [x, y] = [axis(false), axis(true)];
    const none = boxes.find((b) => /\bno\s+holes?\b/i.test(b.t.text) && pointInRing(b.t.c, pts))?.t.text;
    if (none && p.dots.length) doubts.push({ type: "holes-though-none", panels: [name], panel: i, at: mm(middle(box)), text: `It says ${JSON.stringify(none)}, but ${p.dots.length} ${p.dots.length === 1 ? "hole is" : "holes are"} drawn on it.` });
    const edge = p.dots.filter(({ d }) => pts.some((a, j) => toLine(d.c, a, pts[(j + 1) % pts.length]) < Math.min(d.r * 0.6, 12 / K)));
    if (edge.length) doubts.push({ type: "hole-on-edge", panels: [name], panel: i, at: mm(edge[0].d.c), text: `${edge.length === 1 ? "A hole lies" : `${edge.length} holes lie`} on its edge. ${edge.length === 1 ? "It" : "They"} may belong to the panel beside it.` });
    return {
      mark: p.mark?.text ?? null,
      ring: pts.map((v) => ({ x: x.to(v.x), y: y.to(v.y) })),
      width: x.size,
      height: y.size,
      drawn: { width: x.drawn, height: y.drawn },
      written: [x.sure, y.sure],
      holes: p.dots.map(({ d, kind }) => ({ at: { x: x.to(d.c.x), y: y.to(d.c.y) }, kind, written: [x.known(d.c.x), y.known(d.c.y)] as [boolean, boolean] })),
      ...(none ? { none } : {}),
      ...(p.s.traced ? { traced: true as const } : {}),
      ...(p.mark ? { label: { at: mm(p.mark.t.c), height: p.mark.t.h * 0.72 * K } } : {}),
    };
  }

  // ---- What stays open ----
  const size = (p: ReadPanel) => `${say(p.width)} x ${say(p.height)}`;
  const call = (i: number) => panels[i].mark ?? "";
  for (const m of marks) if (!placed.has(m) && ![...placed.keys()].some((q) => q.text === m.text && around(m.t.c)[0] === placed.get(q))) doubts.push({ type: "no-outline", panels: [m.text], at: mm(m.t.c), text: "No closed outline was found around this number, so the panel is missing here. Draw it by hand." });
  const bareAt = panels.flatMap((p, i) => (p.mark ? [] : [i]));
  for (const i of bareAt) doubts.push({ type: "no-number", panels: [""], panel: i, at: mm(middle(ps[i].s.box)), text: `An outline of ${size(panels[i])} looks like a panel but has no number on it. ${panels[i].holes.length ? `It has ${panels[i].holes.length} holes.` : "It has no holes."}` });
  const same = new Map<string, number[]>();
  panels.forEach((p, i) => p.mark && same.set(p.mark.toUpperCase(), [...(same.get(p.mark.toUpperCase()) ?? []), i]));
  for (const is of same.values()) {
    if (is.length < 2) continue;
    const first = panels[is[0]];
    const other = is.filter((i) => Math.abs(panels[i].width - first.width) > 3 || Math.abs(panels[i].height - first.height) > 3);
    const sizes = [...new Set(is.map((i) => size(panels[i])))];
    if (other.length) doubts.push({ type: "same-number", panels: [call(is[0])], panel: other[0], at: mm(middle(ps[other[0]].s.box)), text: `${is.length} panels have this number, and they are not the same size: ${sizes.join(" and ")}.` });
    else {
      const counts = [...new Set(is.map((i) => panels[i].holes.length))];
      const odd = is.find((i) => panels[i].holes.length !== first.holes.length);
      if (odd !== undefined) doubts.push({ type: "same-number", panels: [call(is[0])], panel: odd, at: mm(middle(ps[odd].s.box)), text: `${is.length} panels of the same size have this number, but not the same holes: ${counts.join(" and ")}.` });
    }
  }
  for (const [i, p] of ps.entries()) {
    const under = [...covered].filter(([s, q]) => q === p.s && Math.abs(s.area / p.s.area - 1) > 0.03 && s.area > 0.5 * p.s.area && s.pts.length !== p.s.pts.length)[0];
    if (under) doubts.push({ type: "two-outlines", panels: [call(i)], panel: i, at: mm(middle(p.s.box)), text: `Two outlines lie on top of each other here. The upper one was taken, with ${p.s.pts.length} corners.` });
  }
  const traced = panels.flatMap((p, i) => (p.traced ? [i] : []));
  if (traced.length) {
    const weak = traced.filter((i) => !panels[i].written.every(Boolean));
    notes.push(`${traced.length} of ${panels.length} outlines were put together from single lines.`);
    if (weak.length) doubts.push({ type: "traced", panels: weak.map(call), text: "The outline was put together from single lines, and no written size confirms both its width and its height. Compare it with the sheet." });
  }
  // Holes beside the panels: near one, someone may have meant it.
  const used = new Set(kinds.map((k) => k.color));
  const lost = outside.filter((d) => used.has(colorOf(d)));
  const beside = lost.filter((d) => ps.some((p) => d.c.x > p.s.box.minX - 80 / K && d.c.x < p.s.box.maxX + 80 / K && d.c.y > p.s.box.minY - 80 / K && d.c.y < p.s.box.maxY + 80 / K));
  if (beside.length) doubts.push({ type: "hole-outside", panels: [], at: mm(beside[0].c), text: `${beside.length === 1 ? "A dot like the holes lies" : `${beside.length} dots like the holes lie`} beside the panels, not on one. ${beside.length === 1 ? "It was" : "They were"} left out.` });
  if (lost.length > beside.length) notes.push(`${lost.length - beside.length === 1 ? "1 dot away from the panels, probably of a legend, was" : `${lost.length - beside.length} dots away from the panels, such as those of a legend, were`} left out.`);
  const loose = panels.filter((p) => p.holes.some((h) => !h.written.every(Boolean)));
  const measured = loose.reduce((s, p) => s + p.holes.filter((h) => !h.written.every(Boolean)).length, 0);
  const all = panels.reduce((s, p) => s + p.holes.length, 0);
  const worst = Math.max(0, ...read.dims.filter((d) => d.inside).map((d) => Math.abs(d.value - (d.b - d.a) * K)).filter((v) => v < 0.5 * K));
  if (measured) doubts.push({ type: "not-measured", panels: loose.map((p) => p.mark ?? ""), text: `${measured} of ${all} holes stand where they are drawn, because not all of their distances are written as dimensions that could be read.${worst > 0.05 ? ` Where both are there, line and dimension differ by up to ${say(worst)}.` : ""}` });
  const open = panels.filter((p) => !p.written.every(Boolean));
  if (open.length) doubts.push({ type: "not-measured", panels: open.map((p) => p.mark ?? ""), text: `The width or height of ${open.length === 1 ? "this panel" : `these ${open.length} panels`} comes from its lines, because no dimension was found that gives it.` });
  if (page.more) doubts.push({ type: "unread", panels: [], text: "The page has more lines than could be read. Panels can be missing." });
  const agree = read.dims.filter((d) => Math.abs(d.value - (d.b - d.a) * K) <= slack(d.value, scale!) * 1.4).length;
  return { scale, units, panels, kinds, doubts, notes, dims: { found: read.dims.length, agree } };
}

const toLine = (p: Vec2, a: Vec2, b: Vec2) => {
  const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l)) : 0;
  return dist(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
};

/** Panels near to each other are one wall. For each panel the box around its wall. */
function wallsOf(boxes: Box[], reach: number): Box[] {
  const of = boxes.map((_, i) => i);
  const root = (i: number): number => (of[i] === i ? i : (of[i] = root(of[i])));
  const tree = new RBush<Box & { i: number }>().load(boxes.map((b, i) => ({ ...b, i })));
  boxes.forEach((b, i) => { for (const q of tree.search({ minX: b.minX - reach, minY: b.minY - reach, maxX: b.maxX + reach, maxY: b.maxY + reach })) of[root(q.i)] = root(i); });
  const walls = new Map<number, Box>();
  boxes.forEach((b, i) => {
    const w = walls.get(root(i)) ?? b;
    walls.set(root(i), { minX: Math.min(w.minX, b.minX), minY: Math.min(w.minY, b.minY), maxX: Math.max(w.maxX, b.maxX), maxY: Math.max(w.maxY, b.maxY) });
  });
  return boxes.map((_, i) => walls.get(root(i))!);
}

/** A width that a hole can have: 5/16, .3125", 7.9, Ø8 mm. In a legend the inch mark is often left out. */
function holeWidth(text: string, units: SheetUnits): number | null {
  const t = text.replace(/^[^\d.]*(?=[\d.])/, "").replace(/\s*(dia(meter|\.)?|ø|holes?|hole size).*$/i, "").trim();
  if (/^#/.test(text.trim()) || t.length > 12) return null;
  const v = lengthIn(t, units) ?? (units === "in" && /^(\d+\/\d+|\d*\.\d+)$/.test(t) ? lengthIn(`${t}"`, "in") : null) ?? (/^\d+(\.\d+)?\s*mm$/.test(t) ? parseFloat(t) : null);
  return v !== null && v >= MIN_HOLE && v <= MAX_HOLE ? v : null;
}
const GOOD = /\bholes?\b|\bpanels?\b|\bslid|\bfix/i;
const BAD = /\bpilot|\bchannel|\bfastener|\bscrew|\bhead\b|\bbolt|\banchor|\brail|\bgirt/i;

/** How wide the holes are: given, or written beside a dot of the same color outside the panels, or in a note, or as drawn. */
function holeSizes(kinds: HoleKind[], apart: SheetDot[], texts: SheetText[], units: SheetUnits, given: Record<string, number> | undefined, colorOf: (d: SheetDot) => string) {
  const samples = apart.filter((d) => kinds.some((k) => k.color === colorOf(d)));
  interface Sample { v: number; score: number; words: string; r: number }
  const legend = new Map<string, Sample[]>();
  const nearest = (t: SheetText) => apart.reduce<SheetDot | null>((best, d) => (!best || dist(d.c, t.c) < dist(best.c, t.c) ? d : best), null);
  for (const d of samples) {
    const mine = texts.filter((t) => dist(t.c, d.c) < d.r + 12 * t.h && nearest(t) === d).sort((a, b) => dist(a.c, d.c) - dist(b.c, d.c));
    const size = mine.find((t) => holeWidth(t.text, units) !== null && dist(t.c, d.c) < d.r + 8 * t.h);
    if (!size) continue;
    const line = mine.filter((t) => /[a-z]{3}/i.test(t.text)).sort((a, b) => b.c.y - a.c.y || a.c.x - b.c.x).map((t) => t.text).join(" ");
    const v = holeWidth(size.text, units)!;
    legend.set(colorOf(d), [...(legend.get(colorOf(d)) ?? []), { v, words: line || size.text, score: (GOOD.test(line) ? 2 : 0) - (BAD.test(line) ? 3 : 0), r: d.r }]);
  }
  const notes = texts.flatMap((t) => {
    if (!/\bholes?\b/i.test(t.text) || /\bfrom\b|\bat\b|\bwere\b/i.test(t.text)) return [];
    const m = /(?:Ø|⌀)?\s*(\d+\/\d+\s*"?|\d*\.\d+\s*"?|\d+(?:\.\d+)?\s*mm)/i.exec(t.text);
    const v = m && holeWidth(m[1], units);
    return v ? [{ v, words: t.text }] : [];
  });
  for (const k of kinds) {
    const mine = given?.[k.color] ?? given?.all;
    if (mine !== undefined) {
      if (mine > 0) Object.assign(k, { size: mine, from: "given" });
      const words = legend.get(k.color)?.sort((a, b) => b.score - a.score)[0]?.words;
      if (words && /\bfix/i.test(words)) k.fixed = true;
      continue;
    }
    const found = (legend.get(k.color) ?? []).sort((a, b) => b.score - a.score || b.r - a.r);
    if (found.length && found[0].score > -1) {
      const [best] = found;
      const others = [...new Set(found.filter((f) => Math.abs(f.v - best.v) > 0.2).map((f) => `${lengthText(f.v, units)} ("${f.words}")`))];
      Object.assign(k, { size: best.v, from: "legend", words: best.words }, others.length ? { others: ` Beside other ${k.color} dots stands ${others.join(" and ")}.` } : {});
      if (/\bfix/i.test(best.words)) k.fixed = true;
    } else if (notes.length && new Set(notes.map((n) => Math.round(n.v * 10))).size === 1 && kinds.length === 1) Object.assign(k, { size: notes[0].v, from: "note", words: notes[0].words });
    else if (k.drawn >= MIN_HOLE && k.drawn <= MAX_HOLE) Object.assign(k, { size: k.drawn, from: "drawn" });
  }
}

/** A point on the panel for its number. */
export const spotIn = (ring: Vec2[]): Vec2 => interiorPoint(ring);
