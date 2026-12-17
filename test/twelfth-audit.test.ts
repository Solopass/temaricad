// Regressions for the twelfth audit (headless): checkArgs prototype keys, symbol.make name/id collisions,
// symbol.explode during an in-place edit, no-op undo steps in wall.style / room.update / layer.set,
// and `tcad new` with --dry-run / --save-as.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { run } from "../src/cli/run";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import { enterSymbolEdit, exitSymbolEdit } from "../src/state/symbolEdit";
import { makeSymbol } from "../src/state/symbols";
import { storeSession } from "../src/state/storeSession";
import { newDocument as newStoreDoc, useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const err = (r: ReturnType<typeof execute>) => (r as unknown as { error: { code: string; message: string } }).error;

function lineDoc() {
  const s = new Session(newDocument());
  execute(s, "draw.line", { id: "a", from: [0, 0], to: [10, 0] });
  execute(s, "draw.line", { id: "b", from: [0, 5], to: [10, 5] });
  return s;
}

describe("1. checkArgs rejects inherited keys", () => {
  test("toString / constructor are unknown arguments", () => {
    const s = lineDoc();
    for (const key of ["toString", "constructor", "hasOwnProperty"]) {
      const r = execute(s, "doc.info", { [key]: 1 });
      expect(r.ok).toBe(false);
      expect(err(r).code).toBe("bad_args");
      expect(err(r).message).toContain(`Unknown argument "${key}"`);
    }
  });
});

describe("2. symbol.make name and id collisions", () => {
  test("an id with spaces around it is trimmed, and the trimmed id collides", () => {
    const s = lineDoc();
    const r = execute(s, "symbol.make", { ids: ["a"], name: "One", id: "  sym1  " });
    expect(r.ok).toBe(true);
    expect(s.doc.symbols.map((d) => d.id)).toContain("sym1");
    const again = execute(s, "symbol.make", { ids: ["b"], name: "Two", id: "sym1 " });
    expect(again.ok).toBe(false);
    expect(s.doc.symbols.length).toBe(1);
  });

  test("a name differing only in case from a user symbol is refused", () => {
    const s = lineDoc();
    expect(execute(s, "symbol.make", { ids: ["a"], name: "Chair" }).ok).toBe(true);
    const r = execute(s, "symbol.make", { ids: ["b"], name: "CHAIR" });
    expect(r.ok).toBe(false);
    expect(err(r).code).toBe("bad_args");
  });

  test("a built-in symbol's name is refused, in any case", () => {
    const s = lineDoc();
    const builtin = BUILTIN_SYMBOLS[0];
    const r = execute(s, "symbol.make", { ids: ["a"], name: builtin.name.toUpperCase() });
    expect(r.ok).toBe(false);
    expect(s.doc.symbols.length).toBe(0);
  });
});

describe("3. symbol.explode during an in-place symbol edit", () => {
  test("is refused until the edit is finished", () => {
    S().load(newStoreDoc());
    const L = S().doc.layers[0].id;
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "l1", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, index: 0 }] });
    S().setSelection(["l1"]);
    makeSymbol("Thing");
    const inst = S().doc.entities.find((e) => e.kind === "symbol")!;
    S().setSelection([inst.id]);
    expect(enterSymbolEdit()).toBe(true);
    try {
      const r = execute(storeSession, "symbol.explode", { ids: [inst.id] });
      expect(r.ok).toBe(false);
      expect(err(r).message).toContain("Finish the in-place symbol edit");
    } finally {
      exitSymbolEdit();
    }
    expect(execute(storeSession, "symbol.explode", { ids: [inst.id] }).ok).toBe(true);
  });
});

describe("4. no-op commands leave no undo step", () => {
  test("wall.style with the same style again", () => {
    const s = new Session(newDocument());
    execute(s, "doc.set", { units: "mm" });
    execute(s, "draw.wall", { id: "w1", from: [0, 0], to: [3000, 0], thickness: 100 });
    execute(s, "draw.wall", { id: "w2", from: [0, 2000], to: [3000, 2000], thickness: 100 });
    expect(execute(s, "wall.style", { ids: ["w1"], style: "double-cavity" }).ok).toBe(true);
    const n = s.state.undoStack.length;
    const r = execute(s, "wall.style", { ids: ["w1", "w2"], style: "double-cavity" }) as unknown as { ok: boolean; data: { changed: string[] } };
    expect(r.ok).toBe(true);
    expect(r.data.changed).toEqual(["w2"]);
    expect(s.state.undoStack.length).toBe(n + 1);
    const again = execute(s, "wall.style", { ids: ["w1", "w2"], style: "double-cavity" }) as unknown as { ok: boolean; data: { changed: string[] } };
    expect(again.data.changed).toEqual([]);
    expect(s.state.undoStack.length).toBe(n + 1);
    // Clearing a wall that has no assembly is a no-op too.
    execute(s, "draw.wall", { id: "w3", from: [0, 4000], to: [3000, 4000], thickness: 100 });
    const m = s.state.undoStack.length;
    expect(execute(s, "wall.style", { ids: ["w3"], clear: true }).ok).toBe(true);
    expect(s.state.undoStack.length).toBe(m);
  });

  test("room.update with the values it already has", () => {
    const s = new Session(newDocument());
    execute(s, "doc.set", { units: "mm" });
    for (const [id, from, to] of [["w1", [0, 0], [4000, 0]], ["w2", [4000, 0], [4000, 3000]], ["w3", [4000, 3000], [0, 3000]], ["w4", [0, 3000], [0, 0]]] as const)
      execute(s, "draw.wall", { id, from, to, thickness: 100 });
    expect(execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] }).ok).toBe(true);
    const n = s.state.undoStack.length;
    expect(execute(s, "room.update", { id: "r", name: "LIVING" }).ok).toBe(true);
    expect(s.state.undoStack.length).toBe(n);
    expect(execute(s, "room.update", { id: "r", name: "KITCHEN" }).ok).toBe(true);
    expect(s.state.undoStack.length).toBe(n + 1);
  });

  test("layer.set frozen:false on a thawed layer", () => {
    const s = new Session(newDocument());
    const n = s.state.undoStack.length;
    const layer = s.doc.layers[0].id;
    expect(execute(s, "layer.set", { layer, frozen: false }).ok).toBe(true);
    expect(s.state.undoStack.length).toBe(n);
    expect("frozen" in s.doc.layers[0]).toBe(false);
    execute(s, "layer.set", { layer, frozen: true });
    execute(s, "layer.set", { layer, frozen: false });
    expect("frozen" in s.doc.layers[0]).toBe(false);
  });
});

describe("5. tcad new flags", () => {
  test("--dry-run writes nothing and says so", () => {
    const dir = mkdtempSync(join(tmpdir(), "tcad-new-dry-"));
    try {
      const f = join(dir, "a.tcad");
      const r = run(["new", f, "--dry-run"]);
      expect(r.code).toBe(0);
      expect(existsSync(f)).toBe(false);
      expect(JSON.parse(r.stdout).doc.dryRun).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--save-as is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "tcad-new-saveas-"));
    try {
      const f = join(dir, "a.tcad");
      const r = run(["new", f, "--save-as", join(dir, "b.tcad")]);
      expect(r.code).toBe(2);
      expect(JSON.parse(r.stdout).error.message).toContain("--save-as is not valid for new");
      expect(existsSync(f)).toBe(false);
      expect(existsSync(join(dir, "b.tcad"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
