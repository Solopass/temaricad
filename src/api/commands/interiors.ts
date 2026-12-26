// draw.interiors: the inside walls of kitchens, baths and other rooms, from the floor plan (state/interiors).
import { INSIDE_WAYS, type InsideWall, type InsideWay } from "../../kernel/interior";
import { isImperial } from "../../kernel/panels";
import { entityBBox, unionBox } from "../../kernel/prims";
import type { BBox, Entity, Layer } from "../../kernel/types";
import { formatLength } from "../../kernel/units";
import type { Vec2 } from "../../kernel/vec";
import { type FoundInterior, INTERIOR, type MadeInterior, type RoomInside, interiorShapes, interiorsOf, markPlace, notesFor, roomsInside, worthDrawing } from "../../state/interiors";
import type { Op } from "../../state/ops";
import { planPen } from "../../state/planViews";
import { SMALL_R, markShapes, nextNumber, titleFollows, titleShapes, viewTitles } from "../../state/viewMarks";
import { CommandError, assertLayerWritable, layerByRef, pointArg, register } from "../registry";
import { newId } from "../session";
import { ownLayer } from "./placePlan";

const bad = (message: string, argument?: string) => new CommandError("bad_args", message, argument ? { argument } : undefined);
/** Paper mm: from a view down to its title and the end of that, between two views, and the most a row takes. */
const TITLE = 9;
const FOOT = 18;
const APART = 14;
const WIDE = 420;

register({
  name: "draw.interiors",
  summary:
    "Draw views of the inside walls of rooms (interior elevations) from the floor plan, as for kitchens and baths: each wall seen from inside the room with its doors and windows, counters with cabinets, sinks, range, refrigerator, tub, toilet, tile and mirrors, with widths, heights, words, a title, and a mark on the plan that points to it. " +
    "It reads the fixtures (symbols such as sink, stove, toilet, tub) and the counters (lines along a wall, about 24\" from it) of rooms that have a name. {} draws the walls of all kitchens, baths and laundries that something stands at. " +
    `Named "${INTERIOR}". Called again without rooms it draws the views that are there anew after a change, in their places.`,
  mutates: true,
  args: {
    type: "object",
    properties: {
      rooms: { type: "array", minItems: 1, maxItems: 50, items: { type: "string" }, description: "Names of the rooms to draw. Default: the views that are there, else every room with fixtures." },
      look: { type: "array", minItems: 1, maxItems: 4, items: { enum: INSIDE_WAYS }, description: "Which walls, by the way one looks on the plan: up is the wall at the top of the page. Default: those that something stands at, or all of a room without fixtures." },
      cabinets: { type: "boolean", description: "Wall cabinets over the counters of a kitchen, which a plan doesn't show. Default true." },
      marks: { type: "boolean", description: "Marks on the plan that point to new views. Default true; only with titles." },
      titles: { type: "boolean", description: "A title with number and scale under each new view. Default true." },
      at: { description: "Lower left corner of new views together. Default: at the right of what is there." },
      layer: { type: "string", description: 'Layer id or name. Default: a layer "Interior elevations" at 1/2" = 1\'-0" or 1:25, made when needed.' },
    },
    additionalProperties: false,
  },
  run(s, a) {
    const { units } = s.doc;
    const all = roomsInside(s.doc, s.index.ctx);
    const old = interiorsOf(s.doc);
    const looks = a.look as InsideWay[] | undefined;
    const names = a.rooms as string[] | undefined;
    if (!all.length) throw new CommandError("no_result", "There is no room with a name inside walls. Give the rooms names with room.tag first.");
    const plain = (x: string) => x.replace(/\s+/g, " ").trim().toUpperCase();
    type Job = { room: RoomInside; wall: InsideWall; was?: FoundInterior };
    const jobs: Job[] = [];
    const lost: FoundInterior[] = [];
    const add = (room: RoomInside, wall: InsideWall) => {
      if (jobs.some((j) => j.room === room && j.wall === wall)) return;
      const was = old.find((x) => x.recipe.room === room.tag && x.recipe.look === wall.way);
      jobs.push({ room, wall, ...(was ? { was } : {}) });
    };
    if (names || (looks && !old.length) || !old.length) {
      const chosen = names
        ? names.flatMap((n) => {
            const hits = all.filter((r) => r.name === plain(n) || r.title === plain(n));
            if (!hits.length) throw new CommandError("not_found", `No room on the plan is called "${n}". There are: ${all.map((r) => r.name).join(", ")}.`, { argument: "rooms" });
            return hits;
          })
        : all.filter((r) => worthDrawing(r).length);
      for (const r of chosen) {
        const busy = worthDrawing(r);
        for (const w of looks ? r.walls.filter((x) => looks.includes(x.way)) : busy.length ? busy : r.walls) add(r, w);
      }
      if (!jobs.length) throw new CommandError("no_result", names || looks ? "These rooms have no such wall that is square to the page." : "No room with a name has fixtures or counters. Put sinks, stoves, toilets or tubs on the plan first, or name the rooms to draw.");
    } else {
      // All that are there, or those of one side.
      for (const x of old) {
        if (looks && !looks.includes(x.recipe.look)) continue;
        const room = all.find((r) => r.tag === x.recipe.room);
        const wall = room?.walls.find((w) => w.way === x.recipe.look);
        if (room && wall) add(room, wall);
        else lost.push(x);
      }
      if (!jobs.length) throw new CommandError("no_result", lost.length ? "The rooms of these views are gone from the plan. Delete the views, or give the names of rooms to draw." : "No view looks that way yet. Give the names of the rooms to draw.");
    }
    if (jobs.length > 60) throw bad(`That would be ${jobs.length} views. Name the rooms that matter.`, "rooms");

    const kept = old[0]?.carrier.layerId;
    const mine = a.layer === undefined && !old.length ? ownLayer(s.doc.layers, "Interior elevations", isImperial(units) ? 24 : 25) : null;
    const layer: Layer = mine?.layer ?? layerByRef(s, a.layer ?? kept ?? s.doc.activeLayerId);
    const doc = mine?.ops.length ? { ...s.doc, layers: [...s.doc.layers, layer] } : s.doc;
    assertLayerWritable(layer);
    for (const j of jobs) if (j.was) assertLayerWritable(layerByRef(s, j.was.carrier.layerId));
    const fresh = jobs.filter((j) => !j.was);
    if (a.at !== undefined && !fresh.length) throw bad('These views are there already and keep their places; move them like any group. "at" is for new ones.', "at");
    const k = layer.scale || 1;
    const make = (j: Job, by: Vec2): MadeInterior => {
      const on = j.was && a.layer === undefined ? layerByRef(s, j.was.carrier.layerId) : layer;
      const group = j.was?.carrier.groups?.at(-1);
      return interiorShapes(s.doc, j.room, j.wall, { cabinets: (a.cabinets as boolean | undefined) ?? j.was?.recipe.cabinets ?? true }, { by, layer: on, newId, ...(group ? { group } : {}) });
    };
    const titled = a.titles !== false;
    const foot = titled ? FOOT : 0;

    // In rows, the first at the top, as one reads a sheet.
    const places = new Map<Job, Vec2>();
    for (const j of jobs) if (j.was) places.set(j, j.was.by);
    const noted = s.doc.entities.some((e) => e.kind === "text" && e.tags?.includes(`${INTERIOR} notes`));
    let notesAt: Vec2 | undefined;
    if (fresh.length) {
      const boxes = new Map(fresh.map((j) => [j, make(j, { x: 0, y: 0 }).box]));
      const rows: Job[][] = [];
      let used = 0;
      for (const j of fresh) {
        const b = boxes.get(j)!;
        const w = b.maxX - b.minX + APART * k;
        if (!rows.length || used + w > WIDE * k) { rows.push([]); used = 0; }
        rows.at(-1)!.push(j);
        used += w;
      }
      let from: Vec2 = { x: 0, y: 0 };
      if (a.at !== undefined) from = pointArg(a.at, units, "at");
      else {
        const shown = new Set(s.doc.layers.filter((l) => l.visible && !l.frozen).map((l) => l.id));
        const there = s.doc.entities.reduce<BBox | null>((b, e) => {
          const c = shown.has(e.layerId) && !e.bufferOf && e.kind !== "guide" ? entityBBox(e, s.index.ctx) : null;
          return b && c ? unionBox(b, c) : (b ?? c);
        }, null);
        if (there) from = { x: there.maxX + 25 * k, y: there.minY };
      }
      let y = from.y;
      if (!noted) { y += 14 * k; notesAt = { x: from.x, y: from.y + 9 * k }; }
      for (const row of [...rows].reverse()) {
        const low = Math.min(...row.map((j) => boxes.get(j)!.minY));
        const floor = y + foot * k - low;
        let x = from.x;
        for (const j of row) {
          const b = boxes.get(j)!;
          places.set(j, { x: x - b.minX, y: floor });
          x += b.maxX - b.minX + APART * k;
        }
        y = floor + Math.max(...row.map((j) => boxes.get(j)!.maxY)) + APART * k;
      }
    }

    const titles = viewTitles(s.doc);
    const gone = new Set<string>();
    const added: Entity[] = [];
    const along: Op[] = [];
    const marked: BBox[] = [];
    const unmarked: string[] = [];
    let number = "";
    const made = jobs.map((j) => {
      const { was, room, wall } = j;
      const by = places.get(j)!;
      const m = make(j, by);
      for (const e of was?.members ?? []) gone.add(e.id);
      const outer = was?.carrier.groups?.slice(0, -1) ?? [];
      let title = titles.find((t) => t.group === was?.recipe.title)?.group;
      if (was && title) along.push(...titleFollows(s.doc, s.index.ctx, was.members, m.shapes, layer.scale || 1, title));
      for (const e of m.shapes) added.push(outer.length ? ({ ...e, groups: [...outer, ...(e.groups ?? [])] } as Entity) : e);
      if (!was && titled) {
        const at = { x: by.x + m.left, y: by.y + m.box.minY - TITLE * k };
        const first = nextNumber(doc, layer.id, at);
        number = number && Number(number) >= Number(first) ? String(Number(number) + 1) : first;
        const t = titleShapes(doc, { number, name: m.name, at }, { layer, newId });
        title = t.group;
        added.push(...t.shapes);
        const plan = s.doc.layers.find((l) => l.id === room.layerId);
        if (a.marks !== false && plan && !plan.locked) {
          const pk = plan.scale || 1;
          const spot = markPlace(s.doc, s.index.ctx, room, wall.way, m.stand, pk, marked);
          if (spot) {
            const r = SMALL_R * 1.42 * pk;
            marked.push({ minX: spot.x - r, minY: spot.y - r, maxX: spot.x + r, maxY: spot.y + r });
            added.push(...markShapes({ kind: "elevation", of: title, at: spot, look: wall.way, small: true }, { layer: plan, newId }).shapes);
          } else unmarked.push(m.name);
        }
      }
      if (title) m.carrier.interior = { ...m.carrier.interior!, title };
      return { j, m, by, number: !was && titled ? number : undefined };
    });
    const assumes = { cabinets: made.some((x) => x.m.assumes.cabinets), tile: made.some((x) => x.m.assumes.tile) };
    if (notesAt) {
      const pen = planPen({ by: { x: 0, y: 0 }, layer, newId }, `${INTERIOR} notes`);
      notesFor(assumes).forEach((t, i) => pen.text(t, { x: notesAt.x, y: notesAt.y - i * 4 * k }));
      added.push(...pen.shapes);
    }

    const ops: Op[] = [];
    for (let i = s.doc.entities.length - 1; i >= 0; i--) if (gone.has(s.doc.entities[i].id)) ops.push({ op: "remove", entity: s.doc.entities[i], index: i });
    const n = s.doc.entities.length - ops.length;
    added.forEach((e, i) => ops.push({ op: "add", entity: e, index: n + i }));
    s.commit({ label: "Inside Walls", ops: [...(mine?.ops ?? []), ...along, ...ops] });

    const low = [...new Set(jobs.filter((j) => j.room.assumed).map((j) => j.room))];
    const bare = jobs.some((j) => j.room.bare.has(j.wall.way));
    const notes = [
      ...(low.length ? [`The height of the ceiling isn't known in ${low.map((r) => r.name).join(", ")}, so it is drawn at ${formatLength(low[0].room.ceiling, units)}. Give it with draw.roomSchedule and call this again.`] : []),
      ...(bare ? ["Some doors or windows in these walls have no height yet, so usual ones are drawn. Give the real ones with draw.schedule and call this again."] : []),
      ...(fresh.length ? [`Heights of counters, fixtures${assumes.tile ? ", tile" : ""} are usual ones${assumes.cabinets ? ", and the wall cabinets are a proposal" : ""}: a floor plan doesn't show them.`] : []),
      ...(unmarked.length ? [`There was no clear place on the plan for the mark of ${unmarked.join("; ")}. Put it there with draw.mark.`] : []),
      ...(lost.length ? [`${lost.length === 1 ? "One view is" : `${lost.length} views are`} left as before: that room or wall is gone from the plan.`] : []),
    ];
    return {
      name: INTERIOR,
      views: made.map(({ j, m, by, number: no }) => ({
        room: j.room.name, look: j.wall.way, title: m.name, group: m.group, ...(no ? { number: no } : {}), ...(j.was ? { replaced: true } : {}),
        shows: [...new Set([...j.wall.things.filter((t) => t.front).map((t) => t.kind as string), ...j.wall.openings.map(({ o }) => (o.kind === "gap" ? "opening" : o.kind))])],
        bbox: { minX: m.box.minX + by.x, minY: m.box.minY + by.y, maxX: m.box.maxX + by.x, maxY: m.box.maxY + by.y },
      })),
      created: added.map((e) => e.id), ...(notes.length ? { notes } : {}),
    };
  },
});
