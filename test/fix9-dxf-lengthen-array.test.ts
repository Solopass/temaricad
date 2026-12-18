import { describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { newDocument } from "../src/state/useDocumentStore";
import { withDependents } from "../src/state/dependents";
import { EDIT_TOOLS } from "../src/tools/editTools";
import type { Entity } from "../src/kernel/types";

const raw = (...pairs: (string | number)[]) => {
  const out: string[] = [];
  for (let i = 0; i < pairs.length; i += 2) out.push(String(pairs[i]), String(pairs[i + 1]));
  return out.join("\n");
};
const wrap = (body: string) => `0\nSECTION\n2\nENTITIES\n${body}\n0\nENDSEC\n0\nEOF\n`;
const imp = (body: string) => importDxf(wrap(body), { units: "mm" });

describe("exportDxf with a symbol being edited", () => {
  test("skips buffer entities", () => {
    const doc = newDocument();
    const layerId = doc.layers[0].id;
    doc.entities = [
      { id: "a", layerId, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } },
      { id: "b", layerId, kind: "line", a: { x: 0, y: 5 }, b: { x: 10, y: 5 }, bufferOf: "def", bufferInst: "inst" },
    ] as Entity[];
    const back = importDxf(exportDxf(doc, { units: "mm" } as never), { units: "mm" });
    expect(back.doc.entities.filter((e) => e.kind === "line")).toHaveLength(1);
  });
});

describe("DXF import edge cases", () => {
  test("TEXT and MTEXT with height 0 or negative get a positive height", () => {
    for (const h of [0, -3]) {
      const r = imp(raw(0, "TEXT", 8, "0", 10, 0, 20, 0, 40, h, 1, "hi") + "\n" + raw(0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, h, 1, "yo"));
      const texts = r.doc.entities.filter((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>[];
      expect(texts.length).toBe(2);
      for (const t of texts) expect(t.height).toBeGreaterThan(0);
    }
  });
  test("positive heights are unchanged", () => {
    const r = imp(raw(0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 5, 1, "hi"));
    const small = imp(raw(0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 1, "hi"));
    const h = (x: typeof r) => (x.doc.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>).height;
    expect(h(r)).toBeCloseTo(h(small) * 2, 6);
  });
  test("SPLINE with non-finite points, bad weights, or too few points degrades safely", () => {
    const nan = imp(raw(0, "SPLINE", 8, "0", 70, 0, 71, 3, 10, "NaN", 20, 0, 10, 5, 20, 5, 10, 9, 20, 0));
    const sp = nan.doc.entities.find((e) => e.kind === "spline") as Extract<Entity, { kind: "spline" }>;
    expect(sp.points).toHaveLength(2);
    expect(sp.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    const w = imp(raw(0, "SPLINE", 8, "0", 70, 0, 71, 0, 10, 0, 20, 0, 10, 5, 20, 5, 10, 9, 20, 0, 41, 1, 41, 0, 41, 1));
    const sw = w.doc.entities.find((e) => e.kind === "spline") as Extract<Entity, { kind: "spline" }>;
    expect(sw.weights).toBeUndefined();
    expect(sw.degree).toBe(3);
    const few = imp(raw(0, "SPLINE", 8, "0", 70, 0, 10, 0, 20, 0));
    expect(few.doc.entities.filter((e) => e.kind === "spline")).toHaveLength(0);
    expect(few.counts.SPLINE).toBeUndefined();
  });
  test("a standard radius dimension points along its edge direction", () => {
    const r = imp(raw(0, "DIMENSION", 8, "0", 70, 4, 10, 10, 20, 20, 15, 10, 25, 30, 13, 0, 23, 0, 14, 0, 24, 0));
    const d = r.doc.entities.find((e) => e.kind === "dimension") as Extract<Entity, { kind: "dimension" }>;
    expect(d.dimType).toBe("radius");
    expect(d.linePoint.x).toBeCloseTo(d.points[1].x, 6);
    expect(d.linePoint.y).toBeCloseTo(d.points[1].y, 6);
    expect(d.points[1].x).toBeCloseTo(d.points[0].x, 6);
  });
  test("a truncated hatch loop does not swallow the next loop", () => {
    const edge = (x: number, y: number) => raw(72, 1, 10, x, 20, y, 11, x + 1, 21, y);
    const loop1 = raw(92, 0, 93, 3) + "\n" + edge(0, 0);
    const loop2 = raw(92, 0, 93, 3) + "\n" + [edge(50, 50), edge(60, 50), edge(60, 60)].join("\n");
    const r = imp(raw(0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 2) + "\n" + loop1 + "\n" + loop2 + "\n" + raw(98, 0));
    const e = r.doc.entities[0] as Extract<Entity, { kind: "polyline" }>;
    expect(e.points[0].x).toBeCloseTo(50, 6);
    expect(e.points).toHaveLength(3);
  });
});

describe("Lengthen keeps associative dimensions", () => {
  test("a dimension on the moved end follows; one on the fixed end stays", () => {
    const doc = newDocument();
    const layerId = doc.layers[0].id;
    const line = { id: "l", layerId, kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } } as Entity;
    const dim = (id: string, pts: [{ x: number; y: number }, { x: number; y: number }], refs: unknown) =>
      ({ id, layerId, kind: "dimension", dimType: "aligned", points: pts, refs, linePoint: { x: 50, y: 20 } }) as Entity;
    const other = { id: "o", layerId, kind: "line", a: { x: 200, y: 0 }, b: { x: 300, y: 0 } } as Entity;
    doc.entities = [
      line,
      other,
      dim("dB", [{ x: 100, y: 0 }, { x: 200, y: 0 }], [{ entityId: "l", handle: "b" }, { entityId: "o", handle: "a" }]),
      dim("dA", [{ x: 0, y: 0 }, { x: 200, y: 0 }], [{ entityId: "l", handle: "a" }, { entityId: "o", handle: "a" }]),
    ];
    const method = EDIT_TOOLS.find((t) => t.id === "lengthen")!.methods.find((m) => m.id === "delta")!;
    const ctx = { entityAt: () => line, settings: { lengthenDelta: 25, lengthenPercent: 100, lengthenTotal: 100 } } as never;
    const patch = method.edit!([{ x: 99, y: 0 }], ctx)!;
    const full = withDependents(doc, patch);
    const after = (id: string) => full.ops.find((o) => o.op === "replace" && o.after.id === id) as { after: Extract<Entity, { kind: "dimension" }> } | undefined;
    expect(after("dB")?.after.points[0].x).toBeCloseTo(125, 6);
    expect(after("dB")?.after.refs?.[0]).not.toBeNull();
    // dA's attached end did not move, so it gets no (no-op) replace and keeps its link.
    expect(after("dA")).toBeUndefined();
  });
});
