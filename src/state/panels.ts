// Panel layouts in the drawing: a group of flat shapes. The outline of the wall carries what the layout is
// made from, so it can be opened, changed and drawn again where it stands. The list of panels is an
// ordinary table that knows which layout it belongs to, so it can stand anywhere on the sheet.
import { dimGeometry, dimStyleOf, textBox } from "../kernel/dimensions";
import { transformEntity } from "../kernel/edit";
import { ENDS, type Panel, type PanelLayout, type PanelOpening, type PanelPicture, isDoor, isImperial, layoutPanels, panelTable, panelNotes, sizeText, upTheFace, uprightOnly } from "../kernel/panels";
import { type LeaderScene, placeLeaders } from "../kernel/numberLeaders";
import { boxOn, cutCell, isSlanted, outlineSpans } from "../kernel/panelShape";
import { type PrimContext, entityBBox } from "../kernel/prims";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import { type Transform2D, apply } from "../kernel/transform";
import type { BBox, CadDocument, DimLook, DimensionEntity, Entity, Id, PolylineEntity, StyleRef, TextEntity } from "../kernel/types";
import { formatDimension, formatLength } from "../kernel/units";
import { type Vec2, dist } from "../kernel/vec";
import { type Arrangement, type SheetFit, around, fitOnSheet, larger, measuring, onSheet, over, sheetOps, sheetWords, takenBy } from "./fitSheet";
import { detailsAgain, detailsFor, detailsOfLayout } from "./panelDetails";
import { flatsAgain, flatsFor } from "./panelFlats";
import { viewAgain, viewsFor } from "./panelViews";
import { type Op, type Patch, addPatch } from "./ops";
import { canSelect } from "./selection";
import { normalizeSheet, sheetBounds } from "./sheetModel";
import { type FoundTable, redrawTable, tableOf, tableShapes } from "./tables";

export interface PanelLook {
  newId(): Id;
  layerId: Id;
  /** The scale of that layer. */
  k: number;
  /** Outermost first; the last one is the layout's own group. */
  groups: Id[];
  tags?: string[];
}
type Doc = Pick<CadDocument, "units" | "standard" | "dimStyle">;

/** Distances in paper mm. */
const DIM_FIRST = 9;
const DIM_NEXT = 9;
const TABLE_AWAY = 12;
/** Between the list and words that reach past the end of the wall. */
const TABLE_CLEAR = 6;
const NOTES_AWAY = 9;
const NOTES_WIDE = 150;

/** Does something inside the wall need dimensions of its own, above and at the right: openings, or the corners of its outline? */
const inner = (p: PanelLayout) => p.openings.length > 0 || !!p.outline;
/** The corners of the wall. */
const cornersOf = (p: PanelLayout): Vec2[] => p.outline ?? [{ x: 0, y: 0 }, { x: p.width, y: 0 }, { x: p.width, y: p.height }, { x: 0, y: p.height }];

/**
 * The words of a dimension where the drawing's own way doesn't suit: finer fractions where a size needs them, and
 * bare millimetres, as metric drawings have them (a note says the unit). A chosen dimension style stays.
 */
export const fine = (doc: Doc, mm: number) => (doc.units === "mm" && !doc.dimStyle ? `${+mm.toFixed(2)}` : doc.units === "architectural" && [32, 64].some((d) => sizeText(mm, doc.units).endsWith(`/${d}"`)) ? formatDimension(mm, doc.units, { denominator: 64 }) : undefined);

/** Dimensions of a row of sizes: joint to joint, or runs of equal ones together when they are too close for their words. */
function chain(spans: [number, number][], total: number, doc: Doc, k: number): { a: number; b: number; text?: string }[] {
  if (spans.length < 2) return [];
  const h = dimStyleOf(doc).textHeight;
  const words = (mm: number) => fine(doc, mm);
  const plain = (mm: number) => words(mm) ?? formatDimension(mm, doc.units, dimStyleOf(doc).format);
  const at = [0, ...spans.slice(1).map((s, i) => (spans[i][1] + s[0]) / 2), total];
  const parts = at.slice(1).map((b, i) => ({ a: at[i], b, n: 1 }));
  const tight = (p: { a: number; b: number; n: number }) => textWidth(p.n > 1 ? `${p.n} @ ${plain((p.b - p.a) / p.n)} = ${plain(p.b - p.a)}` : plain(p.b - p.a), h) > (p.b - p.a) / k - 1;
  if (parts.some(tight)) {
    for (let i = 1; i < parts.length; ) {
      const [p, q] = [parts[i - 1], parts[i]];
      if (Math.abs((p.b - p.a) / p.n - (q.b - q.a)) < 0.01) {
        parts.splice(i - 1, 2, { a: p.a, b: q.b, n: p.n + 1 });
      } else i++;
    }
  }
  return parts.map((p) => {
    const text = p.n > 1 ? `${p.n} @ ${plain((p.b - p.a) / p.n)} = ${plain(p.b - p.a)}` : words(p.b - p.a);
    return { a: p.a, b: p.b, ...(text ? { text } : {}) };
  });
}

/**
 * Dimensions side by side, where some are too short for their words or arrows. Slashes replace the arrows of the whole
 * run, as is usual then, and words that don't fit between their extension lines stand beyond them, side by side.
 * `out` points away from what is measured. `ends`: words that don't fit in the first or the last one stand past that
 * end of the run, away from what is there.
 */
export function readable(run: DimensionEntity[], doc: Doc, k: number, out: Vec2, ends: [boolean, boolean] = [false, false]): DimensionEntity[] {
  const st = dimStyleOf(doc);
  const parts = run.map((d) => {
    const [a, b] = d.points;
    const long = dist(a, b);
    const words = d.textOverride ?? formatDimension(d.real ?? long, doc.units, st.format);
    return { d, words, long: long / k, wide: textWidth(words, st.textHeight), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, along: long ? { x: (b.x - a.x) / long, y: (b.y - a.y) / long } : { x: 1, y: 0 } };
  });
  if (!parts.some((q) => q.long < 2.5 * st.arrowSize || q.wide > q.long - 1.5)) return run;
  const look: DimLook = { textHeight: st.textHeight, arrowSize: 0.8 * st.arrowSize, arrow: "tick", extGap: st.extGap, extBeyond: st.extBeyond, textGap: st.textGap, textPlacement: st.textPlacement, anglePrecision: st.anglePrecision, number: { form: "decimal", per: 1, decimals: 1 } };
  // Along the first dimension, from its start.
  const [o, u] = [parts[0].d.points[0], parts[0].along];
  const place = (q: Vec2) => ((q.x - o.x) * u.x + (q.y - o.y) * u.y) / k;
  // Between the ends of the run, where the lines of the next row pass.
  const end = parts.reduce((sum, q) => sum + q.long, 0);
  let last = ends[0] ? -Infinity : -0.5;
  return parts.map((q, i) => {
    const d: DimensionEntity = { ...q.d, textOverride: q.words, look };
    if (q.wide <= q.long - 1.5) return d;
    const at = place(q.mid);
    const past = parts.length < 2 ? null : ends[0] && i === 0 ? q.long - 1 - q.wide : ends[1] && i === parts.length - 1 ? end - q.long + 1 : null;
    const start = Math.max(past ?? Math.max(1, Math.min(at - q.wide / 2, end - 1 - q.wide)), last + 1.5);
    last = start + q.wide;
    // From where the words stand by themselves: just above the line, or left of an upright one.
    const own = Math.abs(u.x) > Math.abs(u.y) ? { x: 0, y: 1 } : { x: -1, y: 0 };
    const beside = st.textGap + st.textHeight / 2;
    const away = st.extBeyond + 0.8 + st.textHeight / 2;
    const by = start + q.wide / 2 - at;
    return { ...d, textShift: { x: (out.x * away - own.x * beside + u.x * by) * k, y: (out.y * away - own.y * beside + u.y * by) * k } };
  });
}

/** How steep an edge is: 4:12, as roofs have it, or in degrees. */
function slopeText(a: Vec2, b: Vec2, doc: Doc, p: PanelLayout): string {
  const [run, rise] = [Math.abs(b.x - a.x), Math.abs(b.y - a.y)];
  if (!p.face && isImperial(doc.units) && rise <= 2 * run) return `${+((12 * rise) / run).toFixed(2)}:12`;
  return `${+((Math.atan2(rise, run) * 180) / Math.PI).toFixed(1)}°`;
}

/** Paper mm from the wall to the dimensions between gridlines, and to the middle of their circles. */
const GRID_R = 4.5;
const gridDims = (p: PanelLayout) => (p.dims !== false && inner(p) ? DIM_FIRST : 0) + DIM_NEXT;
const gridTop = (p: PanelLayout) => (p.dims === false ? 4 : gridDims(p) + 5) + GRID_R;
/** The circles of sections, above those of the gridlines. */
const CUT_R = 4.5;
const cutHeight = (p: PanelLayout, grids: number) => (p.grids ? grids + GRID_R + 2 : p.dims !== false && inner(p) ? DIM_FIRST + 6 : 5) + 1.42 * CUT_R;
/** Paper mm from the wall to the words of a floor level. */
const levelStart = (p: PanelLayout) => (p.dims !== false && inner(p) ? DIM_FIRST + 4 : 5);
const levelText = (doc: Doc, p: PanelLayout, l: { name: string; y: number }) => `${l.name.toUpperCase()}   EL. ${formatLength((p.elevation ?? 0) + l.y, doc.units, dimStyleOf(doc).format)}`;
const levelWide = (doc: Doc, p: PanelLayout) => Math.max(0, ...(p.levels ?? []).map((l) => textWidth(levelText(doc, p, l), 2.5, true)));

/** Radius of the circles with letters: with the number of the sheet under them they are larger. */
const markSize = (p: PanelLayout) => (p.detailSheet ? 4.2 : 3);

/** Where the letters of the details go: on the joint or edge that each one shows, off openings, and off the words where it can. */
function markPlaces(p: PanelLayout, pic: PanelPicture, k: number, words: BBox[], arrows: BBox[]): [string, Vec2][] {
  const between = (spans: [number, number][]) => spans.slice(1).map((s, i) => (spans[i][1] + s[0]) / 2);
  const r = markSize(p) * k;
  const clear = r + 2 * k;
  const meets = (b: BBox, q: Vec2, by = r) => q.x > b.minX - by && q.x < b.maxX + by && q.y > b.minY - by && q.y < b.maxY + by;
  const taken: Vec2[] = [];
  const holes = p.openings.map((o) => ({ minX: o.x, maxX: o.x + o.width, minY: o.y, maxY: o.y + o.height }));
  const best = (spots: Vec2[], own?: PanelOpening): Vec2 | undefined => {
    let [least, at]: [number, Vec2 | undefined] = [Infinity, undefined];
    for (const [i, q] of spots.entries()) {
      if (holes.some((h, n) => p.openings[n] !== own && meets(h, q, clear))) continue;
      // By how much it hides.
      const hides = words.reduce((sum, b) => sum + Math.max(0, Math.min(b.maxX, q.x + r) - Math.max(b.minX, q.x - r)) * Math.max(0, Math.min(b.maxY, q.y + r) - Math.max(b.minY, q.y - r)), 0) / (4 * r * r);
      const bad = 10 * hides + 10 * taken.filter((t) => dist(t, q) < 2.2 * r).length + 3 * arrows.filter((b) => meets(b, q)).length + 1e-4 * i;
      if (bad < least) [least, at] = [bad, q];
    }
    return at;
  };
  const steps = (first: number) => [first, 0.25, 0.75, 0.15, 0.85, 0.35, 0.65, 0.08, 0.92, 0.5];
  const along = (spans: [number, number][], first: number) => steps(first).flatMap((t) => spans.map(([a, b]) => a + (b - a) * t));
  // The bottom and the top of the wall over x, and the heights at which one of its ends is.
  const rim = (x: number, top: boolean) => { const s = p.outline ? outlineSpans(p.outline, x, true) : []; return s.length ? (top ? s.at(-1)![1] : s[0][0]) : top ? p.height : 0; };
  const cross = (xs: number[], ys: number[], flat: boolean) => (flat ? ys.flatMap((y) => xs.map((x) => ({ x, y }))) : xs.flatMap((x) => ys.map((y) => ({ x, y }))));
  /** Those that lie on the wall; `by` looks a little to the side of them. */
  const on = (list: Vec2[], by = 0) => (p.outline ? list.filter((q) => boxOn(p.outline!, { x0: q.x + by - 0.5, y0: q.y - r, x1: q.x + by + 0.5, y1: q.y + r }) === "in") : list);
  const alongX = along(pic.columns, 0.25);
  const alongY = along([...pic.rows].reverse(), 0.75);
  const window = p.openings.find((o) => !isDoor(o)) ?? p.openings.find((o) => o.y > 1) ?? p.openings[0];
  const door = p.openings.find(isDoor);
  const over = (o: PanelOpening | undefined, y: number) => (o ? best(steps(0.25).map((t) => ({ x: o.x + t * o.width, y: o.y + y * o.height })), o) : undefined);
  const beside = (o: PanelOpening | undefined) => (o ? best([o.x, o.x + o.width].flatMap((x) => steps(0.35).map((t) => ({ x, y: o.y + t * o.height }))), o) : undefined);
  const outside = ENDS.find((e) => ["wraps", "covered"].includes(p.corners?.[e]?.kind ?? "")) ?? (p.corners?.right ? (p.corners.left ? undefined : "left") : "right");
  const other = ENDS.find((e) => p.corners?.[e]?.kind === "meets");
  const inside = ENDS.find((e) => p.corners?.[e]?.kind === "inside");
  const end = (e: "left" | "right" | undefined) => (e ? best(on(cross([e === "left" ? 0 : p.width], alongY, false), e === "left" ? 1 : -1)) : undefined);
  const at: Record<string, () => Vec2 | undefined> = {
    A: () => best(on(cross(alongX, between(pic.rows).reverse(), true))),
    B: () => best(on(cross(between(pic.columns), alongY, false))),
    C: () => best(alongX.map((x) => ({ x, y: rim(x, false) }))),
    D: () => best(alongX.map((x) => ({ x, y: rim(x, true) }))),
    E: () => end(outside),
    F: () => over(window, 1),
    G: () => (window && window.y > 1 ? over(window, 0) : undefined),
    H: () => beside(window),
    J: () => end(inside),
    K: () => over(door, 1),
    L: () => beside(door),
    M: () => end(other),
  };
  return [...(p.marks ?? "")].flatMap((l): [string, Vec2][] => {
    const q = at[l]?.();
    if (q) taken.push(q);
    return q ? [[l, q]] : [];
  });
}

/** The place nearest to `at` for something that reaches `half` to both sides, between `lo` and `hi`, that none of the lines crosses. `at` when there is none. */
export function besideLines(at: number, half: number, lo: number, hi: number, lines: number[]): number {
  const e = 1e-6 * (1 + Math.abs(hi - lo));
  const free = (v: number) => lines.every((l) => Math.abs(l - v) >= half - e);
  if (free(at)) return at;
  // The higher one of two that are as near: the arrow of the finish is at the bottom.
  const spots = lines.flatMap((l) => [l + half, l - half]).filter((v) => v - half >= lo - e && v + half <= hi + e && free(v));
  return spots.sort((a, b) => Math.abs(a - at) - Math.abs(b - at) > e ? 1 : Math.abs(b - at) - Math.abs(a - at) > e ? -1 : b - a)[0] ?? at;
}

/** Capitals lower than this can't be read on paper (the lowest of ISO 3098), mm. */
export const READABLE = 1.8;

/** What numbers beside their panels have to leave free, from the shapes drawn so far, upright at zero. */
function leaderScene(doc: Doc, p: PanelLayout, pic: PanelPicture, k: number, shapes: Entity[]): LeaderScene {
  const ctx = measuring(doc, k);
  const ring = (pts: Vec2[], closed = true) => pts.flatMap((a, i): [Vec2, Vec2][] => (i || closed ? [[pts.at(i - 1)!, a]] : []));
  const words: BBox[] = [];
  const edges: [Vec2, Vec2][] = [];
  const lines: [Vec2, Vec2][] = [];
  for (const e of shapes) {
    if (e.kind === "polyline") edges.push(...[e.points, ...(e.holes ?? [])].flatMap((q) => ring(q, e.closed)));
    else if (e.kind === "line") lines.push([e.a, e.b]);
    else if (e.kind === "dimension") {
      const g = dimGeometry(e, k, dimStyleOf(doc), doc.units);
      lines.push(...g.lines, ...g.arrows.flatMap((q) => ring(q)));
      if (g.text) words.push(around(textBox(g.text).map((q) => ({ minX: q.x, maxX: q.x, minY: q.y, maxY: q.y }))));
    } else {
      const b = entityBBox(e, ctx);
      if (b) words.push(b);
    }
  }
  return {
    words,
    edges,
    lines,
    panels: pic.panels.map((q) => ({ minX: q.x, maxX: q.x + q.width, minY: q.y, maxY: q.y + q.height })),
    openings: p.openings.map((o) => ({ minX: o.x, maxX: o.x + o.width, minY: o.y, maxY: o.y + o.height })),
  };
}

/** The shapes of a layout. `T` takes the lower left corner of the wall to its place. Panels in `inside` keep their number however small it gets. */
export function panelShapes(doc: Doc, p: PanelLayout, pic: PanelPicture, T: Transform2D, look: PanelLook, inside: ReadonlySet<Panel> = new Set()): Entity[] {
  const { k } = look;
  const base = () => ({ id: "", layerId: look.layerId, groups: look.groups, ...(look.tags?.length ? { tags: look.tags } : {}) });
  const box = (x: number, y: number, w: number, h: number): Vec2[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const fill: StyleRef = p.material ? { fill: p.material, ...(p.direction === "up" ? { fillAngle: 90 } : {}), ...(p.color ? { fillColor: p.color } : {}) } : p.color ? { fill: "solid", fillColor: p.color } : {};
  const out: Entity[] = [{ ...base(), kind: "polyline", closed: true, points: cornersOf(p), style: { penWeight: 0.35 } }];
  for (const q of pic.panels) out.push({ ...base(), kind: "polyline", closed: true, points: q.outer, ...(q.holes.length ? { holes: q.holes } : {}), style: { ...fill, penWeight: 0.25 } });

  const h = p.textHeight ?? 3;
  const words = (at: Vec2, lines: string[], size: number, turned: boolean, bold: boolean): TextEntity[] =>
    lines.map((text, i) => {
      // Lines around the middle, by the height of their capitals.
      const down = (i - (lines.length - 1) / 2) * 1.45 * size + 0.36 * size;
      const s = i ? 0.75 * size : size;
      const move = (down - (i ? 0.09 * size : 0)) * k;
      return { ...base(), kind: "text", text, height: s, align: "center", rotation: turned ? Math.PI / 2 : 0, position: turned ? { x: at.x + move, y: at.y } : { x: at.x, y: at.y - move }, ...(bold && !i ? { style: { bold: true as const } } : {}) };
    });
  // Lines that cross the wall: words stand beside them where their panel or opening has room for that.
  const upright = [...(p.grids ?? []), ...(p.cuts ?? [])].map((g) => g.x);
  const level = (p.levels ?? []).map((l) => upTheFace(p, l.y));
  const beside = (b: { x0: number; y0: number; x1: number; y1: number }, halfW: number, halfH: number): Vec2 => ({
    x: besideLines((b.x0 + b.x1) / 2, halfW + 0.5 * k, b.x0, b.x1, upright),
    y: besideLines((b.y0 + b.y1) / 2, halfH + 0.5 * k, b.y0, b.y1, level),
  });
  /** Where words stand on the wall: gridlines and floors leave them free. */
  const written: BBox[] = [];
  for (const o of p.openings) {
    const [a, b, c, d] = box(o.x, o.y, o.width, o.height);
    out.push({ ...base(), kind: "polyline", closed: true, points: [a, b, c, d], style: { penWeight: 0.35 } });
    if (o.name) {
      const size = Math.min(h, (0.85 * o.width * h) / k / textWidth(o.name, h, true), (0.7 * o.height) / k);
      const [halfW, halfH] = [(textWidth(o.name, size, true) / 2 + 0.6) * k, (0.5 * size + 0.6) * k];
      const at = beside({ x0: o.x, y0: o.y, x1: o.x + o.width, y1: o.y + o.height }, halfW, halfH);
      out.push(...words(at, [o.name], size, false, false));
      written.push({ minX: at.x - halfW, maxX: at.x + halfW, minY: at.y - halfH, maxY: at.y + halfH });
    }
    else for (const [s, e] of [[a, c], [b, d]]) out.push({ ...base(), kind: "line", a: s, b: e, style: { penWeight: 0.13 } });
  }
  for (const end of ENDS) {
    const c = p.corners?.[end];
    if (c?.kind !== "covered") continue;
    const x = end === "left" ? 0 : p.width - c.size;
    const strip = { x0: x, y0: 0, x1: x + c.size, y1: p.height };
    const [part] = p.outline ? cutCell(strip, p.outline, []) : [];
    const room = part?.label ?? strip;
    out.push({ ...base(), kind: "polyline", closed: true, points: part?.outer ?? box(x, 0, c.size, p.height), style: { dash: "dashed", penWeight: 0.18 } });
    const text = "PANELS OF THE NEXT WALL";
    const size = Math.min(2.5, (0.6 * c.size) / k, (0.8 * (room.y1 - room.y0)) / k / textWidth(text, 1));
    if (size > 0.8) out.push(...words({ x: x + c.size / 2, y: (room.y0 + room.y1) / 2 }, [text], size, true, false));
  }
  const arrows: BBox[] = [];
  const thin: Panel[] = [];
  // Strips of one width are treated alike, whether their number has one digit or three.
  const widest = pic.panels.reduce((m, q) => (textWidth(q.mark, h, true) > textWidth(m, h, true) ? q.mark : m), "");
  for (const q of pic.panels) {
    const [w, t] = [q.label.x1 - q.label.x0, q.label.y1 - q.label.y0];
    // Numbers turn and shrink to stay inside their panel. The size is left out where it could no longer be read.
    const fitted = (lines: string[], share = 0.9) => {
      const need = Math.max(textWidth(lines[0], h, true), lines[1] ? textWidth(lines[1], 0.75 * h) : 0);
      const fit = (along: number, up: number) => Math.min(1, (share * along) / k / need, up / k / (lines.length > 1 ? 2.8 * h : 1.5 * h));
      // A little smaller reads better than sideways. In a low panel, sideways numbers would run into those above and below.
      const turned = t > w && fit(w, t) < (lines.length > 1 ? 0.75 : 0.8) && fit(t, w) > fit(w, t) + 1e-9;
      return { lines, turned, fit: turned ? fit(t, w) : fit(w, t) };
    };
    const both = p.sizes ? fitted([q.mark, `${sizeText(q.width, doc.units)} x ${sizeText(q.height, doc.units)}`], 0.84) : null;
    const { lines, turned, fit } = both && both.fit >= 0.75 ? both : fitted([q.mark]);
    const long = Math.max(textWidth(lines[0], h * fit, true), lines[1] ? textWidth(lines[1], 0.75 * h * fit) : 0);
    const wide = (long / 2 + 0.6) * k;
    const tall = ((lines.length > 1 ? 1.35 : 0.5) * h * fit + 0.6) * k;
    const [a, b] = turned ? [tall, wide] : [wide, tall];
    const mid = beside(q.label, a, b);
    // Too small to read, also where the numbers of the other panels are larger: it goes beside the panel, once everything else has its place.
    if (h * fitted([widest]).fit < Math.min(READABLE, h) - 1e-9 && !inside.has(q)) thin.push(q);
    else {
      out.push(...words(mid, lines, h * fit, turned, true));
      written.push({ minX: mid.x - a, maxX: mid.x + a, minY: mid.y - b, maxY: mid.y + b });
    }
    if (p.direction) {
      // Which way the finish runs: an arrow in the lower right corner, where it stays clear of the words.
      const up = p.direction === "up";
      const size = 1.4 * h * k;
      const [high, side] = up ? [size, 0.6 * h * k] : [0.6 * h * k, size];
      const edge = 0.5 * h * k;
      const [x1, y0] = [q.label.x1 - edge, q.label.y0 + edge];
      // The words, without the room kept around them for lines.
      const clear = x1 - side > mid.x + a - 0.6 * k || y0 + high < mid.y - b + 0.6 * k;
      if (w > side + 2 * edge && t > high + 2 * edge && clear) {
        const [from, to] = up ? [{ x: x1 - side / 2, y: y0 }, { x: x1 - side / 2, y: y0 + size }] : [{ x: x1 - size, y: y0 + high / 2 }, { x: x1, y: y0 + high / 2 }];
        arrows.push({ minX: x1 - side, maxX: x1, minY: y0, maxY: y0 + high });
        out.push({ ...base(), kind: "line", a: from, b: to, style: { penWeight: 0.18, endEnding: "arrow", endingSize: 0.6 * h } });
      }
    }
  }

  const sized: DimensionEntity[] = [];
  if (p.dims !== false && inner(p)) {
    // Where the openings and the corners of the wall are: along the top, and up the right side.
    const edges = (list: number[], total: number) => [0, ...list, total].sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > 0.5);
    const dim = (a: Vec2, b: Vec2, linePoint: Vec2, mm: number): DimensionEntity => {
      const text = fine(doc, mm);
      return { ...base(), kind: "dimension", dimType: "aligned", points: [a, b], refs: [null, null], linePoint, ...(text ? { textOverride: text } : {}) };
    };
    const xs = edges([...p.openings.flatMap((o) => [o.x, o.x + o.width]), ...cornersOf(p).map((q) => q.x)], p.width);
    const ys = edges([...p.openings.flatMap((o) => [o.y, o.y + o.height]), ...cornersOf(p).map((q) => q.y)], p.height);
    sized.push(...readable(xs.slice(1).map((b, i) => dim({ x: xs[i], y: p.height }, { x: b, y: p.height }, { x: (xs[i] + b) / 2, y: p.height + DIM_FIRST * k }, b - xs[i])), doc, k, { x: 0, y: 1 }));
    sized.push(...readable(ys.slice(1).map((b, i) => dim({ x: p.width, y: ys[i] }, { x: p.width, y: b }, { x: p.width + DIM_FIRST * k, y: (ys[i] + b) / 2 }, b - ys[i])), doc, k, { x: 1, y: 0 }));
    // How long the slanted edges are, and how steep.
    cornersOf(p).forEach((a, i, all) => {
      const b = all[(i + 1) % all.length];
      if (!isSlanted(a, b)) return;
      const long = dist(a, b);
      const out = { x: (b.y - a.y) / long, y: (a.x - b.x) / long };
      const at = { x: (a.x + b.x) / 2 + out.x * 5 * k, y: (a.y + b.y) / 2 + out.y * 5 * k };
      const words = `${fine(doc, long) ?? formatDimension(long, doc.units, dimStyleOf(doc).format)} (${slopeText(a, b, doc, p)})`;
      sized.push({ ...base(), kind: "dimension", dimType: "aligned", points: [a, b], refs: [null, null], linePoint: at, textOverride: words });
    });
  }
  out.push(...sized);
  for (const d of sized) {
    const words = dimGeometry(d, k, dimStyleOf(doc), doc.units).text;
    if (words) written.push(around(textBox(words).map((q) => ({ minX: q.x - k, maxX: q.x + k, minY: q.y - k, maxY: q.y + k }))));
  }

  // Their dimensions first: the circles stand clear above the words, and the lines make room for them.
  const between: DimensionEntity[] = [];
  if (p.dims !== false && p.grids) {
    const xs = [0, ...p.grids.map((g) => g.x), p.width].sort((a, b) => a - b).filter((v, i, all) => i === 0 || v - all[i - 1] > 0.5);
    const y = p.height + gridDims(p) * k;
    // Above the dimensions of the openings, so that no line runs through their words.
    const foot = p.height + (inner(p) ? (DIM_FIRST + 1) * k : 0);
    const wallEnd = (x: number) => !p.grids!.some((g) => Math.abs(g.x - x) <= 0.5);
    between.push(...readable(xs.slice(1).map((b, i) => {
      const text = fine(doc, b - xs[i]);
      return { ...base(), kind: "dimension", dimType: "aligned", points: [{ x: xs[i], y: foot }, { x: b, y: foot }], refs: [null, null], linePoint: { x: (xs[i] + b) / 2, y }, ...(text ? { textOverride: text } : {}) } as DimensionEntity;
    }), doc, k, { x: 0, y: 1 }, [wallEnd(xs[0]), wallEnd(xs.at(-1)!)]));
  }
  let circles = p.height + gridTop(p) * k;
  for (const d of between) {
    const words = dimGeometry(d, k, dimStyleOf(doc), doc.units).text;
    if (!words) continue;
    const box = around(textBox(words).map((q) => ({ minX: q.x - k, maxX: q.x + k, minY: q.y - k, maxY: q.y + k })));
    written.push(box);
    if (d.textShift) circles = Math.max(circles, box.maxY + GRID_R * k);
  }

  // Gridlines and floors cross the wall, so an installer can find the place of every panel on the building.
  const dashed: StyleRef = { dash: "center", penWeight: 0.18 };
  const through = (at: number, from: number, to: number, up: boolean, style = dashed) => {
    const gaps = written.filter((b) => (up ? at > b.minX && at < b.maxX : at > b.minY && at < b.maxY)).map((b) => (up ? [b.minY, b.maxY] : [b.minX, b.maxX])).sort((a, b) => a[0] - b[0]);
    let start = from;
    for (const [a, b] of [...gaps, [to, to]]) {
      if (a > start) out.push({ ...base(), kind: "line", a: up ? { x: at, y: start } : { x: start, y: at }, b: up ? { x: at, y: a } : { x: a, y: at }, style });
      start = Math.max(start, b);
    }
  };
  for (const g of p.grids ?? []) {
    const mid = { x: g.x, y: circles };
    through(g.x, -3 * k, mid.y - GRID_R * k, true);
    out.push({ ...base(), kind: "circle", center: mid, r: GRID_R * k, style: { penWeight: 0.35 } });
    const size = Math.min(4, (4 * 1.6 * GRID_R) / textWidth(g.name, 4, true));
    out.push({ ...base(), kind: "text", text: g.name, height: size, align: "center", rotation: 0, position: { x: mid.x, y: mid.y - 0.36 * size * k }, style: { bold: true } });
  }
  // Where the wall is cut for a section: a heavy line past both ends, and a circle above with a triangle that looks the way the section is seen.
  const cutRow = cutHeight(p, circles / k - p.height / k);
  for (const c of p.cuts ?? []) {
    const r = CUT_R;
    const y = p.height + cutRow * k;
    const heavy: StyleRef = { penWeight: 0.6 };
    through(c.x, p.height + 1 * k, y - r * k, true, heavy);
    out.push({ ...base(), kind: "line", a: { x: c.x, y: -1 * k }, b: { x: c.x, y: -6 * k }, style: heavy });
    through(c.x, 0, p.height, true);
    // Seen to the left: outside is then at the left of the section.
    out.push({ ...base(), kind: "polyline", closed: true, points: [{ x: c.x - 1.42 * r * k, y }, { x: c.x, y: y + 1.42 * r * k }, { x: c.x, y: y - 1.42 * r * k }], style: { fill: "solid", fillColor: "#20262b", penWeight: 0.18 } });
    out.push({ ...base(), kind: "circle", center: { x: c.x, y }, r: r * k, style: { penWeight: 0.35, fill: "solid", fillColor: "#ffffff" } });
    const word = (text: string, height: number, up: number): TextEntity => ({ ...base(), kind: "text", text, height, align: "center", rotation: 0, position: { x: c.x, y: y + up * k }, style: { bold: true } });
    if (!c.sheet) out.push(word(c.name, 3, -1.08));
    else {
      const size = Math.min(2.2, (2.2 * 1.6 * r) / textWidth(c.sheet, 2.2, true));
      out.push(word(c.name, 3, 0.7), word(c.sheet, size, -0.6 - 0.8 * size), { ...base(), kind: "line", a: { x: c.x - r * k, y }, b: { x: c.x + r * k, y }, style: { penWeight: 0.18 } });
    }
  }
  for (const l of p.levels ?? []) {
    const x = p.width + levelStart(p) * k;
    const y = upTheFace(p, l.y);
    through(y, -3 * k, x + levelWide(doc, p) * k, false);
    out.push({ ...base(), kind: "text", text: levelText(doc, p, l), height: 2.5, align: "left", rotation: 0, position: { x, y: y + 1 * k }, style: { bold: true } });
  }

  // The lines of numbers beside their panels end in the middle of those, so the letters leave that free too.
  const ends = thin.map(({ label: l }) => {
    const [x, y] = [(l.x0 + l.x1) / 2, (l.y0 + l.y1) / 2];
    return { minX: x - k, maxX: x + k, minY: y - k, maxY: y + k };
  });
  for (const [letter, at] of markPlaces(p, pic, k, [...written, ...ends], arrows)) {
    const r = markSize(p);
    const word = (text: string, height: number, y: number): TextEntity => ({ ...base(), kind: "text", text, height, align: "center", rotation: 0, position: { x: at.x, y: at.y + y * k }, style: { bold: true } });
    out.push({ ...base(), kind: "circle", center: at, r: r * k, style: { penWeight: 0.35, fill: "solid", fillColor: "#ffffff" } });
    if (!p.detailSheet) out.push(word(letter, 3, -1.08));
    else {
      const size = Math.min(2.2, (2.2 * 1.6 * r) / textWidth(p.detailSheet, 2.2, true));
      out.push(word(letter, 3, 0.7), word(p.detailSheet, size, -0.6 - 0.8 * size));
      out.push({ ...base(), kind: "line", a: { x: at.x - r * k, y: at.y }, b: { x: at.x + r * k, y: at.y }, style: { penWeight: 0.18 } });
    }
  }

  if (p.dims !== false) {
    const dim = (a: Vec2, b: Vec2, linePoint: Vec2, text?: string): DimensionEntity => ({ ...base(), kind: "dimension", dimType: "aligned", points: [a, b], refs: [null, null], linePoint, ...((text ??= fine(doc, dist(a, b))) ? { textOverride: text } : {}) });
    // What the next wall's panels cover counts as a panel of its own.
    const [l, r] = [p.corners?.left, p.corners?.right];
    const across = chain([...(l?.kind === "covered" ? [[0, l.size] as [number, number]] : []), ...pic.columns, ...(r?.kind === "covered" ? [[p.width - r.size, p.width] as [number, number]] : [])], p.width, doc, k);
    const up = chain(pic.rows, p.height, doc, k);
    const y = -DIM_FIRST * k;
    out.push(...readable(across.map((c) => dim({ x: c.a, y: 0 }, { x: c.b, y: 0 }, { x: (c.a + c.b) / 2, y }, c.text)), doc, k, { x: 0, y: -1 }));
    out.push(dim({ x: 0, y: 0 }, { x: p.width, y: 0 }, { x: p.width / 2, y: y - (across.length ? DIM_NEXT * k : 0) }));
    out.push(...readable(up.map((c) => dim({ x: 0, y: c.a }, { x: 0, y: c.b }, { x: y, y: (c.a + c.b) / 2 }, c.text)), doc, k, { x: -1, y: 0 }));
    out.push(dim({ x: 0, y: 0 }, { x: 0, y: p.height }, { x: y - (up.length ? DIM_NEXT * k : 0), y: p.height / 2 }));
  }
  out.push(...between);
  if (p.notes !== false) {
    const left = (text: string, y: number, size: number, bold = false, color?: string): TextEntity => ({ ...base(), kind: "text", text, height: size, align: "left", rotation: 0, position: { x: 0, y }, ...(bold || color ? { style: { ...(bold ? { bold: true as const } : {}), ...(color ? { color } : {}) } } : {}) });
    let y = -((p.dims === false ? 0 : DIM_FIRST + DIM_NEXT + 2) + NOTES_AWAY) * k;
    out.push(left((p.name ?? "Panel layout").toUpperCase(), y, 5, true));
    const inch = (12 * 25.4) / k;
    const feet = isImperial(doc.units) && Math.abs(Math.round((inch / 25.4) * 32) - (inch / 25.4) * 32) < 1e-6;
    out.push(left(`SCALE: ${feet ? `${sizeText(inch, doc.units)} = 1'-0"` : `1:${+k.toFixed(2)}`}`, (y -= 6 * k), 3));
    y -= 7 * k;
    const list = panelNotes(p, doc.units, pic);
    list.forEach((note, i) => {
      const warn = i === list.length - 1 && !p.verified;
      const lines = wrapText(note, 2.5, NOTES_WIDE, warn);
      out.push(left(`${i + 1}.  ${lines.join("\n      ")}`, y, 2.5, warn, warn ? "#b00018" : undefined));
      y -= (lines.length * 2.5 * LINE_HEIGHT + 1) * k;
    });
  }
  if (thin.length) {
    const spots = placeLeaders(thin.map((q) => ({ room: q.label, wide: textWidth(q.mark, h, true) })), leaderScene(doc, p, pic, k, out), h, k);
    const none = thin.filter((_, i) => !spots[i]);
    // No room around them either: those stay inside, and the lines make gaps for them.
    if (none.length) return panelShapes(doc, p, pic, T, look, new Set([...inside, ...none]));
    spots.forEach((s, i) => {
      out.push({ ...base(), kind: "polyline", closed: false, points: s!.points, style: { penWeight: 0.18, startEnding: "dot", endingSize: 1.6 } });
      out.push({ ...base(), kind: "text", text: thin[i].mark, height: h, align: s!.side > 0 ? "left" : "right", rotation: 0, position: { x: s!.at.x, y: s!.at.y - 0.36 * h * k }, style: { bold: true } });
    });
  }
  const placed = out.map((e) => ({ ...transformEntity(e, T), id: e.id || look.newId() }));
  placed[0] = { ...(placed[0] as PolylineEntity), panels: { ...p, shapes: placed.length } };
  return placed;
}

export interface FoundPanels {
  carrier: PolylineEntity;
  members: Entity[];
  layout: PanelLayout;
  /** From the lower left corner of the wall to the drawing. */
  place: Transform2D;
}

const close = (a: Vec2, b: Vec2, size: number) => dist(a, b) <= 1e-6 * size + 1e-4;

/** The layout this object belongs to. "changed" when it was scaled, mirrored or altered by hand: its sizes would no longer be true. */
export function panelsOf(doc: CadDocument, e: Entity | undefined): FoundPanels | "changed" | null {
  const group = e?.groups?.at(-1);
  if (!group) return null;
  const members = doc.entities.filter((x) => x.groups?.at(-1) === group);
  const carriers = members.filter((x): x is PolylineEntity => x.kind === "polyline" && !!x.panels);
  if (!carriers.length) return null;
  const [carrier] = carriers;
  const { shapes, ...layout } = carrier.panels!;
  if (carriers.length > 1 || members.length !== shapes) return "changed";
  const corners = cornersOf(layout);
  if (carrier.points.length !== corners.length) return "changed";
  // How its first edge was turned and moved.
  const [[o, r], [m, n]] = [carrier.points, corners];
  const [ux, uy, vx, vy] = [n.x - m.x, n.y - m.y, r.x - o.x, r.y - o.y];
  const [c, s] = [(ux * vx + uy * vy) / (ux * ux + uy * uy), (ux * vy - uy * vx) / (ux * ux + uy * uy)];
  const place: Transform2D = { a: c, b: s, c: -s, d: c, e: o.x - c * m.x + s * m.y, f: o.y - s * m.x - c * m.y };
  const size = layout.width + layout.height;
  if (Math.abs(Math.hypot(c, s) - 1) > 1e-6 || corners.some((q, i) => !close(apply(place, q), carrier.points[i], size))) return "changed";
  // A panel that was stretched or moved by itself. Equal panels are rounded to the units the drawing had then.
  const outlines = members.filter((x): x is PolylineEntity => x.kind === "polyline" && x !== carrier);
  const intact = (["architectural", "mm"] as const).some((units) => {
    try {
      const { panels } = layoutPanels(layout, units);
      return panels.every((q, i) => outlines[i]?.points.length === q.outer.length && q.outer.every((v, j) => close(apply(place, v), outlines[i].points[j], size)));
    } catch {
      return false;
    }
  });
  return intact ? { carrier, members, layout, place } : "changed";
}

export const CHANGED = "This panel layout was changed by hand (scaled, mirrored, or a panel moved, added or removed), so it can't be drawn again.";

/** The tables that list this layout. Ones changed by hand are left out. */
export function panelTables(doc: CadDocument, group: Id): FoundTable[] {
  return doc.entities.flatMap((e) => {
    const t = e.kind === "text" && e.table?.panels === group ? tableOf(doc, e) : null;
    return t && t !== "changed" ? [t] : [];
  });
}

const right = (doc: Doc, p: PanelLayout) => TABLE_AWAY + (p.levels ? levelStart(p) + levelWide(doc, p) : p.dims !== false && inner(p) ? DIM_FIRST : 0);

/** A new list of panels, to the right of the wall, past the dimensions and notes that reach further than the wall. */
function newTable(doc: Doc, p: PanelLayout, pic: PanelPicture, T: Transform2D, group: Id, look: Omit<PanelLook, "groups">): Entity[] {
  const { k } = look;
  const ctx = measuring(doc, k);
  const spec = { ...panelTable(pic, doc.units, p), panels: group };
  // Measured where the wall stands upright at zero.
  const flat = { ...look, newId: () => "", groups: [] };
  const list = around(tableShapes(spec, { x: 0, y: p.height }, { ...flat, rotation: 0 }).flatMap((e) => entityBBox(e, ctx) ?? []));
  const beside = panelShapes(doc, p, pic, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, flat)
    .flatMap((e) => entityBBox(e, ctx) ?? [])
    .filter((b) => b.minY < list.maxY + TABLE_CLEAR * k && b.maxY > list.minY - TABLE_CLEAR * k);
  const x = Math.max(p.width + right(doc, p) * k, ...beside.map((b) => b.maxX + TABLE_CLEAR * k));
  return tableShapes(spec, apply(T, { x, y: p.height }), { ...look, groups: [look.newId()], rotation: Math.atan2(T.b, T.a) });
}

export const OFF_SHEET = "Part of the panel layout lies off the sheet or on its title block. Larger paper or a smaller scale makes room: Layout ▸ Rulers & Drawing Size.";

/** A layout and, when asked for, its table. */
export function newPanels(doc: Doc, p: PanelLayout, at: Vec2, look: PanelLook, table: boolean): { pic: PanelPicture; shapes: Entity[]; table: Entity[] } {
  const pic = layoutPanels(p, doc.units);
  const T = { a: 1, b: 0, c: 0, d: 1, e: at.x, f: at.y };
  const shapes = panelShapes(doc, p, pic, T, look);
  return { pic, shapes, table: table ? newTable(doc, p, pic, T, look.groups.at(-1)!, look) : [] };
}

/** The boxes a layout covers: the wall with its dimensions, its words below, its table. */
function boxesOf(doc: Doc, p: PanelLayout, shapes: Entity[], table: Entity[], k: number): BBox[] {
  const ctx = measuring(doc, k);
  const dims = p.dims === false ? 0 : 1;
  const out = (DIM_FIRST + DIM_NEXT + 4) * k * dims;
  const near = (inner(p) ? DIM_FIRST + 4 : 1) * k * dims;
  // Everything that isn't a dimension and lies below the wall is its title and notes.
  const words = shapes.flatMap((e) => (e.kind === "text" && e.position.y < -1 ? (entityBBox(e, ctx) ?? []) : []));
  const list = table.flatMap((e) => entityBBox(e, ctx) ?? []);
  // Gridlines and floors reach further, and may stand beside the wall.
  const xs = (p.grids ?? []).map((g) => g.x);
  const ys = (p.levels ?? []).map((l) => upTheFace(p, l.y));
  const [r, side] = [GRID_R * k + 1, p.levels ? (levelStart(p) + levelWide(doc, p) + 1) * k : 0];
  const usual = {
    minX: Math.min(-out, -3 * k, ...xs.map((x) => x - r)),
    minY: Math.min(-out, ...ys.map((y) => y - 1 * k)),
    maxX: Math.max(p.width + near, p.width + side, ...xs.map((x) => x + r)),
    maxY: Math.max(p.height + near, p.cuts ? p.height + (cutHeight(p, gridTop(p)) + 1.42 * CUT_R + 1) * k : 0, xs.length ? p.height + (gridTop(p) + GRID_R + 1) * k : 0, ...ys.map((y) => y + 5 * k)),
  };
  // Words that don't fit between their lines reach further than usual.
  const wall = around([usual, ...shapes.flatMap((e) => (e.kind === "text" && e.position.y < -1 ? [] : (entityBBox(e, ctx) ?? [])))]);
  return [wall, ...(words.length ? [around(words)] : []), ...(list.length ? [around(list)] : [])];
}

export interface PlacedPanels {
  pic: PanelPicture;
  patch: Patch;
  shapes: Entity[];
  table: Entity[];
  /** The paper or the scale was changed, in words. */
  sheet?: string;
  /** Part of it lies off the sheet or on the title block. */
  off?: true;
}

/**
 * A new layout with its table, as one step. Without `at` it goes on the sheet, clear of the title block and of what is
 * drawn; `used` are the shapes it was made from. In a drawing with nothing else the paper or the scale may change for it.
 */
export function placePanels(doc: CadDocument, ctx: PrimContext | undefined, p: PanelLayout, at: Vec2 | null, look: PanelLook, table: boolean, used: ReadonlySet<Id> = new Set()): PlacedPanels {
  const rest = doc.entities.filter((e) => !used.has(e.id));
  const draw = (k: number) => newPanels(doc, p, { x: 0, y: 0 }, { ...look, k }, table);
  /** The table at the right, below the wall beside the notes, or below the notes. */
  const lay = (k: number): Arrangement<ReturnType<typeof draw>>[] => {
    const made = draw(k);
    const boxes = boxesOf(doc, p, made.shapes, made.table, k);
    if (!made.table.length) return [{ boxes, made }];
    const [wall, words] = boxes;
    const list = boxes.at(-1)!;
    const spots: Vec2[] = [{ x: 0, y: 0 }];
    const top = wall.minY - 6 * k;
    const noted = p.notes !== false;
    spots.push({ x: Math.max(noted ? words.maxX + 10 * k : 0, wall.maxX - (list.maxX - list.minX)) - list.minX, y: top - list.maxY });
    if (noted) spots.push({ x: -list.minX, y: words.minY - 8 * k - list.maxY });
    return spots.map((by) => {
      const move = { a: 1, b: 0, c: 0, d: 1, e: by.x, f: by.y };
      const there = made.table.map((e) => transformEntity(e, move));
      return { made: { ...made, table: there }, boxes: [...boxes.slice(0, -1), { minX: list.minX + by.x, maxX: list.maxX + by.x, minY: list.minY + by.y, maxY: list.maxY + by.y }] };
    });
  };
  // Every paper size is tried at the same few scales, and a large wall takes a while to draw.
  const laid = new Map<number, ReturnType<typeof lay>>();
  const ways = (k: number) => laid.get(k) ?? laid.set(k, lay(k)).get(k)!;
  const layer = doc.layers.find((l) => l.id === look.layerId);
  // The page is as large as the active layer's scale makes it.
  const paged = look.layerId === doc.activeLayerId;
  const step = (made: ReturnType<typeof draw>, to: Vec2, ops: Op[] = []) => {
    const move = { a: 1, b: 0, c: 0, d: 1, e: to.x, f: to.y };
    const [shapes, list] = [made.shapes, made.table].map((l) => l.map((e) => transformEntity(e, move)));
    const add = addPatch(doc, "Panel Layout", [...shapes, ...list]);
    return { pic: made.pic, shapes, table: list, patch: { ...add, ops: [...ops, ...add.ops] } };
  };
  const finish = (made: ReturnType<typeof draw>, to: Vec2, fit: Pick<SheetFit<unknown>, "sheet" | "k">): PlacedPanels => {
    const words = sheetWords(doc, look.layerId, fit);
    return { ...step(made, to, sheetOps(doc, look.layerId, fit)), ...(words ? { sheet: words } : {}) };
  };
  const may = !!layer && !rest.length && !doc.layouts?.length;
  if (at) {
    const all = ways(look.k);
    const there = (a: (typeof all)[number]) => a.boxes.map((b) => ({ minX: b.minX + at.x, maxX: b.maxX + at.x, minY: b.minY + at.y, maxY: b.maxY + at.y }));
    if (!paged) return step(all[0].made, at);
    // The wall stays where it is; larger paper reaches further up and to the right.
    const now = normalizeSheet(doc.sheet);
    for (const sheet of [now, ...(may ? larger(now, isImperial(doc.units)) : [])]) {
      const good = all.find((a) => onSheet(doc, there(a), look.k, sheet));
      if (good) return finish(good.made, at, { sheet, k: look.k });
    }
    return { ...step(all[0].made, at), off: true };
  }
  if (paged) {
    const fit = fitOnSheet(doc, look.k, isImperial(doc.units), takenBy(rest, ctx), may, ways);
    if (fit) return finish(fit.made, fit.at, fit);
  }
  // No room: to the right of everything.
  const [first] = ways(look.k);
  const boxes = takenBy(rest, ctx);
  const page = sheetBounds(doc);
  const from = boxes.length ? Math.max(page.maxX, around(boxes).maxX) : page.minX;
  const b = around(first.boxes);
  return { ...step(first.made, { x: from + 20 * look.k - b.minX, y: page.minY + 10 * look.k - b.minY }), off: true };
}

const pushed = (list: Entity[], by: Vec2) => (by.x || by.y ? list.map((e) => transformEntity(e, { a: 1, b: 0, c: 0, d: 1, e: by.x, f: by.y })) : list);

/**
 * The list where it stood, or out of the way of a layout that has grown over it: as far from the end of the wall as it
 * was, or above or below, wherever it stays on the sheet and clear of `others`. One that already lay on the layout stays.
 */
function clearList(doc: CadDocument, v: FoundPanels, p: PanelLayout, shapes: Entity[], list: Entity[], was: Entity[] | null, others: BBox[], k: number): Entity[] {
  const ctx = measuring(doc, k);
  const { a: c, b: s, e, f } = v.place;
  // As if the wall stood upright at zero.
  const back: Transform2D = { a: c, b: -s, c: s, d: c, e: -(c * e + s * f), f: s * e - c * f };
  const boxes = (ents: Entity[]) => ents.flatMap((x) => entityBBox(transformEntity(x, back), ctx) ?? []);
  const own = boxes(shapes);
  const now = around(boxes(list));
  const old = was && around(boxes(was));
  const onIt = (l: BBox, layout: BBox[]) => layout.some((b) => over(l, b, 2 * k));
  const there = (moved: Entity[]) => moved.flatMap((x) => entityBBox(x, ctx) ?? []);
  const free = (moved: Entity[]) => !there(moved).some((b) => others.some((o) => over(b, o, 0)));
  if (old ? onIt(old, boxes(v.members)) || !onIt(now, own) : !onIt(now, own) && free(list)) return list;
  const [wide, away] = [now.maxX - now.minX, TABLE_CLEAR * k];
  const beside = own.filter((b) => b.minY < now.maxY + away && b.maxY > now.minY - away);
  const inWay = (x: number) => own.filter((b) => b.minX < x + wide + away && b.maxX > x - away);
  const stood = old ?? now;
  const right = { x: Math.max(old && old.minX >= v.layout.width ? p.width + old.minX - v.layout.width : now.minX, ...beside.map((b) => b.maxX + away)) - now.minX, y: 0 };
  const under = (x: number) => ({ x: x - now.minX, y: Math.min(now.maxY, ...inWay(x).map((b) => b.minY - away)) - now.maxY });
  const above = { x: 0, y: Math.max(now.minY, ...inWay(now.minX).map((b) => b.maxY + away)) - now.minY };
  const low = [under(now.minX), right, under(0), above];
  const spots = stood.maxY <= 0 ? low : stood.minY >= v.layout.height ? [above, right, ...low] : [right, ...low];
  const tries = spots.map((q) => pushed(list, { x: c * q.x - s * q.y, y: s * q.x + c * q.y }));
  const paged = v.carrier.layerId === doc.activeLayerId;
  const clear = tries.filter(free);
  return (paged && clear.find((t) => onSheet(doc, there(t), k))) || clear[0] || tries[0];
}

/** Draws a changed layout where the old one stands, and its tables again with it, as one step. `table`: whether it should have one. What the layout has grown over moves out of its way. */
export function redrawPanels(doc: CadDocument, v: FoundPanels, p: PanelLayout, newId: () => Id, table?: boolean): { patch: Patch; pic: PanelPicture; shapes: Entity[]; tables: number; off?: true } {
  const { carrier } = v;
  const group = carrier.groups!.at(-1)!;
  const only = uprightOnly(p);
  if (only && (detailsFor(doc, group).length || viewsFor(doc, group, "sections").length)) throw new Error(`${only} Delete the ones this layout has first.`);
  const pic = layoutPanels(p, doc.units);
  const look = { newId, layerId: carrier.layerId, k: doc.layers.find((l) => l.id === carrier.layerId)?.scale || 1, tags: carrier.tags };
  const shapes = panelShapes(doc, p, pic, v.place, { ...look, groups: carrier.groups! });
  const ops: Op[] = [];
  let now = doc;
  /** Takes these out and puts `add` where the first of them was; without any, at the end. */
  const swap = (gone: Entity[], add: Entity[]) => {
    const ids = new Set(gone.map((e) => e.id));
    const start = gone.length ? now.entities.findIndex((e) => ids.has(e.id)) : now.entities.length;
    ops.push(...now.entities.flatMap((entity, index): Op[] => (ids.has(entity.id) ? [{ op: "remove", entity, index }] : [])).reverse(), ...add.map((entity, i): Op => ({ op: "add", entity, index: start + i })));
    const rest = now.entities.filter((e) => !ids.has(e.id));
    now = { ...now, entities: [...rest.slice(0, start), ...add, ...rest.slice(start)] };
  };
  swap(v.members, shapes);
  const tables = panelTables(doc, group);
  // The list goes first, and its details then stay clear of it.
  const sets = [...detailsFor(doc, group), ...flatsFor(doc, group), ...viewsFor(doc, group)];
  const ctx = measuring(doc, (id) => doc.layers.find((l) => l.id === id)?.scale || 1);
  const others = (own: Entity[]) => {
    const ids = new Set([...own, ...shapes, ...sets.flatMap((x) => x.members)].map((e) => e.id));
    return takenBy(now.entities.filter((e) => !ids.has(e.id)), ctx);
  };
  const lists: Entity[] = [];
  for (const t of tables) {
    const again = table === false ? [] : clearList(doc, v, p, shapes, redrawTable(now, t, panelTable(pic, doc.units, p, t.spec), newId).shapes, t.members, others(t.members), look.k);
    lists.push(...again);
    swap(t.members, again);
  }
  if (table && !tables.length) {
    const added = clearList(doc, v, p, shapes, newTable(doc, p, pic, v.place, group, look), null, others([]), look.k);
    lists.push(...added);
    swap([], added);
  }
  const lies = (ents: Entity[]) => onSheet(doc, takenBy(ents, ctx), look.k);
  const off = carrier.layerId === doc.activeLayerId && lies([...v.members, ...tables.flatMap((t) => t.members)]) && !lies([...shapes, ...lists]);
  // Its details follow too.
  let layouts = doc.layouts;
  for (const d of detailsFor(doc, group)) {
    const spec = detailsOfLayout(p, group, doc.units, d.spec, v.layout);
    if (!spec) continue;
    const again = detailsAgain({ ...now, layouts }, d, spec, newId, doc);
    swap(d.members, again.shapes);
    layouts = again.layouts ?? layouts;
  }
  for (const f of flatsFor(doc, group)) {
    const again = flatsAgain({ ...now, layouts }, f, { ...f.set, of: p }, newId, doc);
    swap(f.members, again.shapes);
    layouts = again.layouts ?? layouts;
  }
  for (const w of viewsFor(doc, group)) {
    // Without a cut there is nothing left to show.
    const again = w.set.kind === "sections" && !p.cuts?.length ? { shapes: [] } : viewAgain({ ...now, layouts }, w, { ...w.set, of: p }, newId, doc);
    swap(w.members, again.shapes);
    layouts = ("layouts" in again && again.layouts) || layouts;
  }
  if (layouts !== doc.layouts) ops.push({ op: "docProps", before: { layouts: doc.layouts }, after: { layouts } });
  return { patch: { label: "Change Panels", ops }, pic, shapes, tables: table === false ? 0 : tables.length || (table ? 1 : 0), ...(off ? { off } : {}) };
}

/** A wall and its openings from shapes already drawn: the largest is the wall, the ones inside it are openings. */
export function wallFromShapes(ents: Entity[], ctx?: PrimContext): { at: Vec2; width: number; height: number; outline?: Vec2[]; openings: PanelOpening[] } {
  const things = new Map<Id, Entity[]>();
  for (const e of ents) {
    if (e.kind === "text" || e.kind === "dimension" || e.kind === "guide") continue;
    const key = e.groups?.[0] ?? e.id;
    things.set(key, [...(things.get(key) ?? []), e]);
  }
  const boxes = [...things.values()].flatMap((list) => {
    const bs = list.flatMap((e) => entityBBox(e, ctx) ?? []);
    if (!bs.length) return [];
    const b = { minX: Math.min(...bs.map((x) => x.minX)), minY: Math.min(...bs.map((x) => x.minY)), maxX: Math.max(...bs.map((x) => x.maxX)), maxY: Math.max(...bs.map((x) => x.maxY)) };
    return b.maxX - b.minX > 1 && b.maxY - b.minY > 1 ? [{ ...b, list, area: (b.maxX - b.minX) * (b.maxY - b.minY) }] : [];
  });
  boxes.sort((a, b) => b.area - a.area);
  const [wall, ...rest] = boxes;
  if (!wall) throw new Error("Select the outline of a wall first, with its windows and doors.");
  const [only] = wall.list;
  const ring = only.kind === "polyline" || only.kind === "polygon" ? only.points : null;
  const bent = only.kind === "polyline" && (!!only.holes?.length || !!only.bulges?.some((b) => b));
  const square = (pts: Vec2[]) => pts.length >= 4 && Math.abs(Math.abs(pts.reduce((s, p, i) => s + p.x * pts[(i + 1) % pts.length].y - pts[(i + 1) % pts.length].x * p.y, 0)) / 2 - wall.area) < 1e-6 * wall.area;
  // Four square corners that aren't upright: a rectangle that was turned, and not a wall with a slope.
  const turned = (pts: Vec2[]) => pts.length === 4 && pts.every((q, i) => { const [a, b] = [pts[(i + 3) % 4], pts[(i + 1) % 4]]; return Math.abs((q.x - a.x) * (b.x - q.x) + (q.y - a.y) * (b.y - q.y)) < 1e-6 * wall.area; });
  let outline: Vec2[] | undefined;
  if (wall.list.length === 1) {
    if ((only.kind === "rect" && Math.abs(Math.sin(2 * only.rotation)) > 1e-6) || (ring && !square(ring) && turned(ring))) throw new Error("The wall is a rectangle that was turned. Turn it back first, so that its bottom is level.");
    if (!["polyline", "polygon", "rect"].includes(only.kind) || bent || (only.kind === "polyline" && !only.closed && !square(only.points))) throw new Error("The wall must be a closed outline with straight sides.");
    if (ring && !square(ring)) outline = ring.map((q) => ({ x: Math.max(0, q.x - wall.minX), y: Math.max(0, q.y - wall.minY) }));
  }
  const inside = (a: (typeof boxes)[number], b: (typeof boxes)[number]) => a.minX >= b.minX - 1e-6 && a.maxX <= b.maxX + 1e-6 && a.minY >= b.minY - 1e-6 && a.maxY <= b.maxY + 1e-6;
  // Glass and frames drawn inside a window belong to it.
  const holes = rest.filter((o, i) => !rest.slice(0, i).some((b) => inside(o, b)));
  if (holes.some((o) => !inside(o, wall))) throw new Error("One of the shapes sticks out of the wall. Select the wall and what is inside it.");
  return { at: { x: wall.minX, y: wall.minY }, width: wall.maxX - wall.minX, height: wall.maxY - wall.minY, ...(outline ? { outline } : {}), openings: holes.sort((a, b) => a.minX - b.minX || b.minY - a.minY).map((o) => ({ x: Math.max(0, o.minX - wall.minX), y: Math.max(0, o.minY - wall.minY), width: o.maxX - o.minX, height: o.maxY - o.minY })) };
}

/** Shows the Panel Layout window: for the selected layout, or for a new one. */
export function openPanels() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "panels.open" }));
}

/** The layout in the selection; a text says why it can't be opened. */
export function selectedPanels(doc: CadDocument, selection: ReadonlySet<Id>): FoundPanels | string | null {
  const hit = doc.entities.find((e) => selection.has(e.id) && !!e.groups?.length && panelsOf(doc, e));
  const v = panelsOf(doc, hit);
  if (v === "changed") return CHANGED;
  if (v && [...v.members, ...panelTables(doc, v.carrier.groups!.at(-1)!).flatMap((t) => t.members)].some((e) => !canSelect(doc, e))) return "Part of this panel layout is locked, or on a hidden or locked layer. Unlock it first.";
  return v;
}
