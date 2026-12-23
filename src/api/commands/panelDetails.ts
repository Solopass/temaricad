// draw.details: close-up sections of how wall panels meet and attach. details.info and details.edit read and change them.
import { DETAIL_FIELDS, DETAIL_KINDS, DETAIL_SYSTEMS, DETAIL_TITLES, FRAMINGS, JOINT_FILLS, type PanelDetails, detailDefaults, detailLetter, readDetails } from "../../kernel/panelDetails";
import type { PolylineEntity } from "../../kernel/types";
import { DETAILS_CHANGED, type FoundDetails, detailsFor, detailsOf, detailsOfLayout, placeDetails, redrawDetails } from "../../state/panelDetails";
import { redrawPanels } from "../../state/panels";
import { CommandError, assertLayerWritable, editableEntities, entityById, layerByRef, lengthArg, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { groupOf, panelsArg } from "./panels";
import { reading } from "./solids";
import { tagsArg } from "./tags";

const L = (description: string) => ({ description: `${description} mm or unit text.` });
const FIELDS = {
  system: { enum: [...DETAIL_SYSTEMS], description: "composite (default): panels with folded edges on clips and girts. phenolic: boards riveted to upright rails, with air behind them." },
  details: { type: "array", minItems: 1, items: { enum: [...DETAIL_KINDS] }, description: `Which ones: ${DETAIL_KINDS.map((k) => `${k} (${detailLetter(k)}, ${DETAIL_TITLES[k].toLowerCase()})`).join(", ")}. Default: all, or those the layout has a place for.` },
  joint: L("Space between two panels."),
  returns: { type: "array", maxItems: 2, items: {}, description: "Composite: depth of the edges folded back, one fold or two." },
  panel: L("Thickness of the panel. Default 4 mm for composite, 10 mm for phenolic."),
  fill: { enum: [...JOINT_FILLS], description: "Composite joints. strip (default): a filler strip, not sealed, so the joint drains. sealant: sealant on backer rod." },
  insulation: L("Insulation outside the sheathing. 0 for none. Default 2\"."),
  sheathing: L("Sheathing. Default 5/8\"."),
  cavity: L("Phenolic: air behind the boards, at least 20 mm. Default 1\"."),
  framing: { enum: [...FRAMINGS] },
  wrap: L("Composite: the panel at an outside corner goes this far around it, in one piece. Left out: two panels meet there."),
  scale: { type: "number", minimum: 0.5, maximum: 20, description: "2 (default) draws at half size on paper (6\" = 1'-0\"), 4 at a quarter." },
  columns: { type: "integer", minimum: 1, maximum: 8, description: "Details side by side. Left out: as many as fit the sheet." },
  color: { type: "string", description: "Colour of the panels, #rrggbb." },
  name: { type: "string", description: "Name of the wall, for the title." },
};
const pick = (a: Record<string, unknown>) => Object.fromEntries(DETAIL_FIELDS.filter((k) => k !== "layout" && k !== "widest" && k !== "joints" && a[k] !== undefined).map((k) => [k, a[k]]));
const read = (s: SessionLike, raw: unknown, base: PanelDetails) => reading("details", () => readDetails(raw, base, (v, name) => lengthArg(v, s.doc.units, name)));
const told = (p: PanelDetails) => ({ details: p.details.map((k) => ({ letter: detailLetter(k), kind: k, title: DETAIL_TITLES[k] })) });

register({
  name: "draw.details",
  summary:
    "Close-up sections of how wall panels meet and attach: the joints, the bottom and top of the wall, corners, windows and doors, with callouts and notes. layout: the group id of a panel layout, whose panels, joint and folds they take and follow; it also gets their letters in circles. " +
    "They show the general arrangement. What an engineer has to decide is marked with a star, and the maker's own parts replace the ones drawn. Left without a place they go on the sheet, or on a sheet of their own when there is no room. Change them with details.edit.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      layout: { type: "string", description: "Group id of a panel layout made by draw.panels, or any shape in it." },
      at: { description: "Lower left corner: [x, y], \"x,y\" or {x, y}. Best left out." },
      ...FIELDS,
      marks: { type: "boolean", description: "false leaves the letters off the layout." },
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
      tags: { type: "array", items: { type: "string" } },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const of = a.layout === undefined ? null : panelsArg(s, a.layout);
    const layout = of && groupOf(of);
    if (layout && detailsFor(s.doc, layout).length) throw new CommandError("bad_args", "This layout has details already. Change them with details.edit.", { layout });
    const system = a.system === "phenolic" ? "phenolic" : "composite";
    const base = of ? reading("layout", () => detailsOfLayout(of.layout, layout!, s.doc.units)) : detailDefaults(system, s.doc.units);
    if (!base) throw new CommandError("bad_args", "Details are drawn for composite and phenolic panels. Set the layout's system first, with panels.edit.", { layout });
    if (of && a.system !== undefined && a.system !== base.system) throw new CommandError("bad_args", `The layout has ${base.system} panels. Change that with panels.edit.`, { argument: "system" });
    const p = read(s, pick(a), base);
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    if (s.doc.entities.some((e) => e.groups?.includes(group))) throw new CommandError("bad_args", `A group with id "${group}" already exists.`, { id: group });
    let before: ReturnType<typeof redrawPanels> | null = null;
    if (of && a.marks !== false) {
      editableEntities(s, of.members.map((e) => e.id));
      before = reading("layout", () => redrawPanels(s.doc, of, { ...of.layout, marks: p.details.map(detailLetter).join("") }, newId));
    }
    const at = a.at === undefined ? null : pointArg(a.at, s.doc.units, "at");
    const made = placeDetails(s.doc, s.index.ctx, p, at, { newId, layerId: layer.id, k: layer.scale || 1, groups: [group], tags: a.tags === undefined ? [] : tagsArg(a.tags) }, a.columns !== undefined, before?.patch.ops);
    s.commit(made.patch);
    const [corner] = (made.shapes[0] as PolylineEntity).points;
    return { group, at: [corner.x, corner.y], ...(made.sheet ? { sheet: made.sheet } : {}), created: made.shapes.map((e) => e.id), ...told(p) };
  },
});

function detailsArg(s: SessionLike, ref: unknown): FoundDetails {
  const e = s.doc.entities.find((x) => x.groups?.at(-1) === ref) ?? entityById(s, String(ref));
  const v = detailsOf(s.doc, e);
  if (!v) throw new CommandError("bad_args", `"${String(ref)}" is not a set of panel details made by draw.details.`, { id: ref });
  if (v === "changed") throw new CommandError("bad_args", DETAILS_CHANGED, { id: ref });
  return v;
}
const ID = { type: "string", description: "The set's group id, or the id of any shape in it." };

register({
  name: "details.info",
  summary: "What a set of panel details is made from (mm).",
  mutates: false,
  args: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const v = detailsArg(s, a.id);
    return { group: v.carrier.groups!.at(-1), at: [v.place.e, v.place.f], settings: v.spec, ...told(v.spec) };
  },
});

register({
  name: "details.edit",
  summary: "Change a set of panel details made by draw.details and draw it again where it stands. Give only what changes. For a set that belongs to a panel layout, change the kind of panel, the joint and the folds with panels.edit; the set follows.",
  mutates: true,
  args: { type: "object", properties: { id: ID, ...FIELDS }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const v = detailsArg(s, a.id);
    const change = pick(a);
    if (!Object.keys(change).length) throw new CommandError("bad_args", "Give something to change.");
    if (v.spec.layout && s.doc.entities.some((e) => e.groups?.includes(v.spec.layout!))) {
      const own = ["system", "joint", "returns", "wrap"].find((k) => change[k] !== undefined);
      if (own) throw new CommandError("bad_args", `These details follow their panel layout. Change "${own}" there, with panels.edit.`, { argument: own });
    }
    // Another kind of panel brings its own sizes.
    const { panel: _p, joint: _j, returns: _r, ...kept } = v.spec;
    const p = a.system !== undefined && a.system !== v.spec.system ? read(s, { ...kept, ...change }, detailDefaults(a.system as PanelDetails["system"], s.doc.units)) : read(s, change, v.spec);
    editableEntities(s, v.members.map((e) => e.id));
    const r = redrawDetails(s.doc, v, p, newId);
    s.commit(r.patch);
    return { group: v.carrier.groups!.at(-1), created: r.shapes.map((e) => e.id), ...told(p) };
  },
});
