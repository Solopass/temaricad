// The PDF with every measured run drawn on it, colored by its profile, so that nothing is counted twice.
import { openPage } from "../io/pdfStamp";
import { plotOver } from "../io/pdfPlotter";
import type { Mark } from "../io/plot";
import type { TrimRunTyped, TrimTyped } from "../kernel/trim";
import { type MarkPoint, POINT_MM } from "../kernel/trimMeasure";
import { PRINT_SCALES } from "./scales";

export const MARKED_RUNS_FILE = "Runs marked.pdf";
const COLORS = ["#d81b60", "#1e6fd9", "#00897b", "#e65100", "#6a1b9a", "#5d4037", "#2e7d32", "#0277bd"];
export const profileColor = (t: TrimTyped, profile: string) => COLORS[Math.max(0, t.profiles.findIndex((p) => p.name.trim() === profile.trim())) % COLORS.length];
export const scaleName = (k: number) => PRINT_SCALES.find(([, s]) => Math.abs(s - k) < 1e-6 * k)?.[0] ?? `1:${+k.toFixed(1)}`;
/** What stands beside a run. */
export const runLabel = (r: TrimRunTyped) => `${r.name || "run"}${r.length.trim() ? ` ${r.length.trim()}` : ""}${(r.times ?? 1) > 1 ? ` x ${r.times}` : ""}`;

export function markedRunsPdf(bytes: Uint8Array, t: TrimTyped): Uint8Array {
  let pdf = bytes;
  const marked = t.runs.filter((r) => r.at);
  for (const number of [...new Set(marked.map((r) => r.at!.page))].sort((a, b) => a - b)) {
    const page = openPage(pdf, number);
    const big = Math.min(2.5, Math.max(1, page.width / 1728));
    const mm = ([x, y]: MarkPoint) => ({ x: x * POINT_MM, y: (page.height - y) * POINT_MM });
    const marks = marked.filter((r) => r.at!.page === number).flatMap((r): Mark[] => {
      const color = profileColor(t, r.profile);
      const [a, b] = r.at!.ends.map(mm);
      const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const [nx, ny] = [(-(b.y - a.y) / long) * 4 * big * POINT_MM, ((b.x - a.x) / long) * 4 * big * POINT_MM];
      const tick = (p: { x: number; y: number }): Mark => ({ t: "stroke", pts: [{ x: p.x - nx, y: p.y - ny }, { x: p.x + nx, y: p.y + ny }], closed: false, pen: 0.7, color });
      let angle = Math.atan2(b.y - a.y, b.x - a.x);
      // Words are never upside down.
      if (angle > Math.PI / 2 + 0.01) angle -= Math.PI;
      else if (angle < -Math.PI / 2 + 0.01) angle += Math.PI;
      const up = { x: -Math.sin(angle) * 5 * big * POINT_MM, y: Math.cos(angle) * 5 * big * POINT_MM };
      return [
        { t: "stroke", pts: [a, b], closed: false, pen: 1.1, color },
        tick(a),
        tick(b),
        ...(r.at!.joints ?? []).map((j) => tick(mm(j))),
        { t: "text", pos: { x: (a.x + b.x) / 2 + up.x, y: (a.y + b.y) / 2 + up.y }, angle, str: `${r.building}: ${runLabel(r)}`, height: 7 * big * POINT_MM, align: "center", look: { bold: true }, color },
      ];
    });
    // Which color is which profile, in the upper left corner.
    const used = [...new Set(marked.filter((r) => r.at!.page === number).map((r) => r.profile.trim()))];
    used.forEach((name, i) => marks.push({ t: "text", pos: { x: 8 * POINT_MM, y: (page.height - (14 + i * 12) * big) * POINT_MM }, angle: 0, str: name, height: 9 * big * POINT_MM, align: "left", look: { bold: true }, color: profileColor(t, name) }));
    const over = plotOver({ marks, bbox: null }, { minX: 0, minY: 0, maxX: page.width * POINT_MM, maxY: page.height * POINT_MM }, 1, { scale: 1 });
    pdf = page.add(over.ops, over.look);
  }
  return pdf;
}
