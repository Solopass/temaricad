// Panels with holes in the drawing: closed shapes, the circles in them, and the numbers written on them. Copies a hole
// pattern from some to others (kernel/holePattern), and looks for what a shop would ask about.
import RBush from "rbush";
import { EDGES, type Doubt, type Edge, LEAST_EDGE, MOST_APART, MOST_EDGE, type PatternOptions, type PatternPanel, type PatternSource, farthestApart, planHoles, rowText } from "../kernel/holePattern";
import { MARK } from "../kernel/panelNumber";
import { depthIn } from "../kernel/panelShape";
import { isImperial, sizeText } from "../kernel/panels";
import { type PrimContext, textCorners } from "../kernel/prims";
import { entityToRings, pointInRings, ringArea } from "../kernel/regionOps";
import type { BBox, CadDocument, CircleEntity, Entity, Id, TextEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import type { Op } from "./ops";

/** Arrange ▸ Panel Holes. */
export const openHoles = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "holes.open" }));

/** The names of holes made here, so that they can be listed and found again. */
export const HOLE_TAG = "panel hole";
export const FIXED_TAG = "fixed hole";
export const DOUBT_TAG = "check this hole";
/** On the outline of a flat piece made by state/foldedPanel. It is no face: state/flatPiece reads it, with its holes. */
export const FLAT_TAG = "flat piece";
/** On everything that was read from a PDF. Saving onto a copy of that PDF leaves these out: it shows them already. */
export const READ_TAG = "read from PDF";

/** A circle wider than this is not a hole for a rivet or a screw, mm. Our own choice, as are the next ones. */
export const MAX_HOLE = 30;
const MIN_HOLE = 1;
/** Rings drawn around a hole to make it easier to see go along with it, up to this width. */
const MAX_RING = 150;
/** Shapes narrower than this are not panels but labels and marks. */
const MIN_PANEL = 60;
/** Panels with no more than this between them lie side by side. */
export const JOINT = 60;
/** Holes nearer to each other than this would run together or leave too little between them. */
const MIN_APART = 25;
/** Holes that differ by less than this were drilled with the same bit. */
const SAME_BIT = 0.3;

const NO_HOLES = /\bno\s+(?:\w+\s+)?holes?\b/i;
const FIXED = /(^|[^a-z])fix(ed)?([^a-z]|$)/i;

export interface PanelHole {
  /** Its circles, the hole itself first and then rings around it. */
  circles: CircleEntity[];
  c: Vec2;
  /** Width of the hole, mm. */
  d: number;
  fixed: boolean;
}
export interface HolePanel {
  e: Entity;
  rings: Vec2[][];
  box: BBox;
  /** The number written on it, if any. */
  mark: string | null;
  /** The text with that number. */
  label?: TextEntity;
  /** Texts on it that say it gets no holes. */
  none: string | null;
  holes: PanelHole[];
  /** What to call it in a message. */
  name: string;
}
export interface FoundHoles {
  panels: HolePanel[];
  /** How the fixed holes were told from the others: null when they can't be. */
  fixedBy: "layer" | "size" | null;
  /** Widths of the holes there are, mm. */
  sizes: number[];
  /** Circles as small as a hole that touch the outline of a panel from outside. */
  loose: { circle: CircleEntity; panel: HolePanel }[];
}

const boxOf = (pts: Vec2[]): BBox => ({ minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) });
const widthOf = (b: BBox) => b.maxX - b.minX;
const heightOf = (b: BBox) => b.maxY - b.minY;
const letters = (mark: string) => (/^[a-z]+/i.exec(mark)?.[0] ?? "").toUpperCase();
const sameMark = (a: string) => a.toUpperCase().replace(/[\s.-]/g, "");

/** Every closed shape that can be a panel, with the holes and the number on it. `fixed`: the width of the fixed holes, when it was given. */
export function findHoles(doc: CadDocument, ctx?: PrimContext, fixed?: number): FoundHoles {
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const layerName = new Map(doc.layers.map((l) => [l.id, l.name]));
  // Details, flat patterns, sections and fastening layouts are pictures of panels, with marks for holes that have no real size.
  const views = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" && (e.panelDetails || e.panelFlats || e.panelView || e.view3d) ? (e.groups ?? []).slice(-1) : [])));
  const layouts = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels ? (e.groups ?? []).slice(-1) : [])));
  const ents = doc.entities.filter((e) => !e.bufferOf && e.revision === undefined && shown.has(e.layerId) && !e.groups?.some((g) => views.has(g)));

  type Shape = HolePanel & { area: number; order: number };
  const shapes: Shape[] = [];
  ents.forEach((e, order) => {
    if (e.tags?.includes(FLAT_TAG)) return;
    if (e.kind !== "rect" && !(e.kind === "polyline" && e.closed && !e.panels) && !(e.kind === "polygon" && !e.mask && !e.picture)) return;
    const rings = entityToRings(e, ctx);
    if (!rings) return;
    const box = boxOf(rings[0]);
    // What was read from a PDF is known to be a panel, also when it is a strip.
    if (Math.min(widthOf(box), heightOf(box)) < MIN_PANEL && !e.tags?.includes(READ_TAG)) return;
    shapes.push({ e, rings, box, mark: null, none: null, holes: [], name: e.tags?.[0] ?? e.id, area: Math.abs(ringArea(rings[0])), order });
  });
  const tree = new RBush<BBox & { s: Shape }>().load(shapes.map((s) => ({ ...s.box, s })));
  /** The shapes around a point, the smallest first. Of two on top of each other, the one drawn first. */
  const around = (p: Vec2): Shape[] =>
    tree
      .search({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })
      .map((x) => x.s)
      .filter((s) => pointInRings(p, s.rings))
      .sort((a, b) => (Math.abs(a.area - b.area) < 1e-3 * a.area ? a.order - b.order : a.area - b.area));

  // Numbers. One in a small box of its own belongs to the shape around that box.
  const labels = new Set<Shape>();
  const written: { t: TextEntity; mid: Vec2 }[] = [];
  for (const t of ents) {
    if (t.kind !== "text" || !t.text.trim() || t.room) continue;
    const b = boxOf(textCorners(t, ctx));
    const mid = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    written.push({ t, mid });
    const [inner, outer] = around(mid);
    if (outer && widthOf(b) * heightOf(b) > 0.2 * inner.area && b.minX >= inner.box.minX && b.maxX <= inner.box.maxX && b.minY >= inner.box.minY && b.maxY <= inner.box.maxY) labels.add(inner);
  }
  const holder = (p: Vec2) => around(p).find((s) => !labels.has(s));
  for (const { t, mid } of written) {
    const s = holder(mid);
    if (!s) continue;
    const first = t.text.trim().split(/\n/)[0].trim();
    if (s.mark === null && (MARK.test(first) || (/^\d{1,4}$/.test(first) && t.groups?.some((g) => layouts.has(g)) && t.style?.bold))) [s.mark, s.label] = [first, t];
    if (NO_HOLES.test(t.text)) s.none = t.text.trim().replace(/\s+/g, " ");
  }

  // Holes, with the rings around them.
  const circles = ents.filter((e): e is CircleEntity => e.kind === "circle" && e.r * 2 <= MAX_RING && e.r * 2 >= MIN_HOLE).sort((a, b) => a.r - b.r);
  const at = new Map<string, PanelHole>();
  const loose: FoundHoles["loose"] = [];
  const spots = (c: Vec2) => [0, 1, -1].flatMap((i) => [0, 1, -1].map((j) => `${Math.round(c.x) + i},${Math.round(c.y) + j}`));
  for (const c of circles) {
    const same = spots(c.center).map((k) => at.get(k)).find((h) => h && Math.hypot(h.c.x - c.center.x, h.c.y - c.center.y) < 0.5);
    if (same) {
      same.circles.push(c);
      continue;
    }
    if (c.r * 2 > MAX_HOLE) continue;
    const s = holder(c.center);
    if (!s) {
      const near = tree.search({ minX: c.center.x - c.r, minY: c.center.y - c.r, maxX: c.center.x + c.r, maxY: c.center.y + c.r }).map((x) => x.s).find((x) => !labels.has(x) && Math.abs(depthIn(x.rings, c.center)) < c.r);
      if (near) loose.push({ circle: c, panel: near });
      continue;
    }
    const hole: PanelHole = { circles: [c], c: c.center, d: 2 * c.r, fixed: false };
    at.set(`${Math.round(c.center.x)},${Math.round(c.center.y)}`, hole);
    s.holes.push(hole);
  }

  const panels = shapes.filter((s) => !labels.has(s));
  for (const p of panels) if (p.mark) p.name = p.mark;
  const holes = panels.flatMap((p) => p.holes);
  const sizes: number[] = [];
  for (const d of holes.map((h) => h.d).sort((a, b) => a - b)) if (!sizes.length || d - sizes.at(-1)! > SAME_BIT) sizes.push(d);
  // Which ones are fixed: by what their layer or their name says, else the smallest size, when that is the rare one.
  const says = (h: PanelHole) => h.circles.some((c) => FIXED.test(layerName.get(c.layerId) ?? "") || c.tags?.some((t) => FIXED.test(t)));
  let fixedBy: FoundHoles["fixedBy"] = null;
  if (fixed !== undefined) {
    for (const h of holes) h.fixed = Math.abs(h.d - fixed) <= SAME_BIT;
    fixedBy = holes.some((h) => h.fixed) ? "size" : null;
  } else {
    // Both count: on one sheet some can be named and others only drawn smaller.
    const said = holes.filter(says);
    const small = sizes.length > 1 ? holes.filter((h) => h.d <= sizes[0] + SAME_BIT) : [];
    if (small.length * 2 < holes.length && small.length) {
      for (const h of small) h.fixed = true;
      fixedBy = "size";
    }
    if (said.length && said.length < holes.length) {
      for (const h of said) h.fixed = true;
      fixedBy ??= "layer";
    }
  }
  return { panels, fixedBy, sizes, loose };
}

/** The panels among the shapes: those with holes, and those numbered the way they are. */
function numbered(f: FoundHoles): HolePanel[] {
  const kinds = new Set(f.panels.flatMap((p) => (p.holes.length && p.mark ? [letters(p.mark)] : [])));
  return f.panels.filter((p) => p.holes.length || (p.mark && (!kinds.size || kinds.has(letters(p.mark)))));
}

/** Do two panels have the same size and area? */
const sameShape = (a: HolePanel, b: HolePanel) => sameSize(straightened(a, []).panel, straightened(b, []).panel);
const sameSize = (p: HolePanel, q: HolePanel) =>
  Math.abs(p.box.maxX - p.box.minX - (q.box.maxX - q.box.minX)) < 0.5 && Math.abs(p.box.maxY - p.box.minY - (q.box.maxY - q.box.minY)) < 0.5 &&
  Math.abs(Math.abs(ringArea(p.rings[0])) - Math.abs(ringArea(q.rings[0]))) < p.box.maxX - p.box.minX + p.box.maxY - p.box.minY;

/** The panels that ids, numbers or names stand for. An id can also be that of a hole or a number on the panel. */
export function panelsFor(doc: CadDocument, f: FoundHoles, refs: string[], ctx?: PrimContext): { panels: HolePanel[]; missing: string[]; double: { ref: string; panels: HolePanel[] }[] } {
  const out = new Set<HolePanel>();
  const missing: string[] = [];
  const double: { ref: string; panels: HolePanel[] }[] = [];
  for (const ref of refs) {
    const byId = f.panels.find((p) => p.e.id === ref);
    const e = byId ? null : doc.entities.find((x) => x.id === ref);
    if (byId) out.add(byId);
    else if (e) {
      const mid = e.kind === "circle" ? e.center : e.kind === "text" ? centre(boxOf(textCorners(e, ctx))) : null;
      const on = mid && f.panels.filter((p) => pointInRings(mid, p.rings)).sort((a, b) => Math.abs(ringArea(a.rings[0])) - Math.abs(ringArea(b.rings[0])))[0];
      if (on) out.add(on);
      else missing.push(ref);
    } else {
      const key = sameMark(ref);
      const hits = f.panels.filter((p) => p.mark && sameMark(p.mark) === key);
      const named = hits.length ? hits : f.panels.filter((p) => p.e.tags?.some((t) => t.toLowerCase() === ref.trim().toLowerCase()));
      if (!named.length) missing.push(ref);
      // A number can stand for a kind of panel, on every equal one of a wall. On panels of different sizes one of them is wrong.
      else if (hits.some((p) => !sameShape(p, hits[0]))) double.push({ ref, panels: hits });
      else for (const p of named) out.add(p);
    }
  }
  return { panels: [...out], missing, double };
}
const centre = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/** Is another panel along each side, over at least half of it? */
function besideOf(p: HolePanel, all: HolePanel[]): Record<Edge, boolean> {
  const share = (a0: number, a1: number, b0: number, b1: number) => (Math.min(a1, b1) - Math.max(a0, b0)) / (a1 - a0);
  const { box: b } = p;
  const covered = { left: 0, right: 0, top: 0, bottom: 0 };
  for (const q of all) {
    if (q === p) continue;
    const c = q.box;
    const [x, y] = [Math.max(0, share(b.minX, b.maxX, c.minX, c.maxX)), Math.max(0, share(b.minY, b.maxY, c.minY, c.maxY))];
    const next = (gap: number) => gap > -1 && gap <= JOINT;
    if (next(b.minX - c.maxX)) covered.left += y;
    if (next(c.minX - b.maxX)) covered.right += y;
    if (next(c.minY - b.maxY)) covered.top += x;
    if (next(b.minY - c.maxY)) covered.bottom += x;
  }
  return { left: covered.left >= 0.5, right: covered.right >= 0.5, top: covered.top >= 0.5, bottom: covered.bottom >= 0.5 };
}

/** What lies along an edge: another panel, something with a panel beyond it, such as a window, or nothing: the end or the foot of a wall. */
export type EdgeKind = "joint" | "gap" | "end";
/** A window and what is around it are no higher than this, mm. Farther on it is another wall. Our own choice. */
const ACROSS_GAP = 3500;
export function edgeKinds(p: HolePanel, all: HolePanel[]): Record<Edge, EdgeKind> {
  const { box: b } = p;
  const kind = (e: Edge): EdgeKind => {
    const flat = e === "left" || e === "right";
    // Of a notched panel only the part that reaches the edge counts.
    const at = { left: b.minX, right: b.maxX, top: b.maxY, bottom: b.minY }[e];
    const on = p.rings[0].filter((v) => Math.abs((flat ? v.x : v.y) - at) < 1).map((v) => (flat ? v.y : v.x));
    const [lo, hi] = on.length > 1 ? [Math.min(...on), Math.max(...on)] : flat ? [b.minY, b.maxY] : [b.minX, b.maxX];
    const near = (most: number) => all.reduce((sum, q) => {
      if (q === p || q.e.id === p.e.id) return sum;
      const c = q.box;
      const gap = { left: b.minX - c.maxX, right: c.minX - b.maxX, top: c.minY - b.maxY, bottom: b.minY - c.maxY }[e];
      return gap > -1 && gap <= most ? sum + Math.max(0, Math.min(hi, flat ? c.maxY : c.maxX) - Math.max(lo, flat ? c.minY : c.minX)) : sum;
    }, 0) >= 0.5 * (hi - lo);
    return near(JOINT) ? "joint" : near(ACROSS_GAP) ? "gap" : "end";
  };
  return Object.fromEntries(EDGES.map((e) => [e, kind(e)])) as Record<Edge, EdgeKind>;
}
/** How far the outer holes of a panel stand from an edge. */
export function edgeOf(p: HolePanel, e: Edge): number {
  const [xs, ys] = [p.holes.map((h) => h.c.x), p.holes.map((h) => h.c.y)];
  return e === "left" ? Math.min(...xs) - p.box.minX : e === "right" ? p.box.maxX - Math.max(...xs) : e === "top" ? p.box.maxY - Math.max(...ys) : Math.min(...ys) - p.box.minY;
}
export { numbered as panelsWithNumbers };

/** A shape that was turned: rows and columns along the drawing's axes would not run along its edges. */
const corners = (p: HolePanel) => p.rings[0].filter((v, i, r) => Math.hypot(v.x - r[(i + 1) % r.length].x, v.y - r[(i + 1) % r.length].y) > 0.5);
const turned = (p: HolePanel) => { const r = corners(p); return !r.some((a, i) => Math.abs(a.x - r[(i + 1) % r.length].x) < 1e-3) || !r.some((a, i) => Math.abs(a.y - r[(i + 1) % r.length].y) < 1e-3); };

/** A panel's own axes, in which its holes are laid out. */
export interface PanelFrame {
  width: number;
  height: number;
  /** It stands at an angle. */
  angled: boolean;
  /** From the drawing to the panel's lower left, and back. */
  to(v: Vec2): Vec2;
  at(v: Vec2): Vec2;
}
/**
 * Along the drawing's axes for an upright panel. For one at an angle, x runs along its lower sloped edge and y square to it;
 * the ends may be square to it or lean, as plumb ends on a slope do, and are then measured along x like straight ones.
 * Null for a shape at an angle that is neither a rectangle nor a parallelogram.
 */
export function frameOf(p: HolePanel): PanelFrame | null {
  const { box: b } = p;
  if (!turned(p)) return { width: widthOf(b), height: heightOf(b), angled: false, to: (v) => ({ x: v.x - b.minX, y: v.y - b.minY }), at: (v) => ({ x: b.minX + v.x, y: b.minY + v.y }) };
  // Points in the middle of an edge are no corners.
  const ring = corners(p).filter((v, i, r) => {
    const [a, c] = [r[(i + r.length - 1) % r.length], r[(i + 1) % r.length]];
    return Math.abs((v.x - a.x) * (c.y - v.y) - (v.y - a.y) * (c.x - v.x)) > 0.5 * Math.hypot(c.x - a.x, c.y - a.y);
  });
  if (p.rings.length !== 1 || ring.length !== 4 || Math.hypot(ring[0].x + ring[2].x - ring[1].x - ring[3].x, ring[0].y + ring[2].y - ring[1].y - ring[3].y) > 2) return null;
  const ccw = ringArea(ring) > 0 ? ring : [...ring].reverse();
  // Going around counterclockwise, the bottom is the edge that runs to the right and is nearest to level.
  const run = (i: number) => ({ x: ccw[(i + 1) % 4].x - ccw[i].x, y: ccw[(i + 1) % 4].y - ccw[i].y });
  const lean = (i: number) => Math.atan2(Math.abs(run(i).y), run(i).x);
  const i = [0, 1, 2, 3].reduce((best, k) => (lean(k) < lean(best) ? k : best), 0);
  const origin = ccw[i];
  const width = Math.hypot(run(i).x, run(i).y);
  const u = { x: run(i).x / width, y: run(i).y / width };
  const end = { x: ccw[(i + 3) % 4].x - origin.x, y: ccw[(i + 3) % 4].y - origin.y };
  const height = u.x * end.y - u.y * end.x;
  return {
    width,
    height,
    angled: true,
    at: (v) => ({ x: origin.x + u.x * v.x + (end.x * v.y) / height, y: origin.y + u.y * v.x + (end.y * v.y) / height }),
    to: (v) => {
      const [dx, dy] = [v.x - origin.x, v.y - origin.y];
      const y = u.x * dy - u.y * dx;
      return { x: u.x * (dx - (end.x * y) / height) + u.y * (dy - (end.y * y) / height), y };
    },
  };
}
/**
 * A panel and the wall around it as seen from the panel: upright, its lower left at 0,0. An upright one is as it is. So
 * everything that asks about edges, neighbors, rows and columns works the same for a panel on a slope.
 */
export function straightened(p: HolePanel, all: HolePanel[]): { panel: HolePanel; wall: HolePanel[] } {
  const f = frameOf(p);
  if (!f?.angled) return { panel: p, wall: all };
  const rings = p.rings.map((r) => r.map(f.to));
  const panel: HolePanel = { ...p, rings, box: { minX: 0, minY: 0, maxX: f.width, maxY: f.height }, holes: p.holes.map((h) => ({ ...h, c: f.to(h.c) })) };
  const wall = all.map((q) => {
    if (q.e.id === p.e.id) return panel;
    const seen = q.rings.map((r) => r.map(f.to));
    return { ...q, rings: seen, box: boxOf(seen[0]) };
  });
  return { panel, wall: wall.includes(panel) ? wall : [...wall, panel] };
}
const local = (p: HolePanel) => (v: Vec2): Vec2 => ({ x: v.x - p.box.minX, y: v.y - p.box.minY });
const patternPanel = (p: HolePanel, all: HolePanel[]): PatternPanel => ({ rings: p.rings.map((r) => r.map(local(p))), width: widthOf(p.box), height: heightOf(p.box), beside: besideOf(p, all) });
const sizeWords = (p: HolePanel, doc: CadDocument) => { const { box } = straightened(p, []).panel; return `${sizeText(widthOf(box), doc.units)} x ${sizeText(heightOf(box), doc.units)}${isImperial(doc.units) ? "" : " mm"}`; };
export { sizeWords as panelSize };
export interface CopyOptions extends PatternOptions {
  /** Take away the holes that a panel has already. Otherwise such a panel is left alone. */
  replace?: boolean;
  /** Width of the fixed holes. Missing: told by the layer, or by their size. */
  fixed?: number;
}
export interface CopiedPanel {
  panel: HolePanel;
  holes: { id: Id; at: Vec2; fixed: boolean; doubt?: true }[];
  rows: number;
  columns: number;
  /** From the left edge to the right one, and from the top down. */
  across: string;
  down: string;
}
export interface HoleDoubt {
  panels: string[];
  text: string;
  holes: Id[];
}
export interface CopyPlan {
  ops: Op[];
  done: CopiedPanel[];
  /** Panels that got nothing, and why. */
  skipped: { panel: HolePanel; why: string }[];
  /** How it worked, once for all panels. */
  how: string[];
  doubts: HoleDoubt[];
  removed: number;
}

/** One hole of a panel, drawn as the circles of another one are. Holes move along with a panel that is in a group. */
export function holeCircles(like: CircleEntity[], panel: HolePanel, at: Vec2, fixed: boolean, newId: () => Id): CircleEntity[] {
  return like.map(({ id: _i, groups: _g, locked: _l, tags: _t, center: _c, ...look }) => ({ ...look, id: newId(), center: at, tags: [HOLE_TAG, ...(fixed ? [FIXED_TAG] : [])], ...(panel.e.groups?.length ? { groups: panel.e.groups } : {}) }));
}

/** What to draw to give the panels `to` the holes of the panels `from`. */
export function copyHoles(doc: CadDocument, f: FoundHoles, from: HolePanel[], to: HolePanel[], o: CopyOptions, newId: () => Id): CopyPlan {
  const say = (mm: number) => sizeText(mm, doc.units) + (isImperial(doc.units) ? "" : " mm");
  const wall = [...new Set([...numbered(f), ...from, ...to])];
  const sources = from.map((q): PatternSource => { const { panel: p, wall: around } = straightened(q, wall); return { ...patternPanel(p, around), name: p.name, holes: p.holes.map((h) => ({ at: local(p)(h.c), fixed: h.fixed })) }; });
  const skipped: CopyPlan["skipped"] = [];
  const done: CopiedPanel[] = [];
  const added: Entity[] = [];
  const gone = new Set<Id>();
  const doubts = new Map<string, HoleDoubt>();
  const doubt = (panel: string, d: { text: string; holes: Id[] }) => {
    const known = doubts.get(d.text);
    if (known) {
      known.panels.push(panel);
      known.holes.push(...d.holes);
    } else doubts.set(d.text, { panels: [panel], ...d });
  };
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  const ownGroups = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" && e.panels ? (e.groups ?? []).slice(-1) : [])));
  const sides: Record<"free" | "joint", string[]> = { free: [], joint: [] };
  let inLayout = false;
  for (const panel of to) {
    const skip = (why: string) => void skipped.push({ panel, why });
    if (from.includes(panel)) skip("the holes come from this panel");
    else if (panel.none) skip(`it says ${JSON.stringify(panel.none.slice(0, 60))}`);
    else if (panel.holes.length && !o.replace) skip(`it has ${panel.holes.length === 1 ? "a hole" : `${panel.holes.length} holes`} already`);
    else if (panel.holes.some((h) => h.circles.some((c) => c.locked || layers.get(c.layerId)?.locked))) skip("its holes are locked");
    else if (!frameOf(panel)) skip("it stands at an angle and is neither a rectangle nor a parallelogram. Turn it straight first");
    else {
      const frame = frameOf(panel)!;
      const { panel: flat, wall: around } = straightened(panel, wall);
      const plan = planHoles(sources, patternPanel(flat, around), doc.units, o);
      if (!plan.holes.length) {
        skip("no hole fits on it at these distances from its edges");
        continue;
      }
      for (const h of panel.holes) for (const c of h.circles) gone.add(c.id);
      const beside = besideOf(flat, around);
      for (const kind of ["free", "joint"] as const) {
        const list = plan.unlikeSides.filter((e) => beside[e] === (kind === "joint"));
        if (list.length) sides[kind].push(`${panel.name} (${list.join(", ")})`);
      }
      const layout = panel.e.groups?.some((g) => ownGroups.has(g));
      inLayout ||= !!layout;
      // Holes move along with a panel that is in a group. A layout made by the program counts its shapes, so they stay out of that one.
      const groups = layout ? undefined : panel.e.groups;
      const doubtful = new Set(plan.doubts.flatMap((d) => d.holes));
      const holes = plan.holes.map((h, n) => {
        const at = frame.at(h.at);
        const ids = from[h.from.source].holes[h.from.hole].circles.map((c) => {
          const { id: _i, groups: _g, locked: _l, tags: _t, center: _c, ...look } = c;
          const id = newId();
          added.push({ ...look, id, center: at, tags: [HOLE_TAG, ...(h.fixed ? [FIXED_TAG] : []), ...(h.doubt || doubtful.has(n) ? [DOUBT_TAG] : [])], ...(groups?.length ? { groups } : {}) });
          return id;
        });
        return { id: ids[0], at, fixed: h.fixed, ...(h.doubt || doubtful.has(n) ? { doubt: true as const } : {}) };
      });
      const height = frame.height;
      done.push({ panel, holes, rows: plan.ys.length, columns: plan.xs.length, across: rowText(plan.xs, frame.width, doc.units), down: rowText(plan.ys.map((y) => height - y).reverse(), height, doc.units) });
      plan.doubts.forEach((d: Doubt) => doubt(panel.name, { text: d.text, holes: d.holes.map((n) => holes[n].id) }));
      for (const h of holes) {
        const depth = depthIn(panel.rings, h.at);
        if (depth < LEAST_EDGE - 0.05) doubt(panel.name, { text: `Holes stand less than ${say(LEAST_EDGE)} from an edge, the least that Trespa allows.`, holes: [h.id] });
      }
    }
  }
  const bare = (list: string[]) => list.map((x) => x.replace(/ \([a-z, ]+\)$/, ""));
  const some = (list: string[]) => (list.length > 15 ? `${list.slice(0, 15).join(", ")} and ${list.length - 15} more` : list.join(", "));
  if (sides.free.length) doubts.set("free", { panels: bare(sides.free), text: `These edges have no panel beside them, and the source has none like that, so they got the distance of an edge beside a panel: ${some(sides.free)}. At a window, at the end or at the foot of a wall it is often another one. Add a panel from such a place to the sources, or give the distance.`, holes: [] });
  if (sides.joint.length) doubts.set("joint", { panels: bare(sides.joint), text: `These edges have a panel beside them, and on the source that edge is free: ${some(sides.joint)}. Check the distance.`, holes: [] });
  for (const d of doubts.values()) d.panels = [...new Set(d.panels)];
  const kinds = [...new Set(from.flatMap((p) => p.holes.map((h) => h.d)))];
  const fixedFrom = from.filter((p) => p.holes.some((h) => h.fixed));
  const how: string[] = [];
  if (done.length) {
    const { across, up } = farthestApart(sources);
    const same = Math.abs(across.most - up.most) < 0.5;
    how.push(`The holes keep the distances to the edges that they have on ${[...new Set(from.map((p) => p.name))].join(", ")}. Rows and columns between them are spread evenly, to the nearest ${isImperial(doc.units) ? '1/16"' : "mm"}, with ${o.spacing ? `no more than ${say(o.spacing)} between holes` : `as many as it takes to stay near the most there is on the source: ${same ? say(up.most) : `${say(across.most)} across and ${say(up.most)} up`}`}.`);
    if (f.fixedBy && fixedFrom.length) how.push(`One fixed hole on each panel: ${f.fixedBy === "layer" ? "told by its layer or name" : `taken to be the ${say(from.flatMap((p) => p.holes).find((h) => h.fixed)!.d)} one, the smaller size`}.`);
    if (inLayout) how.push("Panels of a panel layout: the panel cutting files take their holes from the fastening layout, not from these circles.");
    how.push("Spacing and fasteners depend on the wind and on what is behind the panels, so an engineer has to agree before anyone drills.");
  }
  if (done.length && !fixedFrom.length) doubt(done[0].panel.name, { text: `No fixed hole was found on the source${kinds.length < 2 ? ", because all its holes have the same size" : ""}, so the copies have none either. Every panel needs one that holds it in place.`, holes: [] });
  for (const p of fixedFrom) if (p.holes.filter((h) => h.fixed).length > 1) doubt(p.name, { text: "It has more than one fixed hole. The copies get one, since two would keep a panel from moving in the heat.", holes: [] });
  const at = doc.entities.length - gone.size;
  const removed = doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((x) => gone.has(x.entity.id)).reverse();
  return { ops: [...removed, ...added.map((entity, n) => ({ op: "add" as const, entity, index: at + n }))], done, skipped, how, doubts: [...doubts.values()], removed: gone.size };
}

// ------------------------------------------------------------- the check

export interface HoleProblem {
  type: "double-number" | "no-fixed-hole" | "more-fixed-holes" | "near-edge" | "over-edge" | "close-together" | "far-from-edge" | "far-apart";
  message: string;
  ids: Id[];
  at?: Vec2;
  /** The panel it is about. */
  panel: string;
}
export interface HoleCheck {
  problems: HoleProblem[];
  /** What may be meant, and what couldn't be checked. */
  notes: { message: string; ids: Id[] }[];
  panels: number;
  holes: number;
  fixed: number;
}
export interface CheckOptions {
  /** Least from the middle of a hole to an edge, mm. */
  edge?: number;
  /** Thickness of the panels, mm. Without it the greatest distances aren't checked. */
  thickness?: number;
}

export function checkHoles(doc: CadDocument, f: FoundHoles, o: CheckOptions = {}, only?: HolePanel[]): HoleCheck {
  const say = (mm: number) => sizeText(mm, doc.units) + (isImperial(doc.units) ? "" : " mm");
  const least = o.edge ?? LEAST_EDGE;
  const all = numbered(f);
  const list = only ?? all;
  const drilled = list.filter((p) => p.holes.length);
  const problems: HoleProblem[] = [];
  const notes: HoleCheck["notes"] = [];
  const problem = (type: HoleProblem["type"], panel: HolePanel, message: string, ids: Id[], at?: Vec2) => void problems.push({ type, message, ids, ...(at ? { at } : {}), panel: panel.name });
  const names = (ps: HolePanel[]) => (ps.length > 12 ? `${ps.slice(0, 12).map((p) => p.name).join(", ")} and ${ps.length - 12} more` : ps.map((p) => p.name).join(", "));

  // The same number twice.
  const marks = new Map<string, HolePanel[]>();
  for (const p of all) if (p.mark) marks.set(sameMark(p.mark), [...(marks.get(sameMark(p.mark)) ?? []), p]);
  for (const ps of marks.values()) {
    if (ps.length < 2 || !ps.some((p) => list.includes(p))) continue;
    const ids = ps.map((p) => p.e.id);
    const size = (p: HolePanel) => straightened(p, []).panel.box;
    const key = (p: HolePanel) => `${Math.round(widthOf(size(p)))} ${Math.round(heightOf(size(p)))} ${p.holes.length}`;
    const spread = ps.some((p) => Math.abs(widthOf(size(p)) - widthOf(size(ps[0]))) > 1 || Math.abs(heightOf(size(p)) - heightOf(size(ps[0]))) > 1);
    if (spread) problem("double-number", ps[0], `${ps.length} panels of different sizes are marked ${ps[0].mark}: ${ps.map((p) => sizeWords(p, doc)).join(" and ")}. Each needs its own number, or the shop can't tell them apart.`, ids, centre(ps[1].box));
    else if (new Set(ps.map(key)).size > 1) problem("double-number", ps[0], `${ps.length} panels are marked ${ps[0].mark} and have the same size, but not the same holes (${ps.map((p) => p.holes.length).join(" and ")}).`, ids, centre(ps[1].box));
    else notes.push({ message: `${ps.length} equal panels are marked ${ps[0].mark}. That is right when a number stands for a kind of panel, and wrong when every panel has its own.`, ids });
  }

  // The fixed hole.
  if (f.fixedBy) {
    for (const p of drilled) {
      const fixed = p.holes.filter((h) => h.fixed);
      if (!fixed.length) problem("no-fixed-hole", p, `${p.name} has ${p.holes.length === 1 ? "a hole" : `${p.holes.length} holes`} but no fixed one. Every panel needs one that holds it in place, nearest its middle.`, [p.e.id], centre(p.box));
      else if (fixed.length > 1) problem("more-fixed-holes", p, `${p.name} has ${fixed.length} fixed holes. With more than one the panel can't move in the heat, and it may crack or bend.`, fixed.map((h) => h.circles[0].id), fixed[1].c);
    }
  } else if (drilled.length) notes.push({ message: f.sizes.length < 2 ? `All holes are ${say(f.sizes[0])}, so the fixed hole of each panel can't be told from the others, and wasn't checked. Draw fixed holes in their own size, or on a layer with "fixed" in its name.` : "It isn't clear which holes are the fixed ones, so they weren't checked. Say how wide the fixed holes are, or draw them on a layer with \"fixed\" in its name.", ids: [] });

  // Edges, and holes that run together.
  for (const p of drilled) {
    const near = p.holes.map((h) => ({ h, d: depthIn(p.rings, h.c) }));
    const over = near.filter(({ h, d }) => d < h.d / 2);
    const close = near.filter(({ h, d }) => d >= h.d / 2 && d < least - 0.05);
    if (over.length) problem("over-edge", p, `${over.length === 1 ? "A hole" : `${over.length} holes`} of ${p.name} ${over.length === 1 ? "runs" : "run"} over its edge.`, over.map(({ h }) => h.circles[0].id), over[0].h.c);
    if (close.length) {
      const worst = close.reduce((a, b) => (b.d < a.d ? b : a));
      problem("near-edge", p, `${close.length === 1 ? "A hole" : `${close.length} holes`} of ${p.name} ${close.length === 1 ? "is" : "are"} too near the edge: ${say(worst.d)}${close.length === 1 ? "" : " at the nearest"} to the middle of the hole, and it should be ${say(least)} or more${o.edge === undefined ? " (Trespa)" : ""}.`, close.map(({ h }) => h.circles[0].id), worst.h.c);
    }
    const sorted = [...p.holes].sort((a, b) => a.c.x - b.c.x);
    const pairs: PanelHole[][] = [];
    sorted.forEach((a, i) => {
      for (let j = i + 1; j < sorted.length && sorted[j].c.x - a.c.x < MIN_APART; j++) if (Math.hypot(sorted[j].c.x - a.c.x, sorted[j].c.y - a.c.y) < MIN_APART) pairs.push([a, sorted[j]]);
    });
    if (pairs.length) problem("close-together", p, `${pairs.length === 1 ? "Two holes" : `${pairs.length} pairs of holes`} of ${p.name} are less than ${say(MIN_APART)} apart. One may be left over from an earlier version.`, [...new Set(pairs.flat().map((h) => h.circles[0].id))], pairs[0][0].c);
  }
  for (const p of new Set(f.loose.map((l) => l.panel))) {
    if (!list.includes(p)) continue;
    const mine = f.loose.filter((l) => l.panel === p);
    problem("over-edge", p, `${mine.length === 1 ? "A hole" : `${mine.length} holes`} on the edge of ${p.name} ${mine.length === 1 ? "lies" : "lie"} half outside it.`, mine.map((l) => l.circle.id), mine[0].circle.center);
  }

  // The greatest distances depend on the thickness.
  if (o.thickness) {
    const thick = o.thickness;
    const reach = MOST_EDGE * thick;
    // Boards of 10 mm are sold as 3/8", which is a little less.
    const limit = [...MOST_APART].reverse().find((r) => r.thick <= thick + 0.5);
    for (const q of drilled) {
      // Along its own edges. What is reported stays where it is on the drawing.
      const p = straightened(q, []).panel;
      const cs = p.holes.map((h) => h.c);
      const away: Record<Edge, number> = { left: Math.min(...cs.map((c) => c.x)) - p.box.minX, right: p.box.maxX - Math.max(...cs.map((c) => c.x)), top: p.box.maxY - Math.max(...cs.map((c) => c.y)), bottom: Math.min(...cs.map((c) => c.y)) - p.box.minY };
      const far = EDGES.filter((e) => away[e] > reach + 0.5);
      if (far.length) problem("far-from-edge", p, `The holes of ${p.name} stay ${say(Math.max(...far.map((e) => away[e])))} away from its ${far.join(", ")} edge${far.length > 1 ? "s" : ""}. Trespa allows ${MOST_EDGE} times the thickness, ${say(reach)}, or the edge can bend.`, [p.e.id], centre(q.box));
      if (!limit) continue;
      let worst: { d: number; most: number; a: PanelHole; b: PanelHole } | null = null;
      for (const up of [false, true]) {
        const rows = new Map<number, PanelHole[]>();
        const [along, level] = up ? [(h: PanelHole) => h.c.y, (h: PanelHole) => h.c.x] : [(h: PanelHole) => h.c.x, (h: PanelHole) => h.c.y];
        for (const h of p.holes) {
          const key = [...rows.keys()].find((k) => Math.abs(k - level(h)) < 5) ?? level(h);
          rows.set(key, [...(rows.get(key) ?? []), h]);
        }
        for (const row of rows.values()) {
          row.sort((a, b) => along(a) - along(b));
          const most = row.length > 2 ? limit.more : limit.two;
          row.slice(1).forEach((b, i) => {
            const d = along(b) - along(row[i]);
            if (d > most + 0.5 && (!worst || d - most > worst.d - worst.most)) worst = { d, most, a: row[i], b };
          });
        }
      }
      const w = worst as { d: number; most: number; a: PanelHole; b: PanelHole } | null;
      if (w) problem("far-apart", p, `Holes of ${p.name} are ${say(w.d)} apart. For boards of ${say(thick)} Trespa allows ${say(w.most)}, and less where the wind is strong.`, [w.a.circles[0].id, w.b.circles[0].id], { x: (w.a.circles[0].center.x + w.b.circles[0].center.x) / 2, y: (w.a.circles[0].center.y + w.b.circles[0].center.y) / 2 });
    }
    if (!limit && drilled.length) notes.push({ message: `Trespa gives no distances between holes for boards thinner than ${say(MOST_APART[0].thick)}, so those weren't checked.`, ids: [] });
  } else if (drilled.length) notes.push({ message: "How far apart holes may be, and how far from the edges at most, depends on the thickness of the panels. Give it to check that too.", ids: [] });

  if (!only) {
    const bare = all.filter((p) => !p.holes.length && !p.none);
    if (bare.length && drilled.length) notes.push({ message: `No holes on ${names(bare)}. Is that meant?`, ids: bare.map((p) => p.e.id) });
    const told = all.filter((p) => p.none && p.holes.length);
    if (told.length) notes.push({ message: `${names(told)} ${told.length === 1 ? "has" : "have"} holes and a text that says there are none.`, ids: told.map((p) => p.e.id) });
  }
  const holes = drilled.flatMap((p) => p.holes);
  return { problems, notes, panels: list.length, holes: holes.length, fixed: holes.filter((h) => h.fixed).length };
}
