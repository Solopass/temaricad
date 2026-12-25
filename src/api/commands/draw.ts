// Commands that create geometry. Lengths are mm numbers or unit text; angles are degrees.
import { FILL_FIELDS, MATERIAL_IDS, fillProblem } from "../../kernel/materials";
import type { Entity, Id, StyleRef, SymbolDef, TextEntity } from "../../kernel/types";
import { regularPolygon } from "../../kernel/construct";
import { BUILTIN_SYMBOLS } from "../../kernel/builtinSymbols";
import { entityBBox, isUnbounded } from "../../kernel/prims";
import { patternById } from "../../kernel/hatch";
import { findEnclosedRegionWithHoles } from "../../kernel/regionOps";
import { addPatch, type Op } from "../../state/ops";
import { ensureSymbolOps, placesInsideItself } from "../../state/symbols";
import { CommandError, angleArg, assertLayerWritable, lengthArg, lengthOut, pointArg, register, type Command } from "../registry";
import { newId, type SessionLike } from "../session";
import { tagsArg } from "./tags";
import { entityOk } from "../../io/nativeJson";

const POINT = { description: "[x, y], \"x,y\" or {x, y}; each coordinate is mm or unit text." };
const LENGTH = { description: "mm number or unit text, e.g. 12'-6\"." };
const COMMON = {
  id: { type: "string", description: "Id to give the new entity (generated when omitted)." },
  layer: { type: "string", description: "Layer id or name (the active layer when omitted)." },
  style: { type: "object", description: "Optional {penWeight, dash, color, fill, fillScale, fillColor, fillTo, fillAngle, bold (text), startEnding, endEnding, endingSize}." },
  tags: { type: "array", items: { type: "string" }, description: "Semantic tags for the new entity, e.g. [\"exterior-wall\"]." },
};

function layerFor(session: SessionLike, a: Record<string, unknown>): Id {
  const l = a.layer === undefined ? session.doc.layers.find((x) => x.id === session.doc.activeLayerId) : session.doc.layers.find((x) => x.id === a.layer || x.name === a.layer);
  if (!l) throw new CommandError("not_found", `No layer "${String(a.layer)}".`, { layer: a.layer });
  assertLayerWritable(l);
  return l.id;
}

export function styleArg(a: Record<string, unknown>): { style?: StyleRef } {
  if (a.style === undefined) return {};
  if (!a.style || typeof a.style !== "object" || Array.isArray(a.style)) throw new CommandError("bad_args", '"style" must be an object.', { argument: "style" });
  const st = a.style as Record<string, unknown>;
  for (const k of Object.keys(st)) {
    if (!["penWeight", "dash", "color", "fill", "fillScale", ...FILL_FIELDS, "startEnding", "endEnding", "endingSize", "bold"].includes(k)) throw new CommandError("bad_args", `Unknown style key "${k}".`, { argument: "style", key: k });
  }
  if (st.penWeight !== undefined && (typeof st.penWeight !== "number" || !Number.isFinite(st.penWeight) || !(st.penWeight > 0))) throw new CommandError("bad_args", '"style.penWeight" must be a finite number greater than zero.', { argument: "style" });
  if (st.fillScale !== undefined && (typeof st.fillScale !== "number" || !Number.isFinite(st.fillScale) || !(st.fillScale > 0))) throw new CommandError("bad_args", '"style.fillScale" must be a finite number greater than zero.', { argument: "style" });
  if (st.endingSize !== undefined && !(typeof st.endingSize === "number" && Number.isFinite(st.endingSize) && st.endingSize > 0)) throw new CommandError("bad_args", '"style.endingSize" must be a finite number greater than zero (paper mm).', { argument: "style" });
  for (const k of ["startEnding", "endEnding"]) {
    if (st[k] !== undefined && st[k] !== "" && !["arrow", "open", "tick", "dot"].includes(st[k] as string)) throw new CommandError("bad_args", `"style.${k}" must be "arrow", "open", "tick", "dot" or "".`, { argument: "style" });
  }
  for (const k of ["dash", "color", "fill"]) {
    if (st[k] !== undefined && typeof st[k] !== "string") throw new CommandError("bad_args", `"style.${k}" must be a string.`, { argument: "style" });
  }
  const wrong = fillProblem(st);
  if (wrong) throw new CommandError("bad_args", `"style.${wrong.key}" must be ${wrong.want}.`, { argument: "style" });
  const clean: Record<string, unknown> = { ...st };
  if (st.bold !== undefined && typeof st.bold !== "boolean") throw new CommandError("bad_args", '"style.bold" must be true or false.', { argument: "style" });
  if (clean.bold === false) delete clean.bold;
  for (const k of ["dash", "color", "fill", "startEnding", "endEnding"]) if (clean[k] === "") delete clean[k];
  if (clean.fill && !patternById(clean.fill as string)) throw new CommandError("bad_args", `Unknown hatch pattern "${String(clean.fill)}".`, { argument: "style" });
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
  if (a.tags !== undefined) {
    const tags = tagsArg(a.tags);
    if (tags.length) entity.tags = tags;
  }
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
    // Clone so entityOk's default-filling never touches the caller's object.
    const entity = structuredClone({ ...raw, id, layerId }) as unknown as Entity;
    delete (entity as { bufferOf?: unknown }).bufferOf;
    delete (entity as { bufferInst?: unknown }).bufferInst;
    if (raw.style !== undefined) {
      const style = styleArg({ style: raw.style }).style;
      if (style && Object.keys(style).length) entity.style = style;
      else delete entity.style;
    }
    if (raw.tags !== undefined) {
      if (!Array.isArray(raw.tags)) throw new CommandError("bad_args", 'Entity "tags" must be a list of tag names.', { argument: "tags" });
      const tags = tagsArg(raw.tags, "tags");
      if (tags.length) entity.tags = tags;
      else delete entity.tags;
    }
    if (raw.groups !== undefined && (!Array.isArray(raw.groups) || raw.groups.some((g) => typeof g !== "string" || !g))) throw new CommandError("bad_args", 'Entity "groups" must be a list of non-empty strings.', { argument: "groups" });
    if (raw.locked !== undefined && typeof raw.locked !== "boolean") throw new CommandError("bad_args", 'Entity "locked" must be true or false.', { argument: "locked" });
    if (!entityOk(entity)) throw new CommandError("bad_args", `Not a valid "${String(raw.kind)}" entity.`, { kind: raw.kind });
    if (Array.isArray(entity.groups) && entity.groups.length === 0) delete entity.groups;
    const entityIds = new Set(session.doc.entities.map((e) => e.id));
    const knownSymbols = new Set([...session.doc.symbols.map((x) => x.id), ...BUILTIN_SYMBOLS.map((x) => x.id)]);
    if (entity.kind === "dimension") {
      const bad = (entity.refs ?? []).find((r) => r && !entityIds.has(r.entityId));
      if (bad) throw new CommandError("bad_args", `Dimension ref points at unknown entity "${bad.entityId}".`, { entityId: bad.entityId });
    }
    if (entity.kind === "symbol" && !knownSymbols.has(entity.symbolId)) throw new CommandError("bad_args", `Unknown symbol "${entity.symbolId}".`, { symbolId: entity.symbolId });
    if (entity.kind === "wall") {
      const bad = entity.openings?.find((o) => o.symbolId && !knownSymbols.has(o.symbolId));
      if (bad) throw new CommandError("bad_args", `Wall opening uses unknown symbol "${bad.symbolId}".`, { symbolId: bad.symbolId });
    }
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
    // Built-in symbols the entity uses are copied into the drawing, as placing one in the app does (DXF export only writes doc.symbols).
    const refs = entity.kind === "symbol" ? [entity.symbolId] : entity.kind === "wall" ? (entity.openings ?? []).flatMap((o) => (o.symbolId ? [o.symbolId] : [])) : [];
    const cycle = refs.find((r) => placesInsideItself(session.doc, r));
    if (cycle) throw new CommandError("bad_args", "Cannot place a symbol inside its own definition while editing it in place.", { symbol: cycle });
    const working = { ...session.doc, symbols: [...session.doc.symbols] };
    const symOps: Op[] = [];
    for (const r of refs)
      for (const o of ensureSymbolOps(working, r)) {
        const sd = o as Extract<Op, { op: "symbolDef" }>;
        symOps.push({ ...sd, index: working.symbols.length });
        working.symbols.push(sd.after as SymbolDef);
      }
    const add = addPatch(session.doc, "Add Entity", [entity]);
    session.commit(symOps.length ? { ...add, ops: [...symOps, ...add.ops] } : add);
    if (!b) return { created: [id], entities: [{ id, kind: entity.kind }] };
    return { created: [id], entities: [{ id, kind: entity.kind, bbox: [b.minX, b.minY, b.maxX, b.maxY] }], width: lengthOut(b.maxX - b.minX, session.doc.units) };
  },
});

/** How words look, for the commands that place them. */
export const TEXT_LOOK = {
  height: { type: "number", exclusiveMinimum: 0, description: "Paper mm. Default 3." },
  align: { enum: ["left", "center", "right"], description: "Which end of the text sits on `at`. Default left." },
  rotationDeg: { type: "number" },
  width: { type: "number", minimum: 0, description: "Paper mm: longer lines break at this width by themselves, and break anew when the words change. 0 or left out: only where there is a \\n." },
};

/** The words and look given, checked; what is left out comes from `was`. */
export function readText(a: Record<string, unknown>, was: Omit<TextEntity, "id" | "layerId" | "kind" | "position">) {
  if (a.text !== undefined && typeof a.text !== "string") throw new CommandError("bad_args", '"text" must be a non-empty string.', { argument: "text" });
  // `\n` is a line break and `\\` a literal backslash, in one pass, so `C:\\notes` can be written.
  const text = typeof a.text === "string" ? a.text.replace(/\\([n\\])/g, (_m, c: string) => (c === "n" ? "\n" : "\\")) : was.text;
  if (!text.trim()) throw new CommandError("bad_args", '"text" must be a non-empty string.', { argument: "text" });
  const height = a.height === undefined ? was.height : a.height;
  if (typeof height !== "number" || !Number.isFinite(height) || !(height > 0)) throw new CommandError("bad_args", '"height" must be a finite number greater than zero.', { argument: "height" });
  const align = a.align === undefined ? was.align : a.align;
  if (align !== "left" && align !== "center" && align !== "right") throw new CommandError("bad_args", '"align" must be left, center or right.', { argument: "align" });
  const rot = a.rotationDeg === undefined ? (was.rotation * 180) / Math.PI : a.rotationDeg;
  if (typeof rot !== "number" || !Number.isFinite(rot)) throw new CommandError("bad_args", '"rotationDeg" must be a finite number.', { argument: "rotationDeg" });
  const { width } = a;
  if (width !== undefined && !(typeof width === "number" && Number.isFinite(width) && width >= 0)) throw new CommandError("bad_args", '"width" must be a number of paper mm, or 0.', { argument: "width" });
  const wrap = width === undefined ? was.wrap : width || undefined;
  return { text, height, rotation: a.rotationDeg === undefined ? was.rotation : (rot * Math.PI) / 180, align: align as TextEntity["align"], ...(wrap ? { wrap, ...(was.hang || !was.wrap ? { hang: true as const } : {}) } : {}) };
}
export const PLAIN_TEXT: Parameters<typeof readText>[1] = { text: "", height: 3, rotation: 0, align: "left" };

register({
  name: "draw.text",
  summary: "Text (use \\n for more lines; give `width` for a paragraph whose lines break by themselves). `height` is the em size in paper mm (3 = about 1/8\"); in the model it is multiplied by the layer's scale. For words on a sheet use sheet.text.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      text: { type: "string", minLength: 1 },
      at: { ...POINT, description: "Baseline anchor point of the first line: [x, y], \"x,y\" or {x, y}; each coordinate is mm or unit text." },
      ...TEXT_LOOK,
      ...COMMON,
    },
    required: ["text", "at"],
    additionalProperties: false,
  },
  run(s, a) {
    const words = readText(a, PLAIN_TEXT);
    return create(s, "Text", a, (b) => ({ ...b, kind: "text", position: pointArg(a.at, s.doc.units, "at"), ...words }));
  },
});

register({
  name: "draw.hatch",
  summary: "Hatch the closed region around a point, like the Boundary Hatch tool: finds the smallest enclosed area from the visible drawing and fills it, leaving shapes inside it as holes. Fails with no_result when the point is not enclosed.",
  mutates: true,
  args: {
    type: "object",
    properties: {
      at: { ...POINT, description: "A point inside the region to hatch." },
      pattern: { type: "string", description: `solid, gray25, gray50, ansi31, crosshatch, steel, brick, concrete, insulation, wood, earth, sand, in real sizes for elevations lap-siding, board-batten, brick-veneer, shingles, standing-seam, tile, a material (${MATERIAL_IDS.join(", ")}) or fade. Default ansi31.` },
      scale: { type: "number", exclusiveMinimum: 0, description: "Pattern scale." },
      ...COMMON,
    },
    required: ["at"],
    additionalProperties: false,
  },
  run(s, a) {
    const pattern = a.pattern === undefined ? "ansi31" : a.pattern;
    if (typeof pattern !== "string" || !patternById(pattern)) throw new CommandError("bad_args", `Unknown hatch pattern "${String(pattern)}".`, { argument: "pattern" });
    if (a.scale !== undefined && !(typeof a.scale === "number" && Number.isFinite(a.scale) && a.scale > 0)) throw new CommandError("bad_args", '"scale" must be a finite number greater than zero.', { argument: "scale" });
    const layers = new Map(s.doc.layers.map((l) => [l.id, l]));
    const editing = new Set(s.doc.entities.flatMap((e) => (e.bufferInst ? [e.bufferInst] : [])));
    const visible = s.doc.entities.filter((e) => e.kind !== "dimension" && e.kind !== "text" && e.kind !== "guide" && e.revision === undefined && !e.bufferOf && !editing.has(e.id) && layers.get(e.layerId)?.visible !== false && !layers.get(e.layerId)?.frozen);
    const rings = findEnclosedRegionWithHoles(pointArg(a.at, s.doc.units, "at"), visible, s.index.ctx);
    if (!rings) throw new CommandError("no_result", "That point is not inside a closed region. Close the gaps in the boundary or pick another point.", { argument: "at" });
    const [outer, ...holes] = rings;
    const style = { ...(styleArg(a).style ?? {}), fill: pattern, ...(a.scale !== undefined ? { fillScale: a.scale as number } : {}) } as StyleRef;
    return create(s, "Boundary Hatch", { ...a, style: undefined }, (b) => ({ ...b, style, kind: "polyline", points: outer, closed: true, ...(holes.length ? { holes } : {}) }));
  },
});

draw(
  "draw.spline",
  "A spline. `interpolated` (default) passes through the points; `bspline` treats them as control points.",
  { points: { type: "array", minItems: 2, items: POINT }, mode: { type: "string", enum: ["interpolated", "bspline"] }, closed: { type: "boolean" }, degree: { type: "integer", minimum: 1, maximum: 9 } },
  ["points"],
  (s, a, b) => {
    if (!Array.isArray(a.points) || a.points.length < 2) throw new CommandError("bad_args", '"points" needs at least two points.', { argument: "points" });
    const pts = a.points.map((p, i) => pointArg(p, units(s), `points[${i}]`));
    if (a.closed === true && pts.length < 3) throw new CommandError("bad_args", "A closed spline needs at least three points.", { argument: "points" });
    const mode = a.mode === undefined ? "interpolated" : a.mode;
    if (mode !== "interpolated" && mode !== "bspline") throw new CommandError("bad_args", '"mode" must be interpolated or bspline.', { argument: "mode" });
    return { ...b, kind: "spline", points: pts, mode, closed: a.closed === true, ...(typeof a.degree === "number" ? { degree: a.degree } : {}) };
  },
);

draw(
  "draw.guide",
  "An infinite construction line through `point`, along `angle` (degrees, 0 = +x) or towards `to`. Use `horizontal` or `vertical` as shortcuts.",
  { point: POINT, angle: { description: "Degrees (a number or a string like \"45°\")." }, to: POINT, horizontal: { type: "boolean" }, vertical: { type: "boolean" } },
  ["point"],
  (s, a, b) => {
    const point = pointArg(a.point, units(s), "point");
    const given = [a.angle !== undefined, a.to !== undefined, a.horizontal === true, a.vertical === true].filter(Boolean).length;
    if (given !== 1) throw new CommandError("bad_args", 'Give exactly one of "angle", "to", "horizontal" or "vertical".');
    let dir: { x: number; y: number };
    if (a.to !== undefined) {
      const q = pointArg(a.to, units(s), "to");
      const len = Math.hypot(q.x - point.x, q.y - point.y);
      if (!(len > 0)) throw new CommandError("bad_args", '"to" is the same point as "point".');
      dir = { x: (q.x - point.x) / len, y: (q.y - point.y) / len };
    } else if (a.horizontal === true) dir = { x: 1, y: 0 };
    else if (a.vertical === true) dir = { x: 0, y: 1 };
    else {
      const r = angleArg(a.angle, "angle");
      dir = { x: Math.cos(r), y: Math.sin(r) };
    }
    return { ...b, kind: "guide", point, dir };
  },
);
