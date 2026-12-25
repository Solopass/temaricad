// Dimensions around a floor plan: places the strings of kernel/planDims on paper-sized distances, clear of what stands
// beside the building, with numbers that don't run into each other. Run again, it replaces its own dimensions.
import { type DimStyle, dimGeometry, dimStyleOf, textBox, textWidth } from "../kernel/dimensions";
import { handleAt } from "../kernel/handles";
import { isOpeningNumber } from "../kernel/openingTags";
import { type Building, type OpeningPoints, type PlanSide, type PlanString, PLAN_SIDES, planStrings } from "../kernel/planDims";
import { isImperial } from "../kernel/panels";
import { type PrimContext, entityBBox, unionBox } from "../kernel/prims";
import type { BBox, CadDocument, DimRef, DimensionEntity, Entity, Id, Layer, WallEntity } from "../kernel/types";
import type { Vec2 } from "../kernel/vec";
import { dimStyleOp } from "./dimSettings";
import type { Op } from "./ops";

/** The name of the dimensions made here, so that they can be found and replaced. */
export const PLAN_DIMS = "plan dimensions";

/** Paper mm from the building to the first string and from string to string: at least 3/8 inch, more for tall numbers. */
const FIRST = 12;
const NEXT = 10;
/** Things that reach farther out than this, in paper mm, such as the line of a lot, are no reason to go around them. */
const REACH = 40;
/** Room kept around a number, paper mm. */
const PAD = 0.4;

export interface PlanDims {
  ops: Op[];
  made: DimensionEntity[];
  buildings: Building[];
  replaced: number;
  /** The numbers were set to whole mm without the unit. */
  wholeMm: boolean;
  /** Sides where the dimensions lie over something that couldn't be avoided. */
  crowded: PlanSide[];
  /** Words between the building and its dimensions, such as the name of the drawing, and where they are clear of them. */
  between: { text: string; id: Id; side: PlanSide; clear: number }[];
}

const flat = (s: PlanSide) => s === "bottom" || s === "top";
const sign = (s: PlanSide) => (s === "bottom" || s === "left" ? -1 : 1);
/** The edge of a box on a side, as a coordinate across it. */
const edge = (s: PlanSide, b: BBox) => ({ bottom: b.minY, top: b.maxY, left: b.minX, right: b.maxX })[s];
const meet = (a: BBox, b: BBox) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
const holds = (a: BBox, b: BBox) => a.minX <= b.minX && a.maxX >= b.maxX && a.minY <= b.minY && a.maxY >= b.maxY;
const boxOf = (pts: Vec2[]): BBox => ({ minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) });

/** Walls that show, outside a symbol that is being edited. */
export const planWalls = (doc: CadDocument): WallEntity[] => {
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  return doc.entities.filter((e): e is WallEntity => e.kind === "wall" && !e.bufferOf && shown.has(e.layerId));
};

const isOurs = (e: Entity): e is DimensionEntity => e.kind === "dimension" && !!e.tags?.includes(PLAN_DIMS);

/** Metric plans show whole millimetres without the unit. A drawing with dimensions, or with settings of its own, keeps how it writes them. */
function planNumbers(doc: CadDocument): Op | null {
  if (doc.units !== "mm" || doc.dimStyle?.decimals !== undefined || doc.dimStyle?.unitLabel !== undefined || doc.entities.some((e) => e.kind === "dimension")) return null;
  return dimStyleOp(doc, { decimals: 0, unitLabel: false });
}

export function planDims(drawing: CadDocument, ctx: PrimContext | undefined, walls: WallEntity[], opts: { layer: Layer; openings?: OpeningPoints; newId(): Id }): PlanDims {
  const k = opts.layer.scale || 1;
  const numbers = planNumbers(drawing);
  const doc = numbers?.op === "docProps" ? { ...drawing, ...numbers.after } : drawing;
  const style = dimStyleOf(doc);
  const buildings = planStrings(walls, opts.openings ?? (isImperial(doc.units) ? "center" : "edges")).filter((b) => b.strings.length);
  const writable = new Set(doc.layers.filter((l) => !l.locked && !l.frozen).map((l) => l.id));
  const shown = new Set(doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
  const old = new Set<Id>();
  const first = Math.max(FIRST, 4 * style.textHeight);
  const next = Math.max(NEXT, 3.4 * style.textHeight);
  const made: DimensionEntity[] = [];
  const crowded = new Set<PlanSide>();
  const between: PlanDims["between"] = [];

  const outlines = buildings.map((b) => b.walls.map((w) => entityBBox(w, ctx)).filter((x): x is BBox => !!x).reduce(unionBox));
  // The earlier ones of these buildings go: their points lie on the building, or did before a wall moved.
  buildings.forEach((_, i) => {
    const o = outlines[i];
    const reach = { minX: o.minX - REACH * k, minY: o.minY - REACH * k, maxX: o.maxX + REACH * k, maxY: o.maxY + REACH * k };
    for (const e of doc.entities)
      if (isOurs(e) && !e.locked && writable.has(e.layerId) && meet(boxOf(e.points), reach) && nearest(e, outlines) === i) old.add(e.id);
  });

  buildings.forEach((b, i) => {
    const outline = outlines[i];
    const own = new Set(b.walls.map((w) => w.id));
    const others = doc.entities.flatMap((e) => {
      if (own.has(e.id) || old.has(e.id) || e.kind === "guide" || isOpeningNumber(e) || e.bufferOf || !shown.has(e.layerId)) return [];
      const box = entityBBox(e, ctx);
      return box && Number.isFinite(box.minX) ? [{ e, box }] : [];
    });
    for (const side of PLAN_SIDES) {
      const strings = b.strings.filter((s) => s.side === side && !(s.kind === "overall" && alreadyThere(doc, shown, old, s)));
      if (!strings.length) continue;
      const out = sign(side);
      const need = (first + next * (strings.length - 1) + 2 * style.textHeight) * k;
      let from = edge(side, outline);
      // Go around what stands beside the building, such as a porch or a note, nearest first.
      const beside = others
        .map((o) => ({ ...o, far: edge(side, o.box) * out, near: edge(opposite(side), o.box) * out }))
        .filter((o) => (flat(side) ? o.box.minX < outline.maxX && o.box.maxX > outline.minX : o.box.minY < outline.maxY && o.box.maxY > outline.minY) && o.far > from * out + 1)
        .sort((p, q) => p.near - q.near);
      for (const o of beside) {
        if (o.near >= from * out + need) break;
        if (o.far <= from * out) continue;
        if (o.far <= edge(side, outline) * out + REACH * k) from = o.far * out;
        else if (["text", "dimension", "wall", "symbol"].includes(o.e.kind)) crowded.add(side);
      }
      const dims = strings.flatMap((s, n) => chain(s, from + out * (first + next * n) * k, b.walls, opts));
      placeNumbers(dims, side, k, style, doc);
      made.push(...dims);
      const clear = from + out * (need + style.textHeight * k);
      for (const o of beside) {
        if (o.e.kind !== "text" || o.far > from * out || beside.some((p) => p.e.kind !== "text" && p.e.kind !== "dimension" && holds(p.box, o.box))) continue;
        between.push({ text: o.e.text.replace(/\s+/g, " "), id: o.e.id, side, clear });
      }
    }
  });

  const base = doc.entities.length - old.size;
  const removed = doc.entities.map((entity, index) => ({ op: "remove" as const, entity, index })).filter((o) => old.has(o.entity.id));
  // Taken out from the back, so that every index still holds when it is used.
  const ops: Op[] = [...(numbers ? [numbers] : []), ...removed.reverse(), ...made.map((entity, n) => ({ op: "add" as const, entity, index: base + n }))];
  return { ops, made, buildings, replaced: old.size, wholeMm: !!numbers, crowded: [...crowded], between };
}

const opposite = (s: PlanSide): PlanSide => ({ bottom: "top", top: "bottom", left: "right", right: "left" } as const)[s];

/** Which building a dimension stands closest to. */
function nearest(e: DimensionEntity, outlines: BBox[]): number {
  const p = e.points[0];
  const away = outlines.map((b) => Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minY - p.y, 0, p.y - b.maxY)));
  return away.indexOf(Math.min(...away));
}

/** A whole length that was dimensioned by hand is not dimensioned again. */
function alreadyThere(doc: CadDocument, shown: Set<Id>, old: Set<Id>, s: PlanString): boolean {
  const along = (p: Vec2) => (flat(s.side) ? p.x : p.y);
  const across = (p: Vec2) => (flat(s.side) ? p.y : p.x);
  const [lo, hi] = [along(s.points[0]), along(s.points[s.points.length - 1])];
  const face = Math.min(...s.points.map(across));
  return doc.entities.some((e) => {
    if (e.kind !== "dimension" || e.solid || e.slant || old.has(e.id) || !shown.has(e.layerId) || e.points.length < 2) return false;
    const [p, q] = e.points;
    const level = e.dimType === (flat(s.side) ? "horizontal" : "vertical") || (e.dimType === "aligned" && Math.abs(across(p) - across(q)) < 1);
    return level && Math.abs(Math.min(along(p), along(q)) - lo) < 1 && Math.abs(Math.max(along(p), along(q)) - hi) < 1 && across(e.linePoint) < face;
  });
}

function chain(s: PlanString, line: number, walls: WallEntity[], opts: { layer: Layer; newId(): Id }): DimensionEntity[] {
  const refs = s.points.map((p): DimRef | null => {
    for (const w of walls) {
      const handle = handleAt(w, p, 1e-6);
      if (handle) return { entityId: w.id, handle };
    }
    return null;
  });
  const groupId = opts.newId();
  return s.points.slice(1).map((q, i): DimensionEntity => {
    const p = s.points[i];
    const linePoint = flat(s.side) ? { x: (p.x + q.x) / 2, y: line } : { x: line, y: (p.y + q.y) / 2 };
    return { id: opts.newId(), layerId: opts.layer.id, kind: "dimension", dimType: flat(s.side) ? "horizontal" : "vertical", points: [p, q], refs: [refs[i], refs[i + 1]], linePoint, groupId, tags: [PLAN_DIMS] };
  });
}

/** Slides numbers that would lie on a line or on another number: along the line first, then beside it, away from the building. */
function placeNumbers(dims: DimensionEntity[], side: PlanSide, k: number, style: DimStyle, doc: CadDocument) {
  const geometry = (d: DimensionEntity) => dimGeometry(d, k, style, doc.units);
  const box = (d: DimensionEntity): BBox => {
    const b = boxOf(textBox(geometry(d).text!));
    return { minX: b.minX - PAD * k, minY: b.minY - PAD * k, maxX: b.maxX + PAD * k, maxY: b.maxY + PAD * k };
  };
  const linesOf = (d: DimensionEntity) => geometry(d).lines.map(([a, b]) => boxOf([a, b]));
  const crosses = (b: BBox, l: BBox) => l.minX < b.maxX && l.maxX > b.minX && l.minY < b.maxY && l.maxY > b.minY;
  const lines = dims.map(linesOf);
  const length = (d: DimensionEntity) => geometry(d).value;
  const boxes = dims.map(box);
  // Long ones have the most room and are read first; the short ones find a place around them.
  const order = dims.map((_, i) => i).sort((a, b) => length(dims[b]) - length(dims[a]));
  const placed: number[] = [];
  for (const i of order) {
    const d = dims[i];
    const hits = (e: DimensionEntity) => {
      const b = box(e);
      const own = linesOf(e);
      return own.filter((l) => crosses(b, l)).length + dims.reduce((n, _, j) => (j === i ? n : n + lines[j].filter((l) => crosses(b, l)).length), 0) + placed.filter((j) => meet(b, boxes[j])).length * 3;
    };
    let best = { e: d, hits: hits(d) };
    if (best.hits) {
      const g = geometry(d);
      const width = textWidth(g.text!.str, style.textHeight * k);
      const middle = g.text!.pos;
      const shift = (along: number, row: number | null): DimensionEntity => {
        // In the line, or in a row beside it that clears the ends of the extension lines.
        const line = flat(side) ? d.linePoint.y : d.linePoint.x;
        const across = row === null ? 0 : line + row - (flat(side) ? middle.y : middle.x);
        return { ...d, textShift: flat(side) ? { x: along, y: across } : { x: across, y: along } };
      };
      const beside = (style.extBeyond + style.textGap + style.textHeight / 2) * k;
      const step = style.textHeight * k * 0.5;
      const inLine = (g.value - width) / 2 - (style.textGap + style.arrowSize) * k;
      const tries: DimensionEntity[] = [];
      for (let a = step; a <= inLine; a += step) tries.push(shift(a, null), shift(-a, null));
      const near = (style.textGap + style.textHeight / 2) * k;
      for (const row of [sign(side) * beside, sign(side) * near, -sign(side) * near, -sign(side) * beside])
        for (let a = 0; a <= (g.value + width) / 2; a += step) tries.push(shift(a, row), ...(a ? [shift(-a, row)] : []));
      for (const e of tries) {
        const n = hits(e);
        if (n < best.hits) best = { e, hits: n };
        if (!n) break;
      }
    }
    dims[i] = best.e;
    lines[i] = linesOf(best.e);
    boxes[i] = box(best.e);
    placed.push(i);
  }
}

/** What the person should look at, in words. Inner doors are not in it: they are left out in every plan. */
export function planNotes(r: PlanDims): string[] {
  const slanted = r.buildings.flatMap((b) => b.slanted);
  return [
    ...(slanted.length ? [`${slanted.length} slanted outside ${slanted.length === 1 ? "wall has" : "walls have"} no dimension along ${slanted.length === 1 ? "it" : "them"}. Add ${slanted.length === 1 ? "an aligned one" : "aligned ones"} by hand.`] : []),
    ...r.between.slice(0, 5).map((t) => `The text ${JSON.stringify(t.text)} (${t.id}) stands between the building and its dimensions. Move it to ${flat(t.side) ? "y" : "x"} ${sign(t.side) < 0 ? "less" : "more"} than ${Math.round(t.clear)} mm, or into the plan.`),
    ...(r.crowded.length ? [`On the ${r.crowded.join(" and ")} there was something in the way, so the dimensions lie over it. Move it, or the dimensions.`] : []),
  ];
}

export const boxOfDims = (r: PlanDims, ctx?: PrimContext): BBox | null => r.made.map((d) => entityBBox(d, ctx)).filter((b): b is BBox => !!b).reduce<BBox | null>((a, b) => (a ? unionBox(a, b) : b), null);
