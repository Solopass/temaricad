// Agent Bridge tool definitions: names, descriptions and JSON schemas.
// Pure data that imports only text, so the MCP bridge server (bridge/) can load it
// without pulling in the stores. The app runs them in ./tools.ts.
import { WRITING_RULES } from "./instructions";

export interface AgentToolDef {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  inputSchema: Record<string, unknown>;
  /** Changes or removes existing work: the app asks the user first. */
  destructive?: boolean;
  /**
   * File tools: the bridge reads ("read") or writes ("write") `args.path` inside the agent
   * folder; the app only parses or produces the bytes. "list" runs in the bridge alone.
   */
  file?: "delete" | "read" | "write" | "list";
  /** Returns a picture (`__image`, base64 PNG) the bridge passes on as MCP image content. */
  image?: boolean;
}

const num = { type: "number" };
const point = { type: "object", properties: { x: num, y: num }, required: ["x", "y"], additionalProperties: false };
const ids = { type: "array", items: { type: "string" }, description: "Entity ids from list_entities or add_shapes." };
const id = { type: "string", description: "Entity id." };
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });
const trimMode = { type: "string", enum: ["both", "first", "none"], description: "Which objects get trimmed to the new corner (default both)." };
const relPath = (ext: string) => ({ type: "string", description: `File name or sub-path inside the agent folder, e.g. "plate${ext}".` });

export const DASHES = ["solid", "dashed", "dotted", "dashdot", "center", "hidden"];
export const FILLS = ["none", "solid", "gray25", "gray50", "ansi31", "crosshatch", "steel", "brick", "concrete", "insulation", "wood", "earth", "sand"];
export const UNIT_NAMES = ["architectural", "engineering", "inches", "feet", "mm", "cm", "m"];
/** Built-in wall styles (src/kernel/wallStyles.ts; a test keeps the two in step). */
export const WALL_STYLE_IDS = ["stud", "insulated", "double-cavity", "brick-cavity"];
const positive = { type: "number", exclusiveMinimum: 0 };
const PEN: [string, unknown][] = [["color", { type: "string", description: "#rrggbb" }], ["penWeight", { type: "number", minimum: 0.13, maximum: 2 }], ["dash", { type: "string", enum: DASHES }]];
// Models write fill, then its colour. A field can only follow ones listed before it (see add_shapes), so fill goes first.
const FILL: [string, unknown][] = [["fill", { type: "string", enum: FILLS }]];

const PAPERS = ["letter", "legal", "tabloid", "ansiC", "ansiD", "a4", "a3", "a2", "a1"];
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

/** A shape item for add_shapes: `kind` first, then required fields, then optional ones. */
function shape(kind: string, required: [string, unknown][], optional: [string, unknown][] = []) {
  return {
    type: "object",
    properties: { kind: { const: kind }, ...Object.fromEntries([...required, ...optional]) },
    required: ["kind", ...required.map(([k]) => k)],
    additionalProperties: false,
  };
}
const mm = (d: string) => ({ type: "number", description: `${d} (mm)` });
const deg = (d: string) => ({ type: "number", description: `${d} (degrees, CCW)` });
const SHAPE_SCHEMAS = [
  shape("line", [["a", point], ["b", point]], PEN),
  shape("polyline", [["points", { type: "array", items: point, minItems: 2 }]], [["closed", { type: "boolean" }], ...FILL, ...PEN]),
  shape("rect", [["center", point], ["width", mm("width")], ["height", mm("height")]], [["cornerRadius", mm("corner radius")], ["rotation", deg("rotation")], ...FILL, ...PEN]),
  shape("circle", [["center", point], ["r", mm("radius")]], [...FILL, ...PEN]),
  shape("arc", [["center", point], ["r", mm("radius")], ["startDeg", deg("start angle")], ["endDeg", deg("end angle")]], PEN),
  shape("ellipse", [["center", point], ["rx", mm("x radius")], ["ry", mm("y radius")]], [["rotation", deg("rotation")], ...FILL, ...PEN]),
  shape("polygon", [["points", { type: "array", items: point, minItems: 3 }]], [...FILL, ...PEN]),
  shape(
    "text",
    [["text", { type: "string" }], ["position", point], ["size", mm("letter height")]],
    [["align", { type: "string", enum: ["left", "center", "right"] }], ["rotation", deg("rotation")], PEN[0]],
  ),
];

const UNITS = "All coordinates and lengths are millimetres; x grows right, y grows up; angles are degrees, counter-clockwise.";

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    name: "get_drawing_info",
    description: "Overview of the open TemariCAD drawing: layers (id, name, visible, locked, scale), active layer, default text height (mm), entity count by kind, bounding box (mm), selected ids, the paper sheet, title block and paper layouts with their viewports.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_entities",
    description: `List entities with id, kind, layer and key geometry. ${UNITS}`,
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", description: "Only this kind, e.g. line, circle, rect, text." },
        layer: { type: "string", description: "Only this layer (name or id)." },
        bbox: {
          type: "object",
          description: "Only entities touching this box.",
          properties: { minX: num, minY: num, maxX: num, maxY: num },
          required: ["minX", "minY", "maxX", "maxY"],
          additionalProperties: false,
        },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Default 50." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "add_shapes",
    description:
      `Add one or more shapes in a single undo step; returns their new ids. ${UNITS} ` +
      "Shapes: line {a,b}; polyline {points, closed?}; rect {center, width, height, rotation?, cornerRadius?}; " +
      "circle {center, r}; arc {center, r, startDeg, endDeg} (CCW from start to end); ellipse {center, rx, ry, rotation?}; " +
      "polygon {points} (closed); text {text, position (baseline), size (letter height in mm), align? left|center|right, rotation?}. " +
      "Any shape also takes color (#rrggbb), and all but text take penWeight (paper mm) and dash; closed shapes take fill (in their color). Set them here rather than with set_style afterwards. Later shapes cover earlier ones: add filled areas before the text on them.",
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
        layer: { type: "string", description: "Layer name or id; default the active layer." },
      },
      required: ["shapes"],
      additionalProperties: false,
    },
  },
  {
    name: "move_rotate_scale",
    description: `Transform entities in one undo step: scale, then rotate, then move, all about 'about' (default the entities' bounding-box centre). Dimensions attached to them follow. ${UNITS}`,
    inputSchema: {
      type: "object",
      properties: { ids, dx: num, dy: num, angleDeg: num, scale: { type: "number", exclusiveMinimum: 0 }, about: point },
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
    description: "Make a layer active, creating it if no layer has that name. New shapes go on the active layer. A new layer gets the drawing's scale.",
    inputSchema: obj({ name: { type: "string", minLength: 1, maxLength: 80 } }, ["name"]),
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
    description: `Copy entities (scale, then rotate, then move, about 'about', default their centre). count > 1 repeats the same step for an array: dx 20 + count 5 = a row of 5 copies; angleDeg 60 + count 5 + about = a circular pattern. Returns the new ids. ${UNITS}`,
    inputSchema: obj({ ids, dx: num, dy: num, angleDeg: num, scale: { type: "number", exclusiveMinimum: 0 }, about: point, count: { type: "integer", minimum: 1, maximum: 200 } }, ["ids"]),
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
    inputSchema: obj({ id, distance: { type: "number", exclusiveMinimum: 0 }, side: point }, ["id", "distance", "side"]),
  },
  {
    name: "fillet",
    description: `Round the corner between two objects (lines, arcs, polyline segments) with an arc of 'radius'. pick1/pick2 = a point on each object on the part to KEEP (near the corner). ${UNITS}`,
    inputSchema: obj({ id1: id, pick1: point, id2: id, pick2: point, radius: { type: "number", exclusiveMinimum: 0 }, trim: trimMode }, ["id1", "pick1", "id2", "pick2", "radius"]),
  },
  {
    name: "chamfer",
    description: `Bevel the corner between two lines: d1 along the first, d2 along the second (or angleDeg instead of d2). pick1/pick2 = a point on each line on the part to KEEP. ${UNITS}`,
    inputSchema: obj({ id1: id, pick1: point, id2: id, pick2: point, d1: { type: "number", exclusiveMinimum: 0 }, d2: { type: "number", exclusiveMinimum: 0 }, angleDeg: num, trim: trimMode }, ["id1", "pick1", "id2", "pick2", "d1"]),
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
              obj({ type: { type: "string", enum: ["horizontal", "vertical", "aligned"] }, p1: point, p2: point, offset: num }, ["type", "p1", "p2"]),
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
    name: "add_rooms",
    description:
      "Build one or more rectangular rooms from their inside size: the app places the walls around them. Use this instead of add_walls for rooms. " +
      "x, y is the inside lower left corner; width (along x) and height (along y) are the clear space between the walls, so give the size the user asked for as it is. " +
      "The space you leave between two rooms becomes the wall between them: for a 100 mm wall, a room 4000 wide at x 0 has its neighbour at x 4100. " +
      "thickness (default: the app's wall setting) and style (stud 115, insulated 182, double-cavity 425, brick-cavity 275 mm; it sets the thickness) are for the outside walls. " +
      "name is written in the room with its area, so don't tag it again; empty for none. Returns the wall ids on each side of every room, for insert_symbols. Give all rooms in one call, then a door for every room. All in mm.",
    inputSchema: obj(
      {
        rooms: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: obj({ name: { type: "string" }, x: mm("inside left edge"), y: mm("inside bottom edge"), width: { ...positive, description: "Inside width (mm)." }, height: { ...positive, description: "Inside height on the plan (mm)." } }, ["name", "x", "y", "width", "height"]),
        },
        thickness: positive,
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
          items: obj({ a: point, b: point, thickness: positive, justify: { type: "string", enum: ["center", "left", "right"] }, ...Object.fromEntries([...FILL, PEN[0]]) }, ["a", "b"]),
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
      `Label rooms with their name and net floor area, all in one call. The area is measured from the walls and follows them. New: name and at (a point inside the room, which must be closed by walls or lines), optional labelAt (centre of the label, default at), size (letter height in mm) and showArea (default true). Change one: id plus name, at or showArea. Use this rather than text for room names. Returns the size between the walls too. One label per closed space: a warning tells you when two names share one, or a room has no door. ${UNITS}`,
    inputSchema: obj(
      {
        rooms: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            anyOf: [
              obj({ name: { type: "string", minLength: 1 }, at: point, labelAt: point, size: positive, showArea: { type: "boolean" } }, ["name", "at"]),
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
      "Set the paper size, orientation and title block used by every layout and PDF export. Lengths are paper mm. Set the sheet before adding layouts: changing the paper does not resize viewports. titleBlock: only the fields you give change; scale is the words shown, e.g. 1:50 (blank shows the layout's scale (its largest viewport's), or the active layer's in model space).",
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
      "Make a paper layout: a sheet with one viewport on the drawing, above the title block. scale is model mm per paper mm, e.g. 50 for 1:50 (default: the active layer's). center is the model point, in model mm, shown in the middle (default: the middle of the drawing). The returned viewport is in paper mm. The title block shows the largest viewport's scale unless set_sheet gives titleBlock.scale.",
    inputSchema: obj({ name: { type: "string", minLength: 1, maxLength: 80 }, scale: positive, center: point }, []),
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
      "Place one or more symbols in a single call: door-single, door-double, window, north, section, or a library symbol id. " +
      `Give a door or window the wallId of its wall: it then cuts an opening in that wall at 'position', which must be on that wall (the side of the wall it is on sets the swing). Without wallId it is only drawn on top. Ones that don't fit are listed in failed; the others are placed, so send only the failed ones again. ${UNITS}`,
    inputSchema: obj(
      { symbols: { type: "array", minItems: 1, maxItems: 100, items: obj({ symbol: { type: "string" }, position: point, wallId: { type: "string" }, rotationDeg: num, scale: positive }, ["symbol", "position"]) } },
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
      "scale = model mm per paper mm, for every unlocked layer: 1 for parts drawn full size, 48 (1/4\" = 1'-0\") or 100 for buildings. Dimension text, arrows and text already drawn grow and shrink with it. " +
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
    description: "Look at the drawing: returns a picture of everything (white background, with the drawing's bounding box in mm), or with layout, of that paper sheet and its viewports. Use it to check the result before saving or exporting.",
    inputSchema: obj({ maxSize: { type: "integer", minimum: 256, maximum: 1600, description: "Longest side in pixels (default 1024)." }, layout: layoutRef }, []),
    image: true,
  },
  {
    name: "new_drawing",
    description:
      "Start a new, empty drawing. type sets the scale: part = full size (1:1), building = 1:48 for feet and inches, 1:100 for metric. " +
      "units: the display units, the same ones the user wrote (e.g. mm if they said mm; architectural = feet and inches). If the current drawing has unsaved changes the user may be asked first.",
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
      "Export to the agent folder: dxf (for other CAD programs), svg, png, or pdf. pdf: paper (letter, legal, tabloid, ansiC, ansiD, a4, a3, a2, a1; default letter), landscape (default true), " +
      "and either fit (default true: fit one sheet) or scale (model mm per paper mm, e.g. 1 = full size, 2 = half size). Without layout these show model space. layout (pdf, svg or png) exports that paper sheet instead; the sheet decides size and scale, so give no paper, landscape, fit or scale. Overwriting may ask the user first.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        format: { type: "string", enum: ["dxf", "svg", "png", "pdf"] },
        paper: { type: "string", enum: PAPERS },
        landscape: { type: "boolean" },
        fit: { type: "boolean" },
        scale: { type: "number", exclusiveMinimum: 0 },
        layout: layoutRef,
      },
      ["path", "format"],
    ),
    file: "write",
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
export const READ_ONLY_TOOLS = new Set(["get_drawing_info", "list_entities", "measure", "view_drawing", "list_files"]);
/** For an AI outside the app. The agent the panel starts draws itself, so its bridge leaves this out. */
export const SEND_INSTRUCTIONS = "send_instructions";

/** Undo labels of agent steps start with this. */
export const AGENT_LABEL = "Agent: ";
/** Default WebSocket port of the bridge. */
export const BRIDGE_PORT = 5190;
