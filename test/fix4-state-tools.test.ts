import { beforeEach, describe, expect, test } from "bun:test";
import type { Entity, Layout } from "../src/kernel/types";
import { applyOps } from "../src/state/ops";
import { importLibraryOps } from "../src/state/symbols";
import { updateLayer } from "../src/state/layers";
import { setViewportScale } from "../src/state/viewportEdit";
import { removeLayout, updateLayout } from "../src/state/layouts";
import { copySelection, pasteSelection } from "../src/state/clipboard";
import { TEMPLATES } from "../src/state/templates";
import { buildIndex, newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { methodDef } from "../src/tools/defs";
import { DrawTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";
import { useToolStore } from "../src/state/useToolStore";

const S = () => useDocumentStore.getState();
beforeEach(() => {
  S().load(newDocument());
});
const line = (id: string, x = 0): Entity => ({ id, layerId: "layer-1", kind: "line", a: { x, y: 0 }, b: { x: x + 10, y: 0 } }) as Entity;
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const ctx = (): ToolContext => ({
  doc: () => S().doc,
  index: () => S().index,
  commit: (p) => S().commit(p),
  selection: () => S().selection,
  setSelection: (x) => S().setSelection(x),
  settings: () => useToolStore.getState().settings,
  tolerance: () => 0.5,
  newId: () => `n${Math.random().toString(36).slice(2)}`,
});
const at = (x: number, y: number): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x, y }, shift: false, alt: false, ctrl: false });

describe("fix4 state/tools", () => {
  test("DrawTool.overlay(null) after one point does not throw", () => {
    for (const [tool, m] of [["line", "line"], ["rect", "corner"], ["circle", "center-radius"]] as const) {
      let def;
      try {
        def = methodDef(tool as never, m as never);
      } catch {
        continue;
      }
      if (!def) continue;
      const t = new DrawTool(def, ctx());
      t.down(at(1, 1));
      t.up(at(1, 1));
      expect(() => t.overlay(null)).not.toThrow();
    }
  });

  test("applyOps is atomic for the index and keeps entities missing from reorder", () => {
    add(line("a"), line("b", 20), line("c", 40));
    const doc = S().doc;
    const index = buildIndex(doc);
    const before = [...index.all()].length;
    expect(() =>
      applyOps(doc, index, [
        { op: "add", entity: line("z", 100), index: 3 },
        { op: "remove", entity: line("nope"), index: 0 },
      ]),
    ).toThrow();
    expect([...index.all()].length).toBe(before);
    const next = applyOps(doc, index, [{ op: "reorder", before: ["a", "b", "c"], after: ["c"] } as never]);
    expect(next.entities.map((e) => e.id)).toEqual(["c", "a", "b"]);
  });

  test("importLibraryOps gives clear errors and de-duplicates within the file", () => {
    const doc = newDocument();
    expect(() => importLibraryOps(doc, "{nope")).toThrow(/not valid JSON/);
    expect(() => importLibraryOps(doc, JSON.stringify({ format: "tcsym", version: 1, symbols: [{ id: "x" }] }))).toThrow(/no entities/);
    const def = { id: "s1", name: "S", origin: { x: 0, y: 0 }, entities: [line("l")] };
    const r = importLibraryOps(doc, JSON.stringify({ format: "tcsym", version: 1, symbols: [def, { ...def }] }));
    expect(r.added).toBe(1);
  });

  test("scale validation", () => {
    updateLayer("layer-1", { scale: NaN });
    updateLayer("layer-1", { scale: 0 });
    updateLayer("layer-1", { scale: -2 });
    expect(S().doc.layers[0].scale).toBeGreaterThan(0);
    const lay = { id: "L", viewports: [{ id: "v", scale: 2 }] } as unknown as Layout;
    expect(setViewportScale(lay, "v", NaN)).toBe(lay);
    expect(setViewportScale(lay, "v", 4).viewports[0].scale).toBe(4);
  });

  test("updateLayout/removeLayout with unknown id commit nothing", () => {
    const top = S().undoStack.length;
    updateLayout({ id: "ghost" } as Layout);
    removeLayout("ghost");
    expect(S().undoStack.length).toBe(top);
  });

  test("paste carries symbol definitions into a drawing lacking them", () => {
    const def = { id: "mine", name: "Mine", origin: { x: 0, y: 0 }, entities: [line("m")] };
    S().commit({ label: "def", ops: [{ op: "symbolDef", before: null, after: def, index: 0 }] });
    add({ id: "i", layerId: "layer-1", kind: "symbol", symbolId: "mine", position: { x: 0, y: 0 }, rotation: 0, scale: 1 } as unknown as Entity);
    S().setSelection(["i"]);
    expect(copySelection()).toBe(true);
    S().load(newDocument());
    expect(pasteSelection()).toBe(true);
    expect(S().doc.symbols.some((s) => s.id === "mine")).toBe(true);
  });

  test("room template includes the door definition", () => {
    const doc = TEMPLATES.find((t) => t.id === "room")!.create();
    expect(doc.symbols.some((s) => s.id === "builtin:door-single")).toBe(true);
  });
});
