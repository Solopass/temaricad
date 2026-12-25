// draw.solids: a 3D-looking view of boxes, cylinders and swept outlines, as flat shapes.
// solids.info and solids.edit read and change what a view is made from.
import { MAX_SOLIDS, type SolidItem, type SolidsRecipe, countSolids, namesOf, pictureOf, readColor, readSolid, readView } from "../../kernel/solidItems";
import { hangingPieces } from "../../kernel/floating";
import { wallRecipe } from "../../kernel/wallBuild";
import { MATERIAL_IDS } from "../../kernel/materials";
import type { Entity } from "../../kernel/types";
import { type FoundView, type Placement, pictureBox, place, redrawPatch, viewOf, viewShapes, wallSize } from "../../state/solidViews";
import { addPatch } from "../../state/ops";
import { CommandError, assertLayerWritable, editableEntities, entityById, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId, type SessionLike } from "../session";
import { tagsArg } from "./tags";

export const VIEW = {
  description:
    "iso-right (default): isometric, showing the front, top and right side. front-right: the front undistorted, depth at half length. perspective-right: like a photo, far things smaller. -left shows the left side. " +
    "Or {turn, tilt, perspective} in degrees: turn 0 = straight at the front, 35 = walked round to the right, -35 to the left; tilt = how far it looks down (0 level, 90 from above); perspective 0 = none, 35 = like a photo, up to 100.",
};
export const EDGE = { type: "string", description: "#rrggbb. Default #333333." };

/** Runs a kernel check and names the argument it was about. */
export function reading<T>(argument: string, f: () => T, prefix = "", details: Record<string, unknown> = { argument }): T {
  try {
    return f();
  } catch (e) {
    throw new CommandError(e instanceof CommandError ? e.code : "bad_args", `${prefix}${(e as Error).message}`, details);
  }
}

function readSolids(s: SessionLike, raw: unknown, arg = "solids"): SolidItem[] {
  if (!Array.isArray(raw) || !raw.length) throw new CommandError("bad_args", `"${arg}" must be a list of solids.`, { argument: arg });
  return raw.map((r, i) => reading(arg, () => readSolid(r, (v, name) => lengthArg(v, s.doc.units, name), (ref) => layerByRef(s, ref).id), `${arg}[${i}]: `, { argument: arg, index: i }));
}

function assertCount(solids: SolidItem[]) {
  const n = countSolids(solids);
  if (n > MAX_SOLIDS) throw new CommandError("bad_args", `At most ${MAX_SOLIDS} solids in one view, repeats and back panels included (this has ${n}).`, { argument: "solids" });
}

/** Names the pieces that hang in the air. Some are meant to, so it is only said. */
function hanging({ solids }: SolidsRecipe): { warnings?: string[] } {
  const loose = hangingPieces(solids);
  if (!loose.length) return {};
  const words = loose.slice(0, 12).map((h) => {
    const s = solids[h.piece];
    const what = s.name ? `"${s.name}" (solid ${h.piece})` : `solid ${h.piece} (${s.kind})`;
    return `${what}${h.of > 1 ? `, ${h.copies === h.of ? `all ${h.of}` : `${h.copies} of its ${h.of}`}` : ""}, lowest at z ${+h.bottom.toFixed(1)}`;
  });
  const more = loose.length - words.length;
  return { warnings: [`Hanging in the air, touching nothing that stands on the floor: ${words.join("; ")}${more ? `; and ${more} more` : ""}. If that isn't meant, as with a wall shelf or a lamp, move or lengthen them with solids.edit until they touch what holds them.`] };
}

function assertLayers(s: SessionLike, solids: SolidItem[]) {
  for (const id of new Set(solids.flatMap((x) => (x.layer ? [x.layer] : [])))) {
    const l = s.doc.layers.find((x) => x.id === id);
    if (l) assertLayerWritable(l);
  }
}

register({
  name: "draw.solids",
  summary:
    "A 3D-looking view of simple solids, for furniture, parts and wall assemblies. x goes right, y goes back, z goes up. What hides what, the shading and the edges are worked out, so solids go in any order and may touch or cross. " +
    "Kinds: box {x, y, z = its left front bottom corner, w, d, h}; cylinder {x, y, z = centre of one end, r, length, axis: z (default), x or y}; " +
    "profile {points: [{x, z, via?}] seen from the front, y, d}; slab {points: [{x, y, via?}] seen from above, z, h}; rail {points: [{y, z, via?}] seen from the right, x, w: runs left to right, like a girt or a ribbed panel}. " +
    "box and profile take board (thickness: makes it hollow and open at the front, like a shelf box) and back (colour of a back panel). All take name, part (one name for several solids, such as Trees), color, layer, repeat {count, dx, dy, dz}, and material (" +
    MATERIAL_IDS.join(", ") +
    "; color changes its colour) with grain (x, y or z: the way it runs, the longest side when left out). " +
    "The result is flat shapes in one group, with the picture's lower left corner at `at`. It can be changed later with solids.edit.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      solids: { type: "array", minItems: 1, maxItems: MAX_SOLIDS, items: { type: "object" } },
      at: { description: "Where the lower left corner of the picture goes: [x, y], \"x,y\" or {x, y}." },
      view: VIEW,
      edgeColor: EDGE,
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted), for solids that don't name their own." },
      tags: { type: "array", items: { type: "string" } },
      scale: { type: "number", exclusiveMinimum: 0, description: "Size of the picture: 0.5 = half. Default 1." },
    },
    required: ["solids", "at"],
    additionalProperties: false,
  },
  run(s, a) {
    const recipe: SolidsRecipe = { solids: readSolids(s, a.solids), view: reading("view", () => readView(a.view ?? "iso-right")), ...edgeArg(a) };
    return { ...drawView(s, a, "3D View", () => recipe), ...hanging(recipe) };
  },
});

/** Puts a new view on the drawing: at, scale, layer, group and tags come from the arguments. */
export function drawView(s: SessionLike, a: Record<string, unknown>, label: string, read: () => SolidsRecipe, notes?: (shapes: Entity[], group: string, recipe: SolidsRecipe, m: Placement) => Entity[]) {
  const at = pointArg(a.at, s.doc.units, "at");
  const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
  assertLayerWritable(layer);
  const tags = a.tags === undefined ? [] : tagsArg(a.tags);
  const recipe = read();
  assertCount(recipe.solids);
  assertLayers(s, recipe.solids);
  const pic = pictureOf(recipe);
  if (!pic.areas.length) throw new CommandError("no_result", "Nothing of these solids can be seen.");
  const box = pictureBox(pic);
  const k = (a.scale as number | undefined) ?? (recipe.wall ? wallSize(pic, layerByRef(s, a.notesLayer ?? layer.id).scale || 1) : 1);
  const m = { a: k, b: 0, c: 0, d: k, e: at.x - box.minX * k, f: at.y - box.minY * k };
  if (typeof a.group === "string" && s.doc.entities.some((e) => e.groups?.includes(a.group as string))) throw new CommandError("bad_args", `A group with id "${a.group}" already exists.`, { id: a.group });
  const group = typeof a.group === "string" && a.group ? a.group : newId("g");
  const ents = viewShapes(s.doc, recipe, pic, m, { newId, layerId: layer.id, groups: [group], tags });
  const extra = notes?.(ents, group, recipe, m) ?? [];
  s.commit(addPatch(s.doc, label, [...ents, ...extra]));
  // Where the front left bottom corner of the space (0, 0, 0) lands, to line other things up with it.
  return { group, created: ents.map((e) => e.id), ...(recipe.wall ? { scale: k } : {}), ...(notes ? { notes: extra.map((e) => e.id) } : {}), bbox: [at.x, at.y, at.x + (box.maxX - box.minX) * k, at.y + (box.maxY - box.minY) * k], ...(pic.origin ? { origin: Object.values(place(m, pic.origin)) } : {}) };
}

/** Draws a changed view where the old one stands. */
export function redrawView(s: SessionLike, v: FoundView, recipe: SolidsRecipe) {
  assertCount(recipe.solids);
  assertLayers(s, recipe.solids);
  const { patch, shapes } = reading("solids", () => redrawPatch(s.doc, v, recipe, newId));
  s.commit(patch);
  const pts = shapes.flatMap((e) => e.points);
  const edge = (k: "x" | "y", f: (x: number, y: number) => number) => pts.reduce((m, p) => f(m, p[k]), pts[0][k]);
  return { group: v.carrier.groups!.at(-1), created: shapes.map((e) => e.id), bbox: [edge("x", Math.min), edge("y", Math.min), edge("x", Math.max), edge("y", Math.max)], solids: recipe.solids.length };
}

export const edgeArg = (a: Record<string, unknown>) => (a.edgeColor === undefined ? {} : { edgeColor: reading("edgeColor", () => readColor(a.edgeColor, "edgeColor")) });

/** The view a group id, or the id of any shape in it, stands for. */
export function viewArg(s: SessionLike, ref: unknown): FoundView {
  const e = s.doc.entities.find((x) => x.groups?.includes(ref as string)) ?? entityById(s, String(ref));
  const inGroup = s.doc.entities.filter((x) => x.groups?.includes(ref as string));
  const views = new Set((inGroup.length ? inGroup : [e]).filter((x) => viewOf(s.doc, x)).map((x) => x.groups!.at(-1)!));
  if (views.size > 1) throw new CommandError("bad_args", `"${String(ref)}" holds ${views.size} 3D views; give the id of one of them.`, { groups: [...views] });
  const found = viewOf(s.doc, inGroup.find((x) => views.has(x.groups!.at(-1)!)) ?? e);
  if (!found) throw new CommandError("bad_args", `"${String(ref)}" is not a 3D view made by draw.solids.`, { id: ref });
  if (found === "changed") throw new CommandError("bad_args", "This 3D view was changed by hand (reshaped, or shapes added to or removed from its group), so it can't be redrawn. Draw it again instead.", { id: ref });
  return found;
}

export const ID = { type: "string", description: "The view's group id, or the id of any shape in it." };

register({
  name: "solids.info",
  summary: "What a 3D view made by draw.solids is made from: its solids (mm), view and edge colour. Change it with solids.edit.",
  mutates: false,
  args: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const v = viewArg(s, a.id);
    return { group: v.carrier.groups!.at(-1), layer: v.carrier.layerId, ...v.recipe };
  },
});

register({
  name: "solids.edit",
  summary:
    "Change a 3D view made by draw.solids and redraw it where it stands. change: [{solid: its name or its place in the list from 0, ...the fields to change; null removes an optional one}]. remove: names or places. add: new solids. " +
    "Or solids: a whole new list. view and edgeColor as in draw.solids. Colours or line styles put on its shapes by hand are lost. Shape ids are new; the group id stays.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      id: ID,
      change: { type: "array", minItems: 1, items: { type: "object" } },
      remove: { type: "array", minItems: 1, description: "Names, or places in the list from 0." },
      add: { type: "array", minItems: 1, items: { type: "object" } },
      solids: { type: "array", minItems: 1, maxItems: MAX_SOLIDS, items: { type: "object" } },
      view: VIEW,
      edgeColor: EDGE,
    },
    required: ["id"],
    additionalProperties: false,
  },
  run(s, a) {
    const v = viewArg(s, a.id);
    if (["change", "remove", "add", "solids", "view", "edgeColor"].every((k) => a[k] === undefined)) throw new CommandError("bad_args", "Give change, remove, add, solids, view or edgeColor.");
    if (a.solids !== undefined && ["change", "remove", "add"].some((k) => a[k] !== undefined)) throw new CommandError("bad_args", '"solids" replaces the whole list: don\'t give change, remove or add with it.', { argument: "solids" });
    editableEntities(s, v.members.map((e) => e.id));
    if (v.recipe.wall && ["change", "remove", "add"].some((k) => a[k] !== undefined)) throw new CommandError("bad_args", "This view is a wall made of layers: change it with wall3d.edit. (Giving solids turns it into an ordinary 3D view.)", { id: a.id });
    const old = v.recipe.solids;
    /** Several solids may share a name; it then stands for all of them. */
    const which = (ref: unknown, arg: string): number[] => {
      const hits = typeof ref === "number" ? (old[ref] ? [ref] : []) : old.flatMap((x, i) => (typeof ref === "string" && namesOf(x).includes(ref) ? [i] : []));
      if (!hits.length) throw new CommandError("not_found", `${arg}: no solid ${JSON.stringify(ref)}. It has ${old.map((x, i) => (namesOf(x).length ? `${i} (${namesOf(x).join(" of ")})` : i)).join(", ")}.`, { argument: arg });
      return hits;
    };
    let solids: SolidItem[];
    if (a.solids !== undefined) solids = readSolids(s, a.solids);
    else if (["change", "remove", "add"].every((k) => a[k] === undefined)) solids = old;
    else {
      const raw: (Record<string, unknown> | null)[] = old.map((x) => ({ ...x }));
      for (const [n, c] of ((a.change ?? []) as Record<string, unknown>[]).entries()) {
        const { solid, ...fields } = c;
        if (!Object.keys(fields).length) throw new CommandError("bad_args", `change[${n}]: give the fields to change.`, { argument: "change", index: n });
        for (const i of which(solid, `change[${n}].solid`)) {
          Object.assign(raw[i]!, fields);
          for (const [k, x] of Object.entries(raw[i]!)) if (x === null) delete raw[i]![k];
          // A layer that has been deleted since is not this change's fault.
          if (fields.layer === undefined && raw[i]!.layer !== undefined && !s.doc.layers.some((l) => l.id === raw[i]!.layer)) delete raw[i]!.layer;
          raw[i] = { ...readOne(s, raw[i], n) };
        }
      }
      for (const [n, ref] of ((a.remove ?? []) as unknown[]).entries()) for (const i of which(ref, `remove[${n}]`)) raw[i] = null;
      solids = [...(raw.filter(Boolean) as unknown as SolidItem[]), ...(a.add === undefined ? [] : readSolids(s, a.add, "add"))];
      if (!solids.length) throw new CommandError("bad_args", "That removes every solid. Use delete to remove the view.", { argument: "remove" });
    }
    const view = a.view === undefined ? v.recipe.view : reading("view", () => readView(a.view));
    // A whole new list of solids makes a wall an ordinary view. Another viewpoint is all that may change otherwise.
    const { wall, ...plain } = v.recipe;
    const recipe: SolidsRecipe = wall && a.solids === undefined ? wallRecipe(wall, view, v.recipe.edgeColor) : { ...plain, solids, view };
    const done = redrawView(s, v, { ...recipe, ...edgeArg(a) });
    return recipe.wall || recipe.solids === old ? done : { ...done, ...hanging(recipe) };
  },
});

const readOne = (s: SessionLike, raw: unknown, n: number): SolidItem =>
  reading("change", () => readSolid(raw, (v, name) => lengthArg(v, s.doc.units, name), (ref) => layerByRef(s, ref).id), `change[${n}]: `, { argument: "change", index: n });

