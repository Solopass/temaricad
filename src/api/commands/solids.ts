// draw.solids: a 3D-looking view of boxes, cylinders and swept outlines, as flat shapes.
import type { Entity } from "../../kernel/types";
import { ringArea } from "../../kernel/regionOps";
import { type PathPoint, flattenOutline, pathOutline } from "../../kernel/outline";
import { SOLID_VIEWS, type SolidView } from "../../kernel/solidViews";
import { type Sweep, drawSolids, insetOutline } from "../../kernel/solids";
import type { Vec2 } from "../../kernel/vec";
import { addPatch } from "../../state/ops";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId, type SessionLike } from "../session";
import { tagsArg } from "./tags";

const MAX_SOLIDS = 200;
const WOOD = "#e6c596";
const FIELDS: Record<string, { need: string[]; may: string[] }> = {
  box: { need: ["x", "y", "z", "w", "d", "h"], may: ["board", "back"] },
  cylinder: { need: ["x", "y", "z", "r", "length"], may: ["axis"] },
  profile: { need: ["points", "y", "d"], may: ["board", "back"] },
  slab: { need: ["points", "z", "h"], may: [] },
};

type Obj = Record<string, unknown>;
const bad = (message: string): never => {
  throw new CommandError("bad_args", message, { argument: "solids" });
};
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function colorOf(v: unknown, name: string, dflt: string): string {
  if (v === undefined) return dflt;
  return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : bad(`"${name}" must be #rrggbb.`);
}

/** One item as swept outlines: one, or two when it has a back panel. */
function sweepsOf(raw: unknown, s: SessionLike): Sweep[] {
  if (!isObj(raw)) return bad("must be an object.");
  const f = typeof raw.kind === "string" && Object.hasOwn(FIELDS, raw.kind) ? FIELDS[raw.kind] : bad(`"kind" must be ${Object.keys(FIELDS).join(", ")}.`);
  const known = ["kind", ...f.need, ...f.may, "color", "repeat"];
  for (const k of Object.keys(raw)) if (!known.includes(k)) bad(`unknown field "${k}". A ${raw.kind} takes ${known.slice(1).join(", ")}.`);
  for (const k of f.need) if (raw[k] === undefined) bad(`missing "${k}".`);
  const num = (k: string) => lengthArg(raw[k], s.doc.units, k);
  const pos = (k: string) => {
    const v = num(k);
    return v > 0 ? v : bad(`"${k}" must be greater than zero.`);
  };
  const color = colorOf(raw.color, "color", WOOD);

  let base: Sweep;
  if (raw.kind === "cylinder") {
    const axis = (raw.axis ?? "z") as Sweep["axis"];
    if (!["x", "y", "z"].includes(axis)) bad('"axis" must be x, y or z.');
    const c = { x: num("x"), y: num("y"), z: num("z") };
    const r = pos("r");
    const o: Vec2 = axis === "x" ? { x: c.y, y: c.z } : axis === "y" ? { x: c.x, y: c.z } : { x: c.x, y: c.y };
    base = { axis, outline: Array.from({ length: 48 }, (_, i) => ({ x: o.x + r * Math.cos((i * Math.PI) / 24), y: o.y + r * Math.sin((i * Math.PI) / 24) })), from: c[axis], length: pos("length"), color };
  } else if (raw.kind === "box") {
    const [x, z, w, h] = [num("x"), num("z"), pos("w"), pos("h")];
    base = { axis: "y", outline: [{ x, y: z }, { x: x + w, y: z }, { x: x + w, y: z + h }, { x, y: z + h }], from: num("y"), length: pos("d"), color };
  } else {
    const front = raw.kind === "profile";
    const up = front ? "z" : "y";
    const read = (v: unknown, name: string): Vec2 => {
      if (!isObj(v) || v.x === undefined || v[up] === undefined) return bad(`"${name}" must be {x, ${up}}.`);
      return { x: lengthArg(v.x, s.doc.units, name), y: lengthArg(v[up], s.doc.units, name) };
    };
    const list = raw.points;
    if (!Array.isArray(list) || list.length < 2 || list.length > 200) return bad('"points" must be 2 to 200 points.');
    const pts: PathPoint[] = list.map((p, i) => ({ ...read(p, `points[${i}]`), ...(isObj(p) && p.via !== undefined ? { via: read(p.via, `points[${i}].via`) } : {}) }));
    let outline: Vec2[] = [];
    try {
      outline = flattenOutline(pathOutline(pts, true));
    } catch (e) {
      bad(`${(e as Error).message}.`);
    }
    if (outline.length < 3 || Math.abs(ringArea(outline)) < 1e-6) bad('"points" must go round an area.');
    base = front ? { axis: "y", outline, from: num("y"), length: pos("d"), color } : { axis: "z", outline, from: num("z"), length: pos("h"), color };
  }
  if (raw.board === undefined) {
    if (raw.back !== undefined) bad('"back" is the colour of the back panel of a hollow piece: give "board" too.');
    return [base];
  }
  const board = pos("board");
  const inside = insetOutline(base.outline, board) ?? bad(`"board" ${board} is too thick: nothing is left inside.`);
  const out: Sweep[] = [{ ...base, holes: [inside] }];
  if (raw.back !== undefined) {
    const thick = Math.min(6, base.length / 4);
    out.push({ axis: "y", outline: inside, from: base.from + base.length - thick, length: thick, color: colorOf(raw.back, "back", WOOD) });
  }
  return out;
}

function repeated(raw: unknown, one: Sweep[], s: SessionLike): Sweep[] {
  const r = (raw as Obj).repeat;
  if (r === undefined) return one;
  if (!isObj(r)) return bad('"repeat" must be {count, dx, dy, dz}.');
  for (const k of Object.keys(r)) if (!["count", "dx", "dy", "dz"].includes(k)) bad(`"repeat" has no "${k}"; it takes count, dx, dy, dz.`);
  const count = r.count;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_SOLIDS) return bad(`"repeat.count" must be 1 to ${MAX_SOLIDS} (it includes the first one).`);
  const [x, y, z] = ["dx", "dy", "dz"].map((k) => (r[k] === undefined ? 0 : lengthArg(r[k], s.doc.units, `repeat.${k}`)));
  if (count > 1 && !x && !y && !z) bad('"repeat" needs dx, dy or dz.');
  return Array.from({ length: count }, (_, i) =>
    one.map((w) => {
      const [u, v, along] = w.axis === "x" ? [y, z, x] : w.axis === "y" ? [x, z, y] : [x, y, z];
      const move = (p: Vec2) => ({ x: p.x + u * i, y: p.y + v * i });
      return { ...w, outline: w.outline.map(move), ...(w.holes ? { holes: w.holes.map((h) => h.map(move)) } : {}), from: w.from + along * i };
    }),
  ).flat();
}

register({
  name: "draw.solids",
  summary:
    "A 3D-looking view of simple solids, for furniture and parts. x goes right, y goes back, z goes up. What hides what, the shading and the edges are worked out, so solids go in any order and may touch or cross. " +
    "Kinds: box {x, y, z = its left front bottom corner, w, d, h}; cylinder {x, y, z = centre of one end, r, length, axis: z (default), x or y}; " +
    "profile {points: [{x, z, via?}] seen from the front, y, d}; slab {points: [{x, y, via?}] seen from above, z, h}. " +
    "box and profile take board (thickness: makes it hollow and open at the front, like a shelf box) and back (colour of a back panel). All take color and repeat {count, dx, dy, dz}. " +
    "The result is flat shapes in one group, with the picture's lower left corner at `at`.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      solids: { type: "array", minItems: 1, maxItems: MAX_SOLIDS, items: { type: "object" } },
      at: { description: "Where the lower left corner of the picture goes: [x, y], \"x,y\" or {x, y}." },
      view: { enum: [...SOLID_VIEWS], description: "iso-right (default): isometric, showing the front, top and right side. front-right: the front undistorted, depth at half length. -left shows the left side." },
      edgeColor: { type: "string", description: "#rrggbb. Default #333333." },
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
      tags: { type: "array", items: { type: "string" } },
      scale: { type: "number", exclusiveMinimum: 0, description: "Size of the picture: 0.5 = half. Default 1." },
    },
    required: ["solids", "at"],
    additionalProperties: false,
  },
  run(s, a) {
    const at = pointArg(a.at, s.doc.units, "at");
    const view = (a.view ?? "iso-right") as SolidView;
    const k = (a.scale ?? 1) as number;
    const edge = colorOf(a.edgeColor, "edgeColor", "#333333");
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const tags = a.tags === undefined ? [] : tagsArg(a.tags);
    if (!Array.isArray(a.solids) || !a.solids.length) return bad('"solids" must be a list of solids.');
    const solids = a.solids.flatMap((raw, i) => {
      try {
        return repeated(raw, sweepsOf(raw, s), s);
      } catch (e) {
        if (e instanceof CommandError) throw new CommandError(e.code, `solids[${i}]: ${e.message}`, { index: i });
        throw e;
      }
    });
    if (solids.length > MAX_SOLIDS) bad(`At most ${MAX_SOLIDS} solids in one view, repeats and back panels included (this has ${solids.length}).`);
    const pic = drawSolids(solids, view);
    if (!pic.areas.length) throw new CommandError("no_result", "Nothing of these solids can be seen.");
    const all = pic.areas.flatMap((r) => r.outer);
    const minX = all.reduce((m, p) => Math.min(m, p.x), Infinity);
    const minY = all.reduce((m, p) => Math.min(m, p.y), Infinity);
    const maxX = all.reduce((m, p) => Math.max(m, p.x), -Infinity);
    const maxY = all.reduce((m, p) => Math.max(m, p.y), -Infinity);
    const place = (p: Vec2) => ({ x: at.x + (p.x - minX) * k, y: at.y + (p.y - minY) * k });
    if (typeof a.group === "string" && s.doc.entities.some((e) => e.groups?.includes(a.group as string))) throw new CommandError("bad_args", `A group with id "${a.group}" already exists.`, { id: a.group });
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    const make = (r: { outer: Vec2[]; holes: Vec2[][] }, style: Entity["style"]): Entity => ({
      id: newId(),
      layerId: layer.id,
      kind: "polyline",
      closed: true,
      points: r.outer.map(place),
      ...(r.holes.length ? { holes: r.holes.map((h) => h.map(place)) } : {}),
      style,
      groups: [group],
      ...(tags.length ? { tags } : {}),
    });
    const ents = [...pic.areas.map((r) => make(r, { fill: "solid", color: r.color, penWeight: 0.13 })), ...pic.edges.map((r) => make(r, { color: edge, penWeight: 0.25 }))];
    s.commit(addPatch(s.doc, "3D View", ents));
    // Where the front left bottom corner of the space (0, 0, 0) lands, to line other things up with it.
    return { group, created: ents.map((e) => e.id), bbox: [at.x, at.y, at.x + (maxX - minX) * k, at.y + (maxY - minY) * k], origin: Object.values(place({ x: 0, y: 0 })) };
  },
});
