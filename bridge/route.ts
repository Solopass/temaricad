// One tool call from the MCP side: file tools touch the agent folder here, the
// rest go to the app. Arguments starting with "_" are ours, never the model's.
import { AGENT_TOOLS } from "../src/agent/toolDefs";
import { type Hub, ToolCallError } from "./hub";
import { runJobTool } from "./job";
import { agentFileExists, fileStamp, keepCopy, dirOf, listAllAgentFiles, type AgentDirs, readAgentFile, resolveInAgentDir, retireAgentFile, writeAgentFile } from "./files";

const DEFS = new Map(AGENT_TOOLS.map((t) => [t.name, t]));
const EXPORT_FORMATS = ["dxf", "svg", "png", "pdf"];

export interface RouteResult {
  text: string;
  image?: { data: string; mimeType: string };
}

const fromBase64 = (b64: string) => new Uint8Array(Buffer.from(b64, "base64"));

/** Unsaved work that a tool replaced without asking: a copy of it goes into the agent folder, not to the model. */
function kept({ __keep, ...rest }: Record<string, unknown>, root: string): RouteResult {
  const keep = __keep as { name: string; base64: string };
  return { text: JSON.stringify({ ...rest, copyKept: keepCopy(root, keep.name, fromBase64(keep.base64)) }) };
}

export async function routeCall(hub: Pick<Hub, "call">, where: string | AgentDirs, name: string, rawArgs: unknown): Promise<RouteResult> {
  const def = DEFS.get(name);
  if (!def) throw new ToolCallError(`Unknown tool '${name}'`);
  const args: Record<string, unknown> = {};
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs))
    for (const [k, v] of Object.entries(rawArgs)) if (!k.startsWith("_")) args[k] = v;

  const dirs = typeof where === "string" ? { dir: where } : where;
  if (def.file === "list") return { text: JSON.stringify(listAllAgentFiles(dirs)) };
  if (def.file === "job") return { text: JSON.stringify(await runJobTool(hub, dirs, name, args)) };
  if (def.file === "compare") {
    const oldRoot = args.oldPath !== undefined ? dirOf(dirs, args.oldPath) : dirs.dir;
    const newRoot = args.newPath !== undefined ? dirOf(dirs, args.newPath) : dirs.dir;
    const oldFile = readAgentFile(oldRoot, args.oldPath, ["pdf", "tcad", "dxf"]);
    const newFile = readAgentFile(newRoot, args.newPath, ["pdf", "tcad", "dxf"]);
    const oldIsPdf = /\.pdf$/i.test(oldFile.name);
    const newIsPdf = /\.pdf$/i.test(newFile.name);
    if (oldIsPdf !== newIsPdf) throw new ToolCallError("Compare either two PDFs or two drawings (.tcad or .dxf).");
    const outRoot = args.out !== undefined ? dirOf(dirs, args.out) : dirs.dir;
    if (args.out !== undefined) {
      const same = (q: string) => q.replace(/\\/g, "/").toLowerCase();
      const to = same(resolveInAgentDir(outRoot, args.out, ["pdf"]));
      const inputs = [resolveInAgentDir(oldRoot, args.oldPath, ["pdf", "tcad", "dxf"]), resolveInAgentDir(newRoot, args.newPath, ["pdf", "tcad", "dxf"])];
      if (inputs.some((q) => same(q) === to)) throw new ToolCallError("'out' is one of the files that are compared. Give the marked PDF a name of its own.");
    }
    const outExists = args.out !== undefined ? agentFileExists(outRoot, args.out, ["pdf"]) : false;
    const r = (await hub.call(name, {
      ...args,
      _oldFile: { name: oldFile.name, base64: Buffer.from(oldFile.bytes).toString("base64") },
      _newFile: { name: newFile.name, base64: Buffer.from(newFile.bytes).toString("base64") },
      _overwrite: outExists,
    })) as Record<string, unknown>;
    const file = r?.__file as { base64?: string } | undefined;
    if (args.out !== undefined && file?.base64) {
      if (outExists) retireAgentFile(outRoot, args.out, "copy", ["pdf"]);
      const full = writeAgentFile(outRoot, args.out, fromBase64(file.base64), ["pdf"]);
      const { __file: _, ...rest } = r;
      return { text: JSON.stringify({ ...rest, markedPdf: full }) };
    }
    const { __file: _, ...rest } = r;
    return { text: JSON.stringify(rest) };
  }
  const root = def.file && args.path !== undefined ? dirOf(dirs, args.path) : dirs.dir;
  // Without a path read_panels takes the PDF behind the drawing, which the app finds itself.
  if (def.file === "read" && !(name === "read_panels" && args.path === undefined)) {
    const f = readAgentFile(root, args.path, name === "read_panels" || name === "read_cut_list" || name === "check_pdf" ? ["pdf"] : ["tcad", "dxf"]);
    const r = await hub.call(name, { ...args, path: f.name, _full: resolveInAgentDir(root, args.path), _stamp: fileStamp(resolveInAgentDir(root, args.path)), _file: { base64: Buffer.from(f.bytes).toString("base64") } });
    if ((r as Record<string, unknown> | null)?.__keep) return kept(r as Record<string, unknown>, root);
    return { text: JSON.stringify(r) };
  }
  if (def.file === "delete") {
    if (!agentFileExists(root, args.path)) throw new ToolCallError(`No file '${args.path}' in the agent folder (use list_files)`);
    const full = resolveInAgentDir(root, args.path);
    const { __token: token, ...r } = (await hub.call(name, { ...args, _full: full, _stamp: fileStamp(full) })) as Record<string, unknown>;
    const movedTo = retireAgentFile(root, args.path, "move");
    await hub.call("_mark_done", { token }).catch(() => {}); // the file is gone either way
    return { text: JSON.stringify({ ...r, movedTo }) };
  }
  if (def.file === "write") {
    if (name === "export" && !EXPORT_FORMATS.includes(String(args.format))) throw new ToolCallError("'format' must be dxf, svg, png or pdf");
    const exts = name === "save_drawing" ? ["tcad"] : name === "export_panel_list" ? ["xlsx"] : name === "export_cut_list" ? ["xlsx", "pdf"] : name === "export_panel_cuts" || name === "export_cut_sheets" ? ["zip"] : name === "export_cutting" ? ["dxf"] : [String(args.format)];
    const exists = agentFileExists(root, args.path, exts);
    const target = resolveInAgentDir(root, args.path, exts);
    const r = (await hub.call(name, { ...args, _overwrite: exists, _full: target, _stamp: fileStamp(target) })) as Record<string, unknown>;
    const file = r?.__file as { base64?: string } | undefined;
    if (!file?.base64) throw new ToolCallError("The app sent no file data");
    // The version being replaced is kept: an overwrite can't be undone in the app.
    if (agentFileExists(root, args.path, exts)) retireAgentFile(root, args.path, "copy", exts);
    const full = writeAgentFile(root, args.path, fromBase64(file.base64), exts);
    const { __file: _drop, __token: token, ...rest } = r;
    // The app marks the drawing saved only now that the file is really on disk.
    if (token) {
      try {
        await hub.call("_mark_done", { token, stamp: fileStamp(full), name: String(args.path), full });
      } catch (e) {
        if (name !== "save_drawing") return { text: JSON.stringify({ ...rest, file: full }) };
        const note = `The file was written, but TemariCAD could not mark the drawing as saved (${(e as Error).message}); it still shows unsaved changes.`;
        return { text: JSON.stringify({ ...rest, file: full, note }) };
      }
    }
    return { text: JSON.stringify({ ...rest, file: full }) };
  }
  const r = (await hub.call(name, args)) as Record<string, unknown>;
  if (r?.__keep) return kept(r, root);
  if (def.image && r?.__image) {
    const img = r.__image as { base64: string; mimeType?: string };
    const { __image: _drop, ...rest } = r;
    return { text: JSON.stringify(rest), image: { data: img.base64, mimeType: img.mimeType ?? "image/png" } };
  }
  return { text: JSON.stringify(r) };
}
