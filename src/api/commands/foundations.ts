// draw.foundation: the foundation plan of a house from its floor plan (state/foundations).
import { squareCorners } from "../../kernel/roof";
import type { Entity } from "../../kernel/types";
import { formatLength } from "../../kernel/units";
import { elevationsOf } from "../../state/elevations";
import { wallCutsOf } from "../../state/framedWalls";
import { FOUNDATION, type FoundationLook, foundationSet, foundationShapes, foundationsOf, usualFoundation } from "../../state/foundations";
import { roofsOf } from "../../state/roof";
import { sectionsOf } from "../../state/sections";
import { CommandError, lengthArg, register } from "../registry";
import { placePlan } from "./placePlan";

const LEN = { type: ["number", "string"] };
const bad = (message: string, argument?: string) => new CommandError("bad_args", message, argument ? { argument } : undefined);
const SIZES = { ground: [0, 3000], footing: [300, 5000] } as const;

register({
  name: "draw.foundation",
  summary:
    "Draw the foundation plan of a house on a concrete slab from its floor plan: foundation walls and their footings all around, slab with control joints, porch slabs, piers under the posts, dimensions, words with sizes, notes and a title. " +
    `It uses the outside of the walls and, when there is a roof plan, its porches; so call draw.roof first when the house has a porch. {} is enough. Named "${FOUNDATION}". Called again it draws the plan anew after a change, in its place.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      footing: { ...LEN, description: `Bottom of the footings below the ground. Default as in the sections, else 36" or 900 mm: what is right depends on the frost at the place.` },
      ground: { ...LEN, description: `How far the ground lies below the floor. Default as in the other views, else 8" or 200 mm.` },
      notes: { type: "boolean", description: "Numbered notes below the title. Default true." },
      titles: { type: "boolean", description: "A title with number and scale under a new plan. Default true." },
      roof: { type: "string", description: "The group of the roof plan, when the drawing has several." },
      at: { description: "Lower left corner of a new plan with its notes. Default: at the right of what is there." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted). Its scale sets the size of the words." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { units } = s.doc;
    const roofs = roofsOf(s.doc);
    const idOf = (r: { carrier: Entity }) => r.carrier.groups?.at(-1) ?? r.carrier.id;
    const roof = a.roof === undefined ? roofs[0] : roofs.find((r) => idOf(r) === a.roof);
    if (a.roof !== undefined && !roof) throw new CommandError("not_found", `No roof plan has the group "${a.roof}".`, { argument: "roof" });
    if (a.roof === undefined && roofs.length > 1) throw bad(`The drawing has ${roofs.length} roof plans. Give the group of the one you mean: ${roofs.map(idOf).join(", ")}.`, "roof");
    const set = foundationSet(s.doc, roof);
    if (!set) throw new CommandError("no_result", `${roof ? "The walls under this roof plan are gone or don't show." : "There is no building: it needs at least three walls that touch each other and stand around a space."} A foundation plan is made from the outside walls.`);
    if (!set.outers.every(squareCorners)) throw new CommandError("no_result", "This building has slanted outside walls or is turned on the drawing. draw.foundation only does buildings with level and upright walls.");

    const sizes: Partial<Record<keyof typeof SIZES, number>> = {};
    for (const key of ["ground", "footing"] as const) {
      if (a[key] === undefined) continue;
      const [least, most] = SIZES[key];
      const v = lengthArg(a[key], units, key);
      if (!(v >= least && v <= most)) throw bad(`"${key}" must be from ${formatLength(least, units)} to ${formatLength(most, units)}.`, key);
      sizes[key] = v;
    }
    const mine = <T extends { recipe: { roof: string } }>(x: T) => roofs.length < 2 || x.recipe.roof === set.roof;
    const was = foundationsOf(s.doc).filter(mine)[0];
    // What the other views of this house were drawn with.
    const other = [...wallCutsOf(s.doc), ...sectionsOf(s.doc)].filter(mine).map((x) => x.recipe).find((r) => r.footing > 0);
    const ground = other?.ground ?? elevationsOf(s.doc).filter(mine)[0]?.recipe.ground;
    const usual = { ...usualFoundation(units), ...(ground === undefined ? {} : { ground }), ...(other ? { footing: Math.max(other.footing, SIZES.footing[0]) } : {}) };
    const from = was?.recipe ?? usual;
    const look: FoundationLook = { ground: sizes.ground ?? from.ground, footing: sizes.footing ?? from.footing, notes: (a.notes as boolean | undefined) ?? from.notes };

    const { made: m, number, created } = placePlan(s, a, { was, name: "FOUNDATION PLAN", label: "Foundation Plan", key: "foundation", make: (at) => foundationShapes(s.doc, set, look, at) });

    const l = (mm: number) => formatLength(mm, units);
    const notes = [
      ...(was || sizes.footing !== undefined || other ? [] : [`Not given, so assumed: footings ${l(look.footing)} below the ground. What is right depends on the frost at the place.`]),
      ...(was ? [] : ["Sizes of footings, walls, slab and piers are usual ones for a small wood-framed house. An engineer or the building department has to confirm them."]),
      ...(roof ? [] : ["Without a roof plan no porches are known. After draw.roof with its porches, call this again."]),
    ];
    return { group: m.group, name: FOUNDATION, ...(number ? { number } : {}), ...(was ? { replaced: true } : {}), piers: set.plan.piers.length, porches: set.plan.slabs.length, joints: set.plan.joints.length, footing: l(look.footing), created, bbox: m.box, ...(notes.length ? { notes } : {}) };
  },
});
