// Fills as other CAD programs know them. A DXF hatch is one colour: solid, a fade between two colours, or
// families of parallel lines. Hatch patterns are exactly that. Materials are not, so each becomes a few
// hatches on top of each other that look like it: a solid ground, bands of light and shade, and thin lines or dots.
import { type HatchPattern, type LineFamily, patternById } from "../kernel/hatch";
import { type Material, paintOf, tint } from "../kernel/materials";
import { type Transform2D, apply, applyDir, invert } from "../kernel/transform";
import type { StyleRef } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";

/** One family of parallel lines in drawing coordinates. */
export interface DxfPatternLine {
  /** Degrees. */
  angle: number;
  base: Vec2;
  /** From one line to the next. */
  step: Vec2;
  dashes: number[];
}

export type DxfFill =
  | { t: "solid"; rings: Vec2[][]; color?: string }
  | { t: "fade"; rings: Vec2[][]; color: string; colors: [string, string]; angle: number }
  | { t: "lines"; rings: Vec2[][]; color?: string; name: string; /** 1: AutoCAD's own library has it, 2: it doesn't. */ known: 1 | 2; scale: number; lines: DxfPatternLine[]; /** hundredths of a mm */ weight: number };

/** Our patterns that are AutoCAD's own, under its names. */
const ACAD_NAME: Record<string, string> = { ansi31: "ANSI31", crosshatch: "ANSI37", steel: "ANSI32", brick: "BRICK", earth: "EARTH", insulation: "INSUL" };
/** AutoCAD's patterns that one of ours stands in for. */
const FROM_ACAD: Record<string, string> = { ANSI31: "ansi31", ANSI32: "steel", ANSI37: "crosshatch", INSUL: "insulation", "AR-CONC": "concrete", "AR-SAND": "sand", "AR-BRSTD": "brick", "AR-B816": "brick" };

/** Our pattern for a hatch of another program: by name, else the diagonal one. */
export const patternFromDxf = (name: string): string => FROM_ACAD[name.toUpperCase()] ?? patternById(name.toLowerCase())?.id ?? "ansi31";

const HATCH_WEIGHT = 13;
/** Dots are drawn 0.3 mm wide. */
const DOT_WEIGHT = 30;

/** A family given in the coordinates that `T` takes to the drawing. */
function placed(f: LineFamily, T: Transform2D): DxfPatternLine {
  const a = (f.angle * Math.PI) / 180;
  const along = { x: Math.cos(a), y: Math.sin(a) };
  const dir = applyDir(T, along);
  const stretch = Math.hypot(dir.x, dir.y);
  return {
    angle: (((Math.atan2(dir.y, dir.x) * 180) / Math.PI) % 360 + 360) % 360,
    base: apply(T, { x: f.origin[0], y: f.origin[1] }),
    step: applyDir(T, { x: along.x * f.shift - along.y * f.spacing, y: along.y * f.shift + along.x * f.spacing }),
    dashes: (f.dashes ?? []).map((d) => d * stretch),
  };
}

const onlyDots = (families: LineFamily[]) => families.every((f) => f.dashes?.every((d) => d <= 0));

function patternFill(p: HatchPattern, rings: Vec2[][], k: number, scale: number): DxfFill {
  const T = { a: k, b: 0, c: 0, d: k, e: 0, f: 0 };
  const name = ACAD_NAME[p.id];
  return { t: "lines", rings, name: name ?? p.id.toUpperCase(), known: name ? 1 : 2, scale, lines: p.families!.map((f) => placed(f, T)), weight: onlyDots(p.families!) ? DOT_WEIGHT : HATCH_WEIGHT };
}

/** The lines that stand in for a material's fibres, grain or grit, in tile mm, by how much lighter or darker they are. */
const f = (angle: number, x: number, y: number, shift: number, spacing: number, dashes?: number[]): LineFamily => ({ angle, origin: [x, y], shift, spacing, ...(dashes ? { dashes } : {}) });
const TEXTURE: Record<string, { shade: number; families: LineFamily[] }[]> = {
  rockwool: [
    { shade: -0.28, families: [f(-34, 0, 0, 7.3, 8, [9, -13]), f(-11, 3, 5, 9.1, 9, [11, -16]), f(16, 8, 2, 5.7, 9, [8, -14]), f(38, 1, 7, 8.9, 10, [10, -15])] },
    { shade: 0.3, families: [f(-22, 5, 1, 6.1, 10, [9, -15]), f(4, 2, 6, 10.3, 10, [10, -14]), f(27, 6, 3, 7.7, 11, [8, -13])] },
  ],
  "wood-light": [
    { shade: -0.2, families: [f(0, 0, 0, 137, 9.4, [420, -16, 150, -12]), f(0.6, 40, 4.1, 211, 13.7, [310, -24])] },
    { shade: -0.3, families: [f(0, 11, 2.3, 83, 7.9, [18, -74, 11, -52])] },
    { shade: 0.12, families: [f(0, 70, 6.7, 163, 17.3, [240, -60])] },
  ],
  "wood-dark": [
    { shade: -0.32, families: [f(0, 0, 0, 137, 8.6, [420, -16, 150, -12]), f(0.6, 40, 4.1, 211, 12.1, [310, -24])] },
    { shade: -0.45, families: [f(0, 11, 2.3, 83, 7.9, [18, -74, 11, -52])] },
    { shade: 0.14, families: [f(0, 70, 6.7, 163, 15.1, [240, -60])] },
  ],
  "brushed-metal": [
    { shade: 0.13, families: [f(0, 0, 0, 187, 2.9, [170, -140, 90, -110])] },
    { shade: -0.1, families: [f(0, 60, 1.4, 143, 3.7, [130, -170])] },
  ],
  sheathing: [
    { shade: -0.16, families: [f(37.5, 0, 0, 4.7, 11, [0, -13]), f(7.5, 3, 2, 5.9, 13, [0, -15])] },
    { shade: 0.3, families: [f(21, 5, 5, 6.3, 14, [0, -16])] },
  ],
  membrane: [
    { shade: 0.13, families: [f(0, 0, 2.5, 0, 5)] },
    { shade: -0.13, families: [f(90, 2.5, 0, 0, 5)] },
  ],
};

/** The part of a ring where `u` is between lo and hi. Parts that fall apart stay joined along the edge, which fills the same. */
function strip(ring: Vec2[], u: (p: Vec2) => number, lo: number, hi: number): Vec2[] {
  let out = ring;
  for (const [sign, at] of [[1, lo], [-1, hi]]) {
    const src = out;
    out = [];
    src.forEach((p, i) => {
      const q = src[(i + 1) % src.length];
      const [a, b] = [sign * (u(p) - at), sign * (u(q) - at)];
      if (a >= 0) out.push(p);
      if (a > 0 !== b > 0 && a !== 0 && b !== 0) out.push({ x: p.x + ((q.x - p.x) * a) / (a - b), y: p.y + ((q.y - p.y) * a) / (a - b) });
    });
  }
  return out.length >= 3 ? out : [];
}

/** More bands than this across one shape would be too fine to see. */
const MAX_BANDS = 600;

/** The soft light and dark bands of a material, one hatch per shade. */
function bandFills(m: Material, color: string, map: Transform2D, rings: Vec2[][]): DxfFill[] {
  const bands = m.shapes().filter((s) => s.width === undefined && s.pts.length === 4 && s.pts[0].y === 0 && s.pts[2].y === m.h).map((s) => ({ x: s.pts[0].x, shade: Math.round(s.shade * 80) / 80 }));
  const back = bands.length ? invert(map) : null;
  if (!back) return [];
  const u = (p: Vec2) => apply(back, p).x;
  let [lo, hi] = [Infinity, -Infinity];
  for (const r of rings) for (const p of r) [lo, hi] = [Math.min(lo, u(p)), Math.max(hi, u(p))];
  if (!(((hi - lo) / m.w) * bands.length <= MAX_BANDS)) return [];
  const byShade = new Map<number, Vec2[][]>();
  let open = { shade: 0, from: -Infinity };
  const close = (to: number) => {
    if (open.shade === 0 || to <= lo || open.from >= hi) return; // no shade: the ground itself
    const parts = rings.map((r) => strip(r, u, Math.max(lo, open.from), Math.min(hi, to))).filter((r) => r.length);
    if (parts.length) byShade.set(open.shade, [...(byShade.get(open.shade) ?? []), ...parts]);
  };
  for (let tile = Math.floor(lo / m.w); tile * m.w < hi; tile++)
    for (const b of bands) {
      if (open.shade === b.shade) continue;
      close(tile * m.w + b.x);
      open = { shade: b.shade, from: tile * m.w + b.x };
    }
  close(hi);
  return [...byShade].map(([shade, parts]) => ({ t: "solid", rings: parts, color: tint(color, shade) }));
}

/** The hatches that draw a shape's fill, bottom first. `k` is the layer's scale, `ink` the colour of its lines. */
export function dxfFills(style: StyleRef | undefined, rings: Vec2[][], k: number, ink: string): DxfFill[] {
  const p = patternById(style?.fill);
  if (!p || !rings.length) return [];
  const scale = k * (style?.fillScale && style.fillScale > 0 ? style.fillScale : 1);
  if (p.families) return [patternFill(p, rings, scale, scale)];
  if (!p.painted) return [{ t: "solid", rings, color: p.id === "solid" ? style?.fillColor : p.solid }];
  const painted = paintOf(style, rings, ink);
  if (!painted) return [];
  const { paint, color } = painted;
  if (paint.t === "fade") return [{ t: "fade", rings, color, colors: paint.colors, angle: style?.fillAngle ?? 0 }];
  const ground: DxfFill = { t: "solid", rings, color };
  const { a, b, c, d } = paint.map;
  // So fine across the shape that it would only be thousands of lines too close to tell apart.
  const xs = rings[0].map((p) => p.x);
  const ys = rings[0].map((p) => p.y);
  const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (Math.min(paint.material.w * Math.hypot(a, b), paint.material.h * Math.hypot(c, d)) < size / 80) return [ground];
  const lines = (TEXTURE[paint.material.id] ?? []).map((t): DxfFill => ({ t: "lines", rings, color: tint(color, t.shade), name: paint.material.id.toUpperCase(), known: 2, scale: 1, lines: t.families.map((x) => placed(x, paint.map)), weight: onlyDots(t.families) ? DOT_WEIGHT : 5 }));
  return [ground, ...bandFills(paint.material, color, paint.map, rings), ...lines];
}
