// draw.flats: the flat pieces of a panel layout as the shop cuts them, with their fold lines.
import type { PolylineEntity } from "../../kernel/types";
import { MAX_FLATS, flatTypes, flatsFor, placeFlats } from "../../state/panelFlats";
import { flatPattern } from "../../kernel/flatPattern";
import { layoutPanels } from "../../kernel/panels";
import { CommandError, assertLayerWritable, layerByRef, pointArg, register } from "../registry";
import { newId } from "../session";
import { groupOf, panelsArg } from "./panels";
import { tagsArg } from "./tags";

const round = (n: number) => +n.toFixed(2);

register({
  name: "draw.flats",
  summary:
    "Flat patterns of a panel layout for the shop: every panel with a cut-out, a notch or a wrapped corner, and one plain panel for the rest, before the edges are folded. Each has its outline with the corners cut out, the edges to fold around windows, the 45 degree cuts at inside corners, the fold lines and router sizes; the corners are drawn larger beside them. " +
    `They follow the layout when it is changed with panels.edit. At most ${MAX_FLATS} are drawn. Left without a place they go on the sheet, or on a sheet of their own. The result has the outlines too, in mm from the lower left corner of the panel's face.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      layout: { type: "string", description: "Group id of a panel layout made by draw.panels, or any shape in it." },
      at: { description: "Lower left corner: [x, y], \"x,y\" or {x, y}. Best left out." },
      columns: { type: "integer", minimum: 1, maximum: 12, description: "Patterns side by side. Left out: as many as fit the sheet." },
      group: { type: "string", description: "Id for the group (generated when omitted)." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["layout"],
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    const of = panelsArg(s, a.layout);
    const layout = groupOf(of);
    if (flatsFor(s.doc, layout).length) throw new CommandError("bad_args", "This layout has flat patterns already. They follow it: change the layout with panels.edit.", { layout });
    const group = typeof a.group === "string" && a.group ? a.group : newId("g");
    if (s.doc.entities.some((e) => e.groups?.includes(group))) throw new CommandError("bad_args", `A group with id "${group}" already exists.`, { id: group });
    const at = a.at === undefined ? null : pointArg(a.at, s.doc.units, "at");
    const made = placeFlats(s.doc, s.index.ctx, of.layout, layout, at, { newId, layerId: layer.id, k: layer.scale || 1, groups: [group], tags: a.tags === undefined ? [] : tagsArg(a.tags) }, a.columns as number | undefined);
    s.commit(made.patch);
    const [corner] = (made.shapes[0] as PolylineEntity).points;
    const { types, left } = flatTypes(of.layout, s.doc.units);
    const patterns = types.map((t) => {
      const f = flatPattern(of.layout, t.panel);
      const ring = (r: { x: number; y: number }[]) => r.map((q) => [round(q.x), round(q.y)]);
      return { panel: t.mark, count: t.count, width: round(f.box.x1 - f.box.x0), height: round(f.box.y1 - f.box.y0), outline: ring(f.outer), ...(f.holes.length ? { holes: f.holes.map(ring) } : {}), folds: f.folds.map((l) => [...ring([l.a]), ...ring([l.b])]), ...(f.clash ? { clash: true } : {}) };
    });
    const deep = (of.layout.returns ?? []).reduce((t, r) => t + r, 0);
    // Between two folds there must be some face left to hold in the brake.
    const slivers = deep ? layoutPanels(of.layout, s.doc.units).types.filter((t) => Math.min(t.width, t.height) < 3 * deep) : [];
    const warnings = [...(slivers.length ? [`Too narrow to fold: ${slivers.slice(0, 8).map((t) => `${t.mark} (${round(t.width)} x ${round(t.height)} mm)`).join(", ")}${slivers.length > 8 ? " and more" : ""}, with edges folded back ${round(deep)} mm. Change the panel size or move the opening, so that no such strip is left.`] : []), ...(left.length ? [`Not drawn, too many for one set: ${left.map((t) => t.mark).join(", ")}. Lay the wall out in parts.`] : []), ...(patterns.some((p) => p.clash) ? [`Folded edges run into each other: ${patterns.filter((p) => p.clash).map((p) => p.panel).join(", ")}. Make the folded edges shallower or move a joint.`] : [])];
    return { group, at: [corner.x, corner.y], ...(made.sheet ? { sheet: made.sheet } : {}), created: made.shapes.map((e) => e.id), patterns, ...(warnings.length ? { warnings } : {}) };
  },
});
