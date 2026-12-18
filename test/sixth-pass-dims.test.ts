// Sixth-pass audit: associative dimensions with only one of two attached ends transformed,
// and DXF DIMENSION records with missing points or MTEXT-coded text.
import { describe, expect, test } from "bun:test";
import { importDxf } from "../src/io/dxfCodec";
import { withDependents } from "../src/state/dependents";
import { newDocument as blankDoc } from "../src/state/useDocumentStore";
import type { DimensionEntity, Entity } from "../src/kernel/types";
import { apply, rotation, translation, type Transform2D } from "../src/kernel/transform";

describe("withDependents with one of two attached ends transformed", () => {
  const L1: Entity = { id: "l1", layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 0, y: 10 } };
  const L2: Entity = { id: "l2", layerId: "layer-1", kind: "line", a: { x: 100, y: 0 }, b: { x: 100, y: 10 } };
  const dim = {
    id: "d", layerId: "layer-1", kind: "dimension", dimType: "horizontal",
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
    refs: [{ entityId: "l1", handle: "a" }, { entityId: "l2", handle: "a" }],
    linePoint: { x: 50, y: -20 }, textShift: { x: 5, y: 0 },
  } as unknown as DimensionEntity;
  const run = (t: Transform2D, moved: Entity[] = [L1]) => {
    const doc = { ...blankDoc(), entities: [L1, L2, dim] };
    const ops = moved.map((e) => {
      const l = e as Extract<Entity, { kind: "line" }>;
      return { op: "replace", before: l, after: { ...l, a: apply(t, l.a), b: apply(t, l.b) }, transform: t };
    });
    const p = withDependents(doc, { label: "Edit", ops } as never);
    // No replace op means the dimension did not change (Pass 6: no-op replaces are skipped).
    return (p.ops.find((o) => o.op === "replace" && o.after.id === "d") as { after: DimensionEntity } | undefined)?.after ?? dim;
  };

  test("rotating one line leaves the dimension line and text offset alone", () => {
    const d = run(rotation(Math.PI / 2));
    expect(d.points[0].x).toBeCloseTo(0, 9);
    expect(d.linePoint.y).toBeCloseTo(-20, 9);
    expect(d.textShift).toEqual({ x: 5, y: 0 });
  });

  test("moving one line relocates the line rather than carrying it along", () => {
    const d = run(translation(0, 30));
    expect(d.points[0]).toEqual({ x: 0, y: 30 });
    expect(d.linePoint.y).not.toBeCloseTo(10, 6); // what applying the move to it would give
    expect(d.textShift).toEqual({ x: 5, y: 0 });
  });

  test("both lines through the same rotation still carry the line and text offset", () => {
    const t = rotation(Math.PI / 2);
    const d = run(t, [L1, L2]);
    const want = apply(t, dim.linePoint);
    expect(d.linePoint.x).toBeCloseTo(want.x, 9);
    expect(d.linePoint.y).toBeCloseTo(want.y, 9);
    expect(d.textShift!.x).toBeCloseTo(0, 9);
    expect(d.textShift!.y).toBeCloseTo(5, 9);
  });
});

describe("DXF DIMENSION without our XDATA", () => {
  const raw = (...v: (string | number)[]) => v.map(String).join("\n");
  const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
  const file = (blocks: (string | number)[], entities: (string | number)[]) =>
    [section("HEADER", 9, "$INSUNITS", 70, 4), section("BLOCKS", ...blocks), section("ENTITIES", ...entities), raw(0, "EOF")].join("\n");
  const block = [0, "BLOCK", 2, "*D1", 70, 1, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 1, 20, 2, 11, 3, 21, 4, 0, "ENDBLK"];

  test("a 3-point angular dimension missing group 13 draws its block, not a (0, 0) point", () => {
    const r = importDxf(file(block, [0, "DIMENSION", 8, "0", 2, "*D1", 70, 5, 10, 5, 20, 5, 14, 0, 24, 10, 15, 0, 25, 0]));
    expect(r.doc.entities.map((e) => e.kind)).toEqual(["line"]);
  });

  test("a radius dimension with neither 15 nor 13 draws its block", () => {
    const r = importDxf(file(block, [0, "DIMENSION", 8, "0", 2, "*D1", 70, 4, 10, 5, 20, 5]));
    expect(r.doc.entities.map((e) => e.kind)).toEqual(["line"]);
  });

  test("a complete 3-point angular dimension still imports as a dimension", () => {
    const r = importDxf(file(block, [0, "DIMENSION", 8, "0", 2, "*D1", 70, 5, 10, 5, 20, 5, 13, 10, 23, 0, 14, 0, 24, 10, 15, 0, 25, 0]));
    const d = r.doc.entities[0] as DimensionEntity;
    expect(d.kind).toBe("dimension");
    expect(d.dimType).toBe("angular");
  });

  const textOf = (s: string) => {
    const r = importDxf(file(block, [0, "DIMENSION", 8, "0", 2, "*D1", 70, 1, 10, 0, 20, 5, 13, 0, 23, 0, 14, 10, 24, 0, 1, s]));
    return (r.doc.entities[0] as DimensionEntity).textOverride;
  };
  test("override text is decoded like MTEXT", () => {
    expect(textOf("%%c<>")).toBe("⌀<>");
    expect(textOf("<> %%p0.5%%d")).toBe("<> ±0.5°");
    expect(textOf("\\U+00D8<>\\XALT")).toBe("Ø<>\nALT");
    expect(textOf("{\\fArial|b1;Bold}\\PNext")).toBe("Bold\nNext");
  });
  test("a blank override that hides the text is kept", () => {
    expect(textOf(" ")).toBe(" ");
  });
});
