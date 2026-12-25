// The editing commands from the Modify and Draw tools: offset, trim, extend,
// split, fillet, chamfer, arrays, join, booleans, dimensions and symbols.
// Each wraps the same kernel function the interactive tool uses.
import { chamfer, extendTo, fillet, offsetEntity, splitAt, trimAt, type EditResult, type TrimMode } from "../../kernel/booleanOps";
import { rotateAbout } from "../../kernel/edit";
import { handleAt } from "../../kernel/handles";
import { booleanPolygons, entityToRings, type BooleanOp } from "../../kernel/regionOps";
import { BOOLEAN_TOL, roundBack } from "../../kernel/roundBack";
import { bandOffsets } from "../../kernel/prims";
import { translation } from "../../kernel/transform";
import type { DimRef, DimensionEntity, Entity, Id, WallEntity } from "../../kernel/types";
import { dist, type Vec2 } from "../../kernel/vec";
import { joinChains } from "../../state/modify";
import { addPatch, editPatch, removePatch, type Op } from "../../state/ops";
import { copyEntities, MAX_ARRAY } from "../../state/arrange";
import { BUILTIN_SYMBOLS } from "../../kernel/builtinSymbols";
import { makeSymbolPatch, placeSymbolPatch, placesInsideItself } from "../../state/symbols";
import { CommandError, angleArg, assertLayerWritable, editableEntities, entityById, idsArg, layerByRef, lengthArg, pointArg, register, rejectEditingInstance } from "../registry";
import { fitOpening } from "../../kernel/wallSolver";
import { newId, type SessionLike } from "../session";

const IDS = { description: "An entity id or a list of ids." };
const POINT = { description: "[x, y], \"x,y\" or {x, y}; mm or unit text." };
const LENGTH = { description: "mm number or unit text." };

const u = (s: SessionLike) => s.doc.units;
const nextId = () => newId();

function one(s: SessionLike, id: unknown, name: string): Entity {
  const [e] = editableEntities(s, typeof id === "string" ? [id] : null, name);
  return e;
}

/** Commit a kernel result, or say there was nothing to do. */
function commitResult(s: SessionLike, label: string, r: EditResult | null, why: string) {
  if (!r || (!r.replace.length && !r.add.length && !r.remove.length)) throw new CommandError("no_result", why);
  s.commit(editPatch(s.doc, label, r));
  return { created: r.add.map((e) => e.id), changed: r.replace.map((e) => e.id), removed: r.remove };
}

register({
  name: "offset",
  summary: "A parallel copy of one entity at a distance, on the side of the `side` point.",
  mutates: true,
  args: { type: "object", properties: { id: { type: "string" }, distance: LENGTH, side: POINT }, required: ["id", "distance", "side"], additionalProperties: false },
  run(s, a) {
    const e = entityById(s, String(a.id));
    rejectEditingInstance(s, [e]);
    const lay = s.doc.layers.find((l) => l.id === e.layerId);
    if (lay && (lay.locked || lay.frozen)) throw new CommandError("locked", `Layer "${lay.name}" is ${lay.locked ? "locked" : "frozen"}.`, { layer: lay.id });
    const d = lengthArg(a.distance, u(s), "distance");
    if (!(d > 0)) throw new CommandError("bad_args", '"distance" must be greater than zero.', { argument: "distance" });
    return commitResult(s, "Offset", offsetEntity(e, d, pointArg(a.side, u(s), "side"), nextId), `A ${e.kind} cannot be offset by that distance.`);
  },
});

register({
  name: "trim",
  summary: "Cut away the part of an entity under `at`, back to the nearest cutters on each side.",
  mutates: true,
  args: { type: "object", properties: { id: { type: "string" }, at: POINT, cutters: IDS }, required: ["id", "at", "cutters"], additionalProperties: false },
  run(s, a) {
    const target = one(s, a.id, "id");
    const cutters = idsArg(a.cutters, "cutters").map((id) => entityById(s, id));
    return commitResult(s, "Trim", trimAt(target, pointArg(a.at, u(s), "at"), cutters, nextId, s.index.ctx), "Nothing to trim there: no cutter crosses that entity.");
  },
});

register({
  name: "extend",
  summary: "Extend the end of an open entity nearest `at` until it meets a boundary.",
  mutates: true,
  args: { type: "object", properties: { id: { type: "string" }, at: POINT, boundaries: IDS }, required: ["id", "at", "boundaries"], additionalProperties: false },
  run(s, a) {
    const target = one(s, a.id, "id");
    const bounds = idsArg(a.boundaries, "boundaries").map((id) => entityById(s, id));
    return commitResult(s, "Extend", extendTo(target, pointArg(a.at, u(s), "at"), bounds, s.index.ctx), "That end does not reach any boundary.");
  },
});

register({
  name: "split",
  summary: "Split an entity into two at the point on it nearest `at`.",
  mutates: true,
  args: { type: "object", properties: { id: { type: "string" }, at: POINT }, required: ["id", "at"], additionalProperties: false },
  run(s, a) {
    const target = one(s, a.id, "id");
    return commitResult(s, "Split", splitAt(target, pointArg(a.at, u(s), "at"), nextId), `A ${target.kind} cannot be split there.`);
  },
});

const PICK = { type: "object", properties: { id: { type: "string" }, at: POINT }, required: ["id", "at"], description: "The entity and a point on the side to keep." };
const MODE = { enum: ["both", "first", "none"], description: "Which entities are trimmed back to the corner. Default both." };

function pair(s: SessionLike, a: Record<string, unknown>) {
  const read = (v: unknown, name: string) => {
    const o = v as { id?: unknown; at?: unknown } | null;
    if (!o || typeof o !== "object" || o.id === undefined || o.at === undefined) throw new CommandError("bad_args", `"${name}" must be {id, at}.`, { argument: name });
    return { e: one(s, o.id, name), p: pointArg(o.at, u(s), `${name}.at`) };
  };
  const mode = (a.mode ?? "both") as TrimMode;
  if (!["both", "first", "none"].includes(mode)) throw new CommandError("bad_args", '"mode" must be both, first or none.', { argument: "mode" });
  return { f: read(a.first, "first"), g: read(a.second, "second"), mode };
}

register({
  name: "fillet",
  summary: "Round the corner between two lines, arcs or circles with an arc of the given radius (0 = sharp corner).",
  mutates: true,
  args: { type: "object", properties: { first: PICK, second: PICK, radius: LENGTH, mode: MODE }, required: ["first", "second", "radius"], additionalProperties: false },
  run(s, a) {
    const { f, g, mode } = pair(s, a);
    const r = lengthArg(a.radius, u(s), "radius");
    if (r < 0) throw new CommandError("bad_args", '"radius" cannot be negative.', { argument: "radius" });
    return commitResult(s, "Fillet", fillet(f.e, f.p, g.e, g.p, r, mode, nextId), "Those two entities cannot be filleted with that radius.");
  },
});

register({
  name: "chamfer",
  summary: "Cut the corner between two lines. Give d1 and d2, or d1 and angleDeg.",
  mutates: true,
  args: { type: "object", properties: { first: PICK, second: PICK, d1: LENGTH, d2: LENGTH, angleDeg: { description: "Degrees from the first line." }, mode: MODE }, required: ["first", "second", "d1"], additionalProperties: false },
  run(s, a) {
    const { f, g, mode } = pair(s, a);
    const d1 = lengthArg(a.d1, u(s), "d1");
    if (!(d1 >= 0)) throw new CommandError("bad_args", '"d1" must not be negative.', { argument: "d1" });
    let spec;
    if (a.angleDeg !== undefined) {
      const angle = angleArg(a.angleDeg, "angleDeg");
      if (!(angle > 1e-6 && angle < Math.PI - 1e-6)) throw new CommandError("bad_args", '"angleDeg" must be between 0 and 180 degrees.', { argument: "angleDeg" });
      spec = { d1, angle };
    } else {
      const d2 = a.d2 === undefined ? d1 : lengthArg(a.d2, u(s), "d2");
      if (!(d2 >= 0)) throw new CommandError("bad_args", '"d2" must not be negative.', { argument: "d2" });
      spec = { d1, d2 };
    }
    return commitResult(s, "Chamfer", chamfer(f.e, f.p, g.e, g.p, spec, mode, nextId), "Those two entities cannot be chamfered like that.");
  },
});

register({
  name: "array.linear",
  summary: "`count` more copies, each `by` further along from the last (same as copy with count).",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, by: POINT, count: { type: "integer", minimum: 1, maximum: 1000 } }, required: ["ids", "by", "count"], additionalProperties: false },
  run(s, a) {
    const src = editableEntities(s, a.ids);
    const d = pointArg(a.by, u(s), "by");
    const count = Number(a.count);
    if (!Number.isInteger(count) || count < 1 || count > 1000) throw new CommandError("bad_args", '"count" must be an integer from 1 to 1000.', { argument: "count" });
    if (count * src.length > MAX_ARRAY) throw new CommandError("bad_args", `Step and Repeat makes at most ${MAX_ARRAY} objects (asked for ${count * src.length}).`, { argument: "count" });
    const all: Entity[] = [];
    for (let k = 1; k <= count; k++) all.push(...copyEntities(src, translation(d.x * k, d.y * k)));
    s.commit(addPatch(s.doc, "Step and Repeat", all));
    return { created: all.map((e) => e.id) };
  },
});

register({
  name: "array.polar",
  summary: "`count` items in total (the original plus count-1 copies) spread over `totalDeg` about `center`.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, center: POINT, count: { type: "integer", minimum: 2, maximum: 1000 }, totalDeg: { type: "number", description: "Default 360." } }, required: ["ids", "center", "count"], additionalProperties: false },
  run(s, a) {
    const src = editableEntities(s, a.ids);
    const center = pointArg(a.center, u(s), "center");
    const count = Number(a.count);
    if (!Number.isInteger(count) || count < 2 || count > 1000) throw new CommandError("bad_args", '"count" must be an integer from 2 to 1000.', { argument: "count" });
    const total = a.totalDeg === undefined ? 360 : Number(a.totalDeg);
    if (!Number.isFinite(total) || total === 0) throw new CommandError("bad_args", '"totalDeg" must be a non-zero number.', { argument: "totalDeg" });
    const full = Math.abs(Math.abs(total) - 360) < 1e-9;
    const step = ((full ? total / count : total / (count - 1)) * Math.PI) / 180;
    if ((count - 1) * src.length > MAX_ARRAY) throw new CommandError("bad_args", `Polar Array makes at most ${MAX_ARRAY} objects (asked for ${(count - 1) * src.length}).`, { argument: "count" });
    const all: Entity[] = [];
    for (let k = 1; k < count; k++) all.push(...copyEntities(src, rotateAbout(center, step * k)));
    s.commit(addPatch(s.doc, "Polar Array", all));
    return { created: all.map((e) => e.id) };
  },
});

register({
  name: "join",
  summary: "Join lines and open polylines that meet end to end into single polylines (or lines).",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, tolerance: { ...LENGTH, description: "How far apart ends may be. Default 0.5 mm." } }, required: ["ids"], additionalProperties: false },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    const tol = a.tolerance === undefined ? 0.5 : lengthArg(a.tolerance, u(s), "tolerance");
    if (tol < 0) throw new CommandError("bad_args", '"tolerance" cannot be negative.', { argument: "tolerance" });
    const joined = joinChains(ents, tol);
    if (!joined) throw new CommandError("no_result", "Nothing to join: no two of those entities meet end to end.");
    const remove = removePatch(s.doc, "Join", joined.remove.map((e) => e.id));
    const n = s.doc.entities.length - joined.remove.length;
    s.commit({ label: "Join", ops: [...remove.ops, ...joined.add.map((entity, k) => ({ op: "add" as const, entity, index: n + k }))] });
    return { created: joined.add.map((e) => e.id), removed: joined.remove.map((e) => e.id) };
  },
});

register({
  name: "boolean",
  summary: "Union, subtract (first minus the rest) or intersect closed shapes. Fails with no_result, changing nothing, when the result is empty.",
  mutates: true,
  args: { type: "object", properties: { op: { enum: ["union", "subtract", "intersect"] }, ids: { type: "array", items: { type: "string" }, minItems: 2 } }, required: ["op", "ids"], additionalProperties: false },
  run(s, a) {
    const op = a.op as BooleanOp;
    if (!["union", "subtract", "intersect"].includes(op)) throw new CommandError("bad_args", '"op" must be union, subtract or intersect.', { argument: "op" });
    const ids = idsArg(a.ids, "ids");
    if (ids.length < 2) throw new CommandError("bad_args", "Give at least two ids.", { argument: "ids" });
    const src = ids.map((id) => one(s, id, "ids"));
    const lists: Vec2[][][] = [];
    for (const e of src) {
      const r = entityToRings(e, s.index.ctx, BOOLEAN_TOL);
      if (!r) throw new CommandError("bad_args", `"${e.id}" (${e.kind}) is not a closed shape.`, { id: e.id });
      lists.push(r);
    }
    let acc = lists[0];
    for (let i = 1; i < lists.length; i++) {
      acc = booleanPolygons(acc, lists[i], op);
      if (!acc.length) break;
    }
    if (!acc.length) throw new CommandError("no_result", op === "intersect" ? "The shapes don't overlap." : "Nothing is left after that operation.");
    const template = src[0];
    // Like join: keep the first shape's groups and every source's tags.
    const tags = [...new Set(src.flatMap((e) => e.tags ?? []))];
    const keep = { ...(template.groups?.length ? { groups: template.groups } : {}), ...(tags.length ? { tags } : {}) };
    const doomed = new Set(ids);
    const ordered = s.doc.entities.map((e, i) => ({ e, i })).filter(({ e }) => doomed.has(e.id)).sort((x, y) => y.i - x.i);
    const ops: Op[] = ordered.map(({ e, i }) => ({ op: "remove" as const, entity: e, index: i }));
    const base = s.doc.entities.length - ordered.length;
    const created: Id[] = [];
    roundBack(acc, src, s.index.ctx).forEach((shape, k) => {
      const id = newId();
      created.push(id);
      ops.push({ op: "add", index: base + k, entity: { id, layerId: template.layerId, kind: "polyline", ...shape, ...(template.style ? { style: template.style } : {}), ...keep } });
    });
    s.commit({ label: op[0].toUpperCase() + op.slice(1), ops });
    return { created, removed: ids };
  },
});

// ---------------------------------------------------------------- dimensions, symbols, openings

function refsFor(s: SessionLike, ids: unknown, pts: Vec2[]): (DimRef | null)[] {
  if (ids === undefined) return pts.map(() => null);
  const ents = idsArg(ids, "attach").map((id) => entityById(s, id)).filter((e) => e.kind !== "dimension");
  return pts.map((p) => {
    for (const e of ents) {
      const handle = handleAt(e, p, 1e-6);
      if (handle) return { entityId: e.id, handle };
    }
    return null;
  });
}

register({
  name: "draw.dim",
  summary: "A horizontal, vertical or aligned dimension between two points. Give `at` (where the line sits) or `offset` (distance from the span: up, right or to the left of from→to).",
  mutates: true,
  args: {
    type: "object",
    properties: {
      type: { enum: ["horizontal", "vertical", "aligned"] },
      from: POINT,
      to: POINT,
      at: POINT,
      offset: LENGTH,
      attach: { ...IDS, description: "Entities whose handles at the two points the dimension should follow." },
      text: { type: "string", description: "Replacement text; <> stands for the measurement." },
      id: { type: "string" },
      layer: { type: "string" },
    },
    required: ["type", "from", "to"],
    additionalProperties: false,
  },
  run(s, a) {
    const type = a.type as DimensionEntity["dimType"];
    if (!["horizontal", "vertical", "aligned"].includes(type)) throw new CommandError("bad_args", '"type" must be horizontal, vertical or aligned.', { argument: "type" });
    const p1 = pointArg(a.from, u(s), "from");
    const p2 = pointArg(a.to, u(s), "to");
    const len = dist(p1, p2);
    if (len === 0) throw new CommandError("bad_args", '"from" and "to" are the same point.');
    let lp: Vec2;
    if (a.at !== undefined) lp = pointArg(a.at, u(s), "at");
    else {
      const off = a.offset === undefined ? 0 : lengthArg(a.offset, u(s), "offset");
      const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      if (type === "horizontal") lp = { x: mid.x, y: Math.max(p1.y, p2.y) + off };
      else if (type === "vertical") lp = { x: Math.max(p1.x, p2.x) + off, y: mid.y };
      else lp = { x: mid.x - ((p2.y - p1.y) / len) * off, y: mid.y + ((p2.x - p1.x) / len) * off };
    }
    if (a.id !== undefined && (typeof a.id !== "string" || !a.id)) throw new CommandError("bad_args", '"id" must be a non-empty string.', { argument: "id" });
    const id = a.id === undefined ? newId() : (a.id as string);
    if (s.doc.entities.some((e) => e.id === id)) throw new CommandError("bad_args", `An entity with id "${id}" already exists.`, { id });
    const layer = a.layer === undefined ? s.doc.layers.find((l) => l.id === s.doc.activeLayerId)! : layerByRef(s, a.layer);
    assertLayerWritable(layer);
    const dim: DimensionEntity = { id, layerId: layer.id, kind: "dimension", dimType: type, points: [p1, p2], refs: refsFor(s, a.attach, [p1, p2]), linePoint: lp, ...(typeof a.text === "string" ? { textOverride: a.text } : {}) };
    s.commit(addPatch(s.doc, "Dimension", [dim]));
    return { created: [id] };
  },
});

register({
  name: "symbol.make",
  summary: "Turn entities into a reusable symbol and replace them with one instance.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, name: { type: "string" }, id: { type: "string", description: "Symbol id (generated when omitted)." } }, required: ["ids", "name"], additionalProperties: false },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    if (typeof a.name !== "string" || !a.name.trim()) throw new CommandError("bad_args", '"name" must be a non-empty string.', { argument: "name" });
    const name = a.name.trim();
    if (a.id !== undefined && (typeof a.id !== "string" || !a.id.trim())) throw new CommandError("bad_args", '"id" must be a non-empty string.', { argument: "id" });
    const symId = typeof a.id === "string" ? a.id.trim() : undefined;
    // Names resolve case-insensitively against user and built-in symbols alike, so neither may shadow another.
    const lower = name.toLowerCase();
    const clash = (d: { id: string; name: string }) => d.name.toLowerCase() === lower || (symId !== undefined && d.id === symId);
    if (s.doc.symbols.some(clash) || BUILTIN_SYMBOLS.some(clash)) throw new CommandError("bad_args", `A symbol named "${name}" or with that id already exists.`, { name });
    const activeLayer = s.doc.layers.find((l) => l.id === s.doc.activeLayerId);
    if (activeLayer) assertLayerWritable(activeLayer);
    const made = makeSymbolPatch(s.doc, s.index, ents.map((e) => e.id), name, symId);
    if (!made) throw new CommandError("no_result", "Nothing to make a symbol from (dimensions and guides are left out).");
    s.commit(made.patch);
    const removed = made.patch.ops.flatMap((o) => (o.op === "remove" ? [o.entity.id] : []));
    return { symbol: made.symbolId, created: [made.instanceId], removed };
  },
});

function symbolRef(s: SessionLike, ref: unknown) {
  const all = s.doc.symbols;
  const def = all.find((d) => d.id === ref || d.name === ref);
  if (def) return def.id;
  const builtin = BUILTIN_SYMBOLS.find((d) => d.id === ref || d.name === ref);
  if (builtin) return builtin.id;
  // Names are unique regardless of case (symbol.make's rule), so a case-insensitive match is unambiguous.
  if (typeof ref === "string") {
    const lower = ref.toLowerCase();
    const loose = all.find((d) => d.name.toLowerCase() === lower) ?? BUILTIN_SYMBOLS.find((d) => d.name.toLowerCase() === lower);
    if (loose) return loose.id;
  }
  return String(ref);
}

register({
  name: "symbol.place",
  summary: "Place one instance of a symbol at a point.",
  mutates: true,
  args: { type: "object", properties: { symbol: { type: "string", description: "Symbol id or name." }, at: POINT, scale: { type: "number", exclusiveMinimum: 0 }, rotationDeg: { type: "number" }, id: { type: "string" }, layer: { type: "string" } }, required: ["symbol", "at"], additionalProperties: false },
  run(s, a) {
    const layer = a.layer === undefined ? s.doc.layers.find((l) => l.id === s.doc.activeLayerId)! : layerByRef(s, a.layer);
    assertLayerWritable(layer);
    const k = a.scale === undefined ? 1 : typeof a.scale === "number" ? a.scale : NaN;
    if (!(Number.isFinite(k) && k > 0)) throw new CommandError("bad_args", '"scale" must be a finite number greater than zero.', { argument: "scale" });
    const rot = a.rotationDeg === undefined ? 0 : typeof a.rotationDeg === "number" ? a.rotationDeg : NaN;
    if (!Number.isFinite(rot)) throw new CommandError("bad_args", '"rotationDeg" must be a finite number.', { argument: "rotationDeg" });
    if (a.id !== undefined && (typeof a.id !== "string" || !a.id)) throw new CommandError("bad_args", '"id" must be a non-empty string.', { argument: "id" });
    if (typeof a.id === "string" && s.doc.entities.some((e) => e.id === a.id)) throw new CommandError("bad_args", `An entity with id "${a.id}" already exists.`, { id: a.id });
    const symId = symbolRef(s, a.symbol);
    if (placesInsideItself(s.doc, symId)) throw new CommandError("bad_args", "Cannot place a symbol inside its own definition while editing it in place.", { symbol: a.symbol });
    const patch = placeSymbolPatch(s.doc, symId, pointArg(a.at, u(s), "at"), k, rot, null, layer.id, typeof a.id === "string" ? a.id : undefined);
    if (!patch) throw new CommandError("not_found", `No symbol "${String(a.symbol)}".`, { symbol: a.symbol });
    s.commit(patch);
    const inst = patch.ops.find((o): o is Extract<Op, { op: "add" }> => o.op === "add");
    return { created: inst ? [inst.entity.id] : [] };
  },
});

register({
  name: "opening.add",
  summary: "Cut a door or window symbol into a wall, `at` mm along the wall from its first end. Without a symbol it is a plain opening, such as a wide doorway between two rooms.",
  mutates: true,
  args: { type: "object", properties: { wall: { type: "string" }, symbol: { type: "string", description: "A symbol with an opening, e.g. a door or window. Leave it out for a plain opening." }, at: LENGTH, width: { description: "How wide the opening is: mm number or unit text. Default: the symbol's own width." }, scale: { type: "number", exclusiveMinimum: 0, description: "Instead of width: times the symbol's own width." }, swingFlip: { type: "boolean", description: "Swing to the right of the wall line (looking from its first end to its second) instead of the left." }, hingeFlip: { type: "boolean", description: "Hinge at the far end of the opening instead of the end nearest the wall's first end. Default: the end of the wall the opening is nearer to." } }, required: ["wall", "at"], additionalProperties: false },
  run(s, a) {
    const wall = one(s, a.wall, "wall");
    if (wall.kind !== "wall") throw new CommandError("bad_args", `"${wall.id}" is a ${wall.kind}, not a wall.`, { id: wall.id });
    const along = lengthArg(a.at, u(s), "at");
    const len = dist(wall.a, wall.b);
    if (!(len > 1e-9)) throw new CommandError("bad_args", `Wall "${wall.id}" has no length.`, { id: wall.id });
    if (along < 0 || along > len) throw new CommandError("bad_args", `"at" must be between 0 and the wall's length (${len} mm).`, { argument: "at" });
    const t = along / len;
    const p = { x: wall.a.x + (wall.b.x - wall.a.x) * t, y: wall.a.y + (wall.b.y - wall.a.y) * t };
    // Aim the swing side from `swingFlip`: a point just left or right of the wall line.
    const nx = -(wall.b.y - wall.a.y) / len;
    const ny = (wall.b.x - wall.a.x) / len;
    // The side is measured from the middle of the wall's band, which is off the wall line on a left or right justified wall.
    const [o1, o2] = bandOffsets(wall.thickness, wall.justify);
    const midOff = (o1 + o2) / 2;
    const side = a.swingFlip === true ? -1 : 1;
    const click = { x: p.x + nx * (midOff + side * 10), y: p.y + ny * (midOff + side * 10) };
    if (a.width !== undefined && a.scale !== undefined) throw new CommandError("bad_args", 'Give "width" or "scale", not both.', { argument: "width" });
    const wide = a.width === undefined ? undefined : lengthArg(a.width, u(s), "width");
    if (wide !== undefined && !(wide > 0)) throw new CommandError("bad_args", '"width" must be greater than zero.', { argument: "width" });
    if (a.symbol === undefined) {
      if (wide === undefined) throw new CommandError("bad_args", 'A plain opening needs a "width". For a door or window give its "symbol" (symbol.list).', { argument: "width" });
      const free = fitOpening(wall as WallEntity, along, wide);
      if (free === null) throw new CommandError("no_result", `An opening ${Math.round(wide * 10) / 10} mm wide does not fit ${Math.round(along)} mm along the ${Math.round(len)} mm wall "${wall.id}" without overlapping an end or another opening.`, { width: wide, wall: wall.id });
      s.commit({ label: "Opening", ops: [{ op: "replace", before: wall, after: { ...wall, openings: [...(wall.openings ?? []), { id: newId("op"), at: free, width: wide }] } }] });
      return { wall: wall.id, changed: [wall.id] };
    }
    let k = a.scale === undefined ? 1 : Number(a.scale);
    if (!(Number.isFinite(k) && k > 0)) throw new CommandError("bad_args", '"scale" must be a finite number greater than zero.', { argument: "scale" });
    if (a.hingeFlip !== undefined && typeof a.hingeFlip !== "boolean") throw new CommandError("bad_args", '"hingeFlip" must be true or false.', { argument: "hingeFlip" });
    const symId = symbolRef(s, a.symbol);
    const def = s.doc.symbols.find((d) => d.id === symId) ?? BUILTIN_SYMBOLS.find((d) => d.id === symId);
    if (!def) throw new CommandError("not_found", `No symbol "${String(a.symbol)}". Try symbol.list.`, { symbol: a.symbol });
    if (!def.opening) throw new CommandError("no_result", `Symbol "${def.name}" has no wall opening, so it can't be cut into a wall. Use symbol.place for it.`, { symbol: a.symbol });
    if (placesInsideItself(s.doc, symId)) throw new CommandError("bad_args", "Cannot place a symbol inside its own definition while editing it in place.", { symbol: a.symbol });
    if (wide !== undefined) k = wide / def.opening.width;
    const width = def.opening.width * k;
    const patch = placeSymbolPatch(s.doc, symId, click, k, 0, wall as WallEntity, wall.layerId);
    if (!patch) throw new CommandError("no_result", `The ${def.name} opening is ${Math.round(width * 10) / 10} mm wide; it does not fit ${Math.round(along)} mm along the ${Math.round(len)} mm wall "${wall.id}" without overlapping an end or another opening. Move it, make it narrower with width, or use a longer wall.`, { symbol: a.symbol, width, wall: wall.id });
    if (typeof a.hingeFlip === "boolean") {
      for (const op of patch.ops) {
        if (op.op === "replace" && op.after.kind === "wall") {
          // The new opening is the one the replace added, wherever it sits along the wall.
          const known = op.before.kind === "wall" ? new Set((op.before.openings ?? []).map((o) => o.id)) : new Set<string>();
          op.after = { ...op.after, openings: (op.after.openings ?? []).map((o) => (known.has(o.id) ? o : { ...o, hingeFlip: a.hingeFlip as boolean })) };
        }
      }
    }
    s.commit(patch);
    return { wall: wall.id, changed: [wall.id] };
  },
});

