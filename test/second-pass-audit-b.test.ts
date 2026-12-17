// Second-pass audit fixes (headless): DXF merge opening symbols, purge reachability, live PNG batches, tokenizer.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { parseCall } from "../src/api/lineSyntax";
import { mergeDxfPatch } from "../src/state/dxfMerge";
import { runLive } from "../src/cli/run";
import type { Entity, SymbolDef } from "../src/kernel/types";

const L = "layer-1";
const def = (id: string) => ({ id, name: id, origin: { x: 0, y: 0 }, entities: [] }) as SymbolDef;
const wall = (id: string, b: number, openings: object[]) => ({ id, layerId: L, kind: "wall", a: { x: 0, y: 0 }, b: { x: b, y: 0 }, thickness: 100, justify: "center", openings }) as unknown as Entity;

describe("mergeDxfPatch", () => {
  test("wall opening symbolIds follow the remapped definitions; built-ins and absent ids are untouched", () => {
    const imported = newDocument();
    imported.symbols = [def("dxf-door")];
    imported.entities = [wall("w", 1000, [{ id: "o1", at: 300, width: 900, symbolId: "dxf-door" }, { id: "o2", at: 700, width: 900, symbolId: "builtin:door" }, { id: "o3", at: 900, width: 100 }])];
    const m = mergeDxfPatch(newDocument(), imported, "p");
    const newDef = m.patch.ops.find((o) => o.op === "symbolDef") as { after: SymbolDef };
    const w = m.patch.ops.find((o) => o.op === "add") as unknown as { entity: { openings: Record<string, unknown>[] } };
    expect(newDef.after.id).not.toBe("dxf-door");
    expect(w.entity.openings[0].symbolId).toBe(newDef.after.id);
    expect(w.entity.openings[1].symbolId).toBe("builtin:door");
    expect("symbolId" in w.entity.openings[2]).toBe(false);
  });
});

describe("purge", () => {
  test("a symbol used only by a purged zero-length wall goes in the same purge", () => {
    const s = new Session(newDocument());
    s.commit({ label: "sym", ops: [{ op: "symbolDef", before: null, after: def("d1"), index: 0 }] });
    s.commit({ label: "add", ops: [{ op: "add", entity: wall("z", 0, [{ id: "o", at: 0, width: 10, symbolId: "d1" }]), index: 0 }] });
    const r = execute(s, "purge", { zeroLength: true, symbols: true });
    expect(r.ok).toBe(true);
    expect((r as { data: { removedSymbols: string[] } }).data.removedSymbols).toEqual(["d1"]);
    expect(s.doc.symbols).toHaveLength(0);
  });
});

describe("tokenizer", () => {
  test("a stray ] in an earlier argument does not break a later array", () => {
    expect(parseCall("draw.text text=a]b at=[10, 20]")).toEqual({ name: "draw.text", args: { text: "a]b", at: [10, 20] } });
    expect(parseCall("x.y at=[[1, 2], [3, 4]]")?.args).toEqual({ at: [[1, 2], [3, 4]] });
  });
});

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="red"/></svg>';
const sent: { batch?: { command: string; args: Record<string, unknown> }[]; command?: string }[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const b = (await req.json()) as (typeof sent)[number];
    sent.push(b);
    const one = (command: string) => ({ ok: true, command, data: command === "export.svg" ? { format: "svg", content: svg } : {}, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 1 } });
    if (b.batch) {
      const results = b.batch.map((s) => (s.command === "export.png" || s.command === "render" ? { ok: false, command: s.command, error: { code: "unknown_command", message: "no" } } : one(s.command)));
      return Response.json({ ...one("batch"), data: { results } });
    }
    return Response.json(one(b.command!));
  },
});
afterAll(() => server.stop(true));
const dir = mkdtempSync(join(tmpdir(), "tcad-livebatch-"));
const bridge = join(dir, "b.json");
writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));
const steps = (...l: object[]) => () => l.map((o) => JSON.stringify(o)).join("\n");

describe("runLive PNG", () => {
  test("batch --live rewrites PNG steps to export.svg and rasterises the results", async () => {
    sent.length = 0;
    const r = await runLive(["batch", "--live", "--bridge", bridge], {
      stdin: steps({ command: "export.png", args: { width: 64 } }, { command: "render", args: { as: "png", width: 80 } }, { command: "export.svg" }),
    });
    expect(r.code).toBe(0);
    expect(sent[0].batch!.map((s) => s.command)).toEqual(["export.svg", "export.svg", "export.svg"]);
    expect(sent[0].batch![0].args.background).toBe("none");
    const res = JSON.parse(r.stdout).data.results;
    expect(res[0]).toMatchObject({ ok: true, command: "export.png", data: { format: "png", width: 64 } });
    expect(res[1]).toMatchObject({ command: "render", data: { format: "png", width: 80 } });
    expect(res[2].data.format).toBe("svg");
  });
  test("a non-string background is bad_args and nothing is sent", async () => {
    sent.length = 0;
    const single = await runLive(["export.png", "--live", "--args", '{"background":5}', "--bridge", bridge]);
    expect(JSON.parse(single.stdout).error.code).toBe("bad_args");
    const batch = await runLive(["batch", "--live", "--bridge", bridge], { stdin: steps({ command: "export.png", args: { background: 5 } }) });
    expect(JSON.parse(batch.stdout).error.code).toBe("bad_args");
    expect(sent).toHaveLength(0);
  });
});
