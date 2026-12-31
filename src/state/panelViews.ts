// Other views of a panel layout: sections through the wall from the foundation to the coping, and the fastening layout.
// Each is one group of plain shapes in a frame, which carries what it was made from, so it follows its layout.
import { dimStyleOf } from "../kernel/dimensions";
import { transformEntity } from "../kernel/edit";
import { type FixingSettings, clipLong, clipRows, drillRows, fixingDefaults, fixingNotes, fixings } from "../kernel/fixings";
import { type PanelDetails, detailDefaults } from "../kernel/panelDetails";
import { type PanelLayout, type PanelPicture, layoutPanels } from "../kernel/panels";
import { outlineSpans } from "../kernel/panelShape";
import { type PrimContext, entityBBox } from "../kernel/prims";
import { layoutTable } from "../kernel/table";
import { LINE_HEIGHT, textWidth, wrapText } from "../kernel/textMetrics";
import { type Transform2D, apply } from "../kernel/transform";
import type { CadDocument, DimensionEntity, Entity, Id, Layout, PanelView, PolylineEntity, StyleRef, TableSpec, TextEntity, UnitSystem } from "../kernel/types";
import { formatDimension, formatLength } from "../kernel/units";
import { type Vec2, dist } from "../kernel/vec";
import { type SectionSettings, sectionDefaults, sectionNotes, sectionTitle, wallSection } from "../kernel/wallSection";
import type { Op } from "./ops";
import { FIXED_TAG, HOLE_TAG } from "./panelHoles";
import { LOOKS } from "./looks";
import { type DetailsLook, ENGINEER, type PlacedDetails, detailScale, detailsFor, placeSet, setAgain, wordColumn } from "./panelDetails";
import { fine, readable } from "./panelDims";

type Doc = Pick<CadDocument, "units" | "standard" | "dimStyle">;

// Paper mm.
const TEXT = 2.5;
const PAD = 7;
const TITLE = 18;
const DIM = 9;
const WORDS = 46;
/** Room for the places of rails or girts, written beside the wall. */
const ORDINATE = 22;
/** Places in order, moved as little as it takes to be this far apart. */
function apart(v: number[], least: number): number[] {
  // Runs of neighbours that would touch stand around their own middle.
  const runs: { middle: number; n: number }[] = [];
  for (const x of v) {
    let run = { middle: x, n: 1 };
    for (let last = runs.at(-1); last && run.middle - last.middle < ((run.n + last.n) / 2) * least - 1e-9; last = runs.at(-1)) {
      run = { middle: (run.middle * run.n + last.middle * last.n) / (run.n + last.n), n: run.n + last.n };
      runs.pop();
    }
    runs.push(run);
  }
  return runs.flatMap(({ middle, n }) => Array.from({ length: n }, (_, i) => middle + (i - (n - 1) / 2) * least));
}
const WARN = "#b00018";
const HOLD: StyleRef = { color: "#0a4fb0", dash: "dashed", penWeight: 0.35 };

/** A size as the drawing's own dimensions write it. */
const sizeWords = (doc: Doc, mm: number) => fine(doc, mm) ?? formatDimension(mm, doc.units, dimStyleOf(doc).format);

type Page = (x: number, y: number) => Vec2;
/** Makes shapes on the paper of a set. */
function pen(look: DetailsLook) {
  const { k } = look;
  const base = () => ({ id: look.newId(), layerId: look.layerId, groups: look.groups, ...(look.tags?.length ? { tags: look.tags } : {}) });
  const page: Page = (x, y) => ({ x: x * k, y: y * k });
  return {
    page,
    line: (pts: Vec2[], style: StyleRef, closed = false): Entity => ({ ...base(), kind: "polyline", closed, points: pts, style }),
    seg: (a: Vec2, b: Vec2, style: StyleRef): Entity => ({ ...base(), kind: "line", a, b, style }),
    circle: (at: Vec2, r: number, style: StyleRef): Entity => ({ ...base(), kind: "circle", center: at, r: r * k, style }),
    text: (at: Vec2, words: string, height: number, o: { align?: TextEntity["align"]; bold?: boolean; color?: string; tip?: Vec2 } = {}): TextEntity => ({
      ...base(), kind: "text", position: at, text: words, height, rotation: 0, align: o.align ?? "left",
      ...(o.tip ? { callout: { points: [o.tip] } } : {}),
      ...(o.bold || o.color || o.tip ? { style: { ...(o.tip ? { penWeight: 0.18, endingSize: 2.2 } : {}), ...(o.bold ? { bold: true as const } : {}), ...(o.color ? { color: o.color } : {}) } } : {}),
    }),
    dim: (a: Vec2, b: Vec2, linePoint: Vec2, real: number, words: string): DimensionEntity => ({ ...base(), kind: "dimension", dimType: "aligned", points: [a, b], refs: [null, null], linePoint, real, textOverride: words }) as DimensionEntity,
  };
}
type Pen = ReturnType<typeof pen>;

/** Numbered notes from `y` down; the last one is a warning. */
function noteLines(notes: string[], wide: number) {
  const lines = notes.map((n, i) => wrapText(n, TEXT, Math.min(260, wide), i === notes.length - 1));
  return {
    tall: 14 + lines.reduce((v, l) => v + l.length * TEXT * LINE_HEIGHT + 1, 0) + PAD,
    draw(p: Pen, title: string, top: number): Entity[] {
      let y = top - 8;
      const out: Entity[] = [p.text(p.page(PAD, y), title, 4, { bold: true })];
      y -= 6;
      lines.forEach((l, i) => {
        const last = i === lines.length - 1;
        out.push(p.text(p.page(PAD, y), `${i + 1}.  ${l.join("\n      ")}`, TEXT, last ? { bold: true, color: WARN } : l[0].startsWith("*") ? { color: ENGINEER } : {}));
        y -= l.length * TEXT * LINE_HEIGHT + 1;
      });
      return out;
    },
  };
}

/** Radius of the circles around places that have a close-up, and of the ones with its letter. */
const [PLACE, BUBBLE, ZONE] = [5, 4.2, 20];

function sectionShapes(doc: Doc, set: PanelView, look: DetailsLook): Entity[] {
  const { of: p } = set;
  const s = set.section!;
  const pn = pen(look);
  const { page, line, text } = pn;
  const name = p.name ? p.name.toUpperCase() : "";
  const cells = (p.cuts ?? []).map((cut) => {
    const v = wallSection(p, s, cut.x, doc.units);
    const box = { x0: v.box.x0 / s.scale, x1: v.box.x1 / s.scale, y0: v.box.y0 / s.scale, y1: v.box.y1 / s.scale };
    const notes = v.notes.map((n) => ({ text: wrapText(n.text + (n.engineer ? " *" : ""), TEXT, WORDS), tip: { x: n.tip.x / s.scale, y: n.tip.y / s.scale }, y: 0, engineer: n.engineer }));
    const [low, high] = wordColumn(notes, box.y0, box.y1);
    const levels = v.levels.map((l) => ({ y: l.y, words: [l.name.toUpperCase(), `EL. ${formatLength((p.elevation ?? 0) + l.y, doc.units)}`] }));
    const names = Math.max(0, ...levels.flatMap((l) => l.words.map((w) => textWidth(w, TEXT, true))));
    const left = Math.max(-box.x0, ZONE + v.dims.length * DIM + 3 + names + 2);
    return { cut, v, box, notes, low, high: high + 2, levels, names, left, wide: PAD + left + box.x1 + 7 + WORDS + PAD };
  });
  const columns = Math.min(set.columns, cells.length);
  const wide = Math.max(...cells.map((c) => c.wide));
  const rows = Array.from({ length: Math.ceil(cells.length / columns) }, (_, i) => cells.slice(i * columns, (i + 1) * columns));
  const talls = rows.map((r) => Math.max(...r.map((c) => c.high - c.low)) + TITLE + 2 * PAD);
  const words = noteLines(sectionNotes(p), columns * wide - 2 * PAD - 8);
  const [W, H] = [columns * wide, talls.reduce((a, b) => a + b, 0) + words.tall];
  const out: Entity[] = [line([page(0, 0), page(W, 0), page(W, H), page(0, H)], { penWeight: 0.35 }, true)];
  let top = H;
  rows.forEach((row, r) => {
    const bottom = top - talls[r];
    row.forEach((c, i) => {
      const [x, y] = [i * wide + PAD + c.left + (wide - c.wide) / 2, bottom + PAD + TITLE - c.low];
      const on = (q: Vec2) => page(x + q.x / s.scale, y + q.y / s.scale);
      for (const q of c.v.pieces) {
        const paint = q.look === "panel" && p.color ? { ...LOOKS.panel, fillColor: p.color } : LOOKS[q.look];
        out.push(line(q.pts.map(on), q.closed || !paint.fill ? paint : { ...paint, fill: undefined, fillColor: undefined }, q.closed));
        if (q.look === "insulation") out.push(line(q.pts.map(on), { fill: "crosshatch", noOutline: true, color: "#cdb56a", penWeight: 0.13, fillScale: 1.5 }, true));
      }
      c.v.dims.forEach((chain, n) => {
        const [from, at] = [x - ZONE, x - ZONE - (n + 1) * DIM + 4];
        out.push(...readable(chain.map((d) => pn.dim(page(from, y + d.a.y / s.scale), page(from, y + d.b.y / s.scale), page(at, y + (d.a.y + d.b.y) / 2 / s.scale), d.b.y - d.a.y, sizeWords(doc, d.b.y - d.a.y))), doc, look.k, { x: -1, y: 0 }));
      });
      for (const l of c.levels) {
        const [h, end] = [y + l.y / s.scale, x - ZONE - c.v.dims.length * DIM + 1];
        out.push(pn.seg(page(end - c.names - 2, h), page(end, h), { penWeight: 0.35 }), pn.seg(page(end, h), page(x - 1, h), { dash: "center", penWeight: 0.13 }));
        out.push(text(page(end - c.names - 2, h + 1), l.words[0], TEXT, { bold: true }), text(page(end - c.names - 2, h - 1 - TEXT), l.words[1], TEXT));
      }
      for (const m of c.v.marks) {
        const q = on(m.at);
        const by = page(x - ZONE + BUBBLE + 2, y + m.at.y / s.scale);
        out.push(pn.circle(q, PLACE, { dash: "dashed", penWeight: 0.25 }), pn.seg({ x: by.x + BUBBLE * look.k, y: by.y }, { x: q.x - PLACE * look.k, y: q.y }, { penWeight: 0.18 }));
        out.push(pn.circle(by, BUBBLE, { penWeight: 0.35, fill: "solid", fillColor: "#ffffff" }));
        const word = (t: string, size: number, up: number) => out.push(text({ x: by.x, y: by.y + up * look.k }, t, size, { align: "center", bold: true }));
        if (!p.detailSheet) word(m.letter, 3, -1.08);
        else {
          const size = Math.min(2.2, (2.2 * 1.6 * BUBBLE) / textWidth(p.detailSheet, 2.2, true));
          word(m.letter, 3, 0.7);
          word(p.detailSheet, size, -0.6 - 0.8 * size);
          out.push(pn.seg({ x: by.x - BUBBLE * look.k, y: by.y }, { x: by.x + BUBBLE * look.k, y: by.y }, { penWeight: 0.18 }));
        }
      }
      for (const n of c.notes) out.push(text(page(x + c.box.x1 + 7, y + n.y), n.text.join("\n"), TEXT, { tip: page(x + n.tip.x, y + n.tip.y), ...(n.engineer ? { color: ENGINEER } : {}) }));
      const [tx, ty] = [i * wide + PAD + 5, bottom + PAD + 5];
      out.push(pn.circle(page(tx, ty), 5, { penWeight: 0.35 }), text(page(tx, ty - 1.6), c.cut.name, Math.min(4.5, 28 / Math.max(1, textWidth(c.cut.name, 4.5, true))), { align: "center", bold: true }));
      out.push(text(page(tx + 8, ty + 0.6), `SECTION ${sectionTitle(p, c.cut.x)}`, 4, { bold: true }), text(page(tx + 8, ty - 4.4), `${name ? `${name}   ` : ""}SCALE: ${detailScale(s.scale, doc)}`, TEXT));
      if (i) out.push(line([page(i * wide, bottom), page(i * wide, top)], { penWeight: 0.18 }));
    });
    out.push(line([page(0, bottom), page(W, bottom)], { penWeight: 0.18 }));
    top = bottom;
  });
  out.push(...words.draw(pn, `WALL SECTIONS${name ? `: ${name}` : ""}`, words.tall));
  return out;
}

function fixingShapes(doc: Doc, set: PanelView, look: DetailsLook): Entity[] {
  const { of: p } = set;
  const { k } = look;
  const s = set.fixing!;
  const f = fixings(p, s, doc.units);
  const pn = pen(look);
  const { page, line, text } = pn;
  const boards = p.system === "phenolic";
  const table: TableSpec = { rows: boards ? drillRows(f, doc.units) : clipRows(f, doc.units), height: TEXT, lines: "grid", header: true };
  // Many equal panels: their numbers wrap.
  const room = Math.max(70, ...table.rows.map((r) => (r[0].length > 24 ? 0 : textWidth(r[0], TEXT))));
  table.widths = table.rows[0].map((_, i) => (i ? 0 : room));
  const list = layoutTable(table);
  const listWide = Math.max(...list.lines.flat().map((q) => q.x));
  const listTall = -Math.min(...list.lines.flat().map((q) => q.y));
  const [w, h] = [p.width / k, p.height / k];
  // Room for the clips drawn beside a corner.
  const beside = p.corners?.left?.kind === "wraps" ? 3 : 0;
  const [left, below, above] = [PAD + DIM + 6 + (boards ? 0 : ORDINATE + beside), DIM + 6 + (boards ? ORDINATE : 0), 12];
  const W = Math.max(left + w + PAD + 4, listWide + 2 * PAD, 200);
  const words = noteLines([...f.warnings.map((x) => x.toUpperCase()), ...fixingNotes(p, s, f, doc.units)], W - 2 * PAD - 8);
  const H = words.tall + listTall + PAD + TITLE + below + h + above;
  const out: Entity[] = [line([page(0, 0), page(W, 0), page(W, H), page(0, H)], { penWeight: 0.35 }, true)];
  const [x0, y0] = [left + (W - left - w - PAD - 4) / 2, H - above - h];
  const on = (q: Vec2): Vec2 => page(x0 + q.x / k, y0 + q.y / k);
  const box = (x: number, y: number, bw: number, bh: number) => [{ x, y }, { x: x + bw, y }, { x: x + bw, y: y + bh }, { x, y: y + bh }].map(on);
  out.push(line(p.outline ? p.outline.map(on) : box(0, 0, p.width, p.height), { penWeight: 0.35 }, true));
  for (const { panel } of f.panels) out.push({ ...line(panel.outer.map(on), { penWeight: 0.18, fill: "solid", fillColor: "#f3f4f2" }, true), ...(panel.holes.length ? { holes: panel.holes.map((r) => r.map(on)) } : {}) } as Entity);
  for (const o of p.openings) {
    const b = box(o.x, o.y, o.width, o.height);
    out.push(line(b, { penWeight: 0.35, fill: "solid", fillColor: "#ffffff" }, true));
    if (o.name) out.push(text(on({ x: o.x + o.width / 2, y: o.y + o.height / 2 - 0.36 * 3 * k }), o.name, 3, { align: "center" }));
  }
  for (const b of f.bars) {
    // Where a rail ends at another one, the gap between them shows.
    const cut = boards && b.b.y < p.height - 1 && f.bars.some((o) => o.a.x === b.a.x && Math.abs(o.a.y - b.b.y) < 1) ? 1.2 * k : 0;
    out.push(pn.seg(on(b.a), on({ x: b.b.x, y: b.b.y - cut }), HOLD));
    if (cut) out.push(pn.seg(on({ x: b.b.x - 1.6 * k, y: b.b.y }), on({ x: b.b.x + 1.6 * k, y: b.b.y }), { color: HOLD.color, penWeight: 0.35 }));
  }
  const black = "#20262b";
  for (const { panel, holds } of f.panels) {
    // The number where it hides the least.
    const size = 3;
    const half = { x: (textWidth(panel.mark, size, true) / 2 + 0.8) * k, y: 0.75 * size * k };
    const { label: l } = panel;
    const spots = [0.5, 0.4, 0.6, 0.32, 0.68, 0.25, 0.75].flatMap((fy) => [0.5, 0.35, 0.65, 0.25, 0.75].map((fx) => ({ x: l.x0 + fx * (l.x1 - l.x0), y: l.y0 + fy * (l.y1 - l.y0) })));
    const cost = (q: Vec2) =>
      10 * holds.filter((o) => Math.abs(o.at.x - q.x) < half.x + k && Math.abs(o.at.y - q.y) < half.y + k).length +
      3 * f.bars.filter((b) => Math.max(b.a.x, b.b.x) > q.x - half.x && Math.min(b.a.x, b.b.x) < q.x + half.x && Math.max(b.a.y, b.b.y) > q.y - half.y && Math.min(b.a.y, b.b.y) < q.y + half.y).length +
      (Math.abs(q.x - l.x0) < half.x || Math.abs(q.x - l.x1) < half.x ? 20 : 0);
    const q = spots.reduce((a, b) => (cost(b) < cost(a) - 1e-9 ? b : a));
    out.push(line([{ x: q.x - half.x, y: q.y - half.y }, { x: q.x + half.x, y: q.y - half.y }, { x: q.x + half.x, y: q.y + half.y }, { x: q.x - half.x, y: q.y + half.y }].map(on), { fill: "solid", fillColor: "#f3f4f2", noOutline: true }, true));
    out.push(text(on({ x: q.x, y: q.y - 0.36 * size * k }), panel.mark, size, { align: "center", bold: true }));
    for (const o of holds) {
      const c = on(o.at);
      if (boards) out.push(pn.circle(c, 0.9, { penWeight: 0.18, fill: "solid", fillColor: o.fixed ? black : "#ffffff" }));
      else {
        const [a, b] = [clipLong(doc.units) / 2, 0.5 * k];
        if (o.dir) {
          const [d, n] = [o.dir, { x: -o.dir.y, y: o.dir.x }];
          out.push(line([[-a, -b], [a, -b], [a, b], [-a, b]].map(([u, v]) => ({ x: c.x + d.x * u + n.x * v, y: c.y + d.y * u + n.y * v })), { fill: "solid", fillColor: black, penWeight: 0.13 }, true));
          continue;
        }
        const [dx, dy] = o.up ? [b, a] : [a, b];
        // On the far edge of a folded panel: beside the corner, and open.
        if (o.beyond) c.x += (o.beyond === "left" ? -1.8 : 1.8) * k;
        out.push(line([{ x: c.x - dx, y: c.y - dy }, { x: c.x + dx, y: c.y - dy }, { x: c.x + dx, y: c.y + dy }, { x: c.x - dx, y: c.y + dy }], { fill: "solid", fillColor: o.beyond ? "#ffffff" : black, penWeight: 0.13 }, true));
      }
    }
  }
  // Where the rails are from the left end, or the girts from the bottom: all from one point, so that no error adds up.
  const near = (v: number[]) => v.sort((a, b) => a - b).filter((n, i, all) => !i || n - all[i - 1] > 1);
  const size = 2.2;
  // The ends of the wall have the overall dimension.
  const places = near(f.bars.filter((b) => !b.edge).map((b) => (boards ? b.a.x : b.a.y))).filter((v) => v >= 1 && v <= (boards ? p.width : p.height) - 1);
  const spread = apart(places.map((v) => v / k), size * 1.3);
  for (const [i, v] of places.entries()) {
    const words = sizeWords(doc, v);
    const at = boards ? { x: x0 + v / k, y: y0 } : { x: x0 - beside, y: y0 + v / k };
    const to = boards ? { x: x0 + spread[i], y: y0 } : { x: x0 - beside, y: y0 + spread[i] };
    const [dx, dy] = boards ? [0, -1] : [-1, 0];
    out.push(pn.seg(page(at.x + 1 * dx, at.y + 1 * dy), page(to.x + 4 * dx, to.y + 4 * dy), { penWeight: 0.18 }));
    const word = text(page(to.x + 5 * dx + (boards ? 0.36 * size : 0), to.y + 5 * dy - (boards ? 0 : 0.36 * size)), words, size, { align: "right" });
    out.push(boards ? { ...word, rotation: Math.PI / 2 } : word);
  }
  const overall = (a: Vec2, b: Vec2, linePoint: Vec2, mm: number) => out.push(pn.dim(on(a), on(b), linePoint, mm, sizeWords(doc, mm)));
  overall({ x: 0, y: 0 }, { x: p.width, y: 0 }, page(x0 + w / 2, y0 - (boards ? ORDINATE : 0) - DIM), p.width);
  overall({ x: 0, y: 0 }, { x: 0, y: p.height }, page(x0 - (boards ? 0 : ORDINATE + beside) - DIM, y0 + h / 2), p.height);

  let y = y0 - below - 6;
  out.push(text(page(PAD, y), `FASTENING LAYOUT${p.name ? `: ${p.name.toUpperCase()}` : ""}`, 5, { bold: true }));
  out.push(text(page(PAD, y - 6), `SCALE: ${detailScale(k, doc)}   ${boards ? "RAILS AND RIVETS" : p.face ? "SUPPORTS AND CLIPS" : "GIRTS AND CLIPS"}, ${p.face ? "REFLECTED PLAN" : "SEEN FROM OUTSIDE"} *`, TEXT));
  y -= 11;
  for (const t of list.texts) out.push(text(page(PAD + t.at.x, y + t.at.y), t.text, t.height, { align: t.align, ...(t.bold ? { bold: true } : {}) }));
  for (const [a, b] of list.lines) out.push(pn.seg(page(PAD + a.x, y + a.y), page(PAD + b.x, y + b.y), { penWeight: 0.18 }));
  out.push(...words.draw(pn, "NOTES", words.tall));
  return out;
}

/** The shapes of a view. `T` takes its lower left corner to its place. */
export function viewShapes(doc: Doc, set: PanelView, T: Transform2D, look: DetailsLook): Entity[] {
  const out = set.kind === "sections" ? sectionShapes(doc, set, look) : fixingShapes(doc, set, look);
  const placed = out.map((e) => transformEntity(e, T));
  placed[0] = { ...(placed[0] as PolylineEntity), panelView: { ...set, k: look.k, shapes: placed.length } };
  return placed;
}

// ------------------------------------------------------------- finding and following

export interface FoundView {
  carrier: PolylineEntity;
  members: Entity[];
  set: PanelView;
  place: Transform2D;
}
export const VIEW_CHANGED = "This view was changed by hand (scaled, or a part moved, added or removed), so it can't be drawn again.";
const ZERO: Transform2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** The view this object belongs to. "changed" when it was scaled, mirrored or altered by hand. */
export function viewOfPanels(doc: CadDocument, e: Entity | undefined): FoundView | "changed" | null {
  const group = e?.groups?.at(-1);
  if (!group) return null;
  const members = doc.entities.filter((x) => x.groups?.at(-1) === group);
  const carriers = members.filter((x): x is PolylineEntity => x.kind === "polyline" && !!x.panelView);
  if (!carriers.length) return null;
  const [carrier] = carriers;
  const { k, shapes, ...set } = carrier.panelView!;
  if (carriers.length > 1 || members.length !== shapes || carrier.points.length !== 4) return "changed";
  const [o, r] = carrier.points;
  // A fill without an outline comes back from a DXF as a polygon.
  const now = members.filter((x) => x.kind === "polyline" || x.kind === "polygon");
  for (const units of new Set<UnitSystem>([doc.units, "architectural", "mm"])) {
    const was = viewShapes({ ...doc, units }, set, ZERO, { newId: () => "x", layerId: "x", k, groups: ["x"] }).filter((x): x is PolylineEntity => x.kind === "polyline");
    const width = was[0].points[1].x;
    const [c, s] = [(r.x - o.x) / width, (r.y - o.y) / width];
    if (Math.abs(Math.hypot(c, s) - 1) > 1e-6 || was.length !== now.length) continue;
    const place: Transform2D = { a: c, b: s, c: -s, d: c, e: o.x, f: o.y };
    if (was.every((x, i) => x.points.length === now[i].points.length && x.points.every((q, j) => dist(apply(place, q), now[i].points[j]) <= 1e-6 * width + 1e-3))) return { carrier, members, set, place };
  }
  return "changed";
}

/** The views that belong to a panel layout. Ones changed by hand are left out. */
export function viewsFor(doc: CadDocument, layout: Id, kind?: PanelView["kind"]): FoundView[] {
  return doc.entities.flatMap((e) => {
    const v = e.kind === "polyline" && e.panelView?.layout === layout && (!kind || e.panelView.kind === kind) ? viewOfPanels(doc, e) : null;
    return v && v !== "changed" ? [v] : [];
  });
}

/** The fastening layout that goes with a panel layout: its settings, "changed" when it was altered by hand, or null when there is none. */
export function fixingFor(doc: CadDocument, layout: Id, p: PanelLayout): FixingSettings | "changed" | null {
  const [found] = viewsFor(doc, layout, "fixings");
  if (found) return found.set.fixing ?? fixingDefaults(doc.units, p);
  return doc.entities.some((e) => e.kind === "polyline" && e.panelView?.kind === "fixings" && e.panelView.layout === layout) ? "changed" : null;
}

export const viewAgain = (doc: CadDocument, v: FoundView, set: PanelView, newId: () => Id, was?: CadDocument): { shapes: Entity[]; layouts?: Layout[] } => setAgain(doc, v, (T, look) => viewShapes(doc, set, T, look), newId, was);

/** What sections start with: the wall as the details of this layout show it, when it has them. */
export function sectionStart(doc: CadDocument, layout: PanelLayout, id: Id): SectionSettings {
  const from: PanelDetails = detailsFor(doc, id)[0]?.spec ?? detailDefaults(layout.system === "phenolic" ? "phenolic" : "composite", doc.units);
  return sectionDefaults(doc.units, from);
}
export const viewStart = (doc: CadDocument, kind: PanelView["kind"], layout: PanelLayout, id: Id): PanelView => ({ kind, of: layout, layout: id, columns: 1, ...(kind === "sections" ? { section: sectionStart(doc, layout, id) } : { fixing: fixingDefaults(doc.units, layout) }) });

/** The next free numbers for sections, counted through the whole set of drawings. */
export function cutNames(doc: CadDocument, count: number): string[] {
  const taken = new Set(doc.entities.flatMap((e) => (e.kind === "polyline" ? (e.panels?.cuts ?? []).map((c) => c.name) : [])));
  const out: string[] = [];
  for (let n = 1; out.length < count; n++) if (!taken.has(String(n))) out.push(String(n));
  return out;
}

/** Good places to cut a wall: through its widest window, its widest door, and where it is solid from bottom to top. */
export function usualCuts(p: PanelLayout, units: UnitSystem): number[] {
  const wide = (door: boolean) => [...p.openings].filter((o) => (o.y <= 1) === door).sort((a, b) => b.width - a.width)[0];
  const sides = [0, ...p.openings.flatMap((o) => [o.x, o.x + o.width]), p.width].sort((a, b) => a - b);
  const solid = sides.slice(1).map((b, i): [number, number] => [sides[i], b]).filter(([a, b]) => b - a > 100 && !p.openings.some((o) => o.x < b - 1 && o.x + o.width > a + 1)).sort((m, n) => n[1] - n[0] - (m[1] - m[0]))[0];
  const { panels } = layoutPanels(p, units);
  // As near the middle as it can be without running along a joint or beside one.
  const place = ([a, b]: [number, number]) => {
    const tries = [0.4, 0.45, 0.35, 0.55, 0.3, 0.6, 0.25, 0.7, 0.2, 0.8].map((t) => a + t * (b - a));
    const clear = (x: number) => panels.some((q) => x > q.x && x < q.x + q.width) && (!p.outline || outlineSpans(p.outline, x, true).length === 1) && !panels.some((q) => Math.min(Math.abs(x - q.x), Math.abs(x - q.x - q.width)) < 50);
    return tries.find(clear) ?? tries[0];
  };
  const spans = [wide(false), wide(true)].flatMap((o): [number, number][] => (o ? [[o.x, o.x + o.width]] : []));
  // Numbered from left to right, as they stand on the elevation.
  return [...spans, ...(solid ? [solid] : [])].map(place).sort((a, b) => a - b);
}

/** A new view, as one step after `before`, on the sheet or on one of its own. */
export function placeView(doc: CadDocument, ctx: PrimContext | undefined, set: PanelView, at: Vec2 | null, look: DetailsLook, columns: number | undefined, before: Op[] = []): PlacedDetails {
  const tab = set.kind === "sections" ? "Wall Sections" : "Fastening Layout";
  const counts = columns ? [columns] : set.kind === "sections" ? [4, 3, 2, 1].filter((n) => n <= Math.max(1, set.of.cuts?.length ?? 1)) : [1];
  return placeSet(doc, ctx, { label: tab, tab, counts, draw: (n, k, to) => viewShapes(doc, { ...set, columns: n }, { ...ZERO, e: to.x, f: to.y }, { ...look, k }) }, at, look, before);
}

/** The holes that were copied onto the panels of a layout, by the panel's place in the picture, as `cuttingFiles` takes them. */
export function copiedHolesOf(doc: CadDocument, ctx: PrimContext | undefined, carrier: Entity, pic: PanelPicture) {
  const found = new Map<number, { at: { x: number; y: number }; fixed?: true; r: number }[]>();
  const origin = entityBBox(carrier, ctx ?? {});
  if (!origin) return found;
  for (const e of doc.entities) {
    if (e.kind !== "circle" || e.bufferOf || !e.tags?.includes(HOLE_TAG)) continue;
    const at = { x: e.center.x - origin.minX, y: e.center.y - origin.minY };
    const i = pic.panels.findIndex((q) => at.x >= q.x && at.x <= q.x + q.width && at.y >= q.y && at.y <= q.y + q.height);
    if (i < 0) continue;
    found.set(i, [...(found.get(i) ?? []), { at, ...(e.tags.includes(FIXED_TAG) ? { fixed: true as const } : {}), r: e.r }]);
  }
  return found;
}
