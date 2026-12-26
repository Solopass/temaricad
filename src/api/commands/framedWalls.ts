// draw.wallSection: an outside wall of a house cut from its footing to its roof, with close-ups (state/framedWalls).
import { type WallView, framedWall } from "../../kernel/framedWall";
import { entityBBox, unionBox } from "../../kernel/prims";
import { isImperial } from "../../kernel/panels";
import { ROOF_SIDES, type RoofSide } from "../../kernel/roof";
import type { BBox, Entity, Layer } from "../../kernel/types";
import { formatLength } from "../../kernel/units";
import type { Vec2 } from "../../kernel/vec";
import { COVERS, elevationsOf } from "../../state/elevations";
import { type FoundWallCut, WALL_CUT, type WallCutLook, type WallPlace, usualWallCut, viewName, wallCutSet, wallCutShapes, wallCutsOf } from "../../state/framedWalls";
import type { Op } from "../../state/ops";
import { planWalls } from "../../state/planDims";
import { roofsOf } from "../../state/roof";
import { sectionsOf } from "../../state/sections";
import { type Look, markShapes, nextNumber, titleFollows, titleShapes, viewTitles } from "../../state/viewMarks";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId } from "../session";

const LEN = { type: ["number", "string"] };
const bad = (message: string, argument?: string) => new CommandError("bad_args", message, argument ? { argument } : undefined);
/** Paper mm from a picture down to its title, and from there to the next picture. */
const TITLE = 12;
const BELOW = 16;
/** With the outside at the left one looks this way on the plan. */
const LOOKING: Record<RoofSide, Look> = { bottom: "left", top: "right", left: "up", right: "down" };
const OUTWARD: Record<RoofSide, Vec2> = { bottom: { x: 0, y: -1 }, top: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
const SIZES = { ground: [0, 3000], footing: [300, 5000], insulation: [0, 1000], roofDepth: [100, 700] } as const;
type Size = keyof typeof SIZES;

register({
  name: "draw.wallSection",
  summary:
    "Draw a wall section of a wood-framed house: one outside wall cut from its footing to its roof at a large scale, with everything it is made of named and measured: footing, foundation wall, slab, insulation, anchor bolts, studs, sheathing, siding, header and window, ceiling, trusses or rafters, eave. With it come details at twice that scale: slab edge, eave, and window sill and head where the cut goes through a window. The floor plan gets a section mark, the wall section marks for its details. " +
    `It needs a roof plan first, from draw.roof. The wall's thickness, the window and the roof come from the plans; the rest are usual sizes unless given. {} takes a wall under an eave with a window. Named "${WALL_CUT}". Called again without side and cut it draws what is there anew after a change, in its place. For panel walls use draw.sections.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      side: { enum: [...ROOF_SIDES], description: "Side of the building by the page: bottom is at the foot of the plan. It must be under an eave, not at a gable." },
      cut: { ...LEN, description: "Where along that side: its x on the plan for bottom and top, its y for left and right. Through a window or door it shows that. Default: through a window near the middle." },
      details: { type: "boolean", description: "Draw the details too. Default true." },
      siding: { enum: COVERS, description: "Default as in the outside views, else lap-siding." },
      roofing: { enum: COVERS, description: "Default as in the outside views, else shingles." },
      ground: { ...LEN, description: `How far the ground lies below the floor. Default as in the other views, else 8" or 200 mm.` },
      footing: { ...LEN, description: `Bottom of the footing below the ground. Default as in the building section, else 36" or 900 mm: what is right depends on the frost at the place.` },
      ceiling: { enum: ["flat", "open"], description: "flat (default): trusses with a level ceiling. open: rafters with the ceiling under them." },
      insulation: { ...LEN, description: `Insulation over a flat ceiling. Default 14" or 350 mm.` },
      roofDepth: { ...LEN, description: `Rafters with what lies on them, for an open ceiling. Default 11 1/2" or 290 mm.` },
      titles: { type: "boolean", description: "Titles with number and scale, and the marks that point to them. Default true." },
      roof: { type: "string", description: "The group of the roof plan, when the drawing has several." },
      at: { description: "Lower left corner of new views together. Default: at the right of what is there." },
      layer: { type: "string", description: `Layer of the wall section. Default: a layer "Wall sections" at 3/4" = 1'-0" or 1:20, made when needed.` },
      detailLayer: { type: "string", description: `Layer of the details. Default: a layer "Details" at 1 1/2" = 1'-0" or 1:10.` },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { units } = s.doc;
    const roofs = roofsOf(s.doc);
    if (!roofs.length) throw new CommandError("no_result", "A wall section needs the roof: call draw.roof first. It works out the roof from the walls and holds the wall height and the slope.");
    const idOf = (r: { carrier: Entity }) => r.carrier.groups?.at(-1) ?? r.carrier.id;
    const roof = a.roof === undefined ? roofs[0] : roofs.find((r) => idOf(r) === a.roof);
    if (!roof) throw new CommandError("not_found", `No roof plan has the group "${a.roof}".`, { argument: "roof" });
    if (a.roof === undefined && roofs.length > 1) throw bad(`The drawing has ${roofs.length} roof plans. Give the group of the one you mean: ${roofs.map(idOf).join(", ")}.`, "roof");
    const set = wallCutSet(s.doc, roof);
    if (!set) throw new CommandError("no_result", "The walls under this roof plan are gone or don't show. A wall section is cut through a wall.");

    const sizes: Partial<Record<Size, number>> = {};
    for (const key of Object.keys(SIZES) as Size[]) {
      if (a[key] === undefined) continue;
      const [least, most] = SIZES[key];
      const v = lengthArg(a[key], units, key);
      if (!(v >= least && v <= most)) throw bad(`"${key}" must be from ${formatLength(least, units)} to ${formatLength(most, units)}.`, key);
      sizes[key] = v;
    }
    const mine = <T extends { recipe: { roof: string } }>(x: T) => roofs.length === 1 || x.recipe.roof === set.roof;
    const old = wallCutsOf(s.doc).filter(mine);
    const cut = a.cut === undefined ? undefined : lengthArg(a.cut, units, "cut");

    // What the other views of this house were drawn with.
    const [house, outside] = [sectionsOf(s.doc).filter(mine)[0]?.recipe, elevationsOf(s.doc).filter(mine)[0]?.recipe];
    const usual = {
      ...usualWallCut(units), roofDepth: isImperial(units) ? 11.5 * 25.4 : 290,
      ...(outside ? { siding: outside.siding, roofing: outside.roofing, ground: outside.ground } : {}),
      ...(house ? { ground: house.ground, footing: Math.max(house.footing, SIZES.footing[0]), ceiling: house.ceiling, insulation: house.insulation } : {}),
    };
    if (house && !house.footing) usual.footing = usualWallCut(units).footing;
    const lookOf = (p: { side: RoofSide; cut: number }, from: WallCutLook | undefined): WallCutLook => {
      const r = from ?? old[0]?.recipe ?? usual;
      const pick = <K extends "siding" | "roofing" | "ceiling">(k: K) => (a[k] as WallCutLook[K] | undefined) ?? r[k];
      return { side: p.side, cut: p.cut, siding: pick("siding"), roofing: pick("roofing"), ceiling: pick("ceiling"), ground: sizes.ground ?? r.ground, footing: sizes.footing ?? r.footing, insulation: sizes.insulation ?? r.insulation, roofDepth: sizes.roofDepth ?? r.roofDepth };
    };

    // Sets of views that belong to one cut.
    const sets = new Map<string, FoundWallCut[]>();
    for (const v of old) sets.set(`${v.recipe.side} ${Math.round(v.recipe.cut)}`, [...(sets.get(`${v.recipe.side} ${Math.round(v.recipe.cut)}`) ?? []), v]);
    const refuse = (side: string, at: number | undefined, why: string) =>
      bad(`A cut through the ${side} side${at === undefined ? "" : ` at ${formatLength(at, units)}`} ${why}. Leave out side and cut for a place that works.`, at === undefined ? "side" : "cut");
    const jobs: { was: FoundWallCut[]; place: WallPlace; look: WallCutLook }[] = [];
    if (a.side === undefined && cut === undefined && old.length) {
      for (const was of sets.values()) {
        const { recipe } = was[0];
        const place = set.place(recipe.side, recipe.cut);
        if (typeof place === "string") throw refuse(recipe.side, recipe.cut, place);
        jobs.push({ was, place, look: lookOf(recipe, recipe) });
      }
    } else {
      const side = a.side as RoofSide | undefined;
      if (cut !== undefined && !side) throw bad('Give "side" with "cut": which wall it is.', "side");
      const place = cut === undefined ? set.best(side) : set.place(side!, cut);
      if (typeof place === "string") {
        if (side) throw refuse(side, cut, place);
        throw new CommandError("no_result", `No wall was found to cut: the last one tried ${place}.`);
      }
      const was = sets.get(`${place.side} ${Math.round(place.cut)}`) ?? [];
      jobs.push({ was, place, look: lookOf(place, was[0]?.recipe) });
    }

    // Large pictures want layers with a scale of their own.
    const ops: Op[] = [];
    const layers = [...s.doc.layers];
    const layerFor = (ref: unknown, name: string, scale: number): Layer => {
      if (ref !== undefined) return layerByRef(s, ref);
      for (let n = 1; ; n++) {
        const full = n === 1 ? name : `${name} ${n}`;
        const there = layers.find((l) => l.name === full);
        if (there && (there.scale !== scale || there.locked || there.frozen || !there.visible)) continue;
        if (there) return there;
        const layer: Layer = { id: newId("layer"), name: full, visible: true, locked: false, scale };
        ops.push({ op: "layer", before: null, after: layer, index: layers.length });
        layers.push(layer);
        return layer;
      }
    };
    const own = (v: FoundWallCut | undefined) => (v ? layerByRef(s, v.carrier.layerId) : undefined);
    const wallLayer = (a.layer === undefined ? own(old.find((v) => v.recipe.view === "wall")) : undefined) ?? layerFor(a.layer, "Wall sections", isImperial(units) ? 16 : 20);
    const wantsDetails = a.details !== false && (jobs.some((j) => !j.was.length) || a.details === true || old.some((v) => v.recipe.view !== "wall"));
    const detailLayer = !wantsDetails ? wallLayer : ((a.detailLayer === undefined ? own(old.find((v) => v.recipe.view !== "wall")) : undefined) ?? layerFor(a.detailLayer, "Details", isImperial(units) ? 8 : 10));
    for (const l of [wallLayer, detailLayer]) assertLayerWritable(l);
    for (const j of jobs) for (const v of j.was) assertLayerWritable(layerByRef(s, v.carrier.layerId));
    if (a.at !== undefined && jobs.every((j) => j.was.length)) throw bad('These views are there already and keep their places; move them like any group. "at" is for new ones.', "at");
    const doc = { ...s.doc, layers };

    const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
    const there = s.doc.entities.reduce<BBox | null>((b, e) => {
      const c = shown.has(e.layerId) && !e.bufferOf && e.kind !== "guide" ? entityBBox(e, s.index.ctx) : null;
      return b && c ? unionBox(b, c) : (b ?? c);
    }, null);
    const titled = a.titles !== false;
    const titles = viewTitles(s.doc);
    const gone = new Set<string>();
    const fresh: Entity[] = [];
    const along: Op[] = [];
    const numbers = new Map<string, number>();
    const told: { view: WallView; group: string; number?: string; replaced?: true; bbox: BBox }[] = [];

    for (const j of jobs) {
      const wall = framedWall(set.spec(j.place, j.look));
      const has = (v: WallView) => j.was.find((x) => x.recipe.view === v);
      const views = (["wall", "base", "eave", "sill", "head"] as WallView[]).filter((v) => wall.box[v] && (has(v) || v === "wall" || (wantsDetails && (!j.was.length || a.details === true || j.was.some((x) => x.recipe.view !== "wall")))));
      // A window that is gone takes its details along.
      for (const x of j.was) if (!views.includes(x.recipe.view)) gone.add(x.recipe.title ?? "").add(idOf(x));
      const recipe = { ...j.look, made: j.place.made, roof: set.roof };
      const titleOf = new Map<WallView, string>();
      const at = new Map<WallView, Vec2>();
      // New ones: the wall at the left, the details two by two beside it.
      const start = a.at === undefined ? { x: there ? there.maxX + 40 * (s.doc.layers.find((l) => l.id === s.doc.activeLayerId)?.scale || 1) : 0, y: there?.minY ?? 0 } : pointArg(a.at, units, "at");
      const foot = (l: Layer) => (titled ? (TITLE + 8) * l.scale : 0);
      const cells = views.map((view) => {
        const layer = has(view) ? own(has(view))! : view === "wall" ? wallLayer : detailLayer;
        return { view, layer, box: wallCutShapes(wall, view, recipe, { at: { x: 0, y: 0 }, layer, newId }).box };
      });
      const main = cells.find((c) => c.view === "wall")!;
      let x = has("wall") ? there!.maxX + 20 * main.layer.scale : start.x;
      if (!has("wall")) {
        at.set("wall", { x: x - main.box.minX, y: start.y + foot(main.layer) - main.box.minY });
        x += main.box.maxX - main.box.minX + 12 * main.layer.scale;
      }
      const rest = cells.filter((c) => c.view !== "wall" && !has(c.view));
      const wide = Math.max(0, ...rest.filter((_c, i) => i % 2 === 0).map((c) => c.box.maxX - c.box.minX));
      let y = start.y;
      for (let i = 0; i < rest.length; i += 2) {
        const row = rest.slice(i, i + 2);
        row.forEach((c, n) => at.set(c.view, { x: x + n * (wide + 14 * c.layer.scale) - c.box.minX, y: y + foot(c.layer) - c.box.minY }));
        y += Math.max(...row.map((c) => foot(c.layer) + c.box.maxY - c.box.minY + BELOW * c.layer.scale));
      }

      for (const { view, layer } of cells) {
        const was = has(view);
        const group = was?.carrier.groups?.at(-1);
        const place = was?.at ?? at.get(view)!;
        const m = wallCutShapes(wall, view, recipe, { at: place, layer, newId, ...(group ? { group } : {}) });
        for (const e of was?.members ?? []) gone.add(e.id);
        const outer = was?.carrier.groups?.slice(0, -1) ?? [];
        let title = titles.find((t) => t.group === was?.recipe.title)?.group;
        let number: string | undefined;
        if (!was && titled) {
          const p = { x: place.x + m.left, y: place.y + m.box.minY - TITLE * layer.scale };
          const taken = numbers.get(layer.id) ?? 0;
          number = String(Math.max(Number(nextNumber(doc, layer.id, p)) || 1, taken + 1));
          numbers.set(layer.id, Number(number));
          const t = titleShapes(doc, { number, name: viewName(view, j.place.opening?.kind === "window"), at: p }, { layer, newId });
          title = t.group;
          fresh.push(...t.shapes);
        }
        if (title) {
          titleOf.set(view, title);
          m.carrier.wallCut = { ...m.carrier.wallCut!, title };
          if (was) along.push(...titleFollows(doc, s.index.ctx, was.members, m.shapes, layer.scale || 1, title));
        }
        for (const e of m.shapes) fresh.push(outer.length ? ({ ...e, groups: [...outer, ...(e.groups ?? [])] } as Entity) : e);
        told.push({ view, group: m.group, ...(number ? { number } : {}), ...(was ? { replaced: true as const } : {}), bbox: { minX: m.box.minX + place.x, minY: m.box.minY + place.y, maxX: m.box.maxX + place.x, maxY: m.box.maxY + place.y } });
        if (view === "wall") at.set("wall", place);
      }

      // Marks: on the plan for the wall section, on the wall section around every detail.
      const marksOf = (title: string) => {
        const groups = new Set(s.doc.entities.flatMap((e) => (e.kind === "text" && e.view?.of === title && e.groups?.length ? [e.groups.at(-1)!] : [])));
        return s.doc.entities.filter((e) => groups.has(e.groups?.at(-1) ?? ""));
      };
      const w = titleOf.get("wall");
      if (w && !has("wall")) {
        const walls = planWalls(s.doc);
        const plan = s.doc.layers.find((l) => l.id === walls[0]?.layerId && !l.locked) ?? layerByRef(s, s.doc.activeLayerId);
        const by = OUTWARD[j.place.side];
        const off = (p: Vec2, n: number) => ({ x: p.x + by.x * n * plan.scale, y: p.y + by.y * n * plan.scale });
        fresh.push(...markShapes({ kind: "section", of: w, from: off(j.place.out, 1), to: off(j.place.in, -1), look: LOOKING[j.place.side], whole: true }, { layer: plan, newId }).shapes);
      }
      const origin = at.get("wall")!;
      const wk = main.layer.scale;
      for (const [view, title] of titleOf) {
        if (view === "wall" || !titled) continue;
        const before = marksOf(title);
        // Someone who took the mark away doesn't get it back.
        if (has(view) && !before.length) continue;
        for (const e of before) gone.add(e.id);
        const b = wall.box[view]!;
        const spot = view === "eave" ? { x: wall.box.wall.u0 + 8 * wk, y: b.z1 + 9 * wk } : { x: wall.box.wall.u0 + 8 * wk, y: (b.z0 + b.z1) / 2 };
        const on = (p: Vec2) => ({ x: p.x + origin.x, y: p.y + origin.y });
        const [p, q] = [on({ x: b.u0, y: b.z0 }), on({ x: b.u1, y: b.z1 })];
        fresh.push(...markShapes({ kind: "detail", of: title, at: on(spot), around: { minX: p.x, minY: p.y, maxX: q.x, maxY: q.y } }, { layer: main.layer, newId }).shapes);
      }
    }

    const dead = (e: Entity) => gone.has(e.id) || (!!e.groups?.length && gone.has(e.groups.at(-1)!)) || (e.kind === "text" && !!e.view?.of && gone.has(e.view.of));
    for (let i = s.doc.entities.length - 1; i >= 0; i--) if (dead(s.doc.entities[i])) ops.push({ op: "remove", entity: s.doc.entities[i], index: i });
    const n = s.doc.entities.length - ops.filter((o) => o.op === "remove").length;
    fresh.forEach((e, i) => ops.push({ op: "add", entity: e, index: n + i }));
    s.commit({ label: "Wall Section", ops: [...along, ...ops] });

    const { look, place } = jobs[0];
    const l = (mm: number) => formatLength(mm, units);
    const guessed = old.length || house ? [] : [
      ...(sizes.footing === undefined ? [`the footing ${l(look.footing)} below the ground`] : []),
      ...(look.ceiling === "flat" && sizes.insulation === undefined ? [`${l(look.insulation)} of insulation over the ceiling`] : []),
    ];
    const notes = [
      ...(place.opening && set.assumed ? ["Not every door and window has its height yet, so a usual height may be drawn. Give the real ones with draw.schedule and call this again."] : []),
      ...(guessed.length ? [`Not given, so assumed: ${guessed.join(", ")}.`] : []),
      ...(old.length ? [] : ["Studs, bolts, insulation values, slab and footing sizes are usual ones for a wood-framed house on a slab. An engineer or the building department has to confirm them for the place."]),
    ];
    return { name: WALL_CUT, side: place.side, cut: l(place.cut), through: place.opening?.kind ?? "wall", views: told, created: fresh.map((e) => e.id), ...(notes.length ? { notes } : {}) };
  },
});
