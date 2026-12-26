// The PDF with the places of a first check marked and numbered like its findings.
import { openPage } from "../io/pdfStamp";
import { plotOver } from "../io/pdfPlotter";
import type { Mark } from "../io/plot";
import type { Box } from "../kernel/colorFaces";
import { POINT_MM } from "../kernel/sheetPage";
import { textWidth } from "../kernel/textMetrics";
import type { Vec2 } from "../kernel/vec";
import type { Finding } from "./firstCheck";

/** What is to ask, and what is only to know. */
export const ASK = "#c2185b";
export const KNOW = "#0b57a4";
export const paintOf = (f: Finding) => (f.ask ? ASK : KNOW);

export interface Tag {
  no: number;
  color: string;
  /** Around the place. Null for a finding about the page as a whole. */
  box: Box | null;
  /** The lower left corner of the box with the number, and its size. */
  at: Vec2;
  w: number;
  h: number;
}
/** The marks on a page of this size, in its points. Findings about the whole page stand in its upper left corner. */
export function tagsOn(findings: Finding[], page: number, size: { width: number; height: number }): Tag[] {
  // Large sheets are looked at from farther away.
  const big = Math.min(2.5, Math.max(1, size.width / 1728));
  const h = 14 * big;
  const [top, out]: [number[], Tag[]] = [[], []];
  for (const f of findings) for (const p of f.places) {
    if (p.page !== page) continue;
    const color = paintOf(f);
    const w = textWidth(String(f.no), 10 * big, { bold: true }) + 8 * big;
    if (p.box.maxX - p.box.minX > 0.95 * size.width && p.box.maxY - p.box.minY > 0.95 * size.height) {
      out.push({ no: f.no, color, box: null, at: { x: 6 + top.reduce((s, v) => s + v + 3, 0), y: size.height - h - 6 }, w, h });
      top.push(w);
      continue;
    }
    const box = { minX: p.box.minX - 3, minY: p.box.minY - 3, maxX: p.box.maxX + 3, maxY: p.box.maxY + 3 };
    const at = { x: Math.max(0, Math.min(box.minX, size.width - w)), y: Math.min(box.maxY, size.height - h) };
    // Two findings about one place stand side by side.
    while (out.some((t) => Math.abs(t.at.y - at.y) < h && at.x < t.at.x + t.w && at.x + w > t.at.x)) at.x += 4;
    out.push({ no: f.no, color, box, at, w, h });
  }
  return out;
}

const corners = (b: Box) => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }].map((p) => ({ x: p.x * POINT_MM, y: p.y * POINT_MM }));

/** A copy of the PDF with the marks. The original stays in it as it is. */
export function firstCheckPdf(bytes: Uint8Array, findings: Finding[]): { pdf: Uint8Array; notes: string[] } {
  let pdf = bytes;
  let signed = false;
  for (const number of [...new Set(findings.flatMap((f) => f.places.map((p) => p.page)))].sort((a, b) => a - b)) {
    const page = openPage(pdf, number);
    signed ||= page.signed;
    const marks = tagsOn(findings, number, page).flatMap((t): Mark[] => [
      ...(t.box ? [{ t: "stroke", pts: corners(t.box), closed: true, pen: 0.5, color: t.color } as Mark] : []),
      { t: "fill", rings: [corners({ minX: t.at.x, minY: t.at.y, maxX: t.at.x + t.w, maxY: t.at.y + t.h })], color: t.color },
      { t: "text", pos: { x: (t.at.x + t.w / 2) * POINT_MM, y: (t.at.y + 0.243 * t.h) * POINT_MM }, angle: 0, str: String(t.no), height: 0.714 * t.h * POINT_MM, align: "center", look: { bold: true }, color: "#ffffff" },
    ]);
    const over = plotOver({ marks, bbox: null }, { minX: 0, minY: 0, maxX: page.width * POINT_MM, maxY: page.height * POINT_MM }, 1, { scale: 1 });
    pdf = page.add(over.ops, over.look);
  }
  return { pdf, notes: signed ? ["The PDF has a digital signature. PDF programs will say that the copy was changed after signing."] : [] };
}
