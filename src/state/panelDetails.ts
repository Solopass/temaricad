// A set of panel details in the drawing: one group of plain shapes in a frame. The frame carries what the set is
// made from, so it can be opened, changed and drawn again where it stands, and follows its panel layout.
import { type DetailKind, type DetailPicture, type Look, type PanelDetails, DETAIL_TITLES, detailLetter, detailNotes, drawDetail } from "../kernel/panelDetails";
import { isImperial, sizeText } from "../kernel/panels";
import { transformEntity } from "../kernel/edit";
import { LINE_HEIGHT, textLines, wrapText } from "../kernel/textMetrics";
import { type Transform2D, apply } from "../kernel/transform";
import type { CadDocument, DimensionEntity, Entity, Id, PolylineEntity, StyleRef, TextEntity } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import type { Op, Patch } from "./ops";
import { canSelect } from "./selection";

export interface DetailsLook {
  newId(): Id;
  layerId: Id;
  /** The scale of that layer. */
  k: number;
  /** Outermost first; the last one is the set's own group. */
  groups: Id[];
  tags?: string[];
}
type Doc = Pick<CadDocument, "units">;

// Paper mm.
const TEXT = 2.5;
const WORDS = 46;
const AWAY = 7;
const PAD = 6;
const DIM = 7;
const TITLE = 17;
const BUBBLE = 5;
export const ENGINEER = "#0a4fb0";
const WARN = "#b00018";

/** Wood and concrete are cut through; insulation gets a tint under its pattern. */
const LOOKS: Record<Look, StyleRef> = {
  panel: { fill: "solid", fillColor: "#8fa79d", penWeight: 0.35 },
  metal: { fill: "solid", fillColor: "#b9bfc6", penWeight: 0.18 },
  seen: { fill: "solid", fillColor: "#f1f2f4", penWeight: 0.13 },
  insulation: { fill: "solid", fillColor: "#f8edc4", penWeight: 0.13 },
  sheathing: { fill: "solid", fillColor: "#e6e0d6", penWeight: 0.25 },
  wood: { fill: "solid", fillColor: "#e8c998", penWeight: 0.25 },
  concrete: { fill: "concrete", penWeight: 0.35 },
  sealant: { fill: "solid", fillColor: "#5b5f66", penWeight: 0.13 },
  rod: { fill: "solid", fillColor: "#ffffff", penWeight: 0.18 },
  strip: { fill: "solid", fillColor: "#5f7a6f", penWeight: 0.18 },
  frame: { fill: "solid", fillColor: "#d9dde2", penWeight: 0.35 },
  glass: { fill: "solid", fillColor: "#cfe6f2", penWeight: 0.13 },
  fastener: { fill: "solid", fillColor: "#3c4046", penWeight: 0.13 },
  membrane: { color: "#1f6fc4", penWeight: 0.7 },
  flashing: { penWeight: 0.6 },
  hidden: { dash: "dashed", penWeight: 0.25 },
  thin: { penWeight: 0.13 },
  perforated: { dash: "dotted", penWeight: 0.6 },
};

/** Half size is 6" = 1'-0". */
export const detailScale = (scale: number, doc: Doc) => (isImperial(doc.units) ? `${sizeText((12 * 25.4) / scale, doc.units)} = 1'-0"` : `1:${+scale.toFixed(2)}`);

interface Placed {
  pic: DetailPicture;
  /** Size of its cell and where its picture starts in it, paper mm from the lower left. */
  notes: { text: string[]; tip: Vec2; left: boolean; y: number; engineer: boolean }[];
  size: [number, number];
  low: number;
  high: number;
}

/** Words beside a picture, at the height of what they point at but never over each other. All in paper mm from the picture's own zero. */
function place(pic: DetailPicture, s: number): Placed {
  const b = { x0: pic.box.x0 / s, x1: pic.box.x1 / s, y0: pic.box.y0 / s, y1: pic.box.y1 / s };
  const middle = (b.x0 + b.x1) / 2;
  const gap = 1.6;
  const all = pic.notes.map((n) => ({ text: wrapText(n.text + (n.engineer ? " *" : ""), TEXT, WORDS), tip: { x: n.tip.x / s, y: n.tip.y / s }, left: false, y: 0, engineer: !!n.engineer }));
  const tall = (n: { text: string[] }) => n.text.length * LINE_HEIGHT * TEXT;
  // The left half of the words goes left, so that both columns are about as long.
  const total = all.reduce((sum, n) => sum + tall(n) + gap, 0);
  let sum = 0;
  for (const n of [...all].sort((m, n) => m.tip.x - n.tip.x || m.tip.y - n.tip.y)) {
    n.left = sum + tall(n) / 2 < total / 2 && n.tip.x < middle + 0.15 * (b.x1 - b.x0);
    sum += tall(n) + gap;
  }
  let [low, high] = [b.y0, b.y1];
  for (const left of [true, false]) {
    const column = all.filter((n) => n.left === left).sort((m, n) => n.tip.y - m.tip.y);
    const need = column.reduce((v, n) => v + tall(n) + gap, 0);
    let y = Math.max(b.y1, (b.y0 + b.y1) / 2 + need / 2);
    let room = need;
    for (const n of column) {
      // As level with its tip as the words above and below allow.
      const bottom = Math.min(b.y0, (b.y0 + b.y1) / 2 - need / 2);
      y = Math.min(y, Math.max(n.tip.y + 0.8 * TEXT, bottom + room));
      n.y = y - 0.75 * TEXT;
      y -= tall(n) + gap;
      room -= tall(n) + gap;
      high = Math.max(high, n.y + TEXT);
      low = Math.min(low, y);
    }
  }
  return { pic, notes: all, size: [b.x1 - b.x0 + 2 * (WORDS + AWAY + PAD), 0], low, high };
}

/** The shapes of a set. `T` takes its lower left corner to its place. */
export function detailShapes(doc: Doc, p: PanelDetails, T: Transform2D, look: DetailsLook): Entity[] {
  const { k } = look;
  const base = () => ({ id: look.newId(), layerId: look.layerId, groups: look.groups, ...(look.tags?.length ? { tags: look.tags } : {}) });
  const cells = p.details.map((kind) => place(drawDetail(p, kind, doc.units), p.scale));
  const columns = Math.min(p.columns, cells.length);
  const wide = Math.max(...cells.map((c) => c.size[0] + (c.pic.dims.some((d) => d.off === "left") ? 2 * DIM : 0)));
  const rows: Placed[][] = [];
  cells.forEach((c, i) => (i % columns ? rows.at(-1)! : rows[rows.push([]) - 1]).push(c));
  const foot = (c: Placed) => c.low - (c.pic.dims.some((d) => d.off === "bottom") ? DIM + 3 : 0);
  const talls = rows.map((r) => Math.max(...r.map((c) => c.high + (c.pic.dims.some((d) => d.off === "top") ? DIM + 5 : 0) - foot(c))) + TITLE + 2 * PAD);
  const words = detailNotes(p).map((n, i, all) => wrapText(n, TEXT, Math.min(260, columns * wide - 2 * PAD - 8), i === all.length - 1));
  const notesTall = 14 + words.reduce((v, l) => v + l.length * TEXT * LINE_HEIGHT + 1, 0) + PAD;
  const [W, H] = [columns * wide, talls.reduce((a, b) => a + b, 0) + notesTall];

  const at = (x: number, y: number): Vec2 => ({ x: x * k, y: y * k });
  const line = (pts: Vec2[], style: StyleRef, closed = false): Entity => ({ ...base(), kind: "polyline", closed, points: pts, style });
  const text = (x: number, y: number, words: string, height: number, o: { align?: TextEntity["align"]; bold?: boolean; color?: string; tip?: Vec2 } = {}): TextEntity => ({
    ...base(), kind: "text", position: at(x, y), text: words, height, rotation: 0, align: o.align ?? "left",
    ...(o.tip ? { callout: { points: [o.tip] } } : {}),
    ...(o.bold || o.color ? { style: { ...(o.bold ? { bold: true as const } : {}), ...(o.color ? { color: o.color } : {}) } } : {}),
  });
  const out: Entity[] = [line([at(0, 0), at(W, 0), at(W, H), at(0, H)], { penWeight: 0.35 }, true)];
  let top = H;
  rows.forEach((row, r) => {
    const bottom = top - talls[r];
    row.forEach((c, i) => {
      const left = i * wide;
      const { box, pieces, dims } = c.pic;
      // The picture's own zero on the paper: in the middle of the cell, standing on the title.
      const x = left + wide / 2 - (box.x0 + box.x1) / 2 / p.scale;
      const y = bottom + PAD + TITLE - foot(c);
      const on = (q: Vec2) => at(x + q.x / p.scale, y + q.y / p.scale);
      for (const q of pieces) {
        const paint = q.look === "panel" && p.color ? { ...LOOKS.panel, fillColor: p.color } : LOOKS[q.look];
        // Open lines have no inside; a thin closed shape is a shim.
        const style = q.closed || !paint.fill ? paint : { ...paint, fill: undefined, fillColor: undefined };
        if (q.r) out.push({ ...base(), kind: "circle", center: on(q.pts[0]), r: (q.r / p.scale) * k, style });
        else out.push(line(q.pts.map(on), style, q.closed));
        if (q.look === "insulation") out.push(line(q.pts.map(on), { fill: "crosshatch", noOutline: true, color: "#cdb56a", penWeight: 0.13, fillScale: 1.5 }, true));
        if (q.look === "sheathing") out.push(line(q.pts.map(on), { fill: "sand", noOutline: true, color: "#8d8371", penWeight: 0.13 }, true));
        if (q.look === "wood") out.push(line(q.pts.map(on), { fill: "wood", noOutline: true, color: "#a9793c", penWeight: 0.13 }, true));
      }
      for (const d of dims) {
        const [a, b] = [on(d.a), on(d.b)];
        const linePoint = d.off === "left" ? { x: Math.min(a.x, b.x) - DIM * k, y: (a.y + b.y) / 2 } : { x: (a.x + b.x) / 2, y: d.off === "top" ? Math.max(a.y, b.y) + DIM * k : Math.min(a.y, b.y) - DIM * k };
        const real = dist(d.a, d.b);
        out.push({ ...base(), kind: "dimension", dimType: "aligned", points: [a, b], refs: [null, null], linePoint, real, textOverride: sizeText(real, doc.units) } as DimensionEntity);
      }
      const dimLeft = dims.some((d) => d.off === "left") ? DIM : 0;
      for (const n of c.notes) {
        const nx = n.left ? x + box.x0 / p.scale - AWAY - dimLeft : x + box.x1 / p.scale + AWAY;
        out.push(text(nx, y + n.y, n.text.join("\n"), TEXT, { align: n.left ? "right" : "left", tip: at(x + n.tip.x, y + n.tip.y), ...(n.engineer ? { color: ENGINEER } : {}) }));
      }
      const [tx, ty] = [left + PAD + BUBBLE, bottom + PAD + BUBBLE];
      out.push({ ...base(), kind: "circle", center: at(tx, ty), r: BUBBLE * k, style: { penWeight: 0.35 } });
      out.push(text(tx, ty - 1.6, detailLetter(c.pic.kind), 4.5, { align: "center", bold: true }));
      out.push(text(tx + BUBBLE + 3, ty + 0.6, DETAIL_TITLES[c.pic.kind], 4, { bold: true }));
      out.push(text(tx + BUBBLE + 3, ty - 4.4, `SCALE: ${detailScale(p.scale, doc)}`, TEXT));
      if (i) out.push(line([at(left, bottom), at(left, top)], { penWeight: 0.18 }));
    });
    out.push(line([at(0, bottom), at(W, bottom)], { penWeight: 0.18 }));
    top = bottom;
  });
  let y = notesTall - 8;
  out.push(text(PAD, y, `PANEL DETAILS${p.name ? `: ${p.name.toUpperCase()}` : ""}`, 4, { bold: true }));
  y -= 6;
  words.forEach((lines, i) => {
    const warn = i === words.length - 1;
    out.push(text(PAD, y, `${i + 1}.  ${lines.join("\n      ")}`, TEXT, warn ? { bold: true, color: WARN } : lines[0].startsWith("*") ? { color: ENGINEER } : {}));
    y -= textLines(lines.join("\n")).length * TEXT * LINE_HEIGHT + 1;
  });
  const placed = out.map((e) => transformEntity(e, T));
  placed[0] = { ...(placed[0] as PolylineEntity), panelDetails: { ...p, k, shapes: placed.length } };
  return placed;
}

export interface FoundDetails {
  carrier: PolylineEntity;
  members: Entity[];
  spec: PanelDetails;
  place: Transform2D;
}
export const DETAILS_CHANGED = "These panel details were changed by hand (scaled, or a part moved, added or removed), so they can't be drawn again.";

/** The set of details this object belongs to. "changed" when it was scaled, mirrored or altered by hand. */
export function detailsOf(doc: CadDocument, e: Entity | undefined): FoundDetails | "changed" | null {
  const group = e?.groups?.at(-1);
  if (!group) return null;
  const members = doc.entities.filter((x) => x.groups?.at(-1) === group);
  const carriers = members.filter((x): x is PolylineEntity => x.kind === "polyline" && !!x.panelDetails);
  if (!carriers.length) return null;
  const [carrier] = carriers;
  const { k, shapes, ...spec } = carrier.panelDetails!;
  if (carriers.length > 1 || members.length !== shapes || carrier.points.length !== 4) return "changed";
  const [o, r] = carrier.points;
  // Drawn again as it was, and laid over what is there.
  const flat = detailShapes(doc, spec, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, { newId: () => "x", layerId: "x", k, groups: ["x"] });
  const width = (flat[0] as PolylineEntity).points[1].x;
  const [c, s] = [(r.x - o.x) / width, (r.y - o.y) / width];
  if (Math.abs(Math.hypot(c, s) - 1) > 1e-6) return "changed";
  const place: Transform2D = { a: c, b: s, c: -s, d: c, e: o.x, f: o.y };
  const near = (a: Vec2, b: Vec2) => dist(apply(place, a), b) <= 1e-6 * width + 1e-3;
  const [was, now] = [flat, members].map((list) => list.filter((x): x is PolylineEntity => x.kind === "polyline"));
  if (was.length !== now.length || was.some((x, i) => x.points.length !== now[i].points.length || x.points.some((q, j) => !near(q, now[i].points[j])))) return "changed";
  return { carrier, members, spec, place };
}

export function newDetails(doc: Doc, p: PanelDetails, at: Vec2, look: DetailsLook): Entity[] {
  return detailShapes(doc, p, { a: 1, b: 0, c: 0, d: 1, e: at.x, f: at.y }, look);
}

/** Draws a changed set where the old one stands. Its upper left corner stays. */
export function redrawDetails(doc: CadDocument, v: FoundDetails, p: PanelDetails, newId: () => Id): { patch: Patch; shapes: Entity[] } {
  const look = { newId, layerId: v.carrier.layerId, k: doc.layers.find((l) => l.id === v.carrier.layerId)?.scale || 1, groups: v.carrier.groups!, tags: v.carrier.tags };
  const tall = (list: Entity[]) => dist((list[0] as PolylineEntity).points[0], (list[0] as PolylineEntity).points[3]);
  const trial = detailShapes(doc, p, v.place, look);
  const corner = apply(v.place, { x: 0, y: tall([v.carrier]) - tall(trial) });
  const shapes = detailShapes(doc, p, { ...v.place, e: corner.x, f: corner.y }, look);
  const ids = new Set(v.members.map((e) => e.id));
  const start = doc.entities.findIndex((e) => ids.has(e.id));
  const ops: Op[] = doc.entities.flatMap((entity, index): Op[] => (ids.has(entity.id) ? [{ op: "remove", entity, index }] : [])).reverse();
  ops.push(...shapes.map((entity, i): Op => ({ op: "add", entity, index: start + i })));
  return { patch: { label: "Change Panel Details", ops }, shapes };
}

/** The sets that belong to a panel layout. Ones changed by hand are left out. */
export function detailsFor(doc: CadDocument, layout: Id): FoundDetails[] {
  return doc.entities.flatMap((e) => {
    const v = e.kind === "polyline" && e.panelDetails?.layout === layout ? detailsOf(doc, e) : null;
    return v && v !== "changed" ? [v] : [];
  });
}

export function openPanelDetails() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "panelDetails.open" }));
}

/** The set in the selection; a text says why it can't be opened. */
export function selectedDetails(doc: CadDocument, selection: ReadonlySet<Id>): FoundDetails | string | null {
  const hit = doc.entities.find((e) => selection.has(e.id) && !!e.groups?.length && detailsOf(doc, e));
  const v = detailsOf(doc, hit);
  if (v === "changed") return DETAILS_CHANGED;
  return v && v.members.some((e) => !canSelect(doc, e)) ? "Part of these panel details is locked, or on a hidden or locked layer. Unlock it first." : v;
}
export type { DetailKind };
