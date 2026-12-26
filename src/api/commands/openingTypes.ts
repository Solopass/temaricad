// draw.openingTypes: every kind of window, and of door, drawn once with its size (state/openingTypes).
import { isImperial } from "../../kernel/panels";
import { openingSize } from "../../state/openingSchedule";
import { TYPES, type TypesLook, typesOf, typesSet, typesShapes } from "../../state/openingTypes";
import { CommandError, register } from "../registry";
import { placePlan } from "./placePlan";

register({
  name: "draw.openingTypes",
  summary:
    'Draw the window types of a floor plan, as they stand beside a window schedule: every kind once as it looks from outside, with its letter, width, height, how it opens (dashed lines meet at the side with the hinges), the height of its sill and how many there are, with notes and a title. With "doors" the door types too. ' +
    `Kinds, heights and types come from draw.schedule, which also puts the letters on the plan, so call that first. Named "${TYPES}". Called again it draws them anew after a change, in their place.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      doors: { type: "boolean", description: "Draw the door types too; doors of the same size and type share a drawing. Default false." },
      notes: { type: "boolean", description: "Numbered notes below. Default true." },
      titles: { type: "boolean", description: "A title with number and scale under new drawings. Default true." },
      at: { description: "Lower left corner of new drawings with their notes. Default: at the right of what is there." },
      layer: { type: "string", description: 'Layer id or name. Default: a layer "Window types" at 1/2" = 1\'-0" or 1:25, made when needed.' },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const was = typesOf(s.doc)[0];
    const look: TypesLook = { doors: (a.doors as boolean | undefined) ?? was?.recipe.doors ?? false, notes: (a.notes as boolean | undefined) ?? was?.recipe.notes ?? true };
    const set = typesSet(s.doc, s.index.ctx, look);
    if (!set.kinds.length) throw new CommandError("no_result", `There are no windows${look.doors ? " or doors" : ""} in walls to draw. Put them in with opening.add.${look.doors ? "" : ' For doors give "doors": true.'}`);
    const { made, number, created } = placePlan(s, a, { was, name: look.doors ? "DOOR AND WINDOW TYPES" : "WINDOW TYPES", label: "Window Types", key: "openingTypes", own: { name: "Window types", scale: isImperial(s.doc.units) ? 24 : 25 }, make: (at) => typesShapes(s.doc, set, look, at) });
    const size = (mm: number | undefined) => (mm === undefined ? null : openingSize(mm, s.doc.units));
    const bare = set.kinds.filter((x) => x.height === undefined);
    const typeless = set.kinds.filter((x) => x.kind === "window" && !x.type);
    const notes = [
      ...(set.unmarked ? ["Some windows or doors have no letter or number on the plan yet. Call draw.schedule, which gives them the ones used here."] : []),
      ...(bare.length ? [`No height is known for ${bare.map((x) => x.marks.join(", ")).join(", ")}, so ${bare.length === 1 ? "it is" : "they are"} drawn with a usual one and without a measure. Give heights with draw.schedule.`] : []),
      ...(typeless.length ? [`How ${typeless.map((x) => x.marks[0]).join(", ")} open${typeless.length === 1 ? "s" : ""} is not known. Give the type, such as CASEMENT or DOUBLE HUNG, with draw.schedule.`] : []),
    ];
    return {
      group: made.group, name: TYPES, ...(number ? { number } : {}), ...(was ? { replaced: true } : {}),
      types: set.kinds.map((x) => ({ kind: x.kind, marks: x.marks, count: x.count, width: size(x.width), height: size(x.height), ...(x.sill === undefined ? {} : { sill: size(x.sill) }), ...(x.type ? { type: x.type } : {}) })),
      created, bbox: made.box, ...(notes.length ? { notes } : {}),
    };
  },
});
