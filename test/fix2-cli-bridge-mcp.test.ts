import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgv, run } from "../src/cli/run";
import { handleMessage, type McpTarget } from "../src/cli/mcp";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tcad-fix2-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const f = (n: string) => join(dir, n);
const json = (r: { stdout: string }) => JSON.parse(r.stdout);

describe("run.ts argument parsing", () => {
  test("string-typed flags stay raw strings; ids accept strings and arrays", () => {
    expect(parseArgv(["layer.add", "x.tcad", "--name", "0"]).flags.name).toBe("0");
    expect(parseArgv(["delete", "x.tcad", "--ids", "1"]).flags.ids).toBe("1");
    expect(parseArgv(["delete", "x.tcad", "--ids", '["a","b"]']).flags.ids).toEqual(["a", "b"]);
    expect(parseArgv(["mcp", "--file", "123"]).flags.file).toBe("123");
    expect(parseArgv(["draw.line", "x.tcad", "--id", "1"]).flags.id).toBe("1");
  });
  test("-- stops flag parsing", () => {
    const p = parseArgv(["list", "--", "--weird", "b"]);
    expect(p.positionals).toEqual(["list", "--weird", "b"]);
  });
  test("value-taking reserved flags need a value", () => {
    for (const fl of ["--args", "--out", "--save-as", "--bridge", "--format"]) {
      const r = run(["list", f("none.tcad"), fl]);
      expect(r.code).toBe(2);
      expect(json(r).error.code).toBe("bad_args");
    }
  });
  test("--args must be a plain object", () => {
    run(["new", f("b.tcad")]);
    for (const a of ["[1]", "null", "5"]) expect(run(["list", f("b.tcad"), "--args", a]).code).toBe(2);
  });
  test("schema resolves short names", () => {
    expect(json(run(["schema", "line"])).data.commands[0].name).toBe("draw.line");
  });
  test("--save-as writes the target even for a no-op", () => {
    run(["new", f("c.tcad")]);
    const r = run(["doc.set", f("c.tcad"), "--units", "mm", "--save-as", f("c2.tcad")]);
    expect(r.code).toBe(0);
    expect(existsSync(f("c2.tcad"))).toBe(true);
  });
});

describe("mcp validation", () => {
  const target: McpTarget = { call: async () => ({ text: "{}", ok: true }), batch: async () => ({ text: "{}", ok: true }) };
  test("non-object messages are Invalid Request", async () => {
    for (const m of [null, 5, [1], "x"]) expect(((await handleMessage(m as never, target)) as any).error.code).toBe(-32600);
  });
  test("arguments must be an object", async () => {
    const r: any = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "draw_line", arguments: [1] } }, target);
    expect(r.error.code).toBe(-32602);
  });
});
