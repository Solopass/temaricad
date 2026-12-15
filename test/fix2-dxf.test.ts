import { describe, expect, test } from "bun:test";
import { exportDxf, hexToAci, importDxf } from "../src/io/dxfCodec";
import { newDocument } from "../src/state/useDocumentStore";
import type { Entity } from "../src/kernel/types";

const sec = (body: string[]) => ["0", "SECTION", "2", "ENTITIES", ...body, "0", "ENDSEC", "0", "EOF"].join("\n");
const dxfDim = (type: number, extra: string[]) => sec(["0", "DIMENSION", "8", "0", "2", "*D1", "30", "0", "70", String(type), ...extra]);
const pts = (d: ReturnType<typeof importDxf>) => (d.doc.entities[0] as Extract<Entity, { kind: "dimension" }>).points;

describe("standard DIMENSION import", () => {
  test("radius: 10/20 is the centre, 15/25 the point on the circle", () => {
    const r = importDxf(dxfDim(4, ["10", "5", "20", "5", "15", "9", "25", "5"]), { units: "mm" });
    expect(pts(r)).toEqual([{ x: 5, y: 5 }, { x: 9, y: 5 }]);
  });
  test("diameter: centre is the midpoint, edge is 15/25", () => {
    const r = importDxf(dxfDim(3, ["10", "0", "20", "0", "15", "10", "25", "0"]), { units: "mm" });
    expect(pts(r)).toEqual([{ x: 5, y: 0 }, { x: 10, y: 0 }]);
  });
});

describe("DIMENSION export", () => {
  const mk = (e: Partial<Entity>) => {
    const doc = newDocument();
    doc.entities = [{ id: "d", layerId: doc.layers[0].id, kind: "dimension", refs: [null, null], ...e } as Entity];
    return exportDxf(doc, {}).split("\r\n");
  };
  const markers = (lines: string[]) => {
    const i = lines.indexOf("DIMENSION");
    const out: string[] = [];
    for (let j = i; j < lines.length && lines[j] !== "ENDSEC"; j += 2) if (lines[j - 1] === "100") out.push(lines[j]);
    return out;
  };
  test("subclass markers", () => {
    const base = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], linePoint: { x: 5, y: 3 } };
    expect(markers(mk({ ...base, dimType: "aligned" }))).toEqual(["AcDbEntity", "AcDbDimension", "AcDbAlignedDimension"]);
    expect(markers(mk({ ...base, dimType: "horizontal" }))).toEqual(["AcDbEntity", "AcDbDimension", "AcDbAlignedDimension", "AcDbRotatedDimension"]);
    expect(markers(mk({ ...base, dimType: "radius" }))).toEqual(["AcDbEntity", "AcDbDimension", "AcDbRadialDimension"]);
    expect(markers(mk({ ...base, dimType: "diameter" }))).toEqual(["AcDbEntity", "AcDbDimension", "AcDbDiametricDimension"]);
  });
  test("radius and diameter round-trip through the standard codes", () => {
    const pp = [{ x: 5, y: 5 }, { x: 9, y: 5 }];
    for (const t of ["radius", "diameter"] as const) {
      const lines = mk({ dimType: t, points: pp, linePoint: { x: 7, y: 8 } });
      const txt = lines.join("\n");
      const r = importDxf(txt.replace(/1001\nTEMARICAD[\s\S]*?(?=\n0\nENDSEC)/, ""), { units: "mm" });
      const d = r.doc.entities.find((e) => e.kind === "dimension") as Extract<Entity, { kind: "dimension" }> | undefined;
      expect(d?.points[1].x).toBeCloseTo(9, 3);
      expect(d?.points[1].y).toBeCloseTo(5, 3);
    }
  });
});

describe("units option", () => {
  const empty = sec([]);
  test.each([["inches", 25.4], ["architectural", 25.4], ["feet", 304.8], ["engineering", 304.8], ["mm", 1], ["cm", 10], ["m", 1000]] as const)("%s", (u, k) => {
    const line = sec(["0", "LINE", "8", "0", "10", "0", "20", "0", "11", "1", "21", "0"]);
    const r = importDxf(line, { units: u });
    const e = r.doc.entities[0] as Extract<Entity, { kind: "line" }>;
    expect(e.b.x).toBeCloseTo(k, 6);
    expect(r.warnings.some((w) => w.includes("millimetres assumed"))).toBe(false);
  });
  test("no units still warns", () => {
    expect(importDxf(empty).warnings.some((w) => w.includes("millimetres assumed"))).toBe(true);
  });
});

describe("hexToAci", () => {
  test("3-digit hex expands", () => {
    expect(hexToAci("#f00")).toBe(hexToAci("#ff0000"));
    expect(hexToAci("#f00")).toBe(1);
  });
  test("garbage falls back to 7", () => {
    expect(hexToAci("red")).toBe(7);
    expect(hexToAci("#zzzzzz")).toBe(7);
  });
});

describe("MTEXT", () => {
  test("escaped backslash before P is literal", () => {
    const r = importDxf(sec(["0", "MTEXT", "8", "0", "10", "0", "20", "0", "40", "2", "1", "a\\\\Pb\\Pc"]), { units: "mm" });
    const ts = r.doc.entities.filter((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>[];
    expect(ts.map((t) => t.text)).toEqual(["a\\Pb", "c"]);
  });
});
