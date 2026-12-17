// Regressions for the fourth-pass guard audit (headless): API/CLI edits and lock on the instance being
// edited in place, UI makeSymbol name collisions, DXF counts for missing INSERT/DIMENSION blocks,
// and `as` on `export.png --live`.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../src/api/commands";
import { runLive } from "../src/cli/run";
import { importDxf } from "../src/io/dxfCodec";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import { subscribeNotices } from "../src/state/notices";
import { enterSymbolEdit, exitSymbolEdit } from "../src/state/symbolEdit";
import { makeSymbol } from "../src/state/symbols";
import { storeSession } from "../src/state/storeSession";
import { newDocument as newStoreDoc, useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const err = (r: ReturnType<typeof execute>) => (r as unknown as { error: { code: string; message: string } }).error;

function lineInStore(id = "l1") {
  S().load(newStoreDoc());
  const L = S().doc.layers[0].id;
  S().commit({ label: "add", ops: [{ op: "add", entity: { id, layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, index: 0 }] });
  S().setSelection([id]);
}

describe("1. the instance being edited in place refuses API/CLI edits", () => {
  test("move, style and lock on the hidden instance are locked; buffer entities stay editable", () => {
    lineInStore();
    makeSymbol("Thing");
    const inst = S().doc.entities.find((e) => e.kind === "symbol")!;
    S().setSelection([inst.id]);
    expect(enterSymbolEdit()).toBe(true);
    try {
      for (const [cmd, args] of [
        ["move", { ids: [inst.id], by: [5, 0] }],
        ["lock", { ids: [inst.id] }],
        ["lock", { ids: [inst.id], locked: false }],
      ] as const) {
        const r = execute(storeSession, cmd, args);
        expect(r.ok).toBe(false);
        expect(err(r).code).toBe("locked");
        expect(err(r).message).toContain("being edited in place");
      }
      const buf = S().doc.entities.find((e) => e.bufferInst === inst.id)!;
      expect(execute(storeSession, "move", { ids: [buf.id], by: [1, 0] }).ok).toBe(true);
      expect(execute(storeSession, "lock", { ids: [buf.id] }).ok).toBe(true);
      expect(execute(storeSession, "lock", { ids: [buf.id], locked: false }).ok).toBe(true);
    } finally {
      exitSymbolEdit();
    }
    expect(execute(storeSession, "move", { ids: [inst.id], by: [5, 0] }).ok).toBe(true);
  });
});

describe("2. UI makeSymbol rejects taken names", () => {
  test("a user symbol's name in another case, and a built-in name, are refused with a notice", () => {
    lineInStore("a");
    expect(makeSymbol("North Thing")).not.toBeNull();
    const notices: string[] = [];
    const off = subscribeNotices((n) => notices.push((n as { text?: string; message?: string }).text ?? (n as { message?: string }).message ?? String(n)));
    try {
      const L = S().doc.layers[0].id;
      S().commit({ label: "add", ops: [{ op: "add", entity: { id: "b", layerId: L, kind: "line", a: { x: 0, y: 5 }, b: { x: 10, y: 5 } }, index: S().doc.entities.length }] });
      S().setSelection(["b"]);
      expect(makeSymbol("  north thing ")).toBeNull();
      expect(makeSymbol(BUILTIN_SYMBOLS[0].name.toLowerCase())).toBeNull();
      expect(S().doc.symbols).toHaveLength(1);
      expect(S().doc.entities.some((e) => e.id === "b")).toBe(true);
      expect(notices.length).toBe(2);
    } finally {
      off();
    }
  });
});

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const dxf = (entities: (string | number)[]) => raw(0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF");

describe("5. DXF counts leave out inserts and dimensions whose block is missing", () => {
  test("missing INSERT block", () => {
    const r = importDxf(dxf([0, "INSERT", 8, "0", 2, "NOPE", 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0]), { units: "mm" });
    expect(r.counts.INSERT).toBeUndefined();
    expect(r.counts.LINE).toBe(1);
    expect(r.warnings.some((w) => w.includes("NOPE"))).toBe(true);
  });
  test("a DIMENSION with no usable points and a missing block is skipped, not counted", () => {
    const r = importDxf(dxf([0, "DIMENSION", 8, "0", 2, "*D9", 70, 0, 10, 0, 20, 0]), { units: "mm" });
    expect(r.counts.DIMENSION).toBeUndefined();
    expect(r.doc.entities).toHaveLength(0);
  });
});

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="red"/></svg>';
const sent: unknown[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const b = (await req.json()) as { batch?: { command: string }[]; command?: string };
    sent.push(b);
    const one = (command: string) => ({ ok: true, command, data: { format: "svg", content: svg }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 1 } });
    if (b.batch) return Response.json({ ...one("batch"), data: { results: b.batch.map((s) => one(s.command)) } });
    return Response.json(one(b.command!));
  },
});
afterAll(() => server.stop(true));
const bridge = join(mkdtempSync(join(tmpdir(), "tcad-fourthpass-")), "b.json");
writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));

describe("6. export.png --live refuses `as` like file mode", () => {
  test("single and batch are bad_args and nothing is sent; render as=png still works", async () => {
    sent.length = 0;
    const single = await runLive(["export.png", "--live", "--args", '{"as":"svg"}', "--bridge", bridge]);
    expect(JSON.parse(single.stdout).error).toMatchObject({ code: "bad_args", message: 'Unknown argument "as".' });
    const batch = await runLive(["batch", "--live", "--bridge", bridge], { stdin: () => JSON.stringify({ command: "export.png", args: { as: "png" } }) });
    expect(JSON.parse(batch.stdout).error.code).toBe("bad_args");
    expect(sent).toHaveLength(0);
    const render = await runLive(["render", "--live", "--args", '{"as":"png","width":40}', "--bridge", bridge]);
    expect(JSON.parse(render.stdout).data).toMatchObject({ format: "png", width: 40 });
  });
});
