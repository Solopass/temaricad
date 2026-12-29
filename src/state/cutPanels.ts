// The panels of a cut list as objects of the drawing: closed outlines at true size with their numbers, where the PDF shows them.
// From there on the drawing is what counts: holes are put on these panels, the cutting files are made from them, and a list
// that is counted again (`numbersOn`) takes its numbers from them. So the three can't disagree.
import { type CutExtra, type CutFixes, type CutFold, type CutStock, SIDES, placeOf, samePanel } from "../kernel/cutFixes";
import { MARK } from "../kernel/panelNumber";
import type { PrimContext } from "../kernel/prims";
import { POINT_MM } from "../kernel/sheetPage";
import type { CadDocument, Entity, Id, Layer, PolylineEntity, TextEntity } from "../kernel/types";
import { type Underlay, printedAt, underlayBox } from "../kernel/underlay";
import type { Vec2 } from "../kernel/vec";
import { type CutList, type CutNumber, type CutPage, type CutPiece, colorNamed, framed } from "./cutList";
import { numberAt } from "./cutListFiles";
import type { Op } from "./ops";
import { READ_TAG, type HolePanel, findHoles } from "./panelHoles";
import type { OpenPdf } from "./pdfFile";

/** Between two pages side by side, mm of the building. */
const PAGE_GAP = 2000;

/** What a panel's outline remembers, as names on it. Names can't have commas in them, so another sign that looks like one stands for it. */
const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300).replace(/,/g, "\u201a");
const placeTag = (key: string) => `place ${clean(key)}`;
const [PDF_TAG, COLOR_TAG, CHECK_TAG] = ["from pdf ", "color ", "check: "];
export interface PanelOrigin {
  /** "page:x,y", as the cut list and its corrections name it. */
  key: string;
  /** The fingerprint of the PDF. */
  print: string;
  /** The PDF as corrections name it. */
  pdf: { name: string; bytes: number; print: string };
  /** What the list calls the type and color. */
  color: string;
  /** Why it is not certain. */
  doubt?: string;
}
/** Where a panel came from, when a cut list put it on the drawing. */
export function originOf(e: Entity): PanelOrigin | null {
  const say = (start: string) => e.tags?.find((t) => t.startsWith(start))?.slice(start.length).replace(/\u201a/g, ",");
  const [place, from, color, doubt] = [say("place "), say(PDF_TAG)?.match(/^([0-9a-f]{16}) (\d+) (.+)$/), say(COLOR_TAG), say(CHECK_TAG)];
  if (!place || !placeOf(place) || !from || !color) return null;
  return { key: place, print: from[1], pdf: { name: from[3], bytes: Number(from[2]), print: from[1] }, color, ...(doubt ? { doubt } : {}) };
}
/** The same words for a color, however it was typed. */
const sameColor = (a: string, b: string) => clean(a).toLowerCase() === clean(b).toLowerCase();

/** The panels on the drawing that came from one color of one PDF. */
const panelsFrom = (panels: HolePanel[], print: string, color: string) =>
  panels.flatMap((panel) => {
    const from = originOf(panel.e);
    return from && from.print === print && sameColor(from.color, color) ? [{ panel, from }] : [];
  });

/** The numbers that the panels of this color have on the drawing, for a list that is counted again. */
export function numbersOn(doc: CadDocument, print: string, color: string, ctx?: PrimContext): CutNumber[] {
  if (!doc.entities.some((e) => originOf(e)?.print === print)) return [];
  return panelsFrom(findHoles(doc, ctx).panels, print, color).flatMap(({ panel, from }) => {
    if (!panel.mark) return [];
    const { frame } = framed(panel.rings[0]);
    return [{ key: from.key, id: panel.mark, width: frame.w, height: frame.h }];
  });
}

export interface CutPageSize {
  page: number;
  /** Points. */
  width: number;
  height: number;
}
export interface DrawCutOptions {
  pdf: CutFixes["pdf"];
  color: string;
  pages: CutPageSize[];
  /** Draw the panels of this color anew. Holes stay where they are. */
  replace?: boolean;
  /** The picture of the page, to put it behind the drawing. Only with one page. */
  behind?: Omit<Underlay, "at" | "size" | "fade"> & { paper: number };
}
export interface DrawnCut {
  ops: Op[];
  panels: { piece: CutPiece; id: Id }[];
  removed: number;
  /** What to look at after drawing them anew: panels whose holes no longer fit. */
  notes: { text: string; panels: string[] }[];
}
export class CutDrawProblem extends Error {}

/** What cutlist.draw takes for a list that was counted in the app. A single page is put behind an empty drawing as well. */
export async function drawArgs(list: CutList, color: string, pages: CutPage[], pdf: CutFixes["pdf"], open: () => Promise<OpenPdf>): Promise<Record<string, unknown>> {
  const on = [...new Set(list.pieces.filter((p) => !p.out).map((p) => p.page))];
  const args = { list, color, pdf, sheets: pages.map((p) => ({ page: p.page, width: p.sheet.width, height: p.sheet.height })) };
  if (on.length !== 1) return args;
  const { image, paper, lines } = await (await open()).read(on[0]);
  return { ...args, picture: { image, paper, ...(lines ? { lines } : {}), pdf: { ...pdf, page: on[0] } } };
}

/** What to draw for the counted panels of a list. */
export function drawCutList(doc: CadDocument, ctx: PrimContext, list: CutList, o: DrawCutOptions, newId: (kind?: string) => Id): DrawnCut {
  const pieces = list.pieces.filter((p) => !p.out);
  if (!pieces.length) throw new CutDrawProblem("The list has no panels.");
  if (!pieces.every((p) => MARK.test(p.id))) throw new CutDrawProblem(`"${pieces.find((p) => !MARK.test(p.id))!.id}" can't be a panel number on the drawing. Use a prefix of up to four letters and a dash, such as P-.`);
  const old = findHoles(doc, ctx).panels;
  const before = panelsFrom(old, o.pdf.print, o.color);
  if (before.length && !o.replace) throw new CutDrawProblem(`The panels of ${o.color} are on the drawing already (${before.length}). Say to replace them, or undo first.`);
  const mine = new Set(before.map(({ panel }) => panel));
  // Numbers start again for every color, so two colors in one drawing would share them.
  const marks = new Set(pieces.map((p) => p.id.toUpperCase()));
  const taken = old.filter((p) => !mine.has(p) && p.mark && marks.has(p.mark.toUpperCase()));
  if (taken.length) throw new CutDrawProblem(`Other panels on this drawing have these numbers already, such as ${taken[0].mark}${originOf(taken[0].e) ? ` of ${originOf(taken[0].e)!.color}` : ""}. Use a new drawing for each color, or give another prefix.`);
  const gone = new Set<Id>(before.flatMap(({ panel: p }) => [p.e.id, ...(p.label?.tags?.includes(READ_TAG) ? [p.label.id] : [])]));
  const held = new Set(doc.layers.filter((l) => l.locked).map((l) => l.id));
  if (doc.entities.some((e) => gone.has(e.id) && (e.locked || held.has(e.layerId)))) throw new CutDrawProblem("Some of these panels are locked. Unlock them first.");

  // ---- Where each page goes: on the PDF behind the drawing, else side by side ----
  const used = list.scales.filter((s) => pieces.some((p) => p.page === s.page));
  const sizeOf = (page: number) => o.pages.find((p) => p.page === page) ?? { page, width: 0, height: 0 };
  let under = doc.underlay;
  const isBehind = (page: number) => under?.pdf?.print === o.pdf.print && under.pdf.page === page;
  const { behind } = o;
  if (!under && behind && used.length === 1) under = { ...behind, at: { x: 0, y: 0 }, size: behind.paper * used[0].scale, fade: 0.5 };
  const place = new Map<number, { k: number; at: Vec2 }>();
  let right = under ? underlayBox(under).maxX + PAGE_GAP : 0;
  const floor = under ? underlayBox(under).minY : 0;
  for (const { page, scale } of used) {
    const size = sizeOf(page);
    if (under && isBehind(page)) {
      if (Math.abs(printedAt(under)! / scale - 1) > 0.002) throw new CutDrawProblem(`The PDF lies behind the drawing at 1:${+printedAt(under)!.toFixed(2)}, but its written sizes fit 1:${+scale.toFixed(2)}. Change its scale first, so that the panels land on it.`);
      const box = underlayBox(under);
      place.set(page, { k: POINT_MM * scale, at: { x: box.minX, y: box.maxY - size.height * POINT_MM * scale } });
    } else {
      place.set(page, { k: POINT_MM * scale, at: { x: right, y: floor } });
      right += size.width * POINT_MM * scale + PAGE_GAP;
    }
  }

  // ---- Panels ----
  const ops: Op[] = [];
  const layers = [...doc.layers];
  const layer = (name: string, scale: number, look: Partial<Layer>): Id => {
    const there = layers.find((l) => l.name === name && !l.locked && !l.frozen && l.visible && l.scale === scale);
    if (there) return there.id;
    let free = name;
    for (let i = 2; layers.some((l) => l.name === free); i++) free = `${name} ${i}`;
    const l: Layer = { id: newId("layer"), name: free, visible: true, locked: false, scale, ...look };
    ops.push({ op: "layer", before: null, after: l, index: layers.length });
    layers.push(l);
    return l.id;
  };
  // One scale for all pages, as their true scales differ by a hair.
  const written = Math.max(1, Math.round(used[0].scale));
  const [outlines, numbers] = [layer("Panels", written, { color: "#2b6cb0" }), layer("Panel numbers", written, { color: "#2b6cb0" })];
  const added: Entity[] = [];
  const drawn = pieces.map((piece) => {
    const { k, at } = place.get(piece.page)!;
    const c = { x: at.x + ((piece.box.minX + piece.box.maxX) / 2) * k, y: at.y + ((piece.box.minY + piece.box.maxY) / 2) * k };
    // True size, turned as it lies on the page, around its middle there.
    const [cos, sin] = [Math.cos(piece.angle ?? 0), Math.sin(piece.angle ?? 0)];
    const turned = piece.shape.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
    const [xs, ys] = [turned.map((p) => p.x), turned.map((p) => p.y)];
    const m = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const points = turned.map((p) => ({ x: p.x - m.x + c.x, y: p.y - m.y + c.y }));
    const id = newId("panel");
    const outline: PolylineEntity = { id, kind: "polyline", layerId: outlines, closed: true, points, tags: [READ_TAG, placeTag(piece.key), `${PDF_TAG}${o.pdf.print} ${o.pdf.bytes} ${clean(o.pdf.name)}`, `${COLOR_TAG}${clean(o.color)}`, ...(piece.doubt ? [`${CHECK_TAG}${clean(piece.doubt)}`] : [])] };
    const n = numberAt({ id: piece.id, ring: points.map((p) => ({ x: (p.x - at.x) / k, y: (p.y - at.y) / k })) });
    const h = n.h * k;
    const text: TextEntity = { id: newId("text"), kind: "text", layerId: numbers, text: piece.id, height: h / written, rotation: n.angle, align: "center", position: { x: at.x + n.at.x * k + 0.36 * h * Math.sin(n.angle), y: at.y + n.at.y * k - 0.36 * h * Math.cos(n.angle) }, tags: [READ_TAG] };
    added.push(outline, text);
    return { piece, id };
  });
  ops.push(...doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((x) => gone.has(x.entity.id)).reverse());
  ops.push(...added.map((entity, n) => ({ op: "add" as const, entity, index: doc.entities.length - gone.size + n })));
  if (under !== doc.underlay) ops.push({ op: "docProps", before: { underlay: doc.underlay }, after: { underlay: under } });

  // ---- Holes that were on the old ones ----
  const notes: DrawnCut["notes"] = [];
  const drilled = before.filter(({ panel }) => panel.holes.length);
  const lost = drilled.filter(({ from }) => !pieces.some((p) => samePanel(p.key, from.key)));
  const changed = drilled.filter(({ panel, from }) => {
    const p = pieces.find((q) => samePanel(q.key, from.key));
    const { frame } = framed(panel.rings[0]);
    return p && (Math.abs(frame.w - p.width) > 0.5 || Math.abs(frame.h - p.height) > 0.5);
  });
  if (lost.length) notes.push({ text: "These panels are no longer in the list, but their holes are still on the drawing. Delete the holes.", panels: lost.map(({ panel }) => panel.name) });
  if (changed.length) notes.push({ text: "These panels have another size now, and their holes were left where they were. Copy the holes onto them again.", panels: changed.map(({ from }) => pieces.find((p) => samePanel(p.key, from.key))!.id) });
  return { ops, panels: drawn, removed: gone.size, notes };
}

/** What was said about the folded edges of a panel on the drawing: what each side adds, "none" when there are none, or null when nobody said. */
export function foldsOf(doc: CadDocument, e: Entity): { fold: CutFold; bend?: number } | "none" | null {
  const from = originOf(e);
  return foldsFor(doc, from?.print ?? doc.underlay?.pdf?.print, from?.color);
}
/** What was said about cutting one color of a PDF, the most particular first. */
function extrasFor(doc: CadDocument, print: string | undefined, color: string | undefined): CutExtra[] {
  const extras = (print ? doc.cutFixes?.find((f) => f.pdf.print === print)?.extras : undefined) ?? [];
  // A color without a name is known by its value, which colorNamed can't find among names.
  const same = (x: string) => sameColor(x.replace(/^#/, ""), color!.replace(/^#/, ""));
  const own = color ? extras.filter((x) => x.color && (same(x.color) || colorNamed([{ name: color, rgb: [0, 0, 0], spread: 0 }], x.color).some((c) => c.name))) : [];
  return [...own.reverse(), ...extras.filter((x) => !x.color)];
}
/** The full sheet that panels of a color are cut from, when somebody said. */
export const stockFor = (doc: CadDocument, print: string | undefined, color: string | undefined): CutStock | undefined => extrasFor(doc, print, color).find((x) => x.stock)?.stock;
/** The same as foldsOf for a color of a PDF. */
export function foldsFor(doc: CadDocument, print: string | undefined, color: string | undefined): { fold: CutFold; bend?: number } | "none" | null {
  const given = extrasFor(doc, print, color);
  const fold = given.find((x) => x.fold)?.fold;
  const bend = given.find((x) => x.bend !== undefined)?.bend;
  return fold ? (SIDES.some((k) => fold[k]) ? { fold, ...(bend === undefined ? {} : { bend }) } : "none") : null;
}
