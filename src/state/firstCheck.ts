// Arrange ▸ First Check of a PDF and `tcad firstcheck`: what to know about a sheet set before anyone counts, orders or cuts,
// and what to ask whoever gave the job.
//
// A short list that is right is worth more than a long one, so every check leaves out what it can't be sure of. That
// nothing was found doesn't mean that nothing is there.
import { detailCopies } from "../kernel/detailCopies";
import { type Box, boxOf, outlinesOn, textBox } from "../kernel/colorFaces";
import { SheetProblem, lengthText, readPanels, unreadable } from "../kernel/readPanels";
import { depthIn } from "../kernel/panelShape";
import { ringArea } from "../kernel/regionOps";
import { type SheetDim, type SheetUnits, type Stretch, SAME_SLOPE, joinTexts, lengthIn, readDims, slopeOf, spin, stretches, turnedPage, unitsOf } from "../kernel/sheetDims";
import { POINT_MM, type SheetText } from "../kernel/sheetPage";
import type { Vec2 } from "../kernel/vec";
import { type CutPage, colorKey, pageScale } from "./cutList";

export const openFirstCheck = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "firstCheck.open" }));

export interface Place {
  page: number;
  /** In points of the page, y up. */
  box: Box;
}
export type FindingKind = "scan" | "no-text" | "asked" | "scale" | "same-number" | "color-key" | "size-differs" | "missing-sheets" | "same-area" | "old-layout" | "drawn-twice" | "match-line" | "holes" | "verify";
export interface Finding {
  /** Numbers of panels that are drawn a second time on their own (kernel/detailCopies): the same ones, or others? */
  once?: string[];
  /** From 1, as it is marked on the page. */
  no: number;
  kind: FindingKind;
  /** What was found. */
  text: string;
  /** What to ask whoever gave the job. Missing where there is only something to know or to look at. */
  ask?: string;
  places: Place[];
  /**
   * The panels that the answer could change: all, those on some pages, those that lie in its places, those between the ends of
   * a size across or up the page, or those of a color whose samples are its places. Missing: all of them for a question, none for the rest.
   */
  holds?: "all" | "none" | "places" | "wide" | "high" | "color" | { pages: number[] };
}
export interface CheckedPage {
  page: number;
  /** Its number in the title block, such as E-1. */
  sheet: string | null;
  /** 1 to so many: written on it, and true. Null when it can't be told. */
  named: number[];
  scale: number | null;
  /** Written sizes on it. */
  sizes: number;
}
export interface FirstCheck {
  units: SheetUnits;
  pages: CheckedPage[];
  findings: Finding[];
}

/** Worth asking on every job, as no sheet says it. */
export const USUAL_QUESTIONS = [
  "Are the sizes on the sheets finished sizes, or do I add something for folded edges? If so, how much on each side?",
  "Should I add extra panels for waste, or give only what the drawing shows?",
  "Do panels of the same size get the same number, and do the numbers start again for each color?",
];
export const CHECK_WARNING = "This finds only what a program can be sure of. No finding does not mean that the sheets are right.";

const wide = (b: Box) => b.maxX - b.minX;
const high = (b: Box) => b.maxY - b.minY;
const mid = (b: Box): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const around = (bs: Box[]): Box => boxOf(bs.flatMap((b) => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }]));
const holds = (b: Box, p: Vec2, by = 0) => p.x > b.minX - by && p.x < b.maxX + by && p.y > b.minY - by && p.y < b.maxY + by;
const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
const listed = (all: string[]) => (all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`);
const uniq = <T,>(all: T[]) => [...new Set(all)];

/** Numbers of sheets and of panels look alike: letters, then digits. */
const MARK = /^[A-Z]{1,3}-?\d+(?:\.\d+)*[A-Z]?$/;
/** Lines are rounded a little on paper. Closer than this, in mm, is the same size. */
const SAME_SIZE = 3.2;

interface Outline {
  box: Box;
  /** Mm. */
  w: number;
  h: number;
  /** Level and square. The boxes of slanted ones overlap where they themselves don't. */
  rect: boolean;
}
interface Known {
  p: CutPage;
  name: string;
  sheet: string | null;
  texts: SheetText[];
  /** The same with the words of a line together. */
  lines: SheetText[];
  /** Mm of the building for a point of paper, when the scale is sure. */
  K: number | null;
  scale: ReturnType<typeof pageScale> | null;
  outlines: Outline[];
  /** Round bubbles that point to a detail: its number above the number of its sheet. */
  pointers: { sheet: string; box: Box }[];
}

/** Words that stand one after the other on a line, as some programs write each by itself. */
function wordsTogether(texts: SheetText[]): SheetText[] {
  const along = (t: SheetText) => t.c.x * Math.cos(t.angle) + t.c.y * Math.sin(t.angle);
  const across = (t: SheetText) => t.c.y * Math.cos(t.angle) - t.c.x * Math.sin(t.angle);
  const out: SheetText[] = [];
  for (const t of [...texts].sort((a, b) => a.angle - b.angle || along(a) - along(b))) {
    const q = out.find((q) => Math.abs(q.angle - t.angle) < 0.01 && Math.abs(q.h / t.h - 1) < 0.1 && Math.abs(across(q) - across(t)) < 0.2 * t.h && Math.abs(along(t) - t.w / 2 - along(q) - q.w / 2) < 0.9 * t.h);
    if (!q) {
      out.push({ ...t });
      continue;
    }
    const w = along(t) + t.w / 2 - (along(q) - q.w / 2);
    const by = (w - q.w) / 2;
    Object.assign(q, { text: `${q.text} ${t.text}`, w, c: { x: q.c.x + Math.cos(q.angle) * by, y: q.c.y + Math.sin(q.angle) * by } });
  }
  return out;
}

/** The largest text like E-1 in the lower right of the page. */
function sheetName(p: CutPage, texts: SheetText[]): string | null {
  const { width, height } = p.sheet;
  const fit = texts.filter((t) => MARK.test(t.text) && t.c.x > 0.85 * width && t.c.y < 0.3 * height).sort((a, b) => b.h - a.h);
  return fit[0] && fit[0].h > 12 ? fit[0].text : null;
}

/** Bubbles with a line across: the detail above it, the sheet it is on below. */
function pointersOn(p: CutPage, texts: SheetText[]): Known["pointers"] {
  const rounds: Box[] = p.sheet.dots.filter((d) => d.r > 6 && d.stroke !== null).map((d) => ({ minX: d.c.x - d.r, maxX: d.c.x + d.r, minY: d.c.y - d.r, maxY: d.c.y + d.r }));
  for (const s of p.sheet.shapes) {
    if (!s.closed || s.pts.length < 12) continue;
    const b = boxOf(s.pts);
    const [c, r] = [mid(b), wide(b) / 2];
    if (r > 6 && r < 60 && Math.abs(high(b) / wide(b) - 1) < 0.03 && s.pts.every((q) => Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - r) < 0.08 * r)) rounds.push(b);
  }
  const level = texts.filter((t) => Math.abs(Math.sin(t.angle)) < 0.02);
  const out: Known["pointers"] = [];
  for (const t of level) {
    if (!MARK.test(t.text)) continue;
    const b = rounds.find((q) => holds(q, t.c) && t.c.y < mid(q).y && t.w < 1.1 * wide(q));
    if (b && level.some((q) => q !== t && q.text.length < 5 && holds(b, q.c) && q.c.y > mid(b).y)) out.push({ sheet: t.text, box: b });
  }
  return out;
}

const isDark = (color: string | null | undefined) => {
  const c = color && /^#(..)(..)(..)/.exec(color);
  return !!c && Math.max(...c.slice(1).map((v) => parseInt(v, 16))) <= 80;
};
/** Closed dark outlines as large as a panel. Gray ones are what the architect drew behind. */
function outlinesOf(p: CutPage, K: number): Outline[] {
  return outlinesOn(p.sheet, { least: 50 / K, most: 6500 / K }).flatMap(({ box, line, pts }) => {
    if (pts.length < 4 || !isDark(line)) return [];
    const [w, h] = [wide(box) * K, high(box) * K];
    return Math.max(w, h) < 200 ? [] : [{ box, w, h, rect: Math.abs(ringArea(pts)) > 0.97 * wide(box) * high(box) }];
  });
}

function know(pages: CutPage[]): { all: Known[]; units: SheetUnits } {
  const texts = pages.map((p) => joinTexts(p.sheet.texts));
  const units = unitsOf(texts.flat());
  const all = pages.map((p, i): Known => {
    const sheet = sheetName(p, texts[i]);
    const scale = unreadable(p.sheet) || texts[i].length < 5 ? null : pageScale(p, texts[i], units);
    const K = scale?.told ? scale.scale! * POINT_MM : null;
    return { p, name: sheet ?? `page ${p.page}`, sheet, texts: texts[i], lines: wordsTogether(texts[i]), K, scale, outlines: K ? outlinesOf(p, K) : [], pointers: pointersOn(p, texts[i]) };
  });
  // Two pages with one name would be taken for each other.
  for (const k of all) if (all.some((q) => q !== k && q.name === k.name)) k.name = `${k.sheet} (page ${k.p.page})`;
  return { all, units };
}

type Say = (f: Omit<Finding, "no">) => void;
/** Stands for the page itself, not for a place on it. */
const whole = (k: Known): Place => ({ page: k.p.page, box: { minX: 0, minY: 0, maxX: k.p.sheet.width, maxY: k.p.sheet.height } });
const at = (k: Known, ...bs: Box[]): Place[] => bs.map((box) => ({ page: k.p.page, box }));

// ---- The checks ----

function pagesWithoutWords(all: Known[], say: Say) {
  for (const k of all) {
    const { sheet } = k.p;
    if (sheet.pictured > 0.4 && sheet.shapes.length < 200) say({ kind: "scan", places: [whole(k)], text: `Page ${k.p.page} is a scan or a photo. Nothing on it can be measured or counted.`, ask: `Page ${k.p.page} is a scan. Do you have the PDF that came straight from the drawing program?` });
    else if (k.texts.length < 5 && sheet.shapes.length > 200) say({ kind: "no-text", places: [whole(k)], text: `Page ${k.p.page} has no text that a program can read; its letters are drawn as lines. Nothing on it was checked, so look at it yourself.` });
  }
}

const ratio = (v: number) => `1:${+v.toFixed(1)}`;
function scales(all: Known[], units: SheetUnits, say: Say) {
  const sure = all.filter((k) => k.K);
  const off = sure.flatMap((k) => {
    const { named, scale } = k.scale!;
    if (!named.length) return [];
    const close = named.reduce((a, b) => (Math.abs(b / scale! - 1) < Math.abs(a / scale! - 1) ? b : a));
    return Math.abs(close / scale! - 1) > 0.006 ? [{ k, by: close / scale! - 1, close }] : [];
  });
  const percent = (v: number) => `${(100 * Math.abs(v)).toFixed(1).replace(/\.0$/, "")}%`;
  if (off.length) {
    const by = off.map((o) => o.by).sort((a, b) => Math.abs(a) - Math.abs(b));
    const span = percent(by[0]) === percent(by.at(-1)!) ? percent(by[0]) : `${percent(by[0])} to ${percent(by.at(-1)!)}`;
    const names = off.length === all.length && all.length > 1 ? "All sheets are" : `${listed(off.map((o) => o.k.name))} ${off.length > 1 ? "are" : "is"}`;
    if (by.every((v) => v < 0) || by.every((v) => v > 0)) say({ kind: "scale", places: off.map((o) => whole(o.k)), text: `${names} printed ${span} ${by[0] < 0 ? "smaller" : "larger"} than the scale on ${off.length > 1 ? "them" : "it"} says. Anything measured with a ruler at that scale comes out wrong. The true scale, from the written sizes: ${uniq(off.map((o) => ratio(o.k.scale!.scale!))).join(" and ")}.` });
    else for (const o of off) say({ kind: "scale", places: [whole(o.k)], text: `${o.k.name} is printed ${percent(o.by)} ${o.by < 0 ? "smaller" : "larger"} than its scale says. The true scale, from the written sizes, is ${ratio(o.k.scale!.scale!)}.` });
  }
  // Sheets that name one scale but have several.
  const groups: Known[][] = [];
  for (const k of [...sure].sort((a, b) => a.K! - b.K!)) {
    const last = groups.at(-1);
    if (last && k.K! / last[0].K! < 1.0025) last.push(k);
    else groups.push([k]);
  }
  const near = groups.filter((g) => groups.some((q) => q !== g && Math.abs(q[0].K! / g[0].K! - 1) < 0.03));
  if (near.length > 1) {
    for (const g of near) g.sort((a, b) => a.p.page - b.p.page);
    near.sort((a, b) => a[0].p.page - b[0].p.page);
    const long = units === "in" ? 192 * 25.4 : 5000;
    const most = Math.max(...near.map((g) => g[0].K!)) / Math.min(...near.map((g) => g[0].K!)) - 1;
    const step = units === "in" ? 25.4 / 8 : 1;
    say({ kind: "scale", places: near.flat().map(whole), text: `The sheets do not all have the same true scale: ${near.map((g) => `${listed(g.map((k) => k.name))} ${ratio(g[0].K! / POINT_MM)}`).join("; ")}. Measured with the wrong one, a length of ${lengthText(long, units)} is off by ${lengthText(Math.max(step, Math.round((long * most) / step) * step), units)}.` });
  }
  for (const k of all) {
    if (!k.scale || k.K) continue;
    const count = k.texts.filter((t) => lengthIn(t.text, units) !== null).length;
    if (count >= 3 && k.scale.scale === undefined) say({ kind: "scale", holds: { pages: [k.p.page] }, places: [whole(k)], text: `The true scale of ${k.name} could not be told: too few of its written sizes could be read.`, ask: `What is the scale of sheet ${k.name}? One size that is certainly right on it is enough.` });
    else if (count >= 3) say({ kind: "scale", holds: { pages: [k.p.page] }, places: [whole(k)], text: `${k.name} says ${ratio(k.scale.scale!)}, but too few written sizes could be read to check it. Measure one known size first.` });
  }
}

/** What was asked for: sizes, pairs of sizes, and numbers. */
export function readAsk(asked: string, units: SheetUnits): { pairs: [number, number][]; sizes: number[]; marks: string[] } {
  const text = asked.replace(/[“”″]|''/g, '"').replace(/[‘’′]/g, "'").replace(/⁄/g, "/");
  const num = units === "in" ? String.raw`(?:(?:\d+\s*'\s*-?\s*)?(?:\d+[\s-]+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)(?!\d|\s*')|\d+\s*')` : String.raw`\d+(?:[.,]\d+)?`;
  const unit = units === "in" ? String.raw`\s*(?:"|in(?:ch(?:es)?)?\b\.?)?` : String.raw`\s*(?:mm\b)?`;
  const mm = (s: string) => (units === "in" ? lengthIn(/'\s*$/.test(s) ? s : `${s.trim()}"`, "in") : lengthIn(s.trim(), "mm"));
  const pairs: [number, number][] = [];
  const rest = text.replace(new RegExp(String.raw`(?<![\w./-])(${num})${unit}\s*(?:x|×|by)\s*(${num})${unit}`, "gi"), (_, a: string, b: string) => {
    const [v, w] = [mm(a), mm(b)];
    if (v && w) pairs.push([Math.max(v, w), Math.min(v, w)]);
    return " ";
  });
  // Alone, only what has a mark is surely a size.
  const alone = units === "in" ? new RegExp(String.raw`(?<![\w./-])(${num})\s*(?:"|in(?:ch(?:es)?)?\b)`, "gi") : /(?<![\w./-])(\d+(?:[.,]\d+)?)\s*mm\b/gi;
  const sizes = [...rest.matchAll(alone)].flatMap((m) => mm(m[1]) ?? []);
  const marks = uniq([...text.matchAll(/(?<![\w/-])([A-Za-z]{1,3}-\d+(?:\.\d+)*[A-Za-z]?)(?![\w/])/g)].map((m) => m[1].toUpperCase()));
  return { pairs, sizes, marks };
}

/** How many letters differ. */
function apart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) row = row.reduce<number[]>((out, up, j) => [...out, j ? Math.min(up + 1, out[j - 1] + 1, row[j - 1] + Number(a[i - 1] !== b[j - 1])) : i], []);
  return row[b.length];
}

/** What of the instructions is a rule of the job and not something to find on the sheets. */
export interface JobSaid {
  /** Folded edges, full sheets, the cutter, mm. */
  sizes?: number[];
  /** Numbers whose second drawing is known to be the same panel. */
  once?: string[];
  /** What our own panel numbers begin with. */
  prefix?: string;
}
function whatWasAsked(asked: string, all: Known[], units: SheetUnits, part: boolean, say: Say, rules: JobSaid) {
  const want = readAsk(asked, units);
  // Rules of the job are in the instructions too. Nobody would look for the size of a full sheet on an elevation.
  const rule = (v: number) => !!rules.sizes?.some((r) => Math.abs(r - v) < 0.5);
  want.pairs = want.pairs.filter((p) => !p.every(rule));
  want.sizes = want.sizes.filter((v) => !rule(v));
  if (rules.prefix) want.marks = want.marks.filter((m) => !(m.startsWith(rules.prefix!.toUpperCase()) && /^\d+[A-Z]?$/.test(m.slice(rules.prefix!.length))));
  const text = (mm: number) => lengthText(mm, units);
  const words = uniq(all.flatMap((k) => [...k.texts.flatMap((t) => t.text.toUpperCase().match(/[A-Z]{1,3}-\d+(?:\.\d+)*[A-Z]?/g) ?? []), ...(k.sheet ? [k.sheet.toUpperCase()] : [])]));
  // A page that can't be read may have it.
  const blind = all.filter((k) => !k.scale).map((k) => k.p.page);
  const but = part ? ` that were checked (page ${listed(all.map((k) => String(k.p.page)))})` : blind.length ? ` (page ${listed(blind.map(String))} could not be read)` : "";
  for (const m of want.marks) {
    if (words.includes(m)) continue;
    const close = words.map((w) => ({ w, d: apart(m, w) })).filter(({ d }) => d <= 1).sort((a, b) => a.d - b.d).slice(0, 3).map(({ w }) => w);
    say({ kind: "asked", places: [], text: `${m} is in the instructions but on none of the sheets${but}.${close.length ? ` Close to it: ${listed(close)}.` : ""}`, ask: `You mention ${m}, but I can't find it on the sheets I have. ${close.length ? `Do you mean ${close.length > 1 ? `one of ${listed(close)}` : close[0]}, or is a sheet missing?` : "Is a sheet missing, or is this for another job?"}` });
  }
  const said = all.flatMap((k) => k.texts.flatMap((t) => lengthIn(t.text, units) ?? []));
  const written = (v: number) => said.some((s) => Math.abs(s - v) < 0.5);
  const drawn = all.filter((k) => k.K);
  const boxes = drawn.flatMap((k) => [...k.outlines, ...(k.p.sheet.pictures ?? []).map((q) => boxOf(q)).map((box) => ({ box, w: wide(box) * k.K!, h: high(box) * k.K! }))].map((o) => ({ k, o, long: Math.max(o.w, o.h), short: Math.min(o.w, o.h) })));
  const step = units === "in" ? 25.4 / 8 : 1;
  if (drawn.length) for (const [long, short] of want.pairs) {
    if (boxes.some((b) => Math.abs(b.long - long) < SAME_SIZE && Math.abs(b.short - short) < SAME_SIZE)) continue;
    // The same length with another height, and the other way around.
    const near = boxes.filter((b) => (Math.abs(b.long - long) < SAME_SIZE && Math.abs(b.short / short - 1) < 0.1) || (Math.abs(b.short - short) < SAME_SIZE && Math.abs(b.long / long - 1) < 0.1));
    const kinds: (typeof near)[] = [];
    for (const b of near) {
      const mine = kinds.find(([q]) => Math.abs(q.long - b.long) < SAME_SIZE && Math.abs(q.short - b.short) < SAME_SIZE);
      if (mine) mine.push(b);
      else kinds.push([b]);
    }
    const middle = (v: number[]) => text(Math.round(v.sort((a, b) => a - b)[v.length >> 1] / step) * step);
    // The same place drawn as an outline and as a picture is one.
    const count = (bs: typeof near) => bs.filter((b, i) => !bs.slice(0, i).some((q) => q.k === b.k && Math.hypot(mid(q.o.box).x - mid(b.o.box).x, mid(q.o.box).y - mid(b.o.box).y) < 1)).length;
    const top = kinds.map((bs) => ({ key: `${middle(bs.map((b) => b.long))} x ${middle(bs.map((b) => b.short))}`, bs, c: count(bs), off: Math.abs(bs[0].long / long - 1) + Math.abs(bs[0].short / short - 1) })).sort((a, b) => a.off - b.off).filter((t, _, all) => t.off <= Math.max(0.03, 2 * all[0].off)).slice(0, 3);
    const size = `${text(long)} x ${text(short)}`;
    const about = top.map((t) => `${t.key} (${t.c} on ${listed(uniq(t.bs.map((b) => b.k.name)))})`);
    say({ kind: "asked", places: top.flatMap((t) => at(t.bs[0].k, t.bs[0].o.box)), text: `No panel of ${size} is drawn on the sheets${but}.${about.length ? ` The closest ones: ${about.join("; ")}.` : ""}`, ask: `You mention panels of ${size}, but I find none of that size. ${top.length ? `The closest I find: ${top.map((t) => t.key).join(", ")}. Which size is right?` : "Is a sheet missing, or is this for another job?"}` });
  }
  if (said.length > 9) for (const v of uniq(want.sizes)) {
    // Smaller ones are holes and thicknesses.
    if (v < 25 || written(v) || boxes.some((b) => Math.abs(b.o.w - v) < SAME_SIZE || Math.abs(b.o.h - v) < SAME_SIZE)) continue;
    say({ kind: "asked", places: [], text: `${text(v)} is in the instructions, but it is not written on any sheet${but}, and nothing is drawn that long.`, ask: `You mention ${text(v)}, but I can't find that size on the sheets. Where is it?` });
  }
}

const CODE = /(?<![\w-])([A-Z])-?(\d{1,2})(?![\w-]|\/\d|\s*["'])/g;
const codesIn = (s: string) => [...s.toUpperCase().matchAll(CODE)].map((m) => `${m[1]}${m[2]}`);
function colorNames(all: Known[], say: Say) {
  const key = all.flatMap((k) => {
    // A key names each color once. The same label beside several boxes is a note on a wall.
    const own = colorKey(k.p);
    return own.filter((c) => c.name && own.filter((q) => q.name === c.name).length === 1).map((c) => ({ k, name: c.name!.replace(/"/g, "").replace(/\s+/g, " ").trim(), rgb: c.rgb, box: c.sample!.box }));
  });
  if (key.length < 2) return;
  const once = key.filter((c, i) => !key.slice(0, i).some((q) => q.name === c.name));
  const seen = new Set<string>();
  for (const c of once) {
    const same = once.filter((q) => q.k === c.k && q.rgb.every((v, i) => Math.abs(v - c.rgb[i]) <= 2));
    if (same.length < 2 || seen.has(same[0].name)) continue;
    seen.add(same[0].name);
    const names = same.map((q) => `"${q.name}"`);
    say({ kind: "color-key", holds: "color", places: same.flatMap((q) => at(q.k, q.box)), text: `The color key shows ${listed(names)} in the same color. On the walls only the notes tell them apart.`, ask: `The color key shows ${listed(names)} in the same color. Which walls get which?` });
  }
  const keyed = new Set(once.flatMap((c) => codesIn(c.name)));
  const coded = once.filter((c) => codesIn(c.name).length).length;
  if (coded < 2 || coded < 0.6 * once.length) return;
  const kinds = new Set([...keyed].map((c) => c[0]));
  const used = new Map<string, { k: Known; t: SheetText }[]>();
  for (const k of all) for (const t of k.lines) {
    if (k.pointers.some((q) => holds(q.box, t.c))) continue;
    for (const c of codesIn(t.text)) if (kinds.has(c[0]) && !keyed.has(c) && c !== k.sheet?.replace("-", "")) (used.get(c) ?? used.set(c, []).get(c)!).push({ k, t });
  }
  for (const [c, where] of [...used].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
    // Alone in a circle or as a grid line it is something else: the color's own word stands with it, or it comes again.
    if (!where.some(({ t }) => t.text.replace(/[^A-Za-z]/g, "").length > 2)) continue;
    const on = listed(uniq(where.map(({ k }) => k.name)));
    say({ kind: "color-key", holds: { pages: uniq(where.map(({ k }) => k.p.page)) }, places: where.slice(0, 12).flatMap(({ k, t }) => at(k, textBox(t))), text: `${c} is used on ${on}, but the color key does not name it.`, ask: `${c} is used on ${on}, but it isn't in the color key. What type and color is it?` });
  }
}

const span = (d: SheetDim) => d.b - d.a;
/** No more slopes than this are looked at on one page: words turned every which way are no dimensions. */
const MOST_SLOPES = 8;
/** The page as it is, and turned once for every slope that sizes are written along. */
function ways(k: Known, units: SheetUnits): { angle: number; page: CutPage["sheet"]; texts: SheetText[] }[] {
  const slopes: { angle: number; at: SheetText[] }[] = [];
  for (const t of k.texts) {
    const angle = slopeOf(t.angle);
    if (Math.abs(angle) < 4 * SAME_SLOPE || lengthIn(t.text, units) === null) continue;
    const known = slopes.find((s) => Math.abs(s.angle - angle) < SAME_SLOPE);
    if (known) known.at.push(t);
    else slopes.push({ angle, at: [t] });
  }
  // A dimension line is seldom longer than this from its text, in points.
  const reach = 600;
  return [
    { angle: 0, page: k.p.sheet, texts: k.texts },
    ...slopes.sort((a, b) => b.at.length - a.at.length).slice(0, MOST_SLOPES).map(({ angle, at }) => ({ angle, ...turnedPage(k.p.sheet, k.texts, angle, (p) => at.some((t) => Math.abs(p.x - t.c.x) < reach && Math.abs(p.y - t.c.y) < reach)) })),
  ];
}
/** Written sizes that are clearly another length than the line they stand on, and that nothing else near them fits. */
function writtenAgainstDrawn(all: Known[], units: SheetUnits, say: Say) {
  const step = units === "in" ? 25.4 / 8 : 1;
  for (const k of all) {
    if (!k.K) continue;
    const { K } = k;
    for (const { angle, page, texts } of ways(k, units)) {
      const { dims } = readDims(page, texts, k.scale!.scale, units);
      let lines: Stretch[] | null = null;
      const found = dims.filter((d) => {
        const drawn = span(d) * K;
        const by = Math.abs(drawn - d.value);
        // More than a tenth off it is mostly the wrong pair of ends.
        if (!d.inside || by < Math.max(units === "in" ? 0.75 * 25.4 : 20, 0.75 * K, 0.01 * d.value) || by > 0.1 * d.value) return false;
        const here = d.up ? { x: d.at, y: (d.a + d.b) / 2 } : { x: (d.a + d.b) / 2, y: d.at };
        const t = texts.find((q) => q.text === d.text && Math.hypot(q.c.x - here.x, q.c.y - here.y) < 1.5 * q.h);
        // It says itself that it isn't exact.
        if (!t || /[±~+]|V\.?I\.?F|N\.?T\.?S/i.test(t.text)) return false;
        if (Math.abs((d.up ? t.c.y : t.c.x) - (d.a + d.b) / 2) > 0.05 * span(d)) return false;
        const box = textBox(t);
        // Words over words: one of them was read with the other's line.
        if (texts.some((q) => { const b = textBox(q); return q !== t && b.minX < box.maxX && b.maxX > box.minX && b.minY < box.maxY && b.maxY > box.minY; })) return false;
        if (dims.some((q) => q !== d && q.up === d.up && Math.abs(q.at - d.at) < 1 && Math.abs(span(q) * K - q.value) < 0.5 * by && q.a < d.b - 1 && q.b > d.a + 1)) return false;
        // Two lines across, one on each side of the text, that are as far apart as it says.
        lines ??= stretches(page, (s) => isDark(s.stroke));
        const [lo, hi]: number[][] = [[], []];
        const [c, along] = d.up ? [t.c.x, t.c.y] : [t.c.y, t.c.x];
        for (const l of lines) if (l.up !== d.up && l.b - l.a > 3 && l.a < c + 1.5 * t.h && l.b > c - 1.5 * t.h && Math.abs(l.at - along) * K < 0.75 * d.value) (l.at < along ? lo : hi).push(l.at);
        return !lo.some((a) => hi.some((b) => Math.abs((b - a) * K - d.value) < 0.3 * by && Math.abs((a + b) / 2 - along) < 0.1 * span(d)));
      });
      // Where many are off, it is the reading that is.
      if (found.length > Math.max(6, 0.1 * dims.length)) continue;
      for (const d of found) {
        const drawn = lengthText(Math.round((span(d) * K) / step) * step, units);
        const pad = 8;
        const box = d.up ? { minX: d.at - pad, maxX: d.at + pad, minY: d.a, maxY: d.b } : { minX: d.a, maxX: d.b, minY: d.at - pad, maxY: d.at + pad };
        // Along a slope it is neither a width nor a height as the sheet lies.
        const way = angle ? "along the slope" : d.up ? "high" : "wide";
        const place = angle ? around([[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]].map(([x, y]) => { const q = spin({ x, y }, angle); return { minX: q.x, maxX: q.x, minY: q.y, maxY: q.y }; })) : box;
        say({ kind: "size-differs", holds: d.up ? "high" : "wide", places: at(k, place), text: `${k.name}: ${lengthText(d.value, units)} is written, but it is drawn about ${drawn} ${way}.`, ask: `On ${k.name} a size says ${lengthText(d.value, units)}, but it is drawn about ${drawn} ${way}. Which one is right?` });
      }
    }
  }
}

/** Closer than this to an edge a hole breaks out: the least that Trespa allows, 20 mm, less a little for the lines on paper. */
const LEAST_EDGE = 18;

type Panels = ReturnType<typeof readPanels>;
/** The panels of the sheets that number them, read one by one. Empty for sheets that only name a few of theirs. */
function numberedPanels(k: Known): Panels[] {
  if (!k.K) return [];
  // Different numbers of one kind, on outlines.
  const kinds = new Map<string, Set<string>>();
  for (const t of k.texts) {
    if (!/^[A-Z]{1,3}-\d+[A-Z]?$/.test(t.text) || t.text === k.sheet || k.pointers.some((q) => holds(q.box, t.c)) || !k.outlines.some((o) => holds(o.box, t.c))) continue;
    const kind = /^[A-Z]+-/.exec(t.text)![0];
    (kinds.get(kind) ?? kinds.set(kind, new Set()).get(kind)!).add(t.text);
  }
  return [...kinds].flatMap(([numbers, marks]) => {
    if (marks.size < 3) return [];
    let read: Panels;
    try {
      read = readPanels(k.p.sheet, { scale: k.scale!.scale!, named: k.scale!.named, numbers });
    } catch (e) {
      if (e instanceof SheetProblem) return [];
      throw e;
    }
    // A few of one kind can be anything, such as types of windows. When most outlines have one, they are the panels.
    return marks.size >= 10 || read.panels.filter((p) => p.mark).length > 0.6 * read.panels.length ? [read] : [];
  });
}

function onPanels(all: Known[], units: SheetUnits, say: Say, had: Omit<Finding, "no">[], rules: JobSaid) {
  const sheets = all.map((k) => ({ k, read: numberedPanels(k) }));
  // ---- Panels drawn again on their own, on the same sheet or another one ----
  const drawn = sheets.flatMap(({ k, read }) => read.flatMap(({ panels }) => panels.map((p) => ({ k, p, mark: p.mark ?? "", page: k.p.page, box: boxOf(p.ring) }))));
  const copies = new Map([...detailCopies(drawn)].map(([i, of]) => [drawn[i].p, { copy: drawn[i], of: drawn[of] }]));
  const asked = [...copies.values()].filter(({ copy }) => !rules.once?.includes(copy.mark));
  if (asked.length) {
    const marks = uniq(asked.map(({ copy }) => copy.mark)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const names = uniq(asked.flatMap(({ copy, of }) => [of.k.name, copy.k.name]));
    const one = marks.length === 1;
    const places = asked.flatMap(({ copy, of }) => [of, copy].flatMap(({ k, box: b }) => at(k, { minX: b.minX / k.K!, minY: b.minY / k.K!, maxX: b.maxX / k.K!, maxY: b.maxY / k.K! })));
    const words = `${listed(names)}: ${one ? "panel" : "panels"} ${listed(marks)} ${one ? "is" : "are"} drawn a second time on ${one ? "its" : "their"} own, apart from the wall, as details are`;
    say({ kind: "drawn-twice", holds: "places", once: marks, places, text: `${words}.`, ask: `${words}. ${one ? "Is it the same panel, so that it is needed once" : "Are they the same panels, so that each is needed once"}? Or ${one ? "another one with that number" : "others with those numbers"}?` });
  }
  for (const { k, read } of sheets) {
    const boxes = (ps: Panels["panels"]) => at(k, ...ps.map((p) => { const b = boxOf(p.ring); return { minX: b.minX / k.K!, minY: b.minY / k.K!, maxX: b.maxX / k.K!, maxY: b.maxY / k.K! }; }));
    for (const { panels, kinds, doubts } of read) {
      const by = new Map<string, Panels["panels"]>();
      for (const p of panels) if (p.mark && !copies.has(p)) (by.get(p.mark) ?? by.set(p.mark, []).get(p.mark)!).push(p);
      /** Where other panels with the number are all right, how many are meant. */
      const names = (ps: Panels["panels"]) => {
        const m = uniq(ps.map((p) => p.mark!)).map((mark) => { const [k, of] = [ps.filter((p) => p.mark === mark).length, by.get(mark)!.length]; return k < of ? `${mark} (${k} of ${of})` : mark; });
        return m.length > 12 ? `${m.slice(0, 12).join(", ")} and ${m.length - 12} more` : listed(m);
      };
      for (const [mark, ps] of by) {
        const sizes: Panels["panels"] = [];
        for (const p of ps) if (!sizes.some((q) => Math.abs(q.width - p.width) < 20 && Math.abs(q.height - p.height) < 20)) sizes.push(p);
        if (sizes.length < 2) continue;
        const words = listed(sizes.map((p) => `${lengthText(p.width, units)} x ${lengthText(p.height, units)}`));
        say({ kind: "same-number", holds: "places", places: boxes(ps), text: `${k.name}: ${mark} is on ${n(ps.length, "panel")} of different sizes: ${words}.`, ask: `On ${k.name} the number ${mark} is on panels of different sizes: ${words}. Which one is ${mark}, and what is the other one's number?` });
      }

      // A written width or height between the very edges of a panel that is another one. Here the ends are sure, so far off counts too.
      for (const { sizes: d, panel } of doubts) {
        if (!d?.whole) continue;
        const p = panels[panel!];
        const by = Math.abs(d.written - d.drawn);
        if (!p.mark || by < (units === "in" ? 0.75 * 25.4 : 20) || by > 0.5 * d.written) continue;
        const [place] = boxes([p]);
        const [way, size, drawn] = [d.up ? "high" : "wide", lengthText(d.written, units), lengthText(d.drawn, units)];
        if (had.some((f) => f.kind === "size-differs" && f.places.some((q) => q.page === place.page && (d.up ? Math.abs(q.box.minY - place.box.minY) < 2 && Math.abs(q.box.maxY - place.box.maxY) < 2 : Math.abs(q.box.minX - place.box.minX) < 2 && Math.abs(q.box.maxX - place.box.maxX) < 2)))) continue;
        say({ kind: "size-differs", holds: d.up ? "high" : "wide", places: [place], text: `${k.name}: ${p.mark} is written ${size} ${way}, but drawn ${drawn} ${way}.`, ask: `On ${k.name} panel ${p.mark} is written ${size} ${way}, but drawn ${drawn} ${way}. Which one is right?` });
      }

      // Holes, where the sheet tells the fixed ones from the others and most panels have one.
      const drilled = panels.filter((p) => p.mark && p.holes.length);
      const fixed = (p: Panels["panels"][number]) => p.holes.filter((h) => kinds[h.kind].fixed).length;
      /** A second drawing says nothing where the panel it repeats is named already. */
      const first = (ps: Panels["panels"]) => ps.filter((p) => !copies.has(p) || !ps.includes(copies.get(p)!.of.p));
      const without = first(drilled.filter((p) => p.holes.length > 1 && !fixed(p)));
      if (without.length && without.length < 0.35 * drilled.length) say({ kind: "holes", holds: "places", places: boxes(without), text: `${k.name}: ${names(without)} ${without.length === 1 ? "has holes but no fixed one" : `(${n(without.length, "panel")}) have holes but no fixed one`}. Every panel needs one that holds it in place.`, ask: `On ${k.name} ${names(without)} ${without.length === 1 ? "has" : "have"} no fixed hole, and the other panels do. Which hole is the fixed one?` });
      const near = drilled.filter((p) => first(drilled).includes(p)).map((p) => ({ p, d: Math.min(...p.holes.map((h) => depthIn([p.ring], h.at))) })).filter(({ d }) => d < LEAST_EDGE);
      if (near.length) say({ kind: "holes", holds: "places", places: boxes(near.map(({ p }) => p)), text: `${k.name}: ${near.length === 1 ? `a hole on ${near[0].p.mark} is` : `holes on ${names(near.map(({ p }) => p))} are`} too near the edge, ${lengthText(Math.max(0, Math.round((Math.min(...near.map(({ d }) => d)) / 25.4) * 16) / 16) * 25.4, units)} to the middle of the hole${near.length === 1 ? "" : " at the nearest"}. Trespa asks for ${units === "in" ? '13/16"' : "20 mm"} at least.`, ask: `On ${k.name} ${near.length === 1 ? `a hole on ${near[0].p.mark} is` : `holes on ${names(near.map(({ p }) => p))} are`} almost at the edge. Where should ${near.length === 1 ? "it" : "they"} be?` });
    }
  }
}

function missingSheets(all: Known[], say: Say) {
  const have = new Set(all.flatMap((k) => (k.sheet ? [k.sheet.replace("-", "")] : [])));
  // Without names it can't be told which sheets are here.
  if (!have.size || all.some((k) => !k.sheet && k.scale)) return;
  const dash = all.some((k) => k.sheet?.includes("-"));
  const want = new Map<string, Place>();
  for (const k of all) for (const q of k.pointers) if (!have.has(q.sheet.replace("-", "")) && !want.has(q.sheet) && (!dash || q.sheet.includes("-"))) want.set(q.sheet, { page: k.p.page, box: q.box });
  // One can be a slip or something else in a circle.
  if (want.size < 2) return;
  const kinds = new Map<string, string[]>();
  for (const w of [...want.keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    const kind = /^[A-Z]+/.exec(w)![0];
    kinds.set(kind, [...(kinds.get(kind) ?? []), w]);
  }
  const names = listed([...kinds.values()].map((ws) => (ws.length > 3 ? `${ws[0]} to ${ws.at(-1)}` : ws.join(", "))));
  const blind = all.filter((k) => !k.scale).map((k) => k.p.page);
  say({ kind: "missing-sheets", places: [...want.values()], text: `The sheets point to details on other sheets: ${names}. They are not in this PDF${blind.length ? `, unless one is page ${listed(blind.map(String))}, which could not be read` : ""}. Such details show edges, folds and joints.`, ask: `The sheets point to details on sheets I don't have: ${names}. Can you send them?` });
}

/** The same part of a wall on two sheets: outlines of many different sizes that lie the same way to each other. */
function sameArea(all: Known[], say: Say) {
  const out: { a: Known; b: Known; box: Box; other: Box; count: number }[] = [];
  const known = all.filter((k) => k.K);
  known.forEach((a, i) => known.slice(i + 1).forEach((b) => {
    const cell = 25;
    const key = (o: Outline, dw = 0, dh = 0) => `${Math.round(o.w / 6) + dw},${Math.round(o.h / 6) + dh}`;
    const grid = new Map<string, Outline[]>();
    for (const o of b.outlines) (grid.get(key(o)) ?? grid.set(key(o), []).get(key(o))!).push(o);
    const votes = new Map<string, Set<string>>();
    const place = (o: Outline, K: number) => ({ x: o.box.minX * K, y: o.box.minY * K });
    const alike = (o: Outline) => [-1, 0, 1].flatMap((dw) => [-1, 0, 1].flatMap((dh) => grid.get(key(o, dw, dh)) ?? [])).filter((q) => Math.abs(q.w - o.w) < SAME_SIZE && Math.abs(q.h - o.h) < SAME_SIZE);
    for (const o of a.outlines) {
      const same = alike(o);
      // Boards by the hundred fit everywhere.
      if (!same.length || same.length > 60) continue;
      const p = place(o, a.K!);
      for (const q of same) {
        const r = place(q, b.K!);
        const v = `${Math.round((r.x - p.x) / cell)},${Math.round((r.y - p.y) / cell)}`;
        (votes.get(v) ?? votes.set(v, new Set()).get(v)!).add(`${Math.round(o.w / 13)},${Math.round(o.h / 13)}`);
      }
    }
    for (const [v] of [...votes].filter(([, s]) => s.size >= 4).sort((p, q) => q[1].size - p[1].size).slice(0, 6)) {
      const [dx, dy] = v.split(",").map((s) => Number(s) * cell);
      const hit = a.outlines.flatMap((o) => {
        const p = place(o, a.K!);
        const q = alike(o).find((q) => { const r = place(q, b.K!); return Math.abs(r.x - p.x - dx) < 1.2 * cell && Math.abs(r.y - p.y - dy) < 1.2 * cell; });
        return q ? [{ o, q }] : [];
      });
      const sizes = uniq(hit.map(({ o }) => `${Math.round(o.w / 13)},${Math.round(o.h / 13)}`)).length;
      const box = around(hit.map((h) => h.o.box));
      const other = around(hit.map((h) => h.q.box));
      if (sizes < 6 || out.some((f) => f.a === a && f.b === b && holds(f.box, mid(box)))) continue;
      // Walls that only look alike, such as the front and the back of a building, have other panels and words between.
      const inside = (k: Known, w: Box) => k.outlines.filter((o) => holds(w, mid(o.box))).length;
      if (hit.length < 0.85 * Math.max(inside(a, box), inside(b, other))) continue;
      const wordsIn = (k: Known, w: Box) => k.texts.filter((t) => t.text.length > 1 && holds(w, t.c, 10)).map((t) => ({ s: t.text, x: (t.c.x - w.minX) * k.K!, y: (t.c.y - w.minY) * k.K! }));
      const [s, t] = [wordsIn(a, box), wordsIn(b, other)];
      if (s.filter((p) => t.some((q) => q.s === p.s && Math.hypot(q.x - p.x, q.y - p.y) < 150)).length < 0.5 * Math.min(s.length, t.length)) continue;
      if (a.lines.some((q) => /KEY\s*PLAN/i.test(q.text) && holds(box, q.c, 40))) continue;
      out.push({ a, b, box, other, count: hit.length });
    }
  }));
  // Every sheet of a set can have the same key plan.
  for (const f of out) if (!out.some((q) => q !== f && (q.a === f.a || q.b === f.b) && (holds(q.box, mid(f.box)) || holds(q.other, mid(f.other))))) say({ kind: "same-area", holds: "places", places: [...at(f.a, f.box), ...at(f.b, f.other)], text: `${f.a.name} and ${f.b.name} both show the same part of the wall (${f.count} outlines are alike). If it is one wall, count it once.`, ask: `${f.a.name} and ${f.b.name} both show the same part of the wall. Is it one wall, so that it counts once?` });
}

function layers(all: Known[], say: Say) {
  for (const k of all) {
    if (!k.K) continue;
    const { K } = k;
    const os = k.outlines.filter((o) => o.rect).sort((a, b) => a.box.minX - b.box.minX);
    const twice: Outline[] = [];
    const crossing: [Outline, Outline][] = [];
    const inch = 25.4 / K;
    os.forEach((a, i) => {
      for (let j = i + 1; j < os.length && os[j].box.minX < a.box.maxX; j++) {
        const b = os[j];
        const [w, h] = [Math.min(a.box.maxX, b.box.maxX) - b.box.minX, Math.min(a.box.maxY, b.box.maxY) - Math.max(a.box.minY, b.box.minY)];
        if (w < inch || h < inch) continue;
        const off = (["minX", "minY", "maxX", "maxY"] as const).map((e) => a.box[e] - b.box[e]);
        if (off.every((v) => Math.abs(v) < 0.1)) twice.push(a);
        const [s, t] = [a.w * a.h, b.w * b.h];
        // Each sticks out of the other. A window is much larger or smaller than the boards it cuts.
        const [aOut, bOut] = [Math.max(-off[0], -off[1], off[2], off[3]) > inch, Math.max(off[0], off[1], -off[2], -off[3]) > inch];
        if (aOut && bOut && w * h * K * K > 0.25 * Math.min(s, t) && Math.max(s, t) < 2.5 * Math.min(s, t)) crossing.push([a, b]);
      }
    });
    const near = (bs: Outline[]) => {
      const sets: Outline[][] = [];
      for (const o of bs) {
        const mine = sets.filter((s) => s.some((q) => Math.max(q.box.minX - o.box.maxX, o.box.minX - q.box.maxX, q.box.minY - o.box.maxY, o.box.minY - q.box.maxY) < 12 * inch));
        for (const s of mine) sets.splice(sets.indexOf(s), 1);
        sets.push([...mine.flat(), o]);
      }
      return sets;
    };
    const old = near(uniq(crossing.flat())).filter((s) => s.length >= 8);
    if (old.length) say({ kind: "old-layout", holds: "places", places: old.flatMap((s) => at(k, around(s.map((o) => o.box)))), text: `${k.name}: panels are drawn over other panels${old.length > 1 ? ` in ${old.length} places` : ""}. An older layout may be hidden under the new one, or boards run on behind others. Count only those that show.` });
    const more = near(twice).filter((s) => s.length >= 5);
    if (more.length) say({ kind: "drawn-twice", places: more.flatMap((s) => at(k, around(s.map((o) => o.box)))), text: `${k.name}: ${n(more.flat().length, "outline")} ${more.flat().length === 1 ? "is" : "are"} drawn twice in the same place. Count them once.` });
  }
}

function matchLines(all: Known[], say: Say) {
  const found = all.flatMap((k) => k.lines.filter((t) => /MATCH\s*-?\s*LINE/i.test(t.text)).map((t) => ({ k, t })));
  const names = uniq(found.map(({ k }) => k.name));
  if (names.length) say({ kind: "match-line", places: found.flatMap(({ k, t }) => at(k, textBox(t))), text: `${listed(names)} ${names.length > 1 ? "have" : "has"} match lines, where a wall goes on on another sheet. The part beside such a line is often drawn on both sheets: count it once.` });
}

/** Notes that a size still has to be measured on site. Nobody should cut from it before that is done. */
function toVerify(all: Known[], say: Say) {
  const found = all.flatMap((k) => k.lines.filter((t) => /\b(?:FIELD[ -]?VERIFY|VERIFY|V\.?I\.?F\b|T\.?B\.?D\b)/.test(t.text.toUpperCase())).map((t) => ({ k, t })));
  if (!found.length) return;
  const on = listed(uniq(found.map(({ k }) => k.name)));
  say({ kind: "verify", holds: { pages: uniq(found.map(({ k }) => k.p.page)) }, places: found.slice(0, 12).flatMap(({ k, t }) => at(k, textBox(t))), text: `${on}: ${n(found.length, "note")} ${found.length === 1 ? "says" : "say"} that something still has to be verified. Nothing there is final yet.${found.length > 12 ? " The first 12 are marked." : ""}`, ask: `${n(found.length, "note")} on ${on} ${found.length === 1 ? "says" : "say"} "verify". Has that been done, and are the sizes and colors final?` });
}

/** Checks the pages of a PDF. `asked` is what whoever gave the job wrote; `total` is how many pages the PDF has, when these are only some of them. */
export function firstCheck(pages: CutPage[], asked = "", total = pages.length, rules: JobSaid = {}): FirstCheck {
  const { all, units } = know(pages);
  const found: Omit<Finding, "no">[] = [];
  const say: Say = (f) => void found.push(f);
  if (asked.trim()) whatWasAsked(asked, all, units, pages.length < total, say, rules);
  pagesWithoutWords(all, say);
  scales(all, units, say);
  colorNames(all, say);
  writtenAgainstDrawn(all, units, say);
  onPanels(all, units, say, found, rules);
  if (pages.length === total) missingSheets(all, say);
  sameArea(all, say);
  layers(all, say);
  toVerify(all, say);
  matchLines(all, say);
  // Questions first.
  const sorted = [...found.filter((f) => f.ask), ...found.filter((f) => !f.ask)];
  return {
    units,
    pages: all.map((k) => ({ page: k.p.page, sheet: k.sheet, named: k.scale?.named ?? [], scale: k.scale?.scale ?? null, sizes: k.texts.filter((t) => lengthIn(t.text, units) !== null).length })),
    findings: sorted.map((f, i) => ({ no: i + 1, ...f })),
  };
}

/** The questions as one message to send. Empty when there is nothing to ask. */
export function questionsText(findings: Finding[], pdf: string, more: string[] = []): string {
  const all = [...findings.flatMap((f) => f.ask ?? []), ...more];
  if (!all.length) return "";
  return `${all.length === 1 ? "One question" : "A few questions"} about ${pdf} before I start:\n\n${all.map((q, i) => (all.length === 1 ? q : `${i + 1}. ${q}`)).join("\n")}\n`;
}
