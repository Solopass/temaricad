// Lock/layer guards for symbols and arrange, and the three dialogs that must count as open modals.
import { beforeEach, describe, expect, test } from "bun:test";
import { Session, newDocument as apiDoc } from "../src/api/session";
import { execute } from "../src/api/commands";
import type { Entity, Layer } from "../src/kernel/types";
import { reorder } from "../src/state/arrange";
import { subscribeNotices, type Notice } from "../src/state/notices";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { makeSymbol } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const LAYER = "layer-1";
const line = (id: string, extra: Partial<Entity> = {}): Entity => ({ id, layerId: LAYER, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ...extra }) as Entity;
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const setLayer = (id: string, changes: Partial<Layer>) => {
  const doc = S().doc;
  const i = doc.layers.findIndex((l) => l.id === id);
  S().commit({ label: "layer", ops: [{ op: "layer", before: doc.layers[i], after: { ...doc.layers[i], ...changes }, index: i }] });
};
const ids = () => S().doc.entities.map((e) => e.id);

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("makeSymbol guards", () => {
  test("a blank name makes nothing", () => {
    add(line("a"));
    S().setSelection(["a"]);
    expect(makeSymbol("   ")).toBeNull();
    expect(ids()).toEqual(["a"]);
  });

  test("a locked or frozen active layer refuses, with a notice", () => {
    for (const changes of [{ locked: true }, { frozen: true }] as Partial<Layer>[]) {
      S().load(newDocument());
      add(line("a"));
      S().setSelection(["a"]);
      setLayer(LAYER, changes);
      const seen: Notice[] = [];
      const off = subscribeNotices((n) => n && seen.push(n));
      expect(makeSymbol("Thing")).toBeNull();
      off();
      expect(seen.some((n) => n.kind === "error" && /locked or frozen/.test(n.message))).toBe(true);
      expect(S().doc.symbols).toHaveLength(0);
    }
  });

  test("locked entities stay out of the symbol", () => {
    add(line("a"), line("b", { locked: true }));
    S().setSelection(["a", "b"]);
    const sym = makeSymbol("Thing");
    expect(sym).not.toBeNull();
    expect(S().doc.symbols[0].entities).toHaveLength(1);
    expect(ids()).toContain("b");
    expect(ids()).not.toContain("a");
  });
});

describe("symbol.make command", () => {
  test("refuses a locked active layer", () => {
    const s = new Session(apiDoc());
    expect(execute(s, "draw.line", { from: [0, 0], to: [10, 0], id: "L1" }).ok).toBe(true);
    execute(s, "layer.add", { id: "other", name: "Other" });
    execute(s, "layer.set", { layer: "other", locked: true });
    execute(s, "layer.active", { layer: "other" });
    const r = execute(s, "symbol.make", { ids: ["L1"], name: "Thing" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("locked");
    expect(s.doc.symbols).toHaveLength(0);
  });
});

describe("enterSymbolEdit", () => {
  const withInstance = (extra: Partial<Entity> = {}) => {
    add(line("a"));
    S().setSelection(["a"]);
    makeSymbol("Thing");
    const inst = S().doc.entities.find((e) => e.kind === "symbol")!;
    if (Object.keys(extra).length) S().commit({ label: "lock", ops: [{ op: "replace", before: inst, after: { ...inst, ...extra } as Entity }] });
    S().setSelection([inst.id]);
  };

  test("opens an ordinary instance", () => {
    withInstance();
    expect(enterSymbolEdit()).toBe(true);
  });

  test("refuses a locked instance", () => {
    withInstance({ locked: true });
    expect(enterSymbolEdit()).toBe(false);
  });

  test("refuses an instance on a locked layer", () => {
    withInstance();
    setLayer(LAYER, { locked: true });
    expect(enterSymbolEdit()).toBe(false);
  });
});

describe("reorder", () => {
  test("leaves locked entities in place", () => {
    add(line("a", { locked: true }), line("b"), line("c"));
    S().setSelection(["a", "b"]);
    reorder("front");
    expect(ids()).toEqual(["a", "c", "b"]);
  });

  test("does nothing when only locked entities are selected", () => {
    add(line("a", { locked: true }), line("b"));
    S().setSelection(["a"]);
    reorder("front");
    expect(ids()).toEqual(["a", "b"]);
  });
});
