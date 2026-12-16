import { describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { newDocument } from "../src/state/useDocumentStore";
import type { Entity } from "../src/kernel/types";

const roundTrip = (entities: Entity[]) => {
  const doc = newDocument();
  doc.entities = entities.map((e) => ({ ...e, layerId: doc.layers[0].id }));
  const dxf = exportDxf(doc, { units: "mm" } as never);
  return { dxf, back: importDxf(dxf, { units: "mm" }) };
};

describe("room tags through DXF", () => {
  const room = (over: object = {}) =>
    ({ id: "r", layerId: "", kind: "text", position: { x: 1000, y: 2000 }, text: "Kitchen\n12.5 m²", height: 3, rotation: 0, align: "center", room: { name: "Kitchen", seed: { x: 1500, y: 2500 }, showArea: true, area: 12500000 }, ...over }) as Entity;
  test("keeps the tag, label, seed and area as one entity", () => {
    const { back } = roundTrip([room()]);
    expect(back.doc.entities).toHaveLength(1);
    const t = back.doc.entities[0] as Extract<Entity, { kind: "text" }>;
    expect(t.room?.name).toBe("Kitchen");
    expect(t.room?.seed.x).toBeCloseTo(1500, 3);
    expect(t.room?.seed.y).toBeCloseTo(2500, 3);
    expect(t.room?.area).toBe(12500000);
    expect(t.text).toBe("Kitchen\n12.5 m²");
    expect(t.align).toBe("center");
    expect(t.position.x).toBeCloseTo(1000, 3);
  });
  test("keeps showArea false", () => {
    const { back } = roundTrip([room({ text: "Hall", room: { name: "Hall", seed: { x: 0, y: 0 }, showArea: false } })]);
    expect((back.doc.entities[0] as Extract<Entity, { kind: "text" }>).room?.showArea).toBe(false);
  });
  test("still readable as plain TEXT lines by other tools, and plain text stays plain", () => {
    const { dxf } = roundTrip([room()]);
    expect(dxf.split("\r\n").filter((l) => l === "TEXT")).toHaveLength(2);
    const { back } = roundTrip([room({ room: undefined })]);
    expect(back.doc.entities.length).toBe(2);
    expect((back.doc.entities[0] as Extract<Entity, { kind: "text" }>).room).toBeUndefined();
  });
});

describe("wall styles through DXF", () => {
  test("a wall assembly comes back as one wall with its layers, not loose lines and hatches", () => {
    const assembly = { name: "Brick cavity", layers: [{ name: "Brick", thickness: 100, fill: "brick" }, { name: "Insulation", thickness: 50, fill: "gray25" }, { name: "Block", thickness: 100 }] };
    const { back, dxf } = roundTrip([{ id: "w", layerId: "", kind: "wall", a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 250, justify: "center", assembly } as Entity]);
    expect(back.doc.entities).toHaveLength(1);
    const w = back.doc.entities[0] as Extract<Entity, { kind: "wall" }>;
    expect(w.kind).toBe("wall");
    expect(w.assembly).toEqual(assembly);
    expect(w.thickness).toBeCloseTo(250, 3);
    expect(dxf).toContain("HATCH");
  });
  test("a wall without an assembly has none after the trip", () => {
    const { back } = roundTrip([{ id: "w", layerId: "", kind: "wall", a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 200, justify: "center" } as Entity]);
    expect((back.doc.entities[0] as Extract<Entity, { kind: "wall" }>).assembly).toBeUndefined();
  });
});
