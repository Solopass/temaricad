// The usual drawing scales. Kept apart from the store, so that headless code can use them.

/** Common drawing scales: [label, model units per paper unit]. */
export const SCALE_PRESETS: [string, number][] = [
  ["1:1 (full size)", 1],
  [`3" = 1'-0"`, 4],
  [`1 1/2" = 1'-0"`, 8],
  [`1" = 1'-0"`, 12],
  [`3/4" = 1'-0"`, 16],
  [`1/2" = 1'-0"`, 24],
  [`3/8" = 1'-0"`, 32],
  [`1/4" = 1'-0"`, 48],
  [`3/16" = 1'-0"`, 64],
  [`1/8" = 1'-0"`, 96],
  [`1/16" = 1'-0"`, 192],
  [`1" = 10'`, 120],
  [`1" = 20'`, 240],
  ["1:2", 2],
  ["1:5", 5],
  ["1:10", 10],
  ["1:20", 20],
  ["1:50", 50],
  ["1:100", 100],
  ["1:200", 200],
];

/** Scales that plans are printed at, for a PDF behind the drawing: feet and inches first. */
export const PRINT_SCALES: [string, number][] = [
  ["1:1 (full size)", 1],
  [`3" = 1'-0"`, 4],
  [`1 1/2" = 1'-0"`, 8],
  [`1" = 1'-0"`, 12],
  [`3/4" = 1'-0"`, 16],
  [`1/2" = 1'-0"`, 24],
  [`3/8" = 1'-0"`, 32],
  [`1/4" = 1'-0"`, 48],
  [`3/16" = 1'-0"`, 64],
  [`1/8" = 1'-0"`, 96],
  [`3/32" = 1'-0"`, 128],
  [`1/16" = 1'-0"`, 192],
  [`1/32" = 1'-0"`, 384],
  ...[10, 20, 30, 40, 50, 60, 100].map((ft): [string, number] => [`1" = ${ft}'`, ft * 12]),
  ...[2, 5, 10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500, 1000].map((k): [string, number] => [`1:${k}`, k]),
];

export function printScaleLabel(k: number): string {
  return PRINT_SCALES.find(([, v]) => Math.abs(v - k) < 1e-6 * v)?.[0] ?? `1:${+k.toFixed(k < 10 ? 3 : 1)}`;
}

export function scaleLabel(k: number): string {
  return SCALE_PRESETS.find(([, v]) => Math.abs(v - k) < 1e-9)?.[0] ?? `1:${+k.toFixed(4)}`;
}
