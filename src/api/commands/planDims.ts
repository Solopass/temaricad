// draw.planDims: all the outside dimensions of a floor plan in one step (kernel/planDims, state/planDims).
import { PLAN_SIDES } from "../../kernel/planDims";
import type { WallEntity } from "../../kernel/types";
import { PLAN_DIMS, boxOfDims, planDims, planNotes, planWalls } from "../../state/planDims";
import { CommandError, assertLayerWritable, entityById, idsArg, layerByRef, register } from "../registry";
import { newId } from "../session";

const r1 = (v: number) => Math.round(v * 10) / 10;

register({
  name: "draw.planDims",
  summary:
    `Dimension the outside of a floor plan the way architects do: next to the building a string to the doors and windows, then one to the inner walls and the steps of the outside, and farthest out the whole length and width. It works from the walls, keeps clear of what stands beside the building, and measures nothing twice. The dimensions are called "${PLAN_DIMS}"; calling it again after a change replaces them. Doors and windows inside, around a courtyard and in slanted walls are left out (openingsLeftOut counts them). The first dimensions of a drawing in mm are written as whole mm without the unit.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      ids: { type: "array", items: { type: "string" }, minItems: 1, description: "Only the building that these walls make. Default: every building in the drawing." },
      openings: { enum: ["center", "edges"], description: "Dimension doors and windows to their middle or to both edges. Default: the middle in feet and inches, as for framed walls, and the edges in metric drawings." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer === undefined ? s.doc.activeLayerId : a.layer);
    assertLayerWritable(layer);
    let walls = planWalls(s.doc);
    if (a.ids !== undefined) {
      const picked = new Set(idsArg(a.ids, "ids").map((id) => entityById(s, id)).filter((e): e is WallEntity => e.kind === "wall").map((e) => e.id));
      if (!picked.size) throw new CommandError("bad_args", '"ids" has no walls in it.', { argument: "ids" });
      walls = walls.filter((w) => picked.has(w.id));
    }
    const r = planDims(s.doc, s.index.ctx, walls, { layer, openings: a.openings as "center" | "edges" | undefined, newId });
    if (!r.buildings.length) throw new CommandError("no_result", `There is no floor plan to dimension${a.ids === undefined ? "" : " in these ids"}: it needs at least three walls that touch each other and stand around a space. Lines and rectangles are not walls.`);
    if (!r.made.length) throw new CommandError("no_result", "The whole length and width are dimensioned already, and there are no openings or inner walls to add.");
    s.commit({ label: "Plan Dimensions", ops: r.ops });
    const box = boxOfDims(r, s.index.ctx);
    const sides = Object.fromEntries(PLAN_SIDES.map((side) => [side, [...new Set(r.buildings.flatMap((b) => b.strings.filter((x) => x.side === side).map((x) => x.kind)))]]));
    return {
      created: r.made.map((d) => d.id),
      name: PLAN_DIMS,
      ...(r.replaced ? { replaced: r.replaced } : {}),
      ...(r.buildings.length > 1 ? { buildings: r.buildings.length } : {}),
      sides,
      openings: r.buildings.reduce((n, b) => n + b.measured, 0),
      openingsLeftOut: r.buildings.reduce((n, b) => n + b.leftOut, 0),
      ...(r.wholeMm ? { numbers: "whole mm, without the unit" } : {}),
      ...(box ? { bbox: { minX: r1(box.minX), minY: r1(box.minY), maxX: r1(box.maxX), maxY: r1(box.maxY) } } : {}),
      ...(planNotes(r).length ? { notes: planNotes(r) } : {}),
    };
  },
});
