// Regression tests: explode ID churn and missing-definition data loss, DXF pattern-hatch counts and room-tag text
// scale, CLI nullable string flags, no-op style/tag/viewport-layer undo steps, and Match reading the tool host's selection.
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { parseArgv } from "../src/cli/run";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { explodeChild, explodeSelection } from "../src/state/symbols";
import { subscribeNotices, type Notice } from "../src/state/notices";
import { setViewportLayerOverride } from "../src/state/layouts";
import { useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { methodDef } from "../src/tools/defs";
import { DrawTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";
import type { Entity, Id, SymbolDef } from "../src/kernel/types";

const S = () => useDocumentStore.getState();
type Text = Extract<Entity, { kind: "text" }>;

describe("explode", () => {
  test("a nested instance under a non-similarity transform spends no id on itself", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    doc.symbols.push({ id: "inner", name: "Inner", origin: { x: 0, y: 0 }, entities: [{ id: "a", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } } as Entity] });
    const nested = { id: "n", layerId: L, kind: "symbol", symbolId: "inner", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity;
    let k = 0;
    const idFn = () => `id${k++}`;
    // Non-uniform scale: not a similarity, so the nested instance expands into its children.
    const T = { a: 2, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const out = explodeChild(nested, T as never, 2, 1, 0, idFn, L, 0, { doc });
    expect(out.map((e) => e.id)).toEqual(["id0"]);
    expect(k).toBe(1);
  });

  test("a mixed selection explodes the valid instance and leaves the one with a missing definition", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    const def: SymbolDef = { id: "s1", name: "S", origin: { x: 0, y: 0 }, entities: [{ id: "c", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 } } as Entity] };
    doc.symbols.push(def);
    doc.entities.push({ id: "ok", layerId: L, kind: "symbol", symbolId: "s1", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    doc.entities.push({ id: "orphan", layerId: L, kind: "symbol", symbolId: "gone", position: { x: 0, y: 9 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    S().load(doc);
    S().setSelection(["ok", "orphan"]);
    explodeSelection();
    const ents = S().doc.entities;
    expect(ents.some((e) => e.id === "orphan")).toBe(true);
    expect(ents.some((e) => e.id === "ok")).toBe(false);
    expect(ents.filter((e) => e.kind === "line")).toHaveLength(1);
  });

  test("only missing definitions: a notice and no undo step", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    doc.entities.push({ id: "orphan", layerId: L, kind: "symbol", symbolId: "gone", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    S().load(doc);
    S().setSelection(["orphan"]);
    const seen: Notice[] = [];
    const off = subscribeNotices((n) => n && seen.push(n));
    explodeSelection();
    off();
    expect(S().undoStack).toHaveLength(0);
    expect(S().doc.entities.map((e) => e.id)).toEqual(["orphan"]);
    expect(seen.some((n) => n.kind === "error")).toBe(true);
  });
});

describe("DXF import", () => {
  test("a hatch drawn for a shape and absorbed into its shape is not counted as a HATCH", () => {
    const doc = newDocument();
    doc.entities = [{ id: "p", layerId: doc.layers[0].id, kind: "polygon", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], style: { fill: "ansi31" } } as Entity];
    const dxf = exportDxf(doc, { units: "mm" } as never);
    expect(dxf).toContain("role=part");
    const back = importDxf(dxf, { units: "mm" });
    expect(back.doc.entities).toHaveLength(1);
    expect(back.doc.entities[0].style?.fill).toBe("ansi31");
    expect(back.counts.HATCH).toBeUndefined();
  });

  test("a room tag inside a block honours textScale=", () => {
    const doc = newDocument();
    doc.units = "architectural";
    const L = doc.layers[0];
    L.scale = 48;
    doc.symbols = [
      {
        id: "sym-1",
        name: "Tag",
        origin: { x: 0, y: 0 },
        entities: [
          { id: "c1", layerId: L.id, kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
          { id: "c2", layerId: "", kind: "text", position: { x: 0, y: 0 }, text: "Hall", height: 3, rotation: 0, align: "left", room: { name: "Hall", seed: { x: 0, y: 0 }, showArea: false } },
        ] as Entity[],
      },
    ];
    doc.entities = [{ id: "i1", layerId: L.id, kind: "symbol", symbolId: "sym-1", position: { x: 1000, y: 1000 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity];
    const dxf = exportDxf(doc, {});
    expect(dxf).toContain("textScale=48");
    const t = importDxf(dxf).doc.symbols[0].entities.find((e) => e.kind === "text") as Text;
    expect(t.room?.name).toBe("Hall");
    expect(t.height).toBeCloseTo(3, 6);
  });
});

describe("CLI nullable string flags", () => {
  test("--color 000000 / 123456 stay strings and --color null clears", () => {
    expect(parseArgv(["style", "plan.tcad", "--ids", "e1", "--color", "000000"]).flags.color).toBe("000000");
    // Number-looking and boolean-looking text used to be coerced.
    expect(parseArgv(["style", "plan.tcad", "--ids", "e1", "--color", "123456"]).flags.color).toBe("123456");
    expect(parseArgv(["style", "plan.tcad", "--ids", "e1", "--dash", "true"]).flags.dash).toBe("true");
    expect(parseArgv(["style", "plan.tcad", "--ids", "e1", "--color", "null"]).flags.color).toBeNull();
    expect(parseArgv(["style", "plan.tcad", "--ids", "e1", "--dash", "null"]).flags.dash).toBeNull();
  });
  test("a non-nullable string flag keeps the text null", () => {
    expect(parseArgv(["draw.text", "plan.tcad", "--text", "null", "--at", "0,0"]).flags.text).toBe("null");
  });
});

describe("no-op edits add no undo step", () => {
  const setup = () => {
    const s = new Session(newDocument());
    const L = s.doc.layers[0].id;
    s.commit({ label: "add", ops: [{ op: "add", entity: { id: "e1", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, tags: ["a"], style: { color: "#ff0000" } } as Entity, index: 0 }] });
    return s;
  };
  test("style with the current values", () => {
    const s = setup();
    const n = s.state.undoStack.length;
    const r = execute(s, "style", { ids: "e1", color: "#ff0000" });
    expect(r.ok).toBe(true);
    expect(s.state.undoStack.length).toBe(n);
    expect((r as { data: { changed: Id[] } }).data.changed).toEqual([]);
    expect((r as { changed: unknown }).changed).toEqual({ added: 0, removed: 0, replaced: 0 });
    const r2 = execute(s, "style", { ids: "e1", color: "#00ff00" });
    expect((r2 as { data: { changed: Id[] } }).data.changed).toEqual(["e1"]);
    expect(s.state.undoStack.length).toBe(n + 1);
  });
  test("tag.add of a present tag and tag.remove of an absent one", () => {
    const s = setup();
    const n = s.state.undoStack.length;
    const a = execute(s, "tag.add", { ids: "e1", tags: ["a"] });
    const b = execute(s, "tag.remove", { ids: "e1", tags: ["zzz"] });
    expect(a.ok && b.ok).toBe(true);
    expect((b as { changed: unknown }).changed).toEqual({ added: 0, removed: 0, replaced: 0 });
    expect(s.state.undoStack.length).toBe(n);
    expect((execute(s, "tag.remove", { ids: "e1", tags: ["a"] }) as { data: { changed: Id[] } }).data.changed).toEqual(["e1"]);
    expect(s.state.undoStack.length).toBe(n + 1);
  });
  test("viewport.layer reset with no override", () => {
    const s = new Session(newDocument());
    expect(execute(s, "layout.add", { name: "Sheet" }).ok).toBe(true);
    const layout = s.doc.layouts![0];
    let vp = layout.viewports[0];
    if (!vp) {
      expect(execute(s, "viewport.add", { layout: layout.id, x: 10, y: 10, w: 100, h: 100 }).ok).toBe(true);
      vp = s.doc.layouts![0].viewports[0];
    }
    const n = s.state.undoStack.length;
    const r = execute(s, "viewport.layer", { layout: layout.id, viewport: vp.id, layer: s.doc.layers[0].id, reset: true });
    expect(r.ok).toBe(true);
    expect((r as { changed: unknown }).changed).toEqual({ added: 0, removed: 0, replaced: 0 });
    expect(s.state.undoStack.length).toBe(n);
  });
  test("setViewportLayerOverride with no change", () => {
    const doc = newDocument();
    doc.layouts = [{ id: "L1", name: "L1", viewports: [{ id: "v1", x: 0, y: 0, w: 100, h: 100, cx: 0, cy: 0, scale: 1 }] }] as never;
    S().load(doc);
    setViewportLayerOverride("L1", "v1", doc.layers[0].id, undefined);
    expect(S().undoStack).toHaveLength(0);
    setViewportLayerOverride("L1", "v1", doc.layers[0].id, { frozen: true });
    expect(S().undoStack).toHaveLength(1);
    setViewportLayerOverride("L1", "v1", doc.layers[0].id, { frozen: true });
    expect(S().undoStack).toHaveLength(1);
  });
});

describe("Match Properties onto Selection reads the tool host's selection", () => {
  test("uses ctx.selection, not the store's", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    doc.entities = [
      { id: "src", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, style: { color: "#123456" } },
      { id: "t1", layerId: L, kind: "line", a: { x: 0, y: 50 }, b: { x: 10, y: 50 } },
      { id: "t2", layerId: L, kind: "line", a: { x: 0, y: 80 }, b: { x: 10, y: 80 } },
    ] as Entity[];
    S().load(doc);
    S().setSelection(["t2"]);
    const ctx: ToolContext = {
      doc: () => S().doc,
      index: () => S().index,
      commit: (p) => S().commit(p),
      selection: () => new Set(["t1"]),
      setSelection: () => {},
      settings: () => useToolStore.getState().settings,
      tolerance: () => 0.5,
      newId: () => `n${Math.random().toString(36).slice(2)}`,
    };
    const t = new DrawTool(methodDef("match", "selection"), ctx);
    const at: PointerInfo = { p: { x: 5, y: 0 }, raw: { x: 5, y: 0 }, screen: { x: 5, y: 0 }, shift: false, alt: false, ctrl: false };
    t.down(at);
    t.up(at);
    const get = (id: string) => S().doc.entities.find((e) => e.id === id)!;
    expect(get("t1").style?.color).toBe("#123456");
    expect(get("t2").style?.color).toBeUndefined();
  });
});
