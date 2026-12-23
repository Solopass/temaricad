// draw.panels: a wall face divided into panels, numbered, with a table of their sizes.
// panels.info and panels.edit read and change it.
import { MATERIAL_IDS } from "../../kernel/materials";
import { ACROSS, PANEL_FIELDS, type PanelLayout, type PanelPicture, UP, readPanels, sizeText } from "../../kernel/panels";
import { addPatch } from "../../state/ops";
import { CHANGED, type FoundPanels, newPanels, panelTables, panelsOf, redrawPanels, wallFromShapes } from "../../state/panels";
import { CommandError, assertLayerWritable, editableEntities, entityById, layerByRef, lengthArg, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { reading } from "./solids";
import { tagsArg } from "./tags";

const L = (description: string) => ({ description: `${description} mm or unit text.` });
const FIELDS = {
  width: L("Width of the wall."),
  height: L("Height of the wall."),
  panelWidth: L("Width of a full panel: its face, without the joint. With even: the widest allowed."),
  panelHeight: L("Height of a full panel. With even: the tallest allowed."),
  joint: L("Space between two panels. Default 1/2\"."),
  edge: L("Space between the panels and the edges of the wall. Default 0."),
  gap: L("Space between the panels and an opening. Default: the joint."),
  across: { enum: [...ACROSS], description: "left (default): full panels from the left, the cut one at the right; right: the other way round; center: equal cut panels at both ends, never slivers; even: all the same width." },
  up: { enum: [...UP], description: "The same for the height: bottom (default), top, center or even." },
  columns: { type: "array", description: "Widths of the first columns from the left, when they differ; full panels follow. Only with across: left." },
  rows: { type: "array", description: "Heights of the first rows from the bottom; full panels follow. Only with up: bottom." },
  around: { enum: ["notch", "joints"], description: "notch (default): panels are cut around openings. joints: joints run along the sides of every opening, so all panels stay rectangles." },
  openings: { type: "array", items: { type: "object" }, description: "Windows and doors: [{x, y, width, height, name}]. x and y of the lower left corner, from the lower left corner of the wall." },
  numbers: { enum: ["same", "each"], description: "same (default): panels of one size and shape share a number. each: every panel has its own." },
  prefix: { type: "string", description: "Put before every number, e.g. \"A-\"." },
  start: { type: "integer", minimum: 0, description: "First number. Default 1." },
  sizes: { type: "boolean", description: "Write the size under each number." },
  dims: { type: "boolean", description: "false leaves out the dimensions, which run from joint to joint." },
  color: { type: "string", description: "Colour of the panels, #rrggbb." },
  material: { enum: [...MATERIAL_IDS], description: "Material of the panels." },
  textHeight: { type: "number", exclusiveMinimum: 0, description: "Height of the numbers, paper mm. Default 3. They shrink to fit small panels." },
};

const pick = (a: Record<string, unknown>) => Object.fromEntries(PANEL_FIELDS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
const read = (s: SessionLike, raw: unknown) => reading("panels", () => readPanels(raw, (v, name) => lengthArg(v, s.doc.units, name)));

/** The list of panels, in mm and as the table writes them. */
const told = (s: SessionLike, pic: PanelPicture) => ({
  count: pic.panels.length,
  panels: pic.types.map((t) => ({ number: t.mark, count: t.count, width: t.width, height: t.height, size: `${sizeText(t.width, s.doc.units)} x ${sizeText(t.height, s.doc.units)}`, area: t.area, ...(t.cuts?.length ? { cutOuts: t.cuts } : {}), ...(t.cuts ? {} : { seeDrawing: true }) })),
  ...(pic.warnings.length ? { warnings: pic.warnings } : {}),
});

register({
  name: "draw.panels",
  summary:
    "A wall face seen flat, divided into panels with joints between them, as on a layout sheet for wall panels. The program places the panels, cuts them at the edges and around openings, numbers them, and makes a table of numbers, counts and sizes. " +
    "Give width and height, or from: shapes already drawn (the largest is the wall, the ones inside it are windows and doors). Change it later with panels.edit; the numbers and the table follow.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      at: { description: "Where the lower left corner of the wall goes: [x, y], \"x,y\" or {x, y}. With from: where the wall is." },
      from: { type: "array", minItems: 1, items: { type: "string" }, description: "Ids of the outline of a wall and what is in it." },
      ...FIELDS,
      table: { type: "boolean", description: "false leaves out the table. It goes to the right of the wall and can be moved." },
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["panelWidth", "panelHeight"],
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const drawn = a.from === undefined ? undefined : reading("from", () => wallFromShapes((a.from as string[]).map((id) => entityById(s, id)), s.index.ctx));
    if (!drawn && a.at === undefined) throw new CommandError("bad_args", 'Give "at", or "from" to use shapes already drawn.', { argument: "at" });
    const { at: drawnAt, ...wall } = drawn ?? {};
    const at = a.at === undefined ? drawnAt! : pointArg(a.at, s.doc.units, "at");
    const p = read(s, { joint: 12.7, ...wall, ...pick(a) });
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    if (s.doc.entities.some((e) => e.groups?.includes(group))) throw new CommandError("bad_args", `A group with id "${group}" already exists.`, { id: group });
    const made = reading("panels", () => newPanels(s.doc, p, at, { newId, layerId: layer.id, k: layer.scale || 1, groups: [group], tags: a.tags === undefined ? [] : tagsArg(a.tags) }, a.table !== false));
    s.commit(addPatch(s.doc, "Panel Layout", [...made.shapes, ...made.table]));
    return { group, ...(made.table.length ? { table: made.table[0].groups![0] } : {}), created: [...made.shapes, ...made.table].map((e) => e.id), ...told(s, made.pic) };
  },
});

function panelsArg(s: SessionLike, ref: unknown): FoundPanels {
  const e = s.doc.entities.find((x) => x.groups?.at(-1) === ref) ?? s.doc.entities.find((x) => x.groups?.includes(ref as string) && panelsOf(s.doc, x)) ?? entityById(s, String(ref));
  // Its table stands for the layout too.
  const listed = s.doc.entities.find((x) => x.kind === "text" && x.table?.panels && x.groups?.at(-1) === e.groups?.at(-1));
  const of = listed?.kind === "text" ? s.doc.entities.find((x) => x.groups?.at(-1) === listed.table!.panels) : undefined;
  const v = panelsOf(s.doc, of ?? e);
  if (!v) throw new CommandError("bad_args", `"${String(ref)}" is not a panel layout made by draw.panels.`, { id: ref });
  if (v === "changed") throw new CommandError("bad_args", CHANGED, { id: ref });
  return v;
}
const ID = { type: "string", description: "The layout's group id, or the id of any shape in it or its table." };
const groupOf = (v: FoundPanels) => v.carrier.groups!.at(-1)!;

register({
  name: "panels.info",
  summary: "What a panel layout is made from (mm), and its list of panels with exact sizes.",
  mutates: false,
  args: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const v = panelsArg(s, a.id);
    // Drawn as a new one would be: nothing is put in the drawing.
    const { pic } = newPanels(s.doc, v.layout, { x: 0, y: 0 }, { newId, layerId: v.carrier.layerId, k: 1, groups: ["g"] }, false);
    const { panels, ...rest } = told(s, pic);
    return { group: groupOf(v), at: [v.place.e, v.place.f], layout: v.layout, tables: panelTables(s.doc, groupOf(v)).map((t) => t.carrier.groups!.at(-1)), ...rest, panels };
  },
});

register({
  name: "panels.edit",
  summary: "Change a panel layout made by draw.panels and draw it again where it stands, with its table. Give only what changes, as in draw.panels; null takes a setting off. openings, columns and rows replace the whole list. Panels are numbered again. Words typed into the table by hand are replaced; its place and look stay.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      id: ID,
      ...Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [k, "type" in v ? { ...v, type: [v.type, "null"] } : "enum" in v ? { ...v, enum: [...v.enum, null] } : v])),
      table: { type: "boolean", description: "false removes its table, true adds one." },
    },
    required: ["id"],
    additionalProperties: false,
  },
  run(s, a) {
    const v = panelsArg(s, a.id);
    const change = pick(a);
    if (!Object.keys(change).length && a.table === undefined) throw new CommandError("bad_args", "Give something to change.");
    const next: Record<string, unknown> = { ...v.layout, ...change };
    for (const [k, x] of Object.entries(next)) if (x === null) k === "joint" ? (next[k] = 12.7) : delete next[k];
    const p: PanelLayout = read(s, next);
    editableEntities(s, [...v.members, ...panelTables(s.doc, groupOf(v)).flatMap((t) => t.members)].map((e) => e.id));
    const r = reading("panels", () => redrawPanels(s.doc, v, p, newId, a.table as boolean | undefined));
    s.commit(r.patch);
    return { group: groupOf(v), created: r.shapes.map((e) => e.id), tables: r.tables, ...told(s, r.pic) };
  },
});
