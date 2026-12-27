// The flat piece of one panel on the drawing (made by state/foldedPanel): real shapes at full size, so what is changed by hand
// goes into the cutting files too. The outline carries names that say what it is; everything else is read from the shapes.
import { framed } from "./cutList";
import { FOLD_LINE_TAG, RELIEF_TAG, SLIT_TAG } from "../kernel/flatPattern";
import { FIXED_TAG, FLAT_TAG, MAX_HOLE } from "./panelHoles";
import type { PrimContext } from "../kernel/prims";
import { entityToRings, pointInRings, ringArea } from "../kernel/regionOps";
import type { CadDocument, Entity, Id, PolylineEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";

/** What is missing when nobody said how many. */
export const MISSING_COUNT = "how many to cut";

/** What a flat piece knows besides its shapes. */
export interface FlatFacts {
  mark: string | null;
  /** How many to cut. Null: nobody said. */
  count: number | null;
  /** The visible face, mm and mm². */
  face: { width: number; height: number; area: number };
  /** The folded edges as they were given. */
  folds: string | null;
  /** What nobody has said, in words. */
  missing: string[];
  /** Why the panel itself is not certain. */
  doubts: string[];
}
// Names can't have commas in them, so another sign that looks like one stands for it.
const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300).replace(/,/g, "\u201a");
export const factTags = (f: FlatFacts): string[] => [
  FLAT_TAG,
  ...(f.mark ? [`panel ${clean(f.mark)}`] : []),
  ...(f.count === null ? [] : [`pieces ${f.count}`]),
  `face ${+f.face.width.toFixed(4)} x ${+f.face.height.toFixed(4)} area ${+f.face.area.toFixed(1)}`,
  ...(f.folds ? [`folds ${clean(f.folds)}`] : []),
  ...f.missing.map((m) => `not given: ${clean(m)}`),
  ...f.doubts.map((d) => `check: ${clean(d)}`),
];
function factsOf(e: Entity): FlatFacts | null {
  if (!e.tags?.includes(FLAT_TAG)) return null;
  const all = (start: string) => e.tags!.flatMap((t) => (t.startsWith(start) ? [t.slice(start.length).replace(/\u201a/g, ",")] : []));
  const face = /^([\d.]+) x ([\d.]+) area ([\d.]+)$/.exec(all("face ")[0] ?? "");
  const count = Number(all("pieces ")[0]);
  return { mark: all("panel ")[0] ?? null, count: Number.isInteger(count) && count > 0 ? count : null, face: { width: Number(face?.[1] ?? 0), height: Number(face?.[2] ?? 0), area: Number(face?.[3] ?? 0) }, folds: all("folds ")[0] ?? null, missing: all("not given: "), doubts: all("check: ") };
}

/** A flat piece from the lower left corner of its blank, seen from the face. */
export interface FlatPiece extends FlatFacts {
  e: PolylineEntity;
  /** Everything that was drawn with it. */
  group: Id | null;
  width: number;
  height: number;
  /** The outside counter-clockwise, then windows, clockwise. */
  rings: Vec2[][];
  folded: [Vec2, Vec2][];
  slits: [Vec2, Vec2][];
  reliefs: { c: Vec2; r: number }[];
  holes: { c: Vec2; d: number; fixed: boolean }[];
}

/** The flat pieces on layers that show. */
export function flatPieces(doc: CadDocument, ctx?: PrimContext): FlatPiece[] {
  if (!doc.entities.some((e) => e.tags?.includes(FLAT_TAG))) return [];
  const shown = new Map(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => [l.id, l.name]));
  const ents = doc.entities.filter((e) => !e.bufferOf && shown.has(e.layerId));
  return ents.flatMap((e): FlatPiece[] => {
    const facts = factsOf(e);
    const raw = facts && e.kind === "polyline" && e.closed ? entityToRings(e, ctx) : null;
    if (!facts || !raw || e.kind !== "polyline") return [];
    // It may have been turned since. Then no side is level or plumb any more.
    const straight = raw[0].some((a, i) => { const b = raw[0][(i + 1) % raw[0].length]; return Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) < 1e-3; });
    const angle = straight ? 0 : framed(raw[0]).frame.angle;
    const [cos, sin] = [Math.cos(-angle), Math.sin(-angle)];
    const turned = (p: Vec2): Vec2 => (angle ? { x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos } : p);
    const outer = raw[0].map(turned);
    const [x0, y0] = [Math.min(...outer.map((p) => p.x)), Math.min(...outer.map((p) => p.y))];
    const at = (q: Vec2): Vec2 => { const p = turned(q); return { x: p.x - x0, y: p.y - y0 }; };
    const group = e.groups?.at(-1) ?? null;
    const lines = (tag: string) => ents.flatMap((x): [Vec2, Vec2][] => (group && x.groups?.includes(group) && x.tags?.includes(tag) ? (x.kind === "line" ? [[at(x.a), at(x.b)]] : x.kind === "polyline" ? x.points.slice(1).map((b, i) => [at(x.points[i]), at(b)]) : []) : []));
    const seen: Vec2[] = [];
    const circles = ents.flatMap((x) => {
      if (x.kind !== "circle" || 2 * x.r > MAX_HOLE || !(x.tags?.includes(RELIEF_TAG) ? x.groups?.includes(group ?? "") : pointInRings(x.center, raw))) return [];
      if (seen.some((p) => Math.hypot(p.x - x.center.x, p.y - x.center.y) < 0.5)) return [];
      seen.push(x.center);
      return [x];
    });
    return [{
      ...facts, e, group,
      width: Math.max(...outer.map((p) => p.x)) - x0, height: Math.max(...outer.map((p) => p.y)) - y0,
      rings: raw.map((r, i) => { const q = r.map(at); return ringArea(q) > 0 === (i === 0) ? q : q.reverse(); }),
      folded: lines(FOLD_LINE_TAG), slits: lines(SLIT_TAG),
      reliefs: circles.flatMap((x) => (x.tags?.includes(RELIEF_TAG) ? [{ c: at(x.center), r: x.r }] : [])),
      holes: circles.flatMap((x) => (x.tags?.includes(RELIEF_TAG) ? [] : [{ c: at(x.center), d: 2 * x.r, fixed: !!x.tags?.includes(FIXED_TAG) }])),
    }];
  });
}
