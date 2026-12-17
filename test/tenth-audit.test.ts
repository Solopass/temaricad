// Regressions for the tenth audit: live batch rollback vs loadSeq, draw.text escapes, CLI string flags
// and MCP file names, symbol-edit buffer rules, saved-view undo.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleRequest } from "../src/bridge/client";
import { Session, newDocument as newSessionDoc } from "../src/api/session";
import { execute } from "../src/api/commands";
import { fileTarget } from "../src/cli/mcp";
import { parseArgv, run } from "../src/cli/run";
import { enterSymbolEdit, exitSymbolEdit } from "../src/state/symbolEdit";
import { makeSymbol, placeSymbolPatch } from "../src/state/symbols";
import { storeSession } from "../src/state/storeSession";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import type { Entity } from "../src/kernel/types";

const S = () => useDocumentStore.getState();

describe("1. failed live batch keeps loadSeq when nothing was loaded", () => {
  test("a failed batch of plain edits leaves loadSeq (and so the open file handle) alone", () => {
    S().load(newDocument());
    const before = S().loadSeq;
    const r = handleRequest({ id: "b", batch: [{ command: "draw.circle", args: { center: [0, 0], r: 5 } }, { command: "no.such.command", args: {} }] });
    expect(r.ok).toBe(false);
    expect(S().loadSeq).toBe(before);
    expect(S().doc.entities.length).toBe(0);
  });
});

describe("3. draw.text escapes", () => {
  test("\\n is a line break and \\\\n stays a literal backslash-n", () => {
    const s = new Session(newSessionDoc());
    const r1 = execute(s, "draw.text", { text: "a\\nb", at: [0, 0], id: "t1" });
    const r2 = execute(s, "draw.text", { text: "C:\\\\notes\\\\plan.tcad", at: [0, 10], id: "t2" });
    expect(r1.ok && r2.ok).toBe(true);
    const text = (id: string) => (s.doc.entities.find((e) => e.id === id) as Extract<Entity, { kind: "text" }>).text;
    expect(text("t1")).toBe("a\nb");
    expect(text("t2")).toBe("C:\\notes\\plan.tcad");
  });
});

describe("6. CLI string flags and MCP file names", () => {
  test("a string flag with no value is reported missing, not turned into true", () => {
    const p = parseArgv(["draw.text", "plan.tcad", "--at", "0,0", "--text"]);
    expect(p.missing).toEqual(["text"]);
    expect(p.flags.text).toBeUndefined();
    const r = run(["draw.text", "plan.tcad", "--at", "0,0", "--text"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stdout).error.message).toContain("--text needs a value");
  });

  test("the MCP file target handles a file name that starts with --", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tcad-mcpdash-"));
    const cwd = process.cwd();
    try {
      process.chdir(dir);
      expect(run(["new", "--", "--plan.tcad"]).code).toBe(0);
      expect(existsSync(join(dir, "--plan.tcad"))).toBe(true);
      const t = fileTarget("--plan.tcad");
      expect(await t.call("draw.circle", { center: [0, 0], r: 3, id: "c" })).toMatchObject({ ok: true });
      expect(await t.batch([{ command: "draw.circle", args: { center: [9, 0], r: 1, id: "d" } }])).toMatchObject({ ok: true });
      expect((await t.call("list", {})).text).toContain('"total":2');
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("5. in-place symbol editing", () => {
  const setup = () => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    const L = S().doc.layers[0].id;
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "l1", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, index: 0 }] });
    S().setSelection(["l1"]);
    const symId = makeSymbol("Thing")!;
    const inst = S().doc.entities.find((e) => e.kind === "symbol")!;
    S().setSelection([inst.id]);
    expect(enterSymbolEdit()).toBe(true);
    return { symId, L };
  };

  test("a guide or dimension drawn while editing stays out of the definition", () => {
    const { symId, L } = setup();
    try {
      S().commit({ label: "Guide", ops: [{ op: "add", entity: { id: "g1", layerId: L, kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } }, index: S().doc.entities.length }] });
      const r = execute(storeSession, "draw.dim", { type: "horizontal", from: [0, 0], to: [10, 0], offset: 5 });
      expect(r.ok).toBe(true);
      const g = S().doc.entities.find((e) => e.id === "g1");
      expect(g?.bufferOf).toBeUndefined();
      const dims = S().doc.entities.filter((x) => x.kind === "dimension");
      expect(dims.length).toBe(1);
      expect(dims[0].bufferOf).toBeUndefined();
      const def = S().doc.symbols.find((x) => x.id === symId)!;
      expect(def.entities.some((e) => e.kind === "guide" || e.kind === "dimension")).toBe(false);
    } finally {
      exitSymbolEdit();
    }
  });

  test("placing the symbol inside itself is refused instead of landing in model space", () => {
    const { symId, L } = setup();
    try {
      const count = S().doc.entities.length;
      expect(placeSymbolPatch(S().doc, symId, { x: 50, y: 50 }, 1, 0, null, L)).toBeNull();
      const r = execute(storeSession, "symbol.place", { symbol: symId, at: [50, 50] });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.message).toContain("inside its own definition");
      expect(S().doc.entities.length).toBe(count);
    } finally {
      exitSymbolEdit();
    }
    // Outside the edit it places as usual.
    expect(execute(storeSession, "symbol.place", { symbol: symId, at: [50, 50] }).ok).toBe(true);
  });
});

describe("11. saved views undo back to none", () => {
  test("undoing the first saved view leaves views undefined; deleting the last one clears it", () => {
    S().load(newDocument());
    expect(S().doc.views).toBeUndefined();
    S().saveView({ id: "v1", name: "A", cx: 0, cy: 0, zoom: 1 });
    S().undo();
    expect(S().doc.views).toBeUndefined();
    S().redo();
    expect(S().doc.views?.length).toBe(1);
    S().deleteView("v1");
    expect(S().doc.views).toBeUndefined();
    S().undo();
    expect(S().doc.views?.length).toBe(1);
  });
});

describe("2. live batch PNG failure after the app committed", () => {
  test("the error says the drawing changes were already applied", async () => {
    const { writeFileSync } = await import("node:fs");
    const { runLive } = await import("../src/cli/run");
    const dir = mkdtempSync(join(tmpdir(), "tcad-livebatch-"));
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json({
          ok: true,
          command: "batch",
          data: {
            results: [
              { ok: true, command: "draw.circle", data: { created: ["c"] }, changed: { added: 1, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 2 } },
              { ok: true, command: "export.svg", data: { format: "svg", content: "<not an svg" }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 2 } },
            ],
          },
          changed: { added: 1, removed: 0, replaced: 0 },
          warnings: [],
          doc: { revision: 2 },
        }),
    });
    try {
      const bridge = join(dir, "b.json");
      writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));
      const stdin = () => [JSON.stringify({ command: "draw.circle", args: { center: [0, 0], r: 1 } }), JSON.stringify({ command: "export.png", args: { width: 64 } })].join("\n");
      const r = await runLive(["batch", "--live", "--bridge", bridge], { stdin });
      const env = JSON.parse(r.stdout);
      expect(env.ok).toBe(false);
      expect(env.error.code).toBe("batch_failed");
      expect(env.error.message).toContain("already applied in the live app");
      expect(env.error.details.committed).toBe(true);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
