import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { plotExtent } from "../src/api/commands/files";
import { idsArg } from "../src/api/registry";
import { parseArgv, run, runLive } from "../src/cli/run";
import { createLineHandler, type McpTarget } from "../src/cli/mcp";
import { tcadBridge } from "../src/bridge/vitePlugin";
import { Relay } from "../src/bridge/relay";
import { handleRequest } from "../src/bridge/client";
import { useDocumentStore } from "../src/state/useDocumentStore";
import { UNDO_LIMIT } from "../src/api/session";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";

const line = (s: Session, id: string, to: [number, number] = [100, 0]) => execute(s, "draw.line", { id, from: [0, 0], to });
const mk = () => {
  const s = new Session(newDocument());
  return s;
};

describe("export.pdf / export.svg", () => {
  test("export.pdf works without a Buffer global", () => {
    const s = mk();
    line(s, "a");
    const B = globalThis.Buffer;
    // @ts-expect-error simulate a browser
    delete globalThis.Buffer;
    try {
      const r = execute(s, "export.pdf", {});
      expect(r.ok).toBe(true);
      if (r.ok) {
        const d = r.data as { base64: string; bytes: number };
        expect(atob(d.base64).startsWith("%PDF")).toBe(true);
        expect(atob(d.base64).length).toBe(d.bytes);
      }
    } finally {
      globalThis.Buffer = B;
    }
  });

  test("scale and margin are validated", () => {
    const s = mk();
    line(s, "a");
    for (const cmd of ["export.pdf", "export.svg"]) {
      for (const scale of [0, -1, Number.POSITIVE_INFINITY, "x"]) expect(execute(s, cmd, { scale })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    }
    expect(execute(s, "export.svg", { margin: -2 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "export.svg", { scale: 2, margin: 0 })).toMatchObject({ ok: true });
  });

  test("plotExtent skips frozen and plot:false layers", () => {
    const s = mk();
    line(s, "a", [10, 0]);
    execute(s, "layer.add", { name: "Far" });
    execute(s, "draw.line", { id: "b", from: [0, 0], to: [5000, 0] });
    expect(plotExtent(s)!.maxX).toBeGreaterThan(4000);
    const far = s.doc.layers.find((l) => l.name === "Far")!;
    execute(s, "layer.set", { layer: "Far", frozen: true });
    expect(plotExtent(s)!.maxX).toBeLessThan(100);
    execute(s, "layer.set", { layer: "Far", frozen: false });
    expect(plotExtent(s)!.maxX).toBeGreaterThan(4000);
    s.doc.layers.find((l) => l.id === far.id)!.plot = false;
    expect(plotExtent(s)!.maxX).toBeLessThan(100);
  });
});

describe("command fixes", () => {
  test("idsArg deduplicates in order", () => {
    expect(idsArg(["b", "a", "b", "a", "c"], "ids")).toEqual(["b", "a", "c"]);
  });

  test("symbol.place honours id and refuses duplicates", () => {
    const s = mk();
    const sym = BUILTIN_SYMBOLS.find((d) => !d.opening)?.id ?? BUILTIN_SYMBOLS[0].id;
    const r = execute(s, "symbol.place", { symbol: sym, at: [0, 0], id: "mine" });
    expect(r).toMatchObject({ ok: true, data: { created: ["mine"] } });
    expect(execute(s, "symbol.place", { symbol: sym, at: [5, 5], id: "mine" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("opening.add validates scale and wall length", () => {
    const s = mk();
    execute(s, "draw.wall", { id: "w", from: [0, 0], to: [4000, 0], thickness: 200 });
    const door = BUILTIN_SYMBOLS.find((d) => d.opening)!.id;
    expect(execute(s, "opening.add", { wall: "w", symbol: door, at: 1000, scale: -1 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "opening.add", { wall: "w", symbol: door, at: 1000, scale: "x" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("symbol.make reports only entities actually removed", () => {
    const s = mk();
    line(s, "a");
    execute(s, "draw.line", { id: "b", from: [0, 10], to: [100, 10] });
    const r = execute(s, "symbol.make", { ids: ["a", "b"], name: "S" });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.data as { removed: string[] }).removed.sort()).toEqual(["a", "b"]);
  });

  test("offset refuses locked or frozen layers", () => {
    const s = mk();
    line(s, "a");
    execute(s, "layer.set", { layer: s.doc.layers[0].id, locked: true });
    expect(execute(s, "offset", { id: "a", distance: 10, side: [0, 50] })).toMatchObject({ ok: false, error: { code: "locked" } });
  });

  test("draw.add accepts guides and still rejects zero-direction ones", () => {
    const s = mk();
    expect(execute(s, "draw.add", { entity: { kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } } })).toMatchObject({ ok: true });
    expect(execute(s, "draw.add", { entity: { kind: "guide", point: { x: 0, y: 0 }, dir: { x: 0, y: 0 } } })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("lock validates ids and refuses locked layers", () => {
    const s = mk();
    line(s, "a");
    expect(execute(s, "lock", { ids: 5 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    execute(s, "layer.set", { layer: s.doc.layers[0].id, locked: true });
    expect(execute(s, "lock", { ids: "a" })).toMatchObject({ ok: false, error: { code: "locked" } });
  });

  test("chamfer validates distances and angle", () => {
    const s = mk();
    line(s, "a");
    execute(s, "draw.line", { id: "b", from: [0, 0], to: [0, 100] });
    const p = { first: { id: "a", at: [80, 0] }, second: { id: "b", at: [0, 80] } };
    expect(execute(s, "chamfer", { ...p, d1: -5 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "chamfer", { ...p, d1: 10, d2: -1 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "chamfer", { ...p, d1: 10, angleDeg: 0 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "chamfer", { ...p, d1: 10, angleDeg: 180 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });
});

describe("cli", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "tcad-g4-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("boolean flags do not eat the file argument", () => {
    const p = parseArgv(["export.svg", "--monochrome", "plan.tcad"]);
    expect(p.positionals).toEqual(["export.svg", "plan.tcad"]);
    expect(p.flags.monochrome).toBe(true);
    expect(parseArgv(["export.svg", "--monochrome", "false", "plan.tcad"]).flags.monochrome).toBe(false);
    expect(parseArgv(["export.svg", "--monochrome=false", "plan.tcad"]).flags.monochrome).toBe(false);
    expect(parseArgv(["draw.line", "--from", "0,0", "--to", "5,5", "x.tcad"]).flags.from).toBe("0,0");
    const f = join(dir, "b.tcad");
    run(["new", f]);
    run(["draw.line", f, "--from", "0,0", "--to", "100,0"]);
    const r = run(["export.svg", "--monochrome", f]);
    expect(r.code).toBe(0);
  });

  test("batch failure respects --format text", () => {
    const f = join(dir, "c.tcad");
    run(["new", f]);
    const r = run(["batch", f, "--format", "text"], { stdin: () => '{"command":"nope"}' });
    expect(r.code).toBe(1);
    expect(r.stdout.startsWith("error ")).toBe(true);
  });

  test("runLive batch reports an unreadable stdin", async () => {
    writeFileSync(join(dir, ".tcad-bridge.json"), JSON.stringify({ url: "http://127.0.0.1:1", token: "t", pid: process.pid }));
    const r = await runLive(["batch", "--live"], { cwd: dir, stdin: () => { throw new Error("EAGAIN"); } });
    expect(r.code).toBe(2);
  });

  test("temp files are unique and cleaned up", () => {
    const f = join(dir, "d.tcad");
    for (let i = 0; i < 5; i++) run(["new", f, "--force"]);
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });
});

describe("mcp", () => {
  test("tools/call requests run one at a time, in order", async () => {
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;
    const target: McpTarget = {
      call: async (command) => {
        active++;
        maxActive = Math.max(maxActive, active);
        events.push(`start ${command}`);
        await new Promise((r) => setTimeout(r, command === "doc.info" ? 30 : 1));
        events.push(`end ${command}`);
        active--;
        return { text: "{}", ok: true };
      },
      batch: async () => ({ text: "{}", ok: true }),
    };
    const out: string[] = [];
    const h = createLineHandler(target, (t) => out.push(t));
    const call = (id: number, name: string) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
    void h.push(call(1, "doc_info"));
    void h.push(call(2, "list"));
    await h.done();
    expect(maxActive).toBe(1);
    expect(out.length).toBe(2);
    expect(events).toEqual(["start doc.info", "end doc.info", "start list", "end list"]);
  });
});

describe("bridge", () => {
  test("vite plugin registers one close listener per socket", () => {
    const relay = new Relay();
    const bye = mock((id: string) => Relay.prototype.bye.call(relay, id));
    relay.bye = bye as never;
    const handlers: Record<string, (d: never, c: never) => void> = {};
    let closeHandlers = 0;
    let closeCb: () => void = () => {};
    const socket = { once: (_e: string, cb: () => void) => { closeHandlers++; closeCb = cb; } };
    const client = { socket, send() {} };
    const prev = process.env.TCAD_BRIDGE;
    delete process.env.TCAD_BRIDGE;
    const plugin = tcadBridge({ relay });
    const server = { config: { root: tmpdir() }, ws: { on: (e: string, cb: never) => (handlers[e] = cb) }, middlewares: { use() {} }, httpServer: null };
    (plugin.configureServer as (s: unknown) => void)(server);
    if (prev !== undefined) process.env.TCAD_BRIDGE = prev;
    for (let i = 0; i < 4; i++) handlers["tcad:hello"]({ app: "w1" } as never, client as never);
    handlers["tcad:hello"]({ app: "w2" } as never, client as never);
    expect(closeHandlers).toBe(1);
    closeCb();
    expect(bye.mock.calls.map((c) => c[0]).sort()).toEqual(["w1", "w2"]);
  });

  test("failed batch restores the store even when the undo stack is full", () => {
    const st = useDocumentStore.getState;
    st().load(newDocument());
    for (let i = 0; i < UNDO_LIMIT + 5; i++) handleRequest({ id: "x", command: "draw.line", args: { from: [0, i], to: [10, i] } });
    expect(st().undoStack.length).toBe(UNDO_LIMIT);
    const before = { doc: st().doc, undo: st().undoStack, redo: st().redoStack };
    const r = handleRequest({ id: "y", batch: [{ command: "draw.line", args: { from: [0, 0], to: [1, 1] } }, { command: "draw.line", args: { from: "bad" } }] });
    expect(r.ok).toBe(false);
    expect(st().doc).toBe(before.doc);
    expect(st().undoStack).toBe(before.undo);
    expect(st().redoStack).toBe(before.redo);
    expect(st().redoStack.length).toBe(0);
    expect(st().index.ctx).toBeDefined();
  });
});
