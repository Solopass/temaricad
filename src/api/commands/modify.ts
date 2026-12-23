// Commands that change existing entities, by id. Each is one undo step.
import type { Entity, Layer, StyleRef } from "../../kernel/types";
import { mirrorAcross, rotateAbout, scaleAbout, transformEntity } from "../../kernel/edit";
import { fillProblem } from "../../kernel/materials";
import { patternById } from "../../kernel/hatch";
import { translation, type Transform2D } from "../../kernel/transform";
import { addPatch, removePatch, replacePatch } from "../../state/ops";
import { copyEntities, MAX_ARRAY } from "../../state/arrange";
import { CommandError, angleArg, assertLayerWritable, editableEntities, entityById, idsArg, layerByRef, pointArg, register, rejectEditingInstance } from "../registry";
import type { SessionLike } from "../session";

const IDS = { description: "An entity id or a list of ids." };
const POINT = { description: "[x, y], \"x,y\" or {x, y}; mm or unit text." };

function transformCmd(name: string, summary: string, label: string, props: Record<string, unknown>, required: string[], T: (s: SessionLike, a: Record<string, unknown>) => Transform2D) {
  register({
    name,
    summary,
    mutates: true,
    args: { type: "object", properties: { ids: IDS, ...props }, required: ["ids", ...required], additionalProperties: false },
    run(s, a) {
      const ents = editableEntities(s, a.ids);
      const t = T(s, a);
      s.commit(replacePatch(label, ents.map((e) => [e, transformEntity(e, t)] as [Entity, Entity]), { transform: t }));
      return { changed: ents.map((e) => e.id) };
    },
  });
}

transformCmd("move", "Move entities by an offset.", "Move", { by: POINT }, ["by"], (s, a) => {
  const d = pointArg(a.by, s.doc.units, "by");
  return translation(d.x, d.y);
});
transformCmd("rotate", "Rotate entities about a point (counter-clockwise degrees).", "Rotate", { about: POINT, deg: { description: "Degrees." } }, ["about", "deg"], (s, a) =>
  rotateAbout(pointArg(a.about, s.doc.units, "about"), angleArg(a.deg, "deg")),
);
transformCmd("scale", "Scale entities about a point.", "Scale", { about: POINT, factor: { type: "number", exclusiveMinimum: 0 } }, ["about", "factor"], (s, a) => {
  if (typeof a.factor !== "number" || !Number.isFinite(a.factor) || !(a.factor > 0)) throw new CommandError("bad_args", '"factor" must be a number greater than zero.', { argument: "factor" });
  return scaleAbout(pointArg(a.about, s.doc.units, "about"), a.factor);
});
transformCmd("mirror", "Mirror entities across the line through two points.", "Mirror", { from: POINT, to: POINT }, ["from", "to"], (s, a) => {
  const p = pointArg(a.from, s.doc.units, "from");
  const q = pointArg(a.to, s.doc.units, "to");
  if (p.x === q.x && p.y === q.y) throw new CommandError("bad_args", "The mirror line needs two different points.");
  return mirrorAcross(p, Math.atan2(q.y - p.y, q.x - p.x));
});

register({
  name: "copy",
  summary: "Copy entities, offset by `by` for each of `count` copies. New ids are returned in order.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, by: POINT, count: { type: "integer", minimum: 1, maximum: 1000 } }, required: ["ids", "by"], additionalProperties: false },
  run(s, a) {
    const src = editableEntities(s, a.ids);
    const d = pointArg(a.by, s.doc.units, "by");
    const count = a.count === undefined ? 1 : Number(a.count);
    if (!Number.isInteger(count) || count < 1 || count > 1000) throw new CommandError("bad_args", '"count" must be an integer from 1 to 1000.', { argument: "count" });
    if (count * src.length > MAX_ARRAY) throw new CommandError("bad_args", `Copy makes at most ${MAX_ARRAY} objects (asked for ${count * src.length}).`, { argument: "count" });
    const made: Entity[] = [];
    for (let k = 1; k <= count; k++) made.push(...copyEntities(src, translation(d.x * k, d.y * k)));
    s.commit(addPatch(s.doc, "Copy", made));
    return { created: made.map((e) => e.id) };
  },
});

register({
  name: "delete",
  summary: "Delete entities. Dimensions that measured them stay, detached from the deleted geometry.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS }, required: ["ids"], additionalProperties: false },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    s.commit(removePatch(s.doc, "Delete", ents.map((e) => e.id)));
    return { removed: ents.map((e) => e.id) };
  },
});

register({
  name: "lock",
  summary: "Lock or unlock entities (locked entities refuse edits).",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, locked: { type: "boolean", description: "Default true." } }, required: ["ids"], additionalProperties: false },
  run(s, a) {
    // Unlocking has to reach entities that are locked, so look them up directly.
    const want = a.locked !== false;
    const ents = idsArg(a.ids, "ids").map((id) => entityById(s, id));
    rejectEditingInstance(s, ents);
    const onLockedLayer = ents.filter((e) => {
      const l = s.doc.layers.find((x) => x.id === e.layerId);
      return !!l && !!(l.locked || l.frozen);
    });
    if (onLockedLayer.length) throw new CommandError("locked", `On a locked or frozen layer: ${onLockedLayer.map((e) => e.id).join(", ")}.`, { ids: onLockedLayer.map((e) => e.id) });
    const pairs = ents
      .filter((e) => !!e.locked !== want)
      .map((e) => {
        const after = { ...e, locked: want || undefined } as Entity;
        if (!want) delete after.locked;
        return [e, after] as [Entity, Entity];
      });
    if (pairs.length) s.commit(replacePatch(want ? "Lock" : "Unlock", pairs));
    return { changed: pairs.map(([e]) => e.id) };
  },
});

register({
  name: "style",
  summary: "Set pen weight, dash, color or fill on entities, bold on text, and the size of arrows. A null value clears that property.",
  mutates: true,
  args: {
    type: "object",
    properties: { ids: IDS, penWeight: { type: ["number", "null"] }, dash: { type: ["string", "null"] }, color: { type: ["string", "null"] }, fill: { type: ["string", "null"], description: "A hatch pattern, a material or fade (see draw.hatch)." },
      fillScale: { type: ["number", "null"] },
      bold: { type: ["boolean", "null"], description: "Bold letters, for text." },
      endingSize: { type: ["number", "null"], description: "Length of arrows, ticks and dots, paper mm. 3.2 when not set." },
      fillColor: { type: ["string", "null"], description: "#rrggbb of a solid fill, a material or the start of a fade." },
      fillTo: { type: ["string", "null"], description: "#rrggbb a fade ends in." },
      fillAngle: { type: ["number", "null"], description: "Direction of the grain or the fade, degrees." },
    },
    required: ["ids"],
    additionalProperties: false,
  },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    const keys = ["penWeight", "dash", "color", "fill", "fillScale", "fillColor", "fillTo", "fillAngle", "bold", "endingSize"] as const;
    if (!keys.some((k) => a[k] !== undefined)) throw new CommandError("bad_args", `Give at least one of ${keys.join(", ")}.`);
    if (a.penWeight !== undefined && a.penWeight !== null && (typeof a.penWeight !== "number" || !Number.isFinite(a.penWeight) || !(a.penWeight > 0))) throw new CommandError("bad_args", '"penWeight" must be a finite number greater than zero.', { argument: "penWeight" });
    if (a.fillScale !== undefined && a.fillScale !== null && !(typeof a.fillScale === "number" && Number.isFinite(a.fillScale) && a.fillScale > 0)) throw new CommandError("bad_args", '"fillScale" must be a finite number greater than zero.', { argument: "fillScale" });
    if (typeof a.endingSize === "number" && !(Number.isFinite(a.endingSize) && a.endingSize > 0)) throw new CommandError("bad_args", '"endingSize" must be a finite number greater than zero.', { argument: "endingSize" });
    const wrong = fillProblem(Object.fromEntries(keys.filter((k) => a[k] !== null && a[k] !== "").map((k) => [k, a[k]])));
    if (wrong) throw new CommandError("bad_args", `"${wrong.key}" must be ${wrong.want}.`, { argument: wrong.key });
    for (const k of ["dash", "color", "fill"] as const) {
      if (a[k] !== undefined && a[k] !== null && typeof a[k] !== "string") throw new CommandError("bad_args", `"${k}" must be a string.`, { argument: k });
    }
    if (typeof a.fill === "string" && a.fill && !patternById(a.fill)) throw new CommandError("bad_args", `Unknown hatch pattern "${a.fill}".`, { argument: "fill" });
    const pairs = ents.map((e) => {
      const style: Record<string, unknown> = { ...(e.style ?? {}) };
      // Another material starts in its own colours.
      if (a.fill !== undefined && a.fill !== style.fill) for (const k of ["fillColor", "fillTo"]) delete style[k];
      for (const k of keys) {
        if (a[k] === undefined) continue;
        if (a[k] === null || a[k] === "" || a[k] === false) delete style[k];
        else style[k] = a[k];
      }
      const after = { ...e, style: style as StyleRef } as Entity;
      if (!Object.keys(style).length) delete after.style;
      return [e, after] as [Entity, Entity];
    }).filter(([before, after]) => JSON.stringify(before.style ?? null) !== JSON.stringify(after.style ?? null));
    // Entities already styled this way change nothing, and a run that changes nothing adds no undo step.
    if (pairs.length) s.commit(replacePatch("Style", pairs));
    return { changed: pairs.map(([e]) => e.id) };
  },
});

register({
  name: "to-layer",
  summary: "Move entities to another layer.",
  mutates: true,
  args: { type: "object", properties: { ids: IDS, layer: { type: "string", description: "Layer id or name." } }, required: ["ids", "layer"], additionalProperties: false },
  run(s, a) {
    const ents = editableEntities(s, a.ids);
    const layer: Layer = layerByRef(s, a.layer);
    assertLayerWritable(layer);
    const pairs = ents.filter((e) => e.layerId !== layer.id).map((e) => [e, { ...e, layerId: layer.id } as Entity] as [Entity, Entity]);
    if (pairs.length) s.commit(replacePatch("Move to Layer", pairs));
    return { changed: pairs.map(([e]) => e.id) };
  },
});

