import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Relay } from "../src/bridge/relay";
import { handleMessage, tools, type McpTarget } from "../src/cli/mcp";
import { runLive } from "../src/cli/run";
import { liveTarget, fileTarget } from "../src/cli/mcp";
import { run } from "../src/cli/run";

describe("relay", () => {
  test("no window, timeout, answer, and a window that leaves", async () => {
    let t = 0;
    const relay = new Relay({ timeoutMs: 30, staleMs: 1000, now: () => t });
    expect(await relay.exec({ command: "doc.info" })).toMatchObject({ ok: false, error: { code: "no_app" } });
    const sent: string[] = [];
    relay.hello("w1", (req) => sent.push(req.id));
    expect(await relay.exec({ command: "doc.info" })).toMatchObject({ ok: false, error: { code: "timeout" } });
    const p = relay.exec({ command: "doc.info" });
    relay.respond({ id: sent[1], envelope: { ok: true, command: "doc.info", data: 1, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 1 } } });
    expect(await p).toMatchObject({ ok: true, data: 1 });
    const q = new Relay({ timeoutMs: 5000 });
    q.hello("w", () => {});
    const waiting = q.exec({ command: "list" });
    q.bye("w");
    expect(await waiting).toMatchObject({ ok: false, error: { code: "no_app" } });
    t = 5000; // stale windows are forgotten
    expect(relay.count()).toBe(0);
  });

  test("the most recently seen window gets the command", async () => {
    let t = 0;
    const relay = new Relay({ timeoutMs: 20, now: () => t });
    const got: string[] = [];
    relay.hello("old", () => got.push("old"));
    t = 10;
    relay.hello("new", () => got.push("new"));
    void relay.exec({ command: "x" });
    expect(got).toEqual(["new"]);
  });
});

describe("mcp", () => {
  const calls: unknown[] = [];
  const target: McpTarget = {
    call: async (command, args) => (calls.push({ command, args }), { text: '{"ok":true}', ok: true }),
    batch: async (steps) => (calls.push({ steps }), { text: '{"ok":false}', ok: false }),
  };

  test("initialize echoes a supported protocol version; notifications get no answer", async () => {
    const r = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }, target);
    expect((r as any).result).toMatchObject({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "tcad" } });
    expect(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, target)).toBeNull();
  });

  test("tools/list has one valid tool per command plus batch", async () => {
    const list = tools();
    for (const t of list) expect(t.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(list.map((t) => t.name)).toEqual(expect.arrayContaining(["draw_line", "move", "layer_add", "export_svg", "batch"]));
    const r = (await handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, target)) as any;
    expect(r.result.tools.length).toBe(list.length);
  });

  test("tools/call maps names back, reports errors, and rejects unknown tools", async () => {
    let r = (await handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "draw_line", arguments: { from: [0, 0], to: [1, 1] } } }, target)) as any;
    expect(r.result).toMatchObject({ isError: false });
    expect(calls[0]).toEqual({ command: "draw.line", args: { from: [0, 0], to: [1, 1] } });
    r = (await handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "batch", arguments: { steps: [{ command: "doc.info" }] } } }, target)) as any;
    expect(r.result.isError).toBe(true);
    r = (await handleMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope", arguments: {} } }, target)) as any;
    expect(r.error.code).toBe(-32602);
    r = (await handleMessage({ jsonrpc: "2.0", id: 6, method: "bogus" }, target)) as any;
    expect(r.error.code).toBe(-32601);
  });

  test("file target edits a real file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tcad-mcp-"));
    try {
      const file = join(dir, "p.tcad");
      run(["new", file]);
      const t = fileTarget(file);
      expect(await t.call("draw.circle", { center: [0, 0], r: 3, id: "c" })).toMatchObject({ ok: true });
      expect((await t.call("list", {})).text).toContain('"total":1');
      expect(await t.call("draw.circle", { center: [0, 0], r: -3 })).toMatchObject({ ok: false });
      expect(await t.batch([{ command: "draw.circle", args: { center: [0, 0], r: 1, id: "d" } }, { command: "delete", args: { ids: "zzz" } }])).toMatchObject({ ok: false });
      expect((await t.call("list", {})).text).toContain('"total":1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- live: a real dev server and a real browser window

const CHROME = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((n) => Bun.which(n)).find(Boolean) ?? null;
const E2E = !process.env.TCAD_SKIP_E2E;

describe.skipIf(!E2E)("live mode against the dev server", () => {
  let dir: string;
  let server: { close(): Promise<void>; httpServer: any } | null = null;
  let chrome: ReturnType<typeof Bun.spawn> | null = null;
  let bridge = "";
  let info: { url: string; token: string };
  const live = (args: string[], stdin?: string) => runLive([...args, "--bridge", bridge], stdin === undefined ? {} : { stdin: () => stdin });
  const j = (r: { stdout: string }) => JSON.parse(r.stdout);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "tcad-live-"));
    const { createServer } = await import("vite");
    const root = join(import.meta.dir, "..");
    const s = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5291, strictPort: true, host: "127.0.0.1" }, logLevel: "silent" });
    await s.listen();
    server = s as never;
    bridge = join(root, ".tcad-bridge.json");
    info = JSON.parse(readFileSync(bridge, "utf8"));
    if (CHROME) {
      chrome = Bun.spawn([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", `--user-data-dir=${join(dir, "profile")}`, info.url], { stdout: "ignore", stderr: "ignore" });
      const deadline = Date.now() + 60000;
      for (;;) {
        const st = await fetch(`${info.url}/__tcad/status`, { headers: { authorization: `Bearer ${info.token}` } }).then((r) => r.json() as Promise<{ apps: number }>);
        if (st.apps > 0) break;
        if (Date.now() > deadline) throw new Error("the browser window never connected to the bridge");
        await Bun.sleep(300);
      }
    }
  }, 90000);

  afterAll(async () => {
    chrome?.kill();
    await server?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("the bridge refuses a missing token, a wrong token and a foreign Host header", async () => {
    const hit = (headers: Record<string, string>) => fetch(`${info.url}/__tcad/status`, { headers });
    expect((await hit({})).status).toBe(401);
    expect((await hit({ authorization: "Bearer nope" })).status).toBe(401);
    expect((await hit({ authorization: `Bearer ${info.token}`, host: "evil.example" })).status).toBe(403);
    expect((await hit({ authorization: `Bearer ${info.token}` })).status).toBe(200);
  });

  test("with no window connected the CLI says so", async () => {
    if (CHROME) return; // covered by the relay unit test when a window is open
    const r = await live(["doc.info", "--live"]);
    expect([r.code, j(r).error.code]).toEqual([3, "no_app"]);
  });

  test.skipIf(!CHROME)("commands change the drawing in the open window, one undo step each", async () => {
    let r = await live(["draw.circle", "--live", "--center", "0,0", "--r", "10", "--id", "c1"]);
    expect([r.code, j(r)]).toMatchObject([0, { ok: true, changed: { added: 1 } }]);
    r = await live(["list", "--live"]);
    expect(j(r).data.entities.map((e: { id: string }) => e.id)).toContain("c1"); // read back from the page's own state
    r = await live(["undo", "--live"]);
    expect(j(r)).toMatchObject({ ok: true, data: { undone: "Draw circle" } });
    r = await live(["list", "--live", "--kind", "circle"]);
    expect(j(r).data.total).toBe(0);
  }, 30000);

  test.skipIf(!CHROME)("a failing batch leaves the window's drawing as it was", async () => {
    const before = j(await live(["doc.info", "--live"])).data.entityCount;
    const steps = ['{"command":"draw.line","args":{"from":[0,0],"to":[5,5],"id":"x1"}}', '{"command":"move","args":{"ids":"nope","by":[1,1]}}'].join("\n");
    const r = await live(["batch", "--live"], steps);
    expect(r.code).toBe(1);
    expect(j(r)).toMatchObject({ ok: false, error: { code: "batch_failed" } });
    expect(j(await live(["doc.info", "--live"])).data.entityCount).toBe(before);
    const ok = await live(["batch", "--live"], steps.split("\n")[0]);
    expect(j(ok)).toMatchObject({ ok: true, changed: { added: 1 } });
    await live(["undo", "--live"]);
  }, 30000);

  test.skipIf(!CHROME)("MCP live target drives the same window", async () => {
    const t = liveTarget({ bridge });
    const r = await t.call("draw.rect", { from: [0, 0], to: [40, 20], id: "m1" });
    expect(r.ok).toBe(true);
    expect((await t.call("get", { id: "m1" })).text).toContain('"kind":"rect"');
    await t.call("undo", {});
  }, 30000);
});
