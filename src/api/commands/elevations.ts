// draw.elevations: the outside views of a building from its floor plan and roof plan (state/elevations).
import { entityBBox, unionBox } from "../../kernel/prims";
import { ROOF_SIDES, type RoofSide } from "../../kernel/roof";
import type { BBox, Entity } from "../../kernel/types";
import { formatLength } from "../../kernel/units";
import type { Vec2 } from "../../kernel/vec";
import { COVERS, ELEVATION, type ElevationLook, elevationSet, elevationShapes, elevationsOf, sideName, usualLook } from "../../state/elevations";
import type { Op } from "../../state/ops";
import { roofsOf } from "../../state/roof";
import { nextNumber, titleFollows, titleShapes } from "../../state/viewMarks";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId } from "../session";

const LEN = { type: ["number", "string"] };
const bad = (message: string, argument?: string) => new CommandError("bad_args", message, argument ? { argument } : undefined);
/** Paper mm from the ground down to the title, from there to the next view, and between two side by side. */
const TITLE = 14;
const BELOW = 16;
const APART = 20;

register({
  name: "draw.elevations",
  summary:
    "Draw the outside views (elevations) of a building from its floor plan and its roof plan: walls up to the roof, siding, doors and windows as they look, the roof, porches with their posts, the ground, the heights and the slope, with a title under each. What stands behind something else is left out. " +
    `It needs a roof plan first, from draw.roof: that has the wall height and the porches. Sides go by the page: bottom is the side at the foot of the plan. Titles go by the compass; north is up on the page unless a north arrow is turned. Named "${ELEVATION}". Called again it draws the views that are there anew after a change to the plan, in their places: give only what is different.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      sides: { type: "array", minItems: 1, maxItems: 4, items: { enum: [...ROOF_SIDES] }, description: "Default: the views that are there, else all four." },
      siding: { enum: COVERS, description: "What the walls are covered with, in its real size. Default lap-siding." },
      roofing: { enum: COVERS, description: "The same for the roof. Default shingles." },
      ground: { ...LEN, description: `How far the ground lies below the floor. Default 8" or 200 mm.` },
      trim: { ...LEN, description: `Width of the boards around doors and windows, 0 for none. Default 3 1/2" or 90 mm.` },
      titles: { type: "boolean", description: "A title with number and scale under each new view. Default true." },
      roof: { type: "string", description: "The group of the roof plan, when the drawing has several." },
      at: { description: "Lower left corner of new views together. Default: at the right of what is there." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted). Its scale sets the size of the words." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { units } = s.doc;
    const roofs = roofsOf(s.doc);
    if (!roofs.length) throw new CommandError("no_result", "The outside views need the roof: call draw.roof first. It works out the roof from the walls and holds the wall height and the porches.");
    const idOf = (r: (typeof roofs)[number]) => r.carrier.groups?.at(-1) ?? r.carrier.id;
    const roof = a.roof === undefined ? roofs[0] : roofs.find((r) => idOf(r) === a.roof);
    if (!roof) throw new CommandError("not_found", `No roof plan has the group "${a.roof}".`, { argument: "roof" });
    if (a.roof === undefined && roofs.length > 1) throw bad(`The drawing has ${roofs.length} roof plans. Give the group of the one you mean: ${roofs.map(idOf).join(", ")}.`, "roof");
    const len = (k: "ground" | "trim") => {
      if (a[k] === undefined) return undefined;
      const v = lengthArg(a[k], units, k);
      if (!(v >= 0 && v <= (k === "trim" ? 500 : 10000))) throw bad(`"${k}" must be from 0 to ${formatLength(k === "trim" ? 500 : 10000, units)}.`, k);
      return v;
    };
    const set = elevationSet(s.doc, roof);
    const old = elevationsOf(s.doc).filter((e) => roofs.length === 1 || e.recipe.roof === set.roof);
    const was = new Map<RoofSide, (typeof old)[number]>();
    for (const e of old) if (!was.has(e.recipe.side)) was.set(e.recipe.side, e);
    // The order of a sheet: front and right side above, rear and left side below.
    const order: RoofSide[] = ["bottom", "right", "top", "left"];
    const asked = (a.sides as RoofSide[] | undefined) ?? (was.size ? [...was.keys()] : order);
    const sides = order.filter((x) => asked.includes(x));
    if (!sides.length) throw bad('"sides" is empty. Leave it out for all four sides, or name some: bottom, right, top, left.', "sides");
    const [ground, trim] = [len("ground"), len("trim")];
    const lookOf = (side: RoofSide): ElevationLook => {
      const r = was.get(side)?.recipe ?? old[0]?.recipe;
      const usual = usualLook(units);
      return { side, ground: ground ?? r?.ground ?? usual.ground, trim: trim ?? r?.trim ?? usual.trim, siding: (a.siding as string) ?? r?.siding ?? "lap-siding", roofing: (a.roofing as string) ?? r?.roofing ?? "shingles" };
    };
    const layer = layerByRef(s, a.layer ?? old[0]?.carrier.layerId ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    for (const side of sides) if (was.has(side)) assertLayerWritable(layerByRef(s, was.get(side)!.carrier.layerId));
    const k = layer.scale || 1;

    const fresh = sides.filter((x) => !was.has(x));
    if (a.at !== undefined && !fresh.length) throw bad('These views are there already and keep their places; move them like any group. "at" is for new ones.', "at");
    const make = (side: RoofSide, at: Vec2) => {
      const o = was.get(side);
      const on = o && a.layer === undefined ? layerByRef(s, o.carrier.layerId) : layer;
      const group = o?.carrier.groups?.at(-1);
      return elevationShapes(s.doc, set, lookOf(side), { at, layer: on, newId, ...(group ? { group } : {}) });
    };

    // Two by two, sides below each other lined up at the left.
    const places = new Map<RoofSide, Vec2>();
    for (const side of sides) if (was.has(side)) places.set(side, was.get(side)!.at);
    if (fresh.length) {
      const boxes = new Map(fresh.map((x) => [x, make(x, { x: 0, y: 0 }).box]));
      const rows = fresh.length > 2 ? [fresh.slice(0, 2), fresh.slice(2)] : [fresh];
      const wide = Math.max(...rows.map((r) => boxes.get(r[0])!.maxX - boxes.get(r[0])!.minX)) + APART * k;
      const highs = rows.map((r) => Math.max(...r.map((x) => boxes.get(x)!.maxY - boxes.get(x)!.minY)));
      let from: Vec2;
      if (a.at !== undefined) from = pointArg(a.at, units, "at");
      else {
        const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
        const all = s.doc.entities.reduce<BBox | null>((b, e) => {
          const c = shown.has(e.layerId) && !e.bufferOf && e.kind !== "guide" ? entityBBox(e, s.index.ctx) : null;
          return b && c ? unionBox(b, c) : (b ?? c);
        }, null);
        from = all ? { x: all.maxX + 25 * k, y: all.minY } : { x: 0, y: 0 };
      }
      const foot = a.titles === false ? 0 : TITLE + BELOW / 2;
      let y = from.y + foot * k;
      for (let i = rows.length - 1; i >= 0; i--) {
        rows[i].forEach((x, j) => {
          const b = boxes.get(x)!;
          places.set(x, { x: from.x + j * wide - b.minX, y: y - b.minY });
        });
        y += highs[i] + (foot + BELOW) * k;
      }
    }

    const made = sides.map((side) => ({ side, name: `${sideName(s.doc, side)} ELEVATION`, at: places.get(side)!, ...make(side, places.get(side)!) }));
    const gone = new Set(sides.flatMap((x) => was.get(x)?.members.map((e) => e.id) ?? []));
    const ops: Op[] = [];
    for (let i = s.doc.entities.length - 1; i >= 0; i--) if (gone.has(s.doc.entities[i].id)) ops.push({ op: "remove", entity: s.doc.entities[i], index: i });
    let n = s.doc.entities.length - ops.length;
    const put = (e: Entity) => ops.push({ op: "add", entity: e, index: n++ });
    const titled = a.titles !== false;
    let number = "";
    const along: Op[] = [];
    for (const m of made) {
      const o = was.get(m.side);
      const outer = o?.carrier.groups?.slice(0, -1) ?? [];
      for (const e of m.shapes) put(outer.length ? ({ ...e, groups: [...outer, ...(e.groups ?? [])] } as Entity) : e);
      if (o) along.push(...titleFollows(s.doc, s.index.ctx, o.members, m.shapes, k));
      if (o || !titled) continue;
      const at = { x: m.at.x + m.walls[0], y: m.at.y + m.box.minY - TITLE * k };
      const first = nextNumber(s.doc, layer.id, at);
      number = number && Number(number) >= Number(first) ? String(Number(number) + 1) : first;
      for (const e of titleShapes(s.doc, { number, name: m.name, at }, { layer, newId }).shapes) put(e);
    }
    s.commit({ label: "Outside Views", ops: [...along, ...ops] });

    const given = new Set(Object.keys(a));
    const look = lookOf(sides[0]);
    const assumed = old.length ? [] : [...(given.has("ground") ? [] : [`ground ${formatLength(look.ground, units)} below the floor`]), ...(given.has("siding") ? [] : [look.siding]), ...(given.has("roofing") ? [] : [look.roofing])];
    const notes = [
      ...(set.assumed ? [`${set.assumed === 1 ? "One door or window has" : `${set.assumed} doors and windows have`} no height yet, so usual heights are drawn. Give the real ones with draw.schedule and call this again.`] : []),
      ...(assumed.length ? [`Not given, so assumed: ${assumed.join(", ")}.`] : []),
    ];
    return {
      name: ELEVATION,
      views: made.map((m) => ({ side: m.side, title: m.name, group: m.group, ...(was.has(m.side) ? { replaced: true } : {}), bbox: { minX: m.box.minX + m.at.x, minY: m.box.minY + m.at.y, maxX: m.box.maxX + m.at.x, maxY: m.box.maxY + m.at.y } })),
      topAboveFloor: formatLength(made[0].box.maxY - 8 * k, units),
      created: made.flatMap((m) => m.shapes.map((e) => e.id)),
      ...(notes.length ? { notes } : {}),
    };
  },
});
