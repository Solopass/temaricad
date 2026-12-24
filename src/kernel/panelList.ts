// The panel list as a workbook: one row for every panel with where it goes on the building, and the sheets to order.
import type { Cell, Sheet } from "../io/xlsx";
import { type Panel, type PanelLayout, type PanelPicture, cutText, faceArea, flatSize, isImperial, panelWeight, shapeText, upTheFace, wrapText } from "./panels";
import { CUTTER, sheetOrder } from "./panelOrder";
import type { UnitSystem } from "./types";
import { MM_PER } from "./units";

const LB = 2.2046226;

/** Between which gridlines and on which floor the middle of a panel is. */
export function whereabouts(p: PanelLayout, q: Pick<Panel, "x" | "y" | "width" | "height">): { grid?: string; level?: string } {
  const [x, y] = [q.x + q.width / 2, q.y + q.height / 2];
  const g = p.grids ?? [];
  const l = p.levels ?? [];
  const next = g.findIndex((v) => v.x > x);
  const below = l.filter((v) => upTheFace(p, v.y) <= y).at(-1);
  return {
    ...(g.length ? { grid: next < 0 ? `right of ${g.at(-1)!.name}` : next === 0 ? `left of ${g[0].name}` : `${g[next - 1].name} to ${g[next].name}` } : {}),
    ...(l.length ? { level: below ? below.name : `below ${l[0].name}` } : {}),
  };
}

export function panelWorkbook(p: PanelLayout, pic: PanelPicture, units: UnitSystem): Sheet[] {
  const inch = isImperial(units);
  const unit = inch ? "in" : "mm";
  const size = (mm: number) => (inch ? +(mm / MM_PER.in).toFixed(4) : +mm.toFixed(2));
  const area = (mm2: number) => +(inch ? mm2 / MM_PER.ft ** 2 : mm2 / 1e6).toFixed(3);
  const kilos = (kg: number) => +(inch ? kg * LB : kg).toFixed(2);
  const flat = (q: Panel) => flatSize(p, q);
  const cuts = pic.panels.some((q) => !q.cuts || q.cuts.length);
  const columns: [string, number, (q: Panel) => Cell, "sum"?][] = [
    ["Panel", 10, (q) => q.mark],
    [`Width (${unit})`, 11, (q) => size(q.width)],
    [`Height (${unit})`, 11, (q) => size(q.height)],
    ...(pic.panels.some((q) => q.wrap) ? ([["Around the corner", 18, (q) => wrapText(q.wrap, units) || null]] as [string, number, (q: Panel) => Cell][]) : []),
    ...(pic.panels.some((q) => q.shaped) ? ([["Shape", 46, (q) => shapeText(q, units) || null]] as [string, number, (q: Panel) => Cell][]) : []),
    ...(p.returns ? ([[`Flat width (${unit})`, 11, (q) => size(flat(q)[0])], [`Flat height (${unit})`, 11, (q) => size(flat(q)[1])]] as [string, number, (q: Panel) => Cell][]) : []),
    [inch ? "Area (sq ft)" : "Area (m²)", 11, (q) => area(faceArea(q)), "sum"],
    ...(p.weight ? ([[inch ? "Weight (lb)" : "Weight (kg)", 11, (q) => kilos(panelWeight(p, q)), "sum"]] as [string, number, (q: Panel) => Cell, "sum"][]) : []),
    ...(p.grids?.length ? ([["Gridlines", 13, (q) => whereabouts(p, q).grid!]] as [string, number, (q: Panel) => Cell][]) : []),
    ...(p.levels?.length ? ([["Floor", 16, (q) => whereabouts(p, q).level!]] as [string, number, (q: Panel) => Cell][]) : []),
    [`From left of ${p.face ?? "wall"} (${unit})`, 12, (q) => size(q.x)],
    [`From bottom of ${p.face ? "plan" : "wall"} (${unit})`, 12, (q) => size(q.y)],
    ...(cuts ? ([["Cut-outs (width x height)", 52, (q) => (q.cuts ? q.cuts.map((c) => cutText(c, units)).join("\n") : "See drawing")]] as [string, number, (q: Panel) => Cell][]) : []),
    ...(p.finish ? ([["Finish", 24, () => p.finish!]] as [string, number, (q: Panel) => Cell][]) : []),
  ];
  const body = pic.panels.map((q) => columns.map((c) => c[2](q)));
  const total = columns.map((c, i): Cell => (i === 0 ? `Total: ${pic.panels.length}` : c[3] ? { sum: [2, body.length + 1], value: +body.reduce((s, r) => s + (r[i] as number), 0).toFixed(3) } : null));
  const out: Sheet[] = [{ name: "Panels", rows: [columns.map((c) => c[0]), ...body, total], widths: columns.map((c) => c[1]), total: true }];
  const o = sheetOrder(p, pic);
  if (o) {
    const say = (label: string, v: Cell): Cell[] => [label, v];
    out.push({
      name: "Sheets to order",
      rows: [
        ["What", "Value"],
        say("Sheets to order, without spares", o.sheets.length),
        say(`Sheet width (${unit})`, size(o.sheet[0])),
        say(`Sheet length (${unit})`, size(o.sheet[1])),
        say("Part of the sheets that is used (%)", Math.round(o.used * 100)),
        say(`Trimmed off each edge (${unit})`, size(p.trim ?? 0)),
        say(`Left between pieces for the cutter (${unit})`, size(CUTTER)),
        say("Finish runs along the sheet", p.direction ? "yes" : "doesn't matter"),
        ...(p.finish ? [say("Finish", p.finish)] : []),
        ...(o.tooLarge.length ? [say("Too large for a sheet, not counted", o.tooLarge.join(", "))] : []),
        say("Add", "Spares for damage and test bends. The shop's own nesting program may need fewer."),
      ],
      widths: [44, 44],
    });
    out.push({
      name: "Cutting list",
      rows: [
        ["Sheet", "Panel", `Across the sheet (${unit})`, `Along the sheet (${unit})`, `From the side (${unit})`, `From the end (${unit})`],
        ...o.sheets.flatMap((s, i) => s.map((q): Cell[] => [i + 1, q.mark, size(q.width), size(q.length), size(q.across + (p.trim ?? 0)), size(q.along + (p.trim ?? 0))])),
      ],
      widths: [8, 10, 16, 16, 16, 16],
    });
  }
  return out;
}
