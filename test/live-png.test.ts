// `tcad render --as png --live` and `tcad export.png --live` work from the CLI, not just MCP.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLive } from "../src/cli/run";

const dir = mkdtempSync(join(tmpdir(), "tcad-livepng-"));
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="red"/></svg>';
const calls: string[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const b = (await req.json()) as { command: string; args: Record<string, unknown> };
    calls.push(`${b.command}:${Object.keys(b.args).sort().join(",")}`);
    return Response.json({ ok: true, command: b.command, data: { format: "svg", content: svg }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 1 } });
  },
});
afterAll(() => server.stop(true));
const bridge = join(dir, "b.json");
writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));

describe("runLive PNG", () => {
  test("render --as png rasterises the window's SVG and --out writes the file", async () => {
    const out = join(dir, "r.png");
    const r = await runLive(["render", "--live", "--as", "png", "--width", "80", "--out", out, "--bridge", bridge]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).data).toMatchObject({ format: "png", width: 80, file: out });
    expect(readFileSync(out).readUInt32BE(16)).toBe(80);
    expect(calls.at(-1)).toBe("export.svg:background");
  });
  test("export.png --live, and a bad width fails before asking the app", async () => {
    const r = await runLive(["export.png", "--live", "--width", "64", "--bridge", bridge]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).data.format).toBe("png");
    const n = calls.length;
    const bad = await runLive(["export.png", "--live", "--width", "5", "--bridge", bridge]);
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.stdout).error.code).toBe("bad_args");
    expect(calls.length).toBe(n);
  });
});
