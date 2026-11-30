import { beforeEach, describe, expect, test } from "bun:test";
import type { DimensionEntity, Entity, LineEntity } from "../src/kernel/types";
import { effectiveDash } from "../src/kernel/linetype";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { matchShortcut } from "../src/input/keymap";
import { boxOf, joinChains, mirrorPatch, movePatch, stretchPatch } from "../src/state/modify";
import { joinSelection, selectSimilar } from "../src/state/modify";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { STANDARDS, dimGeometry } from "../src/kernel/dimensions";

const S = () => useDocumentStore.getState();
beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  doc.layers[0].scale = 1;
  S().load(doc);
});

const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });

const line = (id: string, ax: number, ay: number, bx: number, by: number, layerId = "layer-1"): LineEntity => ({ id, layerId, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });

describe("modify", () => {
  test("move keeps a dimension attached to the line", () => {
    const l = line("l", 0, 0, 100, 0);
    const dim: DimensionEntity = {
      id: "d",
      layerId: "layer-1",
      kind: "dimension",
      dimType: "horizontal",
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      refs: [
        { entityId: "l", handle: "a" },
        { entityId: "l", handle: "b" },
      ],
      linePoint: { x: 50, y: 20 },
    };
    add(l, dim);
    const patch = movePatch([l], { x: 10, y: 5 });
    expect(patch).not.toBeNull();
    S().commit(patch!);
    const d = S().doc.entities.find((e) => e.id === "d") as DimensionEntity;
    expect(d.refs.every(Boolean)).toBe(true);
    expect(d.points[0]).toEqual({ x: 10, y: 5 });
    expect(dimGeometry(d, 1, STANDARDS.ANSI, "mm").value).toBeCloseTo(100, 4);
  });

  test("stretch moves only the endpoints inside the window", () => {
    const l = line("l", 0, 0, 100, 0);
    const patch = stretchPatch([l], boxOf({ x: 80, y: -10 }, { x: 120, y: 10 }), { x: 15, y: 0 });
    const after = patch?.ops[0];
    expect(after?.op).toBe("replace");
    if (after?.op === "replace" && after.after.kind === "line") {
      expect(after.after.a).toEqual({ x: 0, y: 0 });
      expect(after.after.b).toEqual({ x: 115, y: 0 });
    }
  });

  test("stretching one end keeps the dimension on that end", () => {
    const l = line("l", 0, 0, 100, 0);
    const dim: DimensionEntity = {
      id: "d",
      layerId: "layer-1",
      kind: "dimension",
      dimType: "horizontal",
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      refs: [
        { entityId: "l", handle: "a" },
        { entityId: "l", handle: "b" },
      ],
      linePoint: { x: 50, y: 20 },
    };
    add(l, dim);
    const patch = stretchPatch([l], boxOf({ x: 80, y: -10 }, { x: 120, y: 10 }), { x: 15, y: 0 });
    S().commit(patch!);
    const d = S().doc.entities.find((e) => e.id === "d") as DimensionEntity;
    expect(d.refs[1]).toEqual({ entityId: "l", handle: "b" });
    expect(dimGeometry(d, 1, STANDARDS.ANSI, "mm").value).toBeCloseTo(115, 4);
  });

  test("mirror across a vertical line flips x", () => {
    const l = line("l", 0, 0, 10, 0);
    const patch = mirrorPatch([l], { x: 20, y: 0 }, { x: 20, y: 10 });
    const after = patch?.ops[0];
    if (after?.op === "replace" && after.after.kind === "line") {
      expect(after.after.a.x).toBeCloseTo(40, 4);
      expect(after.after.b.x).toBeCloseTo(30, 4);
    }
  });

  test("join makes one line from two collinear segments and a polyline from a corner", () => {
    const straight = joinChains([line("a", 0, 0, 10, 0), line("b", 10, 0, 25, 0)]);
    expect(straight?.add).toHaveLength(1);
    expect(straight?.add[0].kind).toBe("line");
    if (straight?.add[0].kind === "line") expect(straight.add[0].b).toEqual({ x: 25, y: 0 });
    const corner = joinChains([line("a", 0, 0, 10, 0), line("b", 10, 0, 10, 8)]);
    expect(corner?.add[0].kind).toBe("polyline");
    add(line("a", 0, 0, 10, 0), line("b", 10, 0, 30, 0));
    S().setSelection(["a", "b"]);
    joinSelection();
    expect(S().doc.entities).toHaveLength(1);
    expect(S().doc.entities[0].kind).toBe("line");
    S().undo();
    expect(S().doc.entities).toHaveLength(2);
  });

  test("select similar takes the same kind on the same layer and skips locked objects", () => {
    add(line("a", 0, 0, 1, 0), line("b", 0, 1, 1, 1), line("c", 0, 2, 1, 2, "layer-1"), { id: "r", layerId: "layer-1", kind: "rect", center: { x: 5, y: 5 }, width: 2, height: 2, rotation: 0, cornerRadius: 0 }, { ...line("d", 0, 3, 1, 3), locked: true });
    S().setSelection(["a"]);
    selectSimilar();
    expect([...S().selection].sort()).toEqual(["a", "b", "c"]);
    expect(matchShortcut({ key: "a", ctrlKey: false, metaKey: false, shiftKey: true, altKey: true })?.id).toBe("edit.similar");
    expect(matchShortcut({ key: "p", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false })?.id).toBe("tool:modify");
  });
});

describe("layer linetype", () => {
  test("an object pattern wins, otherwise the layer pattern is used", () => {
    expect(effectiveDash(undefined, "dashed")).toBe("dashed");
    expect(effectiveDash("solid", "dashed")).toBe("solid");
    expect(effectiveDash("center", "dashed")).toBe("center");
    expect(effectiveDash(undefined, undefined)).toBe("solid");
  });

  test("a layer linetype survives DXF and comes back on the layer", () => {
    const doc = S().doc;
    doc.layers[0].dash = "hidden";
    add(line("l", 0, 0, 50, 0));
    const back = importDxf(exportDxf(S().doc, S().index.ctx!));
    const layer = back.doc.layers.find((l) => l.name.toUpperCase().includes("LAYER"));
    expect(layer?.dash).toBe("hidden");
    const imported = back.doc.entities.find((e) => e.kind === "line");
    expect(imported?.style?.dash).toBeUndefined();
    expect(effectiveDash(imported?.style?.dash, layer?.dash)).toBe("hidden");
  });
});
