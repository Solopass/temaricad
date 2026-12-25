// Doors, windows and lights placed by words: x "middle", x "middle at 20 ft" or x "evenly". A model that knows where the
// middle of a door goes often gives that as its left edge, so the program works out the edge.
import { formatLength } from "../kernel/units";
import type { UnitSystem } from "../kernel/types";
import { fail } from "./common";

/** A place in words, once lengths.ts has read it. No `at`: the middle of the wall. */
export type Place = { middle: true; at?: number } | { evenly: true };
export interface Opening { x: number; y: number; width: number; height: number; name?: string }

const EVENLY = /^(spread |spaced )?even(ly)?( spread| spaced)?$/i;
const MIDDLE = /^(?:in the |the )?(?:middle|cent(?:er|re)(?:e?d)?)\b(?:\s+of the (?:wall|soffit))?\s*(?:at|is|:|=)?\s*(.*)$/i;

/** Reads "middle", "middle at 20 ft" or "evenly". Null for anything else, such as a plain size. */
export function readPlace(text: string, mm: (size: string) => number): Place | null {
  const t = text.trim();
  if (EVENLY.test(t)) return { evenly: true };
  const m = MIDDLE.exec(t);
  return m ? { middle: true, ...(m[1] ? { at: mm(m[1]) } : {}) } : null;
}

const isPlace = (v: unknown): v is Place => !!v && typeof v === "object" && ("middle" in v || "evenly" in v);
const isBox = (o: unknown): o is Record<string, unknown> => !!o && typeof o === "object" && !Array.isArray(o);

/** The openings with every place as the lower left corner in mm. `wall` is only asked for when there are words to work out. */
export function placeOpenings(raw: unknown, wall: () => { width: number; height: number }): { openings: unknown; placed: boolean } {
  if (!Array.isArray(raw) || !raw.some((o) => isBox(o) && (isPlace(o.x) || isPlace(o.y)))) return { openings: raw, placed: false };
  const { width, height } = wall();
  const called = (o: Record<string, unknown>, i: number) => (typeof o.name === "string" && o.name ? JSON.stringify(o.name) : `openings[${i}]`);
  const edge = (o: Record<string, unknown>, i: number, k: "x" | "y"): unknown => {
    const v = o[k];
    const [size, all] = k === "x" ? [o.width, width] : [o.height, height];
    if (!isPlace(v)) return v;
    if (typeof size !== "number") return fail(`${called(o, i)}: give its width and height.`);
    if ("evenly" in v) return k === "y" ? fail(`${called(o, i)}: "evenly" works for x only. Give y as a size or "middle".`) : v;
    const at = (v.at ?? all / 2) - size / 2;
    if (at < -1e-6 || at + size > all + 1e-6) fail(`${called(o, i)}: with its middle at ${v.at} mm it reaches past the ${k === "x" ? "end" : "top or bottom"} of the wall, which is ${Math.round(all)} mm ${k === "x" ? "wide" : "high"}. Write sizes in feet or inches with their unit, such as "middle at 20 ft".`);
    return at;
  };
  const boxes = raw.map((o, i) => (isBox(o) ? { ...o, x: edge(o, i, "x"), y: edge(o, i, "y") } : o));
  const loose = boxes.flatMap((o, i) => {
    if (!isBox(o) || !isPlace(o.x)) return [];
    if (typeof o.y !== "number" || typeof o.height !== "number") return fail(`${called(o, i)}: give y, width and height.`);
    return [i];
  });
  const box = (i: number) => boxes[i] as unknown as Opening;
  const besides = (a: Opening, b: Opening) => a.y < b.y + b.height - 1e-6 && b.y < a.y + a.height - 1e-6;
  while (loose.length) {
    // One row: all that stand beside each other, so windows upstairs are spread by themselves.
    const row = [loose.shift()!];
    for (let n = 0; n < row.length; n++) for (const j of [...loose]) if (besides(box(row[n]), box(j))) row.push(...loose.splice(loose.indexOf(j), 1));
    row.sort((a, b) => a - b);
    spread(row.map(box), boxes.filter((o): o is Opening & Record<string, unknown> => isBox(o) && typeof o.x === "number" && typeof o.y === "number" && typeof o.width === "number" && typeof o.height === "number" && row.some((i) => besides(box(i), o as unknown as Opening))), width);
  }
  return { openings: boxes, placed: true };
}

/** Gives a row its places: the same space between them and to the ends of the wall, or to what already stands there, such as a door. */
function spread(row: Opening[], fixed: Opening[], width: number) {
  let from = 0;
  const free: { from: number; to: number; count: number }[] = [];
  for (const f of [...fixed].sort((a, b) => a.x - b.x)) {
    if (f.x > from) free.push({ from, to: f.x, count: 0 });
    from = Math.max(from, f.x + f.width);
  }
  if (from < width) free.push({ from, to: width, count: 0 });
  const mean = row.reduce((n, o) => n + o.width, 0) / row.length;
  const space = (f: (typeof free)[number], count: number) => (f.to - f.from - count * mean) / (count + 1);
  // Each next one goes where the most space is left around it.
  for (let n = 0; n < row.length; n++) free.reduce((best, f) => (space(f, f.count + 1) > space(best, best.count + 1) + 1e-6 ? f : best), free[0] ?? fail("There is no room left on the wall for the openings that go \"evenly\".")).count++;
  let next = 0;
  for (const f of free) {
    const here = row.slice(next, (next += f.count));
    const gap = (f.to - f.from - here.reduce((n, o) => n + o.width, 0)) / (here.length + 1);
    if (gap < 0) fail(`The ${row.length} openings that go "evenly" don't fit beside each other on the wall. Make them narrower or fewer.`);
    let x = f.from;
    for (const o of here) {
      o.x = x + gap;
      x = o.x + o.width;
    }
  }
}

/** Says when a door, or a row of equal windows, stands a little beside the middle: often its left edge was put where its middle belongs. */
export function besideMiddle(raw: unknown, width: number, units: UnitSystem): string[] {
  if (!Array.isArray(raw)) return [];
  const rows = new Map<string, Opening[]>();
  for (const o of raw as Opening[]) {
    if (![o?.x, o?.y, o?.width, o?.height].every((v) => typeof v === "number")) return [];
    const key = [o.y, o.width, o.height].map(Math.round).join();
    rows.set(key, [...(rows.get(key) ?? []), o]);
  }
  return [...rows.values()].flatMap((row) => {
    const left = Math.min(...row.map((o) => o.x));
    const right = width - Math.max(...row.map((o) => o.x + o.width));
    const off = (left - right) / 2;
    if (Math.abs(off) < 10 || Math.abs(off) > row[0].width / 2 + 1) return [];
    // With the other openings all to one side, such as a door at the left end, nothing says that this one belongs in the middle.
    const rest = (raw as Opening[]).filter((o) => !row.includes(o));
    if (rest.length && Math.abs(Math.min(...rest.map((o) => o.x)) + Math.max(...rest.map((o) => o.x + o.width)) - width) / 2 > row[0].width / 2 + 1) return [];
    const names = row.map((o) => o.name || "an opening").join(" and ");
    const size = (v: number) => formatLength(v, units);
    return [`${names}: ${size(left)} to the left end of the wall and ${size(right)} to the right end, so ${size(Math.abs(off))} beside the middle. If ${row.length > 1 ? "they should be spread evenly, give x \"evenly\" for each" : "it should be in the middle, give x \"middle\""}.`];
  });
}
