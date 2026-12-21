// Read-only commands: what is in the drawing and how big it is.
import { entityBBox, unionBox } from "../../kernel/prims";
import { entityAreaAndPerimeter } from "../../kernel/regionOps";
import { formatArea } from "../../kernel/units";
import type { BBox, Entity } from "../../kernel/types";
import { dist } from "../../kernel/vec";
import { host } from "../host";
import { CommandError, entityById, idsArg, lengthOut, pointArg, register } from "../registry";
import type { SessionLike } from "../session";
import { tagsArg } from "./tags";

const box = (b: BBox | null) => (b ? [b.minX, b.minY, b.maxX, b.maxY] : null);

function summarize(session: SessionLike, e: Entity) {
  return { id: e.id, kind: e.kind, layer: e.layerId, bbox: box(entityBBox(e, session.index.ctx)), locked: !!e.locked, ...(e.tags?.length ? { tags: e.tags } : {}), ...(e.groups?.length ? { groups: e.groups } : {}) };
}

function bboxOf(session: SessionLike, ents: Entity[]): BBox | null {
  let out: BBox | null = null;
  for (const e of ents) {
    const b = entityBBox(e, session.index.ctx);
    if (b) out = out ? unionBox(out, b) : b;
  }
  return out;
}

register({
  name: "doc.info",
  summary: "Drawing settings and counts: units, standard, layers, entity counts, overall bounding box.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run(session) {
    const d = session.doc;
    const kinds: Record<string, number> = {};
    for (const e of d.entities) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
    return {
      units: d.units,
      standard: d.standard,
      ...(d.dimStyle ? { dimStyle: d.dimStyle } : {}),
      activeLayer: d.activeLayerId,
      layers: d.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, locked: l.locked, scale: l.scale })),
      entityCount: d.entities.length,
      kinds,
      symbols: d.symbols.map((s) => s.id),
      bbox: box(bboxOf(session, d.entities)),
      dirty: session.isDirty(),
    };
  },
});

register({
  name: "list",
  summary: "List entities, optionally filtered by kind, layer, tag, group, style (color, dash, fill), locked state, text content or a bounding box that they must intersect.",
  mutates: false,
  args: {
    type: "object",
    properties: {
      kind: { type: "string", description: "Entity kind, e.g. line, wall, rect." },
      layer: { type: "string", description: "Layer id or name." },
      tag: { description: "A tag, or a list of tags that an entity must all carry." },
      group: { type: "string", description: "Group id: only members of that group (at any nesting level)." },
      bbox: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[minX, minY, maxX, maxY] in mm." },
      color: { type: "string", description: "Match style.color." },
      dash: { type: "string", description: "Match style.dash." },
      fill: { type: "string", description: "Match style.fill." },
      locked: { type: "boolean", description: "Match locked state." },
      textContains: { type: "string", description: "Case-insensitive substring match on text entities." },
      limit: { type: "integer", minimum: 1 },
    },
    additionalProperties: false,
  },
  run(session, a) {
    const d = session.doc;
    for (const k of ["color", "dash", "fill", "textContains"] as const) if (a[k] !== undefined && typeof a[k] !== "string") throw new CommandError("bad_args", `"${k}" must be a string.`, { argument: k });
    if (a.locked !== undefined && typeof a.locked !== "boolean") throw new CommandError("bad_args", '"locked" must be true or false.', { argument: "locked" });
    const needle = typeof a.textContains === "string" ? a.textContains.toLowerCase() : undefined;
    let layerId: string | undefined;
    if (a.layer !== undefined) {
      const l = d.layers.find((x) => x.id === a.layer || x.name === a.layer);
      if (!l) throw new CommandError("not_found", `No layer "${String(a.layer)}".`, { layer: a.layer });
      layerId = l.id;
    }
    let win: BBox | null = null;
    if (a.bbox !== undefined) {
      const v = a.bbox;
      if (!Array.isArray(v) || v.length !== 4 || v.some((n) => typeof n !== "number" || !Number.isFinite(n))) throw new CommandError("bad_args", '"bbox" must be [minX, minY, maxX, maxY] in mm.', { argument: "bbox" });
      win = { minX: Math.min(v[0], v[2]), minY: Math.min(v[1], v[3]), maxX: Math.max(v[0], v[2]), maxY: Math.max(v[1], v[3]) };
    }
    const wantTags = a.tag === undefined ? [] : tagsArg(a.tag, "tag");
    if (a.group !== undefined && typeof a.group !== "string") throw new CommandError("bad_args", '"group" must be a group id.', { argument: "group" });
    let out = d.entities.filter(
      (e) => (!a.kind || e.kind === a.kind) && (!layerId || e.layerId === layerId) && wantTags.every((t) => e.tags?.includes(t)) && (a.group === undefined || !!e.groups?.includes(a.group as string)) &&
        (a.color === undefined || e.style?.color === a.color) &&
        (a.dash === undefined || e.style?.dash === a.dash) &&
        (a.fill === undefined || e.style?.fill === a.fill) &&
        (a.locked === undefined || !!e.locked === a.locked) &&
        (needle === undefined || (e.kind === "text" && e.text.toLowerCase().includes(needle))),
    );
    if (win) {
      const w = win;
      out = out.filter((e) => {
        const b = entityBBox(e, session.index.ctx);
        return !!b && b.maxX >= w.minX && b.minX <= w.maxX && b.maxY >= w.minY && b.minY <= w.maxY;
      });
    }
    const total = out.length;
    if (a.limit !== undefined && (typeof a.limit !== "number" || !Number.isInteger(a.limit) || a.limit < 1)) throw new CommandError("bad_args", '"limit" must be an integer of at least 1.', { argument: "limit" });
    if (typeof a.limit === "number") out = out.slice(0, a.limit);
    return { total, entities: out.map((e) => summarize(session, e)) };
  },
});

register({
  name: "get",
  summary: "The full data of one entity.",
  mutates: false,
  args: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  run(session, a) {
    return { entity: entityById(session, String(a.id)) };
  },
});

register({
  name: "bbox",
  summary: "Bounding box of the given entities, or of the whole drawing when none are given.",
  mutates: false,
  args: { type: "object", properties: { ids: { description: "An id or a list of ids." } }, additionalProperties: false },
  run(session, a) {
    const ents = a.ids === undefined ? session.doc.entities : idsArg(a.ids, "ids").map((id) => entityById(session, id));
    const b = bboxOf(session, ents);
    if (!b) throw new CommandError("no_result", "Nothing to measure.");
    const u = session.doc.units;
    return { bbox: box(b), width: lengthOut(b.maxX - b.minX, u), height: lengthOut(b.maxY - b.minY, u) };
  },
});

register({
  name: "measure",
  summary: "Length and area of one entity (id), or the distance between two points (from, to).",
  mutates: false,
  args: {
    type: "object",
    properties: { id: { type: "string" }, from: { description: "[x, y]" }, to: { description: "[x, y]" } },
    additionalProperties: false,
  },
  run(session, a) {
    const u = session.doc.units;
    if (a.id !== undefined) {
      const e = entityById(session, String(a.id));
      const m = entityAreaAndPerimeter(e, session.index.ctx);
      if (!m) throw new CommandError("no_result", `"${e.id}" (${e.kind}) has no measurable area.`, { id: e.id });
      return { id: e.id, perimeter: lengthOut(m.perimeter, u), area: { mm2: m.area, text: formatArea(m.area, u) } };
    }
    if (a.from !== undefined && a.to !== undefined) {
      const p = pointArg(a.from, u, "from");
      const q = pointArg(a.to, u, "to");
      return { distance: lengthOut(dist(p, q), u), angleDeg: (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI };
    }
    throw new CommandError("bad_args", 'Give either "id" or both "from" and "to".');
  },
});

register({
  name: "view.fit",
  summary: "Frame the whole drawing in the app window. Has no effect in file mode.",
  mutates: false,
  args: { type: "object", properties: {}, additionalProperties: false },
  run() {
    host().emit("fit");
    return { requested: true };
  },
});
