// TemariCAD Agent Bridge: an MCP server (stdio) whose tools act on the open
// TemariCAD window. Run:  bun bridge/temaricad-mcp.ts
// Then in TemariCAD turn on Window > Agent Bridge.
// Env: TEMARICAD_BRIDGE_PORT (default 5190), TEMARICAD_BRIDGE_ORIGINS (comma list, replaces the defaults).
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { AGENT_TOOLS, BRIDGE_PORT } from "../src/agent/toolDefs";
import { DEFAULT_ORIGINS, ToolCallError, startHub } from "./hub";

const port = Number(process.env.TEMARICAD_BRIDGE_PORT) || BRIDGE_PORT;
const origins = process.env.TEMARICAD_BRIDGE_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? DEFAULT_ORIGINS;

const hub = startHub({ port, origins, connectWaitMs: Number(process.env.TEMARICAD_CONNECT_WAIT_MS) || 8000 });
console.error(`[temaricad-bridge] waiting for TemariCAD on ws://127.0.0.1:${hub.port}/temaricad`);

const server = new Server(
  { name: "temaricad", version: "0.1.0" },
  {
    capabilities: { tools: {} },
    instructions:
      "Tools act on the drawing open in the user's TemariCAD window. All lengths are millimetres, y grows up, angles in degrees CCW. " +
      "Call get_drawing_info first. Batch shapes into one add_shapes call. Deleting asks the user.",
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: AGENT_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema as { type: "object"; [k: string]: unknown },
    annotations: { destructiveHint: !!t.destructive, readOnlyHint: ["get_drawing_info", "list_entities"].includes(t.name) },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    const result = await hub.call(req.params.name, req.params.arguments ?? {});
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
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
