// draw.section: the building cut through, from its floor plan and roof plan (state/sections).
import { entityBBox, unionBox } from "../../kernel/prims";
import { cutsThrough } from "../../kernel/section";
import type { BBox, Entity } from "../../kernel/types";
import { formatLength } from "../../kernel/units";
import type { Vec2 } from "../../kernel/vec";
import type { Op } from "../../state/ops";
import { PLAN_DIMS } from "../../state/planDims";
import { roofsOf } from "../../state/roof";
import { type FoundSection, LOOK_WAYS, SECTION, type SectionLook, sectionSet, sectionShapes, sectionsOf, usualSection } from "../../state/sections";
import { type Look, MARK_R, markShapes, nextNumber, titleFollows, titleShapes, viewTitles } from "../../state/viewMarks";
import { CommandError, assertLayerWritable, layerByRef, lengthArg, pointArg, register } from "../registry";
import { newId } from "../session";

const LEN = { type: ["number", "string"] };
const bad = (message: string, argument?: string) => new CommandError("bad_args", message, argument ? { argument } : undefined);
/** Paper mm from the drawing down to its title. */
const TITLE = 10;
/** Paper mm from the dimensions of a plan to the circle of the mark. */
const PAST = 15;
const SIZES = ["ground", "footing", "roofDepth", "insulation"] as const;

register({
  name: "draw.section",
  summary:
    "Draw a building section: the house cut through from the footings to the roof, from its floor plan and its roof plan. Walls, windows, floor, roof and foundation where the cut goes through them, and behind it the rooms with their doors and windows, room names, heights, and a title. It also puts the section mark on the floor plan. " +
    `It needs a roof plan first, from draw.roof. {} cuts across the ridge at a good place. Named "${SECTION}". Called again without look and cut it draws the sections that are there anew after a change, in their places; with another look or cut it adds one.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      look: { enum: LOOK_WAYS, description: "Which way one looks on the floor plan. Default: along the ridge." },
      cut: { ...LEN, description: "Where the cut runs on the floor plan: its y when looking up or down, its x when looking left or right. Default: through windows near the middle, not along a wall." },
      section: { type: "string", description: "The group of a section that is there, to change that one." },
      ceiling: { enum: ["flat", "open"], description: "flat (default): a ceiling at the top of the walls with an attic above. open: rooms up to the roof." },
      insulation: { ...LEN, description: `Height of the insulation over a flat ceiling, 0 for none. Default 14" or 350 mm.` },
      roofDepth: { ...LEN, description: `Thickness of the roof: rafters or top chords. Default 5 1/2" or 140 mm.` },
      ground: { ...LEN, description: `How far the ground lies below the floor. Default 8" or 200 mm, or as in the outside views.` },
      footing: { ...LEN, description: `Bottom of the footings below the ground, 0 to leave the foundation out. Default 36" or 900 mm: what is right depends on the frost at the place.` },
      mark: { type: "boolean", description: "Put the section mark on the floor plan. Default true for a new section with a title." },
      titles: { type: "boolean", description: "A title with number and scale under a new section. Default true." },
      roof: { type: "string", description: "The group of the roof plan, when the drawing has several." },
      at: { description: "Lower left corner of a new section. Default: at the right of what is there." },
      layer: { type: "string", description: "Layer id or name (the active layer when omitted). Its scale sets the size of the words." },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { units } = s.doc;
    const roofs = roofsOf(s.doc);
    if (!roofs.length) throw new CommandError("no_result", "A building section needs the roof: call draw.roof first. It works out the roof from the walls and holds the wall height and the porches.");
    const all = sectionsOf(s.doc);
    const groupOf = (x: { carrier: Entity }) => x.carrier.groups?.at(-1) ?? x.carrier.id;
    const chosen = a.section === undefined ? undefined : all.find((x) => groupOf(x) === a.section);
    if (a.section !== undefined && !chosen) throw new CommandError("not_found", `No building section has the group "${a.section}".`, { argument: "section" });
    const wanted = a.roof ?? (roofs.length > 1 ? chosen?.recipe.roof : undefined);
    const roof = wanted === undefined ? roofs[0] : roofs.find((r) => groupOf(r) === wanted);
    if (!roof) throw new CommandError("not_found", `No roof plan has the group "${wanted}".`, { argument: "roof" });
    if (wanted === undefined && roofs.length > 1) throw bad(`The drawing has ${roofs.length} roof plans. Give the group of the one you mean: ${roofs.map(groupOf).join(", ")}.`, "roof");
    const set = sectionSet(s.doc, roof);
    if (!set) throw new CommandError("no_result", "The walls under this roof plan are gone or don't show. A section is cut through walls.");

    const len = (k: string, most: number) => {
      if (a[k] === undefined) return undefined;
      const v = lengthArg(a[k], units, k);
      if (!(v >= 0 && v <= most)) throw bad(`"${k}" must be from 0 to ${formatLength(most, units)}.`, k);
      return v;
    };
    const sizes = { ground: len("ground", 10000), footing: len("footing", 10000), roofDepth: len("roofDepth", 1000), insulation: len("insulation", 2000) };
    if (sizes.roofDepth === 0) throw bad('"roofDepth" must be more than 0.', "roofDepth");
    const old = all.filter((x) => roofs.length === 1 || x.recipe.roof === set.roof);
    const outside = s.doc.entities.flatMap((e) => (e.kind === "polyline" && e.elevation && !e.bufferOf && (roofs.length === 1 || e.elevation.roof === set.roof) ? [e.elevation.ground] : []))[0];
    const usual = { ...usualSection(units), ...(outside === undefined ? {} : { ground: outside }) };
    const lookOf = (from: FoundSection | undefined, look: Look, cut: number): SectionLook => {
      const r = from?.recipe ?? old[0]?.recipe;
      const size = Object.fromEntries(SIZES.map((k) => [k, sizes[k] ?? r?.[k] ?? usual[k]])) as Record<(typeof SIZES)[number], number>;
      return { look, cut, ...size, ceiling: (a.ceiling as SectionLook["ceiling"]) ?? r?.ceiling ?? usual.ceiling };
    };
    const cut = a.cut === undefined ? undefined : lengthArg(a.cut, units, "cut");
    let jobs: { was?: FoundSection; look: SectionLook }[];
    if (!chosen && a.look === undefined && cut === undefined && old.length) jobs = old.map((was) => ({ was, look: lookOf(was, was.recipe.look, was.recipe.cut) }));
    else {
      const look = (a.look as Look | undefined) ?? chosen?.recipe.look ?? set.way;
      const turned = chosen && (look === "up" || look === "down") !== (chosen.recipe.look === "up" || chosen.recipe.look === "down");
      const place = cut ?? (chosen && !turned ? chosen.recipe.cut : set.best(look));
      const was = chosen ?? old.find((x) => x.recipe.look === look && Math.abs(x.recipe.cut - place) < 1);
      jobs = [{ ...(was ? { was } : {}), look: lookOf(was, look, place) }];
    }
    for (const j of jobs)
      if (!cutsThrough(set.spec(j.look), j.look.look, j.look.cut)) {
        const flat = j.look.look === "up" || j.look.look === "down";
        const v = roof.spec.rings.flat().map((p) => (flat ? p.y : p.x));
        throw bad(`A cut at ${flat ? "y" : "x"} ${formatLength(j.look.cut, units)} misses the building, which goes from ${formatLength(Math.min(...v), units)} to ${formatLength(Math.max(...v), units)}.`, "cut");
      }

    const layer = layerByRef(s, a.layer ?? old[0]?.carrier.layerId ?? s.doc.activeLayerId);
    assertLayerWritable(layer);
    for (const j of jobs) if (j.was) assertLayerWritable(layerByRef(s, j.was.carrier.layerId));
    if (a.at !== undefined && jobs.every((j) => j.was)) throw bad('This section is there already and keeps its place; move it like any group. "at" is for a new one.', "at");
    const k = layer.scale || 1;
    const titled = a.titles !== false;
    const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
    const boxOf = (want: (e: Entity) => boolean) =>
      s.doc.entities.reduce<BBox | null>((b, e) => {
        const c = shown.has(e.layerId) && !e.bufferOf && e.kind !== "guide" && want(e) ? entityBBox(e, s.index.ctx) : null;
        return b && c ? unionBox(b, c) : (b ?? c);
      }, null);
    const placeFor = (look: SectionLook): Vec2 => {
      const { box } = sectionShapes(s.doc, set, look, { at: { x: 0, y: 0 }, layer, newId });
      const foot = titled ? (TITLE + 8) * k : 0;
      if (a.at !== undefined) {
        const p = pointArg(a.at, units, "at");
        return { x: p.x - box.minX, y: p.y + foot - box.minY };
      }
      const there = boxOf(() => true);
      return there ? { x: there.maxX + 40 * k - box.minX, y: there.minY + foot - box.minY } : { x: 0, y: 0 };
    };

    const titles = viewTitles(s.doc);
    const gone = new Set<string>();
    const fresh: Entity[] = [];
    const along: Op[] = [];
    const views = jobs.map(({ was, look }) => {
      const at = was?.at ?? placeFor(look);
      const on = was && a.layer === undefined ? layerByRef(s, was.carrier.layerId) : layer;
      const group = was?.carrier.groups?.at(-1);
      const m = sectionShapes(s.doc, set, look, { at, layer: on, newId, ...(group ? { group } : {}) });
      for (const e of was?.members ?? []) gone.add(e.id);
      const outer = was?.carrier.groups?.slice(0, -1) ?? [];
      let title = titles.find((t) => t.group === was?.recipe.title)?.group;
      let number: string | undefined;
      const extra: Entity[] = [];
      if (!was && titled) {
        const p = { x: at.x + m.walls[0], y: at.y + m.box.minY - TITLE * k };
        number = nextNumber(s.doc, on.id, p);
        const t = titleShapes(s.doc, { number, name: "BUILDING SECTION", at: p }, { layer: on, newId });
        title = t.group;
        extra.push(...t.shapes);
      }
      if (title) m.ground.section = { ...m.ground.section!, title };
      if (was && title) along.push(...titleFollows(s.doc, s.index.ctx, was.members, m.shapes, on.scale || 1, title));
      // The mark on the plan, on both sides past the roof and the dimensions there. A section that is cut elsewhere takes it along.
      const mine = (e: Entity) => e.kind === "text" && e.view?.of !== undefined && e.view.of === title;
      const marks = was && title ? s.doc.entities.filter(mine) : [];
      const moved = was && (was.recipe.look !== look.look || Math.abs(was.recipe.cut - look.cut) > 0.5);
      if (title && (a.mark === true ? !marks.length || moved : was ? moved && marks.length > 0 : a.mark !== false)) {
        const groups = new Set(marks.map((e) => e.groups?.at(-1)));
        for (const e of s.doc.entities) if (groups.has(e.groups?.at(-1)) && e.groups?.length) gone.add(e.id);
        const flat = look.look === "up" || look.look === "down";
        const dims = boxOf((e) => !!e.tags?.includes(PLAN_DIMS));
        const v = m.line.map((p) => (flat ? p.x : p.y));
        // Past the dimensions there is no line needed over them; next to another drawing the mark stays close.
        const end = (edge: number, way: 1 | -1) => {
          const far = edge + way * PAST * k;
          const [a0, a1] = [edge + way * k, far + way * 2 * MARK_R * k].sort((p, q) => p - q);
          const [b0, b1] = [look.cut - MARK_R * k, look.cut + MARK_R * k];
          const taken = boxOf((e) => {
            const c = gone.has(e.id) ? null : entityBBox(e, s.index.ctx);
            return !!c && (flat ? c.minX < a1 && c.maxX > a0 && c.minY < b1 && c.maxY > b0 : c.minY < a1 && c.maxY > a0 && c.minX < b1 && c.maxX > b0);
          });
          return dims && !taken ? far : edge + way * 4 * k;
        };
        const from = end(Math.min(...v, ...(dims ? [flat ? dims.minX : dims.minY] : [])), -1);
        const to = end(Math.max(...v, ...(dims ? [flat ? dims.maxX : dims.maxY] : [])), 1);
        const ends = flat ? [{ x: from, y: look.cut }, { x: to, y: look.cut }] : [{ x: look.cut, y: from }, { x: look.cut, y: to }];
        const plan = s.doc.layers.find((l) => l.id === (marks[0]?.layerId ?? on.id)) ?? on;
        extra.push(...markShapes({ kind: "section", of: title, from: ends[0], to: ends[1], look: look.look }, { layer: plan, newId }).shapes);
      }
      for (const e of m.shapes) fresh.push(outer.length ? ({ ...e, groups: [...outer, ...(e.groups ?? [])] } as Entity) : e);
      fresh.push(...extra);
      return { group: m.group, look: look.look, cut: formatLength(look.cut, units), ...(number ? { number } : {}), ...(was ? { replaced: true } : {}), bbox: { minX: m.box.minX + at.x, minY: m.box.minY + at.y, maxX: m.box.maxX + at.x, maxY: m.box.maxY + at.y } };
    });
    const ops: Op[] = [];
    for (let i = s.doc.entities.length - 1; i >= 0; i--) if (gone.has(s.doc.entities[i].id)) ops.push({ op: "remove", entity: s.doc.entities[i], index: i });
    const n = s.doc.entities.length - ops.length;
    fresh.forEach((e, i) => ops.push({ op: "add", entity: e, index: n + i }));
    s.commit({ label: "Building Section", ops: [...along, ...ops] });

    const { look } = jobs[0];
    const l = (mm: number) => formatLength(mm, units);
    const words = { ground: `ground ${l(look.ground)} below the floor`, footing: `footings ${l(look.footing)} below the ground`, roofDepth: `roof ${l(look.roofDepth)} thick`, insulation: `${l(look.insulation)} of insulation over the ceiling` };
    const assumed = old.length ? [] : SIZES.filter((x) => sizes[x] === undefined && look[x] > 0 && !(x === "ground" && outside !== undefined) && !(x === "insulation" && look.ceiling === "open")).map((x) => words[x]);
    const notes = [
      ...(set.assumed ? [`${set.assumed === 1 ? "One door or window has" : `${set.assumed} doors and windows have`} no height yet, so usual heights are drawn. Give the real ones with draw.schedule and call this again.`] : []),
      ...(assumed.length ? [`Not given, so assumed: ${assumed.join(", ")}, a concrete floor on the ground. What the structure needs is for an engineer or the local rules to say.`] : []),
    ];
    return { name: SECTION, views, created: fresh.map((e) => e.id), ...(notes.length ? { notes } : {}) };
  },
});
