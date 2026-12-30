// draw.roof: the roof plan over the walls of a floor plan (kernel/roof, state/roof).
import { unionBox, entityBBox } from "../../kernel/prims";
import { type RoofExtra, type RoofSpec, ROOF_SIDES, coverOf, readRoof, squareCorners } from "../../kernel/roof";
import type { BBox, Entity, WallEntity } from "../../kernel/types";
import { formatArea, formatLength } from "../../kernel/units";
import type { Vec2 } from "../../kernel/vec";
import { buildingOutlines } from "../../kernel/planDims";
import type { Op } from "../../state/ops";
import { planWalls } from "../../state/planDims";
import { ROOF_PLAN, type FoundRoof, roofDrawing, roofShapes, roofSizes, roofsOf, slopeWords, usualRoof } from "../../state/roof";
import { CommandError, assertLayerWritable, entityById, idsArg, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId } from "../session";

const LEN = { type: ["number", "string"] };
const SLOPES = {
  rise: { type: "number", exclusiveMinimum: 0, maximum: 48, description: "How far it rises in 12: 6 is 6:12." },
  degrees: { type: "number", exclusiveMinimum: 0, maximum: 75, description: "Or its angle." },
};
const bad = (message: string, argument?: string) => new CommandError("bad_args", message, argument ? { argument } : undefined);

const grown = (b: BBox | null, c: BBox | null) => (b && c ? unionBox(b, c) : (b ?? c));

function slopeOf(a: Record<string, unknown>, where = ""): number | undefined {
  if (a.rise !== undefined && a.degrees !== undefined) throw bad(`Give either "rise" or "degrees"${where}.`);
  // The schema of a list's items isn't checked everywhere.
  if (a.rise !== undefined && !((a.rise as number) > 0 && (a.rise as number) <= 48)) throw bad(`"rise" must be more than 0 and at most 48${where}.`, "rise");
  if (a.degrees !== undefined && !((a.degrees as number) > 0 && (a.degrees as number) <= 75)) throw bad(`"degrees" must be more than 0 and at most 75${where}.`, "degrees");
  return a.rise !== undefined ? (a.rise as number) / 12 : a.degrees !== undefined ? Math.tan(((a.degrees as number) * Math.PI) / 180) : undefined;
}

register({
  name: "draw.roof",
  summary:
    "Draw the roof plan of a building from its walls: eaves, ridges, hips and valleys, arrows with the slope, and the walls below as dashed lines. gable puts gables at the ends of the largest part and lets the wings run into it, hip slopes to every side, flat has no slope. Porches and other parts without walls go in extras, each as the rectangle around its posts. Only for buildings with square corners that aren't turned on the drawing. " +
    `Lengths and surfaces along the slopes come back in the result. Named "${ROOF_PLAN}". Called again it changes the roof that is there: give only what is different.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      form: { enum: ["gable", "hip", "flat", "shed"], description: "Default gable." },
      ...SLOPES,
      ridge: { enum: ["x", "y"], description: "gable: which way the main ridge runs. Default: along the longer side." },
      high: { enum: [...ROOF_SIDES], description: "shed: the side where the roof is highest. Default: top." },
      plate: { ...LEN, description: `Top of the walls above the floor. Default 8'-1 1/8" or 2500 mm.` },
      heel: { ...LEN, description: `Height from there to the top of the roof at the outside of the wall. Default 6" or 150 mm.` },
      eave: { ...LEN, description: `How far the roof goes past the walls at its low edges. Default 16" or 400 mm.` },
      rake: { ...LEN, description: `The same at the gables. Default 12" or 300 mm.` },
      fascia: { ...LEN, description: `Height of the board along the edges. Default 5 1/2" or 140 mm.` },
      extras: {
        type: "array",
        maxItems: 50,
        description: "Parts that the walls don't show, such as a porch. Replaces the earlier list; [] takes them off.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", maxLength: 40 },
            from: { description: "One corner of the rectangle around its posts or walls, on the floor plan. The side at the house lies on the outside of the wall." },
            to: { description: "The opposite corner." },
            form: { enum: ["gable", "hip", "shed", "flat"], description: "Default gable, which runs into the main roof." },
            ...SLOPES,
            ridge: { enum: ["x", "y"] },
            high: { enum: [...ROOF_SIDES], description: "shed: the side where it is highest. Default: the side at the house." },
            plate: { ...LEN, description: "Top of its beam above the floor. Default: as the walls; a shed ends just under the edge of the main roof." },
            eave: LEN,
            rake: LEN,
          },
          required: ["from", "to"],
          additionalProperties: false,
        },
      },
      walls: { type: "array", minItems: 1, items: { type: "string" }, description: "Only the building of these walls. Default: every building in the drawing." },
      outline: { type: "array", minItems: 4, maxItems: 200, description: "Or the corners of the building, where no walls are drawn." },
      at: { description: 'Where the lower left corner of the roof plan goes, or "plan": right on the floor plan, which wants a layer of its own. Default: at the right of what is there.' },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
      color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { units } = s.doc;
    const len = (o: Record<string, unknown>, k: string, name = k) => {
      if (o[k] === undefined) return undefined;
      const v = lengthArg(o[k], units, name);
      if (v < 0 || (v === 0 && k === "plate")) throw bad(`"${name}" must ${k === "plate" ? "be more than" : "not be below"} zero.`, name);
      return v;
    };
    const point = (v: unknown, name: string) => pointArg(v, units, name);

    // What it covers.
    if (a.walls !== undefined && a.outline !== undefined) throw bad('Give either "walls" or "outline".');
    let rings: Vec2[][] | undefined;
    if (a.outline !== undefined) rings = [(a.outline as unknown[]).map((p, i) => point(p, `outline[${i}]`))];
    else {
      let walls = planWalls(s.doc);
      if (a.walls !== undefined) {
        const picked = new Set(idsArg(a.walls, "walls").map((id) => entityById(s, id)).filter((e): e is WallEntity => e.kind === "wall").map((e) => e.id));
        walls = walls.filter((w) => picked.has(w.id));
      }
      rings = buildingOutlines(walls);
    }
    const roofs = roofsOf(s.doc);
    const meets = (r: FoundRoof) => r.spec.rings.some((x) => rings!.some((y) => x.some((p) => p.x >= Math.min(...y.map((q) => q.x)) - 1 && p.x <= Math.max(...y.map((q) => q.x)) + 1 && p.y >= Math.min(...y.map((q) => q.y)) - 1 && p.y <= Math.max(...y.map((q) => q.y)) + 1)));
    // One made from an outline is meant when no walls are there either.
    const old = roofs.find(meets) ?? (rings.length || roofs.length !== 1 ? undefined : roofs[0]);
    if (!rings.length && old && !old.spec.walls) rings = old.spec.rings;
    if (!rings.length) throw new CommandError("no_result", "There is no building to roof: it needs at least three walls that touch each other and stand around a space. Lines and rectangles are not walls; for those give the corners as \"outline\".");
    const slanted = rings.find((r) => !squareCorners(r));
    if (slanted) throw new CommandError("no_result", "This building has slanted outside walls or is turned on the drawing. draw.roof only does buildings with level and upright walls.");

    const usual = usualRoof(units);
    const was = old?.spec;
    const form = (a.form ?? was?.form ?? "gable") as RoofSpec["form"];
    const extras = a.extras === undefined ? was?.extras : (a.extras as Record<string, unknown>[]).map((x, i): RoofExtra => {
      const [p, q] = [point(x.from, `extras[${i}].from`), point(x.to, `extras[${i}].to`)];
      const rect = { minX: Math.min(p.x, q.x), minY: Math.min(p.y, q.y), maxX: Math.max(p.x, q.x), maxY: Math.max(p.y, q.y) };
      if (rect.maxX - rect.minX < 100 || rect.maxY - rect.minY < 100) throw bad(`extras[${i}] is less than 100 mm wide.`, `extras[${i}]`);
      const kind = (x.form ?? "gable") as RoofExtra["form"];
      if (x.high !== undefined && kind !== "shed") throw bad(`extras[${i}]: "high" is only for a shed.`, `extras[${i}].high`);
      const slope = slopeOf(x, ` in extras[${i}]`);
      const sizes = Object.fromEntries((["plate", "eave", "rake"] as const).flatMap((k) => { const v = len(x, k, `extras[${i}].${k}`); return v === undefined ? [] : [[k, v]]; }));
      const name = typeof x.name === "string" ? x.name.trim() : "";
      return { ...rect, form: kind, ...(name ? { name } : {}), ...(slope === undefined ? {} : { slope }), ...(x.ridge ? { ridge: x.ridge as "x" | "y" } : {}), ...(x.high ? { high: x.high as RoofExtra["high"] } : {}), ...sizes };
    });
    const ridge = (a.ridge ?? was?.ridge) as "x" | "y" | undefined;
    if (a.high !== undefined && form !== "shed") throw bad('"high" is only for a shed roof.', "high");
    const high = (a.high ?? (form === "shed" ? was?.high : undefined)) as RoofSpec["high"];
    const spec: RoofSpec = {
      form,
      ...(ridge ? { ridge } : {}),
      ...(high ? { high } : {}),
      slope: slopeOf(a) ?? was?.slope ?? usual.slope,
      plate: len(a, "plate") ?? was?.plate ?? usual.plate,
      heel: len(a, "heel") ?? was?.heel ?? usual.heel,
      eave: len(a, "eave") ?? was?.eave ?? usual.eave,
      rake: len(a, "rake") ?? was?.rake ?? usual.rake,
      fascia: len(a, "fascia") ?? was?.fascia ?? usual.fascia,
      ...(extras?.length ? { extras } : {}),
      rings,
      walls: a.outline === undefined && !(was && !was.walls && rings === was.rings),
    };
    if (!readRoof(spec)) throw bad("These sizes are too large for a roof.");

    const drawing = roofDrawing(spec);
    const layer = layerByRef(s, a.layer ?? old?.carrier.layerId ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    if (old) assertLayerWritable(layerByRef(s, old.carrier.layerId));
    const cover = drawing.parts.map(coverOf).reduce<BBox>((b, c) => ({ minX: Math.min(b.minX, c.minX), minY: Math.min(b.minY, c.minY), maxX: Math.max(b.maxX, c.maxX), maxY: Math.max(b.maxY, c.maxY) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    const gone = new Set(old?.members.map((e) => e.id));
    let by: Vec2;
    if (a.at === "plan") by = { x: 0, y: 0 };
    else if (a.at !== undefined) {
      const p = point(a.at, "at");
      by = { x: p.x - cover.minX, y: p.y - cover.minY };
    } else if (old) by = old.by;
    else {
      const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
      const box = s.doc.entities.reduce<BBox | null>((b, e) => (shown.has(e.layerId) && !e.bufferOf && e.kind !== "guide" ? grown(b, entityBBox(e, s.index.ctx)) : b), null);
      by = { x: box ? box.maxX + 25 * (layer.scale || 1) - cover.minX : 0, y: 0 };
    }
    const color = (a.color ?? old?.carrier.style?.color) as string | undefined;
    const { group, shapes } = roofShapes(drawing, spec, { by, layer, units, newId, ...(old?.carrier.groups?.length ? { group: old.carrier.groups.at(-1)! } : {}), ...(color ? { color } : {}) });
    const ops: Op[] = [];
    for (let i = s.doc.entities.length - 1; i >= 0; i--) if (gone.has(s.doc.entities[i].id)) ops.push({ op: "remove", entity: s.doc.entities[i], index: i });
    // Groups around the roof plan stay.
    const outer = old?.carrier.groups?.slice(0, -1) ?? [];
    const n = s.doc.entities.length - ops.length;
    shapes.forEach((e, i) => ops.push({ op: "add", entity: outer.length ? ({ ...e, groups: [...outer, ...(e.groups ?? [])] } as Entity) : e, index: n + i }));
    s.commit({ label: "Roof Plan", ops });

    const size = roofSizes(drawing);
    const assumed = (["plate", ...(form === "flat" ? [] : ["rise", "heel"]), "eave", "rake"] as const).filter((k) => a[k] === undefined && !was && !(k === "rise" && a.degrees !== undefined));
    const l = (mm: number) => formatLength(mm, units);
    return {
      group,
      name: ROOF_PLAN,
      ...(old ? { replaced: true } : {}),
      form,
      ...(form === "flat" ? {} : { slope: slopeWords(spec.slope, units) }),
      topAboveFloor: l(size.top),
      planArea: formatArea(size.plan, units),
      surface: formatArea(size.surface, units),
      lengths: Object.fromEntries((["ridge", "hip", "valley", "eave", "rake"] as const).filter((k) => size[k] > 1).map((k) => [k, l(size[k])])),
      created: shapes.map((e) => e.id),
      bbox: { minX: cover.minX + by.x, minY: cover.minY + by.y, maxX: cover.maxX + by.x, maxY: cover.maxY + by.y },
      ...(assumed.length ? { notes: [`Not given, so usual sizes are used: ${assumed.map((k) => `${k} ${k === "rise" ? slopeWords(spec.slope, units) : l(spec[k as "plate"])}`).join(", ")}. Check them against what is to be built.`] } : {}),
    };
  },
});
