// Materials: fills that look like the real thing (rock wool, wood grain, brushed metal, ...), and
// smooth colour fades. A material is one small tile of vector shapes that repeats without a visible
// joint. Every output (screen, SVG, PDF) stores the tile once and repeats it, so files stay small.
//
// Tiles are measured in real mm, not paper mm: a wood board looks the same at every layer scale.
// Grain, brush marks and fibres run along the tile's x axis.
import { type Transform2D, apply, applyDir, multiply } from "./transform";
import type { StyleRef } from "./types";
import type { Vec2 } from "./vec";

export interface TileShape {
  pts: Vec2[];
  /** Lighter (up to 1, white) or darker (down to -1, black) than the material's colour. */
  shade: number;
  /** Line width in mm. Missing: a filled area. */
  width?: number;
}

export interface Material {
  id: string;
  label: string;
  /** Its colour when none is chosen. */
  color: string;
  /** Tile size, mm. */
  w: number;
  h: number;
  shapes(): readonly TileShape[];
}

/** Mix towards white (t > 0) or black (t < 0). `hex` is #rrggbb. */
export function tint(hex: string, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  const to = t > 0 ? 255 : 0;
  const k = Math.min(1, Math.abs(t));
  return `#${[16, 8, 0].map((s) => Math.round(((n >> s) & 255) * (1 - k) + to * k).toString(16).padStart(2, "0")).join("")}`;
}

/** The gray a colour prints as without colour. */
export function grayOf(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const y = Math.round(0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255));
  return `#${y.toString(16).padStart(2, "0").repeat(3)}`;
}

/** Halfway between two colours: what a fade becomes where fades can't be drawn. */
export function mixed(a: string, b: string): string {
  const [p, q] = [parseInt(a.slice(1), 16), parseInt(b.slice(1), 16)];
  return `#${[16, 8, 0].map((s) => Math.round((((p >> s) & 255) + ((q >> s) & 255)) / 2).toString(16).padStart(2, "0")).join("")}`;
}

/** The same numbers on every run, so a drawing always looks the same. */
function randomFrom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Repeat shapes that stick out on the far side, so the tile's edges meet. */
function wrapped(shapes: TileShape[], w: number, h: number): TileShape[] {
  return shapes.flatMap((s) => {
    const pad = (s.width ?? 0) / 2;
    const xs = s.pts.map((p) => p.x);
    const ys = s.pts.map((p) => p.y);
    const shifts = (lo: number, hi: number, size: number) => [0, ...(lo - pad < 0 ? [size] : []), ...(hi + pad > size ? [-size] : [])];
    const dys = shifts(Math.min(...ys), Math.max(...ys), h);
    return shifts(Math.min(...xs), Math.max(...xs), w).flatMap((dx) => dys.map((dy) => (dx || dy ? { ...s, pts: s.pts.map((p) => ({ x: p.x + dx, y: p.y + dy })) } : s)));
  });
}

const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

/** Soft light and dark bands across the tile: a sum of waves that fits the tile, cut into strips. */
function bands(w: number, h: number, count: number, waves: [times: number, size: number, at: number][]): TileShape[] {
  const step = w / count;
  // Each strip runs on under the next one, so no gap can show between them.
  return Array.from({ length: count }, (_, i) => ({
    pts: box(i * step, 0, Math.min(w, (i + 2) * step), h),
    shade: waves.reduce((s, [n, a, at]) => s + a * Math.cos(2 * Math.PI * ((n * (i + 0.5)) / count + at)), 0),
  }));
}

function wool(w: number, h: number): TileShape[] {
  const r = randomFrom(7);
  const out: TileShape[] = [];
  for (let i = 0; i < 170; i++) {
    const [x, y, a, b] = [r() * w, r() * h, 4 + r() * 12, 2 + r() * 4];
    out.push({ pts: Array.from({ length: 9 }, (_, k) => ({ x: x + a * (0.7 + 0.3 * r()) * Math.cos((k * 2 * Math.PI) / 9), y: y + b * (0.7 + 0.3 * r()) * Math.sin((k * 2 * Math.PI) / 9) })), shade: (r() - 0.55) * 0.22 });
  }
  for (let i = 0; i < 900; i++) {
    const [x, y, l, turn, bend] = [r() * w, r() * h, 5 + r() * 14, (r() - 0.5) * 1.5, (r() - 0.5) * 5];
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const shade = r() < 0.55 ? -0.12 - r() * 0.28 : 0.12 + r() * 0.3;
    out.push({ pts: [0, 0.35, 0.7, 1].map((t) => ({ x: x + c * l * t - s * bend * 4 * t * (1 - t), y: y + s * l * t + c * bend * 4 * t * (1 - t) })), shade, width: 0.5 + r() * 0.7 });
  }
  return out;
}

function grain(w: number, h: number, seed: number, depth: number): TileShape[] {
  const r = randomFrom(seed);
  // Neighbouring lines bend alike, so they never cross.
  const bend = (x: number, y: number) => y + 5 * Math.sin(2 * Math.PI * (x / w + y / h)) + 2.2 * Math.sin(2 * Math.PI * ((2 * x) / w + (2 * y) / h + 0.3));
  const wave = (y: number, x0 = 0, x1 = w, k = 24): Vec2[] => Array.from({ length: k + 1 }, (_, i) => x0 + ((x1 - x0) * i) / k).map((x) => ({ x, y: bend(x, y) }));
  const out: TileShape[] = [];
  const n = 11;
  for (let i = 0; i < n; i++) {
    const [y, t] = [(i * h) / n, (h / n) * (0.5 + r() * 0.6)];
    out.push({ pts: [...wave(y), ...wave(y + t).reverse()], shade: (r() - 0.5) * 0.3 * depth });
  }
  for (let y = 0; y < h - 1; y += 2.2 + r() * 5) out.push({ pts: wave(y), shade: (-0.1 - r() * 0.3) * depth, width: 0.35 + r() * 0.8 });
  for (let i = 0; i < 130; i++) {
    const [x, y, l] = [r() * w, r() * h, 6 + r() * 26];
    out.push({ pts: wave(y, x, x + l, 2), shade: (-0.18 - r() * 0.25) * depth, width: 0.3 + r() * 0.3 });
  }
  return out;
}

function brushed(w: number, h: number): TileShape[] {
  const r = randomFrom(21);
  const out = bands(w, h, 60, [[1, 0.12, 0.1], [2, 0.07, 0.35], [3, 0.035, 0.8]]);
  for (let i = 0; i < 170; i++) {
    const [x, y, l] = [r() * w, r() * h, w * (0.15 + r() * 0.6)];
    out.push({ pts: [{ x, y }, { x: x + l, y }], shade: (r() - 0.45) * 0.3, width: 0.25 + r() * 0.45 });
  }
  return out;
}

function speckle(w: number, h: number, seed: number, count: number, size: number, strength: number): TileShape[] {
  const r = randomFrom(seed);
  return Array.from({ length: count }, () => {
    const [x, y, a] = [r() * w, r() * h, size * (0.5 + r())];
    return { pts: Array.from({ length: 5 }, (_, k) => ({ x: x + a * Math.cos(k * 1.2566 + 0.4), y: y + a * 0.8 * Math.sin(k * 1.2566 + 0.4) })), shade: (r() < 0.6 ? -1 : 1) * strength * (0.4 + 0.6 * r()) };
  });
}

function weave(w: number, h: number): TileShape[] {
  const out = bands(w, h, 24, [[1, 0.03, 0], [2, 0.03, 0.2]]);
  for (let i = 0; i < 12; i++) {
    out.push({ pts: [{ x: 0, y: ((i + 0.5) * h) / 12 }, { x: w, y: ((i + 0.5) * h) / 12 }], shade: 0.13, width: 0.6 });
    out.push({ pts: [{ x: ((i + 0.5) * w) / 12, y: 0 }, { x: ((i + 0.5) * w) / 12, y: h }], shade: -0.13, width: 0.6 });
  }
  return out;
}

function material(id: string, label: string, color: string, w: number, h: number, build: (w: number, h: number) => TileShape[]): Material {
  let made: TileShape[] | undefined;
  return { id, label, color, w, h, shapes: () => (made ??= wrapped(build(w, h), w, h)) };
}

export const MATERIALS: readonly Material[] = [
  material("rockwool", "Rock Wool", "#a2916a", 240, 160, wool),
  material("wood-light", "Light Wood", "#d2ae7c", 600, 160, (w, h) => grain(w, h, 3, 0.8)),
  material("wood-dark", "Dark Wood", "#6d5347", 600, 160, (w, h) => grain(w, h, 11, 1.15)),
  material("brushed-metal", "Brushed Metal", "#aeb2b5", 500, 120, brushed),
  material("painted-metal", "Painted Metal", "#7f9a8c", 900, 300, (w, h) => bands(w, h, 60, [[1, 0.1, 0.1], [2, 0.05, 0.4]])),
  material("sheathing", "Sheathing", "#d9cf9f", 150, 150, (w, h) => speckle(w, h, 5, 260, 1.1, 0.2)),
  material("membrane", "Membrane", "#3f6fa8", 60, 60, weave),
];
export const MATERIAL_IDS = MATERIALS.map((m) => m.id);
export const materialById = (id: unknown): Material | null => MATERIALS.find((m) => m.id === id) ?? null;

/** The fill id of a smooth change from one colour to another. */
export const FADE = "fade";

/** How to paint an area beyond one flat colour. */
export type Paint =
  /** `map` takes tile mm to drawing coordinates. */
  | { t: "tile"; material: Material; color: string; map: Transform2D }
  | { t: "fade"; from: Vec2; to: Vec2; colors: [string, string] };

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A material or fade fill of a shape. Null when the style has neither. `ink` is the colour of the shape's lines. */
export function paintOf(style: StyleRef | undefined, rings: Vec2[][], ink: string): { color: string; paint: Paint } | null {
  const first = rings[0]?.[0];
  if (!style?.fill || !first) return null;
  const turn = ((style.fillAngle ?? 0) * Math.PI) / 180;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  if (style.fill === FADE) {
    const colors: [string, string] = [style.fillColor ?? (HEX.test(ink) ? ink : "#808080"), style.fillTo ?? "#ffffff"];
    let [lo, hi] = [Infinity, -Infinity];
    for (const r of rings)
      for (const p of r) {
        const t = p.x * c + p.y * s;
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
    // The fade runs through the first corner's height; only the direction across it matters.
    const off = -first.x * s + first.y * c;
    const at = (t: number): Vec2 => ({ x: t * c - off * s, y: t * s + off * c });
    return { color: mixed(...colors), paint: { t: "fade", from: at(lo), to: at(hi), colors } };
  }
  const m = materialById(style.fill);
  if (!m) return null;
  const color = style.fillColor ?? m.color;
  const k = style.fillScale ?? 1;
  const f = style.fillMap;
  // Without a map of its own the tile starts at the shape's first corner, so it moves with the shape.
  const map: Transform2D = f ? { a: f[0] * k, b: f[1] * k, c: f[2] * k, d: f[3] * k, e: f[4], f: f[5] } : { a: c * k, b: s * k, c: -s * k, d: c * k, e: first.x, f: first.y };
  return { color, paint: { t: "tile", material: m, color, map } };
}

/** The paint after everything it lies on went through T (a similarity, for fades). */
export const movePaint = (p: Paint, T: Transform2D): Paint => (p.t === "tile" ? { ...p, map: multiply(T, p.map) } : { ...p, from: apply(T, p.from), to: apply(T, p.to) });

/** A shape's style after the shape went through T: wood grain and fades turn along with it. */
export function moveFill(style: StyleRef, T: Transform2D): StyleRef {
  if (style.fill !== FADE && !materialById(style.fill)) return style;
  if (style.fillMap) {
    const [a, b, c, d, e, f] = style.fillMap;
    const m = multiply(T, { a, b, c, d, e, f });
    return { ...style, fillMap: [m.a, m.b, m.c, m.d, m.e, m.f] };
  }
  const old = ((style.fillAngle ?? 0) * Math.PI) / 180;
  const v = applyDir(T, { x: Math.cos(old), y: Math.sin(old) });
  const angle = Math.round(((Math.atan2(v.y, v.x) * 180) / Math.PI) * 1e6) / 1e6;
  if (Math.abs(angle - (style.fillAngle ?? 0)) < 1e-6) return style;
  const { fillAngle: _, ...rest } = style;
  return angle ? { ...rest, fillAngle: angle } : rest;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** What is wrong with the colour, direction and placement of a fill, by field. Fields not given are fine. */
const FILL_CHECKS: Record<"fillColor" | "fillTo" | "fillAngle" | "fillMap", { ok(v: unknown): boolean; want: string }> = {
  fillColor: { ok: (v) => typeof v === "string" && HEX.test(v), want: "#rrggbb" },
  fillTo: { ok: (v) => typeof v === "string" && HEX.test(v), want: "#rrggbb" },
  fillAngle: { ok: num, want: "a number of degrees" },
  fillMap: { ok: (v) => Array.isArray(v) && v.length === 6 && v.every(num) && Math.abs(v[0] * v[3] - v[1] * v[2]) > 1e-12, want: "six numbers [a, b, c, d, e, f] that don't flatten the pattern" },
};
export const FILL_FIELDS = Object.keys(FILL_CHECKS) as (keyof typeof FILL_CHECKS)[];
/** Everything in a style that belongs to the fill. */
export const FILL_KEYS = ["fill", "fillScale", ...FILL_FIELDS] as const;

/** The first wrong fill field with what it should be, or null. */
export function fillProblem(style: Record<string, unknown>): { key: string; want: string } | null {
  const key = FILL_FIELDS.find((k) => style[k] !== undefined && !FILL_CHECKS[k].ok(style[k]));
  return key ? { key, want: FILL_CHECKS[key].want } : null;
}

/** Drop fill fields of a style read from a file when they are damaged. */
export function cleanFill(style: Record<string, unknown>): void {
  for (const k of FILL_FIELDS) if (style[k] !== undefined && !FILL_CHECKS[k].ok(style[k])) delete style[k];
}
