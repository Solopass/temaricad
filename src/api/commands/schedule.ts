// draw.schedule: door and window numbers on a floor plan, with the schedules that list them (state/openingSchedule).
import { MARK_LENGTH, WORDS_LENGTH } from "../../kernel/openingTags";
import { type DoorNumbers, type ScheduleChange, type ScheduleRow, drawSchedule, openingSize, scheduleNotes, usualHeights } from "../../state/openingSchedule";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId } from "../session";

const LENGTH = { type: ["number", "string"], description: "mm, or text with a unit such as 6'-8\"." };
const NULLABLE = (description: string) => ({ type: ["string", "null"], maxLength: WORDS_LENGTH, description });
const r1 = (v: number) => Math.round(v * 10) / 10;

register({
  name: "draw.schedule",
  summary:
    'Number the doors and windows of a floor plan and draw their schedules, the tables that list them. Every door gets a number of its own in a circle, windows of one kind share a letter in a hexagon. Sizes, rooms and the hand of a door come from the plan; heights, types and remarks don\'t stand on a plan, so give them here. They and the numbers are kept in the walls: call it again after a change and everything is brought up to date, with the same numbers. The shapes are named "door numbers", "window numbers", "door schedule" and "window schedule".',
  mutates: true,
  args: {
    type: "object",
    properties: {
      doors: { enum: ["each", "type", "room"], description: "each (default): one number and one row for every door. type: doors of the same size, type and hand share a number. room: number doors after their room (101A, 101B, ...)." },
      doorHeight: { ...LENGTH, description: "Height of the doors that have none yet." },
      windowHeight: { ...LENGTH, description: "Height of the windows that have none yet." },
      windowSill: { ...LENGTH, description: "Height above the floor of the lower edge of the windows that have none yet." },
      set: {
        type: "array",
        minItems: 1,
        maxItems: 500,
        description: "What to change for some of them.",
        items: {
          type: "object",
          properties: {
            mark: { type: ["string", "number"], description: 'The number as on the plan, such as "3" or "A". All windows with that letter change.' },
            at: { description: "Or a point at one door or window, [x, y]. A window that then differs from the others gets a letter of its own." },
            height: { type: ["number", "string", "null"] },
            sill: { type: ["number", "string", "null"], description: "Lower edge above the floor." },
            type: NULLABLE("Such as CASEMENT, SLIDING, POCKET."),
            roughOpening: NULLABLE('Rough opening size, such as 38" x 82".'),
            hardware: NULLABLE("Hardware set or note, such as LEVER, CLOSER."),
            remarks: NULLABLE("Such as TEMPERED GLASS or 20 MIN. FIRE RATED."),
            newMark: { type: ["string", "number"], description: "Another number for it." },
          },
          additionalProperties: false,
        },
      },
      renumber: { type: "boolean", description: "Forget the numbers and start again. Numbers that others use already, on paper or on order lists, then mean something else." },
      tables: { type: "boolean", description: "false: no new schedules, only the numbers on the plan." },
      at: { description: "Top left corner of the new schedules, [x, y]. Default: on the sheet where there is room, or beside the drawing." },
      layer: { type: "string", description: "Layer id or name for what is new (the active layer when omitted)." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const layer = layerByRef(s, a.layer === undefined ? s.doc.activeLayerId : a.layer);
    assertLayerWritable(layer);
    const length = (v: unknown, name: string, zero = false) => {
      const mm = lengthArg(v, s.doc.units, name);
      if (!(zero ? mm >= 0 : mm > 0)) throw new CommandError("bad_args", `"${name}" must be ${zero ? "zero or more" : "greater than zero"}.`, { argument: name });
      return mm;
    };
    const words = (v: unknown, name: string, most: number) => {
      if (typeof v !== "string" || v.trim().length > most) throw new CommandError("bad_args", `"${name}" must be text of at most ${most} letters.`, { argument: name });
      return v.trim();
    };
    const set = ((a.set ?? []) as Record<string, unknown>[]).map((c, i): ScheduleChange => {
      const name = (k: string) => `set[${i}].${k}`;
      if ((c.mark === undefined) === (c.at === undefined)) throw new CommandError("bad_args", `set[${i}] needs either "mark" or "at", to say which door or window it is about.`, { argument: "set" });
      if (["height", "sill", "type", "roughOpening", "hardware", "remarks", "newMark"].every((k) => c[k] === undefined)) throw new CommandError("bad_args", `set[${i}] says nothing to change. Give height, sill, type, roughOpening, hardware, remarks or newMark.`, { argument: "set" });
      for (const k of ["mark", "newMark"]) if (c[k] !== undefined && typeof c[k] !== "string" && typeof c[k] !== "number") throw new CommandError("bad_args", `"${name(k)}" must be a number or letter as on the plan, got ${JSON.stringify(c[k])}.`, { argument: "set" });
      const mark = c.newMark === undefined ? undefined : words(String(c.newMark), name("newMark"), MARK_LENGTH);
      if (mark === "") throw new CommandError("bad_args", `"${name("newMark")}" is empty.`, { argument: "set" });
      return {
        ...(c.mark === undefined ? { at: pointArg(c.at, s.doc.units, name("at")) } : { mark: String(c.mark) }),
        ...(mark === undefined ? {} : { newMark: mark }),
        ...(c.height === undefined ? {} : { height: c.height === null ? null : length(c.height, name("height")) }),
        ...(c.sill === undefined ? {} : { sill: c.sill === null ? null : length(c.sill, name("sill"), true) }),
        ...(c.type === undefined ? {} : { type: c.type === null ? null : words(c.type, name("type"), WORDS_LENGTH) }),
        ...(c.roughOpening === undefined ? {} : { roughOpening: c.roughOpening === null ? null : words(c.roughOpening, name("roughOpening"), WORDS_LENGTH) }),
        ...(c.hardware === undefined ? {} : { hardware: c.hardware === null ? null : words(c.hardware, name("hardware"), WORDS_LENGTH) }),
        ...(c.remarks === undefined ? {} : { remarks: c.remarks === null ? null : words(c.remarks, name("remarks"), WORDS_LENGTH) }),
      };
    });
    const made = (() => {
      try {
        return drawSchedule(
          s.doc,
          s.index.ctx,
          {
            doors: a.doors as DoorNumbers | undefined,
            renumber: a.renumber === true,
            set,
            ...(a.doorHeight === undefined ? {} : { doorHeight: length(a.doorHeight, "doorHeight") }),
            ...(a.windowHeight === undefined ? {} : { windowHeight: length(a.windowHeight, "windowHeight") }),
            ...(a.windowSill === undefined ? {} : { windowSill: length(a.windowSill, "windowSill", true) }),
          },
          { layer, newId, tables: a.tables !== false, ...(a.at === undefined ? {} : { at: pointArg(a.at, s.doc.units, "at") }) },
        );
      } catch (e) {
        throw e instanceof CommandError ? e : new CommandError("bad_args", (e as Error).message);
      }
    })();
    // What is left of an old schedule goes when the last door does.
    if (!made.plan.list.length && !made.ops.length) throw new CommandError("no_result", "There are no doors or windows in walls to number. Put them in with opening.add; a door drawn with lines doesn't count.");
    s.commit({ label: "Door and Window Schedule", ops: made.ops });
    const size = (mm: number | undefined) => (mm === undefined ? null : openingSize(mm, s.doc.units));
    const row = (r: ScheduleRow) => ({ mark: r.mark, count: r.count, width: size(r.width), height: size(r.height), ...(r.sill === undefined ? {} : { sill: size(r.sill) }), ...(r.type ? { type: r.type } : {}), ...(r.hand ? { hand: r.hand } : {}), ...(r.location ? { location: r.location } : {}), ...(r.roughOpening ? { roughOpening: r.roughOpening } : {}), ...(r.hardware ? { hardware: r.hardware } : {}), ...(r.remarks ? { remarks: r.remarks } : {}) });
    const notes = scheduleNotes(made);
    const usual = usualHeights(s.doc.units);
    const blank = (rows: ScheduleRow[]) => rows.some((r) => r.height === undefined);
    return {
      numbers: made.numbers,
      doors: made.plan.doors.map(row),
      windows: made.plan.windows.map(row),
      schedules: made.tables.map((t) => ({ kind: t.kind, group: t.group, bbox: { minX: r1(t.box.minX), minY: r1(t.box.minY), maxX: r1(t.box.maxX), maxY: r1(t.box.maxY) } })),
      ...(blank(made.plan.doors) || blank(made.plan.windows) ? { usual: { ...(blank(made.plan.doors) ? { doorHeight: size(usual.door) } : {}), ...(blank(made.plan.windows) ? { windowHeight: size(usual.window), windowSill: size(usual.sill) } : {}) } } : {}),
      ...(notes.length ? { notes } : {}),
    };
  },
});
