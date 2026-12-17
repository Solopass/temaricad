// Fourth-pass audit: DXF symbol text scale round-trip, restored layer-name collisions,
// persisted tool-setting validation, and no-op attribute edits.
import { beforeEach, describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import type { CadDocument, Entity } from "../src/kernel/types";
import { styleSelection } from "../src/state/attributes";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { validateSettings } from "../src/state/useToolStore";

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");

function archDoc(): CadDocument {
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
        { id: "c2", layerId: "", kind: "text", position: { x: 0, y: 0 }, text: "N", height: 3, rotation: 0, align: "left" },
      ],
    },
  ];
  doc.entities = [{ id: "i1", layerId: L.id, kind: "symbol", symbolId: "sym-1", position: { x: 1000, y: 1000 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity];
  return doc;
}

describe("DXF symbol text scale", () => {
  test("text inside a symbol on a 1:48 layer keeps its paper height through export and import", () => {
    const dxf = exportDxf(archDoc(), {});
    expect(dxf).toContain("textScale=48");
    const back = importDxf(dxf).doc;
    const sym = back.symbols[0];
    const t = sym.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.height).toBeCloseTo(3, 6);
  });

  test("block text without a tag falls back to the placing INSERT's layer scale", () => {
    // An older export: layer FLOOR is 1:48 by XDATA, the block's TEXT is on layer 0 at model height 48 * 3 * 0.72.
    const dxf = [
      raw(0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC"),
      section("TABLES", 0, "TABLE", 2, "LAYER", 0, "LAYER", 2, "0", 70, 0, 62, 7, 0, "LAYER", 2, "FLOOR", 70, 0, 62, 7, 1001, "TEMARICAD", 1000, "scale=48", 0, "ENDTAB"),
      section("BLOCKS", 0, "BLOCK", 8, "0", 2, "TAG", 70, 0, 10, 0, 20, 0, 0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 48 * 3 * 0.72, 1, "N", 0, "ENDBLK", 8, "0"),
      section("ENTITIES", 0, "INSERT", 8, "FLOOR", 2, "TAG", 10, 0, 20, 0),
      raw(0, "EOF"),
    ].join("\n");
    const back = importDxf(dxf).doc;
    const t = back.symbols[0].entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.height).toBeCloseTo(3, 6);
  });

  test("top-level text still divides by its own layer scale", () => {
    const doc = archDoc();
    doc.entities.push({ id: "t", layerId: doc.layers[0].id, kind: "text", position: { x: 0, y: 0 }, text: "Hi", height: 2.5, rotation: 0, align: "left" });
    const dxf = exportDxf(doc, {});
    const back = importDxf(dxf).doc;
    const t = back.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.height).toBeCloseTo(2.5, 6);
  });
});

describe("DXF layer names", () => {
  test("a layer first referenced by an entity does not reuse a restored display name", () => {
    const dxf = [
      section("TABLES", 0, "TABLE", 2, "LAYER", 0, "LAYER", 2, "FLOOR_PLAN", 70, 0, 62, 7, 1001, "TEMARICAD", 1000, "name=Floor Plan", 0, "ENDTAB"),
      section("ENTITIES", 0, "LINE", 8, "FLOOR_PLAN", 10, 0, 20, 0, 11, 1, 21, 0, 0, "LINE", 8, "Floor Plan", 10, 0, 20, 1, 11, 1, 21, 1),
      raw(0, "EOF"),
    ].join("\n");
    const names = importDxf(dxf, { units: "mm" }).doc.layers.map((l) => l.name.toUpperCase());
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("FLOOR PLAN");
    expect(names).toContain("FLOOR PLAN (2)");
  });
});

describe("persisted tool settings", () => {
  test("zero, negative and out-of-range numbers are dropped", () => {
    const s = validateSettings({ wallThickness: 0, textHeight: -2, polygonSides: 1, chamferAngle: 90, filletRadius: -1, chamferD1: 0, offsetDistance: 0, gridSpacing: 10, penWeight: 0, angleStep: 15 });
    expect(s).toEqual({ chamferD1: 0, offsetDistance: 0, gridSpacing: 10, angleStep: 15 });
    expect(validateSettings({ polygonSides: 6.5 })).toEqual({});
    expect(validateSettings({ polygonSides: 64, chamferAngle: 45 })).toEqual({ polygonSides: 64, chamferAngle: 45 });
  });
});

describe("styleSelection", () => {
  beforeEach(() => {
    const doc = newDocument();
    doc.entities = [{ id: "a", layerId: doc.activeLayerId, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }];
    useDocumentStore.getState().load(doc);
    useDocumentStore.getState().setSelection(["a"]);
  });
  test("clearing an attribute that was never set records no undo step", () => {
    const before = useDocumentStore.getState().undoStack.length;
    styleSelection({ color: "" });
    expect(useDocumentStore.getState().undoStack.length).toBe(before);
    expect("style" in useDocumentStore.getState().doc.entities[0]).toBe(false);
  });
  test("clearing the last attribute drops the style object", () => {
    styleSelection({ color: "#ff0000" });
    styleSelection({ color: "" });
    expect("style" in useDocumentStore.getState().doc.entities[0]).toBe(false);
  });
});
