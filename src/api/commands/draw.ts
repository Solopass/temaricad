// Commands that create geometry. Lengths are mm numbers or unit text; angles are degrees.
import type { Entity, Id, StyleRef } from "../../kernel/types";
import { regularPolygon } from "../../kernel/construct";
import { entityBBox, isUnbounded } from "../../kernel/prims";
import { addPatch } from "../../state/ops";
import { CommandError, angleArg, assertLayerWritable, lengthArg, lengthOut, pointArg, register, type Command } from "../registry";
import { newId, type SessionLike } from "../session";

const POINT = { description: "[x, y], \"x,y\" or {x, y}; each coordinate is mm or unit text." };
const LENGTH = { description: "mm number or unit text, e.g. 12'-6\"." };
const COMMON = {
  id: { type: "string", description: "Id to give the new entity (generated when omitted)." },
  layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
  style: { type: "object", description: "Optional {penWeight, dash, color, fill}." },
};

function layerFor(session: SessionLike, a: Record<string, unknown>): Id {
  const l = a.layer === undefined ? session.doc.layers.find((x) => x.id === session.doc.activeLayerId) : session.doc.layers.find((x) => x.id === a.layer || x.name === a.layer);
  if (!l) throw new CommandError("not_found", `No layer "${String(a.layer)}".`, { layer: a.layer });
  assertLayerWritable(l);
  return l.id;
}

function styleArg(a: Record<string, unknown>): { style?: StyleRef } {
  if (a.style === undefined) return {};
  if (!a.style || typeof a.style !== "object" || Array.isArray(a.style)) throw new CommandError("bad_args", '"style" must be an object.', { argument: "style" });
  const st = a.style as Record<string, unknown>;
  for (const k of Object.keys(st)) {
    if (!["penWeight", "dash", "color", "fill"].includes(k)) throw new CommandError("bad_args", `Unknown style key "${k}".`, { argument: "style", key: k });
  }
  if (st.penWeight !== undefined && (typeof st.penWeight !== "number" || !Number.isFinite(st.penWeight) || !(st.penWeight > 0))) throw new CommandError("bad_args", '"style.penWeight" must be a finite number greater than zero.', { argument: "style" });
  for (const k of ["dash", "color", "fill"]) {
    if (st[k] !== undefined && typeof st[k] !== "string") throw new CommandError("bad_args", `"style.${k}" must be a string.`, { argument: "style" });
  }
  const clean: Record<string, unknown> = { ...st };
  for (const k of ["dash", "color", "fill"]) if (clean[k] === "") delete clean[k];
  return { style: clean as StyleRef };
}

/** An optional entity id: a non-empty string, or a generated one when omitted. */
export function idArg(v: unknown): Id {
  if (v === undefined) return newId();
  if (typeof v !== "string" || !v) throw new CommandError("bad_args", '"id" must be a non-empty string.', { argument: "id" });
  return v;
}

function positive(v: number, name: string): number {
  if (!(v > 0)) throw new CommandError("bad_args", `"${name}" must be greater than zero.`, { argument: name });
  return v;
}

/** Add one entity as one undo step and describe it. */
function create(session: SessionLike, label: string, a: Record<string, unknown>, build: (base: { id: Id; layerId: Id } & { style?: StyleRef }) => Entity) {
  const id = idArg(a.id);
  if (session.doc.entities.some((e) => e.id === id)) throw new CommandError("bad_args", `An entity with id "${id}" already exists.`, { id });
  const entity = build({ id, layerId: layerFor(session, a), ...styleArg(a) });
  session.commit(addPatch(session.doc, label, [entity]));
  const b = entityBBox(entity, session.index.ctx);
  return { created: [id], entities: [{ id, kind: entity.kind, bbox: b ? [b.minX, b.minY, b.maxX, b.maxY] : null }] };
}

const units = (s: SessionLike) => s.doc.units;

function draw(name: string, summary: string, props: Record<string, unknown>, required: string[], build: (s: SessionLike, a: Record<string, unknown>, base: { id: Id; layerId: Id; style?: StyleRef }) => Entity) {
  const cmd: Command = {
    name,
    summary,
    mutates: true,
    args: { type: "object", properties: { ...props, ...COMMON }, required, additionalProperties: false },
    run: (s, a) => create(s, `Draw ${name.replace("draw.", "")}`, a, (base) => build(s, a, base)),
  };
  register(cmd);
}

draw("draw.line", "A line segment.", { from: POINT, to: POINT }, ["from", "to"], (s, a, b) => ({
  ...b,
  kind: "line",
  a: pointArg(a.from, units(s), "from"),
  b: pointArg(a.to, units(s), "to"),
}));

draw(
  "draw.polyline",
  "A polyline through the given points; set closed to close it.",
  { points: { type: "array", minItems: 2, items: POINT }, closed: { type: "boolean" } },
  ["points"],
  (s, a, b) => {
    if (!Array.isArray(a.points) || a.points.length < 2) throw new CommandError("bad_args", '"points" needs at least two points.', { argument: "points" });
    return { ...b, kind: "polyline", points: a.points.map((p, i) => pointArg(p, units(s), `points[${i}]`)), closed: a.closed === true };
  },
);

draw(
  "draw.rect",
  "A rectangle from two opposite corners, or from center, width and height.",
  { from: POINT, to: POINT, center: POINT, width: LENGTH, height: LENGTH, rotation: { description: "Degrees (center form only)." }, cornerRadius: LENGTH },
  [],
  (s, a, b) => {
    const u = units(s);
    const cornerRadius = a.cornerRadius === undefined ? 0 : lengthArg(a.cornerRadius, u, "cornerRadius");
    if (cornerRadius < 0) throw new CommandError("bad_args", '"cornerRadius" cannot be negative.', { argument: "cornerRadius" });
    if (a.from !== undefined || a.to !== undefined) {
      if (a.from === undefined || a.to === undefined) throw new CommandError("bad_args", 'Give both "from" and "to".');
      const p = pointArg(a.from, u, "from");
      const q = pointArg(a.to, u, "to");
      const width = positive(Math.abs(q.x - p.x), "width");
      const height = positive(Math.abs(q.y - p.y), "height");
      return { ...b, kind: "rect", center: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, width, height, rotation: 0, cornerRadius };
    }
    if (a.center === undefined || a.width === undefined || a.height === undefined) throw new CommandError("bad_args", 'Give "from" and "to", or "center", "width" and "height".');
    return {
      ...b,
      kind: "rect",
      center: pointArg(a.center, u, "center"),
      width: positive(lengthArg(a.width, u, "width"), "width"),
      height: positive(lengthArg(a.height, u, "height"), "height"),
      rotation: a.rotation === undefined ? 0 : angleArg(a.rotation, "rotation"),
      cornerRadius,
    };
  },
);

draw("draw.circle", "A circle from its center and radius.", { center: POINT, r: LENGTH }, ["center", "r"], (s, a, b) => ({
  ...b,
  kind: "circle",
  center: pointArg(a.center, units(s), "center"),
  r: positive(lengthArg(a.r, units(s), "r"), "r"),
}));

draw(
  "draw.arc",
  "An arc running counter-clockwise from startDeg to endDeg.",
  { center: POINT, r: LENGTH, startDeg: { description: "Degrees." }, endDeg: { description: "Degrees." } },
  ["center", "r", "startDeg", "endDeg"],
  (s, a, b) => ({
    ...b,
    kind: "arc",
    center: pointArg(a.center, units(s), "center"),
    r: positive(lengthArg(a.r, units(s), "r"), "r"),
    start: angleArg(a.startDeg, "startDeg"),
    end: angleArg(a.endDeg, "endDeg"),
  }),
);

draw(
  "draw.ellipse",
  "A full ellipse from its center and radii.",
  { center: POINT, rx: LENGTH, ry: LENGTH, rotationDeg: { description: "Degrees." } },
  ["center", "rx", "ry"],
  (s, a, b) => ({
    ...b,
    kind: "ellipse",
    center: pointArg(a.center, units(s), "center"),
    rx: positive(lengthArg(a.rx, units(s), "rx"), "rx"),
    ry: positive(lengthArg(a.ry, units(s), "ry"), "ry"),
    rotation: a.rotationDeg === undefined ? 0 : angleArg(a.rotationDeg, "rotationDeg"),
  }),
);

draw(
  "draw.polygon",
  "A regular polygon, or any closed straight-sided figure from points.",
  { center: POINT, radius: LENGTH, sides: { type: "integer", minimum: 3, maximum: 64 }, points: { type: "array", minItems: 3, items: POINT } },
  [],
  (s, a, b) => {
    const u = units(s);
    if (a.points !== undefined) {
      if (!Array.isArray(a.points) || a.points.length < 3) throw new CommandError("bad_args", '"points" needs at least three points.', { argument: "points" });
      return { ...b, kind: "polygon", points: a.points.map((p, i) => pointArg(p, u, `points[${i}]`)) };
    }
    if (a.center === undefined || a.radius === undefined || a.sides === undefined) throw new CommandError("bad_args", 'Give "points", or "center", "radius" and "sides".');
    const sides = Number(a.sides);
    if (!Number.isInteger(sides) || sides < 3 || sides > 64) throw new CommandError("bad_args", '"sides" must be an integer from 3 to 64.', { argument: "sides" });
    const c = pointArg(a.center, u, "center");
    const r = positive(lengthArg(a.radius, u, "radius"), "radius");
    return { ...b, kind: "polygon", points: regularPolygon(c, { x: c.x + r, y: c.y }, sides), regular: true } as Entity;
  },
);

draw(
  "draw.wall",
  "A wall segment with a thickness (centered on the line unless justify is set).",
  { from: POINT, to: POINT, thickness: LENGTH, justify: { enum: ["center", "left", "right"] } },
  ["from", "to", "thickness"],
  (s, a, b) => {
    const u = units(s);
    const justify = (a.justify ?? "center") as "center" | "left" | "right";
    if (!["center", "left", "right"].includes(justify)) throw new CommandError("bad_args", '"justify" must be center, left or right.', { argument: "justify" });
    return { ...b, kind: "wall", a: pointArg(a.from, u, "from"), b: pointArg(a.to, u, "to"), thickness: positive(lengthArg(a.thickness, u, "thickness"), "thickness"), justify };
  },
);

register({
  name: "draw.add",
  summary: "Add a raw entity from its JSON (any kind in the file format). id and layerId are filled in when missing.",
  mutates: true,
  args: { type: "object", properties: { entity: { type: "object", description: "An entity object with at least `kind`." } }, required: ["entity"], additionalProperties: false },
  run(session, a) {
    const raw = a.entity as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object" || typeof raw.kind !== "string") throw new CommandError("bad_args", '"entity" must be an object with a "kind".', { argument: "entity" });
    if (raw.id !== undefined && (typeof raw.id !== "string" || !raw.id)) throw new CommandError("bad_args", 'Entity "id" must be a non-empty string.', { argument: "id" });
    const id = typeof raw.id === "string" ? raw.id : newId();
    if (session.doc.entities.some((e) => e.id === id)) throw new CommandError("bad_args", `An entity with id "${id}" already exists.`, { id });
    if (raw.layerId !== undefined && typeof raw.layerId !== "string") throw new CommandError("bad_args", 'Entity "layerId" must be a string.', { argument: "layerId" });
    const layerId = typeof raw.layerId === "string" ? raw.layerId : session.doc.activeLayerId;
    const layer = session.doc.layers.find((l) => l.id === layerId);
    if (!layer) throw new CommandError("not_found", `No layer "${layerId}".`, { layer: layerId });
    assertLayerWritable(layer);
    const entity = { ...raw, id, layerId } as unknown as Entity;
    let b: ReturnType<typeof entityBBox> = null;
    try {
      b = entityBBox(entity, session.index.ctx);
    } catch {
      /* malformed geometry: reported below */
    }
    let guideOk = false;
    if (isUnbounded(entity) && entity.kind === "guide") {
      const { point, dir } = entity;
      const fin = (v: unknown): v is { x: number; y: number } => !!v && typeof (v as { x: unknown }).x === "number" && typeof (v as { y: unknown }).y === "number" && Number.isFinite((v as { x: number }).x) && Number.isFinite((v as { y: number }).y);
      guideOk = fin(point) && fin(dir) && (dir.x !== 0 || dir.y !== 0);
    }
    if (b && ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) b = null;
    if (!b && !guideOk) throw new CommandError("bad_args", `Not a valid "${String(raw.kind)}" entity: it has no usable geometry.`, { kind: raw.kind });
    session.commit(addPatch(session.doc, "Add Entity", [entity]));
    if (!b) return { created: [id], entities: [{ id, kind: entity.kind }] };
    return { created: [id], entities: [{ id, kind: entity.kind, bbox: [b.minX, b.minY, b.maxX, b.maxY] }], width: lengthOut(b.maxX - b.minX, session.doc.units) };
  },
});
