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
}

const num = { type: "number" };
const point = { type: "object", properties: { x: num, y: num }, required: ["x", "y"], additionalProperties: false };
const ids = { type: "array", items: { type: "string" }, description: "Entity ids from list_entities or add_shapes." };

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
    description: "Make a layer active, creating it if no layer has that name. New shapes go on the active layer.",
    inputSchema: { type: "object", properties: { name: { type: "string", minLength: 1, maxLength: 80 } }, required: ["name"], additionalProperties: false },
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
];

/** Undo labels of agent steps start with this. */
export const AGENT_LABEL = "Agent: ";
/** Default WebSocket port of the bridge. */
export const BRIDGE_PORT = 5190;
