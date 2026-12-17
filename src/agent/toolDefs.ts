// Agent Bridge tool definitions: names, descriptions and JSON schemas.
// Pure data with no imports, so the MCP bridge server (bridge/) can load it
// without pulling in the stores. The app runs them in ./tools.ts.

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
  file?: "read" | "write" | "list";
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
  shape("line", [["a", point], ["b", point]]),
  shape("polyline", [["points", { type: "array", items: point, minItems: 2 }]], [["closed", { type: "boolean" }]]),
  shape("rect", [["center", point], ["width", mm("width")], ["height", mm("height")]], [["cornerRadius", mm("corner radius")], ["rotation", deg("rotation")]]),
  shape("circle", [["center", point], ["r", mm("radius")]]),
  shape("arc", [["center", point], ["r", mm("radius")], ["startDeg", deg("start angle")], ["endDeg", deg("end angle")]]),
  shape("ellipse", [["center", point], ["rx", mm("x radius")], ["ry", mm("y radius")]], [["rotation", deg("rotation")]]),
  shape("polygon", [["points", { type: "array", items: point, minItems: 3 }]]),
  shape(
    "text",
    [["text", { type: "string" }], ["position", point], ["size", mm("letter height")]],
    [["align", { type: "string", enum: ["left", "center", "right"] }], ["rotation", deg("rotation")]],
  ),
];

const UNITS = "All coordinates and lengths are millimetres; x grows right, y grows up; angles are degrees, counter-clockwise.";

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    name: "get_drawing_info",
    description: "Overview of the open TemariCAD drawing: layers (id, name, visible, locked, scale), active layer, default text height (mm), entity count by kind, bounding box (mm) and selected ids.",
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
      "polygon {points} (closed); text {text, position (baseline), size (letter height in mm), align? left|center|right, rotation?}.",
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
    description:
      "Make a layer active, creating it if no layer has that name, and optionally set its drawing scale. New shapes go on the active layer. " +
      "scale = model mm per paper mm: 1 for parts drawn full size, 2 for half size, 48 for 1/4\" = 1'-0\" buildings. Dimension text and arrows are " +
      "sized for paper, so on a 1:48 layer they come out 48 times bigger: for a small part, set scale 1 (or 2, 5) before adding dimensions.",
    inputSchema: obj({ name: { type: "string", minLength: 1, maxLength: 80 }, scale: { type: "number", exclusiveMinimum: 0, maximum: 10000 } }, ["name"]),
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
    description: "Change pen weight (paper mm, 0.13-2), colour (#rrggbb or empty for layer colour), line type and hatch fill of entities. Fill applies to closed shapes (rect, circle, ellipse, polygon, closed polyline, wall).",
    inputSchema: obj(
      {
        ids,
        penWeight: { type: "number", minimum: 0.13, maximum: 2 },
        color: { type: "string" },
        dash: { type: "string", enum: ["solid", "dashed", "dotted", "dashdot", "center", "hidden"] },
        fill: { type: "string", enum: ["none", "solid", "gray25", "gray50", "ansi31", "crosshatch", "steel", "brick", "concrete", "insulation", "wood", "earth", "sand"] },
      },
      ["ids"],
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
    description: "Combine two or more closed shapes into closed polylines: union, intersect, or subtract (the first minus all the others). The inputs are replaced.",
    inputSchema: obj({ op: { type: "string", enum: ["union", "subtract", "intersect"] }, ids }, ["op", "ids"]),
  },
  {
    name: "add_dimension",
    description:
      `Add a dimension. horizontal/vertical/aligned: p1, p2 (points to measure, e.g. corners) and offset (distance of the dimension line from p1-p2; + = above/right/left-of-direction). ` +
      `radius/diameter: id of a circle or arc (textAt optional). angular: id1, id2 (two lines) and at (a point inside the angle where the arc goes). Dimensions follow the objects they touch. ${UNITS}`,
    inputSchema: obj(
      {
        type: { type: "string", enum: ["horizontal", "vertical", "aligned", "radius", "diameter", "angular"] },
        p1: point,
        p2: point,
        offset: num,
        id,
        textAt: point,
        id1: id,
        id2: id,
        at: point,
      },
      ["type"],
    ),
  },
  {
    name: "add_wall",
    description: `Add a straight wall from a to b. Walls that meet join cleanly (L, T, X). thickness default: the app's wall setting. ${UNITS}`,
    inputSchema: obj({ a: point, b: point, thickness: { type: "number", exclusiveMinimum: 0 }, justify: { type: "string", enum: ["center", "left", "right"] } }, ["a", "b"]),
  },
  {
    name: "insert_symbol",
    description: `Place a symbol: door-single, door-double, window, north, section, or a library symbol id. A door or window with wallId becomes an opening in that wall at 'position' (the side of the wall it is on sets the swing). ${UNITS}`,
    inputSchema: obj({ symbol: { type: "string" }, position: point, rotationDeg: num, scale: { type: "number", exclusiveMinimum: 0 }, wallId: { type: "string" } }, ["symbol", "position"]),
  },
  {
    name: "measure",
    description: "Length, area and perimeter of entities (mm, mm²), plus their combined bounding box. Use it to check your work.",
    inputSchema: obj({ ids }, ["ids"]),
  },
  {
    name: "set_document",
    description: "Set the drawing's display units (architectural, engineering, inches, feet, mm, cm, m) and drafting standard for dimensions. Tool numbers stay in mm either way.",
    inputSchema: obj(
      { units: { type: "string", enum: ["architectural", "engineering", "inches", "feet", "mm", "cm", "m"] }, standard: { type: "string", enum: ["ANSI", "ISO", "DIN", "JIS", "BS308"] } },
      [],
    ),
  },
  {
    name: "view_drawing",
    description: "Look at the drawing: returns a picture of everything (white background, with the drawing's bounding box in mm). Use it after drawing to check the result.",
    inputSchema: obj({ maxSize: { type: "integer", minimum: 256, maximum: 1600, description: "Longest side in pixels (default 1024)." } }, []),
    image: true,
  },
  {
    name: "new_drawing",
    description: "Start a new, empty drawing. If the current one has unsaved changes the user is asked first.",
    inputSchema: obj({}, []),
  },
  {
    name: "open_drawing",
    description: "Open a .tcad drawing or import a .dxf from the agent folder (see list_files). If the current drawing has unsaved changes the user is asked first.",
    inputSchema: obj({ path: relPath(".tcad") }, ["path"]),
    file: "read",
  },
  {
    name: "save_drawing",
    description: "Save the drawing as a .tcad file in the agent folder. Overwriting an existing file asks the user first.",
    inputSchema: obj({ path: relPath(".tcad") }, ["path"]),
    file: "write",
  },
  {
    name: "export",
    description:
      "Export to the agent folder: dxf (for other CAD programs), svg, png, or pdf. pdf: paper (letter, legal, tabloid, ansiC, ansiD, a4, a3, a2, a1; default letter), landscape (default true), " +
      "and either fit (default true: fit one sheet) or scale (model mm per paper mm, e.g. 1 = full size, 2 = half size). Overwriting asks the user first.",
    inputSchema: obj(
      {
        path: relPath(".pdf"),
        format: { type: "string", enum: ["dxf", "svg", "png", "pdf"] },
        paper: { type: "string", enum: ["letter", "legal", "tabloid", "ansiC", "ansiD", "a4", "a3", "a2", "a1"] },
        landscape: { type: "boolean" },
        fit: { type: "boolean" },
        scale: { type: "number", exclusiveMinimum: 0 },
      },
      ["path", "format"],
    ),
    file: "write",
  },
  {
    name: "list_files",
    description: "List the drawings and exports in the agent folder (name, size, modified).",
    inputSchema: obj({}, []),
    file: "list",
  },
];

/** Undo labels of agent steps start with this. */
export const AGENT_LABEL = "Agent: ";
/** Default WebSocket port of the bridge. */
export const BRIDGE_PORT = 5190;
