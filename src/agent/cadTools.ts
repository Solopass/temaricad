// Agent tools for drafting edits: copies/arrays, style, offset, fillet, chamfer,
// trim, extend, split, boolean, dimensions, walls, symbols, measure, document.
// Each change is one commit labelled "Agent: <tool>".
import { FIXTURE_SYMBOLS } from "../kernel/builtinSymbols";
import type { CadDocument, DimRef, DimensionEntity, DraftingStandard, Entity, Id, UnitSystem, WallEntity, WallOpening } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { type Transform2D, multiply, translation } from "../kernel/transform";
import { mirrorAcross, rotateAbout, scaleAbout } from "../kernel/edit";
import { type EditResult, type TrimMode, chamfer, extendTo, fillet, offsetEntity, splitAt, trimAt } from "../kernel/booleanOps";
import { booleanPolygons, entityAreaAndPerimeter, entityToRings, ringArea, type BooleanOp } from "../kernel/regionOps";
import { BOOLEAN_TOL, roundBack } from "../kernel/roundBack";
import { bandOffsets, entityBBox, flattenPrim, primsOf } from "../kernel/prims";
import { DIM_SETTING_KEYS, DIM_SETTING_RULES } from "../kernel/dimensions";
import { handleAt } from "../kernel/handles";
import { wallParam } from "../kernel/wallSolver";
import { copyEntities } from "../state/arrange";
import { type DimChanges, dimStyleOp } from "../state/dimSettings";
import { hangClear, labelProblems } from "../state/doorSwing";
import { besideOpening } from "../state/roomCheck";
import { isRoomTag } from "../state/roomTags";
import { storeSession } from "../state/storeSession";
import { checkDrawing } from "../api/commands/check";
import { type Op, addPatch, editPatch, replacePatch } from "../state/ops";
import { findSymbol, placeSymbolPatch } from "../state/symbols";
import { newId } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { newStyle } from "../tools/runtime";
import { refuseRescale, watchRooms } from "./guards";
import { choseUnits } from "./lengths";
import { AGENT_LABEL } from "./toolDefs";
import {
  isImperial,
  AgentToolError,
  type Args,
  type Handler,
  DEG,
  STYLE_KEYS,
  bboxOf,
  drawable,
  drawingWarnings,
  editable,
  fail,
  findLayer,
  guardEditable,
  idsArg,
  inRange,
  layerScaleOf,
  nameTag,
  numArg,
  obj,
  onlyKeys,
  pointArg,
  round,
  rp,
  readable,
  sizeWarnings,
  store,
  styleArgs,
  visibleOthers,
  withStyle,
} from "./common";

/** The size warnings, and for the dimensions just drawn also whether they belong outside the building. */
function planDimWarnings(added: ReadonlySet<Id>): { warnings?: string[] } {
  const all = [...(sizeWarnings().warnings ?? []), ...checkDrawing(storeSession).problems.filter((p) => p.type === "dimension-inside" && added.has(p.ids[0])).map((p) => p.message)];
  return all.length ? { warnings: all } : {};
}

/** Where a wall lies: along its direction from `s` to `t`, and between the faces `lo` and `hi` across it. */
function strip(w: WallEntity, d: Vec2) {
  const n = { x: -d.y, y: d.x };
  const own = (w.b.x - w.a.x) * d.x + (w.b.y - w.a.y) * d.y > 0 ? 1 : -1;
  const off = w.a.x * n.x + w.a.y * n.y;
  const [p, q] = bandOffsets(w.thickness, w.justify).map((o) => off + own * o);
  const [s, t] = [w.a, w.b].map((v) => v.x * d.x + v.y * d.y);
  return { lo: Math.min(p, q), hi: Math.max(p, q), s: Math.min(s, t), t: Math.max(s, t) };
}

/** Two rooms share one wall: a second one in the same place makes double lines and closes the doors of the first. */
function refuseDoubled(doc: CadDocument, walls: WallEntity[]) {
  const there = doc.entities.filter((e): e is WallEntity => e.kind === "wall" && !e.bufferOf);
  walls.forEach((w, i) => {
    const l = dist(w.a, w.b);
    const d = { x: (w.b.x - w.a.x) / l, y: (w.b.y - w.a.y) / l };
    const a = strip(w, d);
    for (const [k, o] of [...there, ...walls.slice(0, i)].entries()) {
      if (Math.abs((o.b.x - o.a.x) * d.y - (o.b.y - o.a.y) * d.x) > 1e-3 * dist(o.a, o.b)) continue;
      const b = strip(o, d);
      const along = Math.min(a.t, b.t) - Math.max(a.s, b.s);
      if (Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) < 1 || along <= Math.max(w.thickness, o.thickness) * 1.5) continue;
      const which = k < there.length ? `wall ${o.id}` : `walls[${k - there.length}]`;
      fail(`Nothing was drawn: walls[${i}] would lie on ${which}, which runs from (${round(o.a.x)}, ${round(o.a.y)}) to (${round(o.b.x)}, ${round(o.b.y)}) and is ${round(o.thickness)} mm thick. Rooms next to each other share one wall. Leave walls[${i}] out${k < there.length ? `, or if it should take the place of ${o.id}, delete that one first` : ""}.`);
    }
  });
}

/** How far along its wall a door may be moved to keep it off another wall, mm. Further is for the model to decide. */
const NUDGE = 150;
const label = (what: string) => `${AGENT_LABEL}${what}`;

function oneId(a: Args, k: string): Entity {
  const v = a[k];
  if (typeof v !== "string") fail(`'${k}' must be an entity id`);
  return editable(store().doc, [v as string])[0];
}

function activeLayerOk() {
  const { doc } = store();
  const layer = findLayer(doc, doc.activeLayerId);
  if (!layer) return fail("There is no layer to draw on.");
  drawable(layer);
  return layer;
}

/** Run `fn` over the list in a[k]; an error names the item, and nothing has been committed yet. */
function eachItem<T>(a: Args, k: string, max: number, fn: (item: Args) => T): T[] {
  const v = a[k];
  if (!Array.isArray(v) || !v.length || v.length > max) return fail(`'${k}' must be an array of 1 to ${max} items`);
  return v.map((raw, i) => {
    const item = obj(raw, `${k}[${i}]`);
    try {
      return fn(item);
    } catch (e) {
      if (e instanceof AgentToolError) fail(`${k}[${i}]: ${e.message} (nothing in this call was done)`);
      throw e;
    }
  });
}

/** Commit a kernel edit result; returns the ids it added. */
function commitEdit(what: string, r: EditResult | null, why: string): { added: Id[]; changed: Id[]; removed: Id[] } {
  if (!r || (!r.add.length && !r.replace.length && !r.remove.length)) return fail(why);
  store().commit(editPatch(store().doc, label(what), r));
  return { added: r.add.map((e) => e.id), changed: r.replace.map((e) => e.id), removed: r.remove };
}

/** Similarity transform: mirror, then scale, then rotate, then move, about a point. Null when nothing is asked. */
export function buildTransform(a: Args, about: Vec2): Transform2D | null {
  const dx = numArg(a, "dx");
  const dy = numArg(a, "dy");
  const ang = numArg(a, "angleDeg");
  const k = a.scale === undefined ? 1 : numArg(a, "scale", { pos: true });
  const flips = [a.mirrorX === undefined ? null : mirrorAcross({ x: numArg(a, "mirrorX"), y: 0 }, Math.PI / 2), a.mirrorY === undefined ? null : mirrorAcross({ x: 0, y: numArg(a, "mirrorY") }, 0)].filter((f) => f !== null);
  if (!dx && !dy && !ang && k === 1 && !flips.length) return null;
  let T: Transform2D = flips.reduce((t, f) => multiply(f, t), scaleAbout(about, 1));
  T = multiply(scaleAbout(about, k), T);
  if (ang) T = multiply(rotateAbout(about, ang * DEG), T);
  if (dx || dy) T = multiply(translation(dx, dy), T);
  return T;
}

const centreOf = (ents: Entity[]): Vec2 => {
  const b = bboxOf(ents);
  return b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 };
};

const pathLength = (e: Entity): number => {
  let len = 0;
  for (const p of primsOf(e, store().index.ctx)) {
    const pts = flattenPrim(p, 0.01).pts;
    for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  }
  return len;
};

const FIXTURES = FIXTURE_SYMBOLS.map((s) => s.id.replace("builtin:", "")).join(", ");
const SYMBOL_ALIASES: Record<string, string> = {
  "door-single": "builtin:door-single",
  door: "builtin:door-single",
  "door-double": "builtin:door-double",
  "door-sliding": "builtin:door-sliding",
  "door-pocket": "builtin:door-pocket",
  "door-bifold": "builtin:door-bifold",
  "door-garage": "builtin:door-garage",
  window: "builtin:window",
  north: "builtin:north",
  section: "builtin:section",
  ...Object.fromEntries(FIXTURE_SYMBOLS.map((s) => [s.id.replace("builtin:", ""), s.id])),
};

/** Distance from p to a wall's centre line segment. */
function wallDistance(w: WallEntity, p: Vec2): number {
  const d = { x: w.b.x - w.a.x, y: w.b.y - w.a.y };
  const t = Math.max(0, Math.min(1, ((p.x - w.a.x) * d.x + (p.y - w.a.y) * d.y) / (d.x * d.x + d.y * d.y || 1)));
  return dist(p, { x: w.a.x + t * d.x, y: w.a.y + t * d.y });
}

/** Which handle of a nearby entity sits on p, for associative dimensions. */
function refAt(p: Vec2): DimRef | null {
  const { index, doc } = store();
  for (const { entity } of index.nearest(p, 0.01, (e) => e.kind !== "dimension" && !e.bufferOf)) {
    if (!doc.entities.some((x) => x.id === entity.id)) continue;
    const name = handleAt(entity, p, 0.01);
    if (name) return { entityId: entity.id, handle: name };
  }
  return null;
}

/** One add_dimensions item as an entity (not committed). */
function buildDimension(a: Args, layerId: Id): DimensionEntity {
  onlyKeys(a, ["type", "p1", "p2", "offset", "id", "textAt", "id1", "id2", "at"], "dimension");
  const t = a.type;
  let dim: Omit<DimensionEntity, "id" | "layerId">;
  if (t === "horizontal" || t === "vertical" || t === "aligned") {
    const p1 = pointArg(a, "p1")!;
    const p2 = pointArg(a, "p2")!;
    if (dist(p1, p2) < 1e-9) fail("p1 and p2 are the same point");
    const off = numArg(a, "offset", { def: 10 });
    let lp: Vec2;
    if (t === "horizontal") lp = { x: (p1.x + p2.x) / 2, y: off >= 0 ? Math.max(p1.y, p2.y) + off : Math.min(p1.y, p2.y) + off };
    else if (t === "vertical") lp = { x: off >= 0 ? Math.max(p1.x, p2.x) + off : Math.min(p1.x, p2.x) + off, y: (p1.y + p2.y) / 2 };
    else {
      const L = dist(p1, p2);
      const n = { x: -(p2.y - p1.y) / L, y: (p2.x - p1.x) / L };
      lp = { x: (p1.x + p2.x) / 2 + n.x * off, y: (p1.y + p2.y) / 2 + n.y * off };
    }
    dim = { kind: "dimension", dimType: t, points: [p1, p2], refs: [refAt(p1), refAt(p2)], linePoint: lp };
  } else if (t === "radius" || t === "diameter") {
    const c = oneId(a, "id");
    if (c.kind !== "circle" && c.kind !== "arc") return fail("radius/diameter needs a circle or arc id");
    let pt: Vec2;
    let handle: string;
    if (c.kind === "circle") {
      pt = { x: c.center.x + c.r, y: c.center.y };
      handle = "quad:0";
    } else {
      let sweep = (((c.end - c.start) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      if (sweep < 1e-12) sweep = 2 * Math.PI;
      const m = c.start + sweep / 2;
      pt = { x: c.center.x + c.r * Math.cos(m), y: c.center.y + c.r * Math.sin(m) };
      handle = "mid";
    }
    const textAt = pointArg(a, "textAt", false) ?? { x: c.center.x + c.r * 1.4 * Math.SQRT1_2, y: c.center.y + c.r * 1.4 * Math.SQRT1_2 };
    dim = { kind: "dimension", dimType: t, points: [c.center, pt], refs: [{ entityId: c.id, handle: "center" }, { entityId: c.id, handle }], linePoint: textAt };
  } else if (t === "angular") {
    const l1 = oneId(a, "id1");
    const l2 = oneId(a, "id2");
    if (l1.kind !== "line" || l2.kind !== "line" || l1.id === l2.id) return fail("angular needs two different line ids");
    dim = {
      kind: "dimension",
      dimType: "angular",
      points: [l1.a, l1.b, l2.a, l2.b],
      refs: [
        { entityId: l1.id, handle: "a" },
        { entityId: l1.id, handle: "b" },
        { entityId: l2.id, handle: "a" },
        { entityId: l2.id, handle: "b" },
      ],
      linePoint: pointArg(a, "at")!,
    };
  } else return fail("'type' must be horizontal, vertical, aligned, radius, diameter or angular");
  return { ...dim, id: newId(), layerId } as DimensionEntity;
}

type Rings = Vec2[][];

/** Outline (counter-clockwise) and holes (clockwise) of a closed shape, so the signed areas add up to its net area. */
function ringsOf(e: Entity): Rings | null {
  const r = entityToRings(e, store().index.ctx, BOOLEAN_TOL);
  if (!r || e.kind === "wall") return r;
  return r.map((ring, i) => (ringArea(ring) > 0 === (i === 0) ? ring : [...ring].reverse()));
}
const netArea = (rs: Rings) => rs.reduce((n, r) => n + ringArea(r), 0);

/** Subtract one cutter. Checked by area, so a cutter that misses, or a wrong kernel result, is an error and not a silent change. */
function cutAway(shape: Rings, cutter: Rings, first: Rings, name: string): Rings {
  const size = netArea(cutter);
  const cut = (from: Rings) => {
    const left = booleanPolygons(from, cutter, "subtract");
    const removed = netArea(from) - netArea(left);
    const tol = Math.min(netArea(from), size) * 1e-6;
    if (removed > size + tol || removed < -tol) fail(`${name} can't be cut out of that shape. Nothing was changed.`);
    return { left, changed: removed > tol };
  };
  const r = cut(shape);
  // No effect is fine where an earlier cutter already took that part away, but not for a shape that misses altogether.
  if (!r.changed && !cut(first).changed) fail(`${name} doesn't overlap the first shape, so there is nothing to cut.`);
  return r.changed ? r.left : shape;
}

export const CAD_HANDLERS: Record<string, Handler> = {
  copy_entities(a) {
    onlyKeys(a, ["ids", "name", "mirrorX", "mirrorY", "dx", "dy", "angleDeg", "scale", "about", "count"], "copy_entities");
    const { doc } = store();
    guardEditable(doc);
    const src = editable(doc, idsArg(a));
    if (!src.length) fail("'ids' is empty");
    const count = Math.floor(numArg(a, "count", { def: 1 }));
    if (count < 1 || count > 200) fail("'count' must be 1 to 200");
    if (src.length * count > 5000) fail("That would make more than 5000 objects");
    const T = buildTransform(a, pointArg(a, "about", false) ?? centreOf(src));
    if (!T) fail("Give dx/dy, angleDeg, scale, mirrorX or mirrorY for the copy (a copy in place is never useful)");
    if (count > 1 && (a.mirrorX !== undefined || a.mirrorY !== undefined)) fail("A mirrored copy is made once: leave out count");
    const named = nameTag(a);
    const all: Entity[] = [];
    let Tk = T!;
    for (let k = 1; k <= count; k++) {
      all.push(...copyEntities(src, Tk).map((e): Entity => ({ ...e, ...named })));
      Tk = multiply(T!, Tk);
    }
    store().commit(addPatch(doc, label(count > 1 ? "array" : "copy"), inRange(all)));
    return { added: all.map((e) => e.id) };
  },

  set_style(a) {
    onlyKeys(a, ["changes"], "set_style");
    const { doc } = store();
    guardEditable(doc);
    const skipped: Id[] = [];
    // Later changes build on earlier ones, so an id may appear twice.
    const now = new Map<Id, Entity>();
    const before = new Map<Id, Entity>();
    eachItem(a, "changes", 100, (c) => {
      onlyKeys(c, ["ids", ...STYLE_KEYS], "change");
      const ents = editable(doc, idsArg(c));
      if (!ents.length) fail("'ids' is empty");
      if (STYLE_KEYS.every((k) => c[k] === undefined)) fail("nothing to change");
      const st = styleArgs(c);
      for (const e of ents) {
        before.set(e.id, e);
        now.set(e.id, withStyle(now.get(e.id) ?? e, st, skipped));
      }
    });
    const pairs = [...now].map(([id, e]): [Entity, Entity] => [before.get(id)!, e]).filter(([b, e]) => JSON.stringify(b.style ?? {}) !== JSON.stringify(e.style ?? {}));
    if (pairs.length) store().commit(replacePatch(label("style"), pairs));
    return { changed: pairs.length, ...(skipped.length ? { fillSkippedOpenShapes: [...new Set(skipped)] } : {}) };
  },

  offset(a) {
    onlyKeys(a, ["id", "distance", "side"], "offset");
    guardEditable(store().doc);
    const e = oneId(a, "id");
    const r = offsetEntity(e, numArg(a, "distance", { req: true, pos: true }), pointArg(a, "side")!, newId);
    return commitEdit("offset", r, `Can't offset a ${e.kind} that way`);
  },

  fillet(a) {
    onlyKeys(a, ["id1", "pick1", "id2", "pick2", "radius", "trim"], "fillet");
    guardEditable(store().doc);
    const e1 = oneId(a, "id1");
    const e2 = oneId(a, "id2");
    if (e1.id === e2.id) fail("id1 and id2 must be two different objects (use the polyline's own corner? split it first)");
    const mode = (a.trim ?? "both") as TrimMode;
    if (!["both", "first", "none"].includes(mode)) fail("'trim' must be both, first or none");
    const r = fillet(e1, pointArg(a, "pick1")!, e2, pointArg(a, "pick2")!, numArg(a, "radius", { req: true, pos: true }), mode, newId);
    return commitEdit("fillet", r, "No fillet fits there: check the picks are on the parts to keep and the radius is not too big");
  },

  chamfer(a) {
    onlyKeys(a, ["id1", "pick1", "id2", "pick2", "d1", "d2", "angleDeg", "trim"], "chamfer");
    guardEditable(store().doc);
    const e1 = oneId(a, "id1");
    const e2 = oneId(a, "id2");
    if (e1.id === e2.id) fail("id1 and id2 must be two different objects");
    const d1 = numArg(a, "d1", { req: true, pos: true });
    const spec = a.angleDeg !== undefined ? { d1, angle: numArg(a, "angleDeg") * DEG } : { d1, d2: a.d2 === undefined ? d1 : numArg(a, "d2", { pos: true }) };
    const mode = (a.trim ?? "both") as TrimMode;
    if (!["both", "first", "none"].includes(mode)) fail("'trim' must be both, first or none");
    const r = chamfer(e1, pointArg(a, "pick1")!, e2, pointArg(a, "pick2")!, spec, mode, newId);
    return commitEdit("chamfer", r, "No chamfer fits there: check the picks and distances");
  },

  trim(a) {
    onlyKeys(a, ["id", "pick", "cutters"], "trim");
    const { doc, index } = store();
    guardEditable(doc);
    const e = oneId(a, "id");
    const cutters = a.cutters === undefined ? visibleOthers(doc, e.id) : idsArg({ ids: a.cutters }).map((i) => index.get(i) ?? fail(`No entity with id ${i}`));
    const r = trimAt(e, pointArg(a, "pick")!, cutters, newId, index.ctx);
    return commitEdit("trim", r, "Nothing to trim there: the pick must be on a piece between two crossings (or an end)");
  },

  extend(a) {
    onlyKeys(a, ["id", "pick", "boundaries"], "extend");
    const { doc, index } = store();
    guardEditable(doc);
    const e = oneId(a, "id");
    const bounds = a.boundaries === undefined ? visibleOthers(doc, e.id) : idsArg({ ids: a.boundaries }).map((i) => index.get(i) ?? fail(`No entity with id ${i}`));
    const r = extendTo(e, pointArg(a, "pick")!, bounds, index.ctx);
    return commitEdit("extend", r, "That end doesn't reach any boundary");
  },

  split(a) {
    onlyKeys(a, ["id", "at"], "split");
    guardEditable(store().doc);
    const e = oneId(a, "id");
    const r = splitAt(e, pointArg(a, "at")!, newId);
    const out = commitEdit("split", r, "That point isn't on the object (or is at its end)");
    return { pieces: [e.id, ...out.added] };
  },

  boolean(a) {
    onlyKeys(a, ["op", "ids"], "boolean");
    const { doc } = store();
    guardEditable(doc);
    const op = a.op as BooleanOp;
    if (!["union", "subtract", "intersect"].includes(op)) fail("'op' must be union, subtract or intersect");
    const src = editable(doc, idsArg(a));
    if (src.length < 2) fail("Give at least two closed shapes");
    const rings = src.map((e) => ringsOf(e) ?? fail(`${e.id} (${e.kind}) is not a closed shape`));
    let acc = rings[0];
    for (let i = 1; i < rings.length && acc.length; i++)
      acc = op === "subtract" ? cutAway(acc, rings[i], rings[0], `${src[i].id} (${src[i].kind})`) : booleanPolygons(acc, rings[i], op);
    if (!acc.length)
      fail(
        op === "subtract"
          ? "The subtract would remove the whole first shape."
          : `The ${op} is empty (the shapes don't overlap?)`,
      );
    const ops: Op[] = [];
    const ordered = doc.entities.map((e, i) => ({ e, i })).filter(({ e }) => src.some((x) => x.id === e.id)).sort((x, y) => y.i - x.i);
    for (const { e, i } of ordered) ops.push({ op: "remove", entity: e, index: i });
    const base = doc.entities.length - ordered.length;
    const added: Id[] = [];
    // Like the Arrange menu and `tcad boolean`: keep the first shape's groups and every shape's tags.
    // Not those of a shape that is cut away: its name would then stand for the whole result.
    const tags = [...new Set((op === "subtract" ? src.slice(0, 1) : src).flatMap((e) => e.tags ?? []))];
    const keep = { ...(src[0].groups?.length ? { groups: src[0].groups } : {}), ...(tags.length ? { tags } : {}) };
    let holeCount = 0;
    roundBack(acc, src, store().index.ctx).forEach((shape, k) => {
      const nid = newId();
      added.push(nid);
      holeCount += shape.holes?.length ?? 0;
      ops.push({ op: "add", index: base + k, entity: { id: nid, layerId: src[0].layerId, kind: "polyline", ...shape, ...(src[0].style ? { style: src[0].style } : {}), ...keep } });
    });
    store().commit({ label: label(op), ops });
    return { added, ...(holeCount ? { holes: holeCount } : {}), removed: src.map((e) => e.id) };
  },

  add_dimensions(a) {
    onlyKeys(a, ["dimensions"], "add_dimensions");
    const { doc } = store();
    guardEditable(doc);
    const layer = activeLayerOk();
    const dims = eachItem(a, "dimensions", 100, (d) => buildDimension(d, layer.id));
    store().commit(addPatch(doc, label(dims.length === 1 ? `${dims[0].dimType} dimension` : `${dims.length} dimensions`), dims));
    return { added: dims.map((d) => ({ id: d.id, type: d.dimType, attachedPoints: d.refs.filter(Boolean).length })), ...planDimWarnings(new Set(dims.map((d) => d.id))) };
  },

  add_walls(a) {
    onlyKeys(a, ["walls"], "add_walls");
    const { doc } = store();
    guardEditable(doc);
    const layer = activeLayerOk();
    const s = useToolStore.getState().settings;
    const walls = eachItem(a, "walls", 200, (w) => {
      onlyKeys(w, ["a", "b", "name", "thickness", "justify", "color", "fill", "fillColor", "fillTo", "fillAngle"], "wall");
      const pa = pointArg(w, "a")!;
      const pb = pointArg(w, "b")!;
      if (dist(pa, pb) < 1e-6) fail("a and b are the same point");
      const justify = (w.justify ?? s.wallJustify ?? "center") as WallEntity["justify"];
      if (!["center", "left", "right"].includes(justify)) fail("'justify' must be center, left or right");
      const shape = { kind: "wall" as const, a: pa, b: pb, thickness: w.thickness === undefined ? s.wallThickness : numArg(w, "thickness", { pos: true }), justify };
      const e: Entity = { id: newId(), layerId: layer.id, ...shape, style: newStyle(s, shape), ...nameTag(w) };
      return withStyle(e, styleArgs(w), []) as WallEntity;
    });
    refuseDoubled(doc, walls);
    const { warnings, scaleChanged } = readable(() => watchRooms(() => store().commit(addPatch(store().doc, label(walls.length === 1 ? "wall" : `${walls.length} walls`), walls))));
    return { ...(scaleChanged ? { scaleChanged } : {}), added: walls.map((w) => ({ id: w.id, ...(w.tags ? { name: w.tags[0] } : {}), a: rp(w.a), b: rp(w.b) })), thickness: round(walls[0].thickness), ...drawingWarnings(false, warnings) };
  },

  insert_symbols(a) {
    onlyKeys(a, ["symbols"], "insert_symbols");
    const start = store().doc;
    guardEditable(start);
    const layer = activeLayerOk();
    // Each placement sees the ones before it (two windows in one wall), but all commit as one step.
    let doc = start;
    const ops: Op[] = [];
    const failed: { item: number; error: string }[] = [];
    /** The doors and windows placed now. */
    const swung = new Set<Id>();
    const place = (s: Args) => {
      onlyKeys(s, ["symbol", "position", "rotationDeg", "scale", "wallId", "replace"], "symbol");
      if (typeof s.symbol !== "string" || !s.symbol) fail("'symbol' must be a symbol name or id");
      const symId = SYMBOL_ALIASES[s.symbol as string] ?? (s.symbol as string);
      let wall: WallEntity | null = null;
      // A toilet or a stove stands at a wall, not in it.
      if (s.wallId !== undefined && !FIXTURE_SYMBOLS.some((f) => f.id === symId)) {
        const id = oneId(s, "wallId").id;
        const w = doc.entities.find((e) => e.id === id)!;
        if (w.kind !== "wall") return fail("'wallId' must be a wall");
        wall = w;
        // The opening lands at the nearest point of the named wall, so a mixed-up id would
        // silently put a door in the wrong room.
        const at = pointArg(s, "position")!;
        const off = wallDistance(w, at);
        if (off > w.thickness + 300) {
          const near = doc.entities.filter((e): e is WallEntity => e.kind === "wall" && !e.bufferOf).sort((x, y) => wallDistance(x, at) - wallDistance(y, at))[0];
          fail(`position is ${round(off)} mm away from wall ${w.id}. The wall nearest to that position is ${near.id}, from (${round(near.a.x)}, ${round(near.a.y)}) to (${round(near.b.x)}, ${round(near.b.y)})`);
        }
      }
      let old: WallOpening | undefined;
      const before = wall;
      if (s.replace !== undefined) {
        if (!wall || !findSymbol(doc, symId)?.opening) return fail("'replace' needs a door or window as symbol, and the wallId of the wall with the door or window it takes the place of");
        const spot = wallParam(wall, pointArg(s, "replace")!);
        old = [...(wall.openings ?? [])].sort((x, y) => Math.abs(x.at - spot) - Math.abs(y.at - spot))[0];
        if (!old || Math.abs(old.at - spot) > old.width / 2) return fail(`there is no door or window at 'replace' in wall ${wall.id}`);
        wall = { ...wall, openings: wall.openings!.filter((o) => o !== old) };
      }
      // A door keeps the size of the one it replaces.
      const sized = old && s.scale === undefined ? old.width / (findSymbol(doc, symId)?.opening?.width ?? old.width) : 1;
      let scale = s.scale === undefined ? sized : numArg(s, "scale", { pos: true });
      // "scale": 900 for a door means a door of 900 mm.
      const own = findSymbol(doc, symId)?.opening?.width;
      if (own && scale >= 100) scale /= own;
      const p = placeSymbolPatch(doc, symId, pointArg(s, "position")!, scale, numArg(s, "rotationDeg"), wall, layer.id);
      if (!p) return fail(wall ? "that opening doesn't fit in the wall there (too close to a wall end or another opening)" : `no symbol '${s.symbol}' (built in: door-single, door-double, door-sliding, door-pocket, door-bifold, door-garage, window, north, section, ${FIXTURES})`);
      let added: Id | null = null;
      let moved: Vec2 | undefined;
      let turned = false;
      let opening: Id | undefined;
      for (const o of p.ops) {
        if (o.op === "replace" && wall && before && o.after.kind === "wall") {
          // The model can't choose the hinge, so a door that would hit a wall gets the other one, or moves a little.
          const made = o.after.openings!.at(-1)!;
          const hung = hangClear(doc, o.after, made, NUDGE, store().index.ctx);
          opening = hung.id;
          swung.add(hung.id);
          turned = !!hung.swingFlip !== !!made.swingFlip;
          o.before = before;
          o.after = { ...o.after, openings: [...o.after.openings!.slice(0, -1), hung] };
          if (hung.at !== made.at) { const k = hung.at / dist(before.a, before.b); moved = { x: before.a.x + (before.b.x - before.a.x) * k, y: before.a.y + (before.b.y - before.a.y) * k }; }
        }
        if (o.op === "add") {
          added = o.entity.id;
          doc = { ...doc, entities: [...doc.entities, o.entity] };
        } else if (o.op === "replace") doc = { ...doc, entities: doc.entities.map((e) => (e.id === o.after.id ? o.after : e)) };
        else if (o.op === "symbolDef" && o.after) doc = { ...doc, symbols: [...doc.symbols, o.after] };
      }
      ops.push(...p.ops);
      return { symbol: s.symbol, ...(added ? { id: added } : { openingIn: wall!.id, opening }), ...(moved ? { movedTo: rp(moved) } : {}), ...(turned ? { note: "Opens to the other side of the wall, because another door was in its way." } : {}) };
    };
    // Place what fits and report the rest: one window too many shouldn't cost a resend of them all.
    let item = -1;
    const placed = eachItem(a, "symbols", 100, (s) => {
      item++;
      try {
        return place(s);
      } catch (e) {
        if (!(e instanceof AgentToolError)) throw e;
        failed.push({ item, error: e.message });
        return null;
      }
    }).filter((p) => p !== null);
    if (!placed.length) fail(`Nothing was placed. ${failed.map((f) => `symbols[${f.item}]: ${f.error}`).join("; ")}`);
    // A name written before the doors came makes room for them. Which way a door opens can't be seen by the model.
    const { ctx } = store().index;
    const namesMoved = labelProblems(doc, ctx).flatMap((p) => {
      const tag = start.entities.find((e) => e.id === p.id);
      if (!p.labelSpot || !swung.has(p.opening) || !tag || !isRoomTag(tag) || tag.locked || start.layers.some((l) => l.id === tag.layerId && (l.locked || l.frozen))) return [];
      ops.push({ op: "replace", before: tag, after: { ...tag, position: p.labelSpot, room: { ...tag.room, seed: p.labelSpot } } });
      return [p.name];
    });
    // Which rooms a door or window ends up between, so that one in the wrong part of a long wall is noticed.
    const said = placed.map((all) => {
      if (!("openingIn" in all)) return all;
      const { opening, ...p } = all;
      const wall = doc.entities.find((e): e is WallEntity => e.kind === "wall" && e.id === p.openingIn);
      const o = wall?.openings?.find((x) => x.id === opening);
      const between = wall && o && besideOpening(doc, wall, o.at, ctx);
      return { ...p, ...(between ? { between } : {}) };
    });
    store().commit({ label: label(placed.length === 1 ? `place ${placed[0].symbol}` : `place ${placed.length} symbols`), ops });
    return { placed: said, ...(namesMoved.length ? { namesMoved: `Out of the way of the doors: ${namesMoved.join(", ")}.` } : {}), ...(failed.length ? { failed } : {}), ...drawingWarnings() };
  },

  measure(a) {
    const inInches = (mm: number) => +(mm / 25.4).toFixed(4);
    onlyKeys(a, ["ids"], "measure");
    const { doc, index } = store();
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    const ids = idsArg(a);
    const ents = ids.map((i) => byId.get(i) ?? fail(`No entity with id ${i}`));
    const items = ents.map((e) => {
      const ap = entityAreaAndPerimeter(e, index.ctx);
      const b = entityBBox(e, index.ctx);
      return {
        id: e.id,
        kind: e.kind,
        ...(ap ? { area: round(ap.area), perimeter: round(ap.perimeter) } : e.kind === "text" || e.kind === "dimension" || e.kind === "symbol" ? {} : { length: round(pathLength(e)) }),
        ...(b && Number.isFinite(b.minX) ? { bbox: { min: rp({ x: b.minX, y: b.minY }), max: rp({ x: b.maxX, y: b.maxY }) } } : {}),
      };
    });
    const box = bboxOf(ents);
    return { units: "mm", ...(box && isImperial(doc) ? { size: `${inInches(box.maxX - box.minX)} x ${inInches(box.maxY - box.minY)} in` } : {}), items, ...(box ? { bbox: { min: rp({ x: box.minX, y: box.minY }), max: rp({ x: box.maxX, y: box.maxY }), width: round(box.maxX - box.minX), height: round(box.maxY - box.minY) } } : {}) };
  },

  set_document(a) {
    onlyKeys(a, ["units", "standard", "scale", "dimensions"], "set_document");
    const { doc } = store();
    guardEditable(doc);
    const UNITS: UnitSystem[] = ["architectural", "engineering", "inches", "feet", "mm", "cm", "m"];
    const STDS: DraftingStandard[] = ["ANSI", "ISO", "DIN", "JIS", "BS308"];
    const after: { units?: UnitSystem; standard?: DraftingStandard } = {};
    const before: typeof after = {};
    if (a.units !== undefined) {
      if (!UNITS.includes(a.units as UnitSystem)) fail(`'units' must be one of ${UNITS.join(", ")}`);
      after.units = a.units as UnitSystem;
      before.units = doc.units;
    }
    if (a.standard !== undefined) {
      if (!STDS.includes(a.standard as DraftingStandard)) fail(`'standard' must be one of ${STDS.join(", ")}`);
      after.standard = a.standard as DraftingStandard;
      before.standard = doc.standard;
    }
    if (!Object.keys(after).length && a.scale === undefined && a.dimensions === undefined) fail("Give units, standard, scale or dimensions");
    const differs = (after.units !== undefined && after.units !== before.units) || (after.standard !== undefined && after.standard !== before.standard);
    const ops: Op[] = differs ? [{ op: "docProps", before, after }] : [];
    if (a.dimensions !== undefined) {
      const dims = a.dimensions as Record<string, unknown>;
      if (!dims || typeof dims !== "object" || Array.isArray(dims)) fail(`'dimensions' must be an object like {"decimals": 0, "unitLabel": false}`);
      onlyKeys(dims, DIM_SETTING_KEYS, "dimensions");
      for (const k of DIM_SETTING_KEYS) if (dims[k] !== undefined && !DIM_SETTING_RULES[k].ok(dims[k])) fail(`'dimensions.${k}' must be ${DIM_SETTING_RULES[k].want}`);
      const op = dimStyleOp(doc, dims as DimChanges);
      if (op) ops.push(op);
    }
    if (a.scale !== undefined) {
      const scale = numArg(a, "scale", { pos: true });
      if (scale > 10000) fail("'scale' must be at most 10000");
      refuseRescale(doc, scale);
      doc.layers.forEach((l, index) => {
        if (!l.locked && !l.frozen && l.scale !== scale) ops.push({ op: "layer", before: l, after: { ...l, scale }, index });
      });
    }
    store().commit({ label: label("document settings"), ops });
    if (a.units !== undefined) choseUnits();
    const now = store().doc;
    return { units: now.units, standard: now.standard, ...(now.dimStyle ? { dimensions: now.dimStyle } : {}), scale: `1:${+layerScaleOf(now, now.activeLayerId).toFixed(4)}`, ...sizeWarnings() };
  },
};
