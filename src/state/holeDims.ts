// Dimensions from the edges of panels to their holes: finds a place for the strings of kernel/holeDims where they can be
// read, beside the panels or on them, clear of holes, words and lines, also of those on a PDF behind the drawing.
import RBush from "rbush";
import { type DimStyle, dimGeometry, dimStyleOf, textBox, textWidth } from "../kernel/dimensions";
import { formatDimNumber } from "../kernel/dimNumber";
import { handleAt } from "../kernel/handles";
import { type Along, type HoleChain, SAME_ROW, holeChains, inside, other } from "../kernel/holeDims";
import { isImperial } from "../kernel/panels";
import { type PrimContext, primsOf, textCorners } from "../kernel/prims";
import type { BBox, CadDocument, DimLook, DimNumber, DimRef, DimensionEntity, Id, Layer } from "../kernel/types";
import { underlayBox } from "../kernel/underlay";
import { unpackLines } from "../kernel/underlayLines";
import { MM_PER } from "../kernel/units";
import { type Vec2, mid } from "../kernel/vec";
import type { Op } from "./ops";
import { type FoundHoles, type HolePanel, JOINT, frameOf } from "./panelHoles";
import { READ_TAG } from "./panelsFromPdf";

/** The name of the dimensions made here, so that they can be found and replaced. */
export const HOLE_DIMS = "hole dimensions";
const LAYER = "Hole dimensions";

// Paper mm. All our own choices.
/** From the panels to the first line beside them, and how far out it may go. */
const FIRST = 8;
const FARTHEST = 40;
const STEP = 2;
const SLASH = 2;
const GAP = 0.8;
const BEYOND = 1;
/** A hole on paper is hardly a point, but sheets show it as a dot about this wide. */
const DOT = 1.2;
/** Letters no smaller than this. */
const LEAST_TEXT = 1.8;

// How bad it is when a number or a line lies over something. Above BAD the person is told.
const ON_WORDS = 40;
const ON_HOLE = 15;
const ON_LINE = 5;
const BAD = 15;
/** Dimensions beside the panels are easier to read than those on them. */
const ON_PANEL = 8;

export interface HoleDimOptions {
  /** Every panel gets all of its own, instead of one string for panels in line. */
  each?: boolean;
  /** The whole width and height too. Missing: unless the panel was read from a PDF, which shows them. */
  whole?: boolean;
  layer?: Layer;
}
export interface HoleDims {
  ops: Op[];
  made: DimensionEntity[];
  layer: Id;
  panels: HolePanel[];
  strings: number;
  /** Strings that stand for several panels in line. */
  shared: HolePanel[][];
  replaced: number;
  /** Panels with a number that lies over something. */
  crowded: { panel: HolePanel; ids: Id[] }[];
  /** Strings that were there already. */
  known: number;
  /** Panels at an angle. Their dimensions run along the lower sloped edge and square to it. */
  angled: HolePanel[];
}

/**
 * Where the strings are worked out: the drawing as it is for upright panels. A panel at an angle is turned level first, on
 * its own, and what was found is turned back. Across it, x runs along the lower sloped edge, so ends that lean stay the
 * same distance from the holes in every row. Up it, sizes are square to that edge, so there it is only turned.
 */
interface View {
  panels: HolePanel[];
  axes: Along[];
  turned: boolean;
  to(v: Vec2): Vec2;
  at(v: Vec2): Vec2;
}
/** A panel as a view sees it. `reach`: what its columns are measured to, when that is not its outline. */
type Flat = HolePanel & { real: HolePanel; reach?: Vec2[][]; most?: number };
const same = (v: Vec2) => v;

interface Chain extends HoleChain {
  along: Along;
  panels: HolePanel[];
  whole?: true;
}
type Thing = BBox & { is: "words" | "hole" | "line"; a?: Vec2; b?: Vec2; c?: Vec2 };

const boxOf = (pts: Vec2[]): BBox => ({ minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) });
const meet = (a: BBox, b: BBox) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
const lo = (b: BBox, a: Along) => (a === "x" ? b.minX : b.minY);
const hi = (b: BBox, a: Along) => (a === "x" ? b.maxX : b.maxY);
const point = (along: Along, v: number, w: number): Vec2 => (along === "x" ? { x: v, y: w } : { x: w, y: v });
const isOurs = (e: { kind: string; tags?: string[] }) => e.kind === "dimension" && !!e.tags?.includes(HOLE_DIMS);

/** Does a line run through a box? */
export function through(a: Vec2, b: Vec2, r: BBox): boolean {
  let [from, to] = [0, 1];
  for (const [p, d, min, max] of [[a.x, b.x - a.x, r.minX, r.maxX], [a.y, b.y - a.y, r.minY, r.maxY]]) {
    if (Math.abs(d) < 1e-9) {
      if (p <= min || p >= max) return false;
      continue;
    }
    const [s, t] = [(min - p) / d, (max - p) / d];
    from = Math.max(from, Math.min(s, t));
    to = Math.min(to, Math.max(s, t));
  }
  return from < to;
}

/** The panels that need dimensions when nobody says which: those with holes that are not on the PDF already. */
export function panelsToDimension(f: FoundHoles): HolePanel[] {
  const drilled = f.panels.filter((p) => p.holes.length);
  const own = drilled.filter((p) => p.holes.some((h) => !h.circles[0].tags?.includes(READ_TAG)));
  return own.length ? own : drilled;
}

/** Inches as a fraction, or with three decimals where a fraction isn't exact; whole or tenths of mm. */
function numberOf(mm: number, imperial: boolean): DimNumber {
  if (!imperial) return { form: "decimal", per: 1, decimals: Math.abs(mm - Math.round(mm)) < 0.05 ? 0 : 1, dropTrailing: true };
  const inch = mm / MM_PER.in;
  const den = [4, 5, 6].find((d) => Math.abs(Math.round(inch * 2 ** d) / 2 ** d - inch) * MM_PER.in < 0.02);
  return den ? { form: "fractional", per: 1 / MM_PER.in, decimals: den, suffix: '"' } : { form: "decimal", per: 1 / MM_PER.in, decimals: 3, suffix: '"' };
}

/**
 * A level or upright dimension of a turned view, as it lies on the drawing: aligned, its line along the panel or square to
 * it, from the same points. Its number stays where the view had it.
 */
function turnBack(d: DimensionEntity, view: View, k: number, style: DimStyle, units: CadDocument["units"]): DimensionEntity {
  const level = d.dimType === "horizontal";
  const ends = d.points.map((p) => view.at(level ? { x: p.x, y: d.linePoint.y } : { x: d.linePoint.x, y: p.y })) as [Vec2, Vec2];
  const { textShift: _, ...rest } = d;
  const turned: DimensionEntity = { ...rest, dimType: "aligned", points: d.points.map(view.at), slant: ends, linePoint: mid(...ends) };
  const want = view.at(dimGeometry(d, k, style, units).text!.pos);
  const has = dimGeometry(turned, k, style, units).text!.pos;
  const shift = { x: want.x - has.x, y: want.y - has.y };
  return Math.hypot(shift.x, shift.y) > 1e-6 ? { ...turned, textShift: shift } : turned;
}

/** What stands on the drawing and on the page behind it, for numbers and lines to keep clear of. */
export function thingsOn(doc: CadDocument, ctx: PrimContext | undefined, f: FoundHoles, gone: Set<Id>, near: BBox, k: number, style: DimStyle, to: (v: Vec2) => Vec2 = same): RBush<Thing> {
  const list: Thing[] = [];
  const add = (t: Thing) => void (meet(t, near) && list.push(t));
  const line = (from: Vec2, end: Vec2) => {
    const [a, b] = [to(from), to(end)];
    add({ is: "line", a, b, ...boxOf([a, b]) });
  };
  const words = (corners: Vec2[]) => add({ is: "words", ...boxOf(corners.map(to)) });
  const shown = new Map(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => [l.id, l]));
  const r = (DOT / 2) * k;
  const holes = new Set<Id>();
  for (const p of f.panels)
    for (const h of p.holes) {
      for (const c of h.circles) holes.add(c.id);
      const wide = Math.max(r, ...h.circles.map((c) => c.r));
      const c = to(h.c);
      add({ is: "hole", c, minX: c.x - wide, minY: c.y - wide, maxX: c.x + wide, maxY: c.y + wide });
    }
  for (const e of doc.entities) {
    const layer = shown.get(e.layerId);
    if (!layer || gone.has(e.id) || holes.has(e.id) || e.bufferOf || e.kind === "guide") continue;
    if (e.kind === "text") words(textCorners(e, ctx));
    else if (e.kind === "dimension") {
      const g = dimGeometry(e, layer.scale || 1, style, doc.units);
      if (g.text) words(textBox(g.text));
      for (const [a, b] of g.lines) line(a, b);
    } else for (const p of primsOf(e, ctx)) if (p.t === "seg") line(p.a, p.b);
  }
  const u = doc.underlay;
  if (u) {
    const at = (p: Vec2): Vec2 => ({ x: u.at.x + p.x * u.size, y: u.at.y + (u.h - p.y) * u.size });
    for (const l of u.lines ? unpackLines(u.lines) : []) line(at(l.pts[0]), at(l.pts[l.pts.length - 1]));
    for (const t of u.words ? unpackLines(u.words) : []) words(t.pts.map(at));
  }
  return new RBush<Thing>().load(list);
}

/** The strings of all panels, those that are the same on panels next to each other as one. */
function allChains(panels: Flat[], o: HoleDimOptions, axes: Along[]): Chain[] {
  const out: Chain[] = [];
  for (const along of axes) {
    const single = panels.flatMap((p): Chain[] => {
      const whole = o.whole ?? !p.e.tags?.includes(READ_TAG);
      const chains = holeChains((along === "y" && p.reach) || p.rings, p.holes.map((h) => h.c), along, p.most).map((c): Chain => ({ ...c, along, panels: [p] }));
      return [...chains, ...(whole ? [{ at: [lo(p.box, along), hi(p.box, along)], rows: [], along, panels: [p], whole: true as const }] : [])];
    });
    const across = other(along);
    single.sort((a, b) => lo(a.panels[0].box, across) - lo(b.panels[0].box, across));
    const groups: Chain[] = [];
    for (const c of single) {
      const [p] = c.panels;
      const home = !o.each && groups.find((g) => {
        const gap = lo(p.box, across) - hi(g.panels.at(-1)!.box, across);
        return !!g.whole === !!c.whole && gap > -1 && gap <= JOINT && g.at.length === c.at.length && g.at.every((v, i) => Math.abs(v - c.at[i]) <= 0.6);
      });
      if (home) {
        home.panels.push(p);
        home.rows.push(...c.rows);
      } else groups.push(c);
    }
    out.push(...groups);
  }
  // The whole sizes go outside the rest.
  return [...out.filter((c) => !c.whole), ...out.filter((c) => c.whole)];
}

export function holeDims(doc: CadDocument, ctx: PrimContext | undefined, f: FoundHoles, all: HolePanel[], o: HoleDimOptions, newId: (kind?: string) => Id): HoleDims {
  const panels = all;
  const angled = all.filter((p) => frameOf(p)?.angled);
  if (!panels.length) return { ops: [], made: [], layer: "", panels, strings: 0, shared: [], replaced: 0, crowded: [], known: 0, angled };
  const style = dimStyleOf(doc);
  const imperial = isImperial(doc.units);
  const layers = new Map(doc.layers.map((l) => [l.id, l]));
  const ops: Op[] = [];
  const scale = layers.get(panels[0].e.layerId)?.scale || 1;
  let layer = o.layer ?? doc.layers.find((l) => l.name === LAYER && l.visible && !l.locked && !l.frozen && l.scale === scale);
  if (!layer) {
    let name = LAYER;
    for (let i = 2; doc.layers.some((l) => l.name === name); i++) name = `${LAYER} ${i}`;
    layer = { id: newId("layer"), name, visible: true, locked: false, scale, color: "#000000" };
    ops.push({ op: "layer", before: null, after: layer, index: doc.layers.length });
  }
  const k = layer.scale || 1;

  // The earlier ones of these panels go.
  const own = new Set(panels.flatMap((p) => [p.e.id, ...p.holes.flatMap((h) => h.circles.map((c) => c.id))]));
  const on = (p: HolePanel, v: Vec2) => v.x >= p.box.minX - 1 && v.x <= p.box.maxX + 1 && v.y >= p.box.minY - 1 && v.y <= p.box.maxY + 1;
  const inPanel = (p: HolePanel) => {
    const frame = frameOf(p);
    if (!frame?.angled) return (v: Vec2) => on(p, v);
    return (v: Vec2) => {
      const at = frame.to(v);
      return at.x >= -1 && at.x <= frame.width + 1 && at.y >= -1 && at.y <= frame.height + 1;
    };
  };
  const old = new Set<Id>();
  for (const e of doc.entities) {
    if (!isOurs(e) || e.kind !== "dimension" || e.locked || layers.get(e.layerId)?.locked) continue;
    if (e.refs.some((r) => r && own.has(r.entityId)) || panels.some((p) => e.points.every(inPanel(p)))) old.add(e.id);
  }
  const drawn = doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension" && !old.has(e.id) && !e.solid && e.points.length === 2 && !!layers.get(e.layerId)?.visible);
  const sheet = doc.underlay && underlayBox(doc.underlay);
  const m = (FARTHEST + 20) * k;

  const upright = panels.filter((p) => !angled.includes(p));
  const views: View[] = upright.length ? [{ panels: upright, axes: ["x", "y"], turned: false, to: same, at: same }] : [];
  // Group angled panels that share the same slope angle (within 1 degree) for shared y views; keep x views per panel so differing plumb skews never project through another panel's frame.
  const angleGroups: { angle: number; panels: HolePanel[] }[] = [];
  for (const p of angled) {
    const frame = frameOf(p)!;
    const origin = frame.at({ x: 0, y: 0 });
    const along = frame.at({ x: 1, y: 0 });
    const angle = Math.atan2(along.y - origin.y, along.x - origin.x);
    const sameAngle = angleGroups.find((g) => Math.abs(Math.atan2(Math.sin(g.angle - angle), Math.cos(g.angle - angle))) < (Math.PI / 180));
    if (sameAngle) sameAngle.panels.push(p);
    else angleGroups.push({ angle, panels: [p] });
    views.push({ panels: [p], axes: ["x"], turned: true, to: frame.to, at: frame.at });
  }
  for (const g of angleGroups) {
    const frame = frameOf(g.panels[0])!;
    const origin = frame.at({ x: 0, y: 0 });
    const along = frame.at({ x: 1, y: 0 });
    const u = { x: along.x - origin.x, y: along.y - origin.y };
    views.push({
      panels: g.panels, axes: ["y"], turned: true,
      to: (v) => ({ x: u.x * (v.x - origin.x) + u.y * (v.y - origin.y), y: u.x * (v.y - origin.y) - u.y * (v.x - origin.x) }),
      at: (v) => ({ x: origin.x + u.x * v.x - u.y * v.y, y: origin.y + u.y * v.x + u.x * v.y }),
    });
  }
  /** What has been placed so far, as it lies on the drawing. */
  const placed = { words: [] as Vec2[][], lines: [] as [Vec2, Vec2][] };

  const sizes = [1, 0.8, 0.65].map((s) => Math.min(style.textHeight, Math.max(LEAST_TEXT, style.textHeight * s))).filter((h, i, all) => all.indexOf(h) === i);
  const styles = sizes.map((h, i) => ({ h, level: false, extra: 3 + i * 5 }));
  const made: DimensionEntity[] = [];
  const crowded = new Map<HolePanel, Id[]>();
  let [strings, known] = [0, 0];
  const shared: HolePanel[][] = [];

  for (const view of views) {
  const { to, at } = view;
  const flats = view.panels.map((p): Flat => {
    if (!view.turned) return { ...p, real: p };
    const rings = p.rings.map((r) => r.map(to));
    const box = boxOf(rings[0]);
    const reach = view.axes[0] === "y" ? [[{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }]] : undefined;
    // Where the ends lean, the columns of one row don't stand over those of the next: up the panel one string takes all rows.
    const leans = reach && rings[0].some((v) => Math.min(v.x - box.minX, box.maxX - v.x) > SAME_ROW);
    return { ...p, real: p, rings, box, holes: p.holes.map((h) => ({ ...h, c: to(h.c) })), reach, ...(leans ? { most: 0 } : {}) };
  });
  const seen = (p: HolePanel) => (view.turned ? boxOf(p.rings[0].map(to)) : p.box);
  const whole = flats.map((p) => p.box).reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }));
  const things = thingsOn(doc, ctx, f, old, { minX: whole.minX - m, minY: whole.minY - m, maxX: whole.maxX + m, maxY: whole.maxY + m }, k, style, to);
  for (const w of placed.words) things.insert({ is: "words", ...boxOf(w.map(to)) });
  for (const [p, q] of placed.lines) {
    const [a, b] = [to(p), to(q)];
    things.insert({ is: "line", a, b, ...boxOf([a, b]) });
  }
  const boxes = new RBush<BBox & { p: Id }>().load(f.panels.map((p) => ({ ...seen(p), p: p.e.id })));
  const levels: Record<Along, number[]> = { x: [], y: [] };
  /** How far out the strings beside each panel reach, by side. */
  const reached = new Map<string, number>();
  /** Every size of it stands on one of its panels already. */
  const there = (c: Chain) =>
    c.at.slice(1).every((end, i) =>
      drawn.some((e) => {
        // At an angle only aligned dimensions run along the panel, straight or with their lines at a slant.
        if (view.turned ? e.dimType !== "aligned" : !!e.slant || (e.dimType !== (c.along === "x" ? "horizontal" : "vertical") && e.dimType !== "aligned")) return false;
        const line = (e.slant ?? e.points).map(to);
        if (e.dimType === "aligned" && Math.abs(line[0][other(c.along)] - line[1][other(c.along)]) >= 1) return false;
        const points = e.points.map(to);
        const [a, b] = points.map((v) => v[c.along]).sort((x, y) => x - y);
        return Math.abs(a - c.at[i]) < 1 && Math.abs(b - end) < 1 && c.panels.some((p) => e.points.every(inPanel((p as Flat).real)));
      }),
    );

  for (const c of allChains(flats, o, view.axes)) {
    if (there(c)) {
      known++;
      continue;
    }
    const { along } = c;
    const across = other(along);
    const span = [c.at[0], c.at[c.at.length - 1]];
    type Spot = { level: number; panel: HolePanel; cost: number; out: -1 | 0 | 1 };
    const spots: Spot[] = [];
    const bonus = (level: number) => (levels[along].some((l) => Math.abs(l - level) < 1e-6) ? -1.5 : 0);
    for (const out of [1, -1] as const) {
      const panel = out > 0 ? c.panels.at(-1)! : c.panels[0];
      const edge = out > 0 ? hi(panel.box, across) : lo(panel.box, across);
      const start = Math.max(FIRST * k, (reached.get(`${panel.e.id} ${across} ${out}`) ?? -Infinity) + 3.2 * style.textHeight * k);
      const tries = [...levels[along].map((l) => (l - edge) * out).filter((d) => d >= start && d <= FARTHEST * k), ...Array.from({ length: 1 + (FARTHEST - FIRST) / STEP }, (_, i) => start + i * STEP * k)];
      for (const d of tries) {
        const level = edge + out * d;
        const strip = boxOf([point(along, span[0] + 1, edge + out), point(along, span[1] - 1, level + out * 2 * k)]);
        if (boxes.search(strip).some((b) => b.p !== panel.e.id)) continue;
        if (sheet && !view.turned && (level < lo(sheet, across) + 5 * k || level > hi(sheet, across) - 5 * k)) continue;
        if (sheet && view.turned && span.map((v) => at(point(along, v, level))).some((q) => q.x < sheet.minX + 5 * k || q.x > sheet.maxX - 5 * k || q.y < sheet.minY + 5 * k || q.y > sheet.maxY - 5 * k)) continue;
        // Above and to the left first, as most sheets have it.
        spots.push({ level, panel, out, cost: ((d - start) / (STEP * k)) * 0.25 + (out > 0 === (along === "x") ? 0 : 0.5) + bonus(level) });
      }
    }
    for (const panel of c.panels) {
      const cuts = [lo(panel.box, across), ...panel.holes.map((h) => h.c[across]), hi(panel.box, across)].sort((a, b) => a - b);
      cuts.slice(1).forEach((b, i) => {
        const a = cuts[i];
        if (b - a < 2 * k) return;
        const tries = [...levels[along].filter((l) => l > a + k && l < b - k), ...[0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9].map((t) => a + t * (b - a))];
        for (const level of tries) if (inside(panel.rings, along, level).some(([p, q]) => p <= span[0] + SAME_ROW && q >= span[1] - SAME_ROW)) spots.push({ level, panel, out: 0, cost: ON_PANEL + bonus(level) });
      });
    }

    /** What is measured at each place, nearest to the line. */
    const ends = (s: Spot) =>
      c.at.map((v): { p: Vec2; ref: DimRef | null } => {
        const holes = c.whole ? [] : s.panel.holes.filter((h) => Math.abs(h.c[along] - v) <= SAME_ROW && c.rows.some((r) => Math.abs(r - h.c[across]) <= SAME_ROW));
        const nearest = (ps: Vec2[]) => ps.reduce((a, b) => (Math.abs(b[across] - s.level) < Math.abs(a[across] - s.level) ? b : a));
        if (holes.length && v !== span[0] && v !== span[1]) {
          const p = nearest(holes.map((h) => h.c));
          return { p, ref: { entityId: holes.find((h) => h.c === p)!.circles[0].id, handle: "center" } };
        }
        const corners = s.panel.rings.flat().filter((p) => Math.abs(p[along] - v) < 0.05);
        if (!corners.length) return { p: point(along, v, c.rows.length ? c.rows.reduce((a, b) => (Math.abs(b - s.level) < Math.abs(a - s.level) ? b : a)) : s.level), ref: null };
        const p = nearest(corners);
        const handle = handleAt(s.panel.e, at(p), 0.01);
        return { p, ref: handle ? { entityId: s.panel.e.id, handle } : null };
      });
    const pointsAt = new Map(spots.map((s) => [s, ends(s)]));
    for (const s of spots) {
      const thin = 0.4 * k;
      const run = boxOf([point(along, span[0], s.level - thin), point(along, span[1], s.level + thin)]);
      for (const t of things.search(run)) {
        if (t.is === "words") s.cost += ON_WORDS;
        else if (t.is === "hole") s.cost += ON_HOLE;
        // On top of a line that runs the same way it can't be told from it.
        else if (Math.abs(t.a![across] - t.b![across]) < thin) s.cost += (12 * Math.min(1, (Math.min(hi(t, along), span[1]) - Math.max(lo(t, along), span[0])) / (0.2 * (span[1] - span[0])))) || 0;
        else s.cost += 0.1;
      }
      for (const { p } of pointsAt.get(s)!) {
        const line = boxOf([point(along, p[along] - thin / 2, p[across]), point(along, p[along] + thin / 2, s.level)]);
        for (const t of things.search(line)) {
          if (t.is === "words") s.cost += 20;
          else if (t.is === "hole" && Math.hypot(t.c!.x - p.x, t.c!.y - p.y) > SAME_ROW) s.cost += 8;
        }
        s.cost += (Math.abs(p[across] - s.level) / k) * 0.01;
      }
    }
    spots.sort((a, b) => a.cost - b.cost);

    let best: { cost: number; bad: number; dims: DimensionEntity[]; words: BBox[]; spot: Spot } | null = null;
    const groupId = newId();
    for (const s of spots) {
      if (best && s.cost >= best.cost) break;
      const pts = pointsAt.get(s)!;
      // Beside upright lines the numbers stand level, as on most panel sheets, or run along the line where that needs less room.
      for (const { h, level, extra } of along === "y" && !view.turned ? [...styles, ...styles.map((x) => ({ ...x, level: true, extra: x.extra - 3 }))].sort((a, b) => a.extra - b.extra) : styles) {
        let cost = s.cost + extra;
        let bad = 0;
        if (best && cost >= best.cost) break;
        const words: BBox[] = [];
        const dims: DimensionEntity[] = [];
        // The lines from the holes to this one, and their ends beyond it.
        const own = pts.map(({ p }) => boxOf([point(along, p[along], p[across]), point(along, p[along], s.level + Math.sign(s.level - p[across]) * BEYOND * k)]));
        const order = pts.slice(1).map((_, i) => i).sort((i, j) => c.at[j + 1] - c.at[j] - (c.at[i + 1] - c.at[i]));
        for (const i of order) {
          const [a, b] = [pts[i], pts[i + 1]];
          const length = b.p[along] - a.p[along];
          const number = numberOf(length, imperial);
          const wide = textWidth(formatDimNumber(length, number), h * k);
          const middle = (a.p[along] + b.p[along]) / 2;
          // Its room along the line and across it.
          const [run, deep] = level ? [h * k, wide] : [wide, h * k];
          const off = GAP * k + deep / 2;
          const second = 1 + (deep + GAP * k) / off;
          // 1 is above a level line and to the left of an upright one, where the number stands by itself.
          const up = along === "x" ? 1 : -1;
          const far = s.out ? s.out * up : 1;
          // It slides along its own stretch when it fits there, and else out to the one beside it, up to where it starts.
          const fits = length > run + 0.8 * GAP * k;
          const slide = fits ? (length - run) / 2 - 0.4 * GAP * k : (length + run) / 2 + 0.4 * GAP * k;
          // Only the number of a short stretch may leave it: beside the next one, that of a long one would be taken for its size.
          const leaves = fits ? 0 : length < 0.5 * run || length < 3 * k ? 0.5 : 12;
          const inward = i === 0 ? 1 : i === pts.length - 2 ? -1 : 0;
          const tries: { side: number; along: number; cost: number }[] = [];
          if (length > run + 2 * GAP * k + 1e-6) tries.push({ side: 0, along: 0, cost: 0 });
          for (const side of [far, -far, second * far, -second * far]) {
            const more = Math.abs(side) > 1 ? (level ? 30 : 4) : side === far ? 0 : 0.6;
            for (const t of fits ? [0, 0.25, 0.5, 0.75, 1] : [0, 1, 1.15, 1.3])
              for (const w of t ? [1, -1] : [1]) tries.push({ side, along: w * t * slide, cost: 1 + t + more + (t ? leaves : 0) + (t && !fits && inward && w !== inward ? 6 : 0) });
          }
          tries.sort((p, q) => p.cost - q.cost);
          let pick: { t: (typeof tries)[number]; cost: number; bad: number; box: BBox } | null = null;
          for (const t of tries) {
            if (pick && t.cost >= pick.cost) break;
            const at = s.level + t.side * up * off;
            const box = boxOf([point(along, middle + t.along - run / 2 - 0.2 * k, at - deep / 2 - 0.2 * k), point(along, middle + t.along + run / 2 + 0.2 * k, at + deep / 2 + 0.2 * k)]);
            let [over, lines] = [0, 0];
            for (const x of things.search(box)) {
              if (x.is === "words") over += ON_WORDS;
              else if (x.is === "hole") over += ON_HOLE;
              else if (through(x.a!, x.b!, box)) lines++;
            }
            for (const w of words) if (meet(w, box)) over += ON_WORDS;
            for (const l of own) if (l.minX <= box.maxX && l.maxX >= box.minX && l.minY <= box.maxY && l.maxY >= box.minY) lines++;
            const sum = t.cost + over + Math.min(3, lines) * ON_LINE;
            if (!pick || sum < pick.cost) pick = { t, cost: sum, bad: over, box };
          }
          const { t, box } = pick!;
          cost += pick!.cost;
          bad += pick!.bad;
          if (best && cost >= best.cost) break;
          words.push(box);
          const look: DimLook = { textHeight: h, arrowSize: Math.min(SLASH, style.arrowSize), arrow: "tick", extGap: GAP, extBeyond: BEYOND, textGap: GAP, textPlacement: t.side ? "above" : "inline", ...(level ? { textLevel: true } : {}), anglePrecision: 0, number };
          const shift = point(along, t.along, t.side ? (t.side - 1) * up * off : 0);
          dims.push({
            id: newId(), layerId: layer.id, kind: "dimension", dimType: along === "x" ? "horizontal" : "vertical",
            points: [a.p, b.p], refs: [a.ref, b.ref], linePoint: point(along, middle, s.level), look, groupId, tags: [HOLE_DIMS],
            ...(Math.hypot(shift.x, shift.y) > 1e-6 ? { textShift: shift } : {}),
          });
        }
        if (dims.length === pts.length - 1 && (!best || cost < best.cost)) best = { cost, bad, dims, words, spot: s };
      }
    }
    if (!best) continue;
    const { spot } = best;
    strings++;
    const real = (p: HolePanel) => (p as Flat).real;
    if (c.panels.length > 1) shared.push(c.panels.map(real));
    levels[along].push(spot.level);
    if (spot.out) {
      const edge = spot.out > 0 ? hi(spot.panel.box, across) : lo(spot.panel.box, across);
      const key = `${spot.panel.e.id} ${across} ${spot.out}`;
      reached.set(key, Math.max(reached.get(key) ?? 0, (spot.level - edge) * spot.out));
    }
    if (best.bad >= BAD) crowded.set(real(spot.panel), [...(crowded.get(real(spot.panel)) ?? []), ...best.dims.map((d) => d.id)]);
    const dims = view.turned ? best.dims.map((d) => turnBack(d, view, k, style, doc.units)) : best.dims;
    for (const w of best.words) {
      things.insert({ is: "words", ...w });
      placed.words.push([{ x: w.minX, y: w.minY }, { x: w.maxX, y: w.minY }, { x: w.maxX, y: w.maxY }, { x: w.minX, y: w.maxY }].map(at));
    }
    for (const d of dims)
      for (const [p, q] of dimGeometry(d, k, style, doc.units).lines) {
        const [a, b] = [to(p), to(q)];
        things.insert({ is: "line", a, b, ...boxOf([a, b]) });
        placed.lines.push([p, q]);
      }
    made.push(...dims);
  }
  }

  const removed = doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((x) => old.has(x.entity.id)).reverse();
  const base = doc.entities.length - old.size;
  return {
    ops: [...ops, ...removed, ...made.map((entity, n) => ({ op: "add" as const, entity, index: base + n }))],
    made, layer: layer.id, panels, strings, shared, replaced: old.size, known,
    crowded: [...crowded].map(([panel, ids]) => ({ panel, ids })),
    angled,
  };
}
