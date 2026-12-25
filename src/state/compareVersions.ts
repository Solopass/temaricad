// File ▸ Compare Versions and `tcad compare`: what changed between two versions of a page of a PDF, or of a drawing (DXF or
// .tcad). The comparing itself is in kernel/compareSheets and io/comparePixels; here both versions are made ready for it,
// and what comes out is said in words.
import { buildIndex } from "../api/session";
import { type SoftPage, lookDifferent, pixelsPerPoint, softPage } from "../io/comparePixels";
import type { PagePixels } from "../io/pdfPage";
import { type DisplayList, type Mark, buildDisplayList } from "../io/plot";
import { type ChangedPart, type CompareLine, type CompareSide, type CompareText, type Comparison, type Drawn, type Fit, type Look, type SheetChange, compareSheets, boxOfPoints, textBoxOf, together } from "../kernel/compareSheets";
import { type PanelReading, colorName, lengthText, readPanels } from "../kernel/readPanels";
import { cloudAlong } from "../kernel/revisionCloud";
import { type SheetUnits, lengthIn, unitsOf } from "../kernel/sheetDims";
import { POINT_MM, type SheetPage, type SheetText } from "../kernel/sheetPage";
import { LINE_HEIGHT, textLines, textWidth } from "../kernel/textMetrics";
import type { BBox, CadDocument, Layer, Layout } from "../kernel/types";
import { isImperial } from "../kernel/panels";
import { type Vec2, dist } from "../kernel/vec";
import { onSheet, paperLayers } from "./sheetModel";
import { sheetContext } from "../io/layoutPlot";

/** File ▸ Compare Versions. */
export const openCompare = () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "compare.open" }));

/** A change, as the list has it. */
export interface ListedChange {
  no: number;
  /** One line for each thing that changed there. */
  text: string[];
  /** Panels it lies on. */
  panels: string[];
  /** Null for what has no place, such as a layer that was hidden. */
  box: BBox | null;
  parts: ChangedPart[];
}
/** What came out for one page, for the model of a drawing, or for one of its sheets. */
export interface ComparedView {
  name: string;
  changes: ListedChange[];
  /** What to know before relying on it: how exact it is, and what wasn't compared. */
  notes: string[];
  /** The list can't be relied on: these are not two versions of one sheet, or a scan. */
  unsure?: true;
  /** Where the old version lies on the new one. */
  fit: Fit;
  /** What is shown, in the unit the changes are in, and how long a point on paper is in it. */
  box: BBox;
  point: number;
}

const s = (n: number) => (n === 1 ? "" : "s");
const quote = (t: string) => `\u201c${t.replace(/\s+/g, " ").trim()}\u201d`;

// ------------------------------------------------------------------ in words

/** To the right and up, in the words of `say`. What is too small to matter beside the other isn't said. */
export function wayWords(by: Vec2, say: (v: number) => string, least: number): string {
  const out: string[] = [];
  if (Math.abs(by.x) > least) out.push(`${say(Math.abs(by.x))} to the ${by.x > 0 ? "right" : "left"}`);
  if (Math.abs(by.y) > least) out.push(`${say(Math.abs(by.y))} ${by.y > 0 ? "up" : "down"}`);
  return out.join(" and ") || `less than ${say(least)}`;
}

function partWords(p: ChangedPart, say: (v: number) => string, tol: number): string {
  const things = p.what === "text" ? (p.n === 1 ? "The words" : `${p.n} texts`) : p.what === "circle" ? `${p.n} circle${s(p.n)}` : `${p.n === 1 ? "A line" : `${p.n} lines`}`;
  const is = p.n === 1 && p.what !== "text" ? "is" : "are";
  if (p.what === "picture") return "Looks different here, but not in its lines or words: look at the hatch, the shade, a picture or a note";
  switch (p.kind) {
    case "changed":
      if (p.what === "lines") return `${things} ${p.n === 1 ? "lies" : "lie"} ${p.r![1] ? "on top of another one that was alone before: something was added exactly there" : "alone where there were several on top of each other: something was deleted there"}`;
      return p.what === "circle" ? `A circle is ${p.r![1] > p.r![0] ? "larger" : "smaller"}: ${say(2 * p.r![0])} wide before, ${say(2 * p.r![1])} now` : `${quote(p.was!)} became ${quote(p.now!)}`;
    case "moved":
      return `${things}${p.what === "text" ? ` ${`\u201c${p.now}\u201d`}${p.n > 4 ? " and more" : ""}` : ""} moved ${wayWords(p.by!, say, tol)}`;
    case "look":
      return `${p.what === "text" ? quote(p.now ?? "") : things} ${p.what === "text" ? "has" : p.n === 1 ? "has" : "have"} another ${p.looks!.join(", ")}`;
    case "added":
      return p.what === "text" ? `New words: ${quote(p.now!)}` : `${things} ${is} new`;
    case "removed":
      return p.what === "text" ? `Gone: ${quote(p.was!)}` : `${things} ${is} gone`;
  }
}

/** Numbers changed, and no line with them: nobody moved anything, or somebody forgot to. */
const ONLY_WORDS = "Only the words changed. No line beside them moved, so check which of the two is right";
/** `half`: how far a dimension with these words reaches to each side. Null: nobody knows. */
function wordsOf(c: SheetChange, say: (v: number) => string, tol: number, all: ChangedPart[], half: (words: string) => number | null): string[] {
  const order = { changed: 0, moved: 1, added: 2, removed: 3, look: 4 };
  const parts = [...c.parts].sort((a, b) => order[a.kind] - order[b.kind] || (a.what === "text" ? 0 : 1) - (b.what === "text" ? 0 : 1));
  const out: string[] = [];
  // Many of one kind in one line.
  const sums = new Map<string, ChangedPart>();
  for (const p of parts) {
    const key = p.what === "text" || p.kind === "changed" ? null : `${p.kind} ${p.what} ${p.looks?.join() ?? ""} ${p.by ? `${Math.round(p.by.x / (3 * tol))} ${Math.round(p.by.y / (3 * tol))}` : ""}`;
    const same = key === null ? undefined : sums.get(key);
    if (same) same.n += p.n;
    else {
      const own = { ...p };
      if (key !== null) sums.set(key, own);
      sums.set(key ?? `one ${sums.size}`, own);
    }
  }
  for (const p of sums.values()) out.push(partWords(p, say, tol));
  const sizes = parts.some((p) => p.what === "text" && p.kind === "changed" && /\d/.test(p.was! + p.now!) && /["'\u2032\u2033]|^\s*\d+([.,]\d+)?\s*(mm|cm|m)?\s*$/.test(p.now!));
  // The ends of a long dimension can be far from its words, and be a change of their own.
  const lines = all.filter((p) => p.what !== "text" && p.kind !== "look");
  const alone = (p: ChangedPart) => {
    const t = p.now_.texts[0];
    const far = half(p.was!) === null || half(p.now!) === null ? 40 * t.h : Math.max(half(p.was!)!, half(p.now!)!) + 2 * t.h;
    const near = textBoxOf({ ...t, w: 2 * far, h: 6 * t.h });
    return !lines.some((l) => l.box.minX < near.maxX && l.box.maxX > near.minX && l.box.minY < near.maxY && l.box.maxY > near.minY);
  };
  if (sizes && parts.every((p) => p.what === "text") && parts.filter((p) => p.kind === "changed").every(alone)) out.push(ONLY_WORDS);
  return [...new Set(out)];
}

const listed = (r: Comparison, say: (v: number) => string, half: (words: string) => number | null, panels: { name: string; box: BBox }[] = []): ListedChange[] => {
  const all = r.changes.flatMap((c) => c.parts);
  return r.changes.map((c, i) => {
    const on = panels.filter((p) => c.box.minX < p.box.maxX && c.box.maxX > p.box.minX && c.box.minY < p.box.maxY && c.box.maxY > p.box.minY).map((p) => p.name);
    return { no: i + 1, text: wordsOf(c, say, r.tolerance, all, half), panels: [...new Set(on)], box: c.box, parts: c.parts };
  });
};
/** Half the length that words such as 5'-0" say, in the unit of the sides. `mm`: how long one of those is. */
const halfOf = (units: SheetUnits, mm: number | null) => (words: string): number | null => {
  const v = mm === null ? null : lengthIn(words.trim(), units);
  return v === null ? null : v / 2 / mm!;
};

const NOT_THE_SAME = "Most of this has no partner in the other version. These may be two different sheets, or one of them was turned or drawn anew. Don't rely on this list.";
const OLD_ON_NEW = (fit: Fit, say: (v: number) => string, point: number): string[] => [
  ...(fit.scale !== 1 ? [`The old version is printed at another size. It was made ${+(fit.scale * 100).toFixed(2)}% as large to lie on the new one.`] : []),
  ...(Math.hypot(fit.dx, fit.dy) > 0.02 * point ? [`Everything together moved ${wayWords({ x: fit.dx, y: fit.dy }, say, 0.01 * point)}. That isn't in the list; only what moved apart from the rest is.`] : []),
];

// ------------------------------------------------------------------ pages of PDFs

/** Programs cut a row of words into pieces wherever they like: here they are whole again. */
function rows(texts: SheetText[]): SheetText[] {
  const along = (t: SheetText) => t.c.x * Math.cos(t.angle) + t.c.y * Math.sin(t.angle) - t.w / 2;
  const across = (t: SheetText) => t.c.y * Math.cos(t.angle) - t.c.x * Math.sin(t.angle);
  const sorted = texts.map((t) => ({ t, turn: Math.round(t.angle * 50), a: across(t), s: along(t) })).sort((p, q) => p.turn - q.turn || p.a - q.a);
  const out: SheetText[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i + 1;
    while (j < sorted.length && sorted[j].turn === sorted[i].turn && sorted[j].a - sorted[j - 1].a < 0.1 * sorted[j].t.h) j++;
    let last: SheetText | null = null;
    let end = 0;
    for (const { t, s } of sorted.slice(i, j).sort((p, q) => p.s - q.s)) {
      const gap = s - end;
      if (last && Math.abs(last.h / t.h - 1) < 0.05 && gap > -0.3 * t.h && gap < 0.8 * t.h) {
        const w: number = s + t.w - along(last);
        const c = { x: last.c.x + Math.cos(t.angle) * ((w - last.w) / 2), y: last.c.y + Math.sin(t.angle) * ((w - last.w) / 2) };
        last.text += gap > 0.15 * t.h && !/\s$/.test(last.text) ? ` ${t.text}` : t.text;
        last.c = c;
        last.w = w;
      } else out.push((last = { ...t }));
      end = s + t.w;
    }
    i = j;
  }
  return out;
}

export function sideOfPage(p: SheetPage): CompareSide {
  return {
    box: { minX: 0, minY: 0, maxX: p.width, maxY: p.height },
    lines: p.shapes.map((q): CompareLine => ({ pts: q.pts, closed: q.closed, look: { color: q.stroke, ...(q.fill ? { fill: q.fill } : {}), ...(q.dashed ? { dash: "dashed" } : {}) } })),
    dots: p.dots.map((d) => ({ c: d.c, r: d.r, look: { color: d.stroke, ...(d.fill ? { fill: d.fill } : {}) } })),
    texts: rows(p.texts).map((t) => ({ ...t, look: { color: null } })),
  };
}
const isScan = (p: SheetPage) => p.pictured > 0.4 && p.shapes.length + p.dots.length < 200;

export interface PageToCompare {
  sheet: SheetPage;
  /** The scales written on it. */
  scales: number[];
  pixels(k: number): Promise<PagePixels>;
}
export interface PageOptions {
  name?: string;
  /** Model mm per mm of paper. Missing: what the sheet says. */
  scale?: number;
}

/** The panels of a page in points, when it has some that can be read. */
function panelsOn(sheet: SheetPage, scales: number[], scale?: number): { reading: PanelReading; boxes: { name: string; box: BBox }[] } | null {
  try {
    const reading = readPanels(sheet, { named: scales, ...(scale ? { scale } : {}) });
    const k = POINT_MM * reading.scale;
    const boxes = reading.panels.flatMap((p) => (p.mark ? [{ name: p.mark, box: boxOfPoints(p.ring.map((q) => ({ x: q.x / k, y: q.y / k }))) }] : []));
    return boxes.length ? { reading, boxes } : null;
  } catch {
    return null; // no panels on it, which is fine
  }
}

/** Panels that are new, gone, or have another size or another number of holes. */
function panelWords(a: PanelReading, b: PanelReading): string[] {
  const units = b.units;
  const group = (r: PanelReading) => {
    const out = new Map<string, string[]>();
    for (const p of r.panels) if (p.mark) out.set(p.mark, [...(out.get(p.mark) ?? []), `${lengthText(p.width, units)} x ${lengthText(p.height, units)} with ${p.holes.length} hole${s(p.holes.length)}`].sort());
    return out;
  };
  const [old, now] = [group(a), group(b)];
  const out: string[] = [];
  for (const [mark, is] of now) {
    const was = old.get(mark);
    if (!was) out.push(`Panel ${mark} is new: ${is.join("; ")}`);
    else if (was.join() !== is.join()) out.push(`Panel ${mark} was ${was.join("; ")} and is now ${is.join("; ")}`);
  }
  for (const mark of old.keys()) if (!now.has(mark)) out.push(`Panel ${mark} is gone`);
  return out;
}

export interface ComparedPage extends ComparedView {
  /** Panels that differ, as far as they could be read from both. */
  panels: string[];
  /** Model mm per mm of paper, when it is known. */
  scale: number | null;
}

/** Compares two pages. Their pixels are asked for only after the lines, at a size that makes them lie on each other. */
export async function comparePages(old: PageToCompare, now: PageToCompare, o: PageOptions = {}): Promise<ComparedPage> {
  const [a, b] = [sideOfPage(old.sheet), sideOfPage(now.sheet)];
  const scans = [old, now].map((p) => isScan(p.sheet));
  const box = b.box;
  const name = o.name ?? "Page";
  const nothing = { name, changes: [], panels: [], fit: { scale: 1, dx: 0, dy: 0 }, box, point: 1, scale: o.scale ?? null };
  if (scans[0] !== scans[1]) return { ...nothing, unsure: true, notes: [`The ${scans[0] ? "old" : "new"} version is a scan or a photo and the other one has real lines, so the two can't be compared. Ask for the PDF that the drawing program made.`] };

  const [wasPanels, isPanels] = scans[0] ? [null, null] : [panelsOn(old.sheet, old.scales, o.scale), panelsOn(now.sheet, now.scales, o.scale)];
  const agreed = isPanels?.reading.dims.agree ? isPanels.reading.scale : null;
  const scale = o.scale ?? agreed ?? (now.scales.length === 1 ? now.scales[0] : null);
  const units: SheetUnits = isPanels?.reading.units ?? unitsOf(now.sheet.texts);
  const result = compareSheets(a, b, { point: 1, tolerance: 0.1 }, colorName);
  const say = sayer(scale, units, result.tolerance);

  const [oldK, newK] = [pixelsPerPoint(old.sheet.width, old.sheet.height), pixelsPerPoint(now.sheet.width, now.sheet.height)];
  const k = Math.min(newK, oldK / result.fit.scale);
  const soft = async (p: PageToCompare, at: number): Promise<SoftPage> => softPage(await p.pixels(at));
  const was = await soft(old, k * result.fit.scale);
  const is = await soft(now, k);
  const parts = result.changes.flatMap((c) => c.parts);
  const looks = lookDifferent(was, is, result.fit, parts, textBoxOf);
  const seen = looks.places.map((box): ChangedPart => ({ kind: "changed", what: "picture", n: 1, box, old: empty(), now_: { ...empty(), lines: [ring(box)] } }));
  const all: Comparison = seen.length ? { ...result, changes: together([...parts, ...seen], box, 1) } : result;

  const notes: string[] = [];
  let unsure = false;
  if (scans[0]) {
    unsure = true;
    notes.push(looks.share > 0.3 ? "Both versions are scans or photos, and nearly everything on them lies a little elsewhere. They can't be compared: ask for the PDFs that the drawing program made." : "Both versions are scans or photos. They were compared only by how they look, so a small change can be missed and dirt or a crooked scan shows as a change. Ask for the PDFs that the drawing program made, if you can.");
  } else {
    if (result.same < 0.35) {
      unsure = true;
      notes.push(NOT_THE_SAME);
    }
    notes.push(...OLD_ON_NEW(result.fit, say, 1));
    const least = scale === null ? `${+((result.tolerance * POINT_MM) / 25.4).toFixed(4)}" on paper` : `about ${units === "mm" ? `${Math.ceil(result.tolerance * POINT_MM * scale)} mm` : lengthText((Math.ceil((result.tolerance * POINT_MM * scale) / (25.4 / 32)) * 25.4) / 32, "in")} in the building`;
    notes.push(`Moves of less than ${least} can't be seen, because the lines in the files are no more exact than that. The written sizes are compared letter by letter.`);
    if (scale === null) notes.push(now.scales.length > 1 ? "The page names several scales, so distances are given on paper. Choose the scale of the part you look at to get real ones." : "The scale of the page isn't known, so distances are given on paper. Choose it to get real ones.");
    if (old.sheet.more || now.sheet.more) {
      unsure = true;
      notes.push("There is more on the page than could be read. What was left out was compared only by how it looks.");
    }
  }
  const changes = scans[0] && looks.share > 0.3 ? [] : listed(all, say, halfOf(units, scale === null ? null : POINT_MM * scale), isPanels?.boxes);
  return { ...nothing, changes, notes, ...(unsure ? { unsure: true as const } : {}), fit: result.fit, panels: wasPanels && isPanels ? panelWords(wasPanels.reading, isPanels.reading) : [], scale };
}
const empty = (): Drawn => ({ lines: [], dots: [], texts: [] });
const ring = (b: BBox): Vec2[] => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }, { x: b.minX, y: b.minY }];

/** Says a length on the page: in the building when the scale is known, else on paper. No finer than the lines are. */
function sayer(scale: number | null, units: SheetUnits, tol: number): (v: number) => string {
  const step = units === "mm" ? 1 : 25.4 / 16;
  if (scale === null) return (v) => (units === "mm" ? `${+(v * POINT_MM).toFixed(1)} mm on paper` : `${+(v / 72).toFixed(2)}" on paper`);
  return (v) => {
    const mm = v * POINT_MM * scale;
    // Nearer to a whole step than the lines are exact: that is what was meant.
    const round = Math.round(mm / step) * step;
    return round > 0 && Math.abs(round - mm) <= Math.max(0.3, tol * POINT_MM * scale) ? `about ${lengthText(round, units)}` : `about ${lengthText(Math.round(mm / (step / 4)) * (step / 4), units)}`;
  };
}

/** Which pages of two sets belong together: by the words on them, in the order they come. Null: there is no such page. */
export function matchPages(old: string[][], now: string[][]): [number | null, number | null][] {
  const [a, b] = [old, now].map((l) => l.map((t) => new Set(t.map((x) => x.replace(/\s+/g, "").toUpperCase()).filter(Boolean))));
  const like = (p: Set<string>, q: Set<string>) => {
    if (!p.size && !q.size) return 0.3; // pages without words, such as scans, go by their order
    let n = 0;
    for (const x of p) if (q.has(x)) n++;
    return n / Math.max(1, p.size + q.size - n);
  };
  const best = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
  const score = a.map((p) => b.map((q) => like(p, q)));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], score[i][j] >= 0.15 ? score[i][j] + best[i + 1][j + 1] : 0);
  const out: [number | null, number | null][] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && score[i][j] >= 0.15 && best[i][j] === score[i][j] + best[i + 1][j + 1]) out.push([i++, j++]);
    else if (j >= b.length || (i < a.length && best[i][j] === best[i + 1][j])) out.push([i++, null]);
    else out.push([null, j++]);
  }
  return out;
}

// ------------------------------------------------------------------ drawings

/** The marks of a drawing as things to compare. */
function addMarks(to: CompareSide, marks: Mark[], layer: string | undefined, k: number) {
  const on = layer === undefined ? {} : { layer };
  for (const m of marks) {
    if (m.t === "stroke") {
      const look: Look = { color: m.color.toLowerCase(), ...(m.dash ? { dash: `dashes of ${m.dash.map((d) => +d.toFixed(2)).join(" ")}` } : {}), ...on };
      const c = circleOf(m.pts);
      if (c) to.dots.push({ ...c, look });
      else to.lines.push({ pts: m.pts, closed: m.closed, look });
    } else if (m.t === "fill") {
      const look: Look = { color: null, fill: m.paint ? `${m.color.toLowerCase()} ${JSON.stringify({ ...m.paint, m: undefined })}` : m.color.toLowerCase(), ...on };
      for (const r of m.rings) {
        const c = r.length ? (circleOf(r) ?? circleOf([...r, r[0]])) : null;
        if (c) to.dots.push({ ...c, look });
        else to.lines.push({ pts: r, closed: true, look });
      }
    } else if (m.t === "dot") to.dots.push({ c: m.p, r: m.r * k, look: { color: m.color.toLowerCase(), ...on } });
    else if (m.t === "image") {
      const [o, u, v] = m.at;
      // The picture itself counts as its color: another file is another look.
      to.lines.push({ pts: [o, u, { x: u.x + v.x - o.x, y: u.y + v.y - o.y }, v], closed: true, look: { color: null, fill: `picture ${m.href.length} ${m.href.slice(-24)}`, ...on } });
    } else {
      const lines = textLines(m.str);
      const w = Math.max(...lines.map((l) => textWidth(l, m.height, m.look))) * (m.widthFactor ?? 1);
      const [c, sn] = [Math.cos(m.angle), Math.sin(m.angle)];
      const along = m.align === "left" ? w / 2 : m.align === "right" ? -w / 2 : 0;
      const up = 0.36 * m.height - ((lines.length - 1) * LINE_HEIGHT * m.height) / 2;
      to.texts.push({ text: m.str, c: { x: m.pos.x + c * along - sn * up, y: m.pos.y + sn * along + c * up }, w, h: m.height * (1 + (lines.length - 1) * LINE_HEIGHT), angle: m.angle, look: { color: m.color.toLowerCase(), ...on } });
    }
  }
}
/** A whole circle, drawn as short lines. */
function circleOf(pts: Vec2[]): { c: Vec2; r: number } | null {
  const n = pts.length;
  if (n < 9 || dist(pts[0], pts[n - 1]) > 1e-6 * (1 + Math.abs(pts[0].x) + Math.abs(pts[0].y))) return null;
  const ringed = pts.slice(0, -1);
  const c = { x: ringed.reduce((t, p) => t + p.x, 0) / ringed.length, y: ringed.reduce((t, p) => t + p.y, 0) / ringed.length };
  const r = dist(c, pts[0]);
  return r > 0 && ringed.every((p) => Math.abs(dist(c, p) - r) < 1e-4 * r) ? { c, r } : null;
}

const hiddenLayer = (l: Layer) => !l.visible || l.frozen === true;
/** The box that nearly everything lies in: something left far away must not make a point on paper huge. */
function mostOf(sides: CompareSide[]): BBox {
  const pts = sides.flatMap((q) => [...q.lines.flatMap((l) => l.pts), ...q.dots.map((d) => d.c), ...q.texts.map((t) => t.c)]);
  if (!pts.length) return { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const step = Math.max(1, Math.floor(pts.length / 20_000));
  const some = pts.filter((_, i) => i % step === 0);
  const [xs, ys] = [some.map((p) => p.x).sort((a, b) => a - b), some.map((p) => p.y).sort((a, b) => a - b)];
  const at = (l: number[], q: number) => l[Math.min(l.length - 1, Math.floor(l.length * q))];
  return { minX: at(xs, 0.01), maxX: at(xs, 0.99), minY: at(ys, 0.01), maxY: at(ys, 0.99) };
}

/** The drawing layer by layer, so that something that went to another layer shows: a cutting machine goes by them. */
function sideOf(doc: CadDocument, ctx: Parameters<typeof buildDisplayList>[1], tol: number): CompareSide {
  const side: CompareSide = { box: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, lines: [], dots: [], texts: [] };
  const layers = doc.layers.map((l) => (l.plot === false ? { ...l, plot: true } : l));
  const on = new Map<string, CadDocument["entities"]>();
  for (const e of doc.entities) if (e.revision === undefined) (on.get(e.layerId) ?? on.set(e.layerId, []).get(e.layerId)!).push(e);
  for (const l of layers) if (on.has(l.id)) addMarks(side, buildDisplayList({ ...doc, layers, entities: on.get(l.id)! }, ctx, tol).marks, l.name, l.scale);
  const lost = [...on].filter(([id]) => !layers.some((l) => l.id === id)).flatMap(([, list]) => list);
  if (lost.length) addMarks(side, buildDisplayList({ ...doc, layers, entities: lost }, ctx, tol).marks, "?", 1);
  return side;
}

/** Settings of the layers and the title block that differ, in words. */
function settingWords(a: CadDocument, b: CadDocument): string[] {
  const out: string[] = [];
  const old = new Map(a.layers.map((l) => [l.name, l]));
  const say = (v: unknown) => (v === undefined || v === null || v === "" ? "none" : typeof v === "object" ? Object.values(v).join(" ") : String(v));
  for (const l of b.layers) {
    const was = old.get(l.name);
    if (!was) continue;
    if (hiddenLayer(was) !== hiddenLayer(l)) out.push(`Layer "${l.name}" was ${hiddenLayer(was) ? "hidden" : "shown"} and is now ${hiddenLayer(l) ? "hidden" : "shown"}, with everything on it`);
    for (const [key, name] of [["lineWeight", "line weight"], ["cut", "work on the cutting machine"]] as const) if (say(was[key]) !== say(l[key])) out.push(`Layer "${l.name}" has another ${name}: ${say(was[key])} before, ${say(l[key])} now`);
    if ((was.plot === false) !== (l.plot === false)) out.push(`Layer "${l.name}" ${l.plot === false ? "is no longer printed" : "is printed now"}`);
  }
  if (a.units !== b.units) out.push(`The units were ${a.units} and are now ${b.units}`);
  const [p, q] = [a.titleBlock, b.titleBlock].map((t) => (t ?? {}) as Record<string, unknown>);
  for (const key of new Set([...Object.keys(p), ...Object.keys(q)])) if (JSON.stringify(p[key] ?? "") !== JSON.stringify(q[key] ?? "")) out.push(typeof (p[key] ?? q[key]) === "object" ? `The ${key} in the title block changed` : `Title block, ${key}: ${quote(String(p[key] ?? ""))} became ${quote(String(q[key] ?? ""))}`);
  return out;
}

const NO_BOX = (no: number, text: string): ListedChange => ({ no, text: [text], panels: [], box: null, parts: [] });

export interface ComparedDrawing {
  views: ComparedView[];
  /** All of the new version, to show under the changes: the model first, then the sheets as in `views`. */
  now: DisplayList[];
  old: DisplayList[];
}

/** Compares two drawings: the model, and what lies on each sheet. */
export function compareDrawings(a: CadDocument, b: CadDocument): ComparedDrawing {
  const [ca, cb] = [buildIndex(a).ctx ?? {}, buildIndex(b).ctx ?? {}];
  // Curves are drawn as finely as they have to be to look round at the size of the whole.
  const rough = mostOf([sideOf(b, cb, 1)]);
  const point = Math.max(1e-3, Math.max(rough.maxX - rough.minX, rough.maxY - rough.minY) / 1728);
  const fine = Math.max(0.01, 0.02 * point);
  const units: SheetUnits = isImperial(b.units) ? "in" : "mm";
  const say = (v: number) => lengthText(v, units);
  const hidden = (d: CadDocument) => d.layers.filter((l) => hiddenLayer(l) && d.entities.some((e) => e.layerId === l.id)).map((l) => l.name);

  const view = (name: string, old: CompareSide, now: CompareSide, P: number, tolerance: number, more: string[], notes: string[]): ComparedView => {
    old.box = now.box = mostOf([now.lines.length + now.texts.length + now.dots.length ? now : old]);
    const r = compareSheets(old, now, { point: P, tolerance, doubles: true }, (c) => (c.startsWith("picture") ? "a picture" : c.includes("{") ? "a material" : (/^#[0-9a-f]{6}$/.test(c) ? `${colorName(c)} ${c}` : c)));
    const rest = more.map((t, i) => NO_BOX(r.changes.length + i + 1, t));
    const bad = r.same < 0.35;
    return { name, changes: [...listed(r, say, halfOf(units, 1)), ...rest], notes: [...(bad ? [NOT_THE_SAME] : []), ...OLD_ON_NEW(r.fit, say, P), ...notes], ...(bad ? { unsure: true as const } : {}), fit: r.fit, box: now.box, point: P };
  };

  const marks = [a, b].map((d) => d.entities.filter((e) => e.revision !== undefined && e.kind === "polyline").length);
  const off = [...new Set([...hidden(a), ...hidden(b)])];
  const model = view("Model", sideOf(a, ca, fine), sideOf(b, cb, fine), point, 0.05, settingWords(a, b), [
    ...(off.length ? [`Hidden layers are not compared: ${off.join(", ")}. Show them in both versions to compare what is on them.`] : []),
    ...(marks[0] || marks[1] ? ["Revision clouds and triangles are not compared."] : []),
  ]);

  const views = [model];
  const [now, old] = [[buildDisplayList(b, cb, fine)], [buildDisplayList(a, ca, fine)]];
  const paper = (d: CadDocument, ctx: typeof ca, l: Layout | undefined): DisplayList => (l ? buildDisplayList({ ...d, entities: onSheet(l), layers: paperLayers(d.layers) }, sheetContext(ctx), 0.02) : { marks: [], bbox: null });
  for (const l of b.layouts ?? []) {
    const was = a.layouts?.find((x) => x.name === l.name);
    if (!was) {
      model.changes.push(NO_BOX(model.changes.length + 1, `Sheet "${l.name}" is new`));
      continue;
    }
    const [p, q] = [paper(a, ca, was), paper(b, cb, l)];
    const [s0, s1] = [p, q].map((dl) => {
      const side: CompareSide = { box: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, lines: [], dots: [], texts: [] };
      addMarks(side, dl.marks, undefined, 1);
      return side;
    });
    const windows: string[] = [];
    if (was.viewports.length !== l.viewports.length) windows.push(`The sheet had ${was.viewports.length} window${s(was.viewports.length)} onto the drawing and now has ${l.viewports.length}`);
    else
      l.viewports.forEach((v, i) => {
        const w = was.viewports[i];
        const which = l.viewports.length > 1 ? `Window ${i + 1}` : "The window";
        if (Math.abs(w.scale / v.scale - 1) > 1e-6) windows.push(`${which} shows the drawing at 1:${+v.scale.toFixed(2)} instead of 1:${+w.scale.toFixed(2)}`);
        if (Math.hypot(w.cx - v.cx, w.cy - v.cy) > 0.5 * v.scale) windows.push(`${which} shows another part of the drawing`);
        if (Math.max(...(["x", "y", "w", "h"] as const).map((k) => Math.abs(w[k] - v[k]))) > 0.5) windows.push(`${which} has another place or size on the sheet`);
        if (JSON.stringify(w.layerOverrides ?? {}) !== JSON.stringify(v.layerOverrides ?? {})) windows.push(`${which} shows other layers, or in other colors`);
      });
    for (const [key, name] of [["title", "title"], ["number", "number"]] as const) if ((was[key] ?? "") !== (l[key] ?? "")) windows.push(`The ${name} of the sheet was ${quote(was[key] ?? "")} and is now ${quote(l[key] ?? "")}`);
    views.push(view(l.name, s0, s1, POINT_MM, 0.05, windows, ["Only what lies on the sheet itself. What its windows show is under Model."]));
    now.push(q);
    old.push(p);
  }
  for (const l of a.layouts ?? []) if (!b.layouts?.some((x) => x.name === l.name)) model.changes.push(NO_BOX(model.changes.length + 1, `Sheet "${l.name}" is gone`));
  return { views, now, old };
}

// ------------------------------------------------------------------ marks to draw over the new version

export const GONE = "#d6001c";
export const NEW = "#0a8f3c";
const CLOUD = "#d6001c";

/** What is gone in red, what is new in green, and a numbered cloud around every change, in the unit of the view. */
export function changeMarks(v: ComparedView, o: { clouds?: boolean } = {}): Mark[] {
  const out: Mark[] = [];
  const P = v.point;
  const put = (d: Drawn, color: string, pen: number) => {
    for (const pts of d.lines) if (pts.length > 1) out.push({ t: "stroke", pts, closed: false, pen, color });
    for (const { c, r } of d.dots) out.push({ t: "stroke", pts: Array.from({ length: 33 }, (_, i) => ({ x: c.x + r * Math.cos((i * Math.PI) / 16), y: c.y + r * Math.sin((i * Math.PI) / 16) })), closed: true, pen, color });
    for (const t of d.texts) {
      const lines = textLines(t.text).length;
      const height = t.h / (1 + (lines - 1) * LINE_HEIGHT);
      const down = 0.36 * height - ((lines - 1) * LINE_HEIGHT * height) / 2;
      const w = Math.max(1e-9, ...textLines(t.text).map((l) => textWidth(l, height)));
      out.push({ t: "text", pos: { x: t.c.x + Math.sin(t.angle) * down, y: t.c.y - Math.cos(t.angle) * down }, angle: t.angle, str: t.text, height, align: "center", widthFactor: t.w / w, color });
    }
  };
  // Words that became others stand above those, where both can be read.
  const above = (t: CompareText): CompareText => ({ ...t, c: { x: t.c.x - 1.35 * t.h * Math.sin(t.angle), y: t.c.y + 1.35 * t.h * Math.cos(t.angle) } });
  for (const c of v.changes) for (const p of c.parts) if (p.what !== "picture") put(p.kind === "changed" || p.kind === "look" ? { ...p.old, texts: p.old.texts.map(above) } : p.old, GONE, 0.25);
  for (const c of v.changes) for (const p of c.parts) if (p.what !== "picture") put({ ...p.now_, texts: [] }, NEW, 0.35);
  if (o.clouds !== false)
    for (const c of v.changes) {
      if (!c.box) continue;
      const m = 5 * P;
      const box = c.parts.filter((p) => p.kind === "changed").flatMap((p) => p.old.texts.map((t) => textBoxOf(above(t)))).reduce((q, t) => ({ minX: Math.min(q.minX, t.minX), maxX: Math.max(q.maxX, t.maxX), minY: Math.min(q.minY, t.minY), maxY: Math.max(q.maxY, t.maxY) }), c.box);
      const b = { minX: box.minX - m, maxX: box.maxX + m, minY: box.minY - m, maxY: box.maxY + m };
      const arc = Math.min(20, Math.max(7, Math.min(b.maxX - b.minX, b.maxY - b.minY) / P / 4)) * P;
      const cloud = cloudAlong(ring(b).slice(0, 4), arc);
      if (cloud) out.push({ t: "stroke", pts: bulged(cloud.points), closed: true, pen: 0.35, color: CLOUD });
      out.push({ t: "text", pos: { x: b.maxX + 2 * P, y: b.maxY - 2 * P }, angle: 0, str: String(c.no), height: 11 * P, align: "left", look: { bold: true }, color: CLOUD });
    }
  return out;
}
/** The arcs of a cloud as short lines: each bulges out of a ring that runs counterclockwise. */
function bulged(points: Vec2[]): Vec2[] {
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length];
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    // The height of the arc is a quarter of its width, as in kernel/revisionCloud.
    return Array.from({ length: 6 }, (_, k) => {
      const t = k / 6;
      const h = 0.25 * 4 * t * (1 - t);
      return { x: p.x + dx * t + dy * h, y: p.y + dy * t - dx * h };
    });
  });
}
