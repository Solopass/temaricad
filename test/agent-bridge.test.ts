import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type Hub, startHub } from "../bridge/hub";
import { AGENT_TOOLS } from "../src/agent/toolDefs";

const ORIGIN = "http://127.0.0.1:5183";
let hub: Hub | null = null;
const socks: WebSocket[] = [];

afterEach(() => {
  for (const s of socks.splice(0)) s.close();
  hub?.stop();
  hub = null;
});

/** A fake app: answers every call with `answer(msg)`; resolves once open (or rejects if refused). */
function fakeApp(port: number, origin: string, answer?: (msg: any, ws: WebSocket) => void, seen: any[] = []): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    // Bun's WebSocket accepts headers, so the test can set the Origin a browser would.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/temaricad`, { headers: { Origin: origin } } as any);
    socks.push(ws);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error("refused"));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      seen.push(msg);
      answer?.(msg, ws);
    };
  });
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await Bun.sleep(10);
};

describe("bridge hub", () => {
  test("forwards a call to the app and returns its result", async () => {
    hub = startHub({ port: 0, log: () => {} });
    await fakeApp(hub.port, ORIGIN, (m, ws) => ws.send(JSON.stringify({ type: "result", id: m.id, ok: true, result: { echo: m.name, args: m.args } })));
    await until(() => hub!.connected());
    expect(await hub.call("get_drawing_info", { a: 1 })).toEqual({ echo: "get_drawing_info", args: { a: 1 } });
  });

  test("app errors come back as errors", async () => {
    hub = startHub({ port: 0, log: () => {} });
    await fakeApp(hub.port, ORIGIN, (m, ws) => ws.send(JSON.stringify({ type: "result", id: m.id, ok: false, error: "nope" })));
    await until(() => hub!.connected());
    await expect(hub.call("add_shapes", {})).rejects.toThrow("nope");
  });

  test("refuses a wrong Origin and a second app", async () => {
    hub = startHub({ port: 0, log: () => {} });
    await expect(fakeApp(hub.port, "https://evil.example")).rejects.toThrow("refused");
    await expect(fakeApp(hub.port, "https://solopass.github.io")).rejects.toThrow("refused");
    expect(hub.connected()).toBe(false);
    await fakeApp(hub.port, ORIGIN);
    await until(() => hub!.connected());
    await expect(fakeApp(hub.port, ORIGIN)).rejects.toThrow("refused");
    expect(hub.connected()).toBe(true);
  });

  test("a bridge started by the panel says which run it belongs to; others say nothing", async () => {
    hub = startHub({ port: 0, log: () => {}, run: "r1" });
    const seen: any[] = [];
    await fakeApp(hub.port, ORIGIN, undefined, seen);
    await until(() => seen.length > 0);
    expect(seen[0]).toEqual({ type: "run", token: "r1" });
  });

  test("no app connected gives a clear error", async () => {
    hub = startHub({ port: 0, log: () => {}, connectWaitMs: 200 });
    await expect(hub.call("zoom_fit", {})).rejects.toThrow(/turn on Window > Agent Bridge/);
  });

  test("a destructive call that times out sends cancel so the Allow box closes", async () => {
    hub = startHub({ port: 0, log: () => {}, confirmTimeoutMs: 50 });
    const seen: any[] = [];
    await fakeApp(hub.port, ORIGIN, undefined, seen);
    await until(() => hub!.connected());
    await expect(hub.call("delete_entities", { ids: ["x"] })).rejects.toThrow(/did not answer in time/);
    await until(() => seen.length >= 2);
    expect(seen.map((m) => m.type)).toEqual(["call", "cancel"]);
    expect(seen[1].id).toBe(seen[0].id);
  });

  test("after a page reload the calls are refused until the model looks at the drawing again", async () => {
    hub = startHub({ port: 0, log: () => {} });
    const ok = (m: any, ws: WebSocket) => ws.send(JSON.stringify({ type: "result", id: m.id, ok: true, result: m.name }));
    const first = await fakeApp(hub.port, ORIGIN, ok);
    await until(() => hub!.connected());
    expect(await hub.call("add_shapes", {})).toBe("add_shapes");
    first.close();
    await until(() => !hub!.connected());
    const seen: any[] = [];
    await fakeApp(hub.port, ORIGIN, ok, seen);
    await until(() => hub!.connected());
    await expect(hub.call("add_shapes", {})).rejects.toThrow(/may have changed. This call was not run/);
    await expect(hub.call("save_drawing", {})).rejects.toThrow(/was not run/); // the second call of the same turn
    expect(seen.length).toBe(0);
    await hub.call("get_drawing_info", {});
    expect(await hub.call("add_shapes", {})).toBe("add_shapes");
  });
});

describe("stepping aside for the app's own agent", () => {
  test("leaves the port, says why, and comes back once that agent's bridge is gone", async () => {
    hub = startHub({ port: 0, log: () => {}, connectWaitMs: 100 });
    const ws = await fakeApp(hub.port, ORIGIN);
    await until(() => hub!.connected());
    ws.send(JSON.stringify({ type: "yield" }));
    await until(() => !hub!.connected());
    await expect(hub.call("get_drawing_info", {})).rejects.toThrow("own agent is working");
    const own = startHub({ port: hub.port, log: () => {}, run: "r1" }); // the port is free at once
    const second = await fakeApp(hub.port, ORIGIN);
    second.send(JSON.stringify({ type: "yield" })); // the run's own bridge never leaves
    await Bun.sleep(700);
    expect(own.connected()).toBe(true);
    own.stop();
    await Bun.sleep(1200);
    await fakeApp(hub.port, ORIGIN, (m, w) => w.send(JSON.stringify({ type: "result", id: m.id, ok: true, result: 1 })));
    await until(() => hub!.connected());
    await expect(hub.call("add_shapes", {})).rejects.toThrow("may have changed");
    expect(await hub.call("get_drawing_info", {})).toBe(1);
  });

  test("comes back by itself when that agent never starts", async () => {
    hub = startHub({ port: 0, log: () => {}, yieldMs: 0 });
    (await fakeApp(hub.port, ORIGIN)).send(JSON.stringify({ type: "yield" }));
    await Bun.sleep(900);
    await fakeApp(hub.port, ORIGIN);
    await until(() => hub!.connected());
    expect(hub.connected()).toBe(true);
  });
});

describe("MCP server", () => {
  test("lists the tools over stdio and reports a missing app as a tool error", async () => {
    const port = 15190 + Math.floor(Math.random() * 500);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["bridge/temaricad-mcp.ts"],
      env: { ...process.env, TEMARICAD_BRIDGE_PORT: String(port), TEMARICAD_CONNECT_WAIT_MS: "200" } as Record<string, string>,
      stderr: "ignore",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(AGENT_TOOLS.map((t) => t.name));
      const r = await client.callTool({ name: "get_drawing_info", arguments: {} });
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r.content)).toContain("isn't connected");
    } finally {
      await client.close();
    }
  }, 20000);
});
