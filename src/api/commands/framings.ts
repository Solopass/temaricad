// draw.framing: the roof framing plan of a house from its floor plan and roof plan (state/framings).
import type { Frame } from "../../kernel/framing";
import { squareCorners } from "../../kernel/roof";
import type { Entity } from "../../kernel/types";
import { formatLength } from "../../kernel/units";
import { FRAMES, FRAMING, type FramingLook, framingSet, framingShapes, framingsOf, usualSpacing } from "../../state/framings";
import { roofsOf } from "../../state/roof";
import { sectionsOf } from "../../state/sections";
import { wallCutsOf } from "../../state/framedWalls";
import { CommandError, lengthArg, register } from "../registry";
import { placePlan } from "./placePlan";

const LEN = { type: ["number", "string"] };
const bad = (message: string, argument?: string) => new CommandError("bad_args", message, argument ? { argument } : undefined);

register({
  name: "draw.framing",
  summary:
    "Draw the roof framing plan of a wood-framed house: trusses, rafters or joists at even distances over the walls, gable ends, ridges, hips and valleys, porch beams and posts, beams where no wall stands below, a header over every opening with its mark, dimensions, a table of headers and beams with sizes and supports, notes and a title. " +
    `It needs a roof plan first, from draw.roof; walls and openings come from the floor plan. {} is enough. Headers are picked from the table of the residential code for a roof and ceiling. Named "${FRAMING}". Called again it draws the plan anew after a change, in its place.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      frame: { enum: FRAMES, description: "trusses: made in a shop, for gable roofs. rafters: cut on site. Default: trusses for a gable roof, but rafters when the sections show rooms open to the roof; rafters for a hip roof. A flat roof gets joists." },
      spacing: { ...LEN, description: `From one to the next. Default 24" or 600 mm.` },
      notes: { type: "boolean", description: "Numbered notes below the table. Default true." },
      titles: { type: "boolean", description: "A title with number and scale under a new plan. Default true." },
      roof: { type: "string", description: "The group of the roof plan, when the drawing has several." },
      at: { description: "Lower left corner of a new plan with its table and notes. Default: at the right of what is there." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted). Its scale sets the size of the words." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { units } = s.doc;
    const roofs = roofsOf(s.doc);
    if (!roofs.length) throw new CommandError("no_result", "A roof framing plan needs the roof: call draw.roof first. It holds the shape, the slope and the porches.");
    const idOf = (r: { carrier: Entity }) => r.carrier.groups?.at(-1) ?? r.carrier.id;
    const roof = a.roof === undefined ? roofs[0] : roofs.find((r) => idOf(r) === a.roof);
    if (!roof) throw new CommandError("not_found", `No roof plan has the group "${a.roof}".`, { argument: "roof" });
    if (a.roof === undefined && roofs.length > 1) throw bad(`The drawing has ${roofs.length} roof plans. Give the group of the one you mean: ${roofs.map(idOf).join(", ")}.`, "roof");
    const set = framingSet(s.doc, roof);
    if (!set) throw new CommandError("no_result", "The walls under this roof plan are gone or don't show. The framing stands on walls.");
    if (!set.outers.every(squareCorners)) throw new CommandError("no_result", "This building has slanted outside walls or is turned on the drawing. draw.framing only does buildings with level and upright walls.");

    const { form } = roof.spec;
    if (a.frame === "trusses" && (form === "hip" || form === "shed")) throw bad(`For a ${form} roof the truss maker lays out the trusses. Leave out "frame": this plan then shows rafters.`, "frame");
    if (a.frame !== undefined && form === "flat") throw bad('A flat roof gets joists. Leave out "frame".', "frame");
    const spacing = a.spacing === undefined ? undefined : lengthArg(a.spacing, units, "spacing");
    if (spacing !== undefined && !(spacing >= 200 && spacing <= 1500)) throw bad(`"spacing" must be from ${formatLength(200, units)} to ${formatLength(1500, units)}.`, "spacing");
    const mine = <T extends { recipe: { roof: string } }>(x: T) => roofs.length < 2 || x.recipe.roof === set.roof;
    const was = framingsOf(s.doc).filter(mine)[0];
    const open = [...wallCutsOf(s.doc), ...sectionsOf(s.doc)].filter(mine).some((x) => x.recipe.ceiling === "open");
    const frame: Frame = form !== "gable" ? "rafters" : ((a.frame as Frame | undefined) ?? was?.recipe.frame ?? (open ? "rafters" : "trusses"));
    const look: FramingLook = { frame, spacing: spacing ?? was?.recipe.spacing ?? usualSpacing(units), notes: (a.notes as boolean | undefined) ?? was?.recipe.notes ?? true };
    const { made: m, number, created } = placePlan(s, a, { was, name: "ROOF FRAMING PLAN", label: "Roof Framing Plan", key: "framing", make: (at) => framingShapes(s.doc, set, look, at) });

    const notes = [
      ...(m.marks.some((x) => x.size === "BY AN ENGINEER") ? [`${m.marks.filter((x) => x.size === "BY AN ENGINEER").map((x) => x.mark).join(" and ")}: too wide for the table of the code, or a roof that ends where no wall stands. An engineer has to size it.`] : []),
      ...(was ? [] : ["Headers are for a roof and ceiling only, with little snow; the other sizes are usual ones. An engineer or the building department has to confirm them."]),
    ];
    return { group: m.group, name: FRAMING, ...(number ? { number } : {}), ...(was ? { replaced: true } : {}), frame: form === "flat" ? "joists" : frame, spacing: formatLength(look.spacing, units), members: m.counts, headersAndBeams: m.marks, created, bbox: m.box, ...(notes.length ? { notes } : {}) };
  },
});
