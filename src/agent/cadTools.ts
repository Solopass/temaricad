// Agent tools for drafting edits: copies/arrays, style, offset, fillet, chamfer,
// trim, extend, split, boolean, dimensions, walls, symbols, measure, document.
// Each change is one commit labelled "Agent: <tool>".
import type { DimRef, DimensionEntity, DraftingStandard, Entity, Id, UnitSystem, WallEntity } from "../kernel/types";
import { type Vec2, dist } from "../kernel/vec";
import { type Transform2D, multiply, translation } from "../kernel/transform";
import { rotateAbout, scaleAbout } from "../kernel/edit";
import { type EditResult, type TrimMode, chamfer, extendTo, fillet, offsetEntity, splitAt, trimAt } from "../kernel/booleanOps";
import { booleanPolygons, entityAreaAndPerimeter, entityToRing, type BooleanOp } from "../kernel/regionOps";
import { entityBBox, flattenPrim, primsOf } from "../kernel/prims";
import { handleAt } from "../kernel/handles";
import { copyEntities } from "../state/arrange";
import { type Op, addPatch, editPatch, replacePatch } from "../state/ops";
import { placeSymbolPatch } from "../state/symbols";
import { newId } from "../state/useDocumentStore";
import { useToolStore } from "../state/useToolStore";
import { newStyle } from "../tools/runtime";
import { AGENT_LABEL } from "./toolDefs";
import { type Args, type Handler, DEG, bboxOf, editable, fail, findLayer, guardEditable, idsArg, numArg, onlyKeys, pointArg, round, rp, store } from "./common";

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
  if (layer.locked || !layer.visible) fail(`Layer '${layer.name}' is locked or hidden`);
  return layer;
}

/** Commit a kernel edit result; returns the ids it added. */
function commitEdit(what: string, r: EditResult | null, why: string): { added: Id[]; changed: Id[]; removed: Id[] } {
  if (!r || (!r.add.length && !r.replace.length && !r.remove.length)) return fail(why);
  store().commit(editPatch(store().doc, label(what), r));
  return { added: r.add.map((e) => e.id), changed: r.replace.map((e) => e.id), removed: r.remove };
}

/** Similarity transform: scale, then rotate, then move, about a point. */
function buildTransform(a: Args, about: Vec2): Transform2D | null {
  const dx = numArg(a, "dx");
  const dy = numArg(a, "dy");
  const ang = numArg(a, "angleDeg");
  const k = a.scale === undefined ? 1 : numArg(a, "scale", { pos: true });
  if (!dx && !dy && !ang && k === 1) return null;
  let T: Transform2D = scaleAbout(about, k);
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

const FILLABLE = new Set(["rect", "circle", "ellipse", "polygon", "wall"]);
const SYMBOL_ALIASES: Record<string, string> = {
  "door-single": "builtin:door-single",
  door: "builtin:door-single",
  "door-double": "builtin:door-double",
  window: "builtin:window",
  north: "builtin:north",
  section: "builtin:section",
};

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

export const CAD_HANDLERS: Record<string, Handler> = {
  copy_entities(a) {
    onlyKeys(a, ["ids", "dx", "dy", "angleDeg", "scale", "about", "count"], "copy_entities");
    const { doc } = store();
    guardEditable(doc);
    const src = editable(doc, idsArg(a));
    if (!src.length) fail("'ids' is empty");
    const count = Math.floor(numArg(a, "count", { def: 1 }));
    if (count < 1 || count > 200) fail("'count' must be 1 to 200");
    if (src.length * count > 5000) fail("That would make more than 5000 objects");
    const T = buildTransform(a, pointArg(a, "about", false) ?? centreOf(src));
    if (!T) fail("Give dx/dy, angleDeg or scale for the copy (a copy in place is never useful)");
    const all: Entity[] = [];
    let Tk = T!;
    for (let k = 1; k <= count; k++) {
      all.push(...copyEntities(src, Tk));
      Tk = multiply(T!, Tk);
    }
    store().commit(addPatch(doc, label(count > 1 ? "array" : "copy"), all));
    return { added: all.map((e) => e.id) };
  },

  set_style(a) {
    onlyKeys(a, ["ids", "penWeight", "color", "dash", "fill"], "set_style");
    const { doc } = store();
    guardEditable(doc);
    const ents = editable(doc, idsArg(a));
    if (!ents.length) fail("'ids' is empty");
    const pen = a.penWeight === undefined ? undefined : numArg(a, "penWeight", { min: 0.13 });
    if (pen !== undefined && pen > 2) fail("'penWeight' must be 0.13 to 2");
    if (a.color !== undefined && (typeof a.color !== "string" || (a.color && !/^#[0-9a-fA-F]{6}$/.test(a.color)))) fail("'color' must be #rrggbb or empty");
    const DASHES = ["solid", "dashed", "dotted", "dashdot", "center", "hidden"];
    if (a.dash !== undefined && !DASHES.includes(a.dash as string)) fail(`'dash' must be one of ${DASHES.join(", ")}`);
    if (a.fill !== undefined && typeof a.fill !== "string") fail("'fill' must be a pattern name or none");
    if (pen === undefined && a.color === undefined && a.dash === undefined && a.fill === undefined) fail("Nothing to change");
    const skipped: Id[] = [];
    const pairs: [Entity, Entity][] = ents.map((e) => {
      const st = { ...(e.style ?? {}) };
      if (pen !== undefined) st.penWeight = pen;
      if (a.color !== undefined) {
        if (a.color) st.color = a.color as string;
        else delete st.color;
      }
      if (a.dash !== undefined) {
        if (a.dash === "solid") delete st.dash;
        else st.dash = a.dash as string;
      }
      if (a.fill !== undefined) {
        const closed = FILLABLE.has(e.kind) || (e.kind === "polyline" && e.closed);
        if (!closed) skipped.push(e.id);
        else if (a.fill === "none") delete st.fill;
        else st.fill = a.fill as string;
      }
      return [e, { ...e, style: st } as Entity];
    });
    store().commit(replacePatch(label("style"), pairs));
    return { changed: ents.length, ...(skipped.length ? { fillSkippedOpenShapes: skipped } : {}) };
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
    const cutters = a.cutters === undefined ? doc.entities.filter((x) => x.id !== e.id && !x.bufferOf) : idsArg({ ids: a.cutters }).map((i) => index.get(i) ?? fail(`No entity with id ${i}`));
    const r = trimAt(e, pointArg(a, "pick")!, cutters, newId, index.ctx);
    return commitEdit("trim", r, "Nothing to trim there: the pick must be on a piece between two crossings (or an end)");
  },

  extend(a) {
    onlyKeys(a, ["id", "pick", "boundaries"], "extend");
    const { doc, index } = store();
    guardEditable(doc);
    const e = oneId(a, "id");
    const bounds = a.boundaries === undefined ? doc.entities.filter((x) => x.id !== e.id && !x.bufferOf) : idsArg({ ids: a.boundaries }).map((i) => index.get(i) ?? fail(`No entity with id ${i}`));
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
    const { doc, index } = store();
    guardEditable(doc);
    const op = a.op as BooleanOp;
    if (!["union", "subtract", "intersect"].includes(op)) fail("'op' must be union, subtract or intersect");
    const src = editable(doc, idsArg(a));
    if (src.length < 2) fail("Give at least two closed shapes");
    const rings = src.map((e) => {
      // Fine flattening (0.01 mm): small holes and fillets keep their shape.
      const r = entityToRing(e, index.ctx, 0.01);
      if (!r) fail(`${e.id} (${e.kind}) is not a closed shape`);
      return [r!];
    });
    let acc = rings[0];
    for (let i = 1; i < rings.length && acc.length; i++) acc = booleanPolygons(acc, rings[i], op);
    if (!acc.length)
      fail(
        op === "subtract"
          ? "The subtract came out empty. If the cut shape lies fully inside the first one, boolean can't make a hole yet: just leave the inner shape drawn (a circle inside a plate reads as a hole)."
          : `The ${op} is empty (the shapes don't overlap?)`,
      );
    const ops: Op[] = [];
    const ordered = doc.entities.map((e, i) => ({ e, i })).filter(({ e }) => src.some((x) => x.id === e.id)).sort((x, y) => y.i - x.i);
    for (const { e, i } of ordered) ops.push({ op: "remove", entity: e, index: i });
    const base = doc.entities.length - ordered.length;
    const added: Id[] = [];
    acc.forEach((points, k) => {
      const nid = newId();
      added.push(nid);
      ops.push({ op: "add", index: base + k, entity: { id: nid, layerId: src[0].layerId, kind: "polyline", points, closed: true, ...(src[0].style ? { style: src[0].style } : {}) } });
    });
    store().commit({ label: label(op), ops });
    return { added, removed: src.map((e) => e.id) };
  },

  add_dimension(a) {
    onlyKeys(a, ["type", "p1", "p2", "offset", "id", "textAt", "id1", "id2", "at"], "add_dimension");
    const { doc } = store();
    guardEditable(doc);
    const layer = activeLayerOk();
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
    const e = { ...dim, id: newId(), layerId: layer.id } as Entity;
    store().commit(addPatch(doc, label(`${t} dimension`), [e]));
    return { added: [e.id], associative: (e as DimensionEntity).refs.filter(Boolean).length };
  },

  add_wall(a) {
    onlyKeys(a, ["a", "b", "thickness", "justify"], "add_wall");
    const { doc } = store();
    guardEditable(doc);
    const layer = activeLayerOk();
    const s = useToolStore.getState().settings;
    const pa = pointArg(a, "a")!;
    const pb = pointArg(a, "b")!;
    if (dist(pa, pb) < 1e-6) fail("a and b are the same point");
    const justify = (a.justify ?? s.wallJustify ?? "center") as WallEntity["justify"];
    if (!["center", "left", "right"].includes(justify)) fail("'justify' must be center, left or right");
    const w: Entity = { id: newId(), layerId: layer.id, kind: "wall", a: pa, b: pb, thickness: a.thickness === undefined ? s.wallThickness : numArg(a, "thickness", { pos: true }), justify, style: newStyle(s, "wall") };
    store().commit(addPatch(doc, label("wall"), [w]));
    return { added: [w.id], thickness: round((w as WallEntity).thickness) };
  },

  insert_symbol(a) {
    onlyKeys(a, ["symbol", "position", "rotationDeg", "scale", "wallId"], "insert_symbol");
    const { doc } = store();
    guardEditable(doc);
    const layer = activeLayerOk();
    if (typeof a.symbol !== "string" || !a.symbol) fail("'symbol' must be a symbol name or id");
    const symId = SYMBOL_ALIASES[a.symbol as string] ?? (a.symbol as string);
    let wall: WallEntity | null = null;
    if (a.wallId !== undefined) {
      const w = oneId(a, "wallId");
      if (w.kind !== "wall") fail("'wallId' must be a wall");
      wall = w as WallEntity;
    }
    const before = new Set(doc.entities.map((e) => e.id));
    const p = placeSymbolPatch(doc, symId, pointArg(a, "position")!, a.scale === undefined ? 1 : numArg(a, "scale", { pos: true }), numArg(a, "rotationDeg"), wall, layer.id);
    if (!p) return fail(wall ? "That opening doesn't fit in the wall there" : `No symbol '${a.symbol}' (built in: door-single, door-double, window, north, section)`);
    store().commit({ ...p, label: label(`place ${a.symbol}`) });
    const added = store().doc.entities.filter((e) => !before.has(e.id)).map((e) => e.id);
    return wall ? { openingIn: wall.id } : { added };
  },

  measure(a) {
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
    return { items, ...(box ? { bbox: { min: rp({ x: box.minX, y: box.minY }), max: rp({ x: box.maxX, y: box.maxY }), width: round(box.maxX - box.minX), height: round(box.maxY - box.minY) } } : {}) };
  },

  set_document(a) {
    onlyKeys(a, ["units", "standard"], "set_document");
    const { doc } = store();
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
    if (!Object.keys(after).length) fail("Give units or standard");
    store().commit({ label: label("document settings"), ops: [{ op: "docProps", before, after }] });
    return { units: store().doc.units, standard: store().doc.standard };
  },
};
