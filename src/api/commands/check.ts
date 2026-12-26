// check: what looks wrong in the drawing, in words. Written for a model that can't see the picture:
// each finding names the objects, the numbers and what would fix it. They are hints, so they can be
// wrong; nothing here is an error. `audit` is the one for broken data.
import RBush from "rbush";
import { dimGeometry, dimStyleOf, textBox } from "../../kernel/dimensions";
import { entityBBox, primEnds, primsOf, textCorners, unionBox } from "../../kernel/prims";
import { entityToRings, pointInRings, ringArea } from "../../kernel/regionOps";
import type { BBox, Entity, Id } from "../../kernel/types";
import { type Vec2, cross, dist, sub } from "../../kernel/vec";
import { scheduleProblems } from "../../state/openingSchedule";
import { typesProblems } from "../../state/openingTypes";
import { roomDimProblems } from "../../state/roomDims";
import { roomScheduleProblems } from "../../state/roomSchedule";
import { isViewMark } from "../../kernel/openingTags";
import { elevationProblems } from "../../state/elevations";
import { foundationProblems } from "../../state/foundations";
import { interiorProblems } from "../../state/interiors";
import { framingProblems } from "../../state/framings";
import { wallCutProblems } from "../../state/framedWalls";
import { sectionProblems } from "../../state/sections";
import { roofProblems, roofsOf } from "../../state/roof";
import { lostMarks } from "../../state/viewMarks";
import { marksOf } from "../../state/revisionMarks";
import { register } from "../registry";
import type { SessionLike } from "../session";

export interface Problem {
  type: "revision" | "text-overlap" | "text-too-wide" | "hidden" | "duplicate" | "gap" | "spacing" | "far-away" | "dimension-inside" | "schedule" | "mark" | "roof" | "elevation" | "section" | "wall-section" | "foundation" | "framing" | "interior";
  ids: Id[];
  message: string;
}

/** Comparing everything with everything takes too long past this many objects. */
const MAX_OBJECTS = 20000;
/** Where things are, for asking only the neighbours. */
const locate = <T extends { box: BBox }>(list: T[]) => {
  type Row = BBox & { x: T; i: number };
  const tree = new RBush<Row>().load(list.map((x, i) => ({ ...x.box, x, i })));
  return (b: BBox, pad = 0): T[] =>
    tree
      .search({ minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad })
      .sort((p, q) => p.i - q.i)
      .map((row) => row.x);
};
const spot = (p: Vec2): BBox => ({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
const r = (v: number) => Math.round(v * 100) / 100;
const pt = (p: Vec2) => `(${r(p.x)}, ${r(p.y)})`;
const meets = (a: BBox, b: BBox) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
const centre = (b: BBox) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
const boxOfPoints = (pts: Vec2[]): BBox => ({ minX: Math.min(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxX: Math.max(...pts.map((p) => p.x)), maxY: Math.max(...pts.map((p) => p.y)) });

function name(e: Entity): string {
  if (e.kind === "text") {
    const t = (e.room?.name ?? e.text).replace(/\s+/g, " ");
    return `text "${t.length > 30 ? `${t.slice(0, 29)}…` : t}" (${e.id})`;
  }
  return e.tags?.length ? `${e.kind} "${e.tags[0]}" (${e.id})` : `${e.kind} ${e.id}`;
}

/** Area shared by two convex outlines. */
function sharedArea(a: Vec2[], b: Vec2[]): number {
  const clip = ringArea(b) < 0 ? [...b].reverse() : b;
  let out = a;
  clip.forEach((p, i) => {
    const d = sub(clip[(i + 1) % clip.length], p);
    const side = (q: Vec2) => cross(d, sub(q, p));
    out = out.flatMap((q, k) => {
      const n = out[(k + 1) % out.length];
      const [s, t] = [side(q), side(n)];
      const cut = { x: q.x + ((n.x - q.x) * s) / (s - t), y: q.y + ((n.y - q.y) * s) / (s - t) };
      return s >= 0 ? (t >= 0 ? [q] : [q, cut]) : t > 0 ? [cut] : [];
    });
  });
  return out.length >= 3 ? Math.abs(ringArea(out)) : 0;
}

/** Words whose boxes only touch, such as lines set close together, can still be read. */
export function wordsOverlap(a: Vec2[], b: Vec2[]): boolean {
  return meets(boxOfPoints(a), boxOfPoints(b)) && sharedArea(a, b) >= Math.min(Math.abs(ringArea(a)), Math.abs(ringArea(b))) * 0.05;
}

export function checkDrawing(s: SessionLike): { problems: Problem[]; skipped?: string } {
  const { doc, index } = s;
  const ctx = index.ctx;
  const shown = new Map(doc.layers.map((l) => [l.id, l.visible && !l.frozen ? l : null]));
  const items = doc.entities
    .filter((e) => !e.bufferOf && e.kind !== "guide" && shown.get(e.layerId))
    .map((e, order) => ({ e, order, box: entityBBox(e, ctx) }))
    .filter((x): x is { e: Entity; order: number; box: BBox } => !!x.box && Number.isFinite(x.box.minX));
  if (items.length > MAX_OBJECTS) return { problems: [], skipped: `Not checked: there are more than ${MAX_OBJECTS} objects.` };
  const out: Problem[] = [];
  const solidItems = items.filter((x) => x.e.kind !== "text" && x.e.kind !== "dimension");
  const whole = items.length ? items.map((x) => x.box).reduce(unionBox) : null;
  const size = whole ? Math.max(whole.maxX - whole.minX, whole.maxY - whole.minY) : 0;
  const together = (a: Entity, b: Entity) => !!a.groups?.some((g) => b.groups?.includes(g));

  // Groups that the program drew whole, such as panel layouts and details. Their lines end and their words stand where they should.
  const ours = new Set(items.flatMap(({ e }) => ((e.kind === "polyline" && (e.panels || e.panelDetails || e.panelFlats || e.panelView || e.wallCut || e.foundation || e.framing || e.openingTypes || e.interior || e.elevation || e.section)) || (e.kind === "text" && e.table) ? (e.groups ?? []).slice(-1) : [])));

  // Closed shapes, with their outline worked out once.
  const closed = solidItems.flatMap((x) => {
    if (x.e.kind === "wall" || x.e.revision !== undefined || isViewMark(x.e)) return [];
    const rings = entityToRings(x.e, ctx);
    return rings ? [{ ...x, rings, area: Math.abs(ringArea(rings[0])) }] : [];
  });

  // Text and dimension numbers on top of each other.
  const style = dimStyleOf(doc);
  const words = items.flatMap((x) => {
    let corners: Vec2[] | null = null;
    if (x.e.kind === "text" && x.e.text.trim()) corners = textCorners(x.e, ctx);
    else if (x.e.kind === "dimension") {
      const t = dimGeometry(x.e, shown.get(x.e.layerId)!.scale || 1, style, doc.units).text;
      if (t) corners = textBox(t);
    }
    return corners ? [{ ...x, corners, tbox: boxOfPoints(corners), area: Math.abs(ringArea(corners)) }] : [];
  });
  const wordName = (x: { e: Entity }) => (x.e.kind === "dimension" ? `the number of dimension ${x.e.id}` : name(x.e));
  const place = new Map(words.map((w, i) => [w, i]));
  const wordsAt = locate(words.map((w) => ({ w, box: w.tbox })));
  words.forEach((a, i) => {
    for (const { w: b } of wordsAt(a.tbox)) {
      if (place.get(b)! <= i || !wordsOverlap(a.corners, b.corners)) continue;
      out.push({ type: "text-overlap", ids: [a.e.id, b.e.id], message: `${wordName(a)} and ${wordName(b)} overlap. Move one of them.` });
    }
  });
  const walls = solidItems.flatMap((x) => (x.e.kind === "wall" ? [{ ...x, rings: entityToRings(x.e, ctx) }] : []));
  for (const w of words) {
    const wall = walls.find((x) => x.rings && meets(x.box, w.tbox) && [...w.corners, centre(w.tbox)].some((p) => pointInRings(p, x.rings!)));
    if (wall) out.push({ type: "text-overlap", ids: [w.e.id, wall.e.id], message: `${wordName(w)} lies on ${name(wall.e)}. Move it clear of the wall${w.e.kind === "dimension" ? " with a larger offset" : ""}.` });
  }

  // A dimension of an outside face whose line runs through the building. Its measured points lie on that face; one that
  // measures a room starts at the inner faces and may stand inside.
  // So does one across several rooms that measures nearly the whole building.
  const plan = walls.length >= 4 ? walls.map((x) => x.box).reduce(unionBox) : null;
  if (plan) {
    const on = (a: number, b: number) => Math.abs(a - b) <= 1;
    for (const { e } of items) {
      if (e.kind !== "dimension" || !["horizontal", "vertical", "aligned"].includes(e.dimType) || e.points.length < 2) continue;
      const [p, q] = e.points;
      const flat = e.dimType === "horizontal" || (e.dimType === "aligned" && on(p.y, q.y));
      if (!flat && e.dimType === "aligned" && !on(p.x, q.x)) continue;
      const [lo, hi] = flat ? [plan.minY, plan.maxY] : [plan.minX, plan.maxX];
      const [a, b, line] = flat ? [p.y, q.y, e.linePoint.y] : [p.x, q.x, e.linePoint.x];
      const low = on(a, lo) && on(b, lo);
      const [end0, end1] = flat ? [plan.minX, plan.maxX] : [plan.minY, plan.maxY];
      const [from, to] = flat ? [Math.min(p.x, q.x), Math.max(p.x, q.x)] : [Math.min(p.y, q.y), Math.max(p.y, q.y)];
      if (line <= lo + 1 || line >= hi - 1) {
        // Outside, but from inner face to inner face: it reads as the size of the building and is short by the walls.
        const thick = Math.max(...walls.map(({ e: w }) => (w.kind === "wall" ? w.thickness : 0)));
        const short = [from - end0, end1 - to];
        if (short.every((s) => s >= -1 && s <= thick + 1) && short[0] + short[1] > 2) out.push({ type: "dimension-inside", ids: [e.id], message: `Dimension ${e.id} stands outside the building like its whole size, but reads ${r(to - from)} mm; from outside face to outside face it is ${r(end1 - end0)} mm. Delete it and use dimension_plan, which measures the outside faces.` });
        continue;
      }
      if (!low && !(on(a, hi) && on(b, hi))) {
        const crossed = walls.filter(({ e: w }) => {
          if (w.kind !== "wall") return false;
          const [u, v, s, t] = flat ? [w.a.x, w.b.x, w.a.y, w.b.y] : [w.a.y, w.b.y, w.a.x, w.b.x];
          return on(u, v) && u - w.thickness > from && u + w.thickness < to && Math.min(s, t) < line && Math.max(s, t) > line;
        });
        if (crossed.length && to - from > (end1 - end0) * 0.6) out.push({ type: "dimension-inside", ids: [e.id], message: `Dimension ${e.id} runs through ${crossed.length + 1} rooms and across the wall${crossed.length > 1 ? "s" : ""} between them. The size of the building is measured outside, from outside face to outside face. Delete it and use dimension_plan, which places all outside dimensions clear of the building.` });
        continue;
      }
      const side = flat ? (low ? "below" : "above") : low ? "to the left of" : "to the right of";
      out.push({ type: "dimension-inside", ids: [e.id], message: `The line of dimension ${e.id} runs through the building, but it measures an outside face. Put it ${side} the building, with its line at ${flat ? "y" : "x"} ${low ? `less than ${r(lo)}` : `more than ${r(hi)}`} mm.` });
    }
  }

  // Text that sticks out of the shape it labels.
  const closedAt = locate(closed);
  for (const w of words) {
    if (w.e.kind !== "text" || w.e.room || w.e.revision !== undefined || ours.has(w.e.groups?.at(-1) ?? "")) continue;
    const mid = centre(w.tbox);
    const holder = closedAt(spot(mid)).filter((c) => c.area > w.area * 0.5 && pointInRings(mid, c.rings)).sort((a, b) => a.area - b.area)[0];
    if (!holder || w.corners.every((p) => pointInRings(p, holder.rings) || onEdge(p, holder.box))) continue;
    const [tw, th] = [w.tbox.maxX - w.tbox.minX, w.tbox.maxY - w.tbox.minY];
    const [hw, hh] = [holder.box.maxX - holder.box.minX, holder.box.maxY - holder.box.minY];
    const k = Math.min(hw / tw, hh / th) * 0.9;
    const letter = w.e.height * (shown.get(w.e.layerId)!.scale || 1);
    const fix = k < 0.95 ? `Make it ${r(letter * k)} mm high or smaller, or move it outside.` : `Its middle is at ${pt(mid)} and the shape's at ${pt(centre(holder.box))}: move it to the middle.`;
    out.push({ type: "text-too-wide", ids: [w.e.id, holder.e.id], message: `${name(w.e)} is ${r(tw)} x ${r(th)} mm and sticks out of the ${hw < tw ? "narrower " : ""}${name(holder.e)} it sits in (${r(hw)} x ${r(hh)} mm). ${fix}` });
  }

  // Things that can't be seen because a filled shape drawn later covers them.
  const coversAt = locate(closed.filter((c) => c.e.style?.fill === "solid"));
  const wordOf = new Map<Entity, (typeof words)[number]>(words.map((w) => [w.e, w]));
  const closedOf = new Map<Entity, (typeof closed)[number]>(closed.map((c) => [c.e, c]));
  for (const x of items) {
    if (x.e.kind === "dimension") continue;
    const word = wordOf.get(x.e);
    const pts = word ? word.corners : closedOf.get(x.e)?.rings[0] ?? (x.e.kind === "line" ? [x.e.a, x.e.b] : null);
    if (!pts) continue;
    const mid = centre(x.box);
    const over = coversAt(spot(mid)).find((c) => c.order > x.order && !together(c.e, x.e) && c.box.minX <= x.box.minX && c.box.maxX >= x.box.maxX && c.box.minY <= x.box.minY && c.box.maxY >= x.box.maxY && [...pts.map((p) => ({ x: p.x + (mid.x - p.x) * 1e-4, y: p.y + (mid.y - p.y) * 1e-4 })), mid].every((p) => pointInRings(p, c.rings)));
    if (over && !same(over.e, x.e)) out.push({ type: "hidden", ids: [x.e.id, over.e.id], message: `${name(x.e)} can't be seen: the filled ${name(over.e)} was drawn later and covers it. Draw what lies on top last.` });
  }

  // The same thing drawn twice.
  const shapes = new Map<string, Entity>();
  for (const { e } of items) {
    const key = shapeKey(e);
    const first = shapes.get(key);
    if (first) out.push({ type: "duplicate", ids: [first.id, e.id], message: `${name(e)} is exactly on top of ${name(first)}. Delete one if that is not meant.` });
    else shapes.set(key, e);
  }

  // Line ends that nearly meet.
  const ends = solidItems.flatMap((x) => {
    if (ours.has(x.e.groups?.at(-1) ?? "") || isViewMark(x.e)) return [];
    if (x.e.kind !== "line" && x.e.kind !== "arc" && !(x.e.kind === "polyline" && !x.e.closed)) return [];
    const prims = primsOf(x.e, ctx);
    if (!prims.length) return [];
    if (x.e.kind === "polyline") return [x.e.points[0], x.e.points[x.e.points.length - 1]].map((p) => ({ e: x.e, p }));
    return primEnds(prims[0]).map((p) => ({ e: x.e, p }));
  });
  const endsAt = locate(ends.map((a) => ({ a, box: spot(a.p) })));
  const loose = ends.filter((a) => !endsAt(spot(a.p), 1e-3).some(({ a: b }) => b.e !== a.e && dist(a.p, b.p) <= 1e-3));
  const near = size / 500;
  const looseAt = locate(loose.map((a, i) => ({ a, i, box: spot(a.p) })));
  loose.forEach((a, i) => {
    const b = looseAt(spot(a.p), near).find((o) => o.i > i && o.a.e !== a.e && dist(a.p, o.a.p) <= near)?.a;
    if (b) out.push({ type: "gap", ids: [a.e.id, b.e.id], message: `${name(a.e)} ends at ${pt(a.p)} and ${name(b.e)} at ${pt(b.p)}, ${r(dist(a.p, b.p))} mm apart. They probably should meet.` });
  });

  out.push(...spacing(closed));
  out.push(...roofProblems(doc).map((m) => ({ type: "roof" as const, ...m })));
  out.push(...elevationProblems(doc, roofsOf(doc)).map((m) => ({ type: "elevation" as const, ...m })));
  out.push(...sectionProblems(doc, roofsOf(doc)).map((m) => ({ type: "section" as const, ...m })));
  out.push(...wallCutProblems(doc, roofsOf(doc)).map((m) => ({ type: "wall-section" as const, ...m })));
  out.push(...foundationProblems(doc, roofsOf(doc)).map((m) => ({ type: "foundation" as const, ...m })));
  out.push(...interiorProblems(doc, ctx).map((m) => ({ type: "interior" as const, ...m })));
  out.push(...framingProblems(doc, roofsOf(doc)).map((m) => ({ type: "framing" as const, ...m })));
  out.push(...lostMarks(doc).map((m) => ({ type: "mark" as const, ...m })));

  // One object far from all the others: usually a slip in a coordinate.
  if (solidItems.length >= 4) {
    const extremes = new Set((["minX", "minY", "maxX", "maxY"] as const).map((k) => solidItems.reduce((a, b) => ((k.startsWith("min") ? b.box[k] < a.box[k] : b.box[k] > a.box[k]) ? b : a))));
    for (const x of extremes) {
      const rest = solidItems.filter((o) => o !== x && !together(o.e, x.e));
      // A part of something larger, such as a gridline of a layout, stands where its group does.
      if (rest.length < solidItems.length - 1) continue;
      if (rest.length < 3) continue;
      const b = rest.map((o) => o.box).reduce(unionBox);
      const away = Math.max(b.minX - x.box.maxX, x.box.minX - b.maxX, b.minY - x.box.maxY, x.box.minY - b.maxY);
      const span = Math.max(b.maxX - b.minX, b.maxY - b.minY);
      if (away > span) out.push({ type: "far-away", ids: [x.e.id], message: `${name(x.e)} at ${pt(centre(x.box))} is ${r(away)} mm away from everything else, which is only ${r(span)} mm across. Check its position.` });
    }
  }
  const listed = new Set(doc.titleBlock?.revisions?.map((r) => r.no));
  for (const no of new Set(marksOf(doc).map((m) => m.no)))
    if (!listed.has(no)) out.push({ type: "revision", ids: marksOf(doc).filter((m) => m.no === no).flatMap((m) => m.members.map((e) => e.id)), message: `The marks of revision ${no} have no line in the title block's list. Add it with revisions.add, or give them another number with revisions.edit.` });
  for (const p of [...scheduleProblems(doc, ctx), ...roomScheduleProblems(doc, ctx), ...typesProblems(doc, ctx)]) out.push({ type: "schedule", ...p });
  for (const p of roomDimProblems(doc)) out.push({ type: "dimension-inside", ...p });
  return { problems: out };
}

const onEdge = (p: Vec2, b: BBox) => p.x >= b.minX - 1e-6 && p.x <= b.maxX + 1e-6 && p.y >= b.minY - 1e-6 && p.y <= b.maxY + 1e-6 && (Math.abs(p.x - b.minX) < 1e-6 || Math.abs(p.x - b.maxX) < 1e-6 || Math.abs(p.y - b.minY) < 1e-6 || Math.abs(p.y - b.maxY) < 1e-6);

/** Everything about an entity's shape and place, and nothing about its look or name. */
function shapeKey(e: Entity): string {
  const { id: _i, layerId: _l, style: _s, groups: _g, tags: _t, locked: _k, ...shape } = e;
  // A 3D view draws each area twice on purpose, once as fill and once as outline, and panel details lay a pattern over a colour.
  return JSON.stringify(e.groups?.length ? { ...shape, fill: e.style?.fill ?? "" } : shape);
}
const same = (a: Entity, b: Entity) => shapeKey(a) === shapeKey(b);

/** Rows and columns of equal shapes that are nearly, but not quite, evenly spaced or level. */
function spacing(closed: { e: Entity; box: BBox }[]): Problem[] {
  const out: Problem[] = [];
  const kinds = new Map<string, { e: Entity; box: BBox }[]>();
  for (const c of closed) {
    if (c.e.groups?.length) continue;
    const k = `${c.e.kind} ${r(c.box.maxX - c.box.minX)} ${r(c.box.maxY - c.box.minY)}`;
    kinds.set(k, [...(kinds.get(k) ?? []), c]);
  }
  for (const list of kinds.values()) {
    if (list.length < 3 || list.length > 200) continue;
    for (const dir of ["row", "column"] as const) {
      const along = (c: { box: BBox }) => (dir === "row" ? centre(c.box).x : centre(c.box).y);
      const level = (c: { box: BBox }) => (dir === "row" ? centre(c.box).y : centre(c.box).x);
      const b0 = list[0].box;
      const tol = (dir === "row" ? b0.maxY - b0.minY : b0.maxX - b0.minX) * 0.05;
      const left = [...list].sort((a, b) => level(a) - level(b));
      while (left.length) {
        const first = level(left[0]);
        const line = left.splice(0, left.findIndex((c) => level(c) - first > tol) >>> 0).sort((a, b) => along(a) - along(b));
        if (line.length < 3) continue;
        const ids = line.map((c) => c.e.id);
        const steps = line.slice(1).map((c, i) => along(c) - along(line[i]));
        const [lo, hi] = [Math.min(...steps), Math.max(...steps)];
        const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
        const fix = `arrange {"items": ${JSON.stringify(ids)}, "direction": "${dir}"} spaces them evenly.`;
        if (hi - lo > mean * 0.01 && hi - lo < mean * 0.1) out.push({ type: "spacing", ids, message: `${line.length} equal ${line[0].e.kind} shapes in a ${dir} are not evenly spaced: from middle to middle they are ${steps.map(r).join(", ")} mm. If they should be even, ${fix}` });
        const levels = line.map(level);
        const off = Math.max(...levels) - Math.min(...levels);
        if (off > 0.01) out.push({ type: "spacing", ids, message: `${line.length} equal ${line[0].e.kind} shapes in a ${dir} are out of line by ${r(off)} mm: their middles are at ${dir === "row" ? "y" : "x"} = ${levels.map(r).join(", ")}.` });
      }
    }
  }
  return out;
}

register({
  name: "check",
  summary:
    "Look for things that are probably mistakes, in words, for when you can't see the picture: text that overlaps or sticks out of its shape, objects hidden under a later filled shape, duplicates, line ends that nearly meet, uneven spacing, dimensions of an outside face that run through the building, and objects far from the rest. Hints, not errors.",
  mutates: false,
  args: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 20." } }, additionalProperties: false },
  run(s, a) {
    const { problems, skipped } = checkDrawing(s);
    const limit = (a.limit ?? 20) as number;
    return { total: problems.length, problems: problems.slice(0, limit), ...(skipped ? { skipped } : {}) };
  },
});
