// draw.roomSchedule: the table of rooms with what covers their floors, walls and ceilings (state/roomSchedule).
import { WORDS_LENGTH } from "../../kernel/openingTags";
import { FINISH_WORDS, ROOM_NUMBER_LENGTH } from "../../kernel/roomFinish";
import { openingSize } from "../../state/openingSchedule";
import { type RoomChange, drawRoomSchedule, roomScheduleNotes } from "../../state/roomSchedule";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId } from "../session";

const words = (description: string) => ({ type: ["string", "null"], maxLength: WORDS_LENGTH, description });
const r1 = (v: number) => Math.round(v * 10) / 10;

register({
  name: "draw.roomSchedule",
  summary:
    'Draw the room finish schedule of a floor plan: a table with a row for every room that has a name (room.tag), saying what covers its floor, base, walls and ceiling, how high the ceiling is, and remarks. Finishes don\'t stand on a plan: give them in "set", or let "usual" fill what is missing. They are kept in the room names, so call it again after a change and the table is brought up to date. Ceiling heights come from the roof plan when there is one. Porches and other places outdoors are not listed. The table is named "room finish schedule".',
  mutates: true,
  args: {
    type: "object",
    properties: {
      set: {
        type: "array",
        minItems: 1,
        maxItems: 500,
        description: "What to write for some of the rooms. null empties a place.",
        items: {
          type: "object",
          properties: {
            room: { type: ["string", "number"], description: "Its name, number or id. All rooms with that name change." },
            at: { description: "Or a point in the room, [x, y]." },
            floor: words("Such as WOOD, TILE, CARPET."),
            base: words("The board along the foot of the walls, such as WOOD, PAINTED."),
            walls: words("Such as GYPSUM BOARD, PAINTED."),
            ceiling: words("Such as GYPSUM BOARD, PAINTED."),
            height: { type: ["number", "string", "null"], description: "Of the ceiling above the floor." },
            remarks: words("Such as TILE BEHIND THE STOVE."),
            number: { type: ["string", "number"], description: "Another room number." },
          },
          additionalProperties: false,
        },
      },
      usual: { type: "boolean", description: "Fill finishes that are missing with usual ones for a house, by the name of the room: tile in bathrooms, carpet in bedrooms. A proposal to choose from." },
      ceilingHeight: { type: ["number", "string"], description: "For the rooms that have none yet." },
      numbers: { type: "boolean", description: "true: every room gets a number, 101, 102 and on, under its name and in the table. false: takes them away. Default: numbers stay as they are, and new rooms get one when the others have one." },
      at: { description: "Top left corner of a new schedule, [x, y]. Default: on the sheet where there is room, or beside the drawing." },
      layer: { type: "string", description: "Layer id or name for a new schedule (the active layer when omitted)." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer === undefined ? s.doc.activeLayerId : a.layer);
    assertLayerWritable(layer);
    const bad = (message: string, argument: string) => new CommandError("bad_args", message, { argument });
    const length = (v: unknown, name: string) => {
      const mm = lengthArg(v, s.doc.units, name);
      if (!(mm > 0)) throw bad(`"${name}" must be greater than zero.`, name);
      return mm;
    };
    const text = (v: unknown, name: string, most: number) => {
      if (typeof v !== "string" || v.trim().length > most) throw bad(`"${name}" must be text of at most ${most} letters.`, "set");
      return v.trim();
    };
    const set = ((a.set ?? []) as Record<string, unknown>[]).map((c, i): RoomChange => {
      const name = (k: string) => `set[${i}].${k}`;
      if ((c.room === undefined) === (c.at === undefined)) throw bad(`set[${i}] needs either "room" or "at", to say which room it is about.`, "set");
      if ([...FINISH_WORDS, "height", "number"].every((k) => c[k] === undefined)) throw bad(`set[${i}] says nothing to write. Give floor, base, walls, ceiling, height, remarks or number.`, "set");
      for (const k of ["room", "number"]) if (c[k] !== undefined && typeof c[k] !== "string" && typeof c[k] !== "number") throw bad(`"${name(k)}" must be a name or a number, got ${JSON.stringify(c[k])}.`, "set");
      const number = c.number === undefined ? undefined : text(String(c.number), name("number"), ROOM_NUMBER_LENGTH);
      if (number === "") throw bad(`"${name("number")}" is empty.`, "set");
      return {
        ...(c.room === undefined ? { at: pointArg(c.at, s.doc.units, name("at")) } : { room: String(c.room) }),
        ...(number === undefined ? {} : { newNumber: number }),
        ...(c.height === undefined ? {} : { height: c.height === null ? null : length(c.height, name("height")) }),
        ...Object.fromEntries(FINISH_WORDS.filter((k) => c[k] !== undefined).map((k) => [k, c[k] === null ? null : text(c[k], name(k), WORDS_LENGTH)])),
      };
    });
    if (a.numbers === false && set.some((c) => c.newNumber !== undefined)) throw bad('"numbers": false takes the numbers away. Leave it out to give a room another number.', "numbers");
    const made = (() => {
      try {
        return drawRoomSchedule(
          s.doc,
          s.index.ctx,
          { set, usual: a.usual === true, ...(a.numbers === undefined ? {} : { numbers: a.numbers === true }), ...(a.ceilingHeight === undefined ? {} : { height: length(a.ceilingHeight, "ceilingHeight") }) },
          { layer, newId, ...(a.at === undefined ? {} : { at: pointArg(a.at, s.doc.units, "at") }) },
        );
      } catch (e) {
        throw e instanceof CommandError ? e : new CommandError("bad_args", (e as Error).message);
      }
    })();
    if (!made.plan.rows.length && !made.ops.length) throw new CommandError("no_result", "There are no rooms with a name to list. Name them with room.tag, or draw them with room.add.");
    s.commit({ label: "Room Finish Schedule", ops: made.ops });
    const notes = roomScheduleNotes(made, a.usual === true);
    return {
      rooms: made.plan.rows.map(({ tag, height, ...r }) => ({ id: tag.id, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v)), ...(height === undefined ? {} : { ceilingHeight: openingSize(height, s.doc.units) }) })),
      schedules: made.tables.map((t) => ({ group: t.group, bbox: { minX: r1(t.box.minX), minY: r1(t.box.minY), maxX: r1(t.box.maxX), maxY: r1(t.box.maxY) } })),
      ...(notes.length ? { notes } : {}),
    };
  },
});
