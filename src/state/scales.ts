// The usual drawing scales. Kept apart from the store, so that headless code can use them.

/** Common drawing scales: [label, model units per paper unit]. */
export const SCALE_PRESETS: [string, number][] = [
  ["1:1 (full size)", 1],
  [`3" = 1'-0"`, 4],
  [`1" = 1'-0"`, 12],
  [`1/2" = 1'-0"`, 24],
  [`1/4" = 1'-0"`, 48],
  [`1/8" = 1'-0"`, 96],
  [`1/16" = 1'-0"`, 192],
  ["1:2", 2],
  ["1:5", 5],
  ["1:10", 10],
  ["1:20", 20],
  ["1:50", 50],
  ["1:100", 100],
  ["1:200", 200],
];

export function scaleLabel(k: number): string {
  return SCALE_PRESETS.find(([, v]) => Math.abs(v - k) < 1e-9)?.[0] ?? `1:${+k.toFixed(4)}`;
}
