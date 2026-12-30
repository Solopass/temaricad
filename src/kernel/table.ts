// Tables and spec blocks: where the words and lines go. Long cells wrap to their column.
import { LINE_HEIGHT, type TextAlign, textWidth, wrapText } from "./textMetrics";
import type { TableSpec } from "./types";
import type { Vec2 } from "./vec";

export const TABLE_LINES = ["none", "rows", "grid"] as const;
export const MAX_ROWS = 500;
export const MAX_COLUMNS = 40;

const fail = (message: string): never => {
  throw new Error(message);
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const TABLE_FIELDS = ["rows", "height", "widths", "align", "lines", "title", "header", "gap"];

/** Checks a table from outside. Throws with what is wrong. Rows get the same number of cells. */
export function readTable(raw: unknown): TableSpec {
  if (!isObj(raw)) return fail("A table must be {rows, ...}.");
  if (!Array.isArray(raw.rows) || !raw.rows.length || raw.rows.length > MAX_ROWS) return fail(`"rows" must be a list of 1 to ${MAX_ROWS} rows.`);
  const rows = raw.rows.map((r, i) => {
    if (!Array.isArray(r) || r.length > MAX_COLUMNS) return fail(`rows[${i}] must be a list of at most ${MAX_COLUMNS} cells.`);
    return r.map((c, j) => (typeof c === "string" || (typeof c === "number" && Number.isFinite(c)) ? String(c) : c === null ? "" : fail(`rows[${i}][${j}] must be text.`)));
  });
  const n = Math.max(...rows.map((r) => r.length));
  if (!n || rows.every((r) => r.every((c) => !c.trim()))) return fail('"rows" must hold some words.');
  const num = (v: unknown, k: string, zero = false) => (typeof v === "number" && Number.isFinite(v) && (v > 0 || (zero && v === 0)) && v <= 5000 ? v : fail(`"${k}" must be a number ${zero ? "of zero or more" : "greater than zero"} (paper mm).`));
  const list = <T>(k: string, f: (v: unknown) => T): T[] | undefined => {
    const v = raw[k];
    if (v === undefined) return undefined;
    return Array.isArray(v) && v.length <= MAX_COLUMNS ? v.slice(0, n).map(f) : fail(`"${k}" must be a list with one entry for each column.`);
  };
  const widths = list("widths", (v) => (v === null || v === undefined ? 0 : num(v, "widths", true)));
  const align = list("align", (v) => (v === "left" || v === "center" || v === "right" ? v : fail('"align" must hold left, center or right for each column.')));
  if (raw.lines !== undefined && !TABLE_LINES.includes(raw.lines as "none")) return fail(`"lines" must be ${TABLE_LINES.join(", ")}.`);
  if (raw.title !== undefined && typeof raw.title !== "string") return fail('"title" must be text.');
  if (raw.header !== undefined && typeof raw.header !== "boolean") return fail('"header" must be true or false.');
  return {
    rows: rows.map((r) => [...r, ...Array<string>(n - r.length).fill("")]),
    height: raw.height === undefined ? 3 : num(raw.height, "height"),
    lines: (raw.lines as TableSpec["lines"] | undefined) ?? "none",
    ...(widths?.some((w) => w > 0) ? { widths } : {}),
    ...(align ? { align } : {}),
    ...(typeof raw.title === "string" && raw.title.trim() ? { title: raw.title } : {}),
    ...(raw.header === true ? { header: true as const } : {}),
    ...(typeof raw.panels === "string" && raw.panels ? { panels: raw.panels } : {}),
    ...(raw.sheets === true ? { sheets: true as const } : {}),
    ...(raw.openings === "door" || raw.openings === "door-types" || raw.openings === "door-rooms" || raw.openings === "window" ? { openings: raw.openings } : {}),
    ...(raw.rooms === true ? { rooms: true as const } : {}),
    ...(raw.gap === undefined ? {} : { gap: num(raw.gap, "gap", true) }),
  };
}

export interface TablePicture {
  /** Baseline anchors, from the top left corner; y goes up, so rows have a negative y. */
  texts: { at: Vec2; text: string; align: TextAlign; bold: boolean; height: number }[];
  lines: [Vec2, Vec2][];
  width: number;
  height: number;
  /** Width each column got. */
  widths: number[];
}

/** Paper mm. */
export function layoutTable(t: TableSpec): TablePicture {
  const h = t.height;
  const open = t.lines === "none";
  const grid = t.lines === "grid";
  /** Space beside the words, and above and below them. */
  const side = open ? 0 : 0.6 * h;
  const pad = open ? 0 : 0.5 * h;
  const gap = t.gap ?? (open ? 0.25 * h : 0);
  const isHead = (r: number) => !!t.header && r === 0;
  const n = t.rows[0].length;
  const natural = (c: number) => Math.max(...t.rows.map((row, r) => textWidth(row[c], h, isHead(r)))) + 2 * side + (open && c < n - 1 ? 2 * h : 0);
  const widths = t.rows[0].map((_, c) => t.widths?.[c] || natural(c));
  const left = widths.map((_, c) => widths.slice(0, c).reduce((a, b) => a + b, 0));
  const width = widths.reduce((a, b) => a + b, 0);
  const texts: TablePicture["texts"] = [];
  const lines: TablePicture["lines"] = [];
  let y = 0;
  const across = (at: number) => lines.push([{ x: 0, y: at }, { x: width, y: at }]);
  const tall = (rows: number, size: number) => 0.72 * size + (rows - 1) * LINE_HEIGHT * size;
  if (t.title) {
    const size = 1.25 * h;
    const words = wrapText(t.title, size, Math.max(width - 2 * side, 0), true);
    if (grid) across(0);
    texts.push({ at: { x: grid ? width / 2 : side, y: y - pad - 0.72 * size }, text: words.join("\n"), align: grid ? "center" : "left", bold: true, height: size });
    y -= tall(words.length, size) + 2 * pad + (open ? h : 0);
  }
  const top = y;
  if (!open) across(y);
  t.rows.forEach((row, r) => {
    const cells = row.map((c, i) => (c.trim() ? wrapText(c, h, Math.max(widths[i] - 2 * side - (open && i < n - 1 ? 0.5 * h : 0), h), isHead(r)) : []));
    const most = Math.max(1, ...cells.map((c) => c.length));
    cells.forEach((words, i) => {
      if (!words.length) return;
      const align = t.align?.[i] ?? "left";
      const x = align === "left" ? left[i] + side : align === "right" ? left[i] + widths[i] - side : left[i] + widths[i] / 2;
      texts.push({ at: { x, y: y - pad - 0.72 * h }, text: words.join("\n"), align, bold: isHead(r), height: h });
    });
    y -= tall(most, h) + 2 * pad + (open ? (LINE_HEIGHT - 0.72) * h : 0) + gap;
    if (!open || isHead(r)) across(open ? y + gap / 2 + 0.2 * h : y);
  });
  if (open) y += (LINE_HEIGHT - 0.72) * h + gap;
  if (grid) {
    for (const x of [0, width]) lines.push([{ x, y: 0 }, { x, y }]);
    for (const x of left.slice(1)) lines.push([{ x, y: top }, { x, y }]);
  }
  return { texts, lines, width, height: -y, widths };
}
