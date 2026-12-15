// `tcad mcp`: every registry command as an MCP tool over stdio.
//   tcad mcp --file plan.tcad     edit a drawing file (each call loads and saves it)
//   tcad mcp --live               drive the open app window
// Newline-delimited JSON-RPC 2.0, written by hand: initialize, tools/list, tools/call.
import { describeCommands } from "../api/commands";
import type { Envelope } from "../api/registry";
import { createRequire } from "node:module";
import { run, runLive } from "./run";

const nodeRequire = createRequire(import.meta.url);

/** Rasterise an SVG with resvg, like the export.png command does (the app window has no PNG command). */
function rasterize(svg: string, width: number, background: string): { width: number; height: number; bytes: number; base64: string } {
  const { Resvg } = nodeRequire("@resvg/resvg-js") as typeof import("@resvg/resvg-js");
  const img = new Resvg(svg, { fitTo: { mode: "width", value: width }, ...(background === "none" ? {} : { background }) }).render();
  const png = img.asPng();
  return { width: img.width, height: img.height, bytes: png.length, base64: Buffer.from(png).toString("base64") };
}

export interface McpTarget {
  /** Run one command or a batch and return the envelope's JSON text and whether it succeeded. */
  call(command: string, args: Record<string, unknown>): Promise<{ text: string; ok: boolean }>;
  batch(steps: { command: string; args?: Record<string, unknown> }[]): Promise<{ text: string; ok: boolean }>;
}

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const toolName = (command: string) => command.replace(/\./g, "_");

export function fileTarget(file: string): McpTarget {
  const wrap = (r: { stdout: string; code: number }) => ({ text: r.stdout.trim(), ok: r.code === 0 });
  return {
    call: async (command, args) => wrap(run([command, file, "--args", JSON.stringify(args)])),
    batch: async (steps) => wrap(run(["batch", file], { stdin: () => steps.map((s) => JSON.stringify(s)).join("\n") })),
  };
}

export function liveTarget(opts: { cwd?: string; bridge?: string } = {}): McpTarget {
  const extra = opts.bridge ? ["--bridge", opts.bridge] : [];
  const wrap = (r: { stdout: string; code: number }) => ({ text: r.stdout.trim(), ok: r.code === 0 });
  return {
    call: async (command, args) => {
      const png = command === "export.png" || (command === "render" && args.as === "png");
      if (!png) return wrap(await runLive([command, "--live", "--args", JSON.stringify(args), ...extra], { cwd: opts.cwd }));
      // The window cannot make PNGs: fetch its SVG and rasterise it here.
      const { width, background, as: _as, ...svgArgs } = args;
      const r = wrap(await runLive(["export.svg", "--live", "--args", JSON.stringify(svgArgs), ...extra], { cwd: opts.cwd }));
      if (!r.ok) return r;
      try {
        const env = JSON.parse(r.text) as Envelope;
        if (!env.ok) return r;
        const w = width === undefined ? 1600 : Number(width);
        if (!Number.isInteger(w) || w < 16 || w > 8000) throw new Error('"width" must be an integer from 16 to 8000.');
        const img = rasterize((env.data as { content: string }).content, w, background === undefined ? "#ffffff" : String(background));
        return { ok: true, text: JSON.stringify({ ...env, command, data: { format: "png", ...img } }) };
      } catch (e) {
        return { ok: false, text: JSON.stringify({ ok: false, command, error: { code: "bad_args", message: `PNG output failed: ${(e as Error).message}` } }) };
      }
    },
    batch: async (steps) => wrap(await runLive(["batch", "--live", ...extra], { cwd: opts.cwd, stdin: () => steps.map((s) => JSON.stringify(s)).join("\n") })),
  };
}

export function tools() {
  const list = describeCommands().map((c) => ({
    name: toolName(c.name),
    description: `${c.summary}${c.mutates ? "" : " (read-only)"}`,
    inputSchema: c.args,
  }));
  list.push({
    name: "batch",
    description: "Run several commands all-or-nothing: if any step fails, nothing is changed.",
    inputSchema: {
      type: "object",
      properties: { steps: { type: "array", items: { type: "object", properties: { command: { type: "string", description: "Command name, e.g. draw.line" }, args: { type: "object" } }, required: ["command"] } } },
      required: ["steps"],
      additionalProperties: false,
    },
  } as never);
  return list;
}

/** `draw_line` means `draw.line`: map a tool name (or a dotted name) to its command name when one matches. */
export function normalizeCommand(n: string): string {
  const cmds = describeCommands();
  return cmds.find((c) => c.name === n)?.name ?? cmds.find((c) => toolName(c.name) === n)?.name ?? cmds.find((c) => c.name === `draw.${n}`)?.name ?? n;
}

type Json = Record<string, unknown>;
const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

/** Answer one JSON-RPC message; null for notifications. */
export async function handleMessage(msg: Json, target: McpTarget): Promise<Json | null> {
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return err(null, -32600, "Invalid Request");
  const { id, method } = msg as { id?: unknown; method?: string };
  if (id === undefined) return null; // notification (initialized, cancelled, ...)
  if (msg.params !== undefined && (typeof msg.params !== "object" || msg.params === null || Array.isArray(msg.params))) return err(id, -32602, '"params" must be an object.');
  const params = (msg.params ?? {}) as Json;
  switch (method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : SUPPORTED[0];
      return ok(id, {
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: "tcad", version: "0.1.0" },
        instructions: "Draw and edit TemariCad drawings. Lengths are millimetres unless written with units (12'-6\"). Angles are degrees. Every command returns a JSON envelope with ok, data, changed and error.",
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: tools() });
    case "tools/call": {
      const name = String(params.name ?? "");
      if (params.arguments !== undefined && (typeof params.arguments !== "object" || params.arguments === null || Array.isArray(params.arguments))) return err(id, -32602, '"arguments" must be an object.');
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      let r: { text: string; ok: boolean };
      if (name === "batch") {
        if (!Array.isArray(args.steps)) return err(id, -32602, '"steps" must be a list.');
        const steps: { command: string; args?: Record<string, unknown> }[] = [];
        for (const [i, st] of args.steps.entries()) {
          const o = st as { command?: unknown; args?: unknown } | null;
          if (typeof o !== "object" || o === null || Array.isArray(o) || typeof o.command !== "string") return err(id, -32602, `Step ${i + 1} must be an object with a "command" string.`);
          if (o.args !== undefined && (typeof o.args !== "object" || o.args === null || Array.isArray(o.args))) return err(id, -32602, `Step ${i + 1}: "args" must be an object.`);
          steps.push({ command: normalizeCommand(o.command), args: o.args as Record<string, unknown> | undefined });
        }
        r = await target.batch(steps);
      } else {
        const cmd = describeCommands().find((c) => toolName(c.name) === name);
        if (!cmd) return err(id, -32602, `Unknown tool "${name}".`);
        r = await target.call(cmd.name, args);
      }
      return ok(id, { content: [{ type: "text", text: r.text }], isError: !r.ok });
    }
    default:
      return err(id, -32601, `Method not found: ${method}`);
  }
}

/** Handle one JSON-RPC line at a time, in arrival order, so tool calls never interleave. */
export function createLineHandler(target: McpTarget, write: (text: string) => void) {
  let queue: Promise<void> = Promise.resolve();
  const handle = async (line: string) => {
    let msg: Json;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      write(JSON.stringify(err(null, -32700, "Parse error")) + "\n");
      return;
    }
    try {
      const out = await handleMessage(msg, target);
      if (out) write(JSON.stringify(out) + "\n");
    } catch (e) {
      write(JSON.stringify(err(null, -32603, `Internal error: ${(e as Error).message}`)) + "\n");
    }
  };
  return {
    push(line: string): Promise<void> {
      queue = queue.then(() => handle(line));
      return queue;
    },
    done: () => queue,
  };
}

/** Read newline-delimited JSON-RPC from stdin until it closes. */
export async function serveStdio(target: McpTarget) {
  let buf = "";
  const handler = createLineHandler(target, (t) => process.stdout.write(t));
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    buf += chunk as string;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) void handler.push(line);
    }
  }
  const rest = buf.trim();
  if (rest) void handler.push(rest);
  await handler.done();
}

export type { Envelope };
