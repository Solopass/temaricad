// The walls of the approval set, drawn new from the panels as they were counted, with the building behind them in light gray.
// Nothing of the source page is stamped on: that would show somebody else's title block.
//
// Sizes in the dimensions are always those of the list, never measured from the picture.
import type { Mark } from "../io/plot";
import type { Box } from "../kernel/colorFaces";
import { lengthText } from "../kernel/readPanels";
import { POINT_MM, type SheetShape } from "../kernel/sheetPage";
import type { SheetUnits } from "../kernel/sheetDims";
import type { Vec2 } from "../kernel/vec";
import { BLUE, GRAY, INK, SMALL, fill, line, rect, stroke, text, widthOf } from "./approvalPaper";
import type { CutList, CutPage, CutPiece } from "./cutList";
import type { Wall } from "./wallLists";

/** Denominators of the scales, smallest drawing first. */
export const SCALES: Record<SheetUnits, number[]> = { in: [96, 64, 48, 32, 24], mm: [100, 75, 50, 30, 25] };
export const scaleWords = (s: number, units: SheetUnits) => (units === "in" ? `${({ 96: "1/8", 64: "3/16", 48: "1/4", 32: "3/8", 24: "1/2" } as Record<number, string>)[s]}" = 1'-0"` : `1:${s}`);
/** Groups of panels further apart than this get views of their own, mm. */
const GAP = 4572;
/** How much of the building around the panels is drawn, mm. */
const AROUND = 914;
const MOST_LINES = 30000;
const SHORTEST = 0.5;
const LIGHT = "#b4b4b4";

export interface Piece {
  p: Pick<CutPiece, "key" | "ring" | "box" | "drawnSize">;
  /** Of its list. */
  id: string;
  width: number;
  height: number;
  fill: string;
  joint: number;
}
export interface View {
  wall: Wall;
  page: number;
  /** "SOUTH ELEVATION, PART 1 OF 3" */
  name: string;
  pieces: Piece[];
  /** What of the page shows, in its points. */
  box: Box;
  /** Paper mm per point of the page. */
  k: number;
  scale: number;
  /** Which stretch of the wall it is part of. */
  group: number;
  /** Cut at the left or right: the other view, as "2 ON SHEET E-3". */
  left?: string;
  right?: string;
  /** Paper mm of the whole view with its dimensions and title. */
  w: number;
  h: number;
  measured: boolean;
}

export const DIMS = { left: 22, right: 8, top: 24, bottom: 26 };

/** Where the number of a panel stands, and how high it is. Null when it has to stand beside. */
function labelHeight(id: string, wide: number, high: number): number {
  return Math.min(high * 0.75, (wide * 0.86) / Math.max(1e-6, widthOf(id, 1, true)), 4);
}

/**
 * The smallest drawing at which a middling panel has its number at least 3 mm high, standing or lying. No larger than
 * 1/4" = 1'-0": on walls with many narrow strips the sheets would grow without end, and their numbers stand beside them.
 */
export function scaleFor(pieces: Piece[], units: SheetUnits): number {
  const all = SCALES[units];
  if (!pieces.length) return all[0];
  const readable = (s: number) => {
    const high = pieces.map((m) => Math.max(labelHeight(m.id, m.width / s, m.height / s), labelHeight(m.id, m.height / s, m.width / s))).sort((a, b) => a - b);
    return high[high.length >> 1] >= SMALL;
  };
  return all.find((s) => readable(s) || s <= (units === "in" ? 48 : 50))!;
}

const widthPt = (b: Box) => b.maxX - b.minX;
const boxOfAll = (ps: Piece[]): Box => ({ minX: Math.min(...ps.map((q) => q.p.box.minX)), minY: Math.min(...ps.map((q) => q.p.box.minY)), maxX: Math.max(...ps.map((q) => q.p.box.maxX)), maxY: Math.max(...ps.map((q) => q.p.box.maxY)) });

/** Model mm per point of a page. */
export const mmPerPoint = (list: Pick<CutList, "scales">, page: number) => POINT_MM * (list.scales.find((s) => s.page === page)?.scale ?? list.scales[0]?.scale ?? 96);

/** Panels of one wall that stand near each other. */
function groups(pieces: Piece[], gapPt: number): Piece[][] {
  const out: { max: number; all: Piece[] }[] = [];
  for (const q of [...pieces].sort((a, b) => a.p.box.minX - b.p.box.minX)) {
    const last = out[out.length - 1];
    if (last && q.p.box.minX - last.max <= gapPt) {
      last.all.push(q);
      last.max = Math.max(last.max, q.p.box.maxX);
    } else out.push({ max: q.p.box.maxX, all: [q] });
  }
  return out.map((g) => g.all);
}

/** Cuts a group at joints into parts no wider than `room`, in points. */
function parts(all: Piece[], room: number): Piece[][] {
  const out: Piece[][] = [];
  let rest = [...all];
  while (rest.length) {
    const b = boxOfAll(rest);
    if (widthPt(b) <= room) {
      out.push(rest);
      break;
    }
    const limit = b.minX + room;
    const ends = [...new Set(rest.map((q) => q.p.box.maxX))].filter((x) => x <= limit).sort((a, c) => c - a);
    const clean = ends.find((x) => !rest.some((q) => q.p.box.minX < x - 1 && q.p.box.maxX > x + 1));
    const at = clean ?? ends[0] ?? limit;
    let here = rest.filter((q) => (q.p.box.minX + q.p.box.maxX) / 2 <= at);
    // A panel wider than the room stands alone.
    if (!here.length) here = [rest.reduce((a, c) => (c.p.box.minX < a.p.box.minX ? c : a))];
    out.push(here);
    rest = rest.filter((q) => !here.includes(q));
  }
  return out;
}

/**
 * The views of all walls. `room` is what of a sheet a view may take, paper mm. One scale for all, where every wall fits
 * its height at it.
 */
export function viewsOf(walls: { wall: Wall; pieces: Piece[] }[], units: SheetUnits, lists: Pick<CutList, "scales">[], room: { w: number; h: number }, measured: { page: number; box: Box }[], at?: number): View[] {
  const list = lists[0];
  const scale = at ?? scaleFor(walls.flatMap((w) => w.pieces), units);
  const views: View[] = [];
  for (const { wall, pieces } of walls) {
    const mm = mmPerPoint(list, wall.page);
    const around = AROUND / mm;
    const split: { all: Piece[]; scale: number; group: number }[] = [];
    for (const [n, g] of groups(pieces, GAP / mm).entries()) {
      const b = boxOfAll(g);
      const fits = (s: number) => ((b.maxY - b.minY + 2 * around) * mm) / s <= room.h - DIMS.top - DIMS.bottom;
      const s = [scale, ...SCALES[units].filter((q) => q < scale).reverse()].find(fits) ?? SCALES[units][0];
      const k = mm / s;
      for (const part of parts(g, (room.w - DIMS.left - DIMS.right) / k - 2 * around)) split.push({ all: part, scale: s, group: n });
    }
    split.forEach((part, i) => {
      const b = boxOfAll(part.all);
      const k = mm / part.scale;
      const box = { minX: b.minX - around, minY: b.minY - around, maxX: b.maxX + around, maxY: b.maxY + around };
      const name = `${wall.name}${split.length > 1 ? `, part ${i + 1} of ${split.length}` : ""}`;
      const touches = (m: { page: number; box: Box }) => m.page === wall.page && m.box.minX < box.maxX && m.box.maxX > box.minX && m.box.minY < box.maxY && m.box.maxY > box.minY;
      views.push({ wall, page: wall.page, name, pieces: part.all, box, k, scale: part.scale, group: part.group, w: Math.max(150, widthPt(box) * k + DIMS.left + DIMS.right), h: (box.maxY - box.minY) * k + DIMS.top + DIMS.bottom, measured: part.all.some((q) => q.p.drawnSize) || measured.some(touches) });
    });
  }
  return views;
}

// ---- The building behind ----

const grayish = (c: string) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  if (!m) return false;
  const v = m.slice(1).map((h) => parseInt(h, 16));
  return Math.max(...v) - Math.min(...v) < 30 && Math.max(...v) < 240;
};

/** The part of a line inside a box, or null. */
function clip(a: Vec2, b: Vec2, box: Box): [Vec2, Vec2] | null {
  let [t0, t1] = [0, 1];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  for (const [p, q] of [[-dx, a.x - box.minX], [dx, box.maxX - a.x], [-dy, a.y - box.minY], [dy, box.maxY - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [{ x: a.x + dx * t0, y: a.y + dy * t0 }, { x: a.x + dx * t1, y: a.y + dy * t1 }];
}

/** Gray lines of the page within the view, without what lies in or on the panels, and without what would not show. */
export function background(shapes: SheetShape[], view: View, panels: Box[]): [Vec2, Vec2][] {
  const found: { a: Vec2; b: Vec2; len: number }[] = [];
  const near = panels.filter((p) => p.minX < view.box.maxX && p.maxX > view.box.minX && p.minY < view.box.maxY && p.maxY > view.box.minY);
  const covered = (x: number, y: number) => near.some((p) => x > p.minX - 1.2 && x < p.maxX + 1.2 && y > p.minY - 1.2 && y < p.maxY + 1.2);
  for (const s of shapes) {
    if (!s.stroke || !grayish(s.stroke)) continue;
    const n = s.pts.length;
    for (let i = 0; i < (s.closed ? n : n - 1); i++) {
      const cut = clip(s.pts[i], s.pts[(i + 1) % n], view.box);
      if (!cut) continue;
      const [a, b] = cut;
      const len = Math.hypot(b.x - a.x, b.y - a.y) * view.k;
      if (len < SHORTEST || covered((a.x + b.x) / 2, (a.y + b.y) / 2)) continue;
      found.push({ a, b, len });
    }
  }
  if (found.length > MOST_LINES) found.sort((p, q) => q.len - p.len).length = MOST_LINES;
  return found.map((f) => [f.a, f.b]);
}

// ---- Drawing one view ----

/** Is a color dark enough that words on it must be white? */
const dark = (hex: string) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 120;
};

/** One chain of sizes: the panels nearest to one side, each taking its own stretch of it. */
export function skyline(pieces: Piece[], along: "x" | "y"): Piece[] {
  const [lo, hi] = along === "x" ? (["minX", "maxX"] as const) : (["minY", "maxY"] as const);
  const order = [...pieces].sort((a, b) => (along === "x" ? b.p.box.maxY - a.p.box.maxY : a.p.box.minX - b.p.box.minX));
  const taken: Piece[] = [];
  for (const q of order) if (!taken.some((t) => q.p.box[lo] < t.p.box[hi] - 1 && q.p.box[hi] > t.p.box[lo] + 1)) taken.push(q);
  return taken.sort((a, b) => a.p.box[lo] - b.p.box[lo]);
}

/** Its sizes and the joints between them, when the chain runs from panel to panel without a hole. */
export function overall(chain: Piece[], along: "x" | "y", ptMm: number): number | null {
  if (chain.length < 2) return null;
  const [lo, hi] = along === "x" ? (["minX", "maxX"] as const) : (["minY", "maxY"] as const);
  const joint = chain[0].joint;
  for (let i = 1; i < chain.length; i++) if ((chain[i].p.box[lo] - chain[i - 1].p.box[hi]) * ptMm > Math.max(joint, 0) * 1.6 + 3) return null;
  return chain.reduce((s, q) => s + (along === "x" ? q.width : q.height), 0) + joint * (chain.length - 1);
}

export interface Flag {
  no: number;
  at: Vec2;
}

/** The view with its lower left corner at `x`, `y`. `flags`: questions, by their places in points of the page. */
export function drawView(marks: Mark[], view: View, x: number, y: number, lines: [Vec2, Vec2][], units: SheetUnits, ptMm: number, flags: Flag[]) {
  const { box, k } = view;
  const ox = x + DIMS.left;
  const oy = y + DIMS.bottom;
  const to = (p: Vec2): Vec2 => ({ x: ox + (p.x - box.minX) * k, y: oy + (p.y - box.minY) * k });
  for (const [a, b] of lines) {
    const [p, q] = [to(a), to(b)];
    marks.push(line(p.x, p.y, q.x, q.y, 0.1, LIGHT));
  }
  for (const q of view.pieces) {
    const ring = q.p.ring.map(to);
    marks.push(fill(ring, q.fill), stroke(ring, 0.2, INK));
  }
  const say = (mm: number) => lengthText(mm, units);
  // Numbers: in the panel, or beside it with a line to a dot.
  const placed: Box[] = [];
  for (const q of view.pieces) {
    const [lo, hi] = [to({ x: q.p.box.minX, y: q.p.box.minY }), to({ x: q.p.box.maxX, y: q.p.box.maxY })];
    const c = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2 };
    const h = labelHeight(q.id, hi.x - lo.x, hi.y - lo.y);
    const on = dark(q.fill) ? "#ffffff" : INK;
    if (h >= 2) {
      marks.push(text(q.id, c.x, c.y - 0.36 * h, h, { bold: true, align: "center", color: on }));
      continue;
    }
    const tall = hi.y - lo.y > hi.x - lo.x;
    const hv = labelHeight(q.id, hi.y - lo.y, hi.x - lo.x);
    if (tall && hv >= 2) {
      marks.push(text(q.id, c.x + 0.36 * hv, c.y, hv, { bold: true, align: "center", color: on, turned: true }));
      continue;
    }
    const wide = widthOf(q.id, SMALL, true) + 1;
    let spot: Box | null = null;
    for (const d of [6, 10, 15]) {
      for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const s = { minX: c.x + dx * d - (dx < 0 ? wide : 0), minY: c.y + dy * d * 0.6 - 2, maxX: 0, maxY: 0 };
        s.maxX = s.minX + wide;
        s.maxY = s.minY + SMALL + 1;
        if (!placed.some((p) => p.minX < s.maxX && p.maxX > s.minX && p.minY < s.maxY && p.maxY > s.minY)) { spot = s; break; }
      }
      if (spot) break;
    }
    if (!spot) continue;
    placed.push(spot);
    marks.push({ t: "dot", p: c, r: 0.5, color: INK }, line(c.x, c.y, spot.minX + (spot.minX > c.x ? 0 : wide), spot.minY + 2, 0.18), fill(rect(spot.minX, spot.minY, wide, SMALL + 1), "#ffffff"), text(q.id, spot.minX + 0.5, spot.minY + 0.8, SMALL, { bold: true }));
  }
  const top = oy + (box.maxY - box.minY) * k;
  const b = boxOfAll(view.pieces);
  const [left, high] = [to({ x: b.minX, y: b.minY }).x, to({ x: b.maxX, y: b.maxY }).y];
  const label = (str: string, cx: number, cy: number, turned: boolean) => {
    const w = widthOf(str, SMALL) + 1.2;
    marks.push(fill(turned ? rect(cx - SMALL / 2 - 0.4, cy - w / 2, SMALL + 0.8, w) : rect(cx - w / 2, cy - SMALL / 2 - 0.4, w, SMALL + 0.8), "#ffffff"), text(str, turned ? cx + SMALL * 0.36 : cx, turned ? cy : cy - SMALL * 0.36, SMALL, { align: "center", color: BLUE, turned }));
  };
  // Widths of the top row, and heights of the left column: lines from further off would cross the whole drawing.
  const reach = 1500 / ptMm;
  const across = skyline(view.pieces.filter((q) => q.p.box.maxY > b.maxY - reach), "x");
  const yd = high + 6;
  for (const q of across) {
    const [a, c] = [to({ x: q.p.box.minX, y: q.p.box.maxY }), to({ x: q.p.box.maxX, y: q.p.box.maxY })];
    const str = say(q.width);
    if (widthOf(str, SMALL) + 1 > c.x - a.x) continue;
    marks.push(line(a.x, a.y + 0.5, a.x, yd + 1.5, 0.13, BLUE), line(c.x, c.y + 0.5, c.x, yd + 1.5, 0.13, BLUE), line(a.x, yd, c.x, yd, 0.18, BLUE));
    label(str, (a.x + c.x) / 2, yd, false);
  }
  const whole = overall(across, "x", ptMm);
  if (whole !== null) {
    const [a, c] = [to({ x: across[0].p.box.minX, y: 0 }).x, to({ x: across[across.length - 1].p.box.maxX, y: 0 }).x];
    const at = yd + 8;
    marks.push(line(a, yd + 1.5, a, at + 1.5, 0.13, BLUE), line(c, yd + 1.5, c, at + 1.5, 0.13, BLUE), line(a, at, c, at, 0.18, BLUE));
    label(say(whole), (a + c) / 2, at, false);
  }
  // Heights beside the leftmost panel of every stretch.
  const up = skyline(view.pieces.filter((q) => q.p.box.minX < b.minX + reach), "y");
  const xd = left - 6;
  for (const q of up) {
    const [a, c] = [to({ x: q.p.box.minX, y: q.p.box.minY }), to({ x: q.p.box.minX, y: q.p.box.maxY })];
    const str = say(q.height);
    if (widthOf(str, SMALL) + 1 > c.y - a.y) continue;
    marks.push(line(a.x - 0.5, a.y, xd - 1.5, a.y, 0.13, BLUE), line(c.x - 0.5, c.y, xd - 1.5, c.y, 0.13, BLUE), line(xd, a.y, xd, c.y, 0.18, BLUE));
    label(str, xd, (a.y + c.y) / 2, true);
  }
  const tallest = overall(up, "y", ptMm);
  if (tallest !== null) {
    const [a, c] = [to({ x: 0, y: up[0].p.box.minY }).y, to({ x: 0, y: up[up.length - 1].p.box.maxY }).y];
    const at = xd - 8;
    marks.push(line(xd - 1.5, a, at - 1.5, a, 0.13, BLUE), line(xd - 1.5, c, at - 1.5, c, 0.13, BLUE), line(at, a, at, c, 0.18, BLUE));
    label(say(tallest), at, (a + c) / 2, true);
  }
  // Match lines where a wall goes on on another view.
  for (const [to_, at] of [[view.left, to({ x: box.minX, y: 0 }).x], [view.right, to({ x: box.maxX, y: 0 }).x]] as const) {
    if (to_ === undefined) continue;
    marks.push({ t: "stroke", pts: [{ x: at, y: oy }, { x: at, y: top }], closed: false, pen: 0.5, color: INK, dash: [8, 1.5, 1.5, 1.5] });
    marks.push(text(`MATCH LINE, SEE VIEW ${to_}`, at + (at > ox + 1 ? -1.5 : 4), (oy + top) / 2, SMALL, { turned: true, align: "center", bold: true }));
  }
  // Numbers of questions, at their places. Those at one place stand side by side.
  const set: Vec2[] = [];
  for (const f of flags) {
    const p = to(f.at);
    while (set.some((q) => Math.abs(q.x - p.x) < 7 && Math.abs(q.y - p.y) < 7)) p.x += 7.4;
    set.push(p);
    const ring = Array.from({ length: 20 }, (_, i) => ({ x: p.x + 3.4 * Math.cos((i * Math.PI) / 10), y: p.y + 3.4 * Math.sin((i * Math.PI) / 10) }));
    marks.push(fill(ring, "#ffffff"), stroke(ring, 0.5, "#d97706"), text(String(f.no), p.x, p.y - 1.2, 3.4, { bold: true, align: "center", color: "#d97706" }));
  }
  marks.push(text(view.measured ? "CHANGED OR CHECKED SIZES ARE AS MEASURED ON SITE, THE OTHERS ARE FROM THE DRAWINGS" : "SIZES FROM THE DRAWINGS, NOT MEASURED ON SITE", ox, y + DIMS.bottom - 4, SMALL, { color: view.measured ? GRAY : "#b00018" }));
}

/** The panels of every list on a wall. */
export function wallPieces(wall: Wall, lists: { name: string; list: CutList; fill: string }[]): Piece[] {
  return wall.rows.flatMap((r) => {
    const { list, fill: paint } = lists.find((l) => l.name === r.color)!;
    return r.pieces.map((p): Piece => ({ p, id: r.id, width: r.size.width, height: r.size.height, fill: paint, joint: list.joint }));
  });
}

export type Pages = Pick<CutPage, "page" | "sheet">[];
