// Where the panels of a layout are held: girts and clips behind composite panels, rails and rivets behind phenolic
// boards. A proposal to count and to check, worked out from the makers' usual limits; an engineer decides.
import { type Panel, type PanelLayout, isImperial, layoutPanels, sizeText } from "./panels";
import type { UnitSystem } from "./types";
import { MM_PER } from "./units";
import type { Vec2 } from "./vec";
import { type Span, SUPPORT, between } from "./wallSection";

const IN = MM_PER.in;
const EPS = 1e-6;
/** Clips are pieces of 4"; the first one stands this far from the corner of a panel. */
export const CLIP_LONG = 4 * IN;
const CLIP_IN = 6 * IN;
/** Rivets of boards from the edge of the board. */
export const RIVET_IN = 1.5 * IN;
/** Rails come in lengths of 3 m; a longer one couldn't grow in the heat. */
export const RAIL_LONG = 3000;

export interface FixingSettings {
  /** Most from one clip, girt, rail or rivet to the next. */
  spacing: number;
}
export const fixingDefaults = (units: UnitSystem): FixingSettings => ({ spacing: isImperial(units) ? SUPPORT : 600 });
export function readFixing(raw: unknown, base: FixingSettings, len: (v: unknown, name: string) => number = (v) => v as number): FixingSettings {
  const v = (raw as { spacing?: unknown } | undefined)?.spacing;
  if (v === undefined) return base;
  const n = len(v, "spacing");
  if (!(typeof n === "number" && n >= 150 && n <= 1200)) throw new Error('"spacing" must be from 150 to 1200 mm.');
  return { spacing: n };
}

export interface Hold {
  at: Vec2;
  /** The one point that keeps a board in place; the others let it move. */
  fixed?: true;
  /** Clips: along which way the edge runs. */
  up?: boolean;
}
export interface HeldPanel {
  panel: Panel;
  holds: Hold[];
  /** Boards: the lines of the drill pattern, from the lower left corner of the board. */
  xs: number[];
  ys: number[];
}
export interface Fixings {
  /** Girts (level) or rails (upright), as centre lines. `edge`: closes the side of an opening or of the wall. */
  bars: { a: Vec2; b: Vec2; edge?: true }[];
  panels: HeldPanel[];
  holds: number;
  /** Metres of girt or rail, in mm. */
  length: number;
  /** Boards that need holes by hand, or a rail joint that falls behind a board. */
  warnings: string[];
}

/** The parts of a line that lie on the wall and not in an opening. */
function clear(p: PanelLayout, at: number, from: number, to: number, up: boolean, reach = 0): Span[] {
  const cuts = p.openings
    .filter((o) => (up ? at > o.x - reach + EPS && at < o.x + o.width + reach - EPS : at > o.y - reach + EPS && at < o.y + o.height + reach - EPS))
    .map((o): Span => (up ? [o.y, o.y + o.height] : [o.x, o.x + o.width]))
    .sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  let start = from;
  for (const [a, b] of [...cuts, [to, to] as Span]) {
    if (a - start > 1) out.push([start, a]);
    start = Math.max(start, b);
  }
  return out;
}
/** From a to b in equal steps that can be measured, no longer than `most`; the last step takes what is left. */
function measured(a: number, b: number, most: number, units: UnitSystem): number[] {
  const n = Math.max(1, Math.ceil((b - a) / most - EPS));
  const unit = isImperial(units) ? IN / 8 : 5;
  const step = Math.floor((b - a) / n / unit + EPS) * unit;
  // Where the rest would make the last step too long, one more step.
  if (b - a - (n - 1) * step > most + EPS) return measured(a, b, (b - a) / (n + 1), units);
  return [...Array.from({ length: n }, (_, i) => a + i * step), b];
}
const sorted = (v: number[], least = 1) => [...v].sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > least);

export function fixings(p: PanelLayout, s: FixingSettings, units: UnitSystem): Fixings {
  const pic = layoutPanels(p, units);
  const composite = p.system !== "phenolic";
  const mids = (spans: Span[]) => spans.slice(1).map((v, i) => (spans[i][1] + v[0]) / 2);
  const bars: Fixings["bars"] = [];
  const warnings: string[] = [];
  const gap = p.gap ?? p.joint;
  const inside = (q: Panel, v: Vec2, edge: number) =>
    v.x > q.x + edge - EPS && v.x < q.x + q.width - edge + EPS && v.y > q.y + edge - EPS && v.y < q.y + q.height - edge + EPS &&
    !p.openings.some((o) => v.x > o.x - gap - edge + EPS && v.x < o.x + o.width + gap + edge - EPS && v.y > o.y - gap - edge + EPS && v.y < o.y + o.height + gap + edge - EPS);
  const [x0, x1] = [pic.columns[0][0], pic.columns.at(-1)![1]];

  if (composite) {
    // Girts behind every level joint, at both ends, and between them; and beside every opening.
    const stops = [0, ...mids(pic.rows), p.height];
    const rows = stops.flatMap((y, i) => (i ? [...between(stops[i - 1], y, s.spacing), y] : [y]));
    for (const y of rows) for (const [a, b] of clear(p, y, x0, x1, false)) bars.push({ a: { x: a, y }, b: { x: b, y } });
    for (const o of p.openings) {
      for (const y of [o.y, o.y + o.height]) if (y > 1 && y < p.height - 1 && !rows.some((r) => Math.abs(r - y) < 40)) bars.push({ a: { x: o.x, y }, b: { x: o.x + o.width, y } });
      for (const x of [o.x, o.x + o.width]) bars.push({ a: { x, y: o.y }, b: { x, y: o.y + o.height }, edge: true });
    }
    const panels = pic.panels.map((panel): HeldPanel => {
      const holds: Hold[] = [];
      const ring = panel.outer;
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length];
        const up = Math.abs(a.x - b.x) < EPS;
        const [lo, hi] = up ? sorted([a.y, b.y], 0) : sorted([a.x, b.x], 0);
        if (up) {
          // A clip on an upright edge needs a girt behind it; the end of a panel around a corner has none.
          const end = Math.abs(a.x - panel.x) < EPS ? "left" : "right";
          if (panel.wrap?.[end] && (Math.abs(a.x - panel.x) < EPS || Math.abs(a.x - panel.x - panel.width) < EPS)) continue;
          for (const y of rows) if (y > lo + CLIP_LONG && y < hi - CLIP_LONG) holds.push({ at: { x: a.x, y }, up: true });
        } else if (hi - lo < 2.5 * CLIP_IN) holds.push({ at: { x: (lo + hi) / 2, y: a.y } });
        else for (const x of [lo + CLIP_IN, ...between(lo + CLIP_IN, hi - CLIP_IN, s.spacing), hi - CLIP_IN]) holds.push({ at: { x, y: a.y } });
      }
      return { panel, holds, xs: [], ys: [] };
    });
    return { bars, panels, holds: panels.reduce((n, q) => n + q.holds.length, 0), length: bars.reduce((n, b) => n + Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y), 0), warnings };
  }

  // Rails: one behind every upright joint, at the ends of the wall and at openings, and between them.
  const [first, last] = [x0 + RIVET_IN, x1 - RIVET_IN];
  const joints = mids(pic.columns);
  const middle = pic.columns.flatMap(([a, b]) => measured(a + RIVET_IN, b - RIVET_IN, s.spacing, units).slice(1, -1));
  const levels = mids(pic.rows);
  for (const x of sorted([first, ...joints, ...middle, last])) {
    // At the side of an opening the rail stands whole beside it, but its joint is shared where there is wall on both sides.
    for (const [a, b] of clear(p, x, 0, p.height, true, 0)) {
      // Cut at a level joint of the boards, so that no board is riveted to two rails in one line.
      const ends = levels.filter((y) => y > a + 100 && y < b - 100);
      let from = a;
      while (b - from > RAIL_LONG + EPS) {
        const to = ends.filter((y) => y > from + EPS && y - from <= RAIL_LONG + EPS).at(-1);
        if (to === undefined) {
          const text = `A board is taller than a rail of ${sizeText(RAIL_LONG, units)}, so a joint between rails falls behind it. Use lower boards or ask the maker of the rails.`;
          if (!warnings.includes(text)) warnings.push(text);
          break;
        }
        bars.push({ a: { x, y: from }, b: { x, y: to } });
        from = to;
      }
      bars.push({ a: { x, y: from }, b: { x, y: b } });
    }
  }
  const hard: string[] = [];
  const panels = pic.panels.map((panel): HeldPanel => {
    const at = (size: number) => (size < 2 * RIVET_IN + 20 ? [size / 2] : measured(RIVET_IN, size - RIVET_IN, s.spacing, units));
    const [xs, ys] = [at(panel.width), at(panel.height)];
    const holds: Hold[] = ys.flatMap((y) => xs.map((x) => ({ at: { x: panel.x + x, y: panel.y + y } }))).filter((h) => inside(panel, h.at, Math.min(RIVET_IN, panel.width / 2, panel.height / 2)));
    if (panel.outer.length !== 4 || panel.holes.length) hard.push(panel.mark);
    // The fixed point is the one nearest the middle.
    const mid = { x: panel.x + panel.width / 2, y: panel.y + panel.height / 2 };
    const near = [...holds].sort((a, b) => Math.hypot(a.at.x - mid.x, a.at.y - mid.y) - Math.hypot(b.at.x - mid.x, b.at.y - mid.y))[0];
    if (near) near.fixed = true;
    return { panel, holds, xs, ys };
  });
  if (hard.length) warnings.push(`Boards with a cut-out may need more rivets beside it: ${hard.join(", ")}.`);
  return { bars, panels, holds: panels.reduce((n, q) => n + q.holds.length, 0), length: bars.reduce((n, b) => n + b.b.y - b.a.y, 0), warnings };
}

/** Fundermax: 6 mm for the fixed point; 8 mm for the others in boards up to 9' long, 9.5 mm in longer ones. */
export const slideHole = (q: Pick<Panel, "width" | "height">, units: UnitSystem) => (Math.max(q.width, q.height) > 9 * 12 * IN ? (isImperial(units) ? '3/8"' : "9.5") : isImperial(units) ? '5/16"' : "8");

/** The drill patterns of the boards, equal ones together. */
export function drillRows(f: Fixings, units: UnitSystem): string[][] {
  const t = (n: number) => sizeText(n, units);
  const steps = (v: number[], size: number) => {
    if (v.length < 2) return "IN THE MIDDLE";
    const gaps = v.slice(1).map((x, i) => x - v[i]);
    const last = gaps.at(-1)!;
    const same = gaps.filter((g) => Math.abs(g - gaps[0]) < 0.4).length;
    return [t(v[0]), `${same > 1 ? `${same} @ ` : ""}${t(gaps[0])}`, ...(same < gaps.length ? [t(last)] : []), t(size - v.at(-1)!)].join(" + ");
  };
  const kinds = new Map<string, { marks: string[]; q: HeldPanel }>();
  for (const q of f.panels) {
    const key = [q.panel.width.toFixed(1), q.panel.height.toFixed(1), q.holds.length, q.panel.outer.length, q.panel.holes.length].join();
    const k = kinds.get(key);
    if (k) k.marks.push(q.panel.mark);
    else kinds.set(key, { marks: [q.panel.mark], q });
  }
  return [["BOARDS", "SIZE", "RIVETS EACH", "ACROSS, FROM THE LEFT", "UP, FROM THE BOTTOM", "SLIDING HOLES"], ...[...kinds.values()].map(({ marks, q }) => [marks.join(", "), `${sizeText(q.panel.width, units)} x ${sizeText(q.panel.height, units)}`, String(q.holds.length), steps(q.xs, q.panel.width), steps(q.ys, q.panel.height), slideHole(q.panel, units)])];
}
/** The clips of composite panels, equal panels together. */
export function clipRows(f: Fixings, units: UnitSystem): string[][] {
  const kinds = new Map<string, { marks: string[]; q: HeldPanel }>();
  for (const q of f.panels) {
    const key = [q.panel.width.toFixed(1), q.panel.height.toFixed(1), q.holds.length].join();
    const k = kinds.get(key);
    if (k) k.marks.push(q.panel.mark);
    else kinds.set(key, { marks: [q.panel.mark], q });
  }
  return [["PANELS", "SIZE", "CLIPS EACH", "TOTAL"], ...[...kinds.values()].map(({ marks, q }) => [marks.join(", "), `${sizeText(q.panel.width, units)} x ${sizeText(q.panel.height, units)}`, String(q.holds.length), String(q.holds.length * marks.length)])];
}

export function fixingNotes(p: PanelLayout, s: FixingSettings, f: Fixings, units: UnitSystem): string[] {
  const t = (mm: number) => sizeText(mm, units) + (isImperial(units) ? "" : " MM");
  const long = isImperial(units) ? `${Math.ceil(f.length / (12 * IN))} FEET` : `${Math.ceil(f.length / 1000)} M`;
  return [
    ...(p.system !== "phenolic"
      ? [
          `BLUE DASHED LINES: GIRTS, ${long} IN ALL, BEHIND EVERY LEVEL JOINT AND NO MORE THAN ${t(s.spacing)} APART. THE UPRIGHT ONES CLOSE THE SIDES OF OPENINGS. HEIGHTS ARE FROM THE BOTTOM OF THE WALL.`,
          `BLACK MARKS: ${f.holds} CLIPS OF ${t(CLIP_LONG)}, NO MORE THAN ${t(s.spacing)} APART, EACH WITH ONE STAINLESS SCREW INTO A GIRT.`,
        ]
      : [
          `BLUE DASHED LINES: UPRIGHT RAILS, ${long} IN ALL, IN LENGTHS UP TO ${isImperial(units) ? `9'-10"` : t(RAIL_LONG)}. RAILS MEET AT A LEVEL JOINT OF THE BOARDS, WITH A GAP. THEIR PLACES ARE FROM THE LEFT END OF THE WALL.`,
          `${f.holds} RIVETS: ${f.panels.length} FIXED (FULL CIRCLE, HOLE ${isImperial(units) ? '1/4"' : "6 MM"}, THE ONE NEAREST THE MIDDLE OF EVERY BOARD) AND ${f.holds - f.panels.length} SLIDING (OPEN CIRCLE), SO THE BOARD CAN MOVE.`,
          "DRILL PATTERNS ARE MEASURED FROM THE LOWER LEFT CORNER OF THE BOARD, SEEN FROM OUTSIDE.",
        ]),
    "* A PROPOSAL. THE PROJECT ENGINEER DECIDES THE SPACING AND THE FASTENERS, FOR THE WIND AND THE WEIGHT AT THIS BUILDING.",
    p.verified ? "SIZES OF THE WALL AND OPENINGS WERE MEASURED ON SITE." : "DO NOT FABRICATE: MEASURE THE WALL AND OPENINGS ON SITE FIRST.",
  ];
}
