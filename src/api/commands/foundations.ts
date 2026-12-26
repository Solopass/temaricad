// draw.foundation: the foundation plan of a house from its floor plan (state/foundations).
import { squareCorners } from "../../kernel/roof";
import { entityBBox, unionBox } from "../../kernel/prims";
import type { BBox, Entity } from "../../kernel/types";
import { formatLength } from "../../kernel/units";
import type { Vec2 } from "../../kernel/vec";
import { elevationsOf } from "../../state/elevations";
import { wallCutsOf } from "../../state/framedWalls";
import { FOUNDATION, type FoundationLook, foundationSet, foundationShapes, foundationsOf, usualFoundation } from "../../state/foundations";
import type { Op } from "../../state/ops";
import { roofsOf } from "../../state/roof";
import { sectionsOf } from "../../state/sections";
import { moveTitle, nextNumber, titleShapes, viewTitles } from "../../state/viewMarks";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId } from "../session";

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

    const layer = layerByRef(s, a.layer ?? was?.carrier.layerId ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    if (was) assertLayerWritable(layerByRef(s, was.carrier.layerId));
    if (was && a.at !== undefined) throw bad('This plan is there already and keeps its place; move it like any group. "at" is for a new one.', "at");
    const k = layer.scale || 1;
    let by: Vec2 = was?.by ?? { x: 0, y: 0 };
    if (!was) {
      const { box } = foundationShapes(s.doc, set, look, { by, layer, newId });
      if (a.at !== undefined) {
        const p = pointArg(a.at, units, "at");
        by = { x: p.x - box.minX, y: p.y - box.minY };
      } else {
        const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
        const there = s.doc.entities.reduce<BBox | null>((b, e) => {
          const c = shown.has(e.layerId) && !e.bufferOf && e.kind !== "guide" ? entityBBox(e, s.index.ctx) : null;
          return b && c ? unionBox(b, c) : (b ?? c);
        }, null);
        // Level with the floor plan, so that one can look across from one to the other.
        by = { x: there ? there.maxX + 25 * k - box.minX : 0, y: 0 };
      }
    }
    const group = was?.carrier.groups?.at(-1);
    const m = foundationShapes(s.doc, set, look, { by, layer, newId, ...(group ? { group } : {}) });
    let title = viewTitles(s.doc).find((t) => t.group === was?.recipe.title)?.group;
    let number: string | undefined;
    const fresh = m.shapes;
    if (!was && a.titles !== false) {
      number = nextNumber(s.doc, layer.id, m.title);
      const t = titleShapes(s.doc, { number, name: "FOUNDATION PLAN", at: m.title }, { layer, newId });
      title = t.group;
      fresh.push(...t.shapes);
    }
    if (title) m.carrier.foundation = { ...m.carrier.foundation!, title };

    const gone = new Set(was?.members.map((e) => e.id));
    const outer = was?.carrier.groups?.slice(0, -1) ?? [];
    // The title keeps its distance to the plan above it and the notes below it.
    const [then, now] = [was?.recipe.foot, m.carrier.foundation!.foot];
    const along = title && then ? moveTitle(s.doc, title, { x: now.x - then.x, y: now.y - then.y }) : [];
    const ops: Op[] = [];
    for (let i = s.doc.entities.length - 1; i >= 0; i--) if (gone.has(s.doc.entities[i].id)) ops.push({ op: "remove", entity: s.doc.entities[i], index: i });
    const n = s.doc.entities.length - ops.length;
    fresh.forEach((e, i) => ops.push({ op: "add", entity: outer.length ? ({ ...e, groups: [...outer, ...(e.groups ?? [])] } as Entity) : e, index: n + i }));
    s.commit({ label: "Foundation Plan", ops: [...along, ...ops] });

    const l = (mm: number) => formatLength(mm, units);
    const notes = [
      ...(was || sizes.footing !== undefined || other ? [] : [`Not given, so assumed: footings ${l(look.footing)} below the ground. What is right depends on the frost at the place.`]),
      ...(was ? [] : ["Sizes of footings, walls, slab and piers are usual ones for a small wood-framed house. An engineer or the building department has to confirm them."]),
      ...(roof ? [] : ["Without a roof plan no porches are known. After draw.roof with its porches, call this again."]),
    ];
    return { group: m.group, name: FOUNDATION, ...(number ? { number } : {}), ...(was ? { replaced: true } : {}), piers: set.plan.piers.length, porches: set.plan.slabs.length, joints: set.plan.joints.length, footing: l(look.footing), created: fresh.map((e) => e.id), bbox: m.box, ...(notes.length ? { notes } : {}) };
  },
});
