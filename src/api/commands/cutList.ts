// cutlist.*: corrections to a cut list that was read from a PDF. They are kept in the drawing (kernel/cutFixes); `tcad cutlist`
// with the drawing, and Arrange ▸ Cut List from PDF, count with them.
import { type CutAdd, type CutExtra, type CutFix, type CutFixes, type CutFold, type CutHardware, type CutStock, type PerSide, type Side, FOLD_KEYS, HARDWARE_KEYS, LEAST_SHEET, LEAST_SPACING, LEAST_STICK, MAX_BEND, MAX_END, MAX_FOLD, MAX_GAP, MAX_MARGIN, MAX_SIDE, MAX_SPACING, MAX_STICK, MAX_WASTE, SECOND, SIDES, firstOf, fixesOf, isEmpty, joinFolds, middleOf, noFixes, panelAt, placeOf, readSite, samePanel, roomOn, secondOf } from "../../kernel/cutFixes";
import { MAX_IMAGE, imageSize, readSource } from "../../kernel/underlay";
import { readPacked } from "../../kernel/underlayLines";
import { lengthText } from "../../kernel/readPanels";
import type { CutList } from "../../state/cutList";
import { CutDrawProblem, type CutPageSize, drawCutList, originOf } from "../../state/cutPanels";
import type { CadDocument } from "../../kernel/types";
import { CommandError, lengthArg, register } from "../registry";
import { type SessionLike, newId } from "../session";

const PANEL = { description: 'The panel, by where it is: "page:x,y", as `tcad cutlist ... --pieces` names it, or any place on it, in points of the page from its lower left. Several as a list. Panel numbers such as P-3 change with the sizes, so they don\'t name a panel here.' };
const PDF = { description: "Which PDF. With the CLI: a file name. Default: the one behind the drawing, or the only one with corrections." };
const COLOR = { type: "string", description: "The type and color, by words of its name in the color key, or #rrggbb." } as const;

function pdfOf(doc: CadDocument, v: unknown): CutFixes["pdf"] {
  const drawn = new Map(doc.entities.flatMap((e) => { const from = originOf(e); return from ? [[from.print, from.pdf] as const] : []; }));
  const known = [...(doc.cutFixes ?? []).map((f) => f.pdf), ...(doc.underlay?.pdf ? [doc.underlay.pdf] : []), ...drawn.values()];
  const plain = ({ name, path, bytes, print }: CutFixes["pdf"]) => ({ name, ...(path ? { path } : {}), bytes, print });
  if (v && typeof v === "object") {
    const p = v as CutFixes["pdf"];
    if (typeof p.name === "string" && p.name && Number.isInteger(p.bytes) && p.bytes > 0 && /^[0-9a-f]{16}$/.test(p.print)) return plain(p);
  } else if (typeof v === "string") {
    const named = known.filter((p) => p.name.toLowerCase() === v.split(/[\\/]/).at(-1)!.toLowerCase());
    if (named.length && named.every((p) => p.print === named[0].print)) return plain(named[0]);
  } else if (v === undefined) {
    if (doc.underlay?.pdf) return plain(doc.underlay.pdf);
    if (doc.cutFixes?.length === 1) return plain(doc.cutFixes[0].pdf);
    if (drawn.size === 1) return plain([...drawn.values()][0]);
  }
  throw new CommandError("bad_args", v === undefined ? "Say which PDF with pdf: there is none behind this drawing, and no panels from just one." : "There is no such PDF. Give the name of the file.", { argument: "pdf" });
}

function panelsArg(v: unknown): string[] {
  const all = (Array.isArray(v) ? v : [v]).flatMap((x) => {
    const s = String(x ?? "");
    const found = [...s.matchAll(/\d+\s*:\s*-?[\d.]+\s*,\s*-?[\d.]+/g)].map((m) => m[0].replace(/\s+/g, ""));
    return s.replace(/\d+\s*:\s*-?[\d.]+\s*,\s*-?[\d.]+/g, "").replace(/[\s;,]+/g, "") ? [""] : found;
  });
  if (!all.length || all.some((p) => !placeOf(p))) throw new CommandError("bad_args", '"panel" must be a place on a page, like "2:310,455".', { argument: "panel" });
  return all;
}
function sideArg(v: unknown, s: SessionLike, name: string): number {
  const n = lengthArg(v, s.doc.units, name);
  if (!(n > 0 && n <= MAX_SIDE)) throw new CommandError("bad_args", `"${name}" must be above zero and at most 30 m.`, { argument: name });
  return n;
}
function sizeArg(v: unknown, s: SessionLike): [number, number] {
  const parts = Array.isArray(v) ? v : String(v).split(/\s*[x×]\s*/i);
  if (parts.length !== 2) throw new CommandError("bad_args", '"was" must be a width and a height, like 60" x 8".', { argument: "was" });
  return [sideArg(parts[0], s, "was"), sideArg(parts[1], s, "was")];
}
function pointsArg(v: unknown, many: number, name: string): number[] | undefined {
  if (v === undefined) return undefined;
  const all = (Array.isArray(v) ? v : String(v).split(/[\s,;]+/)).map((x) => (x === "" ? NaN : Number(x)));
  if (all.length !== many || all.some((x) => !(Math.abs(x) < 1e5))) throw new CommandError("bad_args", `"${name}" must be ${many} numbers, in points of the page.`, { argument: name });
  return all;
}
/** Checked before anything changes: words longer than any name would not be read back. */
function colorArg(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  const c = String(v).trim();
  if (!c || c.length > 200) throw new CommandError("bad_args", '"color" must be words of its name in the color key, or #rrggbb.', { argument: "color" });
  return c;
}
/** Folded edges are small, so a number without a unit is asked about: 1 could be an inch or a millimeter. */
export function foldArg(v: unknown, name: string): number {
  if (v === 0 || (typeof v === "string" && /^\s*0+(\.0+)?\s*$/.test(v))) return 0;
  if (typeof v === "number" || (typeof v === "string" && !/["'″”′’a-z]/i.test(v))) throw new CommandError("bad_args", `Give "${name}" with its unit, like 1" or 25mm. 0 is for none.`, { argument: name });
  const n = lengthArg(v, "mm", name);
  if (!(n >= 0 && n <= MAX_FOLD)) throw new CommandError("bad_args", `"${name}" must be from 0 to 1 m.`, { argument: name });
  return n;
}
/** What one fold takes off. */
export function bendArg(v: unknown): number {
  const bend = foldArg(v, "bend");
  if (bend > MAX_BEND) throw new CommandError("bad_args", '"bend" is what one fold takes off, so at most 20 mm.', { argument: "bend" });
  return bend;
}
export function wasteArg(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+(\.\d+)?\s*%?\s*$/.test(v) ? parseFloat(v) : NaN;
  if (!(n >= 0 && n <= MAX_WASTE)) throw new CommandError("bad_args", `"waste" must be a percentage from 0 to ${MAX_WASTE}, like 10.`, { argument: "waste" });
  return n;
}
const TRIM_HOW = 'Where the edges of a sheet differ, give "margin" as one amount for all and then those that differ, like 1/4", top=1/2", or all four of left, right, top and bottom.';
/** One amount for every edge of a sheet, or by side: `1/4", top=1/2"`. `sides` is left and right. */
export function trimArg(v: unknown): { margin: number } | { margins: PerSide } {
  const read = (s: unknown) => {
    const mm = foldArg(s, "margin");
    if (mm > MAX_MARGIN) throw new CommandError("bad_args", `"margin" must be at most ${MAX_MARGIN} mm.`, { argument: "margin" });
    return mm;
  };
  if (typeof v !== "string" || !v.includes("=")) return { margin: read(v) };
  const bad = () => new CommandError("bad_args", TRIM_HOW, { argument: "margin" });
  let rest: number | undefined;
  const named: Partial<PerSide> = {};
  for (const part of v.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(?:(left|right|top|bottom|sides)\s*=)?\s*([^=]+)$/i.exec(part);
    if (!m) throw bad();
    const mm = read(m[2]);
    const at = m[1]?.toLowerCase();
    if (!at) {
      if (rest !== undefined) throw bad();
      rest = mm;
    } else for (const k of at === "sides" ? (["left", "right"] as const) : [at as Side]) {
      if (named[k] !== undefined) throw bad();
      named[k] = mm;
    }
  }
  const all = Object.fromEntries(SIDES.map((k) => [k, named[k] ?? rest])) as PerSide;
  if (SIDES.some((k) => all[k] === undefined)) throw bad();
  return SIDES.every((k) => all[k] === all.left) ? { margin: all.left } : { margins: all };
}
/** The size of a full sheet, then the room for the cutter, the margin and whether pieces may be turned. What nobody names stays missing. */
export function stockArg(a: Record<string, unknown>, old?: CutStock): CutStock | undefined {
  if (["sheet", "gap", "margin", "turn"].every((k) => a[k] === undefined)) return undefined;
  if (a.sheet === undefined && !old) throw new CommandError("bad_args", 'Give the size of a full sheet too, with sheet, like 4\' x 8\'.', { argument: "sheet" });
  const small = (k: "gap", most: number) => {
    if (a[k] === undefined) return old?.[k] === undefined ? {} : { [k]: old[k] };
    const v = foldArg(a[k], k);
    if (v > most) throw new CommandError("bad_args", `"${k}" must be at most ${most} mm.`, { argument: k });
    return { [k]: v };
  };
  if (a.turn !== undefined && typeof a.turn !== "boolean") throw new CommandError("bad_args", '"turn" must be true or false.', { argument: "turn" });
  const turn = a.turn ?? old?.turn;
  let size = old && { width: old.width, height: old.height };
  if (a.sheet !== undefined) {
    const parts = (Array.isArray(a.sheet) ? a.sheet.map(String) : String(a.sheet).split(/[x×]/i)).map((s) => s.trim());
    // One unit at the end is for both: 48 x 96 in.
    const unit = /[a-z]+$/i.exec(parts[1] ?? "")?.[0] ?? "";
    if (parts.length === 2 && /^[\d./ -]+$/.test(parts[0])) parts[0] += unit;
    if (parts.length !== 2 || parts.some((s) => !/["'″”′’a-z]/i.test(s))) throw new CommandError("bad_args", '"sheet" must be a width and a height with their unit, like 48" x 96" or 1220 x 2440 mm.', { argument: "sheet" });
    const [width, height] = parts.map((s) => lengthArg(s, "mm", "sheet"));
    if (![width, height].every((v) => v >= LEAST_SHEET && v <= MAX_SIDE)) throw new CommandError("bad_args", '"sheet" must be from 100 mm to 30 m on each side.', { argument: "sheet" });
    size = { width, height };
  }
  const trim = a.margin !== undefined ? trimArg(a.margin) : old?.margins ? { margins: old.margins } : old?.margin !== undefined ? { margin: old.margin } : {};
  const out: CutStock = { ...size!, ...small("gap", MAX_GAP), ...trim, ...(turn === undefined ? {} : { turn }) };
  const room = roomOn(out);
  if (room.width <= 0 || room.height <= 0) throw new CommandError("bad_args", '"margin" leaves nothing of the sheet.', { argument: "margin" });
  return out;
}
/** Edges as people name them: all, none, sides, or some of left, right, top and bottom. */
function edgesArg(v: unknown, name: string): Side[] {
  const words = (Array.isArray(v) ? v.map(String) : String(v).split(/[\s,;+]+/)).map((s) => s.trim().toLowerCase()).filter((s) => s && s !== "and");
  if (words.length === 1 && words[0] === "none") return [];
  if (words.length === 1 && words[0] === "all") return [...SIDES];
  const all = words.flatMap((w) => (w === "sides" ? ["left", "right"] : [w]));
  if (!all.length || !all.every((w) => (SIDES as readonly string[]).includes(w))) throw new CommandError("bad_args", `"${name}" must be all, none, sides, or some of left, right, top and bottom${name === "profile" ? ", or shared for one profile in the joint of two panels" : ""}.`, { argument: name });
  return SIDES.filter((k) => all.includes(k));
}
/** Whether profile and fasteners leave out the edges along notches and slants. */
function notchesOut(v: unknown): boolean {
  const s = String(v).trim().toLowerCase();
  if (s !== "in" && s !== "out") throw new CommandError("bad_args", '"notches" must be out, when profile and fasteners leave notches and slanted edges out, or in.', { argument: "notches" });
  return s === "out";
}
/** Profile and fasteners. What nobody names stays as it was, or missing. */
export function hardwareArg(a: Record<string, unknown>, old?: CutHardware): CutHardware | undefined {
  if (HARDWARE_KEYS.every((k) => a[k] === undefined)) return undefined;
  const size = (k: (typeof HARDWARE_KEYS)[number], to: "stick" | "spacing" | "end", least: number, most: number) => {
    if (a[k] === undefined) return {};
    const v = a[k];
    const zero = v === 0 || (typeof v === "string" && /^\s*0+\s*$/.test(v));
    if (!zero && (typeof v === "number" || !/["'″”′’a-z]/i.test(String(v)))) throw new CommandError("bad_args", `Give "${k}" with its unit, like 16" or 400mm.`, { argument: k });
    const mm = zero ? 0 : lengthArg(v, "mm", k);
    if (!(mm >= least && mm <= most)) throw new CommandError("bad_args", `"${k}" must be from ${least} mm to ${most} mm.`, { argument: k });
    return { [to]: mm };
  };
  const profile = a.profile === undefined ? {} : { profile: /^\s*shared\s*$/i.test(String(a.profile)) ? ("shared" as const) : edgesArg(a.profile, "profile") };
  return { ...old, ...profile, ...size("profileLength", "stick", LEAST_STICK, MAX_STICK), ...(a.fasteners === undefined ? {} : { fasteners: edgesArg(a.fasteners, "fasteners") }), ...size("fastenerSpacing", "spacing", LEAST_SPACING, MAX_SPACING), ...size("fastenerEnd", "end", 0, MAX_END), ...(a.notches === undefined ? {} : { noNotches: notchesOut(a.notches) }) };
}
/** `fold` for all sides, then each side by itself. A side nobody names has none. `second` and its sides are what a second fold adds to that. */
export function foldsArg(a: Record<string, unknown>, old?: CutFold): CutFold | undefined {
  if (!foldsGiven(a)) return undefined;
  const all = a.fold === undefined ? undefined : foldArg(a.fold, "fold");
  const first = Object.fromEntries(SIDES.map((k) => [k, a[k] === undefined ? (all ?? (old ? firstOf(old, k) : 0)) : foldArg(a[k], k)])) as PerSide;
  const fold = joinFolds(first, secondArgs(a, first, foldArg, old));
  if (SIDES.some((k) => fold[k] > MAX_FOLD)) throw new CommandError("bad_args", "The folded edge of a side must add no more than 1 m in all.", { argument: "second" });
  return fold;
}
export const foldsGiven = (a: Record<string, unknown>) => FOLD_KEYS.some((k) => a[k] !== undefined);
/** What a second fold adds on each side: `second` where the edge folds at all, a side by itself, or what was known before. */
export function secondArgs(a: Record<string, unknown>, first: Partial<PerSide>, read: (v: unknown, name: string) => number, old?: Partial<CutFold> | null): Partial<PerSide> {
  const all = a.second === undefined ? undefined : read(a.second, "second");
  const out = Object.fromEntries(SIDES.map((k): [string, number] => {
    if (a[SECOND[k]] === undefined) return [k, first[k] ? (all ?? secondOf(old, k)) : 0];
    const v = read(a[SECOND[k]], SECOND[k]);
    if (v && !first[k]) throw new CommandError("bad_args", `"${SECOND[k]}" needs the first fold of that side too: give ${k} or fold, what the edge adds up to the second fold.`, { argument: SECOND[k] });
    return [k, v];
  })) as PerSide;
  if (all && !SIDES.some((k) => first[k])) throw new CommandError("bad_args", '"second" needs the first fold too: give fold, or left, right, top and bottom, what the edge adds up to the second fold.', { argument: "second" });
  return out;
}
const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 0.5);
/** The one added by hand at a place. */
const addedAt = (f: CutFixes, panel: string) => f.added.findIndex((a) => samePanel(panelAt(a.page, middleOf(a)), panel));

/** Changes the corrections of one PDF, as one step to undo. */
function change<T>(s: SessionLike, a: Record<string, unknown>, label: string, fn: (f: CutFixes) => T): T & { corrections: number } {
  const pdf = pdfOf(s.doc, a.pdf);
  const old = s.doc.cutFixes;
  const was = fixesOf(old, pdf);
  const f: CutFixes = was ? { ...was, pdf, panels: [...was.panels], areas: [...was.areas], sizes: [...was.sizes], added: [...was.added], ...(was.extras ? { extras: [...was.extras] } : {}) } : noFixes(pdf);
  const out = fn(f);
  const rest = [...(old ?? []).filter((x) => x !== was), ...(isEmpty(f) ? [] : [f])];
  s.commit({ label, ops: [{ op: "docProps", before: { cutFixes: old }, after: { cutFixes: rest.length ? rest : undefined } }] });
  return { ...out, corrections: f.panels.length + f.areas.length + f.sizes.length + f.added.length };
}
/** Puts a correction in place of an older one for the same panel. */
function put(f: CutFixes, panel: string, next: (old: CutFix | undefined) => CutFix) {
  const old = f.panels.find((x) => samePanel(x.panel, panel));
  f.panels = [...f.panels.filter((x) => !samePanel(x.panel, panel)), next(old)];
}

register({
  name: "cutlist.set",
  summary: "Give panels of a cut list from a PDF their true size: single ones by panel, or all plain rectangles of one size and color by was. With type instead, say which panel type they are where several are painted in one color. The list then counts them with it, without a doubt for single ones. The PDF itself never changes.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      panel: PANEL,
      was: { description: 'Instead of panel: the size in the list that all of them have, like 60" x 8". Needs color, width and height.' },
      width: { description: "The true width (a length)." },
      height: { description: "The true height (a length)." },
      type: { type: "string", description: 'With panel: the code of its type, such as M5. Where the color key has several types in this color, it holds for the other panels of its wall that no callout settles.' },
      color: COLOR,
      pdf: PDF,
    },
    additionalProperties: false,
  },
  run(s, a) {
    const color = colorArg(a.color);
    if ((a.panel === undefined) === (a.was === undefined)) throw new CommandError("bad_args", "Give either panel or was.", { argument: "panel" });
    const type = a.type === undefined ? undefined : String(a.type).trim();
    if (type !== undefined && (!/^[A-Za-z0-9 ,.-]{1,40}$/.test(type) || a.was !== undefined)) throw new CommandError("bad_args", '"type" is the code of a panel type, such as M5, and goes with panel.', { argument: "type" });
    if (a.width === undefined && a.height === undefined && type === undefined) throw new CommandError("bad_args", "Give width, height or both, or type.", { argument: "width" });
    const size = { ...(a.width === undefined ? {} : { width: sideArg(a.width, s, "width") }), ...(a.height === undefined ? {} : { height: sideArg(a.height, s, "height") }) };
    if (a.was !== undefined) {
      const from = sizeArg(a.was, s);
      if (!color) throw new CommandError("bad_args", "was needs color: the same size can be there in another one.", { argument: "color" });
      const to: [number, number] = [size.width ?? from[0], size.height ?? from[1]];
      if (near(from, to)) throw new CommandError("bad_args", "That is the size they have.", { argument: "width" });
      return change(s, a, "Correct Panel Size", (f) => {
        f.sizes.push({ color: color!, from, to });
        return { from, to };
      });
    }
    const panels = panelsArg(a.panel);
    return change(s, a, type === undefined ? "Correct Panel Size" : "Give Panel Type", (f) => {
      for (const p of panels) {
        const i = addedAt(f, p);
        if (i >= 0 && type !== undefined) throw new CommandError("bad_args", "A panel added by hand has the color it was added with. Add it in the list of its type.", { argument: "type" });
        else if (i >= 0) f.added[i] = { ...f.added[i], ...size };
        else put(f, p, (old) => ({ panel: p, ...(old?.width ? { width: old.width } : {}), ...(old?.height ? { height: old.height } : {}), ...size, ...((type ?? old?.type) ? { type: type ?? old!.type } : {}), ...(old?.keep ? { keep: true as const } : {}), ...(color && type === undefined ? { color } : {}) }));
      }
      return { panels };
    });
  },
});

register({
  name: "cutlist.omit",
  summary: "Leave panels out of a cut list from a PDF, or with area: true the whole area each of them is in, such as the end of a wall that another sheet shows too. One that was added by hand is taken away again.",
  mutates: true,
  args: { type: "object", properties: { panel: PANEL, area: { type: "boolean", description: "true: all panels of the area." }, color: COLOR, pdf: PDF }, required: ["panel"], additionalProperties: false },
  run(s, a) {
    const panels = panelsArg(a.panel);
    const color = colorArg(a.color);
    return change(s, a, "Leave Panel Out", (f) => {
      for (const p of panels) {
        const i = addedAt(f, p);
        if (a.area) f.areas = [...f.areas.filter((x) => !samePanel(x.panel, p)), { panel: p, out: true }];
        else if (i >= 0) f.added.splice(i, 1);
        else put(f, p, () => ({ panel: p, out: true, ...(color ? { color } : {}) }));
      }
      return { panels };
    });
  },
});

register({
  name: "cutlist.keep",
  summary: "Say that panels of a cut list from a PDF are right as they are: they count, also a small bit that was left out, and are no longer marked as not sure. With area: true, count the whole area.",
  mutates: true,
  args: { type: "object", properties: { panel: PANEL, area: { type: "boolean", description: "true: count the area each of them is in." }, color: COLOR, pdf: PDF }, required: ["panel"], additionalProperties: false },
  run(s, a) {
    const panels = panelsArg(a.panel);
    const color = colorArg(a.color);
    return change(s, a, "Confirm Panel", (f) => {
      for (const p of panels) {
        if (a.area) f.areas = [...f.areas.filter((x) => !samePanel(x.panel, p)), { panel: p, out: false }];
        else if (addedAt(f, p) < 0) put(f, p, (old) => ({ panel: p, ...(old?.width ? { width: old.width } : {}), ...(old?.height ? { height: old.height } : {}), keep: true, ...(old?.type ? { type: old.type } : {}), ...(color ? { color } : {}) }));
      }
      return { panels };
    });
  },
});

register({
  name: "cutlist.add",
  summary: "Add a panel that a cut list from a PDF missed: in a box on the page, measured from it when no size is given, or around a point with width and height.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      page: { type: "integer", minimum: 1 },
      color: COLOR,
      box: { description: "Left, bottom, right and top, in points of the page from its lower left: [x1, y1, x2, y2]." },
      at: { description: "Instead of box: its middle, x and y." },
      width: { description: "The true width (a length)." },
      height: { description: "The true height (a length)." },
      pdf: PDF,
    },
    required: ["page", "color"],
    additionalProperties: false,
  },
  run(s, a) {
    const size = { ...(a.width === undefined ? {} : { width: sideArg(a.width, s, "width") }), ...(a.height === undefined ? {} : { height: sideArg(a.height, s, "height") }) };
    const [box, at] = [pointsArg(a.box, 4, "box") as CutAdd["box"], pointsArg(a.at, 2, "at") as CutAdd["at"]];
    if (!box === !at) throw new CommandError("bad_args", "Give either box or at.", { argument: "box" });
    if (box && !(box[2] - box[0] > 0.5 && box[3] - box[1] > 0.5)) throw new CommandError("bad_args", '"box" must be left, bottom, right, top.', { argument: "box" });
    if (at && !(size.width && size.height)) throw new CommandError("bad_args", "at needs width and height.", { argument: "at" });
    const add: CutAdd = { page: a.page as number, color: colorArg(a.color)!, ...(box ? { box } : { at }), ...size };
    const panel = panelAt(add.page, middleOf(add));
    return change(s, a, "Add Panel", (f) => {
      if (addedAt(f, panel) >= 0) throw new CommandError("bad_args", "A panel was already added there. Change it with cutlist.set.", { argument: "box" });
      f.added.push(add);
      return { panel };
    });
  },
});

register({
  name: "cutlist.site",
  summary: "What was measured on site for a cut list from a PDF, with how much larger or smaller each panel gets by it. It replaces all that was there; an empty list takes everything back. `tcad job folder --measured --take` and Arrange \u25b8 Cut List from PDF work it out, and which panels take up a difference is for a person to decide.",
  mutates: true,
  args: { type: "object", properties: { site: { type: "array", items: { type: "object" }, description: "One entry for each length: no (3 is S-3), page, side (width or height), from, to and at (its place in points of the page), measured in mm, and when they are known opening: true, instead (mm the drawing says between those points), who (first, last, both, all, joints, or places of panels) and moves ([panel, mm] pairs)." }, pdf: PDF }, required: ["site"], additionalProperties: false },
  run(s, a) {
    const site = (a.site as unknown[]).map((x) => {
      const q = readSite(x);
      if (!q) throw new CommandError("bad_args", "Every entry of site needs no, page, side, from, to, at and measured.", { argument: "site" });
      // A saved file drops what it can't read. Here that would lose a decision without a word.
      const given = x as { who?: unknown; moves?: unknown; opening?: unknown };
      if (given.who !== undefined && q.who === undefined) throw new CommandError("bad_args", "who must be first, last, both, all, joints, or places of panels.", { argument: "site" });
      if (given.opening !== undefined && typeof given.opening !== "boolean") throw new CommandError("bad_args", "opening must be true or false.", { argument: "site" });
      if (given.moves !== undefined && (!Array.isArray(given.moves) || (q.moves?.length ?? 0) !== given.moves.length)) throw new CommandError("bad_args", "moves must be pairs of a panel and mm, and needs who.", { argument: "site" });
      return q;
    });
    if (new Set(site.map((q) => q.no)).size < site.length) throw new CommandError("bad_args", "Two entries of site have the same number.", { argument: "site" });
    return change(s, a, "Measured on Site", (f) => {
      if (site.length) f.site = site;
      else delete f.site;
      return { measured: site.length };
    });
  },
});

register({
  name: "cutlist.clear",
  summary: "Take corrections of a cut list back: those of panels, those made with was, or all of them (folded edges, waste and the sheet size stay, and what was measured on site; cutlist.extra and cutlist.site clear those). The list then shows again what was read from the PDF.",
  mutates: true,
  args: { type: "object", properties: { panel: PANEL, was: { description: "Corrections of all panels of one size: the size from before or after." }, all: { type: "boolean" }, pdf: PDF }, additionalProperties: false },
  run(s, a) {
    if ([a.panel, a.was, a.all || undefined].filter((v) => v !== undefined).length !== 1) throw new CommandError("bad_args", "Give one of panel, was and all: true.", { argument: "panel" });
    const panels = a.panel === undefined ? [] : panelsArg(a.panel);
    const was = a.was === undefined ? null : sizeArg(a.was, s);
    return change(s, a, "Clear Corrections", (f) => {
      const count = () => f.panels.length + f.areas.length + f.sizes.length + f.added.length;
      const before = count();
      if (a.all) Object.assign(f, { ...noFixes(f.pdf), ...(f.extras ? { extras: f.extras } : {}) });
      const free = (x: { panel: string }) => !panels.some((p) => samePanel(p, x.panel));
      [f.panels, f.areas] = [f.panels.filter(free), f.areas.filter(free)];
      f.added = f.added.filter((x) => free({ panel: panelAt(x.page, middleOf(x)) }));
      if (was) f.sizes = f.sizes.filter((x) => !near(x.from, was) && !near(x.to, was));
      if (count() === before) throw new CommandError("not_found", "There is no such correction.");
      return { cleared: before - count() };
    });
  },
});

const EDGE = "What this folded edge adds to the sheet (a length with its unit).";
register({
  name: "cutlist.extra",
  summary: "Folded edges, waste, the size of a full sheet, edge profile and fasteners for a cut list from a PDF, as whoever gave the job said. The list then has the cut size beside the face size, the material with waste, and how many full sheets to buy with how the pieces lie on them. Never guess them: without this command the list says that nobody gave them. 0 means none.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      color: { type: "string", description: "The type and color it is for, by words of its name in the color key, or #rrggbb. Default: every one that has none of its own." },
      fold: { description: 'What a folded edge adds to the sheet on every side of the face, with its unit: 1" or 25mm. left, right, top and bottom go before it.' },
      left: { description: EDGE },
      right: { description: EDGE },
      top: { description: EDGE },
      bottom: { description: EDGE },
      second: { description: 'What a second fold adds to that, inward behind the face, on every side that folds: with fold 1" and second 1/2" the sheet is 1 1/2" larger on each side. Only when whoever gave the job says that edges fold twice. secondLeft and so on go before it.' },
      ...Object.fromEntries(SIDES.map((k) => [SECOND[k], { description: `The second fold at the ${k} only. 0: that side folds once.` }])),
      bend: { description: "What one fold takes off the length, from the shop's test bend, with its unit. The folded edges are given with it taken off already; it only moves the grooves in the cutting files, half of it into the face." },
      waste: { description: "Waste in percent, added to the material." },
      sheet: { description: 'The size of a full sheet of material, with its unit, like 48" x 96". The list then says how many are needed.' },
      gap: { description: 'Room for the cutter between two pieces on a sheet, with its unit. Without it 1/4" (6 mm) is assumed, and the list says so.' },
      margin: { description: 'What is trimmed off each edge of a full sheet, or stays free there, with its unit. Edges that differ: one amount for all and then those that differ, like 1/4", top=1/2"; left and right are the short ends of a sheet, top and bottom its long edges. Without it nothing is, and the list says that this is still open. 0 only when whoever gave the job says so.' },
      turn: { type: "boolean", description: "true: pieces may lie turned by a quarter on the sheet. Only when the finish has no direction. Without it they all lie the same way." },
      profile: { description: "Edges that get a metal profile of their own on every panel: all, none, sides, or some of left, right, top and bottom. shared: one in the joint for two panels, which is not counted. Only as whoever gave the job says." },
      profileLength: { description: "How long the profiles are that are bought, with its unit, like 24'. The list then says how many." },
      fasteners: { description: "Edges with clips, screws or rivets: all, none, sides, or some of left, right, top and bottom. They are counted once fastenerSpacing and fastenerEnd are given too." },
      fastenerSpacing: { description: 'How far apart fasteners are at most, with its unit, like 16". From the maker of the panel system or the engineer, never a usual amount.' },
      fastenerEnd: { description: 'How far the first and the last fastener of an edge are from its corners, with its unit, like 2".' },
      notches: { description: "out: profile and fasteners leave out the edges along notches and slants. in: they are counted, as without this. Only as whoever gave the job says." },
      clear: { type: "boolean", description: "true: first forget what was given before for this color, or without color for every one." },
      pdf: PDF,
    },
    additionalProperties: false,
  },
  run(s, a) {
    const color = colorArg(a.color);
    const waste = a.waste === undefined ? undefined : wasteArg(a.waste);
    const bend = a.bend === undefined ? undefined : bendArg(a.bend);
    const given = foldsGiven(a) || ["sheet", "gap", "margin", "turn"].some((k) => a[k] !== undefined) || waste !== undefined || bend !== undefined || HARDWARE_KEYS.some((k) => a[k] !== undefined);
    if (!given && !a.clear) throw new CommandError("bad_args", "Give fold, left, right, top, bottom, second, bend, waste, sheet, profile or fasteners, or clear: true.", { argument: "fold" });
    const mine = (e: CutExtra) => e.color?.toLowerCase() === color?.toLowerCase();
    return change(s, a, "Folded Edges, Waste and Sheets", (f) => {
      const old = f.extras?.find(mine);
      if (a.clear && !old && !given) throw new CommandError("not_found", color ? "Nothing was given for this color by itself. Without color, what was given for every color is cleared." : "Nothing was given for every color.");
      const was = a.clear ? undefined : old;
      const fold = foldsArg(a, was?.fold) ?? was?.fold;
      const percent = waste ?? was?.waste;
      const takes = bend ?? was?.bend;
      const stock = stockArg(a, was?.stock) ?? was?.stock;
      const hardware = hardwareArg(a, was?.hardware) ?? was?.hardware;
      const next: CutExtra = { ...(color ? { color } : {}), ...(fold ? { fold } : {}), ...(takes === undefined ? {} : { bend: takes }), ...(percent === undefined ? {} : { waste: percent }), ...(stock ? { stock } : {}), ...(hardware ? { hardware } : {}) };
      const all = [...(f.extras ?? []).filter((e) => !mine(e)), ...(fold || stock || hardware || percent !== undefined || takes !== undefined ? [next] : [])];
      if (all.length) f.extras = all;
      else delete f.extras;
      return { extra: next };
    });
  },
});

/** A counted list from outside: checked as far as the drawing depends on it. */
function listArg(v: unknown, sheets: unknown): { list: CutList; pages: CutPageSize[] } {
  const l = v as CutList;
  const num = (...n: unknown[]) => n.every((x) => typeof x === "number" && Math.abs(x) < 1e6);
  const points = (r: unknown) => Array.isArray(r) && r.length > 2 && r.length < 10_000 && r.every((p) => p && num(p.x, p.y));
  const pages = sheets as CutPageSize[];
  const ok =
    l && typeof l === "object" && (l.units === "in" || l.units === "mm") && Array.isArray(l.pieces) && l.pieces.length < 50_000 && Array.isArray(l.scales) && Array.isArray(pages) && pages.every((p) => p && num(p.page, p.width, p.height) && p.width > 0 && p.height > 0) &&
    l.scales.every((s) => s && num(s.page, s.scale) && s.scale > 0) &&
    l.pieces.every((p) => p && typeof p.key === "string" && placeOf(p.key) && typeof p.id === "string" && num(p.page, p.width, p.height) && p.box && num(p.box.minX, p.box.minY, p.box.maxX, p.box.maxY) && points(p.shape) && (p.angle === undefined || num(p.angle)) && (p.doubt === undefined || typeof p.doubt === "string") && (p.out || (l.scales.some((s) => s.page === p.page) && pages.some((s) => s.page === p.page))));
  if (!ok) throw new CommandError("bad_args", "Give pdf and color: the name of a PDF file, and the type and color to count. (list is filled in from them.)", { argument: "pdf" });
  return { list: l, pages };
}

register({
  name: "cutlist.draw",
  summary:
    "Put the panels of a cut list on the drawing: every counted panel of one type and color of a PDF as a closed outline at true size with its number, where the sheet shows it, pages side by side. Holes can then be put on them (holes.copy), and panels.cut makes the cutting files and a cutting list from the same panels and numbers. From then on `tcad cutlist` with this drawing keeps these numbers. After a correction, draw them again with replace: a panel keeps its number while its size stays, and holes stay where they are. Use a drawing for each color, as numbers start again at P-1.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      pdf: { description: "The PDF, by file name, on the command line. Default: the one behind the drawing, or the only one with corrections." },
      color: COLOR,
      pages: { description: "Only these pages, like 2,4. Default: all. Numbers follow the sizes of all pages counted, so count the same pages for the list." },
      scale: { type: "number", exclusiveMinimum: 0, description: "Model mm per mm of paper. Default: what the written sizes of each page say." },
      skip: { description: "Letters of areas to leave out." },
      keep: { description: "Letters of areas to count although they were left out by themselves." },
      prefix: { type: "string", description: 'What numbers begin with. Default "P-".' },
      replace: { type: "boolean", description: "Draw the panels of this color anew, after corrections." },
      list: { type: "object", description: "Filled in from pdf; leave it out." },
      sheets: { type: "array", items: { type: "object" }, description: "Filled in from pdf; leave it out." },
      picture: { type: "object", description: "Filled in from pdf; leave it out." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { list, pages } = listArg(a.list, a.sheets);
    const color = colorArg(a.color);
    if (!color) throw new CommandError("bad_args", "Say which type and color with color.", { argument: "color" });
    const pdf = pdfOf(s.doc, a.pdf);
    const picture = a.picture as { image?: unknown; paper?: unknown; lines?: unknown; pdf?: unknown } | undefined;
    const size = picture && typeof picture.image === "string" && picture.image.length <= MAX_IMAGE ? imageSize(picture.image) : null;
    const source = readSource(picture?.pdf);
    if (picture && (!size || !source || !(typeof picture.paper === "number" && picture.paper > 0 && picture.paper < 1e4))) throw new CommandError("bad_args", "The picture of the page is damaged.", { argument: "picture" });
    const lines = readPacked(picture?.lines);
    const behind = picture && !s.doc.underlay ? { ...size!, paper: picture.paper as number, pdf: source!, ...(lines ? { lines } : {}) } : undefined;
    try {
      const r = drawCutList(s.doc, s.index.ctx ?? {}, list, { pdf, color, pages, replace: a.replace === true, ...(behind ? { behind } : {}) }, newId);
      const ops = r.ops.map((o) => (behind && o.op === "docProps" ? { ...o, before: { ...o.before, underlayImage: s.doc.underlayImage }, after: { ...o.after, underlayImage: picture!.image as string } } : o));
      s.commit({ label: "Cut List on Drawing", ops });
      const say = (mm: number) => lengthText(mm, list.units);
      const kinds = new Map<string, { id: string; piece: CutList["pieces"][number]; count: number }>();
      for (const { piece } of r.panels) kinds.set(piece.id, { id: piece.id, piece, count: (kinds.get(piece.id)?.count ?? 0) + 1 });
      const unsure = r.panels.filter(({ piece }) => piece.doubt).length;
      return {
        color,
        panels: r.panels.length,
        numbers: kinds.size,
        ...(r.removed ? { removed: r.removed } : {}),
        pages: [...new Set(r.panels.map(({ piece }) => piece.page))],
        sizes: [...kinds.values()].sort((p, q) => p.id.localeCompare(q.id, "en", { numeric: true })).map(({ id, piece, count }) => ({ panel: id, width: say(piece.width), height: say(piece.height), count })),
        ...(unsure ? { unsure } : {}),
        ...(r.notes.length ? { check: r.notes.map((n) => `${n.text} (${n.panels.slice(0, 20).join(", ")}${n.panels.length > 20 ? " and more" : ""})`) } : {}),
      };
    } catch (e) {
      if (e instanceof CutDrawProblem) throw new CommandError("no_result", e.message);
      throw e;
    }
  },
});

register({
  name: "cutlist.fixes",
  summary: "The corrections to cut lists from PDFs that this drawing keeps, the folded edges, waste and sheet sizes given for them, and what was measured on site, by PDF.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => ({ pdfs: (s.doc.cutFixes ?? []).map((f) => ({ pdf: f.pdf.name, panels: f.panels, areas: f.areas, sizes: f.sizes, added: f.added.map((x) => ({ panel: panelAt(x.page, middleOf(x)), ...x })), ...(f.extras ? { extras: f.extras } : {}), ...(f.site ? { site: f.site } : {}) })) }),
});
