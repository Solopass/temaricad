// A set of panel details in the drawing: one group of plain shapes in a frame. The frame carries what the set is
// made from, so it can be opened, changed and drawn again where it stands, and follows its panel layout.
import { type DetailKind, type DetailPicture, type Look, type PanelDetails, DETAIL_KINDS, DETAIL_TITLES, detailDefaults, detailLetter, detailNotes, drawDetail, readDetails } from "../kernel/panelDetails";
import { ENDS, type PanelLayout, isDoor, isImperial, layoutPanels, sizeText, uprightOnly } from "../kernel/panels";
import type { PrimContext } from "../kernel/prims";
import { transformEntity } from "../kernel/edit";
import { LINE_HEIGHT, textLines, wrapText } from "../kernel/textMetrics";
import { type Transform2D, apply } from "../kernel/transform";
import type { BBox, CadDocument, DimensionEntity, Entity, Id, Layout, PolylineEntity, StyleRef, TextEntity, UnitSystem } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { fitOnSheet, larger, sheetOps, sheetWords, measuring, onSheet, over, takenBy } from "./fitSheet";
import type { Op, Patch } from "./ops";
import { canSelect } from "./selection";
import { normalizeSheet, paperMm, sheetBounds } from "./sheetModel";
import { sheetRoom } from "./titleBlock";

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
export const LOOKS: Record<Look, StyleRef> = {
  panel: { fill: "solid", fillColor: "#7f978d", penWeight: 0.2 },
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
  membrane: { color: "#1f6fc4", penWeight: 0.6 },
  flashing: { penWeight: 0.5 },
  hidden: { dash: "dashed", penWeight: 0.25 },
  thin: { penWeight: 0.13 },
  perforated: { dash: "dotted", penWeight: 0.6 },
  earth: { fill: "earth", noOutline: true, penWeight: 0.13, color: "#7a6a55" },
  board: { fill: "solid", fillColor: "#e9eaec", penWeight: 0.18 },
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

/** Puts words under each other beside a picture from y0 to y1, as level with their tips as the others allow. Gives back how far they reach. */
export function wordColumn(words: { text: string[]; tip: Vec2; y: number }[], y0: number, y1: number): [number, number] {
  const gap = 1.6;
  const tall = (n: { text: string[] }) => n.text.length * LINE_HEIGHT * TEXT + gap;
  const need = words.reduce((v, n) => v + tall(n), 0);
  let y = Math.max(y1, (y0 + y1) / 2 + need / 2);
  const bottom = Math.min(y0, (y0 + y1) / 2 - need / 2);
  let room = need;
  let [low, high] = [y0, y1];
  for (const n of [...words].sort((a, b) => b.tip.y - a.tip.y)) {
    y = Math.min(y, Math.max(n.tip.y + 0.8 * TEXT, bottom + room));
    n.y = y - 0.75 * TEXT;
    y -= tall(n);
    room -= tall(n);
    [low, high] = [Math.min(low, y), Math.max(high, n.y + TEXT)];
  }
  return [low, high];
}

/** Words beside a picture, at the height of what they point at but never over each other. All in paper mm from the picture's own zero. */
function place(pic: DetailPicture, s: number): Placed {
  const b = { x0: pic.box.x0 / s, x1: pic.box.x1 / s, y0: pic.box.y0 / s, y1: pic.box.y1 / s };
  const middle = (b.x0 + b.x1) / 2;
  const gap = 1.6;
  const all = pic.notes.map((n) => ({ text: wrapText(n.text + (n.engineer ? " *" : ""), TEXT, WORDS), tip: { x: n.tip.x / s, y: n.tip.y / s }, left: false, y: 0, engineer: !!n.engineer, inside: !!n.inside }));
  const tall = (n: { text: string[] }) => n.text.length * LINE_HEIGHT * TEXT;
  // The left half of the words goes left, so that both columns are about as long.
  const total = all.reduce((sum, n) => sum + tall(n) + gap, 0);
  let sum = 0;
  for (const n of [...all].sort((m, n) => m.tip.x - n.tip.x || m.tip.y - n.tip.y)) {
    n.left = !n.inside && sum + tall(n) / 2 < total / 2 && n.tip.x < middle + 0.15 * (b.x1 - b.x0);
    sum += tall(n) + gap;
  }
  let [low, high] = [b.y0, b.y1];
  for (const left of [true, false]) {
    const [lo, hi] = wordColumn(all.filter((n) => n.left === left), b.y0, b.y1);
    [low, high] = [Math.min(low, lo), Math.max(high, hi)];
  }
  return { pic, notes: all, size: [b.x1 - b.x0 + 2 * (WORDS + AWAY + PAD), 0], low, high };
}

/** The shapes of a set. `T` takes its lower left corner to its place. */
export function detailShapes(doc: Doc, p: PanelDetails, T: Transform2D, look: DetailsLook): Entity[] {
  const { k } = look;
  const base = () => ({ id: look.newId(), layerId: look.layerId, groups: look.groups, ...(look.tags?.length ? { tags: look.tags } : {}) });
  const cells = p.details.map((kind) => place(drawDetail(p, kind, doc.units), p.scale));
  const columns = Math.min(p.columns, cells.length);
  const wide = Math.max(...cells.map((c) => c.size[0]));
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
    ...(o.bold || o.color || o.tip ? { style: { ...(o.tip ? { penWeight: 0.18, endingSize: 2.2 } : {}), ...(o.bold ? { bold: true as const } : {}), ...(o.color ? { color: o.color } : {}) } } : {}),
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
        const linePoint = { x: (a.x + b.x) / 2, y: d.off === "top" ? Math.max(a.y, b.y) + DIM * k : Math.min(a.y, b.y) - DIM * k };
        const real = dist(d.a, d.b);
        out.push({ ...base(), kind: "dimension", dimType: "aligned", points: [a, b], refs: [null, null], linePoint, real, textOverride: sizeText(real, doc.units) } as DimensionEntity);
      }
      for (const n of c.notes) {
        const nx = n.left ? x + box.x0 / p.scale - AWAY : x + box.x1 / p.scale + AWAY;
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
  // A fill without an outline comes back from a DXF as a polygon.
  const now = members.filter((x) => x.kind === "polyline" || x.kind === "polygon");
  // Drawn again as it was, and laid over what is there. The words, and with them the size, follow the units it had then.
  for (const units of new Set<UnitSystem>([doc.units, "architectural", "mm"])) {
    const was = detailShapes({ units }, spec, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, { newId: () => "x", layerId: "x", k, groups: ["x"] }).filter((x): x is PolylineEntity => x.kind === "polyline");
    const width = was[0].points[1].x;
    const [c, s] = [(r.x - o.x) / width, (r.y - o.y) / width];
    if (Math.abs(Math.hypot(c, s) - 1) > 1e-6 || was.length !== now.length) continue;
    const place: Transform2D = { a: c, b: s, c: -s, d: c, e: o.x, f: o.y };
    const near = (a: Vec2, b: Vec2) => dist(apply(place, a), b) <= 1e-6 * width + 1e-3;
    if (was.every((x, i) => x.points.length === now[i].points.length && x.points.every((q, j) => near(q, now[i].points[j])))) return { carrier, members, spec, place };
  }
  return "changed";
}


export const sizeOf = (list: Entity[]): [number, number] => {
  const [a, b, , d] = (list[0] as PolylineEntity).points;
  return [dist(a, b), dist(a, d)];
};
const middleOf = (list: Entity[]): Vec2 => {
  const [a, , c] = (list[0] as PolylineEntity).points;
  return { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
};

const boxOfFrame = (list: Entity[]): BBox => {
  const { points } = list[0] as PolylineEntity;
  const [xs, ys] = [points.map((q) => q.x), points.map((q) => q.y)];
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
};

/** The smallest usual paper, and the details side by side on it, for a set on a sheet of its own. In a set with a full title block that is the paper of the other sheets when it fits there. */
function ownSheet(doc: CadDocument, sizes: { columns: number; w: number; h: number }[]): { columns: number; w: number; h: number; paper: { w: number; h: number } } {
  const base = { paperId: isImperial(doc.units) ? "letter" : "a4", landscape: true, pagesX: 1, pagesY: 1 };
  const papers = [...(doc.titleBlock?.form === "strip" ? [paperMm(normalizeSheet(doc.sheet))] : []), ...larger(base, isImperial(doc.units)).map(paperMm)];
  for (const paper of papers) {
    const room = sheetRoom(doc, paper);
    const hit = sizes.find((s) => s.w <= room.w && s.h <= room.h);
    if (hit) return { ...hit, paper };
  }
  const [last, room] = [papers.at(-1)!, sheetRoom(doc, papers.at(-1)!)];
  return { ...sizes[0], paper: { w: Math.max(last.w, sizes[0].w + last.w - room.w), h: Math.max(last.h, sizes[0].h + last.h - room.h) } };
}
const windowOn = (doc: CadDocument, paper: { w: number; h: number }, w: number, h: number) => {
  const room = sheetRoom(doc, paper);
  return { x: room.x + (room.w - w) / 2, y: Math.max(room.y, room.y + (room.h - h) / 2), w, h };
};

/** A sheet with one window on a set, with that window clear of the title block, on larger paper when it has to be. */
export function refitWindow(doc: CadDocument, l: Layout): Layout {
  const [vp] = l.viewports;
  const { paper } = ownSheet(doc, [{ columns: 1, w: vp.w, h: vp.h }]);
  return { ...l, paper, viewports: [{ ...vp, ...windowOn(doc, paper, vp.w, vp.h) }] };
}

/**
 * A set drawn again where it stands, and the sheets that show it. Its upper left corner stays, unless it now meets
 * something it was clear of. `before`: the drawing before the layout it belongs to was drawn again.
 */
export function setAgain(doc: CadDocument, v: { carrier: PolylineEntity; place: Transform2D }, draw: (T: Transform2D, look: DetailsLook) => Entity[], newId: () => Id, before = doc): { shapes: Entity[]; layouts?: Layout[] } {
  const k = doc.layers.find((l) => l.id === v.carrier.layerId)?.scale || 1;
  const look = { newId, layerId: v.carrier.layerId, k, groups: v.carrier.groups!, tags: v.carrier.tags };
  const corner = apply(v.place, { x: 0, y: sizeOf([v.carrier])[1] - sizeOf(draw(v.place, look))[1] });
  let shapes = draw({ ...v.place, e: corner.x, f: corner.y }, look);
  // What has grown over its neighbour, or was grown over, moves clear of everything.
  const shown = (l: Layout) => l.viewports.length === 1 && !!l.paper && dist({ x: l.viewports[0].cx, y: l.viewports[0].cy }, middleOf([v.carrier])) <= 1e-3 * k;
  const group = v.carrier.groups!.at(-1);
  const ctx = measuring(doc, (id) => doc.layers.find((l) => l.id === id)?.scale || 1);
  const besides = (d: CadDocument) => d.entities.filter((e) => e.groups?.at(-1) !== group);
  const [others, had] = [besides(doc), new Set(before.entities.map((e) => e.id))];
  const [old, grown] = [boxOfFrame([v.carrier]), boxOfFrame(shapes)];
  const meets = (b: BBox, ents: Entity[]) => takenBy(ents, ctx).some((o) => over(b, o, 2 * k));
  const left = new Set(others.map((e) => e.id));
  // Things drawn again have other ids: it was clear of them when it was clear of the ones before.
  const [same, again, gone] = [others.filter((e) => had.has(e.id)), others.filter((e) => !had.has(e.id)), besides(before).filter((e) => !left.has(e.id))];
  if ((meets(grown, same) && !meets(old, same)) || (meets(grown, again) && !meets(old, gone))) {
    const boxes = takenBy(others, ctx);
    const own = !!doc.layouts?.some(shown);
    const spots = [
      // Next to what is in the way, on the sheet where it stands.
      ...(own ? [] : [{ x: Math.max(...boxes.filter((b) => b.minY < grown.maxY && b.maxY > grown.minY).map((b) => b.maxX)) + 8 * k - grown.minX, y: 0 }, { x: 0, y: Math.min(...boxes.filter((b) => b.minX < grown.maxX && b.maxX > grown.minX).map((b) => b.minY)) - 8 * k - grown.maxY }]).filter((by) => onSheet(doc, [{ minX: grown.minX + by.x, maxX: grown.maxX + by.x, minY: grown.minY + by.y, maxY: grown.maxY + by.y }], k)),
      { x: Math.max(sheetBounds(doc).maxX, ...boxes.map((o) => o.maxX)) + 20 * k - grown.minX, y: 0 },
    ];
    shapes = draw({ ...v.place, e: corner.x + spots[0].x, f: corner.y + spots[0].y }, look);
  }
  // A window that showed just this set goes on showing all of it.
  const was = middleOf([v.carrier]);
  const now = middleOf(shapes);
  const [w, h] = sizeOf(shapes).map((n) => n / k + 2);
  let changed = false;
  const layouts = doc.layouts?.map((l) => {
    const [vp] = l.viewports;
    if (l.viewports.length !== 1 || !l.paper || vp.locked || dist({ x: vp.cx, y: vp.cy }, was) > 1e-3 * k) return l;
    changed = true;
    const { paper } = ownSheet(doc, [{ columns: 1, w, h }]);
    return { ...l, paper, viewports: [{ ...vp, ...windowOn(doc, paper, w, h), cx: now.x, cy: now.y, scale: k }] };
  });
  return { shapes, ...(changed ? { layouts } : {}) };
}

export const detailsAgain = (doc: CadDocument, v: FoundDetails, p: PanelDetails, newId: () => Id, was?: CadDocument) => setAgain(doc, v, (T, look) => detailShapes(doc, p, T, look), newId, was);

/** Draws a changed set where the old one stands, as one step. */
export function redrawDetails(doc: CadDocument, v: FoundDetails, p: PanelDetails, newId: () => Id): { patch: Patch; shapes: Entity[] } {
  const { shapes, layouts } = detailsAgain(doc, v, p, newId);
  const ids = new Set(v.members.map((e) => e.id));
  const start = doc.entities.findIndex((e) => ids.has(e.id));
  const ops: Op[] = doc.entities.flatMap((entity, index): Op[] => (ids.has(entity.id) ? [{ op: "remove", entity, index }] : [])).reverse();
  ops.push(...shapes.map((entity, i): Op => ({ op: "add", entity, index: start + i })));
  if (layouts) ops.push({ op: "docProps", before: { layouts: doc.layouts }, after: { layouts } });
  return { patch: { label: "Change Panel Details", ops }, shapes };
}

export interface PlacedDetails {
  patch: Patch;
  shapes: Entity[];
  /** What was done to the paper, in words. */
  sheet?: string;
}

/**
 * A new set, as one step after `before`. Without `at` it goes on the sheet when there is room; an empty drawing's
 * paper may grow for it. Otherwise it stands beside the sheet and gets a sheet of its own. `counts`: how many may
 * stand side by side, best first.
 */
export function placeSet(doc: CadDocument, ctx: PrimContext | undefined, set: { label: string; tab: string; counts: number[]; draw(columns: number, k: number, to: Vec2): Entity[] }, at: Vec2 | null, look: DetailsLook, before: Op[] = []): PlacedDetails {
  const { counts } = set;
  const draw = (n: number, k: number, to: Vec2 = { x: 0, y: 0 }) => set.draw(n, k, to);
  const start = doc.entities.length + before.reduce((n, o) => n + (o.op === "add" ? 1 : o.op === "remove" ? -1 : 0), 0);
  const step = (shapes: Entity[], ops: Op[] = [], sheet?: string): PlacedDetails => ({ shapes, patch: { label: set.label, ops: [...before, ...ops, ...shapes.map((entity, i): Op => ({ op: "add", entity, index: start + i }))] }, ...(sheet ? { sheet } : {}) });
  if (at) return step(draw(counts[0], look.k, at));
  const taken = takenBy(doc.entities, ctx);
  if (look.layerId === doc.activeLayerId) {
    // The set is as large on paper at every scale, so only the paper can help.
    const fit = fitOnSheet(doc, look.k, isImperial(doc.units), taken, !taken.length && !doc.layouts?.length, (k) =>
      counts.map((n) => {
        const [w, h] = sizeOf(draw(n, k));
        return { made: n, boxes: [{ minX: 0, minY: 0, maxX: w, maxY: h }] };
      }),
    );
    if (fit) return step(draw(fit.made, fit.k, fit.at), sheetOps(doc, look.layerId, fit), sheetWords(doc, look.layerId, fit));
  }
  const own = ownSheet(doc, counts.map((n) => {
    const [w, h] = sizeOf(draw(n, look.k));
    return { columns: n, w: w / look.k + 2, h: h / look.k + 2 };
  }));
  const page = sheetBounds(doc);
  const shapes = draw(own.columns, look.k, { x: Math.max(page.maxX, ...taken.map((b) => b.maxX)) + 20 * look.k, y: page.minY });
  const c = middleOf(shapes);
  const have = doc.layouts ?? [];
  let name = set.tab;
  for (let n = 2; have.some((l) => l.name === name); n++) name = `${set.tab} ${n}`;
  const layout: Layout = { id: look.newId(), name, paper: own.paper, viewports: [{ id: look.newId(), ...windowOn(doc, own.paper, own.w, own.h), cx: c.x, cy: c.y, scale: look.k }] };
  return step(shapes, [{ op: "docProps", before: { layouts: doc.layouts }, after: { layouts: [...have, layout] } }], `This has a sheet of its own: the "${name}" tab.`);
}

/** A new set of details. `columns`: how many side by side was asked for. */
export function placeDetails(doc: CadDocument, ctx: PrimContext | undefined, p: PanelDetails, at: Vec2 | null, look: DetailsLook, columns: boolean, before: Op[] = []): PlacedDetails {
  const counts = columns ? [p.columns] : [4, 3, 2, 1].filter((n) => n <= Math.max(1, p.details.length));
  return placeSet(doc, ctx, { label: "Panel Details", tab: "Panel Details", counts, draw: (n, k, to) => detailShapes(doc, { ...p, columns: n }, { a: 1, b: 0, c: 0, d: 1, e: to.x, f: to.y }, { ...look, k }) }, at, look, before);
}

/** The settings of a set that belongs to this layout; `old` is what it had, when the layout was `was`. Null for panels that have no details. */
export function detailsOfLayout(layout: PanelLayout, id: Id, units: UnitSystem, old?: PanelDetails, was?: PanelLayout): PanelDetails | null {
  if (layout.system !== "composite" && layout.system !== "phenolic") return null;
  const only = uprightOnly(layout);
  if (only) throw new Error(only);
  const base = detailDefaults(layout.system, units);
  const { system, joint: _j, returns: _r, panel, name: _n, color: _c, wrap: _w, widest: _m, joints: _s, ...rest } = old ?? base;
  const raw = { ...rest, ...(system === layout.system ? { panel } : {}), system: layout.system, joint: layout.joint, ...(layout.returns ? { returns: layout.returns } : {}), ...(layout.name ? { name: layout.name } : {}), ...(layout.color ? { color: layout.color } : {}), layout: id, wrap: undefined as number | undefined, joints: undefined as PanelDetails["joints"] };
  const bent = ENDS.map((e) => layout.corners?.[e]).find((c) => c?.kind === "wraps" || c?.kind === "covered");
  if (layout.system === "composite" && bent && "size" in bent) raw.wrap = bent.size;
  const { joints } = layoutPanels(layout, units);
  const other = (j: [number, number] | null) => (j && Math.max(Math.abs(j[0] - layout.joint), Math.abs(j[1] - layout.joint)) > 0.1 ? j : undefined);
  const [level, upright] = [other(joints.up), other(joints.across)];
  if (level || upright) raw.joints = { ...(level ? { level } : {}), ...(upright ? { upright } : {}) };
  if (!old) raw.details = detailsOn(layout, units);
  else if (was) {
    // What the wall no longer has goes, and what is new on it comes. A choice made by hand stays otherwise.
    const [had, has] = [detailsOn(was, units), detailsOn(layout, units)];
    const next = DETAIL_KINDS.filter((k) => (old.details.includes(k) ? has.includes(k) || !had.includes(k) : has.includes(k) && !had.includes(k)));
    raw.details = next.length ? next : old.details;
  }
  return readDetails(raw, base);
}

/** The details this wall has a place for. */
function detailsOn(layout: PanelLayout, units: UnitSystem): DetailKind[] {
  const { rows, columns } = layoutPanels(layout, units);
  const doors = layout.openings.filter(isDoor);
  const windows = layout.openings.filter((o) => !isDoor(o));
  const corners = ENDS.map((e) => layout.corners?.[e]?.kind);
  const has: Partial<Record<DetailKind, boolean>> = {
    "joint-across": rows.length > 1,
    "joint-up": columns.length > 1,
    corner: corners.some((c) => c !== "inside" && c !== "meets"),
    transition: layout.system === "composite" && corners.includes("meets"),
    head: windows.length > 0,
    sill: windows.some((o) => o.y > 1),
    jamb: windows.length > 0,
    "inside-corner": corners.includes("inside"),
    "door-head": doors.length > 0,
    "door-jamb": doors.length > 0,
  };
  return DETAIL_KINDS.filter((k) => has[k] !== false);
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
