// The two files of a cut list: a spreadsheet to order from, and the PDF with every counted panel colored and numbered the same.
import { openPage } from "../io/pdfStamp";
import { plotOver } from "../io/pdfPlotter";
import { n } from "../io/pdfWriter";
import type { Mark } from "../io/plot";
import { type Cell, writeXlsx } from "../io/xlsx";
import { lengthText, spotIn } from "../kernel/readPanels";
import { pointInRing, ringArea } from "../kernel/regionOps";
import { POINT_MM } from "../kernel/sheetPage";
import { textWidth } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import { type CutList, type CutPiece, areaText, inArea } from "./cutList";

/** Shown and saved wherever a list is made. */
export const CUT_WARNING = "No professional has checked this list. Compare it with the sheets before anyone orders or cuts.";
const PAINTS = ["#ff9f1c", "#2ec4b6", "#7aa6ff", "#ff6b8b", "#9bd24a", "#c08cff", "#ffd23f", "#5fc8f0"];
const TEXT = "#0b2e83";
/** The outline of a panel that is not certain. */
export const UNSURE = "#d6001c";

/** The color a size has on the marked PDF. */
export function sizePaint(list: CutList, id: string): string {
  return PAINTS[Math.max(0, list.sizes.findIndex((s) => s.id === id)) % PAINTS.length];
}

export function cutWorkbook(list: CutList, name: string): Uint8Array {
  const say = (mm: number) => lengthText(mm, list.units);
  const inch = list.units === "in";
  const [unit, area] = inch ? ["in", "sq ft"] : ["mm", "m²"];
  const size = (mm: number) => +(inch ? mm / 25.4 : mm).toFixed(3);
  const round = (mm2: number) => +inArea(mm2, list.units).toFixed(2);
  const total = (i: number, rows: Cell[][]): Cell => ({ sum: [2, rows.length + 1], value: +rows.reduce((s, r) => s + (r[i] as number), 0).toFixed(2) });
  const rows: Cell[][] = list.sizes.map((s) => [s.id, name, say(s.width), say(s.height), s.count, size(s.width), size(s.height), round(s.face), round(s.face * s.count), round(s.cover), s.words || "rectangle", s.written === "by hand" ? "given by hand" : s.written === "written" ? "written on the sheet" : s.written === "drawn" ? "measured from the lines" : `${s.written}, the other measured`, s.areas.map(([a, k]) => `${a}: ${k}`).join(", "), s.unsure || null]);
  // Every piece that is not certain, on its own line.
  const unsure: Cell[][] = list.pieces.filter((p) => p.doubt && !list.areas.find((a) => a.letter === p.area)?.out).map((p) => [p.id || "not counted", p.page, p.area, say(p.width), say(p.height), p.doubt!]);
  // And every one that someone changed.
  const hand: Cell[][] = list.pieces.filter((p) => p.hand).map((p) => [p.id || "not counted", p.page, p.area, say(p.width), say(p.height), p.hand === "size" ? `size given by hand, read as ${p.read!.map(say).join(" x ")}` : { added: "added by hand", out: "left out by hand", right: "confirmed by hand" }[p.hand!]]);
  const used = list.areas.filter((a) => a.pieces);
  const areas: Cell[][] = used.map((a) => [a.letter, a.page, a.out ? "no" : "yes", a.out ? 0 : a.pieces, a.out ? 0 : round(a.face), a.why ?? (a.out ? "left out by hand" : "")]);
  return writeXlsx([
    { name: "Cut list", widths: [9, 26, 14, 14, 10, 10, 10, 11, 12, 16, 44, 26, 30, 10], total: true, rows: [["Panel #", "Type and color", "Width", "Height", "Quantity", `Width ${unit}`, `Height ${unit}`, `${area} each`, `${area} total`, `Wall covered with joints, ${area}`, "Shape", "Size from", "Areas", "Not sure"], ...rows, ["Total", null, null, null, total(4, rows), null, null, null, total(8, rows), total(9, rows)]] },
    { name: "Areas", widths: [8, 8, 12, 10, 12, 60], total: true, rows: [["Area", "Page", "Counted", "Panels", area, "Note"], ...areas, ["Total", null, null, total(3, areas), total(4, areas)]] },
    ...(unsure.length ? [{ name: "Not sure", widths: [12, 8, 8, 14, 14, 90], rows: [["Panel #", "Page", "Area", "Width", "Height", "Why"], ...unsure] }] : []),
    ...(hand.length ? [{ name: "By hand", widths: [12, 8, 8, 14, 14, 60], rows: [["Panel #", "Page", "Area", "Width", "Height", "What was done"], ...hand] }] : []),
    { name: "To check", widths: [8, 110], rows: [["Page", "What to check"], [null, CUT_WARNING], ...list.scales.map((s): Cell[] => [s.page, `Read at a scale of 1:${+s.scale.toFixed(1)}.`]), [null, list.joint ? `Joint between panels: ${say(list.joint)}, measured. Wall covered counts half of the joint on every side of a panel.` : "No joint between panels was found."], ...list.checks.map((c): Cell[] => [c.page ?? null, c.text])] },
  ]);
}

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
  return { at: full > 0.98 || pointInRing(middle, ring) ? middle : spotIn(ring), h: Math.max(1.2, across ? fit(v1 - v0, u1 - u0) : fit(u1 - u0, v1 - v0)), angle: across ? 0 : Math.abs(angle) < 0.01 ? 0 : angle };
}

const mm = (p: Vec2): Vec2 => ({ x: p.x * POINT_MM, y: p.y * POINT_MM });
/** Words with their middle at a place, in points. */
const words = (str: string, at: Vec2, h: number, angle = 0, color = TEXT): Mark => ({ t: "text", pos: mm({ x: at.x + 0.36 * h * Math.sin(angle), y: at.y - 0.36 * h * Math.cos(angle) }), angle, str, height: h * POINT_MM, align: "center", look: { bold: true }, color });
const plate = (at: Vec2, w: number, h: number): Mark => ({ t: "fill", rings: [[{ x: at.x - w / 2, y: at.y - h / 2 }, { x: at.x + w / 2, y: at.y - h / 2 }, { x: at.x + w / 2, y: at.y + h / 2 }, { x: at.x - w / 2, y: at.y + h / 2 }].map(mm)], color: "#ffffff", blank: true });

/** A copy of the PDF with the counted panels colored, their numbers, and the letters of the areas. */
export function cutMarkedPdf(bytes: Uint8Array, list: CutList, name: string): { pdf: Uint8Array; notes: string[] } {
  let pdf = bytes;
  let signed = false;
  for (const { page: number } of list.scales) {
    const mine = list.pieces.filter((p) => p.page === number);
    if (!mine.length) continue;
    const page = openPage(pdf, number);
    signed ||= page.signed;
    const fills = mine.filter((p) => !p.out).map((p) => {
      const c = sizePaint(list, p.id);
      const rgb = [1, 3, 5].map((i) => n(parseInt(c.slice(i, i + 2), 16) / 255)).join(" ");
      return `${rgb} rg ${p.ring.map((q, i) => `${n(q.x)} ${n(q.y)} ${i ? "l" : "m"}`).join(" ")} h f`;
    });
    const marks: Mark[] = mine.map((p) => ({ t: "stroke", pts: p.ring.map(mm), closed: true, pen: p.doubt && !p.out ? 0.6 : p.out ? 0.1 : 0.15, color: p.out ? "#8a8a8a" : p.doubt ? UNSURE : TEXT }));
    for (const p of mine) {
      if (p.out) continue;
      const { at, h, angle } = numberAt(p);
      marks.push(words(p.id, at, h, angle));
    }
    for (const a of list.areas) {
      if (a.page !== number || !a.pieces) continue;
      const text = `AREA ${a.letter}${a.out ? ", NOT COUNTED" : ""}`;
      const w = textWidth(text, 9, { bold: true }) + 6;
      const at = { x: Math.min(page.width - w / 2, Math.max(w / 2, (a.box.minX + a.box.maxX) / 2)), y: Math.min(page.height - 8, a.box.maxY + 9) };
      marks.push(plate(at, w, 12), words(text, at, 9, 0, "#b00018"));
    }
    const here = mine.filter((p) => !p.out);
    const title = `${name}: ${here.length} panel${here.length === 1 ? "" : "s"} on this page, ${areaText(here.reduce((s, p) => s + p.face, 0), list.units)}. Numbers as in the cut list.${here.some((p) => p.doubt) ? " Red outline: not sure, see the list." : ""} Not checked by a professional.`;
    const w = textWidth(title, 9, { bold: true }) + 10;
    const at = { x: 6 + w / 2, y: page.height - 12 };
    marks.push(plate(at, w, 14), words(title, at, 9));
    const over = plotOver({ marks, bbox: null }, { minX: 0, minY: 0, maxX: page.width * POINT_MM, maxY: page.height * POINT_MM }, 1, { scale: 1 });
    pdf = page.add(["q /Shade gs", ...fills, "Q", ...over.ops], { ...over.look, clear: new Map([...(over.look.clear ?? []), ["Shade", 0.45]]) });
  }
  return { pdf, notes: signed ? ["The PDF has a digital signature. PDF programs will say that the copy was changed after signing."] : [] };
}
