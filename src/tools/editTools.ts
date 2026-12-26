// Walls, dimensions and the editing tools (trim, extend, split, offset,
// fillet, chamfer), defined the same declarative way as the drawing tools.
import type { BBox, CadDocument, DimRef, DimensionType, Entity, Id, TextEntity, WallEntity } from "../kernel/types";
import { bandOffsets, entityBBox, primsOf, closestOnPrim } from "../kernel/prims";
import { translateEntity } from "../kernel/edit";
import { chamfer, extendTo, fillet, offsetEntity, splitAt, trimAt, trimPiece, type EditResult } from "../kernel/booleanOps";
import { handleAt, withWrap } from "../kernel/handles";
import { breakForCrossing, extendToBar, fitOpening, wallParam } from "../kernel/wallSolver";
import { findEnclosedRegionWithHoles, ringArea, ringPerimeter } from "../kernel/regionOps";
import { formatAngle, formatArea, formatLength } from "../kernel/units";
import { lengthenArc, lengthenLine, lengthenPolyline, lengthenSpline, nearestArcEnd, nearestLineEnd, nearestPolylineEnd, nearestSplineEnd, type LengthenMode } from "../kernel/lengthen";
import { type Vec2, add, angleOf, dist, normalize, perp, scale, sub } from "../kernel/vec";
import { type Patch, addPatch, editPatch, replacePatch } from "../state/ops";
import { boxOf, copyPatch, mirrorPatch, movePatch, stretchPatch } from "../state/modify";
import { applyMatch } from "../state/match";
import { findSymbol, placeSymbolPatch, placesInsideItself } from "../state/symbols";
import { newId, useDocumentStore } from "../state/useDocumentStore";
import { canEditLayer, canSelect } from "../state/selection";
import { postNotice } from "../state/notices";
import type { BuildCtx, MethodDef, Shape, ToolDef } from "./defs";
import { boxOf as boxOfThese } from "../state/sheetIndex";
import { showMessage } from "../state/dialogs";
import { type NotePlace, placeOf, shapeAt, startNote } from "../state/aiNotes";
import { type MarkPlace, cloudOn, isMarked, latestRevision, markRevision, openRevisions, outlineAround } from "../state/revisions";
import { draw, lookTo, placeMark, placeTitle, sideOf } from "../state/viewMarkCommands";
import { viewOf } from "../state/solidViews";
import { partAt, viewDimNear, viewDimShape } from "../state/viewNotes";

/** Strip id/layer so an entity can be shown as a preview shape. */
export function shapeOf(e: Entity): Shape {
  const { id: _id, layerId: _layer, ...rest } = e;
  return rest as Shape;
}

const resultShapes = (r: EditResult | null): Shape[] => (r ? [...r.replace, ...r.add].map(shapeOf) : []);

/** Hidden and frozen layers never trim, extend or bound anything. */
function usableLayer(layers: Map<string, { visible: boolean; frozen?: boolean }>, e: Entity, ctx?: BuildCtx): boolean {
  const l = layers.get(e.layerId);
  return l?.visible !== false && !l?.frozen && !ctx?.layerHidden?.(e.layerId);
}

/** Refuse (with a notice) to create objects on a locked or frozen active layer. */
function activeLayerEditable(ctx: BuildCtx): boolean {
  const doc = ctx.doc();
  if (canEditLayer(doc, doc.activeLayerId)) return true;
  postNotice("The active layer is locked or frozen. Unlock it to add objects.", "error");
  return false;
}

/** Ids of symbol instances hidden while their contents are being edited. */
export function activeEditingInstances(doc: CadDocument): Set<Id> {
  return new Set(doc.entities.flatMap((e) => (e.bufferInst ? [e.bufferInst] : [])));
}

/** Entities near `target` that could cut or bound it. */
function neighbours(target: Entity, ctx: BuildCtx): Entity[] {
  const index = ctx.index();
  const box = entityBBox(target, index.ctx);
  if (!box) return [];
  const layers = new Map(ctx.doc().layers.map((l) => [l.id, l]));
  const editing = activeEditingInstances(ctx.doc());
  return index.spatial
    .search(box)
    .map((id) => index.get(id)!)
    .filter((e) => e && e.id !== target.id && e.kind !== "dimension" && !editing.has(e.id) && usableLayer(layers, e, ctx));
}

/** Every visible entity (extend may reach far). */
function allVisible(ctx: BuildCtx): Entity[] {
  const layers = new Map(ctx.doc().layers.map((l) => [l.id, l]));
  const editing = activeEditingInstances(ctx.doc());
  return ctx.doc().entities.filter((e) => e.kind !== "dimension" && !editing.has(e.id) && usableLayer(layers, e, ctx));
}

/** What closes a room or hatch region: like allVisible, minus text and guides (matches roomArea). */
function boundaryEntities(ctx: BuildCtx): Entity[] {
  const layers = new Map(ctx.doc().layers.map((l) => [l.id, l]));
  const editing = activeEditingInstances(ctx.doc());
  return ctx.doc().entities.filter((e) => e.kind !== "dimension" && e.kind !== "text" && e.kind !== "guide" && e.revision === undefined && !e.bufferOf && !editing.has(e.id) && usableLayer(layers, e, ctx));
}

// A loop, not Math.min(...): a dense entity can have more prims than the call-stack argument limit.
const distanceTo = (e: Entity, p: Vec2, ctx: BuildCtx) => {
  let best = Infinity;
  for (const q of primsOf(e, ctx.index().ctx)) best = Math.min(best, closestOnPrim(q, p).distance);
  return best;
};

// ---------------------------------------------------------------- walls

const wallShape = (a: Vec2, b: Vec2, ctx: BuildCtx): Shape => ({ kind: "wall", a, b, thickness: ctx.settings.wallThickness, justify: ctx.settings.wallJustify });

const WALL: ToolDef = {
  id: "wall",
  label: "Wall",
  key: "w",
  methods: [
    { id: "twoPoint", label: "Single", points: 2, prompts: ["Wall start", "Wall end"], build: ([a, b], ctx) => (dist(a, b) > 0 ? wallShape(a, b, ctx) : null) },
    {
      id: "continuous",
      label: "Continuous",
      points: "many",
      min: 2,
      closable: true,
      prompts: ["First corner", "Next corner (Enter or double-click to finish, C to close)"],
      build: (pts, ctx) => {
        const out: Shape[] = [];
        for (let i = 0; i + 1 < pts.length; i++) if (dist(pts[i], pts[i + 1]) > 0) out.push(wallShape(pts[i], pts[i + 1], ctx));
        return out.length ? out : null;
      },
    },
    {
      id: "opening",
      label: "Opening",
      points: 1,
      prompts: ["Click a wall where the opening is centred (width in Methods bar)"],
      preview: ([p], ctx) => {
        const w = ctx.entityAt(p);
        if (w?.kind !== "wall") return {};
        const at = openingAt(w, p, ctx.settings.openingWidth);
        if (at === null) return {};
        const d = normalize(sub(w.b, w.a));
        const n = perp(d);
        const [o1, o2] = bandOffsets(w.thickness, w.justify);
        const midOff = (o1 + o2) / 2;
        const halfSpan = w.thickness * 0.75;
        const jamb = (u: number): Shape => {
          const c = add(add(w.a, scale(n, midOff)), scale(d, u));
          return { kind: "line", a: add(c, scale(n, -halfSpan)), b: add(c, scale(n, halfSpan)) };
        };
        return { highlight: [jamb(at - ctx.settings.openingWidth / 2), jamb(at + ctx.settings.openingWidth / 2)] };
      },
      edit: ([p], ctx) => {
        const w = ctx.entityAt(p);
        if (w?.kind !== "wall") return null;
        const width = ctx.settings.openingWidth;
        const at = openingAt(w, p, width);
        if (at === null) return null;
        const after: WallEntity = { ...w, openings: [...(w.openings ?? []), { id: ctx.newId(), at, width }] };
        return replacePatch("Add Opening", [[w, after]]);
      },
    },
  ],
};

/** Opening centre along the wall, kept fully inside it; null if it does not fit. */
function openingAt(w: WallEntity, p: Vec2, width: number): number | null {
  return fitOpening(w, wallParam(w, p), width);
}

// ---------------------------------------------------------------- dimensions

function refFor(p: Vec2, ids: Id[] | undefined, ctx: BuildCtx): DimRef | null {
  for (const id of ids ?? []) {
    const e = ctx.index().get(id);
    if (!e || e.kind === "dimension") continue;
    const name = handleAt(e, p, 1e-6);
    if (name) return { entityId: id, handle: name };
  }
  return null;
}

/** Horizontal or vertical, from where the dimension line is placed relative to the span. */
function autoHV(p1: Vec2, p2: Vec2, lp: Vec2): "horizontal" | "vertical" {
  const lo = { x: Math.min(p1.x, p2.x), y: Math.min(p1.y, p2.y) };
  const hi = { x: Math.max(p1.x, p2.x), y: Math.max(p1.y, p2.y) };
  const outY = lp.y > hi.y || lp.y < lo.y;
  const outX = lp.x > hi.x || lp.x < lo.x;
  if (outY && !outX) return "horizontal";
  if (outX && !outY) return "vertical";
  return Math.abs(p2.x - p1.x) >= Math.abs(p2.y - p1.y) ? "horizontal" : "vertical";
}

function linear(type: DimensionType, p1: Vec2, p2: Vec2, lp: Vec2, refs: (DimRef | null)[], groupId?: Id): Shape {
  return { kind: "dimension", dimType: type, points: [p1, p2], refs, linePoint: lp, ...(groupId ? { groupId } : {}) };
}

const linearMethod = (type: "horizontal" | "vertical" | "aligned", label: string): MethodDef => ({
  id: type,
  label,
  points: 3,
  prompts: ["First point", "Second point", "Place the dimension line"],
  build: (pts, ctx) => {
    if (pts.length < 3) return pts.length === 2 && dist(pts[0], pts[1]) > 0 ? { kind: "line", a: pts[0], b: pts[1] } : null;
    const [p1, p2, lp] = pts;
    if (dist(p1, p2) === 0) return null;
    return linear(type, p1, p2, lp, [refFor(p1, ctx.pickIds[0], ctx), refFor(p2, ctx.pickIds[1], ctx)]);
  },
});

/** Layer scale of the active layer (model mm per paper mm). */
const activeScale = (ctx: BuildCtx) => {
  const doc = ctx.doc();
  return doc.layers.find((l) => l.id === doc.activeLayerId)?.scale ?? 1;
};

const seriesMethod = (kind: "chain" | "baseline", label: string): MethodDef => ({
  id: kind,
  label,
  points: "many",
  min: 3,
  prompts: ["First point", "Second point", "Place the dimension line", `Next point (Enter or double-click to finish)`],
  build: (pts, ctx) => {
    if (pts.length < 3) return pts.length === 2 && dist(pts[0], pts[1]) > 0 ? { kind: "line", a: pts[0], b: pts[1] } : null;
    const [p1, p2, lp] = pts;
    if (dist(p1, p2) === 0) return null;
    const type = autoHV(p1, p2, lp);
    const group = ctx.newId();
    const out: Shape[] = [linear(type, p1, p2, lp, [refFor(p1, ctx.pickIds[0], ctx), refFor(p2, ctx.pickIds[1], ctx)], group)];
    const rest = pts.slice(3);
    // Baseline dimensions stack outward from the first one.
    const step = 10 * activeScale(ctx);
    const away = type === "horizontal" ? Math.sign(lp.y - p1.y) || 1 : Math.sign(lp.x - p1.x) || 1;
    rest.forEach((p, k) => {
      const i = k + 3;
      if (kind === "chain") {
        const prev = i === 3 ? p2 : pts[i - 1];
        const prevIds = i === 3 ? ctx.pickIds[1] : ctx.pickIds[i - 1];
        out.push(linear(type, prev, p, lp, [refFor(prev, prevIds, ctx), refFor(p, ctx.pickIds[i], ctx)], group));
      } else {
        const off = step * (k + 1) * away;
        const l = type === "horizontal" ? { x: lp.x, y: lp.y + off } : { x: lp.x + off, y: lp.y };
        out.push(linear(type, p1, p, l, [refFor(p1, ctx.pickIds[0], ctx), refFor(p, ctx.pickIds[i], ctx)], group));
      }
    });
    return out;
  },
});

const DIMENSION: ToolDef = {
  id: "dimension",
  label: "Dimension",
  key: "m",
  methods: [
    linearMethod("horizontal", "Horizontal"),
    linearMethod("vertical", "Vertical"),
    linearMethod("aligned", "Aligned"),
    seriesMethod("chain", "Chain"),
    seriesMethod("baseline", "Baseline"),
    {
      id: "angular",
      label: "Angular",
      points: 3,
      rawPicks: [0, 1],
      prompts: ["Pick the first line", "Pick the second line", "Place the arc"],
      build: (pts, ctx) => {
        if (pts.length < 3) return null;
        const l1 = ctx.entityAt(pts[0]);
        const l2 = ctx.entityAt(pts[1]);
        if (l1?.kind !== "line" || l2?.kind !== "line" || l1.id === l2.id) return null;
        return {
          kind: "dimension",
          dimType: "angular",
          points: [l1.a, l1.b, l2.a, l2.b],
          refs: [
            { entityId: l1.id, handle: "a" },
            { entityId: l1.id, handle: "b" },
            { entityId: l2.id, handle: "a" },
            { entityId: l2.id, handle: "b" },
          ],
          linePoint: pts[2],
        };
      },
    },
    ...(["radius", "diameter"] as const).map(
      (t): MethodDef => ({
        id: t,
        label: t === "radius" ? "Radius" : "Diameter",
        points: 2,
        rawPicks: [0],
        prompts: ["Pick a circle or arc", "Place the text"],
        build: (pts, ctx) => (pts.length < 2 ? null : radial(t, ctx.entityAt(pts[0]), pts[1])),
      }),
    ),
    {
      id: "centerMark",
      label: "Center Mark",
      points: 1,
      rawPicks: [0],
      prompts: ["Pick a circle or arc"],
      build: ([p], ctx) => {
        const c = ctx.entityAt(p);
        if (c?.kind !== "circle" && c?.kind !== "arc") return null;
        return { kind: "dimension", dimType: "centerMark", points: [c.center], refs: [{ entityId: c.id, handle: "center" }], linePoint: c.center };
      },
    },
    {
      id: "solid",
      label: "3D View",
      points: 2,
      rawPicks: [0],
      prompts: ["Pick a named part of a 3D view, such as a wall layer", "Place the dimension: beside, above or below the view, or along its depth"],
      build: ([p, to], ctx) => {
        if (!p || !to) return null;
        const doc = ctx.doc();
        const on = partAt(doc, p);
        const view = on && viewOf(doc, doc.entities.find((e) => e.groups?.at(-1) === on.view));
        if (!view || view === "changed") return null;
        const solid = viewDimNear(view.recipe, view.placement, on.view, on.part, to);
        const shape = solid && viewDimShape(view.recipe, view.placement, solid);
        return shape ? { kind: "dimension", dimType: "aligned", ...shape } : null;
      },
    },
  ],
};

function radial(t: "radius" | "diameter", c: Entity | null, lp: Vec2): Shape | null {
  if (c?.kind !== "circle" && c?.kind !== "arc") return null;
  // A point on the curve that the dimension stays attached to.
  const handle = c.kind === "circle" ? "quad:0" : "mid";
  const pt = c.kind === "circle" ? add(c.center, { x: c.r, y: 0 }) : arcMid(c);
  return {
    kind: "dimension",
    dimType: t,
    points: [c.center, pt],
    refs: [
      { entityId: c.id, handle: "center" },
      { entityId: c.id, handle },
    ],
    linePoint: lp,
  };
}

function arcMid(a: Extract<Entity, { kind: "arc" }>): Vec2 {
  let sweep = (((a.end - a.start) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  if (sweep === 0) sweep = 2 * Math.PI;
  const m = a.start + sweep / 2;
  return add(a.center, { x: a.r * Math.cos(m), y: a.r * Math.sin(m) });
}

// ---------------------------------------------------------------- editing

const one = (id: "trim" | "extend" | "split", label: string, key: string, method: MethodDef): ToolDef => ({ id, label, key, methods: [method] });

const TRIM = one("trim", "Trim", "t", {
  id: "trim",
  label: "Click to Trim",
  points: 1,
  rawPicks: [0],
  prompts: ["Click the piece to remove (it is cut where other objects cross it)"],
  preview: ([p], ctx) => {
    const t = ctx.entityAt(p);
    const piece = t && trimPiece(t, p, neighbours(t, ctx), ctx.index().ctx);
    return { highlight: piece ? [shapeOf(piece)] : [] };
  },
  edit: ([p], ctx) => {
    const t = ctx.entityAt(p);
    const r = t && trimAt(t, p, neighbours(t, ctx), ctx.newId, ctx.index().ctx);
    return r ? editPatch(ctx.doc(), "Trim", r) : null;
  },
});

const EXTEND = one("extend", "Extend", "x", {
  id: "extend",
  label: "Extend to Boundary",
  points: 1,
  rawPicks: [0],
  prompts: ["Click near the end to extend to the next object"],
  preview: ([p], ctx) => {
    const t = ctx.entityAt(p);
    return { highlight: resultShapes(t && extendTo(t, p, allVisible(ctx), ctx.index().ctx)) };
  },
  edit: ([p], ctx) => {
    const t = ctx.entityAt(p);
    const r = t && extendTo(t, p, allVisible(ctx), ctx.index().ctx);
    return r ? editPatch(ctx.doc(), "Extend", r) : null;
  },
});

const SPLIT = one("split", "Split", "k", {
  id: "split",
  label: "Split at Point",
  points: 1,
  prompts: ["Click the point to split at (snaps apply)"],
  preview: ([p], ctx) => {
    const t = ctx.entityAt(p);
    return { highlight: t ? [shapeOf(t)] : [] };
  },
  edit: ([p], ctx) => {
    const t = ctx.entityAt(p);
    const r = t && splitAt(t, p, ctx.newId);
    return r ? editPatch(ctx.doc(), "Split", r) : null;
  },
});

const OFFSET: ToolDef = {
  id: "offset",
  label: "Offset",
  key: "o",
  methods: [
    {
      id: "offset",
      label: "Parallel Offset",
      points: 2,
      rawPicks: [0],
      prompts: ["Pick the object to offset", "Click the side (distance in Methods bar; 0 = through this point)"],
      preview: ([p0, p1], ctx) => {
        if (!p1) return {};
        const e = ctx.entityAt(p0);
        if (!e) return {};
        const d = ctx.settings.offsetDistance > 0 ? ctx.settings.offsetDistance : distanceTo(e, p1, ctx);
        return { shapes: resultShapes(offsetEntity(e, d, p1, ctx.newId)) };
      },
      edit: ([p0, p1], ctx) => {
        const e = ctx.entityAt(p0);
        if (!e) return null;
        const d = ctx.settings.offsetDistance > 0 ? ctx.settings.offsetDistance : distanceTo(e, p1, ctx);
        const r = offsetEntity(e, d, p1, ctx.newId);
        return r ? editPatch(ctx.doc(), "Offset", r) : null;
      },
    },
  ],
};

const FILLET: ToolDef = {
  id: "fillet",
  label: "Fillet",
  key: "i",
  methods: [
    {
      id: "fillet",
      label: "Fillet",
      points: 2,
      rawPicks: [0, 1],
      prompts: ["Pick the first line or arc (on the side to keep)", "Pick the second (radius and trim in Methods bar)"],
      preview: ([p0, p1], ctx) => {
        if (!p1) return {};
        const a = ctx.entityAt(p0);
        const b = ctx.entityAt(p1);
        return { shapes: a && b ? resultShapes(fillet(a, p0, b, p1, ctx.settings.filletRadius, ctx.settings.trimMode, ctx.newId)) : [] };
      },
      edit: ([p0, p1], ctx) => {
        const a = ctx.entityAt(p0);
        const b = ctx.entityAt(p1);
        const r = a && b && fillet(a, p0, b, p1, ctx.settings.filletRadius, ctx.settings.trimMode, ctx.newId);
        return r ? editPatch(ctx.doc(), "Fillet", r) : null;
      },
    },
  ],
};

const chamferSpec = (ctx: BuildCtx) =>
  ctx.settings.chamferByAngle ? { d1: ctx.settings.chamferD1, angle: (ctx.settings.chamferAngle * Math.PI) / 180 } : { d1: ctx.settings.chamferD1, d2: ctx.settings.chamferD2 };

const CHAMFER: ToolDef = {
  id: "chamfer",
  label: "Chamfer",
  key: "h",
  methods: [
    {
      id: "chamfer",
      label: "Chamfer",
      points: 2,
      rawPicks: [0, 1],
      prompts: ["Pick the first line (on the side to keep)", "Pick the second line"],
      preview: ([p0, p1], ctx) => {
        if (!p1) return {};
        const a = ctx.entityAt(p0);
        const b = ctx.entityAt(p1);
        return { shapes: a && b ? resultShapes(chamfer(a, p0, b, p1, chamferSpec(ctx), ctx.settings.trimMode, ctx.newId)) : [] };
      },
      edit: ([p0, p1], ctx) => {
        const a = ctx.entityAt(p0);
        const b = ctx.entityAt(p1);
        const r = a && b && chamfer(a, p0, b, p1, chamferSpec(ctx), ctx.settings.trimMode, ctx.newId);
        return r ? editPatch(ctx.doc(), "Chamfer", r) : null;
      },
    },
  ],
};

const SYMBOL: ToolDef = {
  id: "symbol",
  label: "Symbol",
  key: "y",
  methods: [
    {
      id: "place",
      label: "Place Symbol",
      points: 1,
      prompts: ["Click to place the symbol (doors and windows: click a wall; the click side sets the swing)"],
      preview: ([p], ctx) => {
        const s = ctx.settings;
        const def = findSymbol(ctx.doc(), s.symbolId);
        if (!def) return {};
        const hit = ctx.entityAt(p);
        if (def.opening && hit?.kind === "wall") {
          const patch = placeSymbolPatch(ctx.doc(), s.symbolId, p, s.symbolScale, s.symbolRotation, hit, "");
          const after = patch?.ops.find((o) => o.op === "replace");
          // Show the wall with its new opening (drawn as a plain band plus the symbol frame jambs).
          return after && after.op === "replace" ? { highlight: [shapeOf(after.after)] } : {};
        }
        return { shapes: [{ kind: "symbol", symbolId: def.id, position: p, rotation: (s.symbolRotation * Math.PI) / 180, scaleX: s.symbolScale, scaleY: s.symbolScale }] };
      },
      edit: ([p], ctx) => {
        const s = ctx.settings;
        const def = findSymbol(ctx.doc(), s.symbolId);
        if (!def) return null;
        const hit = ctx.entityAt(p);
        const wall = def.opening && hit?.kind === "wall" ? hit : null;
        // An opening edits the (unlocked) wall's layer, not the active one.
        if (!wall && !activeLayerEditable(ctx)) return null;
        if (placesInsideItself(ctx.doc(), s.symbolId)) {
          postNotice(`${def.name} is being edited: it cannot be placed inside itself.`, "error");
          return null;
        }
        return placeSymbolPatch(ctx.doc(), s.symbolId, p, s.symbolScale, s.symbolRotation, wall, ctx.doc().activeLayerId);
      },
    },
  ],
};

const commitText = (ctx: BuildCtx, p: Patch) => (ctx.commitText ?? useDocumentStore.getState().commit)(p);

const TEXT: ToolDef = {
  id: "text",
  label: "Text",
  key: "q",
  methods: [
    {
      id: "place",
      label: "Click to Type",
      points: 1,
      prompts: ["Click where the text starts (height, alignment and angle in the Methods bar)"],
      preview: ([p], ctx) => ({
        shapes: [{ kind: "text", position: p, text: "Text", height: ctx.settings.textHeight, rotation: (ctx.settings.textRotation * Math.PI) / 180, align: ctx.settings.textAlign }],
      }),
      edit: ([p], ctx) => {
        const s = ctx.settings;
        if (!activeLayerEditable(ctx)) return null;
        const makePatch = (text: string) => {
          const doc = ctx.doc();
          const e: Entity = {
            id: ctx.newId(),
            layerId: doc.activeLayerId,
            kind: "text",
            position: p,
            text,
            height: s.textHeight,
            rotation: (s.textRotation * Math.PI) / 180,
            align: s.textAlign,
            ...(s.color ? { style: { color: s.color } } : {}),
          };
          return { label: "New Text", ops: [{ op: "add" as const, entity: e, index: doc.entities.length }] };
        };
        if (ctx.openText) {
          const seq = useDocumentStore.getState().loadSeq;
          ctx.openText(p, "", (text) => {
            if (useDocumentStore.getState().loadSeq !== seq) return;
            if (activeLayerEditable(ctx)) commitText(ctx, makePatch(text));
          });
          return null;
        }
        const text = ctx.ask("Text", "");
        return text ? makePatch(text) : null;
      },
    },
    {
      id: "note",
      label: "Paragraph",
      points: 2,
      prompts: ["Click one corner of the space for the words", "Click the other corner. Long lines break at this width by themselves"],
      preview: (pts) => (pts.length < 2 ? {} : { shapes: [{ kind: "polygon", points: [pts[0], { x: pts[1].x, y: pts[0].y }, pts[1], { x: pts[0].x, y: pts[1].y }] }] }),
      edit: ([a, b], ctx) => {
        const s = ctx.settings;
        if (!activeLayerEditable(ctx) || a.x === b.x) return null;
        const [left, right, top] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.max(a.y, b.y)];
        const scaleOf = (d: CadDocument) => d.layers.find((l) => l.id === d.activeLayerId)?.scale || 1;
        const baseline = (k: number) => top - 0.72 * s.textHeight * k;
        const makePatch = (text: string) => {
          const doc = ctx.doc();
          const k = scaleOf(doc);
          const at = { x: s.textAlign === "left" ? left : s.textAlign === "right" ? right : (left + right) / 2, y: baseline(k) };
          const words: TextEntity = { id: ctx.newId(), layerId: doc.activeLayerId, kind: "text", position: at, text, height: s.textHeight, rotation: 0, align: s.textAlign, ...(s.color ? { style: { color: s.color } } : {}) };
          return addPatch(doc, "New Paragraph", [withWrap(words, (right - left) / k)]);
        };
        if (ctx.openText) {
          const seq = useDocumentStore.getState().loadSeq;
          ctx.openText({ x: left, y: baseline(scaleOf(ctx.doc())) }, "", (text) => {
            if (useDocumentStore.getState().loadSeq !== seq) return;
            if (activeLayerEditable(ctx)) commitText(ctx, makePatch(text));
          }, { width: right - left });
          return null;
        }
        const text = ctx.ask("Text", "");
        return text ? makePatch(text) : null;
      },
    },
    {
      id: "room",
      label: "Room Tag",
      points: 1,
      prompts: ["Click inside a closed room, then type its name. The area updates when the walls move."],
      preview: ([p], ctx) => {
        const rings = findEnclosedRegionWithHoles(p, boundaryEntities(ctx), ctx.index().ctx);
        return rings ? { highlight: rings.map((points) => ({ kind: "polyline" as const, points, closed: true })) } : {};
      },
      edit: ([p], ctx) => {
        const s = ctx.settings;
        if (!activeLayerEditable(ctx)) return null;
        if (!findEnclosedRegionWithHoles(p, boundaryEntities(ctx), ctx.index().ctx)) {
          showMessage("That point is not inside a closed room. Close the gaps in the walls first.");
          return null;
        }
        const makePatch = (name: string) => {
          const doc = ctx.doc();
          const e: Entity = {
            id: ctx.newId(),
            layerId: doc.activeLayerId,
            kind: "text",
            position: p,
            text: name,
            height: s.textHeight,
            rotation: 0,
            align: "center",
            room: { name, seed: p, showArea: true },
            ...(s.color ? { style: { color: s.color } } : {}),
          };
          return { label: "Room Tag", ops: [{ op: "add" as const, entity: e, index: doc.entities.length }] };
        };
        if (ctx.openText) {
          const seq = useDocumentStore.getState().loadSeq;
          ctx.openText(p, "", (name) => {
            if (useDocumentStore.getState().loadSeq !== seq) return;
            if (name.trim() && activeLayerEditable(ctx)) useDocumentStore.getState().commit(makePatch(name.trim()));
          });
          return null;
        }
        const name = ctx.ask("Room name", "");
        return name?.trim() ? makePatch(name.trim()) : null;
      },
    },
    {
      id: "leader",
      label: "Leader Callout",
      points: "many",
      min: 2,
      prompts: ["Click what the arrow points at", "Click where the text goes, or a corner of the line first (Enter or right-click to finish)"],
      preview: (pts) => (pts.length >= 2 ? { shapes: [{ kind: "polyline", points: pts, closed: false, style: { startEnding: "arrow" } }] } : {}),
      edit: (pts, ctx) => {
        if (pts.length < 2) return null;
        if (!activeLayerEditable(ctx)) return null;
        const s = ctx.settings;
        const end = pts[pts.length - 1];
        const right = end.x >= pts[pts.length - 2].x;
        // Placed from the live active layer's scale, so a layer switch while typing is honoured.
        const textPosOn = (d: CadDocument) => {
          const k = d.layers.find((l) => l.id === d.activeLayerId)?.scale ?? 1;
          return { x: end.x + (right ? 1.5 : -1.5) * k, y: end.y - 0.36 * s.textHeight * k };
        };
        const makePatch = (text: string) => {
          const doc = ctx.doc();
          // On a named part of a 3D view the arrow holds on to that part.
          const on = partAt(doc, pts[0]);
          const callout: Entity = {
            id: ctx.newId(),
            layerId: doc.activeLayerId,
            kind: "text",
            position: textPosOn(doc),
            text,
            height: s.textHeight,
            rotation: 0,
            align: right ? "left" : "right",
            callout: { points: pts.slice(0, -1), ...(on ? { on } : {}) },
            ...(s.color ? { style: { color: s.color } } : {}),
          };
          return addPatch(doc, "New Callout", [callout]);
        };
        if (ctx.openText) {
          const seq = useDocumentStore.getState().loadSeq;
          ctx.openText(textPosOn(ctx.doc()), "", (text) => {
            if (useDocumentStore.getState().loadSeq !== seq) return;
            if (activeLayerEditable(ctx)) commitText(ctx, makePatch(text));
          });
          return null;
        }
        const text = ctx.ask("Callout text", "");
        return text ? makePatch(text) : null;
      },
    },
  ],
};

const CLEANUP: ToolDef = {
  id: "cleanup",
  label: "Clean Up",
  key: "b",
  methods: [
    {
      id: "openT",
      label: "Open T",
      points: 2,
      rawPicks: [0, 1],
      prompts: ["Click the wall that should run into the joint", "Click the wall it meets"],
      preview: ([p0, p1], ctx) => {
        const a = ctx.entityAt(p0);
        const b = p1 ? ctx.entityAt(p1) : null;
        return { highlight: [a, b].filter((e): e is WallEntity => e?.kind === "wall").map(shapeOf) };
      },
      edit: ([p0, p1], ctx) => {
        const a = ctx.entityAt(p0);
        const b = ctx.entityAt(p1);
        if (a?.kind !== "wall" || b?.kind !== "wall" || a.id === b.id) return null;
        const after = extendToBar(a, b);
        return after ? { label: "Clean Up T", ops: [{ op: "replace", before: a, after }] } : null;
      },
    },
    {
      id: "break",
      label: "Break",
      points: 2,
      rawPicks: [0, 1],
      prompts: ["Click the wall to break open", "Click the wall that crosses it"],
      preview: ([p0, p1], ctx) => {
        const a = ctx.entityAt(p0);
        const b = p1 ? ctx.entityAt(p1) : null;
        if (a?.kind !== "wall" || b?.kind !== "wall") return { highlight: a?.kind === "wall" ? [shapeOf(a)] : [] };
        const after = breakForCrossing(a, b);
        return { highlight: [shapeOf(after ?? a)] };
      },
      edit: ([p0, p1], ctx) => {
        const a = ctx.entityAt(p0);
        const b = ctx.entityAt(p1);
        if (a?.kind !== "wall" || b?.kind !== "wall" || a.id === b.id) return null;
        const after = breakForCrossing(a, b);
        return after && after !== a ? { label: "Break Wall", ops: [{ op: "replace", before: a, after }] } : null;
      },
    },
  ],
};

export const matchFlags = (ctx: BuildCtx, src: Entity) => {
  const s = ctx.settings;
  const flags = {
    pen: s.matchPen !== false,
    color: s.matchColor !== false,
    dash: s.matchDash !== false,
    endings: s.matchEndings !== false,
    fill: s.matchFill !== false,
    layer: s.matchLayer !== false,
  };
  // Never move objects onto a locked or frozen layer.
  if (flags.layer && !canEditLayer(ctx.doc(), src.layerId)) {
    flags.layer = false;
    if (!flags.pen && !flags.color && !flags.dash && !flags.endings && !flags.fill) postNotice("The source object's layer is locked or frozen, so objects can't be moved onto it.", "error");
  }
  return flags;
};

// The source is only read, so it may be locked or on a locked layer; targets stay strictly editable.
const sourceAt = (ctx: BuildCtx, p: Vec2) => (ctx.sourceEntityAt ? ctx.sourceEntityAt(p) : ctx.entityAt(p));

const MATCH: ToolDef = {
  id: "match",
  label: "Match Properties",
  key: "n",
  methods: [
    {
      id: "selection",
      label: "Onto Selection",
      points: 1,
      rawPicks: [0],
      allowLockedPicks: [0],
      prompts: ["Click the object to copy from. Checked properties land on the selection."],
      edit: ([p], ctx) => {
        const src = sourceAt(ctx, p);
        if (!src) return null;
        const doc = ctx.doc();
        const selection = ctx.selection();
        const flags = matchFlags(ctx, src);
        const pairs: [Entity, Entity][] = [];
        for (const e of doc.entities) {
          if (!selection.has(e.id) || !canSelect(doc, e) || ctx.layerHidden?.(e.layerId)) continue;
          const after = applyMatch(src, e, flags);
          if (after) pairs.push([e, after]);
        }
        return pairs.length ? replacePatch("Match Properties", pairs) : null;
      },
    },
    {
      id: "pick",
      label: "Pick Targets",
      points: "many",
      min: 2,
      rawPicks: [-1],
      allowLockedPicks: [0],
      prompts: ["Click the object to copy from", "Click objects to change, then Enter"],
      edit: (pts, ctx) => {
        const src = sourceAt(ctx, pts[0]);
        if (!src) return null;
        const flags = matchFlags(ctx, src);
        const pairs: [Entity, Entity][] = [];
        const seen = new Set<string>();
        for (const p of pts.slice(1)) {
          const e = ctx.entityAt(p);
          if (!e || seen.has(e.id)) continue;
          seen.add(e.id);
          const after = applyMatch(src, e, flags);
          if (after) pairs.push([e, after]);
        }
        return pairs.length ? replacePatch("Match Properties", pairs) : null;
      },
    },
  ],
};

const HATCH: ToolDef = {
  id: "hatch",
  label: "Boundary Hatch",
  key: "z",
  methods: [
    {
      id: "region",
      label: "Pick Inside Region",
      points: 1,
      prompts: ["Click inside an enclosed boundary to hatch it"],
      preview: ([p], ctx) => {
        const rings = findEnclosedRegionWithHoles(p, boundaryEntities(ctx), ctx.index().ctx);
        return rings ? { highlight: rings.map((points) => ({ kind: "polyline" as const, points, closed: true })) } : {};
      },
      edit: ([p], ctx) => {
        const rings = findEnclosedRegionWithHoles(p, boundaryEntities(ctx), ctx.index().ctx);
        if (!rings) return null;
        if (!activeLayerEditable(ctx)) return null;
        const [ring, ...holes] = rings;
        const s = ctx.settings;
        const doc = ctx.doc();
        const fill = s.fill && s.fill !== "none" ? s.fill : "ansi31";
        const entity: Entity = {
          id: ctx.newId(),
          layerId: doc.activeLayerId,
          kind: "polyline",
          points: ring,
          closed: true,
          ...(holes.length ? { holes } : {}),
          style: {
            penWeight: s.penWeight,
            ...(s.color ? { color: s.color } : {}),
            fill,
          },
        };
        return { label: "Boundary Hatch", ops: [{ op: "add", entity, index: doc.entities.length }] };
      },
    },
  ],
};

const MEASURE: ToolDef = {
  id: "measure",
  label: "Measure",
  key: "j",
  methods: [
    {
      id: "distance",
      label: "Distance / Path",
      points: "many",
      min: 2,
      prompts: ["Click start point", "Click next point (Enter or right-click for total)"],
      preview: (pts) => (pts.length >= 2 ? { highlight: [{ kind: "polyline", points: pts, closed: false }] } : {}),
      edit: (pts, ctx) => {
        if (pts.length < 2) return null;
        const u = ctx.doc().units;
        const total = ringPerimeter(pts, false);
        const direct = dist(pts[0], pts[pts.length - 1]);
        const last = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        const ang = angleOf(sub(last, prev));
        void showMessage(
          `Path length: ${formatLength(total, u)}\nDirect distance: ${formatLength(direct, u)}\nLast segment: ${formatLength(dist(prev, last), u)} at ${formatAngle(ang)}`,
        );
        return null;
      },
    },
    {
      id: "area",
      label: "Area / Perimeter",
      points: "many",
      min: 3,
      closes: true,
      prompts: ["Click first corner", "Click next corner", "Click corners, then Enter or close to measure area"],
      preview: (pts) => (pts.length >= 2 ? { highlight: [{ kind: "polyline", points: pts, closed: pts.length >= 3 }] } : {}),
      edit: (pts, ctx) => {
        if (pts.length < 3) return null;
        const u = ctx.doc().units;
        const area = Math.abs(ringArea(pts));
        const perim = ringPerimeter(pts, true);
        void showMessage(`Area: ${formatArea(area, u)}\nPerimeter: ${formatLength(perim, u)}`);
        return null;
      },
    },
  ],
};

const picked = (ctx: BuildCtx) => {
  const doc = ctx.doc();
  const selection = ctx.selection();
  return doc.entities.filter((e) => selection.has(e.id) && canSelect(doc, e) && !ctx.layerHidden?.(e.layerId));
};

const MODIFY: ToolDef = {
  id: "modify",
  label: "Modify",
  key: "p",
  methods: [
    {
      id: "move",
      label: "Move",
      points: 2,
      prompts: ["Base point of the selection", "New position of the base point"],
      preview: ([base, dest], ctx) => {
        if (!base || !dest) return { shapes: picked(ctx).map(shapeOf) };
        const d = sub(dest, base);
        return { shapes: picked(ctx).map((e) => shapeOf(translateEntity(e, d))) };
      },
      edit: ([base, dest], ctx) => movePatch(picked(ctx), sub(dest, base)),
    },
    {
      id: "copy",
      label: "Copy",
      points: "many",
      min: 2,
      prompts: ["Base point", "Place a copy, then another, then Enter"],
      preview: (pts, ctx) => {
        const base = pts[0];
        const dest = pts[pts.length - 1];
        if (!base || !dest) return {};
        const d = sub(dest, base);
        return { shapes: picked(ctx).map((e) => shapeOf(translateEntity(e, d))) };
      },
      edit: (pts, ctx) => copyPatch(ctx.doc().entities.length, picked(ctx), pts[0], pts.slice(1)),
    },
    {
      id: "mirror",
      label: "Mirror",
      points: 2,
      prompts: ["First point of the mirror line", "Second point of the mirror line"],
      edit: ([a, b], ctx) => mirrorPatch(picked(ctx), a, b),
    },
    {
      id: "stretch",
      label: "Stretch",
      points: 4,
      prompts: ["First corner of the crossing window", "Opposite corner", "Base point", "New position"],
      preview: (pts, ctx) => {
        if (pts.length < 2) return {};
        const box = boxOf(pts[0], pts[1]);
        const width = box.maxX - box.minX;
        const height = box.maxY - box.minY;
        const out: { shapes?: Shape[]; highlight?: Shape[] } = {};
        if (width > 0 && height > 0)
          out.highlight = [{ kind: "rect", center: { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, width, height, rotation: 0, cornerRadius: 0 }];
        if (pts.length === 4) {
          const patch = stretchPatch(picked(ctx), box, sub(pts[3], pts[2]));
          if (patch) out.shapes = patch.ops.flatMap((o) => (o.op === "replace" ? [shapeOf(o.after)] : []));
        }
        return out;
      },
      edit: ([c0, c1, base, dest], ctx) => stretchPatch(picked(ctx), boxOf(c0, c1), sub(dest, base)),
    },
  ],
};

const lengthenValue = (mode: LengthenMode, s: BuildCtx["settings"]) => (mode === "percent" ? s.lengthenPercent : mode === "total" ? s.lengthenTotal : s.lengthenDelta);

const lengthenOne = (mode: LengthenMode): MethodDef => ({
  id: mode,
  label: mode === "delta" ? "Delta" : mode === "percent" ? "Percent" : mode === "total" ? "Total" : "Dynamic",
  points: mode === "dynamic" ? 2 : 1,
  rawPicks: [0],
  prompts: mode === "dynamic" ? ["Click the end to lengthen", "Drag along the object"] : ["Click the end to lengthen"],
  edit: (pts, ctx) => {
    const e = ctx.entityAt(pts[0]);
    if (!e) return null;
    const value = lengthenValue(mode, ctx.settings);
    if (e.kind === "line") {
      const which = nearestLineEnd(e, pts[0]);
      const after = lengthenLine(e, which, mode, value, pts[1] ?? pts[0]);
      return after ? replacePatch("Lengthen", [[e, after]], { grip: { handle: which, to: which === "a" ? after.a : after.b } }) : null;
    }
    if (e.kind === "arc") {
      const which = nearestArcEnd(e, pts[0]);
      const after = lengthenArc(e, which, mode, value, pts[1] ?? pts[0]);
      if (!after) return null;
      const to = { x: after.center.x + after.r * Math.cos(after[which]), y: after.center.y + after.r * Math.sin(after[which]) };
      return replacePatch("Lengthen", [[e, after]], { grip: { handle: which, to } });
    }
    if (e.kind === "polyline") {
      const which = nearestPolylineEnd(e, pts[0]);
      const after = lengthenPolyline(e, which, mode, value, pts[1] ?? pts[0]);
      if (!after) return null;
      const idx = which === "start" ? 0 : after.points.length - 1;
      return replacePatch("Lengthen", [[e, after]], { grip: { handle: `vertex:${idx}`, to: after.points[idx] } });
    }
    if (e.kind === "spline") {
      const which = nearestSplineEnd(e, pts[0]);
      const after = lengthenSpline(e, which, mode, value, pts[1] ?? pts[0]);
      if (!after) return null;
      const idx = which === "start" ? 0 : after.points.length - 1;
      return replacePatch("Lengthen", [[e, after]], { grip: { handle: `vertex:${idx}`, to: after.points[idx] } });
    }
    return null;
  },
});

const LENGTHEN: ToolDef = {
  id: "lengthen",
  label: "Lengthen",
  key: "2",
  methods: [lengthenOne("delta"), lengthenOne("percent"), lengthenOne("total"), lengthenOne("dynamic")],
};

/** The mark for the newest revision. Without one in the list there is nothing to number it by. */
function revisionPatch(ctx: BuildCtx, place: MarkPlace): Patch | null {
  const doc = ctx.doc();
  const row = latestRevision(doc);
  if (!row) {
    openRevisions();
    return null;
  }
  try {
    const { patch, shapes } = markRevision(doc, ctx.index(), row.no, place, (prefix) => (prefix ? newId(prefix) : ctx.newId()));
    // A second mark on top of the first can't be seen, and undo would seem to do nothing.
    return isMarked(doc, shapes) ? null : patch;
  } catch (e) {
    postNotice((e as Error).message, "error");
    return null;
  }
}
const cloudPreview = (outline: Vec2[], ctx: BuildCtx): { shapes?: Shape[] } => {
  const made = cloudOn(ctx.doc(), outline);
  return made ? { shapes: [{ kind: "polyline", ...made.shape }] } : {};
};
const cornersOf = ([a, b]: Vec2[]): Vec2[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
/** Around the object at a point, with everything grouped with it. */
const outlineOfPick = (p: Vec2, ctx: BuildCtx): Vec2[] | null => {
  const e = ctx.entityAt(p);
  if (!e || e.revision !== undefined) return null;
  const doc = ctx.doc();
  const b = boxOfThese(doc, ctx.index().ctx, [e.groups?.[0] ?? e.id]);
  return b && outlineAround(doc, b);
};

const REVISION: ToolDef = {
  id: "revision",
  label: "Revision Cloud",
  key: "3",
  methods: [
    {
      id: "box",
      label: "Cloud, Two Corners",
      points: 2,
      prompts: ["Click a corner of what changed", "Click the opposite corner"],
      preview: (pts, ctx) => (pts.length > 1 ? cloudPreview(cornersOf(pts), ctx) : {}),
      edit: (pts, ctx) => revisionPatch(ctx, { outline: cornersOf(pts) }),
    },
    {
      id: "outline",
      label: "Cloud, Many Corners",
      points: "many",
      min: 3,
      closes: true,
      prompts: ["Click the first corner around what changed", "Next corner (Enter or double-click to finish)"],
      preview: (pts, ctx) => (pts.length > 2 ? cloudPreview(pts, ctx) : { shapes: pts.length > 1 ? [{ kind: "polyline", points: pts, closed: false }] : [] }),
      edit: (pts, ctx) => revisionPatch(ctx, { outline: pts }),
    },
    {
      id: "object",
      label: "Cloud Around Object",
      points: 1,
      rawPicks: [0],
      prompts: ["Click the object or group that changed"],
      preview: ([p], ctx) => {
        const outline = outlineOfPick(p, ctx);
        return outline ? cloudPreview(outline, ctx) : {};
      },
      edit: ([p], ctx) => {
        const outline = outlineOfPick(p, ctx);
        return outline && revisionPatch(ctx, { outline });
      },
    },
    { id: "triangle", label: "Triangle Alone", points: 1, prompts: ["Click where the triangle goes"], edit: ([at], ctx) => revisionPatch(ctx, { at }) },
  ],
};

const boxShape = (b: BBox): Shape[] => (b.maxX > b.minX && b.maxY > b.minY ? [{ kind: "polyline", points: cornersOf([{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }]), closed: true }] : []);
/** What a click for a note means: the panel or closed shape around it, else the object there with its group, else the point. */
const notePlace = (p: Vec2, ctx: BuildCtx): NotePlace => {
  const [doc, pc] = [ctx.doc(), ctx.index().ctx];
  const e = ctx.entityAt(p);
  return shapeAt(doc, pc, p) ?? (e && placeOf(doc, pc, [e.groups?.[0] ?? e.id])) ?? { box: { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y } };
};

/** Marks a place; the words are typed in the window that opens. Nothing changes in the drawing before that. */
const NOTE: ToolDef = {
  id: "note",
  label: "Note for the AI",
  key: "5",
  methods: [
    {
      id: "object",
      label: "Note on Panel or Object",
      points: 1,
      raw: true,
      prompts: ["Click the panel, object or point the note is about, then type it"],
      preview: ([p], ctx) => ({ highlight: boxShape(notePlace(p, ctx).box) }),
      edit: ([p], ctx) => {
        startNote(notePlace(p, ctx));
        return null;
      },
    },
    {
      id: "area",
      label: "Note on Area",
      points: 2,
      prompts: ["Click a corner of the area the note is about", "Click the opposite corner"],
      preview: (pts) => (pts.length > 1 ? { shapes: [{ kind: "polyline", points: cornersOf(pts), closed: true }] } : {}),
      edit: ([a, b]) => {
        startNote({ box: { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) } });
        return null;
      },
    },
  ],
};

/** Rays from a point to the next ones, while the clicks for a mark are not complete. */
const linesOf = (pts: Vec2[]): { shapes?: Shape[] } => (pts.length > 1 ? { shapes: [{ kind: "polyline", points: pts.slice(0, 2), closed: false }] } : {});
const gridMethod = (axis: "x" | "y"): MethodDef => ({
  id: axis === "x" ? "gridUp" : "gridLevel",
  label: axis === "x" ? "Gridlines, Upright" : "Gridlines, Level",
  points: "many",
  min: 1,
  prompts: [`Click a point on the first ${axis === "x" ? "upright" : "level"} line`, "Click the next line (Enter or double-click to finish)"],
  preview: () => ({}),
  edit: (pts, ctx) => {
    // The second click of a double-click lands on the last line again.
    const at = [...new Set(pts.map((p) => Math.round(p[axis] * 1e6) / 1e6))];
    if (activeLayerEditable(ctx)) draw("draw.grid", { [axis]: at });
    return null;
  },
});
/** Each asks for its words after the last click, and draws then. */
const VIEWMARK: ToolDef = {
  id: "viewmark",
  label: "Titles & Marks",
  key: "4",
  methods: [
    { id: "title", label: "View Title", points: 1, prompts: ["Click where the title goes: its left end, under the view"], edit: ([at], ctx) => (activeLayerEditable(ctx) && void placeTitle(at), null) },
    {
      id: "section",
      label: "Section Mark",
      points: 3,
      prompts: ["Click the start of the cut line", "Click its end", "Click the side the section looks to"],
      preview: linesOf,
      edit: ([from, to, side], ctx) => (activeLayerEditable(ctx) && void placeMark({ kind: "section", from, to, look: sideOf(from, to, side) }), null),
    },
    { id: "elevation", label: "Elevation Mark", points: 2, prompts: ["Click where the mark goes", "Click the way it looks"], preview: linesOf, edit: ([at, to], ctx) => (activeLayerEditable(ctx) && void placeMark({ kind: "elevation", at, look: lookTo(at, to) }), null) },
    {
      id: "detail",
      label: "Detail Mark",
      points: 3,
      prompts: ["Click the middle of what is enlarged", "Click how far the circle around it goes", "Click where the mark goes"],
      preview: ([center, edge]) => (edge && dist(center, edge) > 0 ? { shapes: [{ kind: "circle", center, r: dist(center, edge) }] } : {}),
      edit: ([center, edge, at], ctx) => (activeLayerEditable(ctx) && void placeMark({ kind: "detail", center, radius: dist(center, edge), at }), null),
    },
    gridMethod("x"),
    gridMethod("y"),
  ],
};

export const EDIT_TOOLS: ToolDef[] = [WALL, DIMENSION, TRIM, EXTEND, SPLIT, OFFSET, FILLET, CHAMFER, CLEANUP, SYMBOL, TEXT, MATCH, HATCH, MEASURE, MODIFY, LENGTHEN, REVISION, NOTE, VIEWMARK];

