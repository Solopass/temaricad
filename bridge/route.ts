// One tool call from the MCP side: file tools touch the agent folder here, the
// rest go to the app. Arguments starting with "_" are ours, never the model's.
import { AGENT_TOOLS } from "../src/agent/toolDefs";
import { type Hub, ToolCallError } from "./hub";
import { agentFileExists, listAgentFiles, readAgentFile, writeAgentFile } from "./files";

const DEFS = new Map(AGENT_TOOLS.map((t) => [t.name, t]));
const EXPORT_FORMATS = ["dxf", "svg", "png", "pdf"];

export interface RouteResult {
  text: string;
  image?: { data: string; mimeType: string };
}

const fromBase64 = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));

export async function routeCall(hub: Pick<Hub, "call">, root: string, name: string, rawArgs: unknown): Promise<RouteResult> {
  const def = DEFS.get(name);
  if (!def) throw new ToolCallError(`Unknown tool '${name}'`);
  const args: Record<string, unknown> = {};
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs))
    for (const [k, v] of Object.entries(rawArgs)) if (!k.startsWith("_")) args[k] = v;

  if (def.file === "list") return { text: JSON.stringify(listAgentFiles(root)) };
  if (def.file === "read") {
    const f = readAgentFile(root, args.path, ["tcad", "dxf"]);
    const r = await hub.call(name, { ...args, path: f.name, _file: { base64: Buffer.from(f.bytes).toString("base64") } });
    return { text: JSON.stringify(r) };
  }
  if (def.file === "write") {
    if (name === "export" && !EXPORT_FORMATS.includes(String(args.format))) throw new ToolCallError("'format' must be dxf, svg, png or pdf");
    const exts = name === "save_drawing" ? ["tcad"] : [String(args.format)];
    const exists = agentFileExists(root, args.path, exts);
    const r = (await hub.call(name, { ...args, _overwrite: exists })) as Record<string, unknown>;
    const file = r?.__file as { base64?: string } | undefined;
    if (!file?.base64) throw new ToolCallError("The app sent no file data");
    const full = writeAgentFile(root, args.path, fromBase64(file.base64), exts);
    const { __file: _drop, __saved: token, ...rest } = r;
    // The app marks the drawing saved only now that the file is really on disk.
    if (token) {
      try {
        await hub.call("_mark_saved", { token });
      } catch (e) {
        const note = `The file was written, but TemariCAD could not mark the drawing as saved (${(e as Error).message}); it still shows unsaved changes.`;
        return { text: JSON.stringify({ ...rest, file: full, note }) };
      }
    }
    return { text: JSON.stringify({ ...rest, file: full }) };
  }
  const r = (await hub.call(name, args)) as Record<string, unknown>;
  if (def.image && r?.__image) {
    const img = r.__image as { base64: string; mimeType?: string };
    const { __image: _drop, ...rest } = r;
    return { text: JSON.stringify(rest), image: { data: img.base64, mimeType: img.mimeType ?? "image/png" } };
  }
  return { text: JSON.stringify(r) };
}
