// The revision marks of a drawing: which there are, how much of them shows, and on which sheets they are.
import type { CadDocument, Entity, Id, Layout, PaperViewport, PolylineEntity, TitleBlock } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { sheetBounds } from "./sheetModel";

export type RevisionRow = NonNullable<TitleBlock["revisions"]>[number];
/** cloud: the cloud and its triangle; triangle: that alone, as on later issues; none: neither. */
export const REVISION_SHOWS = ["cloud", "triangle", "none"] as const;
export type RevisionShow = (typeof REVISION_SHOWS)[number];

export interface RevisionMark {
  no: string;
  members: Entity[];
  cloud?: PolylineEntity;
  /** The middle of what it marks. */
  at: Vec2;
}

const middle = (points: Vec2[]): Vec2 => {
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
};
const isCloud = (e: Entity): e is PolylineEntity => e.kind === "polyline";

/** Drawings never change in place, so what was found in one stays true. The title block asks on every repaint. */
const found = new WeakMap<Entity[], RevisionMark[]>();
export function marksOf(doc: Pick<CadDocument, "entities">): RevisionMark[] {
  const known = found.get(doc.entities);
  if (known) return known;
  const marks = new Map<string, Entity[]>();
  for (const e of doc.entities) {
    if (e.revision === undefined) continue;
    const key = JSON.stringify([e.groups?.at(-1) ?? e.id, e.revision]);
    const list = marks.get(key);
    if (list) list.push(e);
    else marks.set(key, [e]);
  }
  const out = [...marks.values()].map((members): RevisionMark => {
    const cloud = members.find(isCloud);
    const shape = cloud ?? members.find((e) => e.kind === "polygon");
    const text = members.find((e) => e.kind === "text");
    const at = shape && "points" in shape ? middle(shape.points) : text?.kind === "text" ? text.position : { x: 0, y: 0 };
    return { no: members[0].revision!, members, ...(cloud ? { cloud } : {}), at };
  });
  found.set(doc.entities, out);
  return out;
}

export const hiddenLayers = (doc: Pick<CadDocument, "layers">): Set<Id> => new Set(doc.layers.filter((l) => !l.visible || l.frozen).map((l) => l.id));

/** How much shows of the marks of a revision; undefined when it has none. */
export function revisionShow(doc: CadDocument, no: string): RevisionShow | undefined {
  const members = marksOf(doc).filter((m) => m.no === no).flatMap((m) => m.members);
  if (!members.length) return undefined;
  const hidden = hiddenLayers(doc);
  const seen = members.filter((e) => !hidden.has(e.layerId));
  return seen.some(isCloud) ? "cloud" : seen.length ? "triangle" : "none";
}

const inWindow = (v: PaperViewport, p: Vec2) => Math.abs(p.x - v.cx) <= (v.w * v.scale) / 2 && Math.abs(p.y - v.cy) <= (v.h * v.scale) / 2;
/** The windows of a sheet that show this place. */
export const windowsAt = (layout: Layout, p: Vec2): PaperViewport[] => layout.viewports.filter((v) => inWindow(v, p));

/** Is the mark on this sheet? Null is the model's own page, which leaves out what is only on another sheet. */
export function markOnSheet(doc: CadDocument, mark: RevisionMark, layout: Layout | null | undefined): boolean {
  if (layout) return windowsAt(layout, mark.at).some((v) => mark.members.some((e) => !v.layerOverrides?.[e.layerId]?.frozen));
  const b = sheetBounds(doc);
  const { x, y } = mark.at;
  return (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY) || !(doc.layouts ?? []).some((l) => windowsAt(l, mark.at).length);
}

/**
 * The revisions that a sheet's title block lists: the ones that changed something on it, and the ones without marks,
 * such as an issue for review, which are about the whole set.
 */
export function revisionsOnSheet(doc: CadDocument, rows: RevisionRow[], layout: Layout | null | undefined): (RevisionRow & { marked: boolean })[] {
  const marks = marksOf(doc);
  return rows.flatMap((r) => {
    const own = marks.filter((m) => m.no === r.no);
    return !own.length || own.some((m) => markOnSheet(doc, m, layout)) ? [{ ...r, marked: own.length > 0 }] : [];
  });
}
