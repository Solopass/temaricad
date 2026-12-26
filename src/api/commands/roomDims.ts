// draw.roomDims: the width and length of every room of a floor plan (state/roomDims).
import type { WallEntity } from "../../kernel/types";
import { planWalls } from "../../state/planDims";
import { ROOM_DIMS, roomDimNotes, roomDims } from "../../state/roomDims";
import { CommandError, assertLayerWritable, entityById, idsArg, layerByRef, register } from "../registry";
import { newId } from "../session";

register({
  name: "draw.roomDims",
  summary:
    `Dimension the inside of a floor plan: the width and the length of every room between the faces of its walls, on lines that keep clear of room names, doors and furniture. A size between the same two walls is given once, also when two rooms share it, and one that another dimension shows already is left out. Rooms with a corner cut out get all their widths and lengths. The outside is draw.planDims. The dimensions are called "${ROOM_DIMS}"; calling it again after a change replaces them. Doors inside are not measured.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      ids: { type: "array", items: { type: "string" }, minItems: 1, description: "Only the building that these walls make. Default: every building in the drawing." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer === undefined ? s.doc.activeLayerId : a.layer);
    assertLayerWritable(layer);
    let walls: WallEntity[] | undefined;
    if (a.ids !== undefined) {
      const picked = new Set(idsArg(a.ids, "ids").map((id) => entityById(s, id)).filter((e): e is WallEntity => e.kind === "wall").map((e) => e.id));
      if (!picked.size) throw new CommandError("bad_args", '"ids" has no walls in it.', { argument: "ids" });
      walls = planWalls(s.doc).filter((w) => picked.has(w.id));
    }
    const r = roomDims(s.doc, s.index.ctx, { layer, newId, ...(walls ? { walls } : {}) });
    if (!r.rooms && !r.replaced) throw new CommandError("no_result", "There are no rooms to dimension: it needs walls that touch each other and close around a space. Lines and rectangles are not walls.");
    const notes = roomDimNotes(r);
    if (!r.ops.length) throw new CommandError("no_result", notes[0] ?? "All sizes of these rooms are dimensioned already.");
    s.commit({ label: "Room Dimensions", ops: r.ops });
    return { created: r.made.map((d) => d.id), name: ROOM_DIMS, rooms: r.rooms, ...(r.replaced ? { replaced: r.replaced } : {}), ...(r.wholeMm ? { numbers: "whole mm, without the unit" } : {}), ...(notes.length ? { notes } : {}) };
  },
});
