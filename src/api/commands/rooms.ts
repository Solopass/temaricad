// Associative room tags: a name plus the net floor area of the region around a point.
// The label is recomputed by the session after every change, so it follows the walls.
import type { RoomTag, TextEntity, WallEntity } from "../../kernel/types";
import { formatRoomArea } from "../../kernel/units";
import { wallStyleRef } from "../../kernel/wallStyles";
import { addPatch, replacePatch } from "../../state/ops";
import { doorProblems, labelProblems } from "../../state/doorSwing";
import { roomProblems } from "../../state/roomCheck";
import { isRoomTag, roomArea, roomBoundaries, roomLabel, roomSize } from "../../state/roomTags";
import { type RoomBox, RoomPlanError, SIDES, planRoomWalls } from "../../state/roomWalls";
import { CommandError, assertLayerWritable, editableEntities, lengthArg, pointArg, register } from "../registry";
import { type SessionLike } from "../session";
import { newId } from "../session";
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
  const size = roomSize(e.room.seed, s.doc, s.index.ctx);
  return { id, name: e.room.name, ...(size ? { [size.rectangle ? "inside" : "overall"]: [size.width, size.height] } : {}), area: e.room.area ?? null, areaText: e.room.area === undefined ? null : formatRoomArea(e.room.area, s.doc.units), text: e.text, seed: [e.room.seed.x, e.room.seed.y] };
}

register({
  name: "room.update",
  summary: "Change a room tag's name, whether it shows the area, or the point its region is traced from.",
  mutates: true,
  args: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, showArea: { type: "boolean" }, at: POINT, labelAt: { ...POINT, description: "Where the label goes. It stays where it is when left out." } }, required: ["id"], additionalProperties: false },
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
    const after = { ...e, room, text: roomLabel(room, room.area, s.doc.units), ...(a.labelAt === undefined ? {} : { position: pointArg(a.labelAt, s.doc.units, "labelAt") }) };
    if (after.position.x !== e.position.x || after.position.y !== e.position.y || JSON.stringify(e.room) !== JSON.stringify(room) || e.text !== after.text) s.commit(replacePatch("Room Tag", [[e, after]]));
    return describe(s, e.id);
  },
});

register({
  name: "room.list",
  summary: "List the room tags with their names, size between the walls (`inside` [width, height], or `overall` when the room is not a rectangle) and current net areas (mm² and in the drawing's units).",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run: (s) => ({ rooms: s.doc.entities.filter(isRoomTag).map((e) => describe(s, e.id)) }),
});


const LENGTH = { description: "mm number or unit text." };

register({
  name: "room.add",
  summary:
    "Build rooms from their inside size: the walls are placed around them. x and y are the inside lower left corner. The space left between two rooms (up to 600 mm) becomes one wall between them, so leave the thickness you want there; sides that face no other room get an outside wall of `thickness`, or of the wall style given. Walls already drawn along a side are used, not doubled. A room with a name gets a room tag. One undo step.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      rooms: { type: "array", items: { type: "object" }, description: "[{x, y, width, height, name?}], the space between the wall faces." },
      thickness: { ...LENGTH, description: "Outside wall thickness. Needed unless style is given, which sets it." },
      style: { type: "string", description: "Built-in wall style for the outside walls (see wall.styles)." },
      height: { type: "number", exclusiveMinimum: 0, description: "Text height of the names in paper mm. Default 3." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
    },
    required: ["rooms"],
    additionalProperties: false,
  },
  run(s, a) {
    const u = s.doc.units;
    const raw = a.rooms as unknown[];
    if (!raw.length || raw.length > 100) throw new CommandError("bad_args", '"rooms" must have 1 to 100 rooms.', { argument: "rooms" });
    const names: (string | undefined)[] = [];
    const rooms = raw.map((v, i): RoomBox => {
      const at = `rooms[${i}]`;
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new CommandError("bad_args", `${at} must be an object.`, { argument: "rooms" });
      const o = v as Record<string, unknown>;
      for (const k of Object.keys(o)) if (!["x", "y", "width", "height", "name"].includes(k)) throw new CommandError("bad_args", `${at}: unknown field "${k}".`, { argument: "rooms" });
      const [x, y, width, height] = ["x", "y", "width", "height"].map((k) => lengthArg(o[k], u, `${at}.${k}`));
      if (!(width >= 100 && height >= 100)) throw new CommandError("bad_args", `${at}: width and height must be at least 100 mm.`, { argument: "rooms" });
      names.push(o.name === undefined ? undefined : nameArg(o.name));
      return { name: names[i] ? `"${names[i]}"` : `room ${i + 1}`, x, y, width, height };
    });
    const style = a.style === undefined ? undefined : wallStyleRef(String(a.style));
    if (a.style !== undefined && !style) throw new CommandError("not_found", `No wall style "${String(a.style)}". See wall.styles.`, { style: a.style });
    if (!style && a.thickness === undefined) throw new CommandError("bad_args", 'Give "thickness" or "style" for the outside walls.', { argument: "thickness" });
    const thickness = style ? style.layers.reduce((t, l) => t + l.thickness, 0) : lengthArg(a.thickness, u, "thickness");
    if (!(thickness > 0)) throw new CommandError("bad_args", '"thickness" must be greater than zero.', { argument: "thickness" });
    const layer = a.layer === undefined ? s.doc.layers.find((l) => l.id === s.doc.activeLayerId) : s.doc.layers.find((l) => l.id === a.layer || l.name === a.layer);
    if (!layer) throw new CommandError("not_found", `No layer "${String(a.layer)}".`, { layer: a.layer });
    assertLayerWritable(layer);

    const there = roomBoundaries(s.doc).filter((e): e is WallEntity => e.kind === "wall");
    let plan;
    try {
      plan = planRoomWalls(rooms, thickness, there);
    } catch (e) {
      if (e instanceof RoomPlanError) throw new CommandError("bad_args", e.message, { argument: "rooms" });
      throw e;
    }
    const walls = plan.walls.map((w): WallEntity => ({
      id: newId(), layerId: layer.id, kind: "wall", a: w.a, b: w.b, thickness: w.thickness, justify: w.justify,
      ...(w.outside && style ? { assembly: { name: style.name, layers: style.layers.map((l) => ({ ...l })) } } : {}),
    }));
    // The rooms must come out as asked. This catches layouts the rules above don't foresee, before anything is drawn.
    const trial = { layers: s.doc.layers, entities: [...there, ...walls] };
    const middle = (r: RoomBox) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    for (const r of rooms) {
      const size = roomSize(middle(r), trial);
      if (!size?.rectangle || Math.abs(size.width - r.width) > 1 || Math.abs(size.height - r.height) > 1)
        throw new CommandError("no_result", `The walls round ${r.name} would not close to its inside size: another room or wall is too close to one of its corners. Line the rooms up, or draw this part with single walls.`, { argument: "rooms" });
    }
    const tags = rooms.flatMap((r, i): TextEntity[] => {
      const name = names[i];
      return name ? [{ id: newId(), layerId: layer.id, kind: "text", position: middle(r), text: name, height: (a.height as number | undefined) ?? 3, rotation: 0, align: "center", room: { name, seed: middle(r), showArea: true } }] : [];
    });
    if (walls.length || tags.length) s.commit(addPatch(s.doc, rooms.length === 1 ? "Room" : `${rooms.length} Rooms`, [...walls, ...tags]));
    let t = 0;
    return {
      rooms: rooms.map((r, i) => ({
        ...(names[i] ? { id: tags[t++].id, name: names[i] } : {}),
        inside: { x: r.x, y: r.y, width: r.width, height: r.height },
        walls: Object.fromEntries(SIDES.map((side) => [side, [...new Set(plan.sides[i][side].map((w) => ("id" in w ? w.id : walls[w.index].id)))]])),
      })),
      walls: walls.map((w, i) => ({ id: w.id, a: [w.a.x, w.a.y], b: [w.b.x, w.b.y], thickness: w.thickness, outside: plan.walls[i].outside })),
    };
  },
});

register({
  name: "room.check",
  summary:
    "Check the named rooms, the doors and the windows. Rooms: two names in one space (`shared_space`: a wall is missing, or an open space has two tags), closed rooms with no door or other way in (`no_door`), rooms whose doors only lead to each other (`cut_off`), rooms of a home that are only reached from outdoors (`only_outdoors`), rooms such as a kitchen that are only reached through a bathroom (`through_bathroom`; a closet, store or laundry may be), a kitchen, a bedroom or the only bathroom behind a bedroom (`through_bedroom`), no door to outside at all (`no_front_door`), a door from a bathroom straight to outside (`bath_outdoors`), and outside walls of neighbours a few inches out of line (`small_step`). `doorSpot` is a spot for a door that solves it, when there is one. Windows: one between two rooms (`window_inside`) and a bedroom without one in a plan that has windows (`no_window`), with a free place in `windowSpot`. Doors, in any wall: one that would swing into a wall (`door_hits_wall`) and two that get in each other's way (`door_hits_door`), with the nearest way to hang it that is clear in `fix`. Names: one that a door swings over (`door_hits_label`), with a free place in `labelSpot`. Only openings cut into a wall count; a door symbol lying on top of a wall doesn't.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(s) {
    const problems = [...roomProblems(s.doc, s.index.ctx), ...doorProblems(s.doc, s.index.ctx), ...labelProblems(s.doc, s.index.ctx)];
    return { problems, ok: !problems.length };
  },
});
