import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { startBridgeClient, handleRequest } from "../src/bridge/client";
import { Relay } from "../src/bridge/relay";
import { BRIDGE_FILE, tcadBridge } from "../src/bridge/vitePlugin";
import { findBridge, installedBridgePath } from "../src/cli/live";
import { handleMessage, liveTarget, type McpTarget } from "../src/cli/mcp";
import { parseArgv, run, runLive } from "../src/cli/run";
import { useDocumentStore } from "../src/state/useDocumentStore";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tcad-fix3-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const f = (n: string) => join(dir, n);
const json = (r: { stdout: string }) => JSON.parse(r.stdout);

describe("boolean reserved flags", () => {
  test("=true / =false parse; other values are rejected", () => {
    expect(parseArgv(["list", "x.tcad", "--live=true"]).reserved.live).toBe(true);
    expect(parseArgv(["list", "x.tcad", "--dry-run=false"]).reserved["dry-run"]).toBe(false);
    const p = parseArgv(["list", "x.tcad", "--force=maybe"]);
    expect(p.invalid).toEqual(["--force=maybe"]);
    const r = run(["new", f("bool.tcad"), "--force=yes"]);
    expect(r.code).toBe(2);
    expect(json(r).error.code).toBe("bad_args");
  });
  test("--force=true replaces; --dry-run=true does not write", () => {
    run(["new", f("force.tcad")]);
    expect(run(["new", f("force.tcad"), "--force=true"]).code).toBe(0);
    expect(run(["new", f("force.tcad"), "--force=false"]).code).toBe(3);
    const r = run(["draw.line", f("force.tcad"), "--from", "0,0", "--to", "5,0", "--dry-run=true"]);
    expect(json(r).doc.dryRun).toBe(true);
    expect(json(run(["list", f("force.tcad")])).data.entities ?? json(run(["list", f("force.tcad")])).data).toBeDefined();
  });
  test("--help outputs the help result, exit 0", () => {
    let r = run(["--help"]);
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ ok: true, command: "help" });
    r = run(["draw.line", "--help"]);
    expect(r.code).toBe(0);
    expect(json(r).data.name).toBe("draw.line");
    expect(run(["--help=true"]).code).toBe(0);
    expect(run(["nope", "--help"]).code).toBe(2);
  });
  test("value-taking flags before the command name are skipped when typing flags", () => {
    const p = parseArgv(["--format", "text", "layer.add", "x.tcad", "--name", "0"]);
    expect(p.reserved.format).toBe("text");
    expect(p.positionals[0]).toBe("layer.add");
    expect(p.flags.name).toBe("0");
  });
  test("--format text before command with a boolean-typed flag", () => {
    run(["new", f("pl.tcad")]);
    const r = run(["--format", "text", "draw.polyline", f("pl.tcad"), "--points", "[[0,0],[5,0],[5,5]]", "--closed", "true"]);
    expect(r.code).toBe(0);
    expect(r.stdout.startsWith("ok draw.polyline")).toBe(true);
  });
});

describe("saveAtomic cleanup", () => {
  test("a failed rename leaves no temp file", () => {
    run(["new", f("rn.tcad")]);
    const target = f("blocker");
    mkdirSync(target); // renaming a file onto a directory fails
    const r = run(["doc.set", f("rn.tcad"), "--units", "mm", "--save-as", target]);
    expect(r.code).toBe(3);
    expect(readdirSync(dir).filter((n) => n.endsWith(".tcad.tmp"))).toEqual([]);
  });
});

describe("live: findBridge and runLive", () => {
  const info = (pid: number) => JSON.stringify({ url: "http://127.0.0.1:1", token: "t", pid });
  test("a dead pid's stale file is skipped for the installed fallback", () => {
    const d = mkdtempSync(join(dir, "fb-"));
    writeFileSync(join(d, BRIDGE_FILE), info(2 ** 22 + 12345));
    const inst = join(d, "installed.json");
    writeFileSync(inst, JSON.stringify({ url: "http://127.0.0.1:2", token: "i", pid: process.pid }));
    expect(findBridge(d, undefined, inst).token).toBe("i");
    expect(() => findBridge(d, undefined, join(d, "none.json"))).toThrow(/stale/);
  });
  test("a live pid wins; an explicit file is never pid-checked", () => {
    const d = mkdtempSync(join(dir, "lv-"));
    writeFileSync(join(d, BRIDGE_FILE), info(process.pid));
    expect(findBridge(d, undefined, join(d, "none.json")).token).toBe("t");
    const dead = join(d, "dead.json");
    writeFileSync(dead, info(2 ** 22 + 12345));
    expect(findBridge(d, dead).token).toBe("t");
  });
  test("Windows falls back when LOCALAPPDATA is empty", () => {
    expect(installedBridgePath("win32", { LOCALAPPDATA: "" }, "C:\\Users\\a")).toContain("AppData");
    expect(installedBridgePath("win32", { LOCALAPPDATA: "D:\\L" }, "C:\\Users\\a")).toContain("D:\\L");
  });
  test("runLive rejects --dry-run and --save-as", async () => {
    for (const fl of [["--dry-run"], ["--save-as", "x.tcad"]]) {
      const r = await runLive(["doc.info", "--live", ...fl]);
      expect(r.code).toBe(2);
      expect(json(r).error.code).toBe("bad_args");
    }
    expect((await runLive(["--live", "--help"])).code).toBe(0);
  });
});

describe("bridge client", () => {
  test("HMR dispose removes listeners and stale handlers are inert", () => {
    const on: Record<string, ((d: never) => void)[]> = {};
    const sent: string[] = [];
    let disposer: () => void = () => {};
    (globalThis as any).window ??= { addEventListener() {}, removeEventListener() {} };
    const hot = {
      on: (e: string, cb: (d: never) => void) => (on[e] ??= []).push(cb),
      off: (e: string, cb: (d: never) => void) => (on[e] = (on[e] ?? []).filter((x) => x !== cb)),
      send: (e: string) => sent.push(e),
      dispose: (cb: () => void) => (disposer = cb),
    };
    startBridgeClient(hot as never);
    const stale = [...on["tcad:request"]];
    disposer();
    expect(on["tcad:request"]).toEqual([]);
    expect(on["vite:ws:connect"]).toEqual([]);
    sent.length = 0;
    stale[0]({ id: "1", command: "doc.info" } as never); // still callable, but does nothing
    expect(sent.filter((s) => s === "tcad:response")).toEqual([]);
  });

  test("a batch whose later step fails restores the document", () => {
    const before = useDocumentStore.getState().doc;
    const r = handleRequest({ id: "b", batch: [{ command: "draw.line", args: { from: [0, 0], to: [4, 4] } }, { command: "draw.line", args: { from: "bad" } }] });
    expect(r.ok).toBe(false);
    expect(useDocumentStore.getState().doc).toBe(before);
  });
  test("a batch that throws restores the document and rethrows", () => {
    const before = useDocumentStore.getState().doc;
    const bad = { get command(): string { throw new Error("boom"); } };
    expect(() => handleRequest({ id: "c", batch: [{ command: "draw.line", args: { from: [0, 0], to: [4, 4] } }, bad as never] })).toThrow("boom");
    expect(useDocumentStore.getState().doc).toBe(before);
  });
});

describe("vitePlugin 400s", () => {
  function setup() {
    let handler: (req: any, res: any) => Promise<void> = async () => {};
    const server = { config: { root: mkdtempSync(join(dir, "vp-")) }, ws: { on() {} }, middlewares: { use: (_p: string, h: typeof handler) => (handler = h) }, httpServer: { address: () => ({ port: 5173 }), listening: true, once() {} } };
    (tcadBridge({ relay: new Relay({ timeoutMs: 20 }) }).configureServer as (s: unknown) => void)(server);
    const token = JSON.parse(require("node:fs").readFileSync(join(server.config.root, BRIDGE_FILE), "utf8")).token as string;
    const post = async (body: string) => {
      const req: any = new EventEmitter();
      req.method = "POST";
      req.url = "/exec";
      req.headers = { host: "127.0.0.1:5173", authorization: `Bearer ${token}` };
      let out = { status: 0, body: "" };
      const res: any = { setHeader() {}, end: (b: string) => (out.body = b), set statusCode(v: number) { out.status = v; } };
      const p = handler(req, res);
      queueMicrotask(() => { req.emit("data", Buffer.from(body)); req.emit("end"); });
      await p;
      return out;
    };
    return { post };
  }
  test("malformed bodies answer 400", async () => {
    const { post } = setup();
    for (const b of ["not json", "[1]", "{}", '{"command":5}', '{"command":"x","args":[1]}', '{"batch":[{"command":1}]}', '{"batch":[5]}', '{"batch":[{"command":"a","args":3}]}'])
      expect((await post(b)).status).toBe(400);
    expect((await post('{"command":"doc.info"}')).status).toBe(200);
  });
});

describe("mcp", () => {
  const seen: unknown[] = [];
  const target: McpTarget = { call: async () => ({ text: "{}", ok: true }), batch: async (s) => (seen.push(s), { text: "{}", ok: true }) };
  const call = (args: unknown) => handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "batch", arguments: args } } as never, target) as Promise<any>;
  test("batch normalises underscore names and validates steps", async () => {
    await call({ steps: [{ command: "draw_line", args: { from: [0, 0], to: [1, 1] } }, { command: "line" }] });
    expect((seen[0] as any[]).map((s) => s.command)).toEqual(["draw.line", "draw.line"]);
    for (const steps of [[5], [null], [{}], [{ command: 3 }], [{ command: "x", args: [1] }], [[]]]) expect((await call({ steps })).error.code).toBe(-32602);
  });
  test("live export_png and render as png rasterise the bridge SVG locally", async () => {
    const calls: string[] = [];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="red"/></svg>';
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const b = (await req.json()) as { command: string; args: any };
        calls.push(`${b.command}:${Object.keys(b.args).sort().join(",")}`);
        return Response.json({ ok: true, command: b.command, data: { format: "svg", content: svg }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 1 } });
      },
    });
    try {
      const bf = join(dir, "png-bridge.json");
      writeFileSync(bf, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));
      const t = liveTarget({ bridge: bf });
      for (const [cmd, args] of [["export.png", { width: 64 }], ["render", { as: "png", width: 64 }]] as const) {
        const r = await t.call(cmd, { ...args });
        expect(r.ok).toBe(true);
        const env = JSON.parse(r.text);
        expect(env.data.format).toBe("png");
        expect(env.data.width).toBe(64);
        expect(Buffer.from(env.data.base64, "base64").subarray(1, 4).toString()).toBe("PNG");
      }
      expect(calls).toEqual(["export.svg:background", "export.svg:background"]);
      expect((await t.call("export.png", { width: 5 })).ok).toBe(false);
    } finally {
      server.stop(true);
    }
  });
  test("stdin: the last line without a newline is still answered before exit", () => {
    run(["new", f("mcp.tcad")]);
    const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\n" + JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" });
    const r = spawnSync("bun", [join(import.meta.dir, "../src/cli/main.ts"), "mcp", "--file", f("mcp.tcad")], { input, encoding: "utf8" });
    expect(r.stdout.trim().split("\n").map((l) => JSON.parse(l).id)).toEqual([1, 2]);
    expect(existsSync(f("mcp.tcad"))).toBe(true);
  });
});
