// Revisions: clouds around what changed and triangles with the number, which go with the list in the title block.
// When the next revision starts, the clouds of the earlier ones are put away and their triangles stay.
import { entityBBox } from "../kernel/prims";
import { TRIANGLE, arcFor, cloudAlong, triangleAt } from "../kernel/revisionCloud";
import type { EntityIndex } from "../kernel/spatialIndex";
import type { BBox, CadDocument, Entity, Id, Layer, PaperViewport } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { entityTouchesBox } from "../tools/runtime";
import type { Op, Patch } from "./ops";
import { type RevisionRow, type RevisionShow, hiddenLayers, markOnSheet, marksOf, revisionShow, windowsAt } from "./revisionMarks";
import { activeScale, sheetBounds } from "./sheetModel";
import { editingSymbol } from "./symbolEditOps";
import { sheetList, titleBlockOf } from "./titleBlock";

export const REVISION_LAYER = "Revisions";
/** Hidden: what isn't shown any more stays in the drawing. */
export const EARLIER_LAYER = "Earlier Revision Marks";
const COLOR = "#b00018";
const PEN = 0.35;
/** Space between what changed and its cloud, paper mm. */
const MARGIN = 4;
/** As many as the title block keeps. */
const MOST = 40;

export const revisionRows = (doc: CadDocument): RevisionRow[] => titleBlockOf(doc).revisions ?? [];
export const latestRevision = (doc: CadDocument): RevisionRow | undefined => revisionRows(doc).at(-1);

/** How many marks a revision has, and the numbers of the sheets they are on. `group`: only that mark. */
export function revisionPlaces(doc: CadDocument, no: string, group?: Id): { marks: number; sheets: string[] } {
  const marks = marksOf(doc).filter((m) => m.no === no && (!group || m.members[0].groups?.at(-1) === group));
  const layoutOf = (name: string | undefined) => (name === undefined ? null : doc.layouts!.find((l) => l.name === name));
  return { marks: marks.length, sheets: sheetList(doc).flatMap((s) => (marks.some((m) => markOnSheet(doc, m, layoutOf(s.layout))) ? [s.number] : [])) };
}

/** The number after the last one: 1, 2, 3, or letters without those that look like numbers or each other. */
export function nextRevision(doc: CadDocument): string {
  const last = latestRevision(doc)?.no ?? "0";
  const digits = /\d{1,9}$/.exec(last)?.[0];
  if (digits) return last.slice(0, -digits.length) + String(+digits + 1).padStart(digits.length, "0");
  const letters = "ABCDEFGHJKLMNPRTUVWY";
  const at = /^[A-Z]$/.test(last) ? letters.indexOf(last) : -1;
  if (at >= 0 && at < letters.length - 1) return letters[at + 1];
  return last === "Y" ? "AA" : `${last}2`;
}

/** Today as the revision list has it: 2026-01-31. */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Finds the two layers of the marks, and makes the one that is missing. */
function layersFor(doc: CadDocument, newId: (prefix?: string) => Id, k: number) {
  const ops: Op[] = [];
  const get = (name: string, visible: boolean): Layer => {
    const there = doc.layers.find((l) => l.name === name) ?? ops.flatMap((o) => (o.op === "layer" && o.after?.name === name ? [o.after] : []))[0];
    if (there) return there;
    const layer: Layer = { id: newId("layer"), name, visible, locked: false, scale: k, color: COLOR };
    ops.push({ op: "layer", before: null, after: layer, index: doc.layers.length + ops.length });
    return layer;
  };
  return { ops, shown: () => get(REVISION_LAYER, true), away: () => get(EARLIER_LAYER, false) };
}
type Layers = ReturnType<typeof layersFor>;

/** Shows or puts away the marks of some revisions, by moving them to the layer that does. */
function showOps(doc: CadDocument, want: Map<string, RevisionShow>, layers: Layers): Op[] {
  const hidden = hiddenLayers(doc);
  const out: Op[] = [];
  for (const m of marksOf(doc)) {
    const show = want.get(m.no);
    if (!show) continue;
    for (const e of m.members) {
      const visible = show === "cloud" || (show === "triangle" && e.kind !== "polyline");
      if (visible !== hidden.has(e.layerId)) continue;
      const to = visible ? layers.shown() : layers.away();
      if ((to.visible && !to.frozen) !== visible) throw new Error(`The layer "${to.name}" is ${visible ? "hidden or frozen. Show" : "shown. Hide"} it first.`);
      // The number keeps its size on a layer with another scale.
      const from = doc.layers.find((l) => l.id === e.layerId)?.scale || 1;
      out.push({ op: "replace", before: e, after: e.kind === "text" ? { ...e, layerId: to.id, height: (e.height * from) / (to.scale || 1) } : ({ ...e, layerId: to.id } as Entity) });
    }
  }
  return out;
}
/** Every revision but this one keeps only its triangles. What was put away altogether stays so. */
const earlier = (doc: CadDocument, no: string) =>
  new Map([...new Set(marksOf(doc).map((m) => m.no))].filter((n) => n !== no && revisionShow(doc, n) === "cloud").map((n) => [n, "triangle" as const]));

const listOp = (doc: CadDocument, revisions: RevisionRow[]): Op => {
  const { revisions: _old, ...rest } = titleBlockOf(doc);
  return { op: "docProps", before: { titleBlock: doc.titleBlock }, after: { titleBlock: { ...rest, ...(revisions.length ? { revisions } : {}) } } };
};
const free = (doc: CadDocument, no: string) => {
  if (!no.trim()) throw new Error("A revision needs a number.");
  if (revisionRows(doc).some((r) => r.no === no)) throw new Error(`There is a revision ${no} already.`);
};
const scaleOfMarks = (doc: CadDocument) => doc.layers.find((l) => l.name === REVISION_LAYER)?.scale ?? activeScale(doc);

/** Adds a revision to the list, and puts the clouds of the earlier ones away. */
export function startRevision(doc: CadDocument, row: RevisionRow, newId: (prefix?: string) => Id): Patch {
  const rows = revisionRows(doc);
  free(doc, row.no);
  if (rows.length >= MOST) throw new Error(`The title block keeps ${MOST} revisions. Take an old one out first.`);
  const layers = layersFor(doc, newId, scaleOfMarks(doc));
  const moves = showOps(doc, earlier(doc, row.no), layers);
  return { label: "New Revision", ops: [listOp(doc, [...rows, row]), ...layers.ops, ...moves] };
}

export interface RevisionChange {
  /** Its new number; the marks change along. */
  to?: string;
  date?: string;
  text?: string;
  show?: RevisionShow;
}

/** Changes a revision in the list and how much shows of its marks. Marks whose number left the list can be changed too. */
export function changeRevision(doc: CadDocument, no: string, c: RevisionChange, newId: (prefix?: string) => Id): Patch {
  const rows = revisionRows(doc);
  const ops: Op[] = [];
  const to = c.to ?? no;
  const inList = rows.some((r) => r.no === no);
  // A mark that lost its row may go to one that is there.
  if (to !== no && inList) free(doc, to);
  const next = rows.map((r) => (r.no === no ? { no: to, date: c.date ?? r.date, text: c.text ?? r.text } : r));
  if (JSON.stringify(next) !== JSON.stringify(rows)) ops.push(listOp(doc, next));
  const layers = layersFor(doc, newId, scaleOfMarks(doc));
  const moved = c.show ? showOps(doc, new Map([[no, c.show]]), layers) : [];
  const after = new Map(moved.map((o) => (o.op === "replace" ? [o.before.id, o.after] : ["", null!])));
  if (to !== no)
    for (const e of marksOf(doc).filter((m) => m.no === no).flatMap((m) => m.members)) {
      const now = after.get(e.id) ?? e;
      // The number is made to fit its triangle again.
      const fit = triangleAt({ x: 0, y: 0 }, to, 1).textHeight / triangleAt({ x: 0, y: 0 }, no, 1).textHeight;
      after.set(e.id, now.kind === "text" ? { ...now, revision: to, text: to, height: now.height * fit } : { ...now, revision: to });
    }
  ops.push(...layers.ops);
  for (const e of doc.entities) if (after.has(e.id)) ops.push({ op: "replace", before: e, after: after.get(e.id)! });
  return { label: "Change Revision", ops };
}

/** Takes a revision out of the list, with its marks. */
export function removeRevision(doc: CadDocument, no: string): Patch {
  const rows = revisionRows(doc);
  const ops: Op[] = doc.entities.flatMap((entity, index): Op[] => (entity.revision === no ? [{ op: "remove", entity, index }] : [])).reverse();
  if (rows.some((r) => r.no === no)) ops.push(listOp(doc, rows.filter((r) => r.no !== no)));
  return { label: "Remove Revision", ops };
}

/** The largest window on a sheet that shows this place; the marks take its scale. */
function windowOver(doc: CadDocument, p: Vec2): PaperViewport | undefined {
  const layer = doc.layers.find((l) => l.name === REVISION_LAYER)?.id;
  return (doc.layouts ?? [])
    .flatMap((l) => windowsAt(l, p))
    .filter((v) => !(layer && v.layerOverrides?.[layer]?.frozen))
    .sort((a, b) => b.w * b.h - a.w * a.h)[0];
}
const boxAt = (p: Vec2, w: number, h: number): BBox => ({ minX: p.x - w / 2, maxX: p.x + w / 2, minY: p.y, maxY: p.y + h });
const around = (points: Vec2[]): BBox => {
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};
const center = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/** An outline that keeps clear of what is in the box. */
export function outlineAround(doc: CadDocument, b: BBox): Vec2[] {
  const m = MARGIN * (windowOver(doc, center(b))?.scale ?? activeScale(doc));
  return [{ x: b.minX - m, y: b.minY - m }, { x: b.maxX + m, y: b.minY - m }, { x: b.maxX + m, y: b.maxY + m }, { x: b.minX - m, y: b.maxY + m }];
}

/** The cloud along an outline, with arcs that suit its size on paper. */
export function cloudOn(doc: CadDocument, outline: Vec2[], arc?: number) {
  if (outline.length < 3) return null;
  const b = around(outline);
  const k = windowOver(doc, center(b))?.scale ?? activeScale(doc);
  const wide = (arc ?? arcFor((b.maxX - b.minX) / k, (b.maxY - b.minY) / k)) * k;
  const shape = cloudAlong(outline, wide);
  return shape && { shape, k };
}

/** Beside the cloud, where it covers the least: preferably at the upper right. Gives the middle of the triangle's base. */
function freeSpot(doc: CadDocument, index: EntityIndex, cloud: BBox, k: number): Vec2 {
  const [w, h, gap] = [TRIANGLE.side * k, TRIANGLE.height * k, 0.8 * k];
  // Along all four sides, each from its best place on, and then further away.
  const along = (from: number, to: number) => {
    const n = Math.min(16, Math.max(1, Math.ceil(Math.abs(to - from) / (w / 2))));
    return Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
  };
  const ys = along(cloud.maxY - h, cloud.minY);
  const xs = along(cloud.maxX - w / 2, cloud.minX + w / 2);
  const spots = [0, h, 2 * h].flatMap((away, far) => {
    const d = gap + away;
    const sides = [ys.map((y) => ({ x: cloud.maxX + d + w / 2, y })), xs.map((x) => ({ x, y: cloud.maxY + d })), ys.map((y) => ({ x: cloud.minX - d - w / 2, y })), xs.map((x) => ({ x, y: cloud.minY - d - h }))];
    return sides.flatMap((list, side) => list.map((p, i) => ({ p, late: far * 4 + side * 0.2 + i * 0.05 })));
  });
  const hidden = hiddenLayers(doc);
  const v = windowOver(doc, center(cloud));
  const page = sheetBounds(doc);
  const sheet = v ? { minX: v.cx - (v.w * v.scale) / 2, maxX: v.cx + (v.w * v.scale) / 2, minY: v.cy - (v.h * v.scale) / 2, maxY: v.cy + (v.h * v.scale) / 2 } : page;
  const cost = (p: Vec2) => {
    const b = boxAt(p, w, h);
    const number = boxAt({ x: p.x, y: p.y + 0.15 * h }, 0.4 * w, 0.4 * h);
    // Words and numbers must stay readable; a line may run behind it if need be.
    const covers = index.spatial.search(b).reduce((n, id) => {
      const e = index.get(id);
      if (!e || e.kind === "guide" || hidden.has(e.layerId) || !entityTouchesBox(e, b, index)) return n;
      return n + (e.kind === "text" || e.kind === "dimension" ? 20 : entityTouchesBox(e, number, index) ? 3 : 1);
    }, 0);
    const off = b.minX < sheet.minX || b.maxX > sheet.maxX || b.minY < sheet.minY || b.maxY > sheet.maxY;
    return covers + (off ? 1000 : 0);
  };
  return spots.map(({ p, late }) => ({ p, c: cost(p) + late })).sort((a, b) => a.c - b.c)[0].p;
}

export interface MarkPlace {
  /** What the cloud goes along; without one it is a triangle alone, at `at`. */
  outline?: Vec2[];
  /** The middle of the triangle. Left out: beside the cloud, where there is room. */
  at?: Vec2;
  /** Width of the arcs, paper mm. */
  arc?: number;
}

/** A cloud with its triangle, or a triangle alone, for a revision in the list. The first mark of the newest one puts the earlier clouds away. */
export function markRevision(doc: CadDocument, index: EntityIndex, no: string, place: MarkPlace, newId: (prefix?: string) => Id): { patch: Patch; shapes: Entity[]; group: Id } {
  if (editingSymbol(doc)) throw new Error("Finish editing the symbol first: revision marks go on the drawing.");
  const made = place.outline ? cloudOn(doc, place.outline, place.arc) : null;
  if (place.outline && !made) throw new Error("There is no room for a cloud here: its outline has no inside, or is too small, or is far too large for a drawing.");
  if (!made && !place.at) throw new Error("Give an outline or a place.");
  const k = made?.k ?? windowOver(doc, place.at!)?.scale ?? activeScale(doc);
  const layers = layersFor(doc, newId, k);
  const layer = layers.shown();
  if (!layer.visible || layer.frozen || layer.locked) throw new Error(`The layer "${layer.name}" is hidden, frozen or locked. Revision marks go on it, so change that first.`);
  const group = newId("g");
  const base = () => ({ id: newId(), layerId: layer.id, groups: [group], revision: no });
  const shapes: Entity[] = [];
  let foot = place.at && { x: place.at.x, y: place.at.y - (TRIANGLE.height / 2) * k };
  if (made) {
    const cloud: Entity = { ...base(), kind: "polyline", ...made.shape, style: { penWeight: PEN } };
    shapes.push(cloud);
    foot ??= freeSpot(doc, index, entityBBox(cloud)!, k);
  }
  const t = triangleAt(foot!, no, k);
  shapes.push({ ...base(), kind: "polygon", points: t.points, style: { penWeight: PEN } });
  shapes.push({ ...base(), kind: "text", position: t.text, text: no, height: (t.textHeight * k) / (layer.scale || 1), rotation: 0, align: "center" });
  const first = latestRevision(doc)?.no === no && !marksOf(doc).some((m) => m.no === no);
  const moves = first ? showOps(doc, earlier(doc, no), layers) : [];
  return { patch: { label: made ? "Revision Cloud" : "Revision Triangle", ops: [...layers.ops, ...moves, ...shapes.map((entity, i): Op => ({ op: "add", entity, index: doc.entities.length + i }))] }, shapes, group };
}

/** The same mark is there already, as the second click of a double-click would make it. */
export function isMarked(doc: CadDocument, [made]: Entity[]): boolean {
  const b = entityBBox(made);
  if (!b) return false;
  // A cloud: a hand that isn't quite still, not a cloud beside it. A triangle: the second click can also snap to
  // the middle or a corner of the first one, half its size away, and two that overlap that much can't be read.
  const [w, h] = [b.maxX - b.minX, b.maxY - b.minY];
  const [nearX, nearY] = made.kind === "polygon" ? [0.6 * w, 0.6 * h] : [0.05 * Math.min(w, h), 0.05 * Math.min(w, h)];
  return marksOf(doc).some((m) =>
    m.no === made.revision &&
    m.members.some((e) => {
      const o = e.kind === made.kind && e.layerId === made.layerId ? entityBBox(e) : null;
      return !!o && Math.abs(o.minX - b.minX) <= nearX && Math.abs(o.maxX - b.maxX) <= nearX && Math.abs(o.minY - b.minY) <= nearY && Math.abs(o.maxY - b.maxY) <= nearY;
    }),
  );
}

/** Shows the Revisions window. */
export function openRevisions() {
  window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "revisions.open" }));
}
