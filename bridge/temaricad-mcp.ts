// TemariCAD Agent Bridge: an MCP server (stdio) whose tools act on the open
// TemariCAD window. Run:  bun bridge/temaricad-mcp.ts
// Then in TemariCAD turn on Window > Agent Bridge.
// Env: TEMARICAD_BRIDGE_PORT (default 5190), TEMARICAD_BRIDGE_ORIGINS (comma list, replaces the defaults),
// TEMARICAD_RUN (set by the desktop app for the agent it starts),
// TEMARICAD_AGENT_DIR (where file tools read and write; default TemariCAD in the Documents folder),
// TEMARICAD_TOOL_GROUPS (optional comma list: part, building, panels, solids, sheet; core and files always stay on).
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { AGENT_TOOLS, BRIDGE_PORT, READ_ONLY_TOOLS, SEND_INSTRUCTIONS, filterToolsByGroups } from "../src/agent/toolDefs";
import { DEFAULT_ORIGINS, ToolCallError, startHub } from "./hub";
import { agentDirs } from "./files";
import { routeCall } from "./route";

const port = Number(process.env.TEMARICAD_BRIDGE_PORT) || BRIDGE_PORT;
const origins = process.env.TEMARICAD_BRIDGE_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? DEFAULT_ORIGINS;

const hub = startHub({ port, origins, run: process.env.TEMARICAD_RUN, connectWaitMs: Number(process.env.TEMARICAD_CONNECT_WAIT_MS) || 8000 });
const dirs = agentDirs();
console.error(`[temaricad-bridge] waiting for TemariCAD on ws://127.0.0.1:${hub.port}/temaricad; agent folder ${dirs.dir}${dirs.old ? `, older files in ${dirs.old}` : ""}`);

const server = new Server(
  { name: "temaricad", version: "0.1.0" },
  {
    capabilities: { tools: {} },
    instructions:
      "Tools act on the drawing open in the user's TemariCAD window. Numbers are millimetres; sizes in feet or inches go in as text with the unit, such as \"30 ft\" or \"5/8 in\". y grows up, angles in degrees CCW. " +
      "Call get_drawing_info first, or new_drawing for a new one (type part or building, units as the user wrote them). Every layer shares the drawing's scale. " +
      "Use few, big calls: give many shapes, walls, symbols or dimensions at once, with colours and fills set as you draw. " +
      "Give things a name as you draw them and use the name instead of an id. Let the app do the arithmetic: arrange lines things up and spaces them evenly, copy_entities with mirrorX makes the other half of something symmetrical, path draws curved outlines, and draw_solids makes a 3D-looking view of furniture or parts from real sizes. " +
      "If a result has warnings, fix those that are not meant. Look with view_drawing before you save or export. " +
      "For a printed sheet: set_sheet first, then add_layout, then pass that layout to view_drawing and export. " +
      "Save or export only when the user asks for it. Files live in the agent folder (list_files). Deleting, overwriting and discarding unsaved work may ask the user; if one is refused, do what the message says.",
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: filterToolsByGroups(AGENT_TOOLS, process.env.TEMARICAD_TOOL_GROUPS).filter((t) => !process.env.TEMARICAD_RUN || t.name !== SEND_INSTRUCTIONS).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema as { type: "object"; [k: string]: unknown },
    annotations: { destructiveHint: !!t.destructive, readOnlyHint: READ_ONLY_TOOLS.has(t.name) },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    const r = await routeCall(hub, dirs, req.params.name, req.params.arguments ?? {});
    return { content: r.image ? [{ type: "text", text: r.text }, { type: "image", data: r.image.data, mimeType: r.image.mimeType }] : [{ type: "text", text: r.text }] };
  } catch (e) {
    const msg = e instanceof ToolCallError ? e.message : `Bridge error: ${(e as Error).message}`;
    return { content: [{ type: "text", text: msg }], isError: true };
  }
});

const shutdown = () => {
  hub.stop();
  process.exit(0);
};
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(new StdioServerTransport());
