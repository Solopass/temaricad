// The two files of a cut list: a spreadsheet to order from, and the PDF with every counted panel colored and numbered the same.
import { type PanelMaterial, inWeight, materialOf, sizeKilos, weightUnit } from "../kernel/panelWeight";
import { openPage } from "../io/pdfStamp";
import { plotOver } from "../io/pdfPlotter";
import { n } from "../io/pdfWriter";
import type { Mark } from "../io/plot";
import { type Cell, type Sheet, writeXlsx } from "../io/xlsx";
import type { StockList } from "./cutStock";
import { depthIn } from "../kernel/panelShape";
import { lengthText, spotIn } from "../kernel/readPanels";
import { pointInRing, ringArea } from "../kernel/regionOps";
import { POINT_MM } from "../kernel/sheetPage";
import { textWidth } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import { type PanelState, STATES, stateName } from "./openQuestions";
import { type CutList, type CutLists, type CutPiece, areaText, foldText, inArea } from "./cutList";
import { edgeCells, edgeHeads } from "./edgeParts";
import { onSheet, sheetText, stockOf, usedOf } from "./cutStock";

/** Shown and saved wherever a list is made. */
export const CUT_WARNING = "No professional has checked this list. Compare it with the sheets before anyone orders or cuts.";
export const PAINTS = ["#ff9f1c", "#2ec4b6", "#7aa6ff", "#ff6b8b", "#9bd24a", "#c08cff", "#ffd23f", "#5fc8f0"];
const TEXT = "#0b2e83";
/** The outline of a panel that is not certain. */
export const UNSURE = "#d6001c";

/** The color a size has on the marked PDF. */
export function sizePaint(list: Pick<StockList, "sizes">, id: string): string {
  return PAINTS[Math.max(0, list.sizes.findIndex((s) => s.id === id)) % PAINTS.length];
}

const sum = (i: number, rows: Cell[][], digits = 2): Cell => (rows.length ? { sum: [2, rows.length + 1], value: +rows.reduce((s, r) => s + (r[i] as number), 0).toFixed(digits) } : 0);
const unitOf = (list: CutList) => (list.units === "in" ? "sq ft" : "m²");

function weightCell(list: CutList, name: string): Cell {
  const material = materialOf(name, list.said);
  return material ? +inWeight(listWeight(list, material).all, list.units).toFixed(1) : null;
}

/** The rows of one type and color, for every tab. */
function rowsOf(list: CutList, name: string) {
  const say = (mm: number) => lengthText(mm, list.units);
  const inch = list.units === "in";
  const size = (mm: number) => +(inch ? mm / 25.4 : mm).toFixed(3);
  const round = (mm2: number) => +inArea(mm2, list.units).toFixed(2);
  const sizes: Cell[][] = list.sizes.map((s) => [s.id, s.type ? `${s.type}, of ${name}` : name, s.count, say(s.width), say(s.height), say(s.cutWidth), say(s.cutHeight), size(s.width), size(s.height), size(s.cutWidth), size(s.cutHeight), round(s.face), round(s.face * s.count), round(s.cover), round(s.cutWidth * s.cutHeight * s.count), s.words || "rectangle", s.written === "on site" ? "measured on site" : s.written === "by hand" ? "given by hand" : s.written === "written" ? "written on the sheet" : s.written === "drawn" ? "measured from the lines" : `${s.written}, the other measured`, s.areas.map(([a, k]) => `${a}: ${k}`).join(", "), s.unsure || null]);
  // Every piece that is not certain, on its own line.
  const unsure: Cell[][] = list.pieces.filter((p) => p.doubt && !list.areas.find((a) => a.letter === p.area)?.out).map((p) => [p.id || "not counted", p.page, p.area, say(p.width), say(p.height), p.doubt!]);
  // And every one that someone changed.
  const hand: Cell[][] = list.pieces.filter((p) => p.hand).map((p) => [p.id || "not counted", p.page, p.area, say(p.width), say(p.height), p.hand === "size" ? `size given by hand, read as ${p.read!.map(say).join(" x ")}` : { added: "added by hand", out: "left out by hand", right: "confirmed by hand" }[p.hand!]]);
  // Every place where the sheet contradicts itself, to send back as questions.
  const differ: Cell[][] = list.differ.map((d) => [d.id, d.pieces.length, d.page, d.area, d.side, say(d.written), say(d.drawn), say(d.used), d.why]);
  const areas: Cell[][] = list.areas.filter((a) => a.pieces).map((a) => [a.letter, a.page, a.out ? "no" : "yes", a.out ? 0 : a.pieces, a.out ? 0 : round(a.face), a.title ?? null, a.why ?? (a.out ? "left out by hand" : "")]);
  const checks: Cell[][] = [...list.scales.map((s): Cell[] => [s.page, `Read at a scale of 1:${+s.scale.toFixed(1)}.`]), [null, list.joint ? `Joint between panels: ${say(list.joint)}, measured. Wall covered counts half of the joint on every side of a panel.` : "No joint between panels was found."], ...list.checks.map((c): Cell[] => [c.page ?? null, c.text])];
  const stock = stockOf(list);
  const sheets: Cell[][] = stock ? [...stock.layouts.map((l, i): Cell[] => [i + 1, l.times, l.places.length, +(100 * usedOf(stock, l)).toFixed(1), onSheet(stock, l)]), ...stock.notes.map((s): Cell[] => [null, null, null, null, s])] : [];
  const edges: Cell[][] = list.sizes.map((s) => [s.id, s.count, ...edgeCells(list, s.id), ...edgeCells(list, s.id, s.count)]);
  const material = materialOf(name, list.said);
  // Two cells at the end of every size's row: one panel, and all of that size.
  if (material) for (const [i, s] of list.sizes.entries()) sizes[i].push(...[1, s.count].map((k) => +inWeight(sizeKilos(s, material) * k, list.units).toFixed(1)));
  else for (const row of sizes) row.push(null, null);
  checks.push([null, material ? `Weights are estimates for handling: ${material.words} at ${+inWeight(list.units === "in" ? material.kgm2 * 0.09290304 : material.kgm2, list.units).toFixed(2)} ${weightUnit(list.units)} per ${unitOf(list)}, from the cut sizes, without frames, clips or fasteners.${list.fold ? "" : " Folded edges were not given, so they are not in the weight."}` : NO_MATERIAL]);
  return { sizes, unsure, differ, hand, areas, checks, stock, sheets, edges };
}
export const NO_MATERIAL = 'Weights were not estimated: the name of this color does not say what the panels are made of. Put ACM or phenolic in the name.';
/** All panels of a list, and the heaviest one, kg. */
export function listWeight(list: CutList, material: PanelMaterial) {
  const each = list.sizes.map((s) => sizeKilos(s, material));
  return { all: list.sizes.reduce((t, s, i) => t + each[i] * s.count, 0), heaviest: Math.max(0, ...each) };
}
function sizeTab(tab: string, list: CutList, rows: Cell[][]): Sheet {
  const [unit, area] = [list.units === "in" ? "in" : "mm", unitOf(list)];
  // In the heading, where whoever cuts looks.
  const cut = list.fold ? "" : ", no folds given";
  const totals: Cell[][] = [["Total", null, sum(2, rows, 0), null, null, null, null, null, null, null, null, null, sum(12, rows), sum(13, rows), sum(14, rows)]];
  if (list.waste !== null) totals.push([`Material with ${list.waste}% waste`, null, null, null, null, null, null, null, null, null, null, null, null, null, +inArea(list.order, list.units).toFixed(2)]);
  const heavy = weightUnit(list.units);
  const weighed = rows.some((r) => r[19] !== null);
  totals[0].push(null, null, null, null, null, weighed ? sum(20, rows, 1) : null);
  return { name: tab, widths: [12, 26, 10, 14, 14, 14, 14, 11, 11, 11, 11, 11, 12, 16, 14, 44, 26, 30, 10, 20, 20], total: totals.length, rows: [["Panel #", "Type and color", "Quantity", "Face width", "Face height", `Cut width${cut}`, `Cut height${cut}`, `Face width, ${unit}`, `Face height, ${unit}`, `Cut width, ${unit}`, `Cut height, ${unit}`, `Face, ${area} each`, `Face, ${area} total`, `Wall covered with joints, ${area}`, `Material before waste, ${area}`, "Shape", "Face size from", "Areas", "Not sure", `Weight each, ${heavy} (estimate)`, `Weight total, ${heavy} (estimate)`], ...rows, ...totals] };
}
const DIFFER = ["Panel #", "Panels", "Page", "Area", "Side", "Written", "Drawn", "In the list", "Why"];
const SHEETS = ["Layout", "Sheets cut like it", "Pieces on each", "Used, %", "What is on it"];
/** What stands along the edges, for one color or several. Blank cells are not known yet; the tab "To check" says what is missing. */
function edgeTab(lists: { name: string; list: CutList; r: { edges: Cell[][] } }[]): Sheet {
  const several = lists.length > 1;
  const at = several ? 1 : 0;
  const rows = lists.flatMap(({ name, r }) => r.edges.map((row): Cell[] => (several ? [name, ...row] : row)));
  const all = lists.map((l) => l.list);
  const total = (k: number, digits: number): Cell => (rows.some((r) => r[at + k] !== null) ? { sum: [2, rows.length + 1], value: +rows.reduce((s, r) => s + ((r[at + k] as number | null) ?? 0), 0).toFixed(digits) } : null);
  return { name: "Edges and fasteners", total: 1, widths: [...(several ? [30] : []), 12, 10, 16, 26, 26, 16, 26, 26], rows: [[...(several ? ["Type and color"] : []), "Panel #", "Quantity", ...edgeHeads(all, "each"), ...edgeHeads(all, "total")], ...rows, ["Total", ...(several ? [null] : []), total(1, 0), null, null, null, total(5, 2), total(6, 2), total(7, 0)]] };
}
const PIECE = ["Panel #", "Page", "Area", "Face width", "Face height"];

/** `more`: tabs of a whole job, right after the list. */
export function cutWorkbook(list: CutList, name: string, more: Sheet[] = []): Uint8Array {
  const r = rowsOf(list, name);
  return writeXlsx([
    sizeTab("Cut list", list, r.sizes),
    ...more,
    { name: "Areas", widths: [8, 8, 12, 10, 12, 34, 60], total: 1, rows: [["Area", "Page", "Counted", "Panels", unitOf(list), "Wall, by the title below it", "Note"], ...r.areas, ["Total", null, null, sum(3, r.areas, 0), sum(4, r.areas)]] },
    ...(r.stock ? [{ name: "Sheets to buy", widths: [10, 18, 16, 10, 120], rows: [SHEETS, ...r.sheets] }] : []),
    edgeTab([{ name, list, r }]),
    ...(r.unsure.length ? [{ name: "Not sure", widths: [12, 8, 8, 14, 14, 90], rows: [[...PIECE, "Why"], ...r.unsure] }] : []),
    ...(r.differ.length ? [{ name: "Written or drawn", widths: [12, 8, 8, 8, 10, 14, 14, 14, 80], rows: [DIFFER, ...r.differ] }] : []),
    ...(r.hand.length ? [{ name: "By hand", widths: [12, 8, 8, 14, 14, 60], rows: [[...PIECE, "What was done"], ...r.hand] }] : []),
    { name: "To check", widths: [8, 110], rows: [["Page", "What to check"], [null, CUT_WARNING], ...r.checks] },
  ]);
}

/** One workbook for all colors: totals first, then a tab for each, and what to check of all of them together. */
export function allWorkbook(all: CutLists, more: Sheet[] = []): Uint8Array {
  const lists = all.colors.flatMap((c) => (c.list?.count ? [{ name: c.name, list: c.list, r: rowsOf(c.list, c.name) }] : []));
  const area = all.units === "in" ? "sq ft" : "m²";
  const round = (mm2: number) => +inArea(mm2, all.units).toFixed(2);
  const each = (k: "areas" | "sheets" | "unsure" | "differ" | "hand" | "checks") => lists.flatMap(({ name, r }) => r[k].map((row): Cell[] => [name, ...row]));
  const bought = lists.some(({ r }) => r.stock);
  const rows: Cell[][] = lists.map(({ name, list, r }) => [name, list.count, list.sizes.length, round(list.face), round(list.cover), list.fold ? foldText(list.fold, list.units) : "not given", round(list.sheet), list.waste === null ? "not given" : `${list.waste}%`, round(list.order), list.sizes.reduce((s, q) => s + q.unsure, 0), ...(bought ? [r.stock ? r.stock.sheets : "no sheet size given", r.stock ? sheetText(r.stock.asked, list.units) : null] : []), weightCell(list, name)]);
  const weightAt = bought ? 12 : 10;
  const [areas, unsure, differ, hand] = [each("areas"), each("unsure"), each("differ"), each("hand")];
  return writeXlsx([
    { name: "Summary", widths: [34, 10, 10, 12, 16, 26, 16, 12, 16, 10, ...(bought ? [20, 18] : []), 22], total: 1, rows: [["Type and color", "Panels", "Sizes", `Face, ${area}`, `Wall covered with joints, ${area}`, "Folded edges", `Material before waste, ${area}`, "Waste", `Material with waste, ${area}`, "Not sure", ...(bought ? ["Full sheets to buy", "Size of a sheet"] : []), `Weight, ${weightUnit(all.units)} (estimate)`], ...rows, ["Total", sum(1, rows, 0), sum(2, rows, 0), sum(3, rows), sum(4, rows), null, sum(6, rows), null, sum(8, rows), sum(9, rows, 0), ...(bought ? [null, null] : []), rows.some((r) => r[weightAt] !== null) ? sum(weightAt, rows, 1) : null]] },
    ...lists.map(({ name, list, r }) => sizeTab(name.replace(/[":]/g, " ").replace(/\s+/g, " "), list, r.sizes)),
    ...more,
    { name: "Areas", widths: [30, 8, 8, 12, 10, 12, 34, 60], rows: [["Type and color", "Area", "Page", "Counted", "Panels", area, "Wall, by the title below it", "Note"], ...areas] },
    ...(bought ? [{ name: "Sheets to buy", widths: [30, 10, 18, 16, 10, 120], rows: [["Type and color", ...SHEETS], ...each("sheets")] }] : []),
    ...(lists.length ? [edgeTab(lists)] : []),
    ...(unsure.length ? [{ name: "Not sure", widths: [30, 12, 8, 8, 14, 14, 90], rows: [["Type and color", ...PIECE, "Why"], ...unsure] }] : []),
    ...(differ.length ? [{ name: "Written or drawn", widths: [30, 12, 8, 8, 8, 10, 14, 14, 14, 80], rows: [["Type and color", ...DIFFER], ...differ] }] : []),
    ...(hand.length ? [{ name: "By hand", widths: [30, 12, 8, 8, 14, 14, 60], rows: [["Type and color", ...PIECE, "What was done"], ...hand] }] : []),
    { name: "To check", widths: [30, 8, 110], rows: [["Type and color", "Page", "What to check"], [null, null, CUT_WARNING], ...all.checks.map((c): Cell[] => [null, c.page ?? null, c.text]), ...each("checks")] },
  ]);
}

/** A file name for one color: without signs that file systems refuse. */
export const fileStem = (s: string) => s.replace(/[\\/:*?"<>|#]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);

/** Where a panel's number stands and how large, in points: as large as fits, turned on a tall or slanted panel. */
export function numberAt(p: Pick<CutPiece, "ring" | "id">): { at: Vec2; h: number; angle: number } {
  const { ring } = p;
  // Along the longest edge.
  const [a, b] = ring.map((q, i) => [q, ring[(i + 1) % ring.length]]).reduce((x, y) => (Math.hypot(y[1].x - y[0].x, y[1].y - y[0].y) > Math.hypot(x[1].x - x[0].x, x[1].y - x[0].y) + 0.01 ? y : x));
  let angle = Math.atan2(b.y - a.y, b.x - a.x);
  if (angle > Math.PI / 2 + 1e-3) angle -= Math.PI;
  if (angle <= -Math.PI / 2 + 1e-3) angle += Math.PI;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const [u, v] = [ring.map((q) => q.x * c + q.y * s), ring.map((q) => q.y * c - q.x * s)];
  const [u0, u1, v0, v1] = [Math.min(...u), Math.max(...u), Math.min(...v), Math.max(...v)];
  // A slanted or notched panel has less room than its box, and maybe none in the middle.
  const full = Math.min(1, Math.abs(ringArea(ring)) / Math.max(1e-9, (u1 - u0) * (v1 - v0)));
  const middle = { x: ((u0 + u1) * c - (v0 + v1) * s) / 2, y: ((u0 + u1) * s + (v0 + v1) * c) / 2 };
  const wide = textWidth(p.id, 1, { bold: true });
  const fit = (long: number, short: number) => Math.min(11, 0.75 * short * full, (0.9 * long) / wide);
  // Upright only where that makes it clearly larger.
  const across = angle > 1.5 && fit(u1 - u0, v1 - v0) < 1.25 * fit(v1 - v0, u1 - u0);
  return { at: full > 0.98 || (pointInRing(middle, ring) && depthIn([ring], middle) > 0.2 * Math.min(u1 - u0, v1 - v0)) ? middle : spotIn(ring), h: Math.max(1.2, across ? fit(v1 - v0, u1 - u0) : fit(u1 - u0, v1 - v0)), angle: across ? 0 : Math.abs(angle) < 0.01 ? 0 : angle };
}

export const mm = (p: Vec2): Vec2 => ({ x: p.x * POINT_MM, y: p.y * POINT_MM });
/** Words with their middle at a place, in points. */
export const words = (str: string, at: Vec2, h: number, angle = 0, color = TEXT): Mark => ({ t: "text", pos: mm({ x: at.x + 0.36 * h * Math.sin(angle), y: at.y - 0.36 * h * Math.cos(angle) }), angle, str, height: h * POINT_MM, align: "center", look: { bold: true }, color });
export const plate = (at: Vec2, w: number, h: number): Mark => ({ t: "fill", rings: [[{ x: at.x - w / 2, y: at.y - h / 2 }, { x: at.x + w / 2, y: at.y - h / 2 }, { x: at.x + w / 2, y: at.y + h / 2 }, { x: at.x - w / 2, y: at.y + h / 2 }].map(mm)], color: "#ffffff", blank: true });

/**
 * A copy of the PDF with the counted panels colored, their numbers, and the letters of the areas. With `states` the colors say
 * which panels wait for an answer, and those have the numbers of the questions behind their own.
 */
export function cutMarkedPdf(bytes: Uint8Array, list: CutList, name: string, states?: Map<string, PanelState>): { pdf: Uint8Array; notes: string[] } {
  let pdf = bytes;
  let signed = false;
  for (const { page: number } of list.scales) {
    const mine = list.pieces.filter((p) => p.page === number);
    if (!mine.length) continue;
    const page = openPage(pdf, number);
    signed ||= page.signed;
    const fills = mine.filter((p) => !p.out).map((p) => {
      const c = states ? STATES.find((s) => s.name === stateName(states.get(p.key)))!.color : sizePaint(list, p.id);
      const rgb = [1, 3, 5].map((i) => n(parseInt(c.slice(i, i + 2), 16) / 255)).join(" ");
      return `${rgb} rg ${p.ring.map((q, i) => `${n(q.x)} ${n(q.y)} ${i ? "l" : "m"}`).join(" ")} h f`;
    });
    const marks: Mark[] = mine.map((p) => ({ t: "stroke", pts: p.ring.map(mm), closed: true, pen: p.doubt && !p.out ? 0.6 : p.out ? 0.1 : 0.15, color: p.out ? "#8a8a8a" : p.doubt ? UNSURE : TEXT }));
    for (const p of mine) {
      if (p.out) continue;
      const nos = states?.get(p.key)?.waits ?? [];
      const id = nos.length ? `${p.id} (${nos.length > 3 ? `${nos.slice(0, 3).join(",")}+` : nos.join(",")})` : p.id;
      const { at, h, angle } = numberAt({ id, ring: p.ring });
      marks.push(words(id, at, h, angle));
    }
    for (const a of list.areas) {
      if (a.page !== number || !a.pieces) continue;
      const text = `AREA ${a.letter}${a.out ? ", NOT COUNTED" : ""}`;
      const w = textWidth(text, 9, { bold: true }) + 6;
      const at = { x: Math.min(page.width - w / 2, Math.max(w / 2, (a.box.minX + a.box.maxX) / 2)), y: Math.min(page.height - 8, a.box.maxY + 9) };
      marks.push(plate(at, w, 12), words(text, at, 9, 0, "#b00018"));
    }
    const here = mine.filter((p) => !p.out);
    const count = states && STATES.map((s) => ({ ...s, k: here.filter((p) => stateName(states.get(p.key)) === s.name).length })).filter((s) => s.k);
    const title = count ? `${name}: ${count.map((s) => `${s.k} ${{ released: "released by you (blue)", open: "without an open question (green)", waiting: "waiting (orange), with the numbers of the questions behind their own" }[s.name]}`).join(", ")}. Not checked by a professional.` : `${name}: ${here.length} panel${here.length === 1 ? "" : "s"} on this page, ${areaText(here.reduce((s, p) => s + p.face, 0), list.units)}. Numbers as in the cut list.${here.some((p) => p.doubt) ? " Red outline: not sure, see the list." : ""} Not checked by a professional.`;
    const w = textWidth(title, 9, { bold: true }) + 10;
    const at = { x: 6 + w / 2, y: page.height - 12 };
    marks.push(plate(at, w, 14), words(title, at, 9));
    const over = plotOver({ marks, bbox: null }, { minX: 0, minY: 0, maxX: page.width * POINT_MM, maxY: page.height * POINT_MM }, 1, { scale: 1 });
    pdf = page.add(["q /Shade gs", ...fills, "Q", ...over.ops], { ...over.look, clear: new Map([...(over.look.clear ?? []), ["Shade", 0.45]]) });
  }
  return { pdf, notes: signed ? ["The PDF has a digital signature. PDF programs will say that the copy was changed after signing."] : [] };
}
