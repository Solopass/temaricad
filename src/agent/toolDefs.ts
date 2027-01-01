// Agent Bridge tool definitions: names, descriptions and JSON schemas.
// Pure data that imports only text, so the MCP bridge server (bridge/) can load it
// without pulling in the stores. The app runs them in ./tools.ts.
import { LAYER_WORK } from "../kernel/types";
import { REAL_PATTERNS } from "../kernel/hatch";
import { FADE, MATERIAL_IDS } from "../kernel/materials";
import { DETAIL_KINDS, DETAIL_SYSTEMS, FRAMINGS, JOINT_FILLS } from "../kernel/panelDetails";
import { ACROSS, CORNER_KINDS, SYSTEM_IDS, UP } from "../kernel/panels";
import { BAR_SHAPES, WALL_PRESETS } from "../kernel/wallBuild";
import { WRITING_RULES } from "./instructions";
import { VIEW_NAMES } from "../kernel/solidViews";

export interface AgentToolDef {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  inputSchema: Record<string, unknown>;
  /** Changes or removes existing work: the app asks the user first. */
  destructive?: boolean;
  /**
   * File tools: the bridge reads ("read") or writes ("write") `args.path` inside the agent
   * folder; the app only parses or produces the bytes. "list" runs in the bridge alone. "job" reads
   * the PDF and what an earlier run left in the job's folder, and writes all files of the run there.
   */
  file?: "delete" | "read" | "write" | "list" | "job" | "compare";
  /** Returns a picture (`__image`, base64 PNG) the bridge passes on as MCP image content. */
  image?: boolean;
}

const num = { type: "number" };
/** A real size or place: a number is mm, text brings its own unit ("30 ft"). ./lengths.ts turns the text into mm before the tool runs. */
const len = { type: ["number", "string"] };
const size = { ...len, exclusiveMinimum: 0 };
const point = { type: "object", properties: { x: len, y: len }, required: ["x", "y"], additionalProperties: false };
const ids = { type: "array", items: { type: "string" }, description: "Ids or names." };
const id = { type: "string", description: "Id or name." };
const nameArg = { type: "string", minLength: 1 };
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });
const trimMode = { type: "string", enum: ["both", "first", "none"], description: "Which objects get trimmed to the new corner (default both)." };
const relPath = (ext: string) => ({ type: "string", description: `File name or sub-path inside the agent folder, e.g. "plate${ext}".` });

export const DASHES = ["solid", "dashed", "dotted", "dashdot", "center", "hidden"];
export const FILLS = ["none", "solid", "gray25", "gray50", "ansi31", "crosshatch", "steel", "brick", "concrete", "insulation", "wood", "earth", "sand", "lap-siding", "board-batten", "brick-veneer", "shingles", "standing-seam", "tile", ...MATERIAL_IDS, FADE];
export const UNIT_NAMES = ["architectural", "engineering", "inches", "feet", "mm", "cm", "m"];
/** Built-in wall styles (src/kernel/wallStyles.ts; a test keeps the two in step). */
export const WALL_STYLE_IDS = ["stud", "insulated", "double-cavity", "brick-cavity"];
/** Entity kinds a drawing can hold (a test keeps them in step with src/kernel/types.ts). */
export const ENTITY_KINDS = ["line", "polyline", "rect", "circle", "arc", "ellipse", "polygon", "spline", "text", "dimension", "wall", "doubleLine", "symbol", "guide"];
const positive = { type: "number", exclusiveMinimum: 0 };
const PEN: [string, unknown][] = [["color", { type: "string", description: "#rrggbb" }], ["penWeight", { type: "number", minimum: 0.13, maximum: 2 }], ["dash", { type: "string", enum: DASHES }]];
// Models write fill, then its colour. A field can only follow ones listed before it (see add_shapes), so fill goes first.
const FILL: [string, unknown][] = [
  ["fill", { type: "string", enum: FILLS }],
  ["fillColor", { type: "string", description: "#rrggbb of a solid fill, a material or the start of a fade" }],
  ["fillTo", { type: "string", description: "#rrggbb a fade ends in" }],
  ["fillAngle", { type: "number", description: "direction of the grain or the fade (degrees)" }],
];

const PAPERS = ["letter", "legal", "tabloid", "ansiC", "ansiD", "ansiE", "archA", "archB", "archC", "archD", "archE1", "archE", "a4", "a3", "a2", "a1", "a0"];
const layoutRef = { type: "string", description: "Layout name or id (see get_drawing_info)." };
const VIEW = {
  x: { type: "number", description: "Left edge on the sheet, paper mm." },
  y: { type: "number", description: "Bottom edge on the sheet, paper mm." },
  w: { ...positive, description: "Width, paper mm." },
  h: { ...positive, description: "Height, paper mm." },
  center: { ...point, description: "Model point shown in the middle, model mm." },
  scale: { ...positive, description: "Model mm per paper mm, e.g. 50 for 1:50." },
  layers: {
    type: "array",
    minItems: 1,
    maxItems: 100,
    description: "Hide or recolour a layer in this viewport only; reset removes that.",
    items: obj({ layer: { type: "string" }, hidden: { type: "boolean" }, color: { type: "string", description: "#rrggbb" }, reset: { type: "boolean" } }, ["layer"]),
  },
};

const CORNER = obj({ kind: { type: "string", enum: [...CORNER_KINDS] }, size }, ["kind"]);
/** Settings of a panel layout. */
export const PANELS = {
  panelWidth: { ...size, description: "Width of a full panel, without the joint." },
  panelHeight: { ...size, description: "Height of a full panel." },
  width: { ...size, description: "Width of the wall." },
  height: { ...size, description: "Height of the wall." },
  outline: { type: "array", minItems: 3, maxItems: 60, items: obj({ x: len, y: len }, ["x", "y"]), description: "Only for a wall that isn't a rectangle (gable, sloping or stepped top): its corners in order around it, from the left end and the bottom. It gives the width and height." },
  face: { type: "string", enum: ["wall", "soffit"], description: "soffit: the underside of an overhang, drawn the way the floor plan lies. Default wall." },
  tilt: { type: "number", minimum: -60, maximum: 60, description: "Degrees a wall leans (positive: outwards at the top) or a soffit slopes. Give sizes along the face." },
  joint: { ...len, minimum: 0, description: "Space between panels. Leave it out for the usual one of the system; panels can't be built without." },
  edge: { ...len, minimum: 0, description: "Space at the edges of the wall. Default 0." },
  gap: { ...len, minimum: 0, description: "Space around openings. Default: the joint." },
  openings: { type: "array", maxItems: 200, items: obj({ x: len, y: len, width: size, height: size, name: nameArg, kind: { type: "string", enum: ["window", "door"] } }, ["x", "y", "width", "height"]) },
  corners: { type: "object", properties: { left: CORNER, right: CORNER }, additionalProperties: false, description: "Ends of the wall that are corners of the building. wraps: the last panels go on around an outside corner for size, in one piece. covered: the panels of the next wall cover the first size of this one. inside: inside corner." },
  grids: { type: "array", maxItems: 200, items: obj({ name: { type: "string" }, x: len }, ["name", "x"]), description: "Gridlines of the building: x from the left end of the wall." },
  levels: { type: "array", maxItems: 200, items: obj({ name: { type: "string" }, y: len }, ["name", "y"]), description: "Floors: y from the bottom of the wall." },
  elevation: { ...len, description: "Height of the bottom of the wall in the building's levels." },
  across: { type: "string", enum: [...ACROSS] },
  up: { type: "string", enum: [...UP] },
  around: { type: "string", enum: ["notch", "joints"] },
  numbers: { type: "string", enum: ["same", "each"], description: "each: every panel has its own number (default). same: equal panels share one." },
  prefix: { type: "string", description: "Goes before the numbers, e.g. A-." },
  sizes: { type: "boolean", description: "Write sizes on the panels." },
  color: { type: "string", description: "#rrggbb" },
  material: { type: "string", enum: MATERIAL_IDS },
  title: { type: "string", description: "Name of the wall, written under the drawing, e.g. North elevation." },
  finish: { type: "string", description: "Finish in words for the notes, e.g. M1 Alzinc Jade. Give color or material too: they are what the panels look like." },
  system: { type: "string", enum: SYSTEM_IDS, description: "composite (default): aluminum composite, edges folded back 25 mm. phenolic: flat boards. plain: anything else." },
  direction: { type: "string", enum: ["up", "across"], description: "Which way the finish runs." },
};

/** Settings of a set of panel details, for both tools. */
export const DETAILS = {
  details: { type: "array", minItems: 1, items: { type: "string", enum: [...DETAIL_KINDS] }, description: "Which ones. Default: all that the wall has." },
  system: { type: "string", enum: [...DETAIL_SYSTEMS], description: "Only without a panel layout. Default composite." },
  fill: { type: "string", enum: [...JOINT_FILLS], description: "Composite joints: strip (default, drains) or sealant." },
  insulation: { ...len, minimum: 0, description: "Default 50." },
  sheathing: { ...size, description: "Default 16." },
  cavity: { ...size, description: "Phenolic: air behind the boards. Default 25." },
  framing: { type: "string", enum: [...FRAMINGS] },
  scale: { ...positive, description: "2 (default) draws at half size on paper." },
};

/** A shape item for add_shapes: `kind` first, then required fields, then optional ones. */
function shape(kind: string, required: [string, unknown][], optional: [string, unknown][] = []) {
  return {
    type: "object",
    properties: { kind: { const: kind }, ...Object.fromEntries([...required, ...optional]) },
    required: ["kind", ...required.map(([k]) => k)],
    additionalProperties: false,
  };
}
const mm = (d: string) => ({ ...len, description: d });
/** A corner whose side from the point before may be curved. */
const corner = (up: "y" | "z") => obj({ x: len, [up]: len, via: obj({ x: len, [up]: len }, ["x", up]) }, ["x", up]);
const corners = (up: "y" | "z", minItems: number) => ({ type: "array", items: corner(up), minItems, maxItems: 200 });
const NAME: [string, unknown] = ["name", nameArg];
const deg = (d: string) => ({ type: "number", description: `${d} (degrees, CCW)` });
const ON_LAYER: [string, unknown] = ["layer", { type: "string" }];
const SHAPE_SCHEMAS = [
  shape("line", [["a", point], ["b", point]], [NAME, ON_LAYER, ...PEN]),
  shape("polyline", [["points", { type: "array", items: point, minItems: 2 }]], [NAME, ON_LAYER, ["closed", { type: "boolean" }], ...FILL, ...PEN]),
  shape("path", [["points", corners("y", 2)]], [NAME, ON_LAYER, ["closed", { type: "boolean" }], ...FILL, ...PEN]),
  shape("curve", [["points", { type: "array", items: point, minItems: 3 }]], [NAME, ON_LAYER, ["closed", { type: "boolean" }], ...FILL, ...PEN]),
  shape("rect", [["from", point], ["to", point]], [NAME, ON_LAYER, ["cornerRadius", mm("corner radius")], ...FILL, ...PEN]),
  shape("rect", [["center", point], ["width", mm("width")], ["height", mm("height")]], [NAME, ON_LAYER, ["cornerRadius", mm("corner radius")], ["rotation", deg("rotation")], ...FILL, ...PEN]),
  shape("slot", [["center", point], ["length", mm("over all, with the round ends")], ["width", mm("width")]], [NAME, ON_LAYER, ["rotation", deg("rotation; 0 lies flat, 90 stands up")], ...FILL, ...PEN]),
  shape("circle", [["center", point], ["r", mm("radius")]], [NAME, ON_LAYER, ...FILL, ...PEN]),
  shape("arc", [["center", point], ["r", mm("radius")], ["startDeg", deg("start angle")], ["endDeg", deg("end angle")]], [NAME, ON_LAYER, ...PEN]),
  shape("ellipse", [["center", point], ["rx", mm("x radius")], ["ry", mm("y radius")]], [NAME, ON_LAYER, ["rotation", deg("rotation")], ...FILL, ...PEN]),
  shape("polygon", [["points", { type: "array", items: point, minItems: 3 }]], [NAME, ON_LAYER, ...FILL, ...PEN]),
  shape(
    "text",
    [["text", { type: "string" }], ["position", point], ["size", mm("letter height")]],
    [NAME, ON_LAYER, ["align", { type: "string", enum: ["left", "center", "right"] }], ["rotation", deg("rotation")], ["width", mm("wrap width for a paragraph")], PEN[0]],
  ),
];

const REPEAT: [string, unknown] = ["repeat", obj({ count: { type: "integer", minimum: 1, maximum: 100 }, dx: len, dy: len, dz: len }, ["count"])];
const COLOR: [string, unknown] = ["color", { type: "string", description: "#rrggbb" }];
const HOLLOW: [string, unknown][] = [["board", size], ["back", { type: "string", description: "#rrggbb" }]];
const PIECE: [string, unknown][] = [NAME, COLOR, ["material", { type: "string", enum: MATERIAL_IDS }], ["grain", { type: "string", enum: ["x", "y", "z"] }], ["layer", { type: "string", description: "an existing layer" }], REPEAT];
const xyz: [string, unknown][] = [["x", len], ["y", len], ["z", len]];
const SOLID_SCHEMAS = [
  shape("box", [...xyz, ["w", size], ["d", size], ["h", size]], [...HOLLOW, ...PIECE]),
  shape("cylinder", [...xyz, ["r", size], ["length", size]], [["axis", { type: "string", enum: ["z", "x", "y"] }], ...PIECE]),
  shape("profile", [["points", corners("z", 2)], ["y", len], ["d", size]], [...HOLLOW, ...PIECE]),
  shape("slab", [["points", corners("y", 2)], ["z", len], ["h", size]], PIECE),
  shape("rail", [["points", { type: "array", items: obj({ y: len, z: len, via: obj({ y: len, z: len }, ["y", "z"]) }, ["y", "z"]), minItems: 2, maxItems: 200 }], ["x", len], ["w", size]], PIECE),
];
/** For changing one item of a list: which one, then every field an item can have. A local model can write only fields named here. */
function changeOf(which: string, branches: { properties: Record<string, unknown> }[]) {
  const fields: Record<string, unknown> = {};
  for (const { properties } of branches)
    for (const [k, v] of Object.entries(properties)) {
      if (k === "kind" || JSON.stringify(fields[k]) === JSON.stringify(v)) continue;
      fields[k] = fields[k] ? { anyOf: [...((fields[k] as { anyOf?: unknown[] }).anyOf ?? [fields[k]]), v] } : v;
    }
  return obj({ [which]: { type: ["string", "integer"] }, ...fields }, [which]);
}
const SOLIDS_VIEW = {
  anyOf: [
    { type: "string", enum: [...VIEW_NAMES] },
    obj({ turn: { type: "number", minimum: -180, maximum: 180 }, tilt: { type: "number", minimum: -90, maximum: 90 }, perspective: { type: "number", minimum: 0, maximum: 100 } }, []),
  ],
};

const CUT = obj({ top: len, bottom: len, left: len, right: len }, []);
const PART: [string, unknown][] = [["note", nameArg], NAME, ["material", { type: "string", enum: MATERIAL_IDS }], COLOR, ["within", { type: "boolean", description: "inside the depth of the layer before it" }], ["cut", CUT]];
const THICK: [string, unknown] = ["thickness", size];
const RUNS: [string, unknown] = ["runs", { type: "string", enum: ["up", "across"] }];
const WALL_LAYERS = [
  shape("sheet", [THICK], [["edge", { type: "string", enum: ["straight", "wavy"] }], ...PART]),
  shape("panels", [THICK], [["w", size], ["h", size], ["joint", size], ["face", size], ["lip", size], ["screws", size], ...PART]),
  shape("ribs", [THICK], [["pitch", size], RUNS, ...PART]),
  // The app can do without this thickness, but a model that may leave it out does, and then has studs without a depth.
  shape("bars", [THICK], [["shape", { type: "string", enum: [...BAR_SHAPES] }], RUNS, ["spacing", size], ["size", size], ["gauge", size], ["offset", len], ...PART]),
  shape("clips", [THICK], [["w", size], ["h", size], ["spacing", size], ["rows", size], ...PART]),
  shape("gap", [THICK], [NAME]),
];

const TABLE_LOOK = {
  widths: { type: "array", items: size },
  size,
  lines: { type: "string", enum: ["none", "rows", "grid"] },
  title: nameArg,
  header: { type: "boolean", description: "true: the first row is a bold heading" },
};

/** How to write a size, for tools that get theirs from what the user said. */
const SIZES = 'A number is mm. When the user gives feet or inches, copy that as text with its unit, such as "30 ft", "6 ft 4 in" or "5/8 in"; never convert it yourself. A size may be a sum: "(40 ft - 6 ft)/2" or "3*300 + 2*25"; the app works it out.';
const UNITS = "Numbers are millimetres, also in a drawing in inches; other units go in as text, such as \"30 ft\" or \"5/8 in\"; a sum such as \"3*300 + 2*25\" is worked out for you; x grows right, y grows up; angles are degrees, counter-clockwise.";

const cutChoice = {
  ids: { type: "array", minItems: 1, items: { type: "string" }, description: "Ids or names of the shapes to cut." },
  layers: { type: "array", minItems: 1, items: { type: "string" }, description: "Or only what is on these layers." },
  units: { type: "string", enum: ["in", "mm"], description: "Units of the file. Default: inches for imperial drawings, else mm." },
  gap: { ...len, minimum: 0, description: "Close gaps between line ends up to this wide (at most 5 mm)." },
  cutter: { ...len, minimum: 0, description: "Width of the cutter, only when the task gives one (0 for a laser). Then notes also name slots it doesn't fit in." },
  meant: { type: "array", items: { type: "string", enum: ["slant", "round", "layer", "blank"] }, description: "Only after a check stopped at one of these and the task really asks for it that way." },
};

/** Of the tools that run a whole job. */
/** A return with a second leg, for the tools that take folds. */
const SECOND_FOLDS = {
  second: { type: "string", description: 'Only when the user says that edges fold a second time (a second leg, a double return): what that part adds on every side that folds, on top of fold: "1/2 in". It lies inward behind the face. secondLeft and so on go before it.' },
  secondLeft: { type: "string" },
  secondRight: { type: "string" },
  secondTop: { type: "string" },
  secondBottom: { type: "string" },
};
const ASKED = { type: "string", description: "What the user wrote about this job, word for word, with every size. Amounts that are not in it are refused." };
const FOLDER = { type: "string", description: "Folder of the job in the agent folder. Leave it out for a new job; to go on with one, the folder that the last answer named." };
const ANSWERED = { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, description: "Numbers of the questions, or of what was to look at, of the last run that the user has settled now. The panels they held are free then." };
const APPROVAL_SET = {
  ...obj(Object.fromEntries(["company", "address", "phone", "job", "jobAddress", "sentTo", "ref", "drawnBy"].map((k) => [k, { type: "string" }])), []),
  description: "Also make the one PDF to send out for approval, only when the user asks for it. {} is enough; give the words for its cover only as the user wrote them. Only the user records the answer.",
};
const HOLE_EDGES = {
  sides: { type: "string", description: 'From the holes to the left and right edge, with the unit: "2 in".' },
  left: { type: "string" },
  right: { type: "string" },
  top: { type: "string", description: "From the top edge to the highest holes." },
  bottom: { type: "string", description: "From the bottom edge to the lowest holes." },
};

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    name: "get_drawing_info",
    description: "Overview of the open TemariCAD drawing: layers (id, name, visible, locked, scale), active layer, default text height (mm), entity count by kind, bounding box (mm), selected ids, the paper sheet, title block and paper layouts with their viewports. sets lists the panel layouts, their details, wall sections and fastening layouts, 3D walls, 3D views and tables, each with the tool that changes it.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_entities",
    description: `List entities with id, kind, layer and key geometry, or with panels only the panels with these numbers: size, place, holes and how they stand. In a drawing with many panels always ask by number. It can't find panels by material or color: read_cut_list does. ${UNITS}`,
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...ENTITY_KINDS, "room", "door", "window"], description: "Only this kind. room lists the room labels; door and window list the walls that have one, with their openings." },
        layer: { type: "string", description: "Only this layer (name or id)." },
        bbox: {
          type: "object",
          description: "Only entities touching this box.",
          properties: { minX: len, minY: len, maxX: len, maxY: len },
          required: ["minX", "minY", "maxX", "maxY"],
          additionalProperties: false,
        },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 50." },
        panels: { type: "array", items: { type: "string" }, minItems: 1, description: 'Panel numbers written in the drawing, such as ["M-12", "M-14"], or ["all"] for a short list of every panel. Without other fields.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: "add_shapes",
    description:
      `Add one or more shapes in a single undo step; returns their new ids. ${UNITS} ` +
      "Shapes: line {a,b}; polyline {points, closed?}; rect {from, to} (two opposite corners) or {center, width, height, rotation?}, with cornerRadius?; slot {center, length, width, rotation?}: a slot with round ends, length is its size over all; " +
      "path {points, closed?}: an outline with straight and curved sides: a point with via is reached by an arc through via, e.g. a half disc: points (0,0), (100,0), (0,0) via (50,50), closed. To close with a curve, end on the first point. " +
      "curve {points, closed?}: one smooth line through a few points, for free forms. " +
      "circle {center, r}; arc {center, r, startDeg, endDeg} (CCW from start to end); ellipse {center, rx, ry, rotation?}; " +
      "polygon {points} (closed); text {text, position (baseline), size (letter height in mm), align? left|center|right, rotation?}. " +
      "Any shape takes layer, so one call can draw on several layers. Give a shape a name and use that instead of its id in every other tool; a name given to several shapes means all of them. Any shape also takes color (#rrggbb), and all but text take penWeight (paper mm) and dash; closed shapes take fill (in their color). Set them here rather than with set_style afterwards. Later shapes cover earlier ones: add filled areas before the text on them.",
    inputSchema: {
      type: "object",
      properties: {
        shapes: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          // One branch per kind, required fields first. llama.cpp turns this schema into a grammar
          // that keeps properties in this order, so a field listed before one the model has already
          // written can never be added: keep each kind's fields in a natural writing order.
          items: { anyOf: SHAPE_SCHEMAS },
        },
        layer: { type: "string", description: "Layer name or id for the shapes without their own; default the active layer." },
      },
      required: ["shapes"],
      additionalProperties: false,
    },
  },
  {
    name: "move_rotate_scale",
    description: `Transform entities in one undo step: mirror, then scale, then rotate, then move; scale and rotate are about 'about' (default the entities' bounding-box centre). mirrorX flips left and right across the vertical line x = mirrorX; mirrorY flips top and bottom across y = mirrorY. Dimensions attached to them follow. ${UNITS}`,
    inputSchema: {
      type: "object",
      properties: { ids, mirrorX: len, mirrorY: len, dx: len, dy: len, angleDeg: num, scale: { type: "number", exclusiveMinimum: 0 }, about: point },
      required: ["ids"],
      additionalProperties: false,
    },
  },
  {
    name: "select",
    description: "Set the user's selection to these ids (empty array clears it), so they can see or keep working with them.",
    inputSchema: { type: "object", properties: { ids }, required: ["ids"], additionalProperties: false },
  },
  {
    name: "delete_entities",
    description: "Delete entities. The user is asked to allow it first; a refusal comes back as an error.",
    inputSchema: { type: "object", properties: { ids }, required: ["ids"], additionalProperties: false },
    destructive: true,
  },
  {
    name: "set_layer",
    description: "Make a layer active, creating it if no layer has that name. New shapes go on the active layer. Once is enough for a layer: add_shapes takes its name as layer. ids also moves shapes that are drawn already onto it. A new layer gets the drawing's scale. work and depth are only for parts cut on a CNC machine, for what is not cut through: grooves and recesses are pocket, lines or outlines to follow are engrave.",
    inputSchema: obj({ name: { type: "string", minLength: 1, maxLength: 80 }, work: { type: "string", enum: [...LAYER_WORK], description: "Leave out for a layer that is cut through." }, depth: { ...len, minimum: 0, description: "How deep, from the top, only as the user gives it. Leave out for holes drilled through and when nobody gave it." }, ids: { ...ids, description: "Ids or names of shapes to move onto the layer." } }, ["name"]),
  },
  {
    name: "undo",
    description: "Undo the agent's own most recent steps (never the user's). Stops at the first step that is not the agent's.",
    inputSchema: { type: "object", properties: { steps: { type: "integer", minimum: 1, maximum: 10, description: "Default 1." } }, additionalProperties: false },
  },
  {
    name: "zoom_fit",
    description: "Zoom the user's view to show the whole drawing.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "copy_entities",
    description: `Copy entities (mirror, then scale, then rotate, then move; about 'about', default their centre). mirrorX makes the other half of something symmetrical: a copy flipped across the vertical line x = mirrorX; mirrorY flips across y = mirrorY. count > 1 repeats the same step for an array: dx 20 + count 5 = a row of 5 copies; angleDeg 60 + count 5 + about = a circular pattern. Copies keep the name unless you give another. Returns the new ids. ${UNITS}`,
    inputSchema: obj({ ids, name: nameArg, mirrorX: len, mirrorY: len, dx: len, dy: len, angleDeg: num, scale: { type: "number", exclusiveMinimum: 0 }, about: point, count: { type: "integer", minimum: 1, maximum: 200 } }, ["ids"]),
  },
  {
    name: "arrange",
    description:
      "Line things up or space them evenly without working out positions. items: ids or names in order; a list of them moves as one piece. " +
      "direction row (left to right) or column (top to bottom): with gap, that far apart; without gap, evenly spread within 'inside', or between the outer two. inside: a shape to stay within; margin: distance from its edges. " +
      "alignX and alignY line them up in 'inside', or with the first item. Examples: 5 slats evenly across a frame: {items: [\"slats\"], direction: \"row\", inside: \"frame\", alignY: \"middle\"}; a label in the middle of a box: {items: [\"label\"], inside: \"box\", alignX: \"center\", alignY: \"middle\"}. Returns where everything went.",
    inputSchema: obj(
      {
        items: { type: "array", minItems: 1, maxItems: 200, items: { anyOf: [{ type: "string" }, { type: "array", minItems: 1, items: { type: "string" } }] } },
        direction: { type: "string", enum: ["row", "column"] },
        gap: len,
        inside: id,
        margin: { ...len, minimum: 0 },
        alignX: { type: "string", enum: ["left", "center", "right"] },
        alignY: { type: "string", enum: ["bottom", "middle", "top"] },
      },
      ["items"],
    ),
  },
  {
    name: "draw_solids",
    description:
      `Draw a 3D-looking view of furniture or parts from simple solids. ${SIZES} x goes right, y goes back, z goes up from the floor. The app works out the perspective, what hides what, shading and edges, so never work out slanted outlines yourself. Solids may touch or cross, in any order. The viewer stands in front, so a larger y is further back: what stands at a smaller y hides what is behind it. Lights, beams, signs and trees of the scene are solids too: flat shapes from add_shapes lie on the paper, not in the picture. ` +
      "box: x, y, z = its left front bottom corner, w (width), d (depth), h (height). cylinder: x, y, z = middle of its bottom, r, length; axis x or y lays it down (then x, y, z = middle of its left or front end). " +
      "profile: an outline seen from the front (x, z), from y, d deep. slab: an outline seen from above (x, y), from z, h high, such as a table top. rail: an outline seen from the right (y, z), from x, w long, such as a girt or a ribbed panel. Their points take via for curved sides, as path does. " +
      "board (thickness) makes a box or profile hollow and open at the front, like a shelf box; back is the colour of its back panel. color is that of the front; tops are made lighter and sides darker. repeat {count, dx, dy, dz} makes count of them in all, each that much further along. " +
      "Everything becomes flat shapes under one name. at is where the lower left corner of the picture goes. One scene is one picture: solids drawn in a later call with the same at join it, x, y, z counting from the same point, and a name used again takes the place of what had it. Give a separate picture an at clear of the others. view: iso-right (default) and iso-left are isometric and show the front, top and that side; front-right and front-left keep the front undistorted; perspective-right and perspective-left look like a photo. Or {turn, tilt, perspective} in degrees: turn 35 = walked round to the right, tilt 20 = looking down a little, perspective 0 to 100. Change it later with edit_solids.",
    inputSchema: obj(
      {
        solids: { type: "array", minItems: 1, maxItems: 100, items: { anyOf: SOLID_SCHEMAS } },
        at: point,
        name: nameArg,
        view: SOLIDS_VIEW,
        scale: { ...positive, description: "Size of the picture, 0.5 = half. Default 1." },
      },
      ["solids", "at"],
    ),
  },
  {
    name: "edit_solids",
    description:
      "Change a 3D view made by draw_solids; it is redrawn in its place. name: the view's name. With only the name it returns what the view is made from. " +
      "change: for each solid, solid (its own name, or its place in the list from 0) and the fields to change, as in draw_solids. remove: solids by name or place. add: new solids. view: another viewpoint.",
    inputSchema: obj(
      {
        name: nameArg,
        change: { type: "array", minItems: 1, maxItems: 100, items: changeOf("solid", SOLID_SCHEMAS) },
        remove: { type: "array", minItems: 1, items: { type: ["string", "integer"] } },
        add: { type: "array", minItems: 1, maxItems: 100, items: { anyOf: SOLID_SCHEMAS } },
        view: SOLIDS_VIEW,
      },
      ["name"],
    ),
  },
  {
    name: "draw_wall_view",
    description:
      `Draw a building wall in 3D with its layers cut back one behind the other, as on shop drawings. List the layers from outside to inside with their name and thickness; the app does the rest. ${SIZES} Or start from a ready wall: from. ` +
      "Kinds: sheet (boards, insulation, membranes), panels (with joints; face and lip fold their edges back; screws: distance between them), ribs (corrugated metal), bars (studs, girts, channels: shape c, z, hat, angle, channel, tube or flat; runs up or across; spacing; thickness is how deep they are, front to back, such as 6 in for 6 inch studs), clips, gap (air). " +
      "within: true puts bars or clips inside the layer before them, such as girts in insulation. Leave cut out: the layers step back by themselves so that each one shows. Boards such as drywall and sheathing are sheets; drywall on the inside is the last layer. Drawing a wall again under the same name replaces it. For a floor plan use add_walls instead. Change it later with edit_wall_view.",
    inputSchema: obj(
      {
        at: point,
        name: nameArg,
        from: { type: "string", enum: WALL_PRESETS.map((w) => w.id) },
        layers: { type: "array", minItems: 1, maxItems: 30, items: { anyOf: WALL_LAYERS } },
        width: size,
        height: size,
        view: SOLIDS_VIEW,
        scale: { ...positive, description: "Size of the picture: 1 = real size. Leave it out: the app makes it large enough to read on the sheet. The result says which scale it used." },
        notes: { type: "boolean", description: "true: also add a callout with thickness and name for every layer, such as 5/8\" DRYWALL, and a dimension for every thick one. note replaces those words; {thickness} in it becomes the thickness." },
      },
      ["at"],
    ),
  },
  {
    name: "draw_panels",
    description:
      `Lay out panels on a wall face seen flat, as on a shop drawing for metal, composite or phenolic wall panels. ${SIZES} Give width and height, or outline for a wall that isn't a rectangle; the app places the panels, cuts them at the edges and around windows and doors, numbers them, and adds a table with the count and size of each. Never draw the panels or their table yourself. ` +
      "openings: x and y of the lower left corner, from the lower left corner of the wall; or in words, and the app works out the corner: \"middle\" (of the wall), \"middle at 20 ft\", and for x \"evenly\" on each opening to spread them with equal space, also on both sides of a door. Leave out across, up and around unless the user asks for something else: panels then get equal sizes no larger than the given one, with joints in line with the openings. The drawing also gets dimensions, notes and flat sizes. Change it later with edit_panels. For the underside of a canopy or overhang give face soffit; lights are openings there, each in the middle of a panel. For a wall seen in 3D with its layers use draw_wall_view.",
    inputSchema: obj({ ...PANELS, name: nameArg, at: { ...point, description: "Lower left corner of the wall. Leave it out: the app then sets everything out on the sheet, clear of the title block." } }, ["panelWidth", "panelHeight"]),
  },
  {
    name: "edit_panels",
    description: `Change a panel layout made by draw_panels; panels, numbers and table are made again in their place. name: its name. With only the name it returns the settings and the list of panels. Give only what changes; openings replaces all of them, and one that comes without its name keeps it. ${SIZES}`,
    inputSchema: obj({ name: nameArg, ...PANELS }, ["name"]),
  },
  {
    name: "draw_panel_details",
    description:
      "Draw the close-up sections that go with a panel layout: how panels meet and attach at the joints, the bottom and top of the wall, the corners, windows and doors, with callouts and notes. panels: the name of the layout made by draw_panels; the details take its panels, joint and folds and follow it. Never draw these sections yourself. They show the general arrangement: what an engineer has to decide is marked with a star. The app places them on the sheet or on a sheet of their own.",
    inputSchema: obj({ panels: { type: "string", description: "Name of the panel layout. Leave it out for details without one." }, ...DETAILS, name: nameArg }, []),
  },
  {
    name: "edit_panel_details",
    description: "Change details made by draw_panel_details. Give only what changes; with only the name it returns the settings. Change the kind of panel, the joint and the folds with edit_panels.",
    inputSchema: obj({ name: nameArg, ...DETAILS }, ["name"]),
  },
  {
    name: "draw_panel_flats",
    description: "Draw the flat patterns of a panel layout for the shop: the panels with cut-outs, notches or a wrapped corner before folding, with cut lines, fold lines and sizes. panels: the name of the layout made by draw_panels. They follow the layout. The app places them on the sheet or on a sheet of their own.",
    inputSchema: obj({ panels: { type: "string", description: "Name of the panel layout." }, name: nameArg }, ["panels"]),
  },
  {
    name: "draw_folded_panel",
    description:
      "Shop drawing of ONE panel in one step: the flat piece with its corners cut out, fold lines, notches, holes, all dimensions, number, quantity and notes, at full size. Never draw a single panel yourself with shapes, dimensions or texts. Give width and height of the visible face, or only panel: the number of a panel on the drawing or in the cut list that read_cut_list counted last. Give folds, notchFold and quantity only when the user or the sheet says them, never a usual amount: what is missing is stated on the drawing and in notGiven. Every size is text with its unit. Then save the drawing, and for the cutter export_cutting (one .dxf, fold lines on their own layer) or export_panel_cuts without panels (.zip with a cutting list).",
    inputSchema: obj(
      {
        panel: { type: "string", description: "The panel number, such as P-3." },
        width: { type: "string", description: 'Of the visible face: "47 1/2 in".' },
        height: { type: "string", description: "Of the visible face." },
        fold: { type: "string", description: 'What the folded edge adds on every side: "1 in". left, right, top and bottom go before it. "0 in" only when the user says that nothing folds.' },
        left: { type: "string" },
        right: { type: "string" },
        top: { type: "string" },
        bottom: { type: "string" },
        ...SECOND_FOLDS,
        notchFold: { type: "string", description: "The same for the edges of notches and openings." },
        bend: { type: "string", description: "What one fold takes off, only when the user says it." },
        clearance: { type: "string", description: 'How far the folded edges at the top and bottom stop short of the corners. Without it 4 mm. "0 in" when the user asks for square cut-outs in the corners as large as the folds.' },
        quantity: { type: "integer", minimum: 1 },
        notches: {
          type: "array",
          maxItems: 40,
          items: obj(
            {
              at: { type: "string", enum: ["top-left", "top-right", "bottom-left", "bottom-right", "left", "right", "top", "bottom"] },
              width: { type: "string" },
              height: { type: "string" },
              from: { type: "string", description: 'Only for a notch in a side: from the left edge of the panel, or from the bottom edge for left and right, to the notch. Or "middle".' },
            },
            ["at", "width", "height"],
          ),
        },
        openings: { type: "array", maxItems: 40, items: obj({ x: { type: "string" }, y: { type: "string" }, width: { type: "string" }, height: { type: "string" } }, ["x", "y", "width", "height"]), description: "Windows inside the face. x and y: their lower left corner from that of the face." },
        holes: { type: "array", maxItems: 500, items: obj({ x: { type: "string" }, y: { type: "string" }, d: { type: "string", description: "Width of the hole." }, fixed: { type: "boolean" } }, ["x", "y", "d"]), description: "x and y: the middle of the hole from the lower left corner of the face." },
        replace: { type: "boolean", description: "Draw this panel anew when it is drawn already." },
      },
      [],
    ),
  },
  {
    name: "draw_panel_sections",
    description:
      "Draw vertical wall sections through a composite or phenolic panel layout, from the foundation to the coping: panels, joints, framing, insulation, sheathing, openings, floor, ground, roof, heights, callouts and detail letters. panels: the name of the layout made by draw_panels. Without cuts they go through the widest window, widest door and a solid part. They follow the layout.",
    inputSchema: obj(
      {
        panels: { type: "string", description: "Name of the panel layout." },
        cuts: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: obj(
            {
              x: { ...len, description: "Distance from the left end of the wall." },
              name: { type: "string", description: "Section number. Leave out for the next free one." },
            },
            ["x"],
          ),
        },
        scale: { ...positive, description: "16 (default) draws 3/4\" = 1'-0\"; 1:20 in metric drawings." },
        insulation: { ...len, minimum: 0, description: "Insulation outside the sheathing. Default: as in details, else 2 in." },
        sheathing: { ...size, description: "Thickness of the sheathing." },
        cavity: { ...size, description: "Phenolic: air cavity behind the boards." },
        panel: { ...size, description: "Thickness of the panel." },
        framing: { type: "string", enum: [...FRAMINGS] },
        studs: { ...size, description: "Depth of the studs. Default 6 in." },
        ground: { ...len, minimum: 0, description: "How far the ground lies below the panels. Default 8 in." },
        spacing: { ...size, description: "Maximum spacing between girts or brackets. Default 24 in." },
        columns: { type: "integer", minimum: 1, maximum: 12, description: "Sections side by side. Leave out to fit the sheet." },
        name: nameArg,
      },
      ["panels"],
    ),
  },
  {
    name: "draw_panel_fixings",
    description:
      "Draw the fastening layout of a composite or phenolic panel layout: the wall seen flat with what holds every panel (girts and clips, or upright rails and rivets with fixed points and drill patterns), plus counts and lengths. A proposal from makers' usual limits for an engineer to check. It follows the layout.",
    inputSchema: obj(
      {
        panels: { type: "string", description: "Name of the panel layout." },
        spacing: { ...size, description: "Maximum spacing between clips, girts, rails or rivets. Default 24 in (soffit: 16 in composite, 17.5 in phenolic)." },
        name: nameArg,
      },
      ["panels"],
    ),
  },
  {
    name: "read_panels",
    description:
      "Read NUMBERED panels and their holes from a PDF sheet made by a drawing program. When the user names a material or color, or the sheet shows them by color, use run_cut_list_job instead: this tool can't tell colors apart. When panels need holes, run_hole_job does it all. Every panel becomes a closed outline at true size with its number, every hole a circle. Never trace panels of a PDF yourself. It works out scale and sizes from the page. Without path it reads the PDF behind the drawing; with path the page is put behind it, so use a new drawing for each page. Then copy_holes and check_holes work on these panels. " +
      "Tell the user how many panels and holes were read and everything in doubts, with the panel numbers: real panels may be cut or drilled from them. A scan can't be read.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        page: { type: "integer", minimum: 1, description: "Needed when the PDF has more than one page." },
        numbers: { type: "string", description: "How panel numbers begin, such as M-. Only when other things were taken for panels. Never a material or color such as M3." },
        only: { type: "array", items: { type: "string" }, minItems: 1, description: "Only these panel numbers. Leave it out for all." },
        printed: { type: "number", exclusiveMinimum: 0, description: "Only when the user gives the scale of the page: 48 for 1/4\" = 1'-0\"." },
        hole: { ...size, description: "Only when the user gives the width of the holes." },
        replace: { type: "boolean", description: "Replace what was read from this page before." },
      },
      [],
    ),
    file: "read",
  },
  {
    name: "run_cut_list_job",
    description:
      "Do a whole cut list job on a PDF of panels in ONE step: counts the panels of a type and color, and writes a folder with the cut list (Excel), the marked sheets, the sheets to buy, the questions for whoever gave the job, a page to read first, and with cuts: true the drawing of all panels and a cutting file for every panel number. Use it first whenever the user wants the panels of a material or color of a PDF listed, drawn, ordered or cut; never read_panels for that. " +
      "Give only what the user said: folds, waste and sheet sizes that nobody named become questions. After an answer from the user call it again with the same folder: panels keep their numbers. Then tell the user what tellUser says. It can take a minute.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        asked: ASKED,
        color: { type: "string", description: "Words of the type or color as the user names it, such as Light Oak. all: every color of the color key." },
        pages: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, description: "Only these pages, when the user names pages or sheets. Leave it out for all." },
        cuts: { type: "boolean", description: "true when the user wants the panels on a drawing, or cutting files. With all colors, each color gets its own folder and drawing." },
        fold: { type: "string", description: 'What a folded edge adds on every side: "2 in". left, right, top and bottom go before it. Only as the user gives it.' },
        left: { type: "string" },
        right: { type: "string" },
        top: { type: "string" },
        bottom: { type: "string" },
        ...SECOND_FOLDS,
        bend: { type: "string", description: "What one fold takes off, from the shop's test bend, with its unit. Only for cutting files, and only as the user gives it." },
        waste: { type: "number", minimum: 0, maximum: 100, description: "Percent, only as the user gives it." },
        sheet: { type: "string", description: 'The size of a full sheet of material: "62 x 196 in". Only as the user gives it.' },
        gap: { type: "string", description: "Room for the cutter between two pieces, only as the user gives it." },
        margin: { type: "string", description: "What is trimmed off each edge of a full sheet, or stays free there, only as the user gives it; edges that differ like 1/4 in, top=1/2 in. Never 0 unless the user says so." },
        turn: { type: "boolean", description: "Whether pieces may lie turned by a quarter, only as the user says." },
        first: { type: "string", description: 'The size of the panel that the user wants as number 1: "93 1/2 x 23 1/2 in".' },
        profile: { type: "string", description: 'Edges with an edge profile: "all", "none", "sides", "shared", or a list such as "left, right, top". Only as the user gives it.' },
        profileLength: { type: "string", description: 'Bought length of the edge profile with its unit: "12 ft". Only as the user gives it.' },
        fasteners: { type: "string", description: 'Edges with clips, screws or rivets: "all", "none", "sides", or a list such as "left, right". Only as the user gives it.' },
        fastenerSpacing: { type: "string", description: 'Maximum spacing between fasteners along an edge, with its unit: "16 in". Only as the user gives it.' },
        fastenerEnd: { type: "string", description: 'Distance from a corner to the first fastener, with its unit: "2 in". Only as the user gives it.' },
        notches: { type: "string", enum: ["in", "out"], description: "out: profile and fasteners leave out notches and slanted edges. Only as the user says." },
        measured: { type: "string", description: 'Lengths measured on site, by their number in What to measure on site.pdf: "S-1 = 225 1/2\\"". Only as the user gives it.' },
        take: { type: "string", description: 'Which panels take up a site measurement difference, only when the user decides it: "S-1 = right" or "S-1 = joints".' },
        leftovers: { type: "string", description: 'Leftover pieces already in the shop, width x height in inches, separated by ";": "30x60; 24x48 x 3". Only as the user gives it.' },
        alreadyCut: { type: "string", description: 'Full sheets or leftover pieces of the last run already cut: "1, 2, 4 x 3" or "L1". Only as the user says.' },
        approvalSet: APPROVAL_SET,
        folder: FOLDER,
        answered: ANSWERED,
      },
      ["path", "asked", "color"],
    ),
    file: "job",
  },
  {
    name: "run_hole_job",
    description:
      "Put holes on the panels of a PDF sheet that have none yet, in ONE step, by the pattern of the panels that have theirs. Writes a folder with the sheet with the new holes and their dimensions, a hole list, a cutting file for every panel that got holes, the drawing, the questions for whoever gave the job, and a page to read first. Use it first whenever panels of a PDF need holes; never read_panels and copy_holes for that. " +
      "Give only the distances that the user said: the others come from the sheet. All panels with different distances go in the same call, in except. After an answer from the user call it again with the same folder. Then tell the user what tellUser says.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        asked: ASKED,
        panels: { type: "array", items: { type: "string" }, minItems: 1, description: 'Panels that get holes: numbers or ranges, such as ["M-12 to M-20A", "M-31"], or ["all"] for every numbered panel without holes.' },
        page: { type: "integer", minimum: 1, description: "Needed when the PDF has several pages." },
        from: { type: "array", items: { type: "string" }, minItems: 1, description: "Panels to take the pattern from, only when the user names them. Leave it out for those that are most alike." },
        leave: { type: "array", items: { type: "string" }, minItems: 1, description: "Panels that get no holes, only when the user names them. Strips too narrow for two lines of holes stay without by themselves." },
        ...HOLE_EDGES,
        except: { type: "array", minItems: 1, maxItems: 40, items: obj({ panels: { type: "array", items: { type: "string" }, minItems: 1 }, ...HOLE_EDGES }, ["panels"]), description: 'Other distances for some panels: [{"panels": ["M-71", "M-72"], "top": "2 in"}].' },
        spacing: { type: "string", description: "The most from one hole to the next, only as the user gives it." },
        thickness: { type: "string", description: "Of the panels, only as the user gives it." },
        holeSize: { type: "string", description: 'Width of the holes, only when the user gives it: "5/16 in", or by the color of the dots: "black=5/16 in, blue=7/32 in".' },
        approvalSet: APPROVAL_SET,
        folder: FOLDER,
        answered: ANSWERED,
      },
      ["path", "asked", "panels"],
    ),
    file: "job",
  },
  {
    name: "run_trim_job",
    description:
      "Estimate folded trim (cornices, fascias, soffits) in ONE step from lengths and profiles that you read from the drawings: panels, coverage, full sheets, extrusion and joints per building, in a folder with a workbook, sheet layouts and the questions. There is no cutting file: it is an estimate. " +
      "Use only sizes that stand on the drawings or that the user said, never guess one. Give each run in ref where you read it. What you can't read goes in unread, and ask the user. Folds and sheet sizes only as the user gave them. After an answer call it again with the same folder and only what changes.",
    inputSchema: obj(
      {
        asked: ASKED,
        path: relPath(".pdf"),
        name: { type: "string", description: "Name of the job." },
        units: { type: "string", enum: ["in", "mm"] },
        joint: { type: "string", description: 'Width of the joint between panels: "3/4 in".' },
        longest: { type: "string", description: 'Longest panel: "10 ft".' },
        buildings: { type: "array", items: obj({ name: { type: "string" }, prefix: { type: "string" }, round: { type: "string", description: "Cut lengths are rounded up to this." } }, ["name"]) },
        profiles: {
          type: "array",
          items: obj({ name: { type: "string" }, pieces: { type: "array", items: obj({ face: { type: "string", description: 'Visible legs from edge to edge, added up: "4+8+2" (inches).' }, name: { type: "string" }, back: { type: "string", description: "How far its front stands behind the front of the trim." }, deep: { type: "string", description: "The same for its rearmost part." } }, ["face"]) }, height: { type: "string" }, between: { type: "array", items: { type: "string", enum: ["joint", "open", ""] } }, below: { type: "string", enum: ["free", "soffit"] } }, ["name", "pieces"]),
        },
        runs: {
          type: "array",
          items: obj({ building: { type: "string" }, name: { type: "string" }, ref: { type: "string", description: "Where you read it: page, view or detail." }, profile: { type: "string" }, length: { type: "string", description: 'With its unit, as on the drawing: "38 ft 6 in" or "462 in".' }, ends: { type: "array", items: { type: "string", enum: ["outside", "inside", "straight", "butt", "end", ""] }, description: "Left end, right end. Empty where the drawing doesn't show it." }, pieces: { type: "string", description: 'Panels as drawn from the left, only when the drawing shows the joints: sizes with ; between them, the last one rest.' }, times: { type: "integer", minimum: 1 } }, ["building", "name", "ref", "profile", "length"]),
        },
        soffits: { type: "array", items: obj({ building: { type: "string" }, name: { type: "string" }, across: { type: "string" }, deep: { type: "string" }, joined: { type: "array", items: { type: "string", enum: ["front", "back", "left", "right"] } }, times: { type: "integer", minimum: 1 } }, ["building", "name", "across", "deep"]) },
        unread: { type: "array", items: { type: "string" }, description: "What you could not read from the drawings, one thing per line." },
        fold: { type: "string", description: 'What a folded edge adds on every side: "2 in". Only as the user gives it.' },
        left: { type: "string" },
        right: { type: "string" },
        top: { type: "string" },
        bottom: { type: "string" },
        sheet: { type: "string", description: 'Full sheet, width x height: "62 x 196 in". Only as the user gives it.' },
        gap: { type: "string", description: "Room for the cutter, only as the user gives it." },
        margin: { type: "string", description: "Trimmed off each edge of a sheet, only as the user gives it." },
        turn: { type: "boolean" },
        folder: FOLDER,
        answered: ANSWERED,
      },
      ["asked"],
    ),
    file: "job",
  },
  {
    name: "carry_job",
    description:
      "Continue a saved cut-list or hole job folder with a newer version of its PDF. Panels drawn the same keep their number, corrections, and holes; changed panels get new numbers and old numbers are retired so nothing wrong is cut. Writes the updated folder with What changed.txt and What changed marked.pdf. Use whenever the job giver sends a changed or revised PDF for a job that already exists.",
    inputSchema: obj(
      {
        folder: { type: "string", description: "Name of the saved job folder to continue." },
        path: relPath(".pdf"),
        asked: { type: "string", description: "Any new words from the user about the changed PDF." },
        oldPath: relPath(".pdf"),
      },
      ["folder", "path"],
    ),
    file: "job",
  },
  {
    name: "recut_panels",
    description:
      "Make the files to cut damaged, lost or wrongly cut panels of a saved cut list job again, in ONE step: a cutting file and labels for just those panels, and which leftover piece they fit on. It writes a new folder inside the folder of the job; panel numbers, counts and sheets to buy stay as they are. Never run the whole job again for a damaged panel. Then tell the user what tellUser says.",
    inputSchema: obj(
      {
        folder: { type: "string", description: "Name of the saved job folder that the panels are from." },
        asked: { type: "string", description: "What the user wrote about the damaged panels, word for word." },
        panels: { type: "array", minItems: 1, maxItems: 40, items: obj({ panel: { type: "string" }, count: { type: "integer", minimum: 1 }, color: { type: "string" } }, ["panel"]), description: 'The damaged panels and how many of each, only as the user says: [{"panel": "P-7", "count": 2}]. color only when the job has several.' },
        wall: { type: "string", description: "The wall they are for, only when the user names it." },
        pieces: { type: "array", minItems: 1, maxItems: 40, items: { type: "string" }, description: 'Leftover pieces that the user has, width x height: ["30 x 60 in"]. Only as the user gives them.' },
        path: relPath(".pdf"),
      },
      ["folder", "asked", "panels"],
    ),
    file: "job",
  },
  {
    name: "read_cut_list",
    description:
      "Count the panels of one type and color on the pages of a PDF sheet set, by size, to answer a question about them: one number for each size, how many, and their area. For files, a drawing or a whole job use run_cut_list_job. Never count panels or work out sizes yourself. Without color it only names the colors. It draws nothing and writes no file; export_cut_list writes the files. " +
      "Tell the user the totals and everything in doubts, and never that the list is certain: real material is ordered and cut from it. A scan can't be read. It can take a minute.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        color: { type: "string", description: "Words of the type or color as the color key names it, such as oak. all: a total for every color." },
        pages: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, description: "Only these pages. Leave it out for all." },
      },
      ["path"],
    ),
    file: "read",
  },
  {
    name: "correct_cut_list",
    description:
      "Correct the cut list that read_cut_list counted last, and only as the user says: set_size gives a panel its true width, height or both (a number such as P-2 changes all panels of that size, an id only one); set_type says which panel type it is where two are painted in one color; leave_out takes one panel or a whole area out; add puts in a panel that was missed. It answers with the new list. Doubts can't be settled here: a person has to look at those panels.",
    inputSchema: obj(
      {
        action: { type: "string", enum: ["set_size", "set_type", "leave_out", "add"] },
        panel: { type: "string", description: "Number from the last answer, such as P-2, or an id such as 2:310,455." },
        area: { type: "string", description: "For leave_out: the letter of an area." },
        type: { type: "string", description: "For set_type: the type's code, such as M5." },
        width: { type: "string", description: 'With its unit: "59 1/2 in".' },
        height: { type: "string", description: 'With its unit: "23 1/4 in".' },
        page: { type: "integer", minimum: 1, description: "For add." },
        at: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], additionalProperties: false, description: "For add: the middle of the panel in points of the page, from its lower left." },
      },
      ["action"],
    ),
  },
  {
    name: "place_cut_list",
    description:
      "Put the panels that read_cut_list counted last on the drawing: outlines at true size with the numbers of the list. Use it when these panels need holes or cutting files: then copy_holes, then export_panel_cuts without panels. One color for each drawing. After correct_cut_list call it again with replace.",
    inputSchema: obj({ replace: { type: "boolean", description: "Draw them anew after a correction. Holes stay where they are." } }, []),
  },
  {
    name: "set_cut_extras",
    description:
      "Put folded edges, waste and the size of a full sheet of material into the cut list that read_cut_list counted last. Only when the user names the amounts. Never guess them or use a usual amount: without them, tell the user that they are not given. 0 means that the user said there are none. With sheet the answer has fullSheets: how many to buy, and what that number assumes.",
    inputSchema: obj(
      {
        said: { type: "string", description: "The user's own words that name the amounts." },
        fold: { type: "string", description: 'What a folded edge adds on every side, with its unit: "1 in". left, right, top and bottom go before it.' },
        left: { type: "string" },
        right: { type: "string" },
        top: { type: "string" },
        bottom: { type: "string" },
        ...SECOND_FOLDS,
        bend: { type: "string", description: "What one fold takes off, from the shop's test bend, with its unit. Only when the user names it." },
        waste: { type: "number", minimum: 0, maximum: 100, description: "Percent." },
        sheet: { type: "string", description: 'The size of a full sheet of material: "48 x 96 in".' },
        gap: { type: "string", description: "Room for the cutter between two pieces, with its unit. Only when the user names it." },
        margin: { type: "string", description: "What is trimmed off each edge of a full sheet, or stays free there, with its unit. Only when the user names it." },
        turn: { type: "boolean", description: "true only when the user says that pieces may be turned on the sheet." },
        color: { type: "string", description: "Only for this color. Leave it out for all." },
      },
      ["said"],
    ),
  },
  {
    name: "export_cut_list",
    description: "Write the cut list that read_cut_list counted last into the agent folder: a path ending in .xlsx for the spreadsheet, or in .pdf for a copy of the sheets with the panels colored and numbered (one color), or with sheets: true for a PDF of how the pieces lie on the full sheets. One file for each call. It says again what is doubtful: tell the user.",
    inputSchema: obj({ path: { type: "string", description: "File name inside the agent folder, such as oak.xlsx or oak.pdf. Not the name of the PDF that was read." }, sheets: { type: "boolean", description: "true: the PDF of the full sheets to buy, after set_cut_extras got their size." } }, ["path"]),
    file: "write",
  },
  {
    name: "check_pdf",
    description:
      "First check of a PDF sheet set before a panel job: true scale against the written one, sizes that contradict each other, numbers used twice, colors missing from the color key, sheets that are missing, and whether what the user asks for is on the sheets. It gives the questions to send to whoever gave the job. Tell the user every finding with its page. No finding doesn't mean that the sheets are right.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        asked: { type: "string", description: "What whoever gave the job wrote, word for word, with its sizes and panel numbers." },
        pages: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, description: "Only these pages. Leave it out for all." },
      },
      ["path"],
    ),
    file: "read",
  },
  {
    name: "copy_holes",
    description:
      "Give panels the hole pattern of other panels, also when sizes differ. Panels are closed shapes with their number written on them; holes are circles in them. It works out all places itself: same distances to the edges, rows and columns spread evenly, more of them on larger panels, one fixed hole each. Never copy or scale the holes yourself. from and to: panel numbers such as M-12, names or ids. Put two or three different panels in from when the drawing has them, such as one at the foot of the wall and one under a window. " +
      "Panels that have holes are left alone unless replace is true. Tell the user everything in doubts, with the panel numbers: those are guesses, and real panels may be drilled from them. For a layout made by draw_panels use draw_panel_fixings.",
    inputSchema: obj(
      {
        from: { type: "array", items: { type: "string" }, minItems: 1, description: "Panels that have their holes." },
        to: { type: "array", items: { type: "string" }, minItems: 1, description: "Panels that get them." },
        edges: { ...obj({ left: size, right: size, top: size, bottom: size }, []), description: "Only when the user gives other distances from the holes to the edges for these panels." },
        spacing: { ...size, description: "Only when the user gives the most between two holes. Without it columns stay as near to each other as on the source, and so do rows." },
        fixed: { ...size, description: "Width of the fixed holes, when the drawing doesn't show which ones they are." },
        replace: { type: "boolean" },
      },
      ["from", "to"],
    ),
  },
  {
    name: "dimension_holes",
    description:
      "Dimension the holes of panels in one call, the way shop drawings do: from the edges to the first hole and from hole to hole, across and up. Use this for holes in panels instead of add_dimensions; it finds the panels and holes and does all placing itself, clear of what is there, so {} is enough. Without panels it takes those whose holes are not on the PDF behind the drawing yet, or else all with holes. " +
      `Call it after copy_holes, and again after a change: it replaces its earlier dimensions, which are named "hole dimensions". each: true puts all of them on every panel; otherwise panels in line share one row. crowded: panels where a number lies over something; tell the user.`,
    inputSchema: obj({ panels: { type: "array", items: { type: "string" }, minItems: 1, description: "Panel numbers, names or ids. Only when the user wants some of them." }, each: { type: "boolean" } }, []),
  },
  {
    name: "check_holes",
    description:
      "Check the holes of all panels in the drawing: panel numbers used twice, panels with no fixed hole or more than one, holes too near an edge or over it, holes on top of each other, and with the thickness also holes too far apart. Tell the user every problem, and the notes. Don't repair a drawing of someone else without being asked.",
    inputSchema: obj(
      {
        panels: { type: "array", items: { type: "string" }, minItems: 1, description: "Only these panels: numbers, names or ids. Leave it out for all." },
        edge: { ...size, description: "Least from the middle of a hole to an edge. Default 20 mm." },
        thickness: { ...size, description: "Thickness of the panels, when it is known." },
        fixed: { ...size, description: "Width of the fixed holes, when the drawing doesn't show which ones they are." },
      },
      [],
    ),
  },
  {
    name: "export_panel_list",
    description: "Export a panel layout's panel list as an Excel workbook (.xlsx) inside the agent folder: every panel with sizes, weight and place on the building, sheets to order, and cutting assignments.",
    inputSchema: obj(
      {
        panels: { type: "string", description: "Name of the panel layout." },
        path: relPath(".xlsx"),
      },
      ["panels", "path"],
    ),
    file: "write",
  },
  {
    name: "export_panel_cuts",
    description:
      "Export shop cutting files as one .zip inside the agent folder: a full-size DXF for every panel number (CUT, SLIT, VGROOVE, DRILL, RIVET_FIXED, RIVET_SLIDE, and optional CLIP_HOLE layers), Excel cutting list, and instructions. With panels: a layout made by draw_panels, unfolded; run draw_panel_fixings first for phenolic rivet holes. Without panels: the numbered panels on the drawing from read_panels, place_cut_list or draw_folded_panel, with their holes. Tell the user which panels have no file and everything in check.",
    inputSchema: obj(
      {
        path: relPath(".zip"),
        panels: { type: "string", description: "Name of the panel layout. Leave it out for panels from a PDF or drawn by hand." },
        side: { type: "string", enum: ["face", "back"], description: "Default: back for folded panels, face for flat ones." },
        units: { type: "string", enum: ["in", "mm"], description: "Default: inches for imperial drawings, else mm." },
        hole: { ...size, description: "Inside corner hole diameter (up to 50 mm). Default 1/4 in (6 mm) folded, 1/2 in (10 mm) flat." },
      },
      ["path"],
    ),
    file: "write",
  },
  {
    name: "edit_panel_sections",
    description: "Change wall sections made by draw_panel_sections. They are drawn again in place. Give only what changes; with only the name, returns the current settings. Where the wall is cut belongs to the layout: change cuts with edit_panels.",
    inputSchema: obj(
      {
        name: nameArg,
        scale: { ...positive, description: "16 draws 3/4\" = 1'-0\"; 1:20 in metric drawings." },
        insulation: { ...len, minimum: 0, description: "Insulation outside the sheathing." },
        sheathing: { ...size, description: "Thickness of the sheathing." },
        cavity: { ...size, description: "Phenolic: air cavity behind the boards." },
        panel: { ...size, description: "Thickness of the panel." },
        framing: { type: "string", enum: [...FRAMINGS] },
        studs: { ...size, description: "Depth of the studs." },
        ground: { ...len, minimum: 0, description: "How far the ground lies below the panels." },
        spacing: { ...size, description: "Maximum spacing between girts or brackets." },
        columns: { type: "integer", minimum: 1, maximum: 12, description: "Sections side by side." },
      },
      ["name"],
    ),
  },
  {
    name: "edit_panel_fixings",
    description: "Change a fastening layout made by draw_panel_fixings. It is drawn again in place. With only the name, returns the current settings.",
    inputSchema: obj(
      {
        name: nameArg,
        spacing: { ...size, description: "Maximum spacing between clips, girts, rails or rivets." },
      },
      ["name"],
    ),
  },
  {
    name: "list_notes",
    description: "Read the open notes the user put on the drawing for you: their words, and what each one marks (box in mm, panels, objects, groups). Do them one at a time with the other tools, and call answer_note after each.",
    inputSchema: obj({}, []),
  },
  {
    name: "answer_note",
    description: "After doing what a note asks: note and did, what you changed in one sentence with sizes. When a note isn't clear, or you can't do it: note and question, and change nothing for it. Never guess a size. Give did or question, not both.",
    inputSchema: obj(
      {
        note: { type: "integer", minimum: 1, description: "Number of the note from list_notes." },
        did: { type: "string", minLength: 1, description: "What you changed." },
        question: { type: "string", minLength: 1, description: "What you need to know from the user." },
      },
      ["note"],
    ),
  },
  {
    name: "list_revisions",
    description: "List the revisions of the drawing, oldest first, with mark counts, display mode (cloud, triangle or none), and which sheets they appear on.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "add_revision",
    description: "Start a revision: adds a row to the title block revision list. Clouds of earlier revisions are replaced by triangles so clouds show only the latest change. Then mark changes with draw_revision.",
    inputSchema: obj(
      {
        text: { type: "string", minLength: 1, description: 'What changed, e.g. "WINDOW W3 MOVED".' },
        no: { type: "string", description: "Revision number/letter. Leave out for the next one (1, 2, 3 or A, B, C)." },
        date: { type: "string", description: "Date string, e.g. 2026-01-31. Leave out for today." },
      },
      ["text"],
    ),
  },
  {
    name: "edit_revision",
    description: "Change a revision's number (marks update too), date, description, or visibility (cloud, triangle or none). Set remove: true to remove the revision and all its marks.",
    inputSchema: obj(
      {
        no: { type: "string", minLength: 1, description: "Revision number/letter from list_revisions." },
        to: { type: "string", minLength: 1, description: "New revision number/letter." },
        date: { type: "string" },
        text: { type: "string" },
        show: { type: "string", enum: ["cloud", "triangle", "none"] },
        remove: { type: "boolean", description: "true: delete this revision and all its clouds and triangles." },
      },
      ["no"],
    ),
    destructive: true,
  },
  {
    name: "draw_revision",
    description: "Mark what a revision changed with a revision cloud and numbered triangle. Give around (names or ids of what changed; a door or window of a panel layout goes by its own name, such as W1), box (two opposite corners), points (outline corners), or at alone (triangle without a cloud). Uses the latest revision unless no is given.",
    inputSchema: obj(
      {
        around: { type: "array", minItems: 1, items: { type: "string" }, description: 'Ids or names, such as ["W1"]. When two walls have a W1: "north/W1", with the name of the panel layout.' },
        box: { type: "array", minItems: 2, maxItems: 2, items: point, description: "Two opposite corners of the cloud." },
        points: { type: "array", minItems: 3, items: point, description: "Outline corners around the change." },
        at: { ...point, description: "Center of the triangle. Leave out to place it beside the cloud." },
        no: { type: "string", description: "Revision number/letter. Leave out for the latest revision." },
        arc: { type: "number", minimum: 1, maximum: 50, description: "Arc width in paper mm (default 4 to 10)." },
      },
      [],
    ),
  },
  {
    name: "add_sheet_text",
    description: "Add text directly on a paper layout (sheet), such as general notes, positioned in paper mm from the lower left corner. Use \\n for new lines; width wraps paragraphs and hangs numbered lines like \"1. \".",
    inputSchema: obj(
      {
        layout: layoutRef,
        text: { type: "string", minLength: 1 },
        at: { ...point, description: "Baseline anchor of the first line, paper mm from the lower left corner of the sheet." },
        height: { ...positive, description: "Letter height in paper mm." },
        width: { type: "number", minimum: 0, description: "Wrap width in paper mm. 0: lines break only at \\n." },
        align: { type: "string", enum: ["left", "center", "right"] },
        rotation: { type: "number", description: "Degrees CCW." },
        layer: { type: "string", description: "Layer name or id." },
        color: { type: "string", description: "#rrggbb" },
        bold: { type: "boolean" },
      },
      ["layout", "text", "at"],
    ),
  },
  {
    name: "edit_sheet_text",
    description: "List, edit, or delete text placed on a paper layout (sheet). With only layout, lists the texts and their ids. Give id and changes to edit, or id and remove: true to delete.",
    inputSchema: obj(
      {
        layout: layoutRef,
        id: { type: "string", description: "Id of the text on the sheet." },
        text: { type: "string", minLength: 1 },
        at: point,
        height: { ...positive, description: "Letter height in paper mm." },
        width: { type: "number", minimum: 0, description: "Wrap width in paper mm. 0: lines break only at \\n." },
        align: { type: "string", enum: ["left", "center", "right"] },
        rotation: { type: "number", description: "Degrees CCW." },
        layer: { type: "string", description: "Layer name or id." },
        color: { type: "string", description: "#rrggbb" },
        bold: { type: "boolean" },
        remove: { type: "boolean", description: "true: delete this text from the sheet." },
      },
      ["layout"],
    ),
    destructive: true,
  },
  {
    name: "find_replace_text",
    description: "Find or replace text anywhere in the drawing (text, callouts, room names, dimension text, tables, symbols, sheet text, sheet titles, title block). Omit replace to only search; provide replace to update in one undo step (locked and generated text are reported in skipped).",
    inputSchema: obj(
      {
        find: { type: "string", minLength: 1, description: "Text to find. A space also matches a line break." },
        replace: { type: "string", description: "Replacement text (empty string removes matches). Leave out to only find." },
        matchCase: { type: "boolean" },
        wholeWords: { type: "boolean" },
      },
      ["find"],
    ),
    destructive: true,
  },
  {
    name: "edit_underlay",
    description: "Inspect, place (from a base64 PNG/JPEG data URL), reposition, scale, fade, hide, toggle snapping, or remove the background picture/PDF underlay behind the drawing. With no arguments, returns its placement and size.",
    inputSchema: obj(
      {
        image: { type: "string", description: "PNG or JPEG data URL (data:image/png;base64,...) to place a new picture behind the drawing." },
        at: { ...point, description: "Lower left corner of the underlay." },
        width: { ...size, description: "Total width on the drawing." },
        scale: obj(
          {
            from: point,
            to: point,
            length: { ...size, description: "Real length between the two points." },
          },
          ["from", "to", "length"],
        ),
        printed: { ...positive, description: "Scale the PDF page was printed at (model mm per paper mm)." },
        fade: { type: "number", minimum: 0, maximum: 0.9, description: "0 = full, 0.5 = half faded." },
        snap: { type: "boolean", description: "Whether the cursor snaps to PDF underlay lines." },
        hidden: { type: "boolean" },
        remove: { type: "boolean", description: "true: remove the underlay from the drawing." },
      },
      [],
    ),
    destructive: true,
  },
  {
    name: "add_table",
    description:
      "Add text in columns: a spec block (labels on the left, values on the right), numbered notes, or with lines grid a table such as a sheet index or schedule. Long text wraps in its column and the rows are placed for you, so never build these from single texts. at: the top left corner. rows: each a list of cells. widths: of the columns in mm. size: letter height in mm. Change it later with edit_table.",
    inputSchema: obj({ rows: { type: "array", minItems: 1, maxItems: 500, items: { type: "array", items: { type: "string" } } }, at: point, name: nameArg, ...TABLE_LOOK }, ["rows", "at"]),
  },
  {
    name: "edit_table",
    description:
      "Change a table made by add_table; it is laid out again in its place. name: its name. With only the name it returns its rows. set: new text for single cells, row and column counted from 0. add: rows, each with cells and before (a row number; left out: at the end). remove: row numbers. rows: all new rows instead.",
    inputSchema: obj(
      {
        name: nameArg,
        set: { type: "array", minItems: 1, items: obj({ row: { type: "integer", minimum: 0 }, column: { type: "integer", minimum: 0 }, text: { type: "string" } }, ["row", "column", "text"]) },
        add: { type: "array", minItems: 1, items: obj({ cells: { type: "array", items: { type: "string" } }, before: { type: "integer", minimum: 0 } }, ["cells"]) },
        remove: { type: "array", minItems: 1, items: { type: "integer", minimum: 0 } },
        rows: { type: "array", minItems: 1, items: { type: "array", items: { type: "string" } } },
        ...TABLE_LOOK,
      },
      ["name"],
    ),
  },
  {
    name: "add_callouts",
    description:
      "Add texts with an arrow. To point at a part of a 3D view or a layer of a 3D wall give view (its name) and part (the part's name): the app finds the spot, puts the text beside the view, and the arrow stays on the part when the view changes. For anything else give tip, where the arrow points, and at, where the text starts. Use \\n for a new line.",
    inputSchema: obj({ callouts: { type: "array", minItems: 1, maxItems: 30, items: obj({ text: nameArg, view: nameArg, part: nameArg, tip: point, at: point }, ["text"]) } }, ["callouts"]),
  },
  {
    name: "add_view_dimensions",
    description:
      "Add dimensions to a 3D view or 3D wall that lie along its slanted edges and show the real size. view: its name. For each: measure thickness (front to back), width or height; part: the name of the piece or layer, left out for the whole view; to: a second part, to measure from the first through this one. For flat drawings use add_dimensions.",
    inputSchema: obj({ view: nameArg, dimensions: { type: "array", minItems: 1, maxItems: 30, items: obj({ measure: { type: "string", enum: ["thickness", "width", "height"] }, part: nameArg, to: nameArg, side: { type: "string", enum: ["left", "right", "top", "bottom"] } }, ["measure"]) } }, ["view", "dimensions"]),
  },
  {
    name: "edit_wall_view",
    description:
      "Change a wall made by draw_wall_view; it is redrawn in its place. name: the wall's name. With only the name it returns its layers. " +
      `change: for each layer, layer (its own name, or its place in the list from 0) and only the fields to change, such as {layer: "studs", thickness: "6 in"}. remove: layers by name or place. add: new layers, each with before (the layer it goes in front of, on its outside) or without it for the inside of the wall, where drywall goes. Never turn one layer into another by changing its name. ${SIZES}`,
    inputSchema: obj(
      {
        name: nameArg,
        change: { type: "array", minItems: 1, items: changeOf("layer", WALL_LAYERS) },
        remove: { type: "array", minItems: 1, items: { type: ["string", "integer"] } },
        add: { type: "array", minItems: 1, items: { anyOf: WALL_LAYERS.map((l) => ({ ...l, properties: { ...l.properties, before: { type: ["string", "integer"] } } })) } },
        width: size,
        height: size,
        view: SOLIDS_VIEW,
      },
      ["name"],
    ),
  },
  {
    name: "set_style",
    description:
      "Restyle existing entities, all in one call: each change has ids plus any of color (#rrggbb, or empty for the layer colour), penWeight (paper mm, 0.13-2), dash and fill. " +
      "Fill applies to closed shapes and walls. For new shapes give the style in add_shapes instead.",
    inputSchema: obj(
      { changes: { type: "array", minItems: 1, maxItems: 100, items: obj({ ids, ...Object.fromEntries([...FILL, ...PEN]) }, ["ids"]) } },
      ["changes"],
    ),
  },
  {
    name: "offset",
    description: `Make a parallel copy of a line, arc, circle, polyline, rect or polygon at a distance, on the side of 'side' (any point on that side). Returns the new id. ${UNITS}`,
    inputSchema: obj({ id, distance: size, side: point }, ["id", "distance", "side"]),
  },
  {
    name: "fillet",
    description: `Round the corner between two objects (lines, arcs, polyline segments) with an arc of 'radius'. pick1/pick2 = a point on each object on the part to KEEP (near the corner). ${UNITS}`,
    inputSchema: obj({ id1: id, pick1: point, id2: id, pick2: point, radius: size, trim: trimMode }, ["id1", "pick1", "id2", "pick2", "radius"]),
  },
  {
    name: "chamfer",
    description: `Bevel the corner between two lines: d1 along the first, d2 along the second (or angleDeg instead of d2). pick1/pick2 = a point on each line on the part to KEEP. ${UNITS}`,
    inputSchema: obj({ id1: id, pick1: point, id2: id, pick2: point, d1: size, d2: size, angleDeg: num, trim: trimMode }, ["id1", "pick1", "id2", "pick2", "d1"]),
  },
  {
    name: "trim",
    description: `Cut away the piece of an object at 'pick' between its crossings with the cutters (default: every other object). ${UNITS}`,
    inputSchema: obj({ id, pick: point, cutters: ids }, ["id", "pick"]),
  },
  {
    name: "extend",
    description: `Lengthen the end of a line, arc or polyline nearest to 'pick' until it meets a boundary (default: every other object). ${UNITS}`,
    inputSchema: obj({ id, pick: point, boundaries: ids }, ["id", "pick"]),
  },
  {
    name: "split",
    description: `Split an object in two at a point on it. Returns the ids of both pieces. ${UNITS}`,
    inputSchema: obj({ id, at: point }, ["id", "at"]),
  },
  {
    name: "boolean",
    description: "Combine two or more closed shapes into closed polylines: union, intersect, or subtract (the first minus all the others). The inputs are replaced. Subtracting a shape that lies inside the first one makes a real hole (fills leave it empty); a hole's edge becomes a polyline, so dimension it before subtracting or keep the circle and don't subtract when it needs a radius or diameter dimension.",
    inputSchema: obj({ op: { type: "string", enum: ["union", "subtract", "intersect"] }, ids }, ["op", "ids"]),
  },
  {
    name: "add_dimensions",
    description:
      `Add one or more dimensions in a single call. horizontal/vertical/aligned: p1, p2 (points to measure, e.g. corners) and offset (distance of the dimension line from p1-p2; + = above/right/left-of-direction). ` +
      `radius/diameter: id of a circle or arc (textAt optional). angular: id1, id2 (two lines) and at (a point inside the angle where the arc goes). Dimensions follow the objects they touch. ${UNITS}`,
    inputSchema: obj(
      {
        dimensions: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            anyOf: [
              obj({ type: { type: "string", enum: ["horizontal", "vertical", "aligned"] }, p1: point, p2: point, offset: len }, ["type", "p1", "p2"]),
              obj({ type: { type: "string", enum: ["radius", "diameter"] }, id, textAt: point }, ["type", "id"]),
              obj({ type: { const: "angular" }, id1: id, id2: id, at: point }, ["type", "id1", "id2", "at"]),
            ],
          },
        },
      },
      ["dimensions"],
    ),
  },
  {
    name: "dimension_plan",
    description:
      "Dimension the outside of a whole floor plan in one call, the way architects do: strings on every side to the doors and windows, to the inner walls and corners, and the whole length and width. Use this for floor plans instead of add_dimensions; it finds the walls and does all placing itself, so {} is enough. " +
      `Call it after all walls, doors and windows are in, and again after a change: it replaces its earlier dimensions, which are named "plan dimensions" and "room dimensions". ids: walls of one building, only when the drawing has several. openings: center (default in feet and inches) or edges (default in metric) of doors and windows. inside: true also gives every room its width and length between its walls, on lines clear of names, doors and furniture; for when the task asks for room sizes or dimensions inside. Returns the bbox it takes, so put titles and notes outside that.`,
    inputSchema: obj({ ids, openings: { type: "string", enum: ["center", "edges"] }, inside: { type: "boolean" } }, []),
  },
  {
    name: "schedule_openings",
    description:
      "Number the doors and windows of a floor plan and draw the door schedule and the window schedule, the tables that list them with their sizes. The app finds every door and window, numbers them (doors 1, 2, 3 in circles, windows of one kind A, B, C in hexagons), reads widths, rooms and door hands from the plan and places everything, so never build this from texts, circles or add_table. " +
      "Call it after all doors and windows are in, and again after a change: it brings all of it up to date and the numbers stay the same. A plan doesn't show heights: give doorHeight, windowHeight and windowSill (lower edge above the floor) for all that have none yet, and set for single ones. " +
      "set: each with mark (the number on the plan, from an earlier call) or at (a point at one door or window), and what to change: height, sill, type (such as CASEMENT or SLIDING), remarks, newMark. doors: each (default, every door its own number), type (equal doors share one), or room (number doors after their room, 101A, 101B, ...).",
    inputSchema: obj(
      {
        doorHeight: size,
        windowHeight: size,
        windowSill: len,
        set: { type: "array", minItems: 1, maxItems: 100, items: obj({ mark: { type: "string" }, at: point, height: size, sill: len, type: { type: "string" }, remarks: { type: "string" }, newMark: { type: "string" } }, []) },
        doors: { type: "string", enum: ["each", "type", "room"] },
      },
      [],
    ),
  },
  {
    name: "draw_window_types",
    description:
      "Draw the window types of a floor plan, as they stand beside a window schedule: every kind of window once as it looks from outside, with its letter, width and height, sill height, how it opens, how many there are, notes and a title. The app takes all of it from the plan and the schedule, so never draw it from lines. " +
      "Call it after schedule_openings, where heights and types such as CASEMENT, AWNING or DOUBLE HUNG are given; {} is enough. doors: true draws the door types too. notes: false leaves out the notes. Called again it draws them anew.",
    inputSchema: obj({ doors: { type: "boolean" }, notes: { type: "boolean" } }, []),
  },
  {
    name: "draw_interiors",
    description:
      "Draw views of the inside walls of rooms (interior elevations), as a set of house plans has for kitchens and baths: every wall seen from inside with its doors and windows, counters with cabinets, sink, range, refrigerator, tub, toilet, tile and mirror, with widths, heights, a title, and a mark on the plan. The app reads all of it from the floor plan, so never draw it from lines. " +
      "Call it after the rooms have names and the fixtures (symbols sink, stove, fridge, dishwasher, tub, toilet, vanity, washer) stand against their walls and counters are drawn as lines about 600 mm from the wall. {} draws every wall of a kitchen, bath or laundry that something stands at. " +
      "rooms: only these, by name. look: only the walls one sees looking up, right, down or left on the plan. cabinets: false leaves out the wall cabinets, which are a proposal. Called again it draws them anew.",
    inputSchema: obj({ rooms: { type: "array", minItems: 1, maxItems: 50, items: { type: "string" } }, look: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", enum: ["up", "right", "down", "left"] } }, cabinets: { type: "boolean" } }, []),
  },
  {
    name: "schedule_rooms",
    description:
      "Draw the room finish schedule of a floor plan: a table with a row for every named room, saying what covers its floor, base, walls and ceiling, how high the ceiling is, and remarks. The app finds the rooms and places the table, so never build it from texts or add_table. Call it after the rooms have names, and again after a change. " +
      "set: what the task or user says of some rooms, each with room (its name or number; all rooms with that name change) or at (a point in it), and floor, base, walls, ceiling, height (of the ceiling), remarks or number. usual: true fills everything else with usual finishes for a house. ceilingHeight: for rooms that have none yet. numbers: true gives every room a number, 101 and on.",
    inputSchema: obj(
      {
        set: { type: "array", minItems: 1, maxItems: 100, items: obj({ room: { type: "string" }, at: point, floor: { type: "string" }, base: { type: "string" }, walls: { type: "string" }, ceiling: { type: "string" }, height: size, remarks: { type: "string" }, number: { type: "string" } }, []) },
        usual: { type: "boolean" },
        ceilingHeight: size,
        numbers: { type: "boolean" },
      },
      [],
    ),
  },
  {
    name: "draw_roof",
    description:
      "Draw the roof plan of a building from its walls: the app works out eaves, ridges, hips and valleys and draws them with slope arrows beside the floor plan, so never draw these from lines. " +
      "Call it after all walls are in; {} gives a gable roof with usual sizes. form: gable, hip, shed or flat. rise: how far it rises in 12 (6 for 6:12), or degrees. plate: top of the walls above the floor. eave and rake: how far the roof goes past the walls at its low edges and at the gables. ridge: x or y (for gable). high: top, bottom, left or right (for shed, default top). " +
      "extras: roofs over porches and other parts without walls: from and to (opposite corners of the rectangle around the posts, touching the house) and form (gable, hip, shed, flat). Called again it changes the roof that is there: give only what is different. Returns the bbox it takes, surfaces and lengths, and which usual sizes it assumed.",
    inputSchema: obj(
      {
        form: { type: "string", enum: ["gable", "hip", "flat", "shed"] },
        rise: { ...positive, maximum: 48 },
        degrees: { ...positive, maximum: 75 },
        ridge: { type: "string", enum: ["x", "y"] },
        high: { type: "string", enum: ["bottom", "right", "top", "left"] },
        plate: size,
        heel: len,
        eave: len,
        rake: len,
        extras: { type: "array", maxItems: 50, items: obj({ from: point, to: point, name: { type: "string" }, form: { type: "string", enum: ["gable", "hip", "shed", "flat"] }, rise: { ...positive, maximum: 48 }, plate: size }, ["from", "to"]) },
        walls: { ...ids, description: "Only when the drawing has several buildings: the walls of the one meant." },
        at: { ...point, description: "Lower left corner of the roof plan. Leave it out: the app puts it at the right of the drawing." },
      },
      [],
    ),
  },
  {
    name: "draw_elevations",
    description:
      "Draw the outside views (elevations) of a building from its floor plan: the app works out walls, doors, windows, the roof, porches, ground, heights, slope and titles for all four sides, so never draw these from lines. " +
      "Call it after draw_roof, which holds the wall height and the porches, and after schedule_openings when heights of doors and windows are given; {} is enough. sides: only when not all four are wanted: bottom is the side at the foot of the plan. siding and roofing: what covers walls and roof. ground: how far the ground lies below the floor. Called again after a change it draws the views anew in their places. It adds titles itself.",
    inputSchema: obj(
      {
        sides: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", enum: ["bottom", "right", "top", "left"] } },
        siding: { type: "string", enum: [...REAL_PATTERNS, "none"] },
        roofing: { type: "string", enum: [...REAL_PATTERNS, "none"] },
        ground: len,
      },
      [],
    ),
  },
  {
    name: "draw_section",
    description:
      "Draw a building section, the house cut through from the footings to the roof: the app works out cut walls, windows, floor, foundation, ceiling and roof, the rooms behind the cut with doors and windows, room names, heights, the title, and the section mark on the floor plan, so never draw these from lines. " +
      "Call it after draw_roof; {} cuts across the ridge at a good place. look: which way one looks on the floor plan. cut: where the cut runs, its x for left and right, its y for up and down. ceiling: flat with an attic, or open up to the roof. footing: bottom of the footings below the ground. Called again without look and cut it draws the sections that are there anew. For the wall of a panel layout use draw_panel_sections.",
    inputSchema: obj(
      {
        look: { type: "string", enum: ["up", "down", "left", "right"] },
        cut: { type: "number" },
        ceiling: { type: "string", enum: ["flat", "open"] },
        footing: len,
        insulation: len,
      },
      [],
    ),
  },
  {
    name: "draw_wall_section",
    description:
      "Draw a wall section of a wood-framed house with its details: one outside wall cut from the footing to the roof at a large scale, every layer named and measured, and beside it the slab edge, the eave and the window sill and head twice as large, with titles and marks. The app works out all of it, so never draw these from lines. " +
      "Call it after draw_roof; {} cuts a wall under an eave through a window. side: which wall by the page, not one at a gable. cut: where along it, x for bottom and top, y for left and right. ceiling: flat with trusses, or open with rafters. Called again without side and cut it draws what is there anew. For the wall of a panel layout use draw_panel_sections.",
    inputSchema: obj(
      {
        side: { type: "string", enum: ["bottom", "right", "top", "left"] },
        cut: { type: "number" },
        details: { type: "boolean" },
        siding: { type: "string", enum: [...REAL_PATTERNS, "none"] },
        roofing: { type: "string", enum: [...REAL_PATTERNS, "none"] },
        ceiling: { type: "string", enum: ["flat", "open"] },
        footing: len,
      },
      [],
    ),
  },
  {
    name: "draw_foundation",
    description:
      "Draw the foundation plan of a house on a concrete slab beside its floor plan: footings and foundation walls below the outside walls, slab with control joints, porch slabs, piers under posts, dimensions, words, notes and a title. The app works out all of it from the walls, so never draw it from lines. " +
      "Call it after add_walls or add_rooms, and after draw_roof when the house has a porch; {} is enough. footing: how deep the footings go below the ground. Called again it draws the plan anew.",
    inputSchema: obj({ footing: len, notes: { type: "boolean" } }, []),
  },
  {
    name: "draw_framing",
    description:
      "Draw the roof framing plan of a wood-framed house beside its floor plan: trusses, rafters or joists over the walls, ridge, hips, valleys, porch beams and posts, headers over doors and windows with their marks, a table of headers and beams with sizes, dimensions, words, notes and a title. The app works out all of it from the walls, openings and roof, so never draw it from lines. " +
      "Call it after draw_roof; {} is enough. frame: trusses (made in a shop) or rafters (cut on site), only for a gable roof. spacing: from one to the next. Called again it draws the plan anew.",
    inputSchema: obj({ frame: { type: "string", enum: ["trusses", "rafters"] }, spacing: len, notes: { type: "boolean" } }, []),
  },
  {
    name: "mark_views",
    description:
      "Titles under the views of a drawing (floor plan, elevation, section, detail), the marks that send the reader from one view to another, and gridlines, as on professional sheets. The app draws circles, arrows and lines and fills in view numbers, sheet numbers and scales, and keeps them right when a view or sheet gets another number, so never build these from circles and texts. " +
      "titles: name, and under (ids or names of what the view shows) or at (left end of the title). Titles and all marks of one call are drawn together, so a mark can point to a title of the same call. " +
      "marks: view is the name or number of the view it points to. section needs from, to (the cut line) and look (the way it looks on the page); elevation needs at and look; detail needs at, with around or center and radius for what is enlarged. " +
      "grid: x and y, the places of the upright and level gridlines; the app labels them 1, 2, 3 and A, B, C.",
    inputSchema: obj(
      {
        titles: { type: "array", minItems: 1, maxItems: 50, items: obj({ name: { type: "string" }, number: { type: "string", description: "Leave out for the next free one." }, under: ids, at: point, scale: { type: "string", description: "Only for other words than the scale, such as NOT TO SCALE." } }, ["name"]) },
        marks: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: obj({ kind: { type: "string", enum: ["section", "elevation", "detail"] }, view: { type: "string" }, from: point, to: point, look: { type: "string", enum: ["up", "down", "left", "right"] }, whole: { type: "boolean", description: "section: draw all of the cut line, not only its ends." }, at: point, small: { type: "boolean", description: "elevation: a small one, for inside a room." }, around: ids, center: point, radius: size }, ["kind", "view"]),
        },
        grid: obj({ x: { type: "array", items: len }, y: { type: "array", items: len }, xLabels: { type: "array", items: { type: "string" } }, yLabels: { type: "array", items: { type: "string" } }, whole: { type: "boolean", description: "false: only beside the plan, not through it." } }, []),
        layer: { type: "string", description: "Default: the active layer." },
      },
      [],
    ),
  },
  {
    name: "add_rooms",
    description:
      "Build one or more rectangular rooms from their inside size: the app places the walls around them. Use this instead of add_walls for rooms. " +
      "x, y is the inside lower left corner; width (along x) and height (along y) are the clear space between the walls, so give the size the user asked for as it is. " +
      "The space you leave between two rooms becomes the wall between them: for a 100 mm wall, a room 4000 wide at x 0 has its neighbour at x 4100. " +
      "thickness (default: the app's wall setting) and style (stud 115, insulated 182, double-cavity 425, brick-cavity 275 mm; it sets the thickness) are for the outside walls. " +
      `name is written in the room with its area, so don't tag it again; empty for none. Returns the wall ids on each side of every room, for insert_symbols. Give all rooms in one call, then a door for every room. ${SIZES}`,
    inputSchema: obj(
      {
        rooms: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: obj({ name: { type: "string" }, x: mm("inside left edge"), y: mm("inside bottom edge"), width: { ...size, description: "Inside width." }, height: { ...size, description: "Inside height on the plan." } }, ["name", "x", "y", "width", "height"]),
        },
        thickness: size,
        style: { type: "string", enum: WALL_STYLE_IDS },
      },
      ["rooms"],
    ),
  },
  {
    name: "add_walls",
    description: `Add one or more straight walls in a single call, each from a to b along the middle of the wall (or along one face with justify). For rooms of a given inside size use add_rooms. Walls that meet join cleanly (L, T, X). thickness default: the app's wall setting. ${UNITS}`,
    inputSchema: obj(
      {
        walls: {
          type: "array",
          minItems: 1,
          maxItems: 200,
          items: obj({ a: point, b: point, name: nameArg, thickness: size, justify: { type: "string", enum: ["center", "left", "right"] }, ...Object.fromEntries([...FILL, PEN[0]]) }, ["a", "b"]),
        },
      },
      ["walls"],
    ),
  },
  {
    name: "set_wall_style",
    description:
      "Give walls built-in layers (studs, insulation, brick and so on), or none to remove them. The wall's thickness becomes the total of its layers: stud 115, insulated 182, double-cavity 425, brick-cavity 275 mm. none keeps the thickness. Give every wall in a single call.",
    inputSchema: obj({ walls: { type: "array", minItems: 1, maxItems: 100, items: obj({ ids, style: { type: "string", enum: [...WALL_STYLE_IDS, "none"] } }, ["ids", "style"]) } }, ["walls"]),
  },
  {
    name: "tag_rooms",
    description:
      `Label rooms with their name and net floor area, all in one call. The area is measured from the walls and follows them. New: name and at (a point inside the room, which must be closed by walls or lines), optional labelAt (centre of the label, default at), size (letter height in mm) and showArea (default true). Change one: id plus name, at (moves the label there) or showArea. Use this rather than text for room names. Returns the size between the walls too. One label per closed space: a warning tells you when two names share one, or a room has no door. ${UNITS}`,
    inputSchema: obj(
      {
        rooms: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            anyOf: [
              obj({ name: { type: "string", minLength: 1 }, at: point, labelAt: point, size, showArea: { type: "boolean" } }, ["name", "at"]),
              obj({ id, name: { type: "string", minLength: 1 }, at: point, showArea: { type: "boolean" } }, ["id"]),
            ],
          },
        },
      },
      ["rooms"],
    ),
  },
  {
    name: "set_sheet",
    description:
      "Set the paper size, orientation and title block used by every layout and PDF export. Lengths are paper mm. Changing the paper takes along layouts whose one viewport fills the sheet; other viewports stay as they are. titleBlock: only the fields you give change; give it a title, or the block shows the title of the panel layout, else \"Untitled\"; scale is the words shown, e.g. 1:50 (blank shows the layout's scale (its largest viewport's), or the active layer's in model space).",
    inputSchema: obj(
      {
        paper: { type: "string", enum: PAPERS },
        landscape: { type: "boolean" },
        titleBlock: obj({ title: { type: "string" }, drawnBy: { type: "string" }, date: { type: "string" }, scale: { type: "string" }, sheetNo: { type: "string" } }, []),
      },
      [],
    ),
  },
  {
    name: "add_layout",
    description:
      "Make a paper layout: a sheet with one viewport on the drawing, above the title block. scale is model mm per paper mm, e.g. 50 for 1:50: leave it out and the tool picks one that fills the sheet; one that leaves the whole drawing small or cuts it off is replaced. show: names of what the sheet is for, such as a panel layout: it is then shown whole, at the largest usual scale that fits. Or center: the model point, in model mm, shown in the middle (default: the middle of the drawing). The returned viewport is in paper mm. The title block shows the largest viewport's scale unless set_sheet gives titleBlock.scale.",
    inputSchema: obj({ name: { type: "string", minLength: 1, maxLength: 80 }, show: { type: "array", minItems: 1, items: { type: "string" }, description: "Names or ids." }, scale: positive, center: point }, []),
  },
  {
    name: "edit_viewports",
    description:
      "Add or change the viewports (windows on the drawing) of one layout, all in one call. x, y, w, h are paper mm from the sheet's lower left corner and must stay on the sheet; the title block takes the bottom 36 mm. center is model mm. New: x, y, w, h, center, scale. Change one: its id plus what changes. Locked viewports can't be changed.",
    inputSchema: obj(
      { layout: layoutRef, viewports: { type: "array", minItems: 1, maxItems: 20, items: { anyOf: [obj(VIEW, ["x", "y", "w", "h", "center", "scale"]), obj({ id: { type: "string", description: "Viewport id." }, ...VIEW }, ["id"])] } } },
      ["layout", "viewports"],
    ),
  },
  {
    name: "insert_symbols",
    description:
      "Place one or more symbols in a single call: door-single, door-double, door-sliding (patio, closet), door-pocket, door-bifold, door-garage, window, north, section, or a library symbol id. " +
      "Fixtures and furniture: tub (1520 x 760), toilet (400 x 610), vanity (1220 x 560), sink (760 x 560), stove (760 x 660), fridge (760 x 760), dishwasher (610 x 610), washer and dryer (690 x 760), water-heater (560), bed (1520 x 2020). Position is the middle, and the back is at the top; rotationDeg 90 turns the back to the left, -90 to the right, 180 down. Leave a fixture 10 to 50 mm from its wall. " +
      `Give a door or window the wallId of its wall (id or name): it then cuts an opening in that wall at 'position', which must be on that wall (the side of the wall it is on sets the swing: put it on the side of the room it opens into, not of the hall). Without wallId it is only drawn on top. To move a door or window or turn it round, give replace with the old position: the new one takes its place. A door that would hit a wall or another door is hinged on the other side or moved a little (movedTo). scale is a factor: 0.9 makes a 3 ft door 90%. Ones that don't fit are listed in failed; the others are placed, so send only the failed ones again. ${UNITS}`,
    inputSchema: obj(
      { symbols: { type: "array", minItems: 1, maxItems: 100, items: obj({ symbol: { type: "string" }, position: point, wallId: { type: "string" }, replace: point, rotationDeg: num, scale: positive }, ["symbol", "position"]) } },
      ["symbols"],
    ),
  },
  {
    name: "measure",
    description: "Length, area and perimeter of entities (mm, mm²), plus their combined bounding box. Use it to check your work.",
    inputSchema: obj({ ids }, ["ids"]),
  },
  {
    name: "set_document",
    description:
      "Settings for the whole drawing: display units, drafting standard for dimensions, and scale. Tool numbers stay in mm either way. " +
      "scale = model mm per paper mm, for every unlocked layer: 1 for parts drawn full size, 48 (1/4\" = 1'-0\") or 100 for buildings. Set it before drawing: text already drawn grows and shrinks with it, and it can't change under a panel layout or a table. " +
      "dimensions = how every dimension reads and looks, e.g. {\"decimals\": 0, \"unitLabel\": false} for 8000 instead of 8000.00 mm.",
    inputSchema: obj(
      { units: { type: "string", enum: UNIT_NAMES }, standard: { type: "string", enum: ["ANSI", "ISO", "DIN", "JIS", "BS308"] }, scale: { type: "number", exclusiveMinimum: 0, maximum: 10000 },
        dimensions: obj(
          {
            decimals: { type: "integer", minimum: 0, maximum: 8 },
            fraction: { type: "integer", enum: [1, 2, 4, 8, 16, 32, 64], description: "Feet and inches only: 16 = to the nearest 1/16 inch." },
            unitLabel: { type: "boolean" },
            textHeight: { type: "number", exclusiveMinimum: 0, maximum: 100, description: "Paper mm." },
            arrowSize: { type: "number", exclusiveMinimum: 0, maximum: 100, description: "Paper mm." },
            arrow: { type: "string", enum: ["filled", "open", "tick", "dot"] },
          },
          [],
        ),
      },
      [],
    ),
  },
  {
    name: "view_drawing",
    description: "Look at the drawing: returns a picture of everything (white background, with the drawing's bounding box in mm), or with layout, of that paper sheet and its viewports. Its warnings say in words what looks wrong: rooms without a door or reached only through a bathroom, doors that hit a wall, overlapping text, hidden or doubled objects, uneven spacing. Fix those that are not meant; no warnings means nothing was found. Use it to check the result before saving or exporting.",
    inputSchema: obj({ maxSize: { type: "integer", minimum: 256, maximum: 1600, description: "Longest side in pixels (default 1024)." }, layout: layoutRef }, []),
    image: true,
  },
  {
    name: "new_drawing",
    description:
      "Start a new, empty drawing. type sets the scale: part = full size (1:1), building = 1:48 for feet and inches, 1:100 for metric. " +
      "units: the display units, the same ones the user wrote (e.g. mm if they said mm; architectural = feet and inches such as 12'-6\", the usual choice for buildings in feet; feet and inches alone are for parts). If the current drawing has unsaved changes the user may be asked first.",
    inputSchema: obj({ type: { type: "string", enum: ["part", "building"] }, units: { type: "string", enum: UNIT_NAMES } }, ["type", "units"]),
  },
  {
    name: "open_drawing",
    description: "Open a .tcad drawing or import a .dxf from the agent folder (see list_files). If the current drawing has unsaved changes the user may be asked first.",
    inputSchema: obj({ path: relPath(".tcad") }, ["path"]),
    file: "read",
  },
  {
    name: "save_drawing",
    description: "Only when the user asked to save: save the drawing as a .tcad file in the agent folder. Overwriting an existing file may ask the user first.",
    inputSchema: obj({ path: relPath(".tcad") }, ["path"]),
    file: "write",
  },
  {
    name: "export",
    description:
      "Export to the agent folder: dxf (the whole drawing with its texts and dimensions, for other CAD programs; for a machine that cuts use export_cutting), svg, png, or pdf. pdf: paper (letter, legal, tabloid, ansiC, ansiD, ansiE, archA to archE, archE1, a4, a3, a2, a1, a0; default: the drawing's own sheet, and leave it out unless the user names a size), landscape, " +
      "and either fit (as large as the paper allows) or scale (model mm per paper mm, e.g. 1 = full size, 2 = half size). With neither it plots at the drawing's own scale when it fills its sheet, and fits otherwise. Without layout these show model space. layout (pdf, svg or png) exports that paper sheet instead; the sheet decides size and scale, so give no paper, landscape, fit or scale. Overwriting may ask the user first.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        format: { type: "string", enum: ["dxf", "svg", "png", "pdf"] },
        paper: { type: "string", enum: PAPERS },
        landscape: { type: "boolean" },
        fit: { type: "boolean" },
        scale: { type: "number", exclusiveMinimum: 0 },
        layout: layoutRef,
        whole: { type: "boolean", description: "dxf only: true writes the whole drawing although it has layers for a CNC machine." },
      },
      ["path", "format"],
    ),
    file: "write",
  },
  {
    name: "check_cutting",
    description:
      "Check whether shapes are ready for a CNC machine (router, laser, plasma, waterjet): finds open outlines, lines drawn twice or on top of each other, crossing outlines and dashed lines, and gives the overall size, parts and holes. Problems with fixed: true are taken care of by export_cutting; repair the others, then check again. ready does not mean that the shape is right: compare width, height, area (square units, without the holes) and sizes (every part, hole, slot and pocket over all) with the task, and read notes. An edge that slants, a round end that is only partly round and an empty layer for a groove stop the file: repair them, or say with meant that the task asks for it. Parts too close together have to move apart. Keep sizes the task gives; tell the user about a note that goes against them. Without ids or layers it checks everything visible.",
    inputSchema: obj(cutChoice, []),
  },
  {
    name: "relieve_corners",
    description:
      "Only when the user asks for dogbones, T-bones or room for the cutter in inside corners; never by yourself, because it changes the shape of the part. A round cutter leaves inside corners round, so a part with square corners doesn't go in; this bites them out a little further. Draw the parts with square corners first and call this last: it finds the inside corners and places every bite itself, so never draw dogbones yourself. ids: the slots, notches or parts that another part goes into. Tell the user what is in left and thin.",
    inputSchema: obj(
      {
        ids: { type: "array", minItems: 1, items: { type: "string" }, description: "Ids or names of the shapes with the corners." },
        cutter: { ...size, description: "Width of the cutter, from the user. Ask when it isn't given." },
        style: { type: "string", enum: ["dogbone", "tbone"], description: "dogbone (default): across the corner. tbone: into the longer side." },
        at: { type: "array", minItems: 1, items: point, description: "Only these corners. Leave it out for all inside corners." },
        remove: { type: "boolean", description: "Make the corners square again, also before using another cutter." },
      },
      ["ids"],
    ),
  },
  {
    name: "export_cutting",
    description:
      "Export a clean DXF for a CNC machine to the agent folder: only the shapes to cut, full size, as closed outlines and true circles on their own layers, without texts, dimensions or tables; work and depth of set_layer go into the layer names. Use this and not export when something will be cut. Returns the same check as check_cutting; ready: false means a shop would send the file back. For a panel layout use export_panel_cuts.",
    inputSchema: obj({ path: relPath(".dxf"), ...cutChoice }, ["path"]),
    file: "write",
  },
  {
    name: "export_cut_sheets",
    description:
      "Nest CNC parts from the drawing onto full sheets of material and export a ZIP containing one full-size DXF per sheet, a picture of all sheets, and instructions. Every part keeps its holes, pockets, and engravings. Fails when check_cutting isn't ready or a part fits on no sheet.",
    inputSchema: obj(
      {
        path: relPath(".zip"),
        ids: cutChoice.ids,
        layers: cutChoice.layers,
        units: cutChoice.units,
        gap: cutChoice.gap,
        cutter: cutChoice.cutter,
        width: { ...len, description: "Sheet width (default 48 in or 1220 mm)." },
        height: { ...len, description: "Sheet height (default 96 in or 2440 mm)." },
        space: { ...len, description: "Gap between parts, at least the cutter width." },
        margin: { ...len, description: "Margin left free along the sheet edge." },
        turn: { type: "string", enum: ["half", "any", "none"], description: "Allowed part rotation: half (default), any (quarter turns too), or none." },
        copies: { type: "integer", minimum: 1, description: "Number of copies of each part (default 1)." },
        plainNames: { type: "boolean", description: "Keep layer names without work and depth." },
        meant: cutChoice.meant,
      },
      ["path"],
    ),
    file: "write",
  },
  {
    name: "compare_versions",
    description:
      "Compare two versions of a PDF (or two .tcad/.dxf drawings) in the agent folder and return a summary of what changed. Optionally writes a marked PDF with changes highlighted in red/green and numbered clouds.",
    inputSchema: obj(
      {
        oldPath: { type: "string", description: "Relative path to the older PDF, .tcad, or .dxf file in the agent folder." },
        newPath: { type: "string", description: "Relative path to the newer PDF, .tcad, or .dxf file in the agent folder." },
        out: relPath(".pdf"),
        scale: { type: "number", exclusiveMinimum: 0, description: "Optional scale for PDF comparison." },
      },
      ["oldPath", "newPath"],
    ),
    file: "compare",
  },
  {
    name: "delete_file",
    description: "Only when the user asked for it: delete a drawing or export from the agent folder. It is moved to the .old folder there. This may ask the user first.",
    inputSchema: obj({ path: relPath(".tcad") }, ["path"]),
    destructive: true,
    file: "delete",
  },
  {
    name: "list_files",
    description: "List the drawings and exports in the agent folder (name, size, modified).",
    inputSchema: obj({}, []),
    file: "list",
  },
  {
    name: "send_instructions",
    description: `Only when the user wants their local agent to do the drawing: send it instructions instead of drawing yourself. The user checks them in TemariCad's Agent panel and starts the run. Look at the open drawing first if the task changes it. ${WRITING_RULES}`,
    inputSchema: obj({ task: { type: "string", minLength: 1, maxLength: 2000, description: "What to draw, in a sentence or two." }, instructions: { type: "string", minLength: 1, description: "The numbered steps, as plain text." } }, ["task", "instructions"]),
  },
];

/** Tools that change nothing. The only ones allowed while the local model writes instructions. */
export const READ_ONLY_TOOLS = new Set(["get_drawing_info", "list_entities", "measure", "view_drawing", "list_files", "list_revisions", "list_notes", "check_cutting", "check_holes", "read_cut_list", "check_pdf"]);
/** For an AI outside the app. The agent the panel starts draws itself, so its bridge leaves this out. */
export const SEND_INSTRUCTIONS = "send_instructions";

/** Undo labels of agent steps start with this. */
export const AGENT_LABEL = "Agent: ";
/** Default WebSocket port of the bridge. */
export const BRIDGE_PORT = 5190;

export type ToolGroup = "core" | "part" | "building" | "panels" | "solids" | "sheet" | "files";

/** Domain group for each tool, used by TEMARICAD_TOOL_GROUPS to keep local-model grammars small. */
export const TOOL_GROUPS: Record<string, ToolGroup> = {
  get_drawing_info: "core",
  list_entities: "core",
  add_shapes: "core",
  move_rotate_scale: "core",
  select: "core",
  delete_entities: "core",
  set_layer: "core",
  undo: "core",
  zoom_fit: "core",
  copy_entities: "core",
  arrange: "core",
  set_style: "core",
  add_dimensions: "core",
  add_table: "core",
  edit_table: "core",
  add_callouts: "core",
  measure: "core",
  set_document: "core",
  view_drawing: "core",
  new_drawing: "core",
  send_instructions: "core",

  offset: "part",
  fillet: "part",
  chamfer: "part",
  trim: "part",
  extend: "part",
  split: "part",
  boolean: "part",
  check_cutting: "part",
  export_cutting: "part",
  export_cut_sheets: "part",
  relieve_corners: "part",
  compare_versions: "sheet",

  add_rooms: "building",
  dimension_plan: "building",
  schedule_openings: "building",
  draw_window_types: "building",
  draw_interiors: "building",
  schedule_rooms: "building",
  draw_roof: "building",
  draw_elevations: "building",
  draw_section: "building",
  draw_wall_section: "building",
  draw_foundation: "building",
  draw_framing: "building",
  add_walls: "building",
  set_wall_style: "building",
  tag_rooms: "building",
  insert_symbols: "building",

  draw_panels: "panels",
  edit_panels: "panels",
  draw_panel_details: "panels",
  edit_panel_details: "panels",
  draw_panel_flats: "panels",
  draw_folded_panel: "panels",
  draw_panel_sections: "panels",
  draw_panel_fixings: "panels",
  read_panels: "panels",
  run_cut_list_job: "panels",
  run_hole_job: "panels",
  run_trim_job: "panels",
  carry_job: "panels",
  recut_panels: "panels",
  read_cut_list: "panels",
  correct_cut_list: "panels",
  place_cut_list: "panels",
  set_cut_extras: "panels",
  export_cut_list: "panels",
  check_pdf: "panels",
  copy_holes: "panels",
  dimension_holes: "panels",
  check_holes: "panels",
  export_panel_list: "panels",
  export_panel_cuts: "panels",
  edit_panel_sections: "panels",
  edit_panel_fixings: "panels",

  draw_solids: "solids",
  edit_solids: "solids",
  draw_wall_view: "solids",
  edit_wall_view: "solids",
  add_view_dimensions: "solids",

  set_sheet: "sheet",
  add_layout: "sheet",
  edit_viewports: "sheet",
  list_revisions: "sheet",
  add_revision: "sheet",
  edit_revision: "sheet",
  draw_revision: "sheet",
  mark_views: "sheet",
  add_sheet_text: "sheet",
  edit_sheet_text: "sheet",

  list_notes: "core",
  answer_note: "core",
  find_replace_text: "core",
  edit_underlay: "core",

  open_drawing: "files",
  save_drawing: "files",
  export: "files",
  delete_file: "files",
  list_files: "files",
};

/**
 * TEMARICAD_TOOL_GROUPS=job: only what a cut list or hole job from a PDF needs. All the other tools together fill most of
 * a small model's memory, and the job's answers then don't fit.
 */
export const JOB_TOOLS: ReadonlySet<string> = new Set([
  "run_cut_list_job", "run_hole_job", "run_trim_job", "carry_job", "recut_panels", "check_pdf",
  "read_panels", "read_cut_list", "correct_cut_list", "place_cut_list", "set_cut_extras", "export_cut_list",
  "copy_holes", "dimension_holes", "check_holes", "export_panel_list", "export_panel_cuts",
  "get_drawing_info", "list_entities", "view_drawing", "zoom_fit", "undo", "new_drawing",
  "open_drawing", "save_drawing", "export", "list_files", "delete_file",
]);

const VALID_GROUPS = new Set<ToolGroup>(["core", "part", "building", "panels", "solids", "sheet", "files"]);

/**
 * Filter tools by comma-separated domain groups (e.g. "part,sheet").
 * Unset or empty returns every tool unchanged; "job" alone returns JOB_TOOLS; otherwise "core" and "files" are always
 * kept. "job" next to other groups counts as "panels".
 */
export function filterToolsByGroups(tools: AgentToolDef[], raw?: string): AgentToolDef[] {
  if (!raw?.trim()) return tools;
  if (raw.trim().toLowerCase() === "job") return tools.filter((t) => JOB_TOOLS.has(t.name));
  const chosen = new Set<ToolGroup>(["core", "files"]);
  for (const part of raw.split(",")) {
    const name = part.trim().toLowerCase();
    const g = (name === "job" ? "panels" : name) as ToolGroup;
    if (VALID_GROUPS.has(g)) chosen.add(g);
  }
  return tools.filter((t) => chosen.has(TOOL_GROUPS[t.name] ?? "core"));
}
