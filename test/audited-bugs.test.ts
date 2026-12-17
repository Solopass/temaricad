// Regression tests for the audited bugs fixed together: DXF assemblies, symbol edit ids, clipboard
// symbol collisions, Get Info on tiny rectangles, viewport-frozen picking and the CLI --tags / live batch PNG.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importDxf } from "../src/io/dxfCodec";
import type { CadDocument, Entity, SymbolDef, WallEntity } from "../src/kernel/types";
import { run, runLive, parseArgv } from "../src/cli/run";
import { copySelection, pasteSelection } from "../src/state/clipboard";
import { describeSelection } from "../src/state/inspect";
import { symbolEditOp } from "../src/state/symbolEditOps";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { methodDef } from "../src/tools/defs";
import { DrawTool, SelectTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";

const S = () => useDocumentStore.getState();
const LAYER = "layer-1";
beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  doc.layers[0].scale = 1;
  S().load(doc);
});
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const line = (id: string, ax: number, ay: number, bx: number, by: number, layerId = LAYER): Entity => ({ id, layerId, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } }) as Entity;

describe("DXF import", () => {
  const dxf = (ents: (string | number)[]) => ["0", "SECTION", "2", "ENTITIES", ...ents, "0", "ENDSEC", "0", "EOF"].join("\n");

  test("a wall with an empty assembly layer list is rejected as a wall marker", () => {
    const marker = (as?: unknown) => {
      const w = JSON.stringify({ a: [0, 0], b: [100, 0], t: 10, j: "center", o: [], ...(as ? { as } : {}) });
      return importDxf(dxf([0, "POINT", 8, "0", 10, 0, 20, 0, 1001, "TEMARICAD", 1000, "role=wall", 1000, "n=0", 1000, `wall=${w}`]), { units: "mm" });
    };
    const good = marker({ name: "X", layers: [{ name: "L", thickness: 10 }] }).doc.entities.find((e) => e.kind === "wall") as WallEntity | undefined;
    expect(good?.assembly?.layers.length).toBe(1);
    const bad = marker({ name: "X", layers: [] }).doc.entities.find((e) => e.kind === "wall") as WallEntity | undefined;
    expect(bad?.assembly).toBeUndefined();
  });
});

describe("in-place symbol edit of a non-uniformly scaled symbol", () => {
  test("a rect expands to entities with unique ids", () => {
    const def: SymbolDef = { id: "d", name: "d", origin: { x: 0, y: 0 }, entities: [{ id: "r", layerId: LAYER, kind: "rect", center: { x: 5, y: 2.5 }, width: 10, height: 5, rotation: 0, cornerRadius: 0 } as Entity] };
    const inst: Entity = { id: "i", layerId: LAYER, kind: "symbol", symbolId: "d", position: { x: 0, y: 0 }, rotation: 0, scaleX: 2, scaleY: 1 };
    const doc: CadDocument = { ...newDocument(), symbols: [def], entities: [inst], editingSymbol: undefined } as CadDocument;
    const buf = (e: Entity) => ({ ...e, bufferOf: "d", bufferInst: "i" }) as Entity;
    const rect = buf({ id: "r", layerId: LAYER, kind: "rect", center: { x: 5, y: 2.5 }, width: 20, height: 5, rotation: 0, cornerRadius: 0 } as Entity);
    const extra = buf(line("extra", 0, 0, 5, 5));
    const before = { ...doc, entities: [inst, buf(def.entities[0])] };
    const after = { ...doc, entities: [inst, rect, extra] };
    const op = symbolEditOp(before, after, "Edit");
    if (!op) throw new Error("expected a symbolDef op");
    const ids = (op as unknown as { after: SymbolDef }).after.entities.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("extra");
  });
});

describe("clipboard paste of symbols", () => {
  const sym = (name: string, r: number): SymbolDef => ({ id: "dxf-block-1", name, origin: { x: 0, y: 0 }, entities: [{ id: "c", layerId: LAYER, kind: "circle", center: { x: 0, y: 0 }, r } as Entity] });
  const inst = (id: string, symbolId: string): Entity => ({ id, layerId: LAYER, kind: "symbol", symbolId, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 });

  test("a colliding id with different content keeps both definitions", () => {
    S().load({ ...newDocument(), symbols: [sym("A", 5)] });
    add(inst("i1", "dxf-block-1"));
    S().setSelection(["i1"]);
    expect(copySelection()).toBe(true);
    S().load({ ...newDocument(), symbols: [sym("B", 9)] });
    expect(pasteSelection()).toBe(true);
    const syms = S().doc.symbols;
    expect(syms.length).toBe(2);
    expect(new Set(syms.map((s) => s.id)).size).toBe(2);
    const pasted = S().doc.entities.find((e) => e.kind === "symbol") as Extract<Entity, { kind: "symbol" }>;
    expect(pasted.symbolId).not.toBe("dxf-block-1");
    const def = syms.find((s) => s.id === pasted.symbolId)!;
    expect(def.name).toBe("A");
    expect(syms.find((s) => s.id === "dxf-block-1")!.name).toBe("B");
  });

  test("identical content reuses the existing id", () => {
    S().load({ ...newDocument(), symbols: [sym("A", 5)] });
    add(inst("i1", "dxf-block-1"));
    S().setSelection(["i1"]);
    copySelection();
    expect(pasteSelection()).toBe(true);
    expect(S().doc.symbols.length).toBe(1);
  });
});

describe("Get Info on a degenerate rectangle", () => {
  test("does not throw", () => {
    add({ id: "r", layerId: LAYER, kind: "rect", center: { x: 5, y: 2.5 }, width: 1e-7, height: 1e-7, rotation: 0, cornerRadius: 0 } as Entity);
    S().setSelection(["r"]);
    expect(() => describeSelection()).not.toThrow();
  });
});

describe("viewport-frozen layers are ignored by the tools", () => {
  const at = (x: number, y: number): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x: x * 10, y: -y * 10 }, shift: false, alt: false, ctrl: false });
  const ctx = (hidden: boolean): ToolContext => ({
    doc: () => S().doc,
    index: () => S().index,
    commit: (p) => S().commit(p),
    selection: () => S().selection,
    setSelection: (x) => S().setSelection(x),
    settings: () => useToolStore.getState().settings,
    tolerance: () => 0.5,
    newId: () => `n${Math.random().toString(36).slice(2)}`,
    layerHidden: (id) => hidden && id === "B",
  });
  const addB = () => S().commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id: "B", name: "B", visible: true, locked: false, scale: 1 }, index: S().doc.layers.length }] });

  test("SelectTool click skips the hidden layer", () => {
    addB();
    add(line("onB", 0, 0, 10, 0, "B"));
    const t = new SelectTool(ctx(true));
    t.down(at(5, 0));
    t.up(at(5, 0));
    expect(S().selection.size).toBe(0);
    const t2 = new SelectTool(ctx(false));
    t2.down(at(5, 0));
    t2.up(at(5, 0));
    expect(S().selection.has("onB")).toBe(true);
  });

  test("trim ignores cutters on the hidden layer", () => {
    addB();
    add(line("h", 0, 0, 10, 0), line("cut1", 3, -5, 3, 5, "B"), line("cut2", 7, -5, 7, 5));
    const t = new DrawTool(methodDef("trim", "trim"), ctx(true));
    t.down(at(5, 0.1));
    t.up(at(5, 0.1));
    const hs = S().doc.entities.filter((e) => e.kind === "line" && (e as Extract<Entity, { kind: "line" }>).a.y === 0 && (e as Extract<Entity, { kind: "line" }>).b.y === 0);
    expect(hs.length).toBe(1);
  });
});

describe("CLI --tags and live batch PNG", () => {
  const dir = mkdtempSync(join(tmpdir(), "tcad-audited-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("parseArgv wraps a single --tags value in an array", () => {
    expect(parseArgv(["--tags", "wall"]).flags.tags).toEqual(["wall"]);
    expect(parseArgv(["--tags", '["a","b"]']).flags.tags).toEqual(["a", "b"]);
  });

  test("draw.line --tags wall and tag.add --tags ext work from the CLI", () => {
    const file = join(dir, "t.tcad");
    expect(run(["new", file]).code).toBe(0);
    const r = run(["draw.line", file, "--from", "0,0", "--to", "100,0", "--id", "e1", "--tags", "wall"]);
    expect(r.code).toBe(0);
    const t = run(["tag.add", file, "--ids", "e1", "--tags", "ext"]);
    expect(t.code).toBe(0);
    expect(JSON.parse(t.stdout).data.tags).toEqual(["ext"]);
    const l = JSON.parse(run(["list", file, "--tag", "wall"]).stdout);
    expect(l.data.total).toBe(1);
  });

  test("a live batch whose PNG rasterisation fails reports a failed step instead of throwing", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch() {
        const step = { ok: true, command: "export.svg", data: { format: "svg", content: "this is not an svg" }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 1 } };
        return Response.json({ ok: true, command: "batch", data: { results: [step] }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 1 } });
      },
    });
    try {
      const bridge = join(dir, "b.json");
      writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));
      const r = await runLive(["batch", "--live", "--bridge", bridge], { stdin: () => JSON.stringify({ command: "render", args: { as: "png" } }) });
      const env = JSON.parse(r.stdout);
      // The outer envelope reports the failure too, so scripts that only read ok / the exit code notice it.
      expect(env).toMatchObject({ ok: false, command: "batch", error: { code: "batch_failed" } });
      expect(r.code).toBe(1);
      expect(env.error.details.results[0]).toMatchObject({ ok: false, command: "render" });
      expect(env.error.details.results[0].error.code).toBe("bad_args");
    } finally {
      server.stop(true);
    }
  });
});
