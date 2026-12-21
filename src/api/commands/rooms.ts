// Associative room tags: a name plus the net floor area of the region around a point.
// The label is recomputed by the session after every change, so it follows the walls.
import type { RoomTag, TextEntity } from "../../kernel/types";
import { formatRoomArea } from "../../kernel/units";
import { addPatch, replacePatch } from "../../state/ops";
import { isRoomTag, roomArea, roomLabel } from "../../state/roomTags";
import { CommandError, assertLayerWritable, editableEntities, pointArg, register } from "../registry";
import { type SessionLike } from "../session";
import { idArg } from "./draw";
import { tagsArg } from "./tags";

const POINT = { description: "[x, y], \"x,y\" or {x, y}; each coordinate is mm or unit text." };

function nameArg(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new CommandError("bad_args", '"name" must be a non-empty string.', { argument: "name" });
  return v.trim();
}

register({
  name: "room.tag",
  summary:
    "Label the closed room around a point with its name and net floor area. The tag is associative: its area is recomputed whenever walls or other boundaries change (one undo step). Fails with no_result when the point is not enclosed. `at` is inside the room; the label sits there unless `labelAt` is given.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      name: { type: "string", description: 'Room name, e.g. "LIVING".' },
      at: { ...POINT, description: "A point inside the room (the region is traced from here)." },
      labelAt: { ...POINT, description: "Where the label is centred, if not at `at`. Moving the label later moves the traced point with it." },
      showArea: { type: "boolean", description: "Show the area under the name. Default true." },
      height: { type: "number", exclusiveMinimum: 0, description: "Text height in paper mm. Default 3." },
      id: { type: "string" },
      layer: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["name", "at"],
    additionalProperties: false,
  },
  run(s, a) {
    const name = nameArg(a.name);
    const at = pointArg(a.at, s.doc.units, "at");
    if (roomArea(at, s.doc, s.index.ctx) === undefined) throw new CommandError("no_result", "That point is not inside a closed room. Close the gaps in the walls or pick another point.", { argument: "at" });
    const height = a.height === undefined ? 3 : a.height;
    if (typeof height !== "number" || !Number.isFinite(height) || !(height > 0)) throw new CommandError("bad_args", '"height" must be a finite number greater than zero.', { argument: "height" });
    if (a.showArea !== undefined && typeof a.showArea !== "boolean") throw new CommandError("bad_args", '"showArea" must be true or false.', { argument: "showArea" });
    const layer = a.layer === undefined ? s.doc.layers.find((l) => l.id === s.doc.activeLayerId) : s.doc.layers.find((l) => l.id === a.layer || l.name === a.layer);
    if (!layer) throw new CommandError("not_found", `No layer "${String(a.layer)}".`, { layer: a.layer });
    assertLayerWritable(layer);
    const id = idArg(a.id);
    if (s.doc.entities.some((e) => e.id === id)) throw new CommandError("bad_args", `An entity with id "${id}" already exists.`, { id });
    const room: RoomTag = { name, seed: at, showArea: a.showArea === false ? false : true };
    const e: TextEntity = { id, layerId: layer.id, kind: "text", position: a.labelAt === undefined ? at : pointArg(a.labelAt, s.doc.units, "labelAt"), text: name, height, rotation: 0, align: "center", room };
    if (a.tags !== undefined) {
      const tags = tagsArg(a.tags);
      if (tags.length) e.tags = tags;
    }
    s.commit(addPatch(s.doc, "Room Tag", [e]));
    return describe(s, id);
  },
});

function describe(s: SessionLike, id: string) {
  const e = s.doc.entities.find((x) => x.id === id);
  if (!e || !isRoomTag(e)) throw new CommandError("not_found", `No room tag "${id}".`, { id });
  return { id, name: e.room.name, area: e.room.area ?? null, areaText: e.room.area === undefined ? null : formatRoomArea(e.room.area, s.doc.units), text: e.text, seed: [e.room.seed.x, e.room.seed.y] };
}

register({
  name: "room.update",
  summary: "Change a room tag's name, whether it shows the area, or the point its region is traced from.",
  mutates: true,
  args: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, showArea: { type: "boolean" }, at: POINT }, required: ["id"], additionalProperties: false },
  run(s, a) {
    const [e] = editableEntities(s, [String(a.id)], "id");
    if (!isRoomTag(e)) throw new CommandError("bad_args", `"${e.id}" is not a room tag.`, { id: e.id });
    const room: RoomTag = { ...e.room };
    if (a.name !== undefined) room.name = nameArg(a.name);
    if (a.showArea !== undefined) {
      if (typeof a.showArea !== "boolean") throw new CommandError("bad_args", '"showArea" must be true or false.', { argument: "showArea" });
      room.showArea = a.showArea;
    }
    if (a.at !== undefined) room.seed = pointArg(a.at, s.doc.units, "at");
    const after = { ...e, room, text: roomLabel(room, room.area, s.doc.units) };
    if (JSON.stringify(e.room) !== JSON.stringify(room) || e.text !== after.text) s.commit(replacePatch("Room Tag", [[e, after]]));
    return describe(s, e.id);
  },
});

register({
  name: "room.list",
  summary: "List the room tags with their names and current net areas (mm² and in the drawing's units).",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => ({ rooms: s.doc.entities.filter(isRoomTag).map((e) => describe(s, e.id)) }),
});

