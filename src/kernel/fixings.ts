// Where the panels of a layout are held: girts and clips behind composite panels, rails and rivets behind phenolic
// boards. A proposal to count and to check, worked out from the makers' usual limits; an engineer decides.
import { type Panel, type PanelLayout, isImperial, layoutPanels, sizeText } from "./panels";
import { depthIn, isLevel, isSlanted, isUpright, outlineSpans } from "./panelShape";
import type { UnitSystem } from "./types";
import { MM_PER } from "./units";
import type { Vec2 } from "./vec";
import { type Span, SUPPORT, between, girtRows, through } from "./wallSection";

const IN = MM_PER.in;
const EPS = 1e-6;
/** Clips are pieces of 4". */
export const clipLong = (units: UnitSystem) => (isImperial(units) ? 4 * IN : 100);
/** The first clip stands this far from the corner of a panel. */
const clipIn = (units: UnitSystem) => (isImperial(units) ? 6 * IN : 150);
/** Rivets of boards from the edge of the board. */
const rivetIn = (units: UnitSystem) => (isImperial(units) ? 1.5 * IN : 38);
/** Rails come in lengths of 3 m; a longer one couldn't grow in the heat. */
export const RAIL_LONG = 3000;

export interface FixingSettings {
  /** Most from one clip, girt, rail or rivet to the next. */
  spacing: number;
}
/**
 * Overhead the fasteners carry the weight too, so they stand closer. Boards of 10 mm: 450 mm at most (Fundermax Exterior
 * Technic, soffits). Composite: 16", our own choice, which is also where the framing usually is.
 */
export const fixingDefaults = (units: UnitSystem, of?: Pick<PanelLayout, "face" | "system">): FixingSettings => ({
  spacing: of?.face ? (of.system === "phenolic" ? (isImperial(units) ? 17.5 * IN : 450) : isImperial(units) ? 16 * IN : 400) : isImperial(units) ? SUPPORT : 600,
});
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
  /** On a slanted edge: its direction, one long. */
  dir?: Vec2;
  /** On the far edge of a panel folded around the corner, so it holds to the girts of the next wall. `at` is the corner. */
  beyond?: "left" | "right";
}
export interface HeldPanel {
  panel: Panel;
  holds: Hold[];
  /** Boards: the lines of the drill pattern, from the lower left corner of the board. */
  xs: number[];
  ys: number[];
  /** Instead of `ys`, on a board with a slanted side: the heights on each of the lines in `xs`. */
  each?: number[][];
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
function clear(p: PanelLayout, at: number, from: number, to: number, up: boolean, reach = 0, pad = 0): Span[] {
  const cuts = p.openings
    // A door has no wall at its foot either.
    .filter((o) => (up ? at > o.x - reach + EPS && at < o.x + o.width + reach - EPS : (at > o.y + EPS || o.y <= 1) && (at < o.y + o.height - EPS || o.y + o.height >= p.height - 1)))
    .map((o): Span => (up ? [o.y - pad, o.y + o.height + pad] : [o.x, o.x + o.width]))
    .sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const [first, last] of p.outline ? outlineSpans(p.outline, at, up).map(([a, b]): Span => [Math.max(a, from), Math.min(b, to)]) : [[from, to] as Span]) {
    let start = first;
    for (const [a, b] of [...cuts, [last, last] as Span]) {
      if (Math.min(a, last) - start > 1) out.push([start, Math.min(a, last)]);
      start = Math.max(start, b);
    }
  }
  return out;
}
/** From a to b in equal steps that can be measured, no longer than `most`; the last step takes what is left. */
function measured(a: number, b: number, most: number, units: UnitSystem): number[] {
  const unit = isImperial(units) ? IN / 8 : 5;
  for (let n = Math.max(1, Math.ceil((b - a) / most - EPS)); ; n++) {
    const step = Math.floor((b - a) / n / unit + EPS) * unit;
    // Where the rest would make the last step too long, one more step.
    if (n > 1 && b - a - (n - 1) * step > most + EPS && step > unit) continue;
    return [...Array.from({ length: n }, (_, i) => a + i * step), b];
  }
}
const sorted = (v: number[], least = 1) => [...v].sort((a, b) => a - b).filter((x, i, all) => !i || x - all[i - 1] > least);

export function fixings(p: PanelLayout, s: FixingSettings, units: UnitSystem): Fixings {
  const pic = layoutPanels(p, units);
  const composite = p.system !== "phenolic";
  const bars: Fixings["bars"] = [];
  const warnings: string[] = [];
  const gap = p.gap ?? p.joint;
  const inside = (q: Panel, v: Vec2, edge: number) =>
    v.x > q.x + edge - EPS && v.x < q.x + q.width - edge + EPS && v.y > q.y + edge - EPS && v.y < q.y + q.height - edge + EPS &&
    !p.openings.some((o) => v.x > o.x - gap - edge + EPS && v.x < o.x + o.width + gap + edge - EPS && v.y > o.y - gap - edge + EPS && v.y < o.y + o.height + gap + edge - EPS);
  const [CLIP_LONG, CLIP_IN, RIVET_IN] = [clipLong(units), clipIn(units), rivetIn(units)];

  if (composite) {
    // Girts behind every level joint, at both ends, and between them; and beside every opening.
    const rows = girtRows(pic.rows, p.height, s.spacing);
    // Where the panels of the next wall come around the corner, the girts run on behind them: their far edge is held here.
    const x0 = p.corners?.left?.kind === "covered" ? 0 : pic.columns[0][0];
    const x1 = p.corners?.right?.kind === "covered" ? p.width : pic.columns.at(-1)![1];
    for (const y of rows) for (const [a, b] of clear(p, y, x0, x1, false)) bars.push({ a: { x: a, y }, b: { x: b, y } });
    for (const o of p.openings) {
      for (const y of [o.y, o.y + o.height]) if (y > 1 && y < p.height - 1 && !bars.some((b) => !b.edge && Math.abs(b.a.y - y) < 40 && b.a.x < o.x + 1 && b.b.x > o.x + o.width - 1)) bars.push({ a: { x: o.x, y }, b: { x: o.x + o.width, y } });
      for (const x of [o.x, o.x + o.width]) bars.push({ a: { x, y: o.y }, b: { x, y: o.y + o.height }, edge: true });
    }
    // Along the slanted sides of the wall, and at its steps.
    p.outline?.forEach((a, i, all) => {
      const b = all[(i + 1) % all.length];
      if (isSlanted(a, b)) bars.push({ a, b, edge: true });
      else if (isUpright(a, b) && a.x > 1 && a.x < p.width - 1) bars.push({ a: a.y < b.y ? a : b, b: a.y < b.y ? b : a, edge: true });
      else if (isLevel(a, b) && a.y > 1 && a.y < p.height - 1) {
        const [m, n] = a.x < b.x ? [a, b] : [b, a];
        if (!bars.some((q) => !q.edge && Math.abs(q.a.y - a.y) < 40 && q.a.x < m.x + 1 && q.b.x > n.x - 1)) bars.push({ a: m, b: n });
      }
    });
    const panels = pic.panels.map((panel): HeldPanel => {
      const holds: Hold[] = [];
      const ring = panel.outer;
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length];
        if (isSlanted(a, b)) {
          // Held along the slant. The girt behind it runs along the edge of the wall.
          const long = Math.hypot(b.x - a.x, b.y - a.y);
          const dir = { x: (b.x - a.x) / long, y: (b.y - a.y) / long };
          const at = long < 2.5 * CLIP_IN ? [long / 2] : [CLIP_IN, ...between(CLIP_IN, long - CLIP_IN, s.spacing), long - CLIP_IN];
          for (const v of at) holds.push({ at: { x: a.x + dir.x * v, y: a.y + dir.y * v }, dir });
          continue;
        }
        const up = Math.abs(a.x - b.x) < EPS;
        const [lo, hi] = up ? sorted([a.y, b.y], 0) : sorted([a.x, b.x], 0);
        if (up) {
          // A clip on an upright edge needs a girt behind it. Around a corner that is a girt of the next wall.
          const end = Math.abs(a.x - panel.x) < EPS ? "left" : Math.abs(a.x - panel.x - panel.width) < EPS ? "right" : null;
          const beyond: Pick<Hold, "beyond"> = end && panel.wrap?.[end] ? { beyond: end } : {};
          for (const y of rows) if (y > lo + CLIP_LONG && y < hi - CLIP_LONG) holds.push({ at: { x: a.x, y }, up: true, ...beyond });
        } else if (hi - lo < 2.5 * CLIP_IN) holds.push({ at: { x: (lo + hi) / 2, y: a.y } });
        else for (const x of [lo + CLIP_IN, ...between(lo + CLIP_IN, hi - CLIP_IN, s.spacing), hi - CLIP_IN]) holds.push({ at: { x, y: a.y } });
      }
      return { panel, holds, xs: [], ys: [] };
    });
    return { bars, panels, holds: panels.reduce((n, q) => n + q.holds.length, 0), length: bars.reduce((n, b) => n + Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y), 0), warnings };
  }

  const hard: string[] = [];
  /** Rivets of a board with a slanted side: on upright lines as on the others, from its own edge at the bottom of each line to its edge at the top. */
  const slanted = (panel: Panel): HeldPanel => {
    const rings = [panel.outer, ...panel.holes];
    const step = isImperial(units) ? IN / 8 : 5;
    const small = Math.min(RIVET_IN, panel.width / 2, panel.height / 2);
    /** Where on this line a rivet keeps clear of every edge, on a grid that can be measured. */
    const line = (x: number): number[][] => {
      const runs: number[][] = [];
      for (const [a, b] of through(panel, panel.x + x)) {
        const good = (n: number) => depthIn(rings, { x: panel.x + x, y: panel.y + n * step }) > small - EPS;
        let [lo, hi] = [Math.ceil((a - panel.y) / step), Math.floor((b - panel.y) / step)];
        while (lo <= hi && !good(lo)) lo++;
        while (hi >= lo && !good(hi)) hi--;
        if (lo <= hi) runs.push([lo * step, hi * step]);
      }
      return runs;
    };
    const places = Array.from({ length: Math.floor(panel.width / step) + 1 }, (_, i) => i * step).filter((x) => line(x).length);
    if (!places.length) return { panel, holds: [], xs: [], ys: [], each: [] };
    const xs = places.at(-1)! - places[0] < 20 ? [places[Math.floor(places.length / 2)]] : measured(places[0], places.at(-1)!, s.spacing, units).filter((x) => line(x).length);
    const each = xs.map((x) => line(x).flatMap(([a, b]) => (b - a < 20 ? [a] : measured(a, b, s.spacing, units))));
    return { panel, xs, ys: [], each, holds: xs.flatMap((x, i) => each[i].map((y): Hold => ({ at: { x: panel.x + x, y: panel.y + y } }))) };
  };
  /** The fixed point is the one nearest the middle. */
  const fix = (q: HeldPanel): HeldPanel => {
    const mid = { x: q.panel.x + q.panel.width / 2, y: q.panel.y + q.panel.height / 2 };
    const near = [...q.holds].sort((a, b) => Math.hypot(a.at.x - mid.x, a.at.y - mid.y) - Math.hypot(b.at.x - mid.x, b.at.y - mid.y))[0];
    if (near) near.fixed = true;
    return q;
  };
  const none: string[] = [];
  const panels = pic.panels.map((panel): HeldPanel => {
    if (panel.shaped) {
      const held = slanted(panel);
      if (held.holds.length < 2) none.push(panel.mark);
      fix(held);
      if (panel.holes.length || panel.cuts?.length !== 0) hard.push(panel.mark);
      return held;
    }
    const at = (size: number) => (size < 2 * RIVET_IN + 20 ? [size / 2] : measured(RIVET_IN, size - RIVET_IN, s.spacing, units));
    const [xs, ys] = [at(panel.width), at(panel.height)];
    const holds: Hold[] = ys.flatMap((y) => xs.map((x) => ({ at: { x: panel.x + x, y: panel.y + y } }))).filter((h) => inside(panel, h.at, Math.min(RIVET_IN, panel.width / 2, panel.height / 2)));
    if (panel.outer.length !== 4 || panel.holes.length) hard.push(panel.mark);
    return fix({ panel, holds, xs, ys });
  });

  // Rails go where the rivets are, so that every rivet has one: a line of rivets at a time, over the height of its board.
  const lines = panels.flatMap(({ panel, holds, xs }) =>
    xs.flatMap((x, i) => {
      const at = panel.x + x;
      const ys = holds.filter((h) => Math.abs(h.at.x - at) < EPS).map((h) => h.at.y);
      return clear(p, at, panel.y, panel.y + panel.height, true, gap + Math.min(RIVET_IN, panel.width / 2, panel.height / 2), gap)
        // Beside a slanted side the rail stops with its board.
        .flatMap(([a, b]): Span[] => (panel.shaped ? through(panel, at).map(([m, n]): Span => [Math.max(a, m), Math.min(b, n)]) : [[a, b]]))
        .filter(([a, b]) => ys.some((y) => y > a && y < b))
        .map((span) => ({ at, x: at, ys, span, side: xs.length < 2 ? "" : i === 0 ? "left" : i === xs.length - 1 ? "right" : "" }));
    }),
  );
  // Two boards side by side share one wide rail behind their joint, where that keeps clear of openings. Beside an opening and at the ends of the wall a rail stands behind its rivets.
  const [lefts, rights] = (["left", "right"] as const).map((side) => lines.filter((l) => l.side === side));
  for (const r of rights)
    for (const l of lefts) {
      if (l.at < r.at || l.at - r.at > 2 * RIVET_IN + 2 * p.joint + 2 || l.span[0] > r.span[1] - 1 || l.span[1] < r.span[0] + 1) continue;
      const x = (l.at + r.at) / 2;
      const [lo, hi] = [Math.min(l.span[0], r.span[0]), Math.max(l.span[1], r.span[1])];
      if (p.openings.some((o) => x > o.x - RIVET_IN && x < o.x + o.width + RIVET_IN && o.y < hi - 1 && o.y + o.height > lo + 1)) continue;
      if (p.outline) {
        // Under a sloping top the shared rail ends where the wall does there. At a step it would miss rivets, so each board keeps its own.
        const wall = outlineSpans(p.outline, x, true).find(([a, b]) => a < hi - 1 && b > lo + 1);
        if (!wall || [l, r].some((q) => q.ys.some((y) => y > q.span[0] && y < q.span[1] && (y < wall[0] || y > wall[1])))) continue;
        for (const q of [l, r]) q.span = [Math.max(q.span[0], wall[0]), Math.min(q.span[1], wall[1])];
      }
      l.x = r.x = x;
    }
  const standing: { x: number; list: Span[] }[] = [];
  for (const l of [...lines].sort((m, n) => m.x - n.x || m.span[0] - n.span[0])) {
    const same = standing.at(-1);
    if (same && l.x - same.x < 0.5) same.list.push(l.span);
    else standing.push({ x: l.x, list: [l.span] });
  }
  for (const { x, list } of standing) {
    list.sort((m, n) => m[0] - n[0]);
    // One rail runs on over a level joint, and is cut at one where it gets too long: no board is riveted to two rails in one line.
    let [from, to] = list[0];
    let cuts: number[] = [];
    const done = (end: number) => {
      while (end - from > RAIL_LONG + EPS) {
        const cut = cuts.filter((y) => y > from + EPS && y - from <= RAIL_LONG + EPS).at(-1) ?? cuts.find((y) => y > from + EPS);
        if ((cut ?? end) - from > RAIL_LONG + EPS) {
          const text = `A board is taller than a rail of ${sizeText(RAIL_LONG, units)}, so a joint between rails falls behind it. Use lower boards or ask the maker of the rails.`;
          if (!warnings.includes(text)) warnings.push(text);
        }
        if (cut === undefined) break;
        bars.push({ a: { x, y: from }, b: { x, y: cut } });
        from = cut;
      }
      if (end - from > 1) bars.push({ a: { x, y: from }, b: { x, y: end } });
    };
    for (const [a, b] of list.slice(1)) {
      if (a > to + 2 * p.joint + 2) {
        done(to);
        [from, to, cuts] = [a, b, []];
        continue;
      }
      // Boards at the same height, one on each side of the joint, end together.
      if (a > to) cuts.push((a + to) / 2);
      to = Math.max(to, b);
    }
    done(to);
  }
  if (none.length) warnings.push(`Too small at a point for two rivets: ${none.join(", ")}. Move a joint, so that these pieces become part of their neighbours.`);
  if (hard.length) warnings.push(`Boards with a cut-out may need more rivets beside it: ${hard.join(", ")}.`);
  return { bars, panels, holds: panels.reduce((n, q) => n + q.holds.length, 0), length: bars.reduce((n, b) => n + b.b.y - b.a.y, 0), warnings };
}

const longBoard = (q: Pick<Panel, "width" | "height">) => Math.max(q.width, q.height) > 9 * 12 * IN;
/** Fundermax: 6 mm for the fixed point; 8 mm for the others in boards up to 9' long, 9.5 mm in longer ones. */
export const slideHole = (q: Pick<Panel, "width" | "height">, units: UnitSystem) => (longBoard(q) ? (isImperial(units) ? '3/8"' : "9.5") : isImperial(units) ? '5/16"' : "8");

/** The same holes as numbers, mm. */
export const rivetHole = (q: Pick<Panel, "width" | "height">, fixed: boolean, units: UnitSystem): number =>
  isImperial(units) ? (fixed ? 1 / 4 : longBoard(q) ? 3 / 8 : 5 / 16) * IN : fixed ? 6 : longBoard(q) ? 9.5 : 8;

/** Equal sizes differ in their last decimals: 47 1/4" is 1200.15 mm, where that alone would decide which way it rounds. */
const tenths = (mm: number) => Math.round(mm * 10 + 1e-4);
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
    const key = [tenths(q.panel.width), tenths(q.panel.height), q.holds.length, q.panel.outer.length, q.panel.holes.length, ...(q.each ? [q.xs, q.each].flat(2).map(tenths) : [])].join();
    const k = kinds.get(key);
    if (k) k.marks.push(q.panel.mark);
    else kinds.set(key, { marks: [q.panel.mark], q });
  }
  return [["BOARDS", "SIZE", "RIVETS EACH", "ACROSS, FROM THE LEFT", "UP, FROM THE BOTTOM", "SLIDING HOLES"], ...[...kinds.values()].map(({ marks, q }) => [marks.join(", "), `${sizeText(q.panel.width, units)} x ${sizeText(q.panel.height, units)}`, String(q.holds.length), q.each ? q.xs.map(t).join("\n") : steps(q.xs, q.panel.width), q.each ? q.each.map((v) => v.map(t).join(", ")).join("\n") : steps(q.ys, q.panel.height), slideHole(q.panel, units)])];
}
/** The clips of composite panels, equal panels together. */
export function clipRows(f: Fixings, units: UnitSystem): string[][] {
  const kinds = new Map<string, { marks: string[]; q: HeldPanel }>();
  for (const q of f.panels) {
    const key = [tenths(q.panel.width), tenths(q.panel.height), q.holds.length, !!q.panel.shaped].join();
    const k = kinds.get(key);
    if (k) k.marks.push(q.panel.mark);
    else kinds.set(key, { marks: [q.panel.mark], q });
  }
  return [["PANELS", "SIZE", "CLIPS EACH", "TOTAL"], ...[...kinds.values()].map(({ marks, q }) => [marks.join(", "), `${sizeText(q.panel.width, units)} x ${sizeText(q.panel.height, units)}`, String(q.holds.length), String(q.holds.length * marks.length)])];
}

export function fixingNotes(p: PanelLayout, s: FixingSettings, f: Fixings, units: UnitSystem): string[] {
  const t = (mm: number) => sizeText(mm, units) + (isImperial(units) ? "" : " MM");
  const long = isImperial(units) ? `${Math.ceil(f.length / (12 * IN))} FEET` : `${Math.ceil(f.length / 1000)} M`;
  const beyond = f.panels.reduce((n, q) => n + q.holds.filter((h) => h.beyond).length, 0);
  return [
    ...(p.system !== "phenolic"
      ? [
          p.face
            ? `BLUE DASHED LINES: SUPPORTS ABOVE THE SOFFIT, ${long} IN ALL, BEHIND EVERY JOINT THAT RUNS ACROSS THIS PLAN AND NO MORE THAN ${t(s.spacing)} APART. OTHERS CLOSE THE SIDES OF OPENINGS${p.outline ? " AND OF THE SOFFIT" : ""}. THEIR PLACES ARE FROM THE BOTTOM OF THIS PLAN.`
            : `BLUE DASHED LINES: GIRTS, ${long} IN ALL, BEHIND EVERY LEVEL JOINT AND NO MORE THAN ${t(s.spacing)} APART. THE UPRIGHT ONES CLOSE THE SIDES OF OPENINGS${p.outline ? ", AND OTHERS FOLLOW THE SLOPES AND STEPS OF THE WALL" : ""}. HEIGHTS ARE FROM THE BOTTOM OF THE WALL${p.tilt ? ", ALONG ITS FACE" : ""}.`,
          `BLACK MARKS: ${f.holds} CLIPS OF ${t(clipLong(units))}, NO MORE THAN ${t(s.spacing)} APART, EACH WITH ONE STAINLESS SCREW INTO A ${p.face ? "SUPPORT" : "GIRT"}.`,
          ...(beyond ? [`OPEN MARKS: ${beyond} OF THESE CLIPS HOLD THE FAR EDGE OF THE PANELS FOLDED AROUND THE CORNER. THEY ARE ON THE NEXT WALL, SO ITS GIRTS MUST BE AT THESE HEIGHTS AND RUN TO THE CORNER.`] : []),
          ...(Object.values(p.corners ?? {}).some((c) => c.kind === "covered") ? ["AT A COVERED CORNER THE GIRTS RUN TO THE END OF THE WALL. THEY HOLD THE FOLDED PANELS OF THE NEXT WALL TOO."] : []),
        ]
      : [
          `BLUE DASHED LINES: ${p.face ? "RAILS ABOVE THE SOFFIT" : "UPRIGHT RAILS"}, ${long} IN ALL, IN LENGTHS UP TO ${isImperial(units) ? `9'-10"` : t(RAIL_LONG)}. ONE WIDE RAIL BEHIND A JOINT HOLDS BOTH BOARDS. RAILS MEET AT ${p.face ? "A JOINT" : "A LEVEL JOINT"} OF THE BOARDS, WITH A GAP. THEIR PLACES ARE FROM THE LEFT END OF ${p.face ? "THIS PLAN" : "THE WALL"}.`,
          `${f.holds} RIVETS: ${f.panels.length} FIXED (FULL CIRCLE, HOLE ${isImperial(units) ? '1/4"' : "6 MM"}, THE ONE NEAREST THE MIDDLE OF EVERY BOARD) AND ${f.holds - f.panels.length} SLIDING (OPEN CIRCLE), SO THE BOARD CAN MOVE.`,
          p.face
            ? "DRILL PATTERNS ARE MEASURED FROM THE LOWER LEFT CORNER OF THE BOARD ON THIS PLAN. THAT IS THE LOWER RIGHT CORNER WHEN YOU LOOK AT ITS FINISHED FACE."
            : "DRILL PATTERNS ARE MEASURED FROM THE LOWER LEFT CORNER OF THE BOARD, SEEN FROM OUTSIDE.",
          ...(f.panels.some((q) => q.each) ? ["BOARDS WITH A SLANTED SIDE: EVERY LINE OF THE LIST IS ONE UPRIGHT LINE OF RIVETS, FROM THE LOWER LEFT CORNER OF THE RECTANGLE AROUND THE BOARD."] : []),
        ]),
    ...(p.face ? ["THE SOFFIT HANGS FROM THESE FASTENERS, SO THEY CARRY ITS WEIGHT ALL THE TIME AND THE WIND ON TOP OF IT."] : p.tilt ? [`THE WALL LEANS ${p.tilt > 0 ? "OUTWARDS, SO THE FASTENERS CARRY PART OF THE WEIGHT TOO" : "BACK, SO IT ALSO TAKES RAIN AND SNOW"}. TELL THE ENGINEER.`] : []),
    "* A PROPOSAL. THE PROJECT ENGINEER DECIDES THE SPACING AND THE FASTENERS, FOR THE WIND AND THE WEIGHT AT THIS BUILDING.",
    p.verified ? `SIZES OF THE ${p.face ? "SOFFIT" : "WALL"} AND OPENINGS WERE MEASURED ON SITE.` : `DO NOT FABRICATE: MEASURE THE ${p.face ? "SOFFIT" : "WALL"} AND OPENINGS ON SITE FIRST.`,
  ];
}
