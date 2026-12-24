// draw.sections and draw.fixings: a wall of a panel layout cut from top to bottom, and what holds its panels.
import { fixings, readFixing } from "../../kernel/fixings";
import { FRAMINGS } from "../../kernel/panelDetails";
import { type PanelCut, type PanelLayout, layoutPanels, readPanels, uprightOnly } from "../../kernel/panels";
import type { PanelView, PolylineEntity } from "../../kernel/types";
import { SECTION_FIELDS, missedCut, readSection, wallSection } from "../../kernel/wallSection";
import { type FoundView, VIEW_CHANGED, cutNames, placeView, usualCuts, viewAgain, viewOfPanels, viewStart, viewsFor } from "../../state/panelViews";
import type { Op } from "../../state/ops";
import { after, sheetRefs } from "../../state/sheetIndex";
import { redrawPanels } from "../../state/panels";
import { CommandError, assertLayerWritable, editableEntities, entityById, layerByRef, lengthArg, pointArg, register } from "../registry";
import { type SessionLike, newId } from "../session";
import { groupOf, panelsArg } from "./panels";
import { reading } from "./solids";
import { tagsArg } from "./tags";

const L = (description: string) => ({ description: `${description} mm or unit text.` });
const SECTION = {
  scale: { type: "number", description: "16 (default) draws 3/4\" = 1'-0\"; 1:20 in metric drawings." },
  insulation: L("Insulation outside the sheathing. Default: as in the layout's details, else 2\"."),
  sheathing: L("Thickness of the sheathing."),
  cavity: L("Phenolic: air behind the boards."),
  panel: L("Thickness of the panel."),
  framing: { enum: [...FRAMINGS] },
  studs: L("Depth of the studs. Default 6\"."),
  ground: L("How far the ground lies below the panels. Default 8\"."),
  spacing: L("Most from one girt or bracket to the next. Default 24\"."),
};
const FIXING = { spacing: L("Most from one clip, girt, rail or rivet to the next. Default 24\"; on a soffit 16\" for composite panels and 17 1/2\" for boards.") };
const PLACE = {
  at: { description: "Lower left corner: [x, y], \"x,y\" or {x, y}. Best left out." },
  group: { type: "string", description: "Id for the group (generated when omitted)." },
  layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
  tags: { type: "array", items: { type: "string" } },
};
const LAYOUT = { type: "string", description: "Group id of a panel layout made by draw.panels, or any shape in it." };

const settings = (s: SessionLike, a: Record<string, unknown>, set: PanelView): PanelView => {
  const len = (v: unknown, name: string) => lengthArg(v, s.doc.units, name);
  return reading("settings", () => (set.kind === "sections" ? { ...set, section: readSection(Object.fromEntries(SECTION_FIELDS.filter((k) => a[k] !== undefined).map((k) => [k, a[k]])), set.section!, len) } : { ...set, fixing: readFixing(a, set.fixing!, len) }));
};

function place(s: SessionLike, a: Record<string, unknown>, kind: PanelView["kind"], cutsArg?: unknown) {
  const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
  assertLayerWritable(layer);
  const of = panelsArg(s, a.layout);
  const id = groupOf(of);
  if (of.layout.system !== "composite" && of.layout.system !== "phenolic") throw new CommandError("bad_args", "This is drawn for composite and phenolic panels. Set the layout's system first, with panels.edit.", { layout: id });
  const only = kind === "sections" ? uprightOnly(of.layout) : null;
  if (only) throw new CommandError("bad_args", only, { layout: id });
  if (viewsFor(s.doc, id, kind).length) throw new CommandError("bad_args", `This layout has ${kind === "sections" ? "sections" : "a fastening layout"} already. They follow it: change the layout with panels.edit${kind === "sections" ? " (cuts says where the sections are)" : ""}, or the view with ${kind}.edit.`, { layout: id });
  const group = typeof a.group === "string" && a.group ? a.group : newId("g");
  if (s.doc.entities.some((e) => e.groups?.includes(group))) throw new CommandError("bad_args", `A group with id "${group}" already exists.`, { id: group });
  let layout: PanelLayout = of.layout;
  let before: Op[] = [];
  if (kind === "sections") {
    const given = cutsArg as { name?: string; x: unknown }[] | undefined;
    const xs = given?.map((c) => lengthArg(c.x, s.doc.units, "cuts.x")) ?? of.layout.cuts?.map((c) => c.x) ?? usualCuts(of.layout, s.doc.units);
    const free = cutNames(s.doc, xs.length);
    // Without names of their own they are numbered from left to right.
    if (given && !given.some((c) => c.name)) xs.sort((a, b) => a - b);
    const cuts: PanelCut[] = given || !of.layout.cuts ? xs.map((x, i) => ({ name: given?.[i].name ?? free[i], x })) : of.layout.cuts;
    // All of them at once, so that nobody has to come back for the next one.
    const { panels } = layoutPanels(of.layout, s.doc.units);
    const missed = cuts.flatMap((c) => missedCut(of.layout, panels, c.x, s.doc.units) ?? []);
    if (missed.length) throw new CommandError("bad_args", missed.join(" "), { argument: "cuts" });
    layout = reading("cuts", () => readPanels({ ...of.layout, cuts }));
    editableEntities(s, of.members.map((e) => e.id));
    before = reading("cuts", () => redrawPanels(s.doc, of, layout, newId)).patch.ops;
  }
  const set = settings(s, a, viewStart(s.doc, kind, layout, id));
  const at = a.at === undefined ? null : pointArg(a.at, s.doc.units, "at");
  const made = reading("layout", () => placeView(s.doc, s.index.ctx, set, at, { newId, layerId: layer.id, k: layer.scale || 1, groups: [group], tags: a.tags === undefined ? [] : tagsArg(a.tags) }, a.columns as number | undefined, before));
  // The marks on the elevation say at once on which sheet the sections are.
  const refs = kind === "sections" ? sheetRefs(after(s.doc, made.patch), s.index.ctx, newId) : null;
  s.commit(refs ? { ...made.patch, ops: [...made.patch.ops, ...refs.patch.ops] } : made.patch);
  const [corner] = (made.shapes[0] as PolylineEntity).points;
  return { set, result: { group, at: [corner.x, corner.y], ...(made.sheet ? { sheet: made.sheet } : {}), created: s.doc.entities.filter((e) => e.groups?.at(-1) === group).map((e) => e.id) } };
}

const toldSections = (s: SessionLike, set: PanelView) => ({ sections: (set.of.cuts ?? []).map((c) => ({ name: c.name, x: c.x, details: wallSection(set.of, set.section!, c.x, s.doc.units).marks.map((m) => m.letter) })) });
const toldFixings = (s: SessionLike, set: PanelView) => {
  const f = fixings(set.of, set.fixing!, s.doc.units);
  const kind = set.of.system === "phenolic" ? "rivets" : "clips";
  return { fasteners: f.holds, kind, length: Math.round(f.length), panels: f.panels.map((q) => ({ number: q.panel.mark, fasteners: q.holds.length })), ...(f.warnings.length ? { warnings: f.warnings } : {}) };
};

register({
  name: "draw.sections",
  summary:
    "Sections through the wall of a panel layout, from the foundation to the coping: the panels with their joints, what holds them, insulation, sheathing, framing, windows and doors, the floor, the ground and the roof, with heights, floor levels, callouts and the letters of the close-up details. The layout gets a cut line with a numbered circle for each. " +
    "Without cuts they go through the widest window, the widest door and a solid part. They follow the layout when it is changed with panels.edit. A level with \"roof\" in its name is where the roof deck goes. Left without a place they go on the sheet, or on a sheet of their own.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      layout: LAYOUT,
      cuts: { type: "array", minItems: 1, maxItems: 12, items: { type: "object", properties: { name: { type: "string", description: "Number of the section. Left out: the next free one." }, x: { description: "From the left end of the wall." } }, required: ["x"], additionalProperties: false } },
      ...SECTION,
      columns: { type: "integer", minimum: 1, maximum: 12, description: "Sections side by side. Left out: as many as fit the sheet." },
      ...PLACE,
    },
    required: ["layout"],
    additionalProperties: false,
  },
  run(s, a) {
    const { set, result } = place(s, a, "sections", a.cuts);
    return { ...result, ...toldSections(s, set) };
  },
});

register({
  name: "draw.fixings",
  summary:
    "The fastening layout of a panel layout: the wall seen flat with what holds every panel. Composite: girts and clips. Phenolic: upright rails and rivets, with the one fixed point of every board, and a drill pattern for each size of board. With counts and lengths. It covers slanted sides and soffits too. It is a proposal from the makers' usual limits, for an engineer to check. It follows the layout.",
  mutates: true,
  args: { type: "object", properties: { layout: LAYOUT, ...FIXING, ...PLACE }, required: ["layout"], additionalProperties: false },
  run(s, a) {
    const { set, result } = place(s, a, "fixings");
    return { ...result, ...toldFixings(s, set) };
  },
});

function viewArg(s: SessionLike, ref: unknown, kind: PanelView["kind"]): FoundView {
  const e = s.doc.entities.find((x) => x.groups?.at(-1) === ref) ?? entityById(s, String(ref));
  const v = viewOfPanels(s.doc, e);
  if (v === "changed") throw new CommandError("bad_args", VIEW_CHANGED, { id: ref });
  if (!v || v.set.kind !== kind) throw new CommandError("bad_args", `"${String(ref)}" was not made by draw.${kind}.`, { id: ref });
  return v;
}
for (const [kind, fields, words] of [["sections", SECTION, "Change sections made by draw.sections. Where the wall is cut belongs to the layout: panels.edit with cuts."], ["fixings", FIXING, "Change a fastening layout made by draw.fixings."]] as const)
  register({
    name: `${kind}.edit`,
    summary: `${words} It is drawn again where it stands. Give only what changes.`,
    mutates: true,
    args: { type: "object", properties: { id: { type: "string", description: "The group id, or the id of any shape in it." }, ...fields, ...(kind === "sections" ? { columns: { type: "integer", minimum: 1, maximum: 12 } } : {}) }, required: ["id"], additionalProperties: false },
    run(s, a) {
      const v = viewArg(s, a.id, kind);
      if (Object.keys(a).length < 2) {
        return {
          group: v.carrier.groups!.at(-1),
          ...(kind === "sections"
            ? { ...v.set.section, ...(v.set.columns ? { columns: v.set.columns } : {}), ...toldSections(s, v.set) }
            : { ...v.set.fixing, ...toldFixings(s, v.set) }),
        };
      }
      const set = { ...settings(s, a, v.set), ...(a.columns ? { columns: a.columns as number } : {}) };
      editableEntities(s, v.members.map((e) => e.id));
      const { shapes, layouts } = reading("settings", () => viewAgain(s.doc, v, set, newId));
      const ids = new Set(v.members.map((e) => e.id));
      const start = s.doc.entities.findIndex((e) => ids.has(e.id));
      const ops: Op[] = s.doc.entities.flatMap((entity, index): Op[] => (ids.has(entity.id) ? [{ op: "remove", entity, index }] : [])).reverse();
      ops.push(...shapes.map((entity, i): Op => ({ op: "add", entity, index: start + i })));
      if (layouts) ops.push({ op: "docProps", before: { layouts: s.doc.layouts }, after: { layouts } });
      s.commit({ label: "Change Panel View", ops });
      return { group: v.carrier.groups!.at(-1), created: shapes.map((e) => e.id), ...(kind === "sections" ? toldSections(s, set) : toldFixings(s, set)) };
    },
  });
