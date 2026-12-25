// Dimension geometry: extension lines, dimension line/arc, arrowheads and
// text, built from a dimension entity, its layer's scale, a drafting
// standard and the document's units. Sizes in a DimStyle are paper
// millimetres; model size = paper size × layer scale.
import type { ArrowKind, DimLook, DimSettings, DimensionEntity, DraftingStandard, UnitSystem } from "./types";
import type { Prim } from "./prims";
import { lineLine } from "./intersections";
import { formatDimNumber, readDimNumber } from "./dimNumber";
import { type FormatOptions, formatDimension, withoutZeroFeet } from "./units";
import { LINE_HEIGHT, textLines, textWidth } from "./textMetrics";
import { type Vec2, TAU, add, angleInSweep, angleOf, dist, dot, fromAngle, mid, normAngle, normalize, perp, rotate, scale, sub } from "./vec";

export type { ArrowKind };

export interface DimStyle {
  textHeight: number;
  arrowSize: number;
  arrow: ArrowKind;
  /** Gap between the object and the start of an extension line. */
  extGap: number;
  /** How far extension lines run past the dimension line. */
  extBeyond: number;
  /** Clearance around text. */
  textGap: number;
  /** "inline": text breaks the dimension line (ANSI). "above": text sits over it (ISO/DIN/JIS/BS). */
  textPlacement: "inline" | "above";
  /** Half-length of centre-mark arms. */
  centerMark: number;
  /** Decimal places for angles. */
  anglePrecision: number;
  /** How lengths are written; missing parts use the units' usual form. */
  format?: FormatOptions;
}

export const STANDARDS: Record<DraftingStandard, DimStyle> = {
  ANSI: { textHeight: 3.0, arrowSize: 3.0, arrow: "filled", extGap: 1.5, extBeyond: 3.0, textGap: 1.0, textPlacement: "inline", centerMark: 2.5, anglePrecision: 0 },
  ISO: { textHeight: 2.5, arrowSize: 2.5, arrow: "filled", extGap: 1.0, extBeyond: 2.0, textGap: 0.8, textPlacement: "above", centerMark: 2.5, anglePrecision: 0 },
  DIN: { textHeight: 3.5, arrowSize: 3.5, arrow: "filled", extGap: 0, extBeyond: 2.0, textGap: 1.0, textPlacement: "above", centerMark: 3.0, anglePrecision: 0 },
  JIS: { textHeight: 3.5, arrowSize: 3.0, arrow: "filled", extGap: 1.0, extBeyond: 2.0, textGap: 1.0, textPlacement: "above", centerMark: 3.0, anglePrecision: 0 },
  BS308: { textHeight: 3.5, arrowSize: 3.0, arrow: "open", extGap: 1.0, extBeyond: 2.5, textGap: 1.0, textPlacement: "above", centerMark: 3.0, anglePrecision: 0 },
};

const ARROWS: ArrowKind[] = ["filled", "open", "tick", "dot"];
const FRACTIONS = [1, 2, 4, 8, 16, 32, 64];
const paperSize = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 100;
/** What each dimension setting accepts, with the words to say so. */
export const DIM_SETTING_RULES: { [K in keyof Required<DimSettings>]: { ok(v: unknown): boolean; want: string } } = {
  decimals: { ok: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 8, want: "a whole number from 0 to 8" },
  fraction: { ok: (v) => FRACTIONS.includes(v as number), want: `one of ${FRACTIONS.join(", ")}` },
  unitLabel: { ok: (v) => typeof v === "boolean", want: "true or false" },
  textHeight: { ok: paperSize, want: "more than 0 and at most 100 (paper mm)" },
  arrowSize: { ok: paperSize, want: "more than 0 and at most 100 (paper mm)" },
  arrow: { ok: (v) => ARROWS.includes(v as ArrowKind), want: `one of ${ARROWS.join(", ")}` },
};
export const DIM_SETTING_KEYS = Object.keys(DIM_SETTING_RULES) as (keyof DimSettings)[];

/** Keep the well-formed settings of untrusted data; undefined when none are left. */
export function readDimSettings(raw: unknown): DimSettings | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const kept = DIM_SETTING_KEYS.filter((k) => Object.hasOwn(r, k) && DIM_SETTING_RULES[k].ok(r[k]));
  return kept.length ? (Object.fromEntries(kept.map((k) => [k, r[k]])) as DimSettings) : undefined;
}

/** The style a drawing's dimensions use: its standard, with the drawing's own settings on top. */
export function dimStyleOf(doc: { standard: DraftingStandard; dimStyle?: DimSettings }): DimStyle {
  const base = STANDARDS[doc.standard] ?? STANDARDS.ANSI;
  const d = doc.dimStyle;
  if (!d) return base;
  return {
    ...base,
    textHeight: d.textHeight ?? base.textHeight,
    arrowSize: d.arrowSize ?? base.arrowSize,
    arrow: d.arrow ?? base.arrow,
    format: { precision: d.decimals, denominator: d.fraction, label: d.unitLabel },
  };
}

/** Keep a well-formed look from untrusted data. */
export function readDimLook(raw: unknown): DimLook | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const num = (k: string, min: number) => typeof r[k] === "number" && Number.isFinite(r[k]) && (r[k] as number) >= min;
  const number = readDimNumber(r.number);
  if (!number || !num("textHeight", 1e-9) || !["arrowSize", "extGap", "extBeyond", "textGap", "anglePrecision"].every((k) => num(k, 0)) || !ARROWS.includes(r.arrow as ArrowKind) || (r.anglePrecision as number) > 8) return undefined;
  return {
    textHeight: r.textHeight as number,
    arrowSize: r.arrowSize as number,
    arrow: r.arrow as ArrowKind,
    extGap: r.extGap as number,
    extBeyond: r.extBeyond as number,
    textGap: r.textGap as number,
    textPlacement: r.textPlacement === "above" ? "above" : "inline",
    ...(r.textLevel === true ? { textLevel: true } : {}),
    anglePrecision: Math.round(r.anglePrecision as number),
    number,
  };
}

export interface DimText {
  pos: Vec2;
  /** Baseline angle, always upright (between -90° and 90°). */
  angle: number;
  str: string;
  height: number;
}

export interface DimGeometry {
  lines: [Vec2, Vec2][];
  arcs: { c: Vec2; r: number; start: number; sweep: number }[];
  /** Closed polygons; filled for "filled"/"dot" arrows. */
  arrows: Vec2[][];
  filledArrows: boolean;
  text: DimText | null;
  /** Measured value (mm, or radians for angular). */
  value: number;
}

export { textWidth };

const upright = (ang: number) => {
  let a = normAngle(ang);
  if (a > Math.PI / 2 + 1e-9 && a <= (3 * Math.PI) / 2 + 1e-9) a -= Math.PI;
  return a > Math.PI ? a - TAU : a;
};

function arrowAt(tip: Vec2, dir: Vec2, st: DimStyle, k: number): Vec2[] {
  const L = st.arrowSize * k;
  const d = normalize(dir);
  if (st.arrow === "tick") {
    const t = rotate(d, Math.PI / 4);
    return [add(tip, scale(t, -L / 2)), add(tip, scale(t, L / 2))];
  }
  if (st.arrow === "dot") {
    const r = L / 4;
    return Array.from({ length: 10 }, (_, i) => add(tip, fromAngle((i * TAU) / 10, r)));
  }
  const n = perp(d);
  const back = add(tip, scale(d, -L));
  if (st.arrow === "open") return [add(back, scale(n, L / 6)), tip, add(back, scale(n, -L / 6))];
  return [tip, add(back, scale(n, L / 6)), add(back, scale(n, -L / 6))];
}

function label(d: DimensionEntity, measured: string): string {
  if (d.textOverride === undefined || d.textOverride === "") return measured;
  return d.textOverride.replace("<>", measured);
}

function setText(g: DimGeometry, d: DimensionEntity, pos: Vec2, angle: number, str: string, height: number) {
  g.text = { pos: d.textShift ? add(pos, d.textShift) : pos, angle, str, height };
}

function fmtAngle(rad: number, places: number): string {
  const deg = (rad * 180) / Math.PI;
  return `${+deg.toFixed(places)}°`;
}

/** Build dimension geometry. `k` = layer scale (model mm per paper mm). */
export function dimGeometry(d: DimensionEntity, k: number, docStyle: DimStyle, units: UnitSystem): DimGeometry {
  const look = d.look;
  const st: DimStyle = look ? { ...docStyle, ...look } : docStyle;
  // The short sizes along the depth of a 3D view would run into each other if their text followed the slant.
  const level = !!look?.textLevel || d.solid?.along === "y";
  const length = (v: number, symbol = "") => (look ? formatDimNumber(v, look.number, symbol) : symbol + formatDimension(v, units, st.format));
  const h = st.textHeight * k;
  const g: DimGeometry = { lines: [], arcs: [], arrows: [], filledArrows: st.arrow === "filled" || st.arrow === "dot", text: null, value: 0 };
  const arrow = (tip: Vec2, dir: Vec2) => {
    const poly = arrowAt(tip, dir, st, k);
    if (st.arrow === "tick") g.lines.push([poly[0], poly[1]]);
    else g.arrows.push(poly);
  };
  const lp = d.linePoint;

  if (d.dimType === "horizontal" || d.dimType === "vertical" || d.dimType === "aligned") {
    const [p1, p2] = d.points;
    if (!p1 || !p2) return g;
    let d1: Vec2;
    let d2: Vec2;
    if (d.slant) [d1, d2] = d.slant;
    else if (d.dimType === "horizontal") {
      d1 = { x: p1.x, y: lp.y };
      d2 = { x: p2.x, y: lp.y };
    } else if (d.dimType === "vertical") {
      d1 = { x: lp.x, y: p1.y };
      d2 = { x: lp.x, y: p2.y };
    } else {
      const u = dist(p1, p2) > 0 ? normalize(sub(p2, p1)) : { x: 1, y: 0 };
      const n = perp(u);
      const off = dot(sub(lp, p1), n);
      d1 = add(p1, scale(n, off));
      d2 = add(p2, scale(n, off));
    }
    // Extension lines.
    for (const [p, q] of [
      [p1, d1],
      [p2, d2],
    ] as [Vec2, Vec2][]) {
      const len = dist(p, q);
      if (len <= st.extGap * k) continue;
      const e = scale(sub(q, p), 1 / len);
      g.lines.push([add(p, scale(e, st.extGap * k)), add(q, scale(e, st.extBeyond * k))]);
    }
    const value = dist(d1, d2);
    g.value = d.real ?? value;
    const str = label(d, d.slant ? withoutZeroFeet(length(g.value)) : length(value));
    const dir = value > 0 ? normalize(sub(d2, d1)) : { x: 1, y: 0 };
    const ang = level ? 0 : upright(angleOf(dir));
    const m = mid(d1, d2);
    const tw = textWidth(str, h);
    // Slashes need no room between the extension lines.
    const room = value >= 2.5 * st.arrowSize * k || (!!look && st.arrow === "tick");
    if (room) {
      arrow(d1, scale(dir, -1));
      arrow(d2, dir);
    } else {
      // Not enough room: arrows outside, pointing in.
      arrow(d1, dir);
      arrow(d2, scale(dir, -1));
      g.lines.push([add(d1, scale(dir, -2 * st.arrowSize * k)), d1], [d2, add(d2, scale(dir, 2 * st.arrowSize * k))]);
    }
    // How much of the line the text covers: its width, or for level text whatever the slope leaves of its box.
    const cover = level ? Math.min(Math.abs(dir.x) > 1e-9 ? tw / Math.abs(dir.x) : Infinity, Math.abs(dir.y) > 1e-9 ? h / Math.abs(dir.y) : Infinity) : tw;
    // Slashes take no room along the line; the standards' own rule is left as it was.
    const arrowRoom = look && st.arrow === "tick" ? 0 : 2 * st.arrowSize * k;
    if (st.textPlacement === "inline" && value > cover + 2 * st.textGap * k + arrowRoom) {
      const half = cover / 2 + st.textGap * k;
      // Text slid along the line takes its gap along, as long as it stays on the line.
      const slid = d.textShift && !look && Math.abs(dot(d.textShift, perp(dir))) < 1e-6 * k ? dot(d.textShift, dir) : 0;
      const c = Math.abs(slid) <= value / 2 - half ? add(m, scale(dir, slid)) : m;
      g.lines.push([d1, add(c, scale(dir, -half))], [add(c, scale(dir, half)), d2]);
      setText(g, d, m, ang, str, h);
    } else {
      g.lines.push([d1, d2]);
      // Beside the line: far enough off it that the text box clears it.
      const over = perp(fromAngle(level ? upright(angleOf(dir)) : ang));
      // At a slant it goes on the side away from what is measured.
      const up = d.slant && dot(over, sub(m, mid(p1, p2))) < 0 ? scale(over, -1) : over;
      const clear = level ? (Math.abs(up.x) * tw + Math.abs(up.y) * h) / 2 : h / 2;
      setText(g, d, add(m, scale(up, st.textGap * k + clear)), ang, str, h);
    }
    return g;
  }

  if (d.dimType === "angular") {
    const [a1, b1, a2, b2] = d.points;
    if (!a1 || !b1 || !a2 || !b2) return g;
    const X = lineLine(a1, sub(b1, a1), a2, sub(b2, a2))?.point;
    if (!X) return g;
    const r = Math.max(dist(X, lp), 1e-9);
    const tp = angleOf(sub(lp, X));
    const u1 = normalize(sub(b1, a1));
    const u2 = normalize(sub(b2, a2));
    // swapped: the sweep starts on line 2's ray and ends on line 1's.
    let best: { start: number; sweep: number; swapped: boolean } | null = null;
    for (const r1 of [u1, scale(u1, -1)])
      for (const r2 of [u2, scale(u2, -1)])
        for (const [ra, rb, swapped] of [
          [r1, r2, false],
          [r2, r1, true],
        ] as [Vec2, Vec2, boolean][]) {
          const s = normAngle(angleOf(ra));
          const sw = normAngle(angleOf(rb) - s);
          if (sw > 1e-9 && sw < Math.PI - 1e-9 && angleInSweep(tp, s, sw)) best = { start: s, sweep: sw, swapped };
        }
    if (!best) return g;
    g.value = best.sweep;
    g.arcs.push({ c: X, r, start: best.start, sweep: best.sweep });
    const e1 = add(X, fromAngle(best.start, r));
    const e2 = add(X, fromAngle(best.start + best.sweep, r));
    // Arrowheads point along the arc, outward from its middle (CCW tangent at the end, reversed at the start).
    arrow(e1, scale(perp(fromAngle(best.start)), -1));
    arrow(e2, perp(fromAngle(best.start + best.sweep)));
    // Extension lines from the nearer end of each line when the arc lies beyond it.
    for (const [a, b, e] of [
      [a1, b1, best.swapped ? e2 : e1],
      [a2, b2, best.swapped ? e1 : e2],
    ] as [Vec2, Vec2, Vec2][]) {
      const near = dist(a, e) < dist(b, e) ? a : b;
      const onSeg = dot(sub(e, a), sub(b, a)) >= 0 && dot(sub(e, b), sub(a, b)) >= 0;
      if (!onSeg && dist(near, e) > st.extGap * k) {
        const dir = normalize(sub(e, near));
        g.lines.push([add(near, scale(dir, st.extGap * k)), add(e, scale(dir, st.extBeyond * k))]);
      }
    }
    const midA = best.start + best.sweep / 2;
    const str = label(d, fmtAngle(best.sweep, st.anglePrecision));
    setText(g, d, add(X, fromAngle(midA, r + st.textGap * k + h / 2)), level ? 0 : upright(midA - Math.PI / 2), str, h);
    return g;
  }

  if (d.dimType === "radius" || d.dimType === "diameter") {
    const [c, q] = d.points;
    if (!c || !q) return g;
    const r = dist(c, q);
    g.value = d.dimType === "radius" ? r : 2 * r;
    const dir = dist(lp, c) > 1e-9 ? normalize(sub(lp, c)) : { x: 1, y: 0 };
    const edge = add(c, scale(dir, r));
    const outside = dist(lp, c) > r;
    if (d.dimType === "radius") {
      g.lines.push([c, outside ? lp : edge]);
      arrow(edge, outside ? scale(dir, -1) : dir);
    } else {
      const opp = add(c, scale(dir, -r));
      g.lines.push([opp, outside ? lp : edge]);
      arrow(edge, outside ? scale(dir, -1) : dir);
      arrow(opp, scale(dir, -1));
    }
    const str = label(d, length(g.value, d.dimType === "radius" ? "R" : "⌀"));
    const pos = outside ? add(lp, { x: (dir.x >= 0 ? 1 : -1) * (textWidth(str, h) / 2 + st.textGap * k), y: 0 }) : add(mid(c, edge), scale(perp(dir), st.textGap * k + h / 2));
    setText(g, d, pos, outside || level ? 0 : upright(angleOf(dir)), str, h);
    return g;
  }

  if (d.dimType === "centerMark") {
    const c = d.points[0];
    if (!c) return g;
    const s = st.centerMark * k;
    g.lines.push([add(c, { x: -s, y: 0 }), add(c, { x: s, y: 0 })], [add(c, { x: 0, y: -s }), add(c, { x: 0, y: s })]);
    return g;
  }
  return g;
}

/**
 * Put the dimension line on the other side of what it measures. The text offset
 * and the measured references stay, so the dimension does not have to be redrawn.
 */
export function flipDimension(d: DimensionEntity): DimensionEntity {
  if (d.solid) return { ...d, solid: { ...d.solid, side: ({ left: "right", right: "left", top: "bottom", bottom: "top" } as const)[d.solid.side] } };
  if (d.slant) return slideSlant(d, sub(scale(mid(d.points[0], d.points[1]), 2), mid(...d.slant)));
  const lp = d.linePoint;
  const [p1, p2] = d.points;
  if ((d.dimType === "horizontal" || d.dimType === "vertical") && p1 && p2) {
    if (d.dimType === "horizontal") {
      const midY = (p1.y + p2.y) / 2;
      return { ...d, linePoint: { x: lp.x, y: 2 * midY - lp.y } };
    }
    const midX = (p1.x + p2.x) / 2;
    return { ...d, linePoint: { x: 2 * midX - lp.x, y: lp.y } };
  }
  if (d.dimType === "aligned" && p1 && p2 && dist(p1, p2) > 0) {
    const n = perp(normalize(sub(p2, p1)));
    const off = dot(sub(lp, p1), n);
    return { ...d, linePoint: add(lp, scale(n, -2 * off)) };
  }
  if (d.dimType === "angular") {
    const [a1, b1, a2, b2] = d.points;
    if (a1 && b1 && a2 && b2) {
      const X = lineLine(a1, sub(b1, a1), a2, sub(b2, a2))?.point;
      if (X) return { ...d, linePoint: { x: 2 * X.x - lp.x, y: 2 * X.y - lp.y } };
    }
  }
  if ((d.dimType === "radius" || d.dimType === "diameter") && d.points[0]) {
    const c = d.points[0];
    return { ...d, linePoint: { x: 2 * c.x - lp.x, y: 2 * c.y - lp.y } };
  }
  return d;
}

/** Slides the line of a slanted dimension along its extension lines until it passes `to`. */
export function slideSlant(d: DimensionEntity, to: Vec2): DimensionEntity {
  if (!d.slant) return d;
  const foot = mid(d.points[0], d.points[1]);
  const out = sub(mid(...d.slant), foot);
  const size = dot(out, out);
  if (size < 1e-12) return d;
  const t = dot(sub(to, foot), out) / size;
  const slant = d.slant.map((p, i) => add(d.points[i], scale(sub(p, d.points[i]), t))) as [Vec2, Vec2];
  return { ...d, slant, linePoint: mid(...slant) };
}

/** Shift that puts the text at `dropped`, relative to the unshifted default. Absent when it lands on the default. */
export function textShiftFor(d: DimensionEntity, dropped: Vec2, k: number, st: DimStyle, units: UnitSystem): Vec2 | undefined {
  const base = dimGeometry({ ...d, textShift: undefined }, k, st, units).text?.pos;
  if (!base) return d.textShift;
  const shift = sub(dropped, base);
  return Math.hypot(shift.x, shift.y) < 1e-6 ? undefined : shift;
}

/**
 * Where the dimension line goes after its measured points move: it keeps its
 * offset from the measured points (perpendicular for linear dimensions, from the
 * centre for radial ones), so moving one end does not drag the line halfway.
 */
export function relocateLinePoint(d: DimensionEntity, newPts: Vec2[]): Vec2 {
  const [o1, o2] = d.points;
  const [n1, n2] = newPts;
  const lp = d.linePoint;
  if (!o1 || !n1) return lp;
  switch (d.dimType) {
    case "horizontal":
      if (!o2 || !n2) return lp;
      return { x: lp.x + ((n1.x - o1.x) + (n2.x - o2.x)) / 2, y: lp.y + (lp.y > (o1.y + o2.y) / 2 ? Math.max(n1.y, n2.y) - Math.max(o1.y, o2.y) : Math.min(n1.y, n2.y) - Math.min(o1.y, o2.y)) };
    case "vertical":
      if (!o2 || !n2) return lp;
      return { x: lp.x + (lp.x > (o1.x + o2.x) / 2 ? Math.max(n1.x, n2.x) - Math.max(o1.x, o2.x) : Math.min(n1.x, n2.x) - Math.min(o1.x, o2.x)), y: lp.y + ((n1.y - o1.y) + (n2.y - o2.y)) / 2 };
    case "aligned": {
      if (!o2 || !n2) return lp;
      if (dist(o1, o2) === 0 || dist(n1, n2) === 0) return lp;
      const on = perp(normalize(sub(o2, o1)));
      const off = dot(sub(lp, o1), on);
      const along = dot(sub(lp, o1), normalize(sub(o2, o1))) / dist(o1, o2);
      const nn = perp(normalize(sub(n2, n1)));
      return add(add(n1, scale(sub(n2, n1), along)), scale(nn, off));
    }
    case "angular": {
      // Keep the arc's radius and side relative to the corner.
      if (d.points.length < 4 || newPts.length < 4) return lp;
      const X0 = lineLine(d.points[0], sub(d.points[1], d.points[0]), d.points[2], sub(d.points[3], d.points[2]))?.point;
      const X1 = lineLine(newPts[0], sub(newPts[1], newPts[0]), newPts[2], sub(newPts[3], newPts[2]))?.point;
      return X0 && X1 ? add(lp, sub(X1, X0)) : lp;
    }
    default:
      // Radial and centre marks follow the centre.
      return add(lp, sub(n1, o1));
  }
}

/** Text box corners (for hit-testing and bounding boxes). */
export function textBox(t: DimText): Vec2[] {
  const w = textWidth(t.str, t.height) / 2;
  const n = textLines(t.str).length;
  const hh = ((n - 1) * LINE_HEIGHT * t.height + t.height) / 2;
  return [
    { x: -w, y: -hh },
    { x: w, y: -hh },
    { x: w, y: hh },
    { x: -w, y: hh },
  ].map((p) => add(t.pos, rotate(p, t.angle)));
}

/** Primitives for hit-testing / selection / bounds. */
export function geometryPrims(g: DimGeometry): Prim[] {
  const out: Prim[] = [];
  for (const [a, b] of g.lines) out.push({ t: "seg", a, b });
  for (const a of g.arcs) out.push({ t: "arc", c: a.c, r: a.r, start: a.start, sweep: a.sweep });
  for (const poly of g.arrows) {
    const n = g.filledArrows ? poly.length : poly.length - 1; // open arrowheads are chevrons, not closed
    for (let i = 0; i < n; i++) out.push({ t: "seg", a: poly[i], b: poly[(i + 1) % poly.length] });
  }
  if (g.text) {
    const box = textBox(g.text);
    box.forEach((p, i) => out.push({ t: "seg", a: p, b: box[(i + 1) % 4] }));
  }
  return out;
}
