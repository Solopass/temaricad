// draw.callout: text with an arrow, which can hold on to a part of a 3D view. draw.dim3d: a real size along
// the slant of a 3D view. wall3d.notes: both for all layers of a wall.
import { dimSpace, placeSolidDim } from "../../kernel/solidDims";
import { dimStyleOf } from "../../kernel/dimensions";
import type { Entity, PartAnchor, SolidDim, TextEntity } from "../../kernel/types";
import type { Vec2 } from "../../kernel/vec";
import { addPatch, replacePatch } from "../../state/ops";
import { type NoteLook, besideView, gapTip, isViewNote, partAt, partNames, partTip, spreadDims, viewDimShape, wallNotes } from "../../state/viewNotes";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { idArg, styleArg } from "./draw";
import { ID, viewArg } from "./solids";
import { tagsArg } from "./tags";

const POINT = "[x, y], \"x,y\" or {x, y}; each coordinate is mm or unit text.";
const LAYER = { type: "string", description: "Layer id or name (the active layer when omitted)." };
const HEIGHT = { type: "number", exclusiveMinimum: 0, description: "Text height in paper mm. Default 3." };

export function notesLook(s: SessionLike, layer: unknown, height: unknown): NoteLook {
  const l = layerByRef(s, layer ?? s.doc.activeLayerId);
  assertLayerWritable(l);
  return { layerId: l.id, k: l.scale || 1, units: s.doc.units, style: dimStyleOf(s.doc), height: (height ?? 3) as number, newId };
}

function partArg(s: SessionLike, view: string, part: unknown, arg = "part"): string {
  const names = partNames(s.doc, view);
  const isWall = s.doc.entities.some((e) => e.kind === "polyline" && e.view3d?.wall && e.groups?.at(-1) === view);
  if (typeof part !== "string" || !names.has(part)) throw new CommandError("not_found", `No part ${JSON.stringify(part)} in this 3D view. ${names.size ? `It has ${[...names].join(", ")}.` : `None of its parts has a name; give them names with ${isWall ? "wall3d.edit" : "solids.edit"}.`}`, { argument: arg });
  return part;
}

register({
  name: "draw.callout",
  summary:
    "Text with an arrow, as one object. tip is where the arrow points. Or give view and part (a named piece or wall layer of a 3D view): the arrow then finds the part and keeps pointing at it when the view changes. " +
    "A tip on a named part holds on to it too. text takes \\n for more lines.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      text: { type: "string", minLength: 1 },
      tip: { description: `Where the arrow points: ${POINT}` },
      view: { ...ID, description: "A 3D view: its group id, or the id of any shape in it." },
      part: { type: "string", description: "Name of the piece or layer of that view." },
      at: { description: `Where the text goes (its first baseline): ${POINT} Left out: beside the view, or up and to the right of the tip.` },
      corners: { type: "array", items: {}, description: "Corners of the line between the tip and the text. Left out: straight, with a short level piece at the text." },
      height: HEIGHT,
      align: { enum: ["left", "right"], description: "Which end of the text sits on `at`. Default: the end nearest the arrow." },
      ending: { enum: ["arrow", "open", "tick", "dot"], description: "Default arrow." },
      arrowSize: { type: "number", exclusiveMinimum: 0, description: "Paper mm. Default 3.2." },
      layer: LAYER,
      style: { type: "object", description: "Optional {color, penWeight, dash}." },
      tags: { type: "array", items: { type: "string" } },
      id: { type: "string", description: "Id to give it (generated when omitted)." },
    },
    required: ["text"],
    additionalProperties: false,
  },
  run(s, a) {
    const look = notesLook(s, a.layer, a.height);
    const id = idArg(a.id);
    if (s.doc.entities.some((e) => e.id === id)) throw new CommandError("bad_args", `An entity with id "${id}" already exists.`, { id });
    const text = String(a.text).replace(/\\([n\\])/g, (_m, c: string) => (c === "n" ? "\n" : "\\"));
    if (!text.trim()) throw new CommandError("bad_args", '"text" must not be blank.', { argument: "text" });
    const h = look.height * look.k;
    let tip: Vec2;
    let on: PartAnchor | null = null;
    let spot: { position: Vec2; align: "left" | "right" } | undefined;
    if (a.view !== undefined || a.part !== undefined) {
      if (a.view === undefined || a.part === undefined) throw new CommandError("bad_args", 'Give "view" and "part" together.', { argument: a.view === undefined ? "view" : "part" });
      if (a.tip !== undefined) throw new CommandError("bad_args", 'Give "tip", or "view" and "part", not both.', { argument: "tip" });
      const v = viewArg(s, a.view);
      const group = v.carrier.groups!.at(-1)!;
      const gap = typeof a.part === "string" ? gapTip(v.recipe, v.placement, group, a.part) : null;
      const part = gap ? gap.on.part : partArg(s, group, a.part);
      const found = gap ?? partTip(v.members, group, part);
      if (!found) throw new CommandError("no_result", `"${part}" is hidden in this view, so nothing can point at it.`, { argument: "part" });
      ({ tip, on } = found);
      spot = besideView(v.members, group, tip, h);
    } else {
      if (a.tip === undefined) throw new CommandError("bad_args", 'Give "tip", or "view" and "part".', { argument: "tip" });
      tip = pointArg(a.tip, s.doc.units, "tip");
      on = partAt(s.doc, tip);
    }
    const position = a.at === undefined ? (spot?.position ?? { x: tip.x + 4 * h, y: tip.y + 3 * h }) : pointArg(a.at, s.doc.units, "at");
    const corners = ((a.corners ?? []) as unknown[]).map((c, i) => pointArg(c, s.doc.units, `corners[${i}]`));
    const align = (a.align as "left" | "right" | undefined) ?? (a.at === undefined ? spot?.align : undefined) ?? ((corners.at(-1) ?? tip).x <= position.x ? "left" : "right");
    const style = { ...styleArg(a).style, ...(a.ending ? { startEnding: a.ending as "arrow" } : {}), ...(a.arrowSize ? { endingSize: a.arrowSize as number } : {}) };
    const tags = a.tags === undefined ? [] : tagsArg(a.tags);
    const e: TextEntity = {
      id,
      layerId: look.layerId,
      kind: "text",
      position,
      text,
      height: look.height,
      rotation: 0,
      align,
      callout: { points: [tip, ...corners], ...(on ? { on } : {}) },
      ...(Object.keys(style).length ? { style } : {}),
      ...(tags.length ? { tags } : {}),
    };
    s.commit(addPatch(s.doc, "Callout", [e]));
    return { id, tip: [tip.x, tip.y], at: [position.x, position.y], ...(on ? { pointsAt: on.part } : {}) };
  },
});

const ALONG = { thickness: "y", depth: "y", width: "x", height: "z" } as const;

register({
  name: "draw.dim3d",
  summary:
    "A dimension in a 3D view that lies along the view's own slanted directions and shows the real size, such as the thickness of a wall layer. It follows the view when that changes. part: the named piece or layer to measure; to: a second one, to measure from the first through this one; neither: the whole view.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      view: { ...ID, description: "The 3D view: its group id, or the id of any shape in it." },
      measure: { enum: Object.keys(ALONG), description: "thickness and depth: front to back. Default thickness." },
      part: { type: "string" },
      to: { type: "string" },
      side: { enum: ["left", "right", "top", "bottom"], description: "Where the dimension stands. Default: right or left for a thickness (the side in view), bottom for a width, left or right for a height." },
      offset: { description: "How far off the view, in the view's real size: mm or unit text. Default 7 mm on paper." },
      layer: LAYER,
      style: { type: "object", description: "Optional {color}." },
      tags: { type: "array", items: { type: "string" } },
      id: { type: "string", description: "Id to give it (generated when omitted)." },
    },
    required: ["view"],
    additionalProperties: false,
  },
  run(s, a) {
    const look = notesLook(s, a.layer, undefined);
    const id = idArg(a.id);
    if (s.doc.entities.some((e) => e.id === id)) throw new CommandError("bad_args", `An entity with id "${id}" already exists.`, { id });
    const v = viewArg(s, a.view);
    const group = v.carrier.groups!.at(-1)!;
    const along = ALONG[(a.measure ?? "thickness") as keyof typeof ALONG];
    const seen = dimSpace(v.recipe).cam.side < 0 ? "left" : "right";
    const side = (a.side ?? (along === "y" ? seen : along === "x" ? "bottom" : seen === "right" ? "left" : "right")) as SolidDim["side"];
    if (along === "z" && (side === "top" || side === "bottom")) throw new CommandError("bad_args", "A height stands on the left or right.", { argument: "side" });
    if (along === "x" && (side === "left" || side === "right")) throw new CommandError("bad_args", "A width stands at the top or bottom.", { argument: "side" });
    if (a.to !== undefined && a.part === undefined) throw new CommandError("bad_args", 'Give "part" along with "to".', { argument: "part" });
    const m = v.placement;
    const k = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
    const solid: SolidDim = {
      view: group,
      along,
      side,
      ...(a.part === undefined ? {} : { from: measured(s, v.recipe, group, a.part, "part") }),
      ...(a.to === undefined ? {} : { to: measured(s, v.recipe, group, a.to, "to") }),
      off: a.offset === undefined ? (7 * look.k) / k : lengthArg(a.offset, s.doc.units, "offset"),
    };
    const shape = viewDimShape(v.recipe, m, solid);
    if (!shape) throw new CommandError("no_result", "This size can't be seen from here: it runs straight away from the viewer.", { argument: "measure" });
    const tags = a.tags === undefined ? [] : tagsArg(a.tags);
    const e: Entity = { id, layerId: look.layerId, kind: "dimension", dimType: "aligned", ...shape, ...styleArg(a), ...(tags.length ? { tags } : {}) };
    s.commit(addPatch(s.doc, "3D Dimension", [e]));
    return { id, size: shape.real, line: shape.slant!.map((p) => [p.x, p.y]) };
  },
});

/** A wall's air gaps can be measured too, though nothing of them shows. */
function measured(s: SessionLike, recipe: Parameters<typeof dimSpace>[0], group: string, part: unknown, arg: string): string {
  if (typeof part === "string" && placeSolidDim(dimSpace(recipe), { along: "y", side: "right", from: part, off: 0 })) return part;
  return partArg(s, group, part, arg);
}

register({
  name: "wall3d.notes",
  summary: "Add the callouts and dimensions a wall made by draw.wall3d doesn't have yet: a callout for every named layer, a dimension for every layer of an inch or more. What a callout says comes from the layer's note (wall3d.edit), or is its thickness and name. Dimensions whose numbers run into each other move apart.",
  mutates: true,
  args: {
    type: "object",
    properties: { id: ID, callouts: { type: "boolean", description: "Default true." }, dims: { type: "boolean", description: "Default true." }, layer: LAYER, height: HEIGHT },
    required: ["id"],
    additionalProperties: false,
  },
  run(s, a) {
    const v = viewArg(s, a.id);
    if (!v.recipe.wall) throw new CommandError("bad_args", `"${String(a.id)}" is not a wall made of layers. Use draw.callout and draw.dim3d for its parts.`, { id: a.id });
    const group = v.carrier.groups!.at(-1)!;
    const look = notesLook(s, a.layer, a.height);
    const spread = a.dims === false ? [] : spreadDims(s.doc, group, v.recipe, v.placement, look);
    if (spread.length) s.commit(replacePatch("Wall Dimensions", spread));
    const made = wallNotes(v.members, group, v.recipe, v.placement, look, { callouts: a.callouts !== false, dims: a.dims !== false }, s.doc.entities.filter(isViewNote));
    if (made.length) s.commit(addPatch(s.doc, "Wall Callouts", made));
    return { created: made.map((e) => e.id), callouts: made.filter((e) => e.kind === "text").length, dimensions: made.filter((e) => e.kind === "dimension").length };
  },
});
