// Callouts and dimensions that belong to a 3D view. After every change the ones whose view moved or was
// redrawn follow it, in the same undo step.
import { translateEntity } from "../kernel/edit";
import { DIM_SIDES, dimSpace, offThrough, placeSolidDim } from "../kernel/solidDims";
import { type DimStyle, dimGeometry, textBox } from "../kernel/dimensions";
import { booleanPolygons, pointInRings } from "../kernel/regionOps";
import { type SolidsRecipe, namesOf } from "../kernel/solidItems";
import { isImperial } from "../kernel/panels";
import { LINE_HEIGHT, shownText, textLines } from "../kernel/textMetrics";
import { type Transform2D, apply } from "../kernel/transform";
import type { BBox, CadDocument, DimensionEntity, Entity, Id, PartAnchor, PolylineEntity, SolidDim, TextEntity, UnitSystem } from "../kernel/types";
import { formatLength, withoutZeroFeet } from "../kernel/units";
import { type Vec2, add, dist, scale, sub } from "../kernel/vec";
import { PART_DEFAULTS, type WallBuild, type WallPart, placeParts, sideOf } from "../kernel/wallBuild";
import type { Op } from "./ops";
import { type Placement, place, viewOf } from "./solidViews";

type PartCallout = TextEntity & { callout: { points: Vec2[]; on: PartAnchor } };
type ViewDim = DimensionEntity & { solid: SolidDim };
export const isPartCallout = (e: Entity): e is PartCallout => e.kind === "text" && !!e.callout?.on;
const isViewDim = (e: Entity): e is ViewDim => e.kind === "dimension" && !!e.solid;
/** Follows a 3D view by itself. */
export const isViewNote = (e: Entity): boolean => isPartCallout(e) || isViewDim(e);

/** The 3D view that a callout or dimension belongs to. */
export const notesOn = (e: Entity): Id | undefined => (isPartCallout(e) ? e.callout.on.view : isViewDim(e) ? e.solid.view : undefined);

/** Points a copied note at the copy of its view, and a panel list or panel details at the copy of their layout. Changes `e`. */
export function relink(e: Entity, copyOf: (view: Id) => Id | undefined) {
  if (e.kind === "text" && e.callout?.on) e.callout = { ...e.callout, on: { ...e.callout.on, view: copyOf(e.callout.on.view) ?? e.callout.on.view } };
  if (e.kind === "text" && e.table?.panels) e.table = { ...e.table, panels: copyOf(e.table.panels) ?? e.table.panels };
  if (e.kind === "polyline" && e.panelDetails?.layout) e.panelDetails = { ...e.panelDetails, layout: copyOf(e.panelDetails.layout) ?? e.panelDetails.layout };
  if (e.kind === "polyline" && e.panelFlats?.layout) e.panelFlats = { ...e.panelFlats, layout: copyOf(e.panelFlats.layout) ?? e.panelFlats.layout };
  if (e.kind === "polyline" && e.panelView?.layout) e.panelView = { ...e.panelView, layout: copyOf(e.panelView.layout) ?? e.panelView.layout };
  if (e.kind === "dimension" && e.solid) e.solid = { ...e.solid, view: copyOf(e.solid.view) ?? e.solid.view };
}

// ------------------------------------------------------------- where a part shows

const ringsOf = (e: PolylineEntity) => [e.points, ...(e.holes ?? [])];
const inViewGroup = (e: Entity, view: Id): e is PolylineEntity => e.kind === "polyline" && e.groups?.at(-1) === view;
/** The coloured areas of one part. */
const areasOf = (shapes: Iterable<Entity>, part: string) => [...shapes].filter((e): e is PolylineEntity => e.kind === "polyline" && e.closed && !!e.style?.fill && !!e.tags?.includes(part));

function boxOf(shapes: PolylineEntity[]): BBox {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const e of shapes)
    for (const p of e.points) {
      b.minX = Math.min(b.minX, p.x);
      b.minY = Math.min(b.minY, p.y);
      b.maxX = Math.max(b.maxX, p.x);
      b.maxY = Math.max(b.maxY, p.y);
    }
  return b;
}

const edgeDistance = (p: Vec2, rings: Vec2[][]) =>
  Math.min(...rings.flatMap((r) => r.map((a, i) => {
    const d = sub(r[(i + 1) % r.length], a);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / (d.x * d.x + d.y * d.y || 1)));
    return dist(p, add(a, scale(d, t)));
  })));

/** The point of a grid over the shape that is deepest inside it, weighed by `cost`; null when it is too thin for the grid. */
function deepPoint(e: PolylineEntity, cost: (p: Vec2) => number = () => 0): { p: Vec2; depth: number } | null {
  const rings = ringsOf(e);
  const b = boxOf([e]);
  let best: { p: Vec2; depth: number; score: number } | null = null;
  const n = 24;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const p = { x: b.minX + ((b.maxX - b.minX) * (i + 0.5)) / n, y: b.minY + ((b.maxY - b.minY) * (j + 0.5)) / n };
      if (!pointInRings(p, rings)) continue;
      const depth = edgeDistance(p, rings);
      const score = depth - cost(p);
      if (!best || score > best.score) best = { p, depth, score };
    }
  return best;
}

const fraction = (v: number, lo: number, hi: number) => (hi - lo > 1e-9 ? (v - lo) / (hi - lo) : 0.5);
const anchorAt = (areas: PolylineEntity[], p: Vec2): [number, number] => {
  const b = boxOf(areas);
  return [fraction(p.x, b.minX, b.maxX), fraction(p.y, b.minY, b.maxY)];
};

/** Where an arrow at `at` lands now: there when the part shows there, else the nearest place where it does. */
function landing(areas: PolylineEntity[], [u, v]: [number, number]): Vec2 {
  const b = boxOf(areas);
  const p = { x: b.minX + (b.maxX - b.minX) * u, y: b.minY + (b.maxY - b.minY) * v };
  if (areas.some((e) => pointInRings(p, ringsOf(e)))) return p;
  const near = areas.map((e) => ({ e, d: edgeDistance(p, ringsOf(e)) })).sort((a, c) => a.d - c.d)[0].e;
  const size = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  // Close by, but well inside.
  return deepPoint(near, (q) => (dist(p, q) - size) * 0.5)?.p ?? p;
}

/** A good place for an arrow: deep in a large area of the part that shows, preferably near the left or right of the view. */
export function partTip(shapes: Iterable<Entity>, view: Id, part: string): { tip: Vec2; on: PartAnchor } | null {
  const all = [...shapes].filter((e) => inViewGroup(e, view));
  const areas = areasOf(all, part);
  const spots = areas.map((e) => deepPoint(e)).filter((x) => x !== null);
  const deepest = Math.max(...spots.map((x) => x.depth));
  const box = boxOf(all);
  const inwards = (p: Vec2) => Math.min(p.x - box.minX, box.maxX - p.x);
  const best = spots.filter((x) => x.depth > deepest * 0.7).sort((a, b) => inwards(a.p) - inwards(b.p))[0];
  return best ? { tip: best.p, on: { view, part, at: anchorAt(areas, best.p) } } : null;
}

/** The part of a 3D view that shows at a point. */
export function partAt(doc: CadDocument, p: Vec2): PartAnchor | null {
  for (let i = doc.entities.length - 1; i >= 0; i--) {
    const e = doc.entities[i];
    const view = e.groups?.at(-1);
    if (!view || e.kind !== "polyline" || !e.closed || !e.style?.fill || !e.tags?.length || !pointInRings(p, ringsOf(e))) continue;
    const names = partNames(doc, view);
    const part = e.tags.find((t) => names.has(t));
    if (part) return { view, part, at: anchorAt(areasOf(doc.entities.filter((x) => inViewGroup(x, view)), part), p) };
  }
  return null;
}

export const partNames = (doc: CadDocument, view: Id): Set<string> =>
  new Set(doc.entities.flatMap((e) => (inViewGroup(e, view) && e.view3d ? e.view3d.solids.flatMap(namesOf) : [])));

// ------------------------------------------------------------- dimensions

const size = (m: Placement) => Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
const intoPicture = (m: Placement, p: Vec2): Vec2 => {
  const det = m.a * m.d - m.b * m.c;
  const [x, y] = [p.x - m.e, p.y - m.f];
  return { x: (m.d * x - m.b * y) / det, y: (m.a * y - m.c * x) / det };
};

/** The points of a dimension in a 3D view, or null when it can't be placed. */
export function viewDimShape(recipe: SolidsRecipe, m: Placement, solid: SolidDim): Pick<DimensionEntity, "points" | "refs" | "linePoint" | "slant" | "real" | "solid"> | null {
  const r = placeSolidDim(dimSpace(recipe), solid);
  if (!r) return null;
  const points = r.points.map((p) => place(m, p));
  const slant = r.slant.map((p) => place(m, p)) as [Vec2, Vec2];
  if (dist(...slant) < 1e-6) return null;
  return { points, refs: [null, null], slant, linePoint: scale(add(...slant), 0.5), real: r.real, solid };
}

/** The dimension of a part whose line passes through `to`: the direction and side that suit that place best. */
export function viewDimNear(recipe: SolidsRecipe, m: Placement, view: Id, part: string, to: Vec2): SolidDim | null {
  const space = dimSpace(recipe);
  const p = intoPicture(m, to);
  let best: { d: SolidDim; score: number } | null = null;
  for (const along of ["x", "y", "z"] as const)
    for (const side of DIM_SIDES[along]) {
      const d = { along, side, from: part };
      const off = offThrough(space, d, p);
      if (off === null || off < 0) continue;
      const r = placeSolidDim(space, { ...d, off });
      if (!r) continue;
      const [s, t] = r.slant;
      const len = dist(s, t);
      if (len < 1e-6) continue;
      const u = ((p.x - s.x) * (t.x - s.x) + (p.y - s.y) * (t.y - s.y)) / (len * len);
      // Beside the line rather than next to it, and near what it measures.
      const score = Math.max(0, -u, u - 1) * len * 3 + (dist(r.points[0], s) + dist(r.points[1], t)) / 2;
      if (!best || score < best.score) best = { d: { view, ...d, off }, score };
    }
  return best?.d ?? null;
}

// ------------------------------------------------------------- walls

/** Where a callout goes beside its view, level with its arrow. */
export function besideView(shapes: Entity[], view: Id, tip: Vec2, h: number): { position: Vec2; align: "left" | "right" } {
  const b = boxOf(shapes.filter((e): e is PolylineEntity => inViewGroup(e, view)));
  const left = tip.x < (b.minX + b.maxX) / 2;
  return { position: { x: left ? b.minX - 5 * h : b.maxX + 5 * h, y: tip.y + 2 * h }, align: left ? "right" : "left" };
}

/** Membranes are too thin for a thickness that says something, mm. */
const THIN = 3;
/** The name of a layer with its thickness, and for bars how far apart they are, as details have it: 6" METAL STUDS @ 16" O.C. */
function usualNote(l: WallPart, mm: number, units: UnitSystem): string {
  const name = (l.name ?? l.kind).toUpperCase();
  // A name with a size in it says it already. Folded panels are as deep as their edges, which is not how thick they are.
  if (/\d/.test(name) || mm < THIN || l.material === "membrane" || l.kind === "clips" || (l.kind === "panels" && l.face !== undefined)) return name;
  const size = (v: number) => withoutZeroFeet(formatLength(v, units));
  // Trades say 16" and 24" on center, not 1'-4".
  const spacing = (v: number) => (isImperial(units) && v < 8 * 304.8 && Math.abs(v / 25.4 - Math.round(v / 25.4)) < 0.01 ? `${Math.round(v / 25.4)}"` : size(v));
  return `${size(mm)} ${name}${l.kind === "bars" ? ` @ ${spacing(l.spacing ?? PART_DEFAULTS.bars.spacing)} O.C.` : ""}`;
}

/** Nothing of an air gap shows. An arrow points into it, beside the layer in front of it. */
export function gapTip(recipe: SolidsRecipe, m: Placement, view: Id, part: string): { tip: Vec2; on: PartAnchor } | null {
  const { wall } = recipe;
  const i = wall ? wall.layers.findIndex((l) => l.name === part && l.kind === "gap") : -1;
  if (!wall || i < 0) return null;
  const side = sideOf(recipe.view);
  const places = placeParts(wall, side);
  const front = wall.layers.reduce((n, l, k) => (k < i && !l.within && l.kind !== "gap" ? k : n), -1);
  const by = places[front < 0 ? i : front];
  const p = { x: side === "right" ? by.x1 : by.x0, y: (places[i].y0 + places[i].y1) / 2, z: by.z0 + (by.z1 - by.z0) * 0.62 };
  return { tip: place(m, dimSpace(recipe).cam.project(p)), on: { view, part, at: [0.5, 0.5] } };
}

/** The words of a wall layer's callout. */
export function noteText(wall: WallBuild, i: number, units: UnitSystem): string {
  const l = wall.layers[i];
  const p = placeParts(wall)[i];
  return (l.note ?? usualNote(l, p.y1 - p.y0, units)).replace(/\{thickness\}/g, withoutZeroFeet(formatLength(p.y1 - p.y0, units)));
}
const layerIndex = (wall: WallBuild, part: string) => wall.layers.findIndex((l) => l.name === part);

/** Layers as thick as this get a dimension of their own. */
const THICK = 25;

export interface NoteLook {
  layerId: Id;
  /** The scale of that layer. */
  k: number;
  units: UnitSystem;
  /** How dimensions look, to keep their numbers apart. */
  style: DimStyle;
  /** Paper mm. */
  height: number;
  newId(): Id;
}

/**
 * Callouts for the named layers of a wall and dimensions of its thick ones, set around the picture.
 * `have` are the notes it already has; only missing ones are made.
 */
export function wallNotes(shapes: Entity[], view: Id, recipe: SolidsRecipe, m: Placement, look: NoteLook, want: { callouts: boolean; dims: boolean }, have: Entity[] = []): Entity[] {
  const { wall } = recipe;
  if (!wall) return [];
  const out: Entity[] = [];
  const box = boxOf(shapes.filter((e): e is PolylineEntity => inViewGroup(e, view)));
  const h = look.height * look.k;
  if (want.callouts) {
    const done = new Set(have.flatMap((e) => (isPartCallout(e) && e.callout.on.view === view ? [e.callout.on.part] : [])));
    const seen = new Set<string>();
    const all = wall.layers.flatMap((l, i) => {
      if (!l.name || done.has(l.name) || seen.has(l.name)) return [];
      seen.add(l.name);
      const t = l.kind === "gap" ? gapTip(recipe, m, view, l.name) : partTip(shapes, view, l.name);
      return t ? [{ ...t, text: noteText(wall, i, look.units) }] : [];
    });
    const middle = (box.minX + box.maxX) / 2;
    const taken = have.flatMap((e) => (isPartCallout(e) && e.callout.on.view === view ? [{ x: e.position.x, top: e.position.y + h, bottom: e.position.y - textLines(shownText(e)).length * LINE_HEIGHT * h }] : []));
    for (const left of [true, false]) {
      const column = all.filter((c) => c.tip.x < middle === left).sort((a, b) => b.tip.y - a.tip.y);
      const x = left ? box.minX - 5 * h : box.maxX + 5 * h;
      let below = Infinity;
      for (const c of column) {
        const tall = (textLines(c.text).length - 1) * LINE_HEIGHT * h;
        let y = Math.min(c.tip.y + 2 * h, below);
        // Past the ones that stand there already.
        for (const o of taken) if (Math.abs(o.x - x) < 5 * h && y + h > o.bottom && y - tall < o.top) y = o.bottom - h;
        below = y - tall - 2.2 * h;
        out.push({ id: look.newId(), layerId: look.layerId, kind: "text", position: { x, y }, text: c.text, height: look.height, rotation: 0, align: left ? "right" : "left", callout: { points: [c.tip], on: { ...c.on, auto: true } } });
      }
    }
  }
  if (want.dims) {
    const side = sideOf(recipe.view);
    const done = new Set(have.flatMap((e) => (isViewDim(e) && e.solid.view === view && e.solid.along === "y" ? [e.solid.from] : [])));
    const places = placeParts(wall, side);
    const taken = have.flatMap((e) => (isViewDim(e) && e.solid.view === view ? numberBox(e, look) : []));
    wall.layers.forEach((l, i) => {
      if (!l.name || l.within || done.has(l.name) || places[i].y1 - places[i].y0 < THICK) return;
      const made = clearDim({ id: look.newId(), layerId: look.layerId, kind: "dimension", dimType: "aligned" }, recipe, m, { view, along: "y", from: l.name, side, off: (7 * look.k) / size(m) }, look, taken);
      if (made) (out.push(made), taken.push(...numberBox(made, look)));
    });
  }
  return out;
}

/** The box around the number of a dimension, as corners, with room for the arrows of the next one. */
function numberBox(e: DimensionEntity, look: Pick<NoteLook, "k" | "style" | "units">): Vec2[][] {
  const t = dimGeometry(e, look.k, look.style, look.units).text;
  if (!t) return [];
  const box = textBox(t);
  const c = scale(box.reduce(add), 1 / box.length);
  return [box.map((p) => add(c, scale(sub(p, c), 1.7)))];
}
const crosses = (a: Vec2[], b: Vec2[]) => booleanPolygons([a], [b], "intersect").length > 0;

/** The dimension at `solid.off` or as far out as it takes for its number to stand clear of the others. */
function clearDim(base: Pick<DimensionEntity, "id" | "layerId" | "kind" | "dimType"> & Partial<DimensionEntity>, recipe: SolidsRecipe, m: Placement, solid: SolidDim, look: Pick<NoteLook, "k" | "style" | "units">, taken: Vec2[][]): DimensionEntity | null {
  const step = (1.6 * look.style.textHeight * look.k) / size(m);
  let first: DimensionEntity | null = null;
  for (let n = 0; n < 12; n++) {
    const shape = viewDimShape(recipe, m, { ...solid, off: (solid.off ?? 0) + n * step });
    if (!shape) return null;
    const e = { ...base, ...shape } as DimensionEntity;
    first ??= e;
    if (!numberBox(e, look).some((b) => taken.some((t) => crosses(b, t)))) return e;
  }
  return first;
}

/** Thickness dimensions of a wall whose numbers run into each other, for instance after a layer got thinner, moved out until they don't. */
export function spreadDims(doc: CadDocument, view: Id, recipe: SolidsRecipe, m: Placement, look: Pick<NoteLook, "k" | "style" | "units">): [Entity, Entity][] {
  const taken: Vec2[][] = [];
  return doc.entities.flatMap((e): [Entity, Entity][] => {
    if (!isViewDim(e) || e.solid.view !== view) return [];
    const box = numberBox(e, look);
    const clear = e.solid.along !== "y" || !box.some((b) => taken.some((t) => crosses(b, t)));
    const after = clear ? e : (clearDim(e, recipe, m, e.solid, look, taken) ?? e);
    taken.push(...numberBox(after, look));
    return after === e ? [] : [[e, after]];
  });
}

// ------------------------------------------------------------- following

const near = (a: Vec2, b: Vec2) => dist(a, b) <= 1e-9 * (1 + Math.abs(a.x) + Math.abs(a.y));
const sameTransform = (p: Transform2D, q: Transform2D) => (["a", "b", "c", "d", "e", "f"] as const).every((k) => Math.abs(p[k] - q[k]) < 1e-9);

/** Replace ops that bring the callouts and dimensions of 3D views up to date. `ops` is the patch that led to `doc`. */
export function viewNoteOps(doc: CadDocument, ops: readonly Op[]): Op[] {
  const notes = doc.entities.filter(isViewNote);
  if (!notes.length) return [];
  /** Views that changed; with the one transform all their shapes went through, if there is one. */
  const touched = new Map<Id, Transform2D | null>();
  const own = new Map<Id, Op>();
  const gone = new Map<Id, WallPart[]>();
  const touch = (e: Entity, T: Transform2D | null) => {
    const g = e.groups?.at(-1);
    if (!g) return;
    const old = touched.get(g);
    touched.set(g, old === undefined ? T : old && T && sameTransform(old, T) ? old : null);
  };
  for (const o of ops) {
    if (o.op === "replace") {
      own.set(o.after.id, o);
      touch(o.before, o.transform ?? null);
    } else if (o.op === "add" || o.op === "remove") {
      if (o.op === "add") own.set(o.entity.id, o);
      touch(o.entity, null);
      if (o.op === "remove" && o.entity.kind === "polyline" && o.entity.view3d?.wall) gone.set(o.entity.groups?.at(-1) ?? "", o.entity.view3d.wall.layers);
    }
  }
  const members = new Map<Id, Entity[]>();
  for (const e of doc.entities) {
    const g = e.groups?.at(-1);
    if (g) members.set(g, [...(members.get(g) ?? []), e]);
  }
  const views = new Map<Id, ReturnType<typeof viewOf>>();
  const viewFor = (id: Id) => {
    if (!views.has(id)) views.set(id, viewOf(doc, members.get(id)?.[0]));
    const v = views.get(id);
    return v && v !== "changed" ? v : null;
  };
  /** A layer that was given another name is still the same layer. */
  const renamed = (view: Id, part: string) => {
    const was = gone.get(view);
    const now = viewFor(view)?.recipe.wall?.layers;
    if (!was || !now || was.length !== now.length || now.some((l) => l.name === part)) return part;
    return now[was.findIndex((l) => l.name === part)]?.name ?? part;
  };

  const out: Op[] = [];
  for (const e of notes) {
    const id = isPartCallout(e) ? e.callout.on.view : (e as ViewDim).solid.view;
    const mine = own.get(e.id);
    if (!touched.has(id) && !mine) continue;
    const shapes = (members.get(id) ?? []).filter((x) => inViewGroup(x, id));
    let after: Entity = e;
    if (!shapes.length) {
      // The view is gone: what it left is an ordinary callout or dimension.
      if (isPartCallout(e)) after = { ...e, callout: { points: e.callout.points } };
      else {
        const { solid: _s, ...rest } = e as ViewDim;
        after = rest;
      }
    } else {
      const T = touched.get(id);
      // The view was moved as a whole, so its notes go along.
      if (T && !mine) after = shiftWith(e, T);
      after = isPartCallout(after) ? followPart(doc, after, shapes, mine, renamed, viewFor(id)) : followSize(after as ViewDim, mine, renamed, viewFor(id));
    }
    if (after !== e) out.push({ op: "replace", before: e, after });
  }
  return out;
}

function shiftWith(e: Entity, T: Transform2D): Entity {
  const from = e.kind === "text" ? e.position : e.kind === "dimension" ? e.linePoint : { x: 0, y: 0 };
  return translateEntity(e, sub(apply(T, from), from));
}

function followPart(doc: CadDocument, e: PartCallout, shapes: PolylineEntity[], mine: Op | undefined, renamed: (view: Id, part: string) => string, view: { recipe: SolidsRecipe; placement: Placement } | null): Entity {
  const wall = view?.recipe.wall;
  const changed = mine?.op === "replace" ? mine : null;
  // Someone put the arrow somewhere else: it holds on to what is there now, if anything.
  if (changed?.grip?.handle === "tip") {
    const on = partAt(doc, e.callout.points[0]);
    return { ...e, callout: { points: e.callout.points, ...(on ? { on: { ...on, ...(e.callout.on.auto && on.part === e.callout.on.part ? { auto: true as const } : {}) } } : {}) } };
  }
  const part = renamed(e.callout.on.view, e.callout.on.part);
  let on: PartAnchor = part === e.callout.on.part ? e.callout.on : { ...e.callout.on, part };
  let text = e.text;
  if (on.auto && changed && changed.before.kind === "text" && changed.before.text !== e.text) {
    const { auto: _a, ...typed } = on;
    on = typed;
  } else if (on.auto && wall) {
    const i = layerIndex(wall, part);
    if (i >= 0) text = noteText(wall, i, doc.units);
  }
  const areas = areasOf(shapes, part);
  const tip = areas.length ? landing(areas, on.at) : ((view && gapTip(view.recipe, view.placement, on.view, part)?.tip) ?? e.callout.points[0]);
  if (on === e.callout.on && text === e.text && near(tip, e.callout.points[0])) return e;
  return { ...e, text, callout: { points: [tip, ...e.callout.points.slice(1)], on } };
}

function followSize(e: ViewDim, mine: Op | undefined, renamed: (view: Id, part: string) => string, view: { recipe: SolidsRecipe; placement: Placement } | null): Entity {
  if (!view) return e;
  const named = (part: string | undefined) => (part === undefined ? undefined : renamed(e.solid.view, part));
  let solid: SolidDim = { ...e.solid, ...(e.solid.from === undefined ? {} : { from: named(e.solid.from) }), ...(e.solid.to === undefined ? {} : { to: named(e.solid.to) }) };
  // Its line was dragged: work out how far off that is. Moving or copying it as a whole does the same.
  if (mine?.op === "add" || (mine?.op === "replace" && (mine.grip?.handle === "line" || mine.transform))) {
    const off = offThrough(dimSpace(view.recipe), solid, intoPicture(view.placement, e.linePoint));
    if (off !== null) solid = { ...solid, off };
  }
  const shape = viewDimShape(view.recipe, view.placement, solid);
  if (!shape) return e;
  const same = shape.points.every((p, i) => near(p, e.points[i])) && !!e.slant && shape.slant!.every((p, i) => near(p, e.slant![i])) && shape.real === e.real && JSON.stringify(solid) === JSON.stringify(e.solid);
  return same ? e : { ...e, ...shape };
}
