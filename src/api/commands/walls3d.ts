// draw.wall3d: a wall seen in 3D, cut away layer by layer, from a list of its layers.
// wall3d.info and wall3d.edit read and change it; wall3d.list has walls to start from.
import { MATERIAL_IDS } from "../../kernel/materials";
import { PERSPECTIVE_VIEWS } from "../../kernel/solidViews";
import { readView } from "../../kernel/solidItems";
import { type WallBuild, WALL_PRESETS, findPart, placeParts, readPart, readWall, sideOf, wallRecipe, wallThickness } from "../../kernel/wallBuild";
import { savedWalls, wallByName } from "../../state/savedWalls";
import type { FoundView } from "../../state/solidViews";
import { CommandError, editableEntities, layerByRef, lengthArg, register } from "../registry";
import type { SessionLike } from "../session";
import { notesLook } from "./viewNotes";
import { wallNotes } from "../../state/viewNotes";
import { EDGE, ID, VIEW, drawView, edgeArg, reading, redrawView, viewArg } from "./solids";

const LAYERS =
  "Outside to inside. Every layer takes kind, thickness, name, material (" +
  MATERIAL_IDS.join(", ") +
  "), color (#rrggbb), note (what its callout says, \\n for a new line, {thickness} for its thickness; left out: thickness and name, such as 5/8\" DRYWALL), and cut {top, bottom, left, right}: how far it stops short of the wall's edges (they step back by themselves when left out; below zero sticks out). within: true puts it in the depth of the layer before it, like girts in insulation (thickness may then be left out). Kinds: " +
  "sheet {edge: straight or wavy}: boards, insulation, membranes; " +
  "panels {w, h, joint, face, lip, screws}: panels with joints (w and h left out: they share the wall evenly; face: thickness of the sheet itself when its edges are folded back by lip; screws: distance between them); " +
  "ribs {pitch, runs: across or up}: ribbed metal; " +
  "bars {shape: c, z, hat, angle, channel, tube or flat, runs: up or across, spacing, size, gauge, offset}: studs, girts, channels (spacing 16\" and size 1 5/8\" when left out); " +
  "clips {w, h, spacing, rows}: small brackets; gap: air.";

const lengths = (s: SessionLike) => [(v: unknown, name: string) => lengthArg(v, s.doc.units, name), (ref: unknown) => layerByRef(s, ref).id] as const;

/** Where the layers ended up, for whoever wants to point at them. */
const summary = (wall: WallBuild, view: Parameters<typeof sideOf>[0]) => {
  const places = placeParts(wall, sideOf(view));
  return { thickness: wallThickness(wall), layers: wall.layers.map((l, i) => ({ name: l.name ?? l.kind, front: places[i].y0, back: places[i].y1 })) };
};

const draw = (s: SessionLike, wall: WallBuild, a: Record<string, unknown>) => {
  const view = reading("view", () => readView(a.view ?? { ...PERSPECTIVE_VIEWS["perspective-right"] }));
  return { wall: summary(wall, view), ...drawView(s, a, "3D Wall", () => reading("layers", () => ({ ...wallRecipe(wall, view), ...edgeArg(a) })), a.notes === true ? (shapes, group, recipe, m) => wallNotes(shapes, group, recipe, m, notesLook(s, a.notesLayer ?? a.layer, a.textHeight), { callouts: true, dims: true }) : undefined) };
};

register({
  name: "draw.wall3d",
  summary:
    "A wall seen in 3D with its layers cut back one behind the other, as on shop drawings. Give layers with width and height, or start from a ready wall (from: " +
    WALL_PRESETS.map((p) => p.id).join(", ") +
    ") and change it afterwards with wall3d.edit. The result is flat shapes in one group, with the picture's lower left corner at `at`; each shape carries its layer's name as a tag.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      at: { description: "Where the lower left corner of the picture goes: [x, y], \"x,y\" or {x, y}." },
      from: { type: "string", description: "Id or name of a ready or saved wall (wall3d.list)." },
      width: { description: "Width of the wall. Default 50\"." },
      height: { description: "Height of the wall. Default 56\"." },
      layers: { type: "array", minItems: 1, items: { type: "object" }, description: LAYERS },
      step: { description: "How much further back each layer starts than the one behind it." },
      view: { ...VIEW, description: VIEW.description.replace("iso-right (default)", "iso-right").replace("perspective-right:", "perspective-right (default):") },
      notes: { type: "boolean", description: "Add a callout for every named layer and a dimension for every layer of an inch or more. They follow the wall when it changes. More with wall3d.notes, draw.callout and draw.dim3d." },
      notesLayer: { type: "string", description: "Layer id or name for the callouts and dimensions." },
      textHeight: { type: "number", exclusiveMinimum: 0, description: "Height of the callouts, paper mm. Default 3." },
      edgeColor: EDGE,
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted), for layers of the wall that don't name their own." },
      tags: { type: "array", items: { type: "string" } },
      scale: { type: "number", exclusiveMinimum: 0, description: "Size of the picture: 1 = real size, 0.5 = half. Left out: enlarged like a detail on layers of a small scale (about 3.5 at 1/4\" = 1'-0\"), so its layers and notes can be read; the result says how much. Dimensions of draw.dim3d show real sizes either way." },
    },
    required: ["at"],
    additionalProperties: false,
  },
  run(s, a) {
    const base = a.from === undefined ? undefined : wallByName(String(a.from));
    if (a.from !== undefined && !base) throw new CommandError("not_found", `No wall "${String(a.from)}". There are ${[...WALL_PRESETS, ...savedWalls()].map((w) => w.id).join(", ")}.`, { from: a.from });
    if (!base && a.layers === undefined) throw new CommandError("bad_args", 'Give "layers", or "from" to start from a ready wall.', { argument: "layers" });
    const size = { width: 50 * 25.4, height: 56 * 25.4, ...base?.wall };
    const wall = reading("layers", () => readWall({ ...size, ...pick(a, ["width", "height", "step", "layers"]) }, ...lengths(s)));
    return draw(s, wall, a);
  },
});

const pick = (a: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));

function wallOf(s: SessionLike, ref: unknown): { v: FoundView; wall: WallBuild } {
  const v = viewArg(s, ref);
  if (!v.recipe.wall) throw new CommandError("bad_args", `"${String(ref)}" is a 3D view, but not a wall made of layers. Use solids.info and solids.edit.`, { id: ref });
  return { v, wall: v.recipe.wall };
}

register({
  name: "wall3d.info",
  summary: "The layers of a wall made by draw.wall3d (mm), its size and view. They can be given to draw.wall3d in another drawing.",
  mutates: false,
  args: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const { v, wall } = wallOf(s, a.id);
    return { group: v.carrier.groups!.at(-1), ...wall, view: v.recipe.view, total: wallThickness(wall) };
  },
});

register({
  name: "wall3d.edit",
  summary:
    "Change a wall made by draw.wall3d and redraw it where it stands. change: [{layer: its name or its place in the list from 0, ...the fields to change; null removes an optional one}]. remove: names or places. add: [{before: name or place, or left out for the inside, ...a new layer}]. " +
    "Or layers: a whole new list. width, height, step, view and edgeColor as in draw.wall3d. Shape ids are new; the group id stays.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      id: ID,
      change: { type: "array", minItems: 1, items: { type: "object" } },
      remove: { type: "array", minItems: 1, description: "Names, or places in the list from 0." },
      add: { type: "array", minItems: 1, items: { type: "object" } },
      layers: { type: "array", minItems: 1, items: { type: "object" }, description: LAYERS },
      width: {},
      height: {},
      step: {},
      view: VIEW,
      edgeColor: EDGE,
    },
    required: ["id"],
    additionalProperties: false,
  },
  run(s, a) {
    const { v, wall: old } = wallOf(s, a.id);
    const lists = ["change", "remove", "add"].filter((k) => a[k] !== undefined);
    if (!lists.length && ["layers", "width", "height", "step", "view", "edgeColor"].every((k) => a[k] === undefined)) throw new CommandError("bad_args", "Give change, remove, add, layers, width, height, step, view or edgeColor.");
    if (a.layers !== undefined && lists.length) throw new CommandError("bad_args", '"layers" replaces the whole list: don\'t give change, remove or add with it.', { argument: "layers" });
    editableEntities(s, v.members.map((e) => e.id));
    let layers: unknown = a.layers;
    if (layers === undefined) {
      const at = (ref: unknown, arg: string) => reading(arg, () => findPart(old, ref), `${arg}: `);
      const next: (Record<string, unknown> | null)[] = old.layers.map((l) => ({ ...l }));
      const known = new Set(s.doc.layers.map((l) => l.id));
      // A drawing layer that has been deleted since is not this change's fault.
      for (const l of next) if (l!.layer !== undefined && !known.has(l!.layer as string)) delete l!.layer;
      for (const [n, c] of ((a.change ?? []) as Record<string, unknown>[]).entries()) {
        const { layer: ref, onLayer, ...fields } = c;
        const l = next[at(ref, `change[${n}].layer`)]!;
        // `layer` says which one; a new drawing layer for it goes in onLayer.
        Object.assign(l, fields, onLayer === undefined ? {} : { layer: onLayer });
        for (const [k, x] of Object.entries(l)) if (x === null) delete l[k];
        reading("change", () => readPart(l, ...lengths(s)), `change[${n}]: `);
      }
      const added: { at: number; part: Record<string, unknown> }[] = ((a.add ?? []) as Record<string, unknown>[]).map(({ before, ...part }, n) => ({ at: before === undefined ? next.length : at(before, `add[${n}].before`), part }));
      for (const [n, ref] of ((a.remove ?? []) as unknown[]).entries()) next[at(ref, `remove[${n}]`)] = null;
      layers = [...next, null].flatMap((l, i) => [...added.filter((x) => x.at === i).map((x) => x.part), ...(l ? [l] : [])]);
    }
    const wall = reading("layers", () => readWall({ ...old, ...pick(a, ["width", "height", "step"]), layers }, ...lengths(s)));
    const view = a.view === undefined ? v.recipe.view : reading("view", () => readView(a.view));
    const recipe = reading("layers", () => wallRecipe(wall, view, v.recipe.edgeColor));
    return { wall: summary(wall, view), ...redrawView(s, v, { ...recipe, ...edgeArg(a) }) };
  },
});

register({
  name: "wall3d.list",
  summary: "Walls to start draw.wall3d from: the ready ones, and those saved in the app. With `from`, all layers of that one.",
  mutates: false,
  args: { type: "object", properties: { from: { type: "string" } }, additionalProperties: false },
  run(_s, a) {
    if (a.from === undefined) return { walls: [...WALL_PRESETS, ...savedWalls()].map((w) => ({ id: w.id, name: w.name, layers: w.wall.layers.map((l) => l.name ?? l.kind) })) };
    const w = wallByName(String(a.from));
    if (!w) throw new CommandError("not_found", `No wall "${String(a.from)}".`, { from: a.from });
    return { ...w };
  },
});
