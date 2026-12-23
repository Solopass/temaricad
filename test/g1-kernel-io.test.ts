import { describe, expect, test } from "bun:test";
import type { CadDocument, DimensionEntity, Entity, PolylineEntity } from "../src/kernel/types";
import { bulgeArc } from "../src/kernel/prims";
import { lengthenPolyline } from "../src/kernel/lengthen";
import { entityToRing } from "../src/kernel/regionOps";
import { transformEntity } from "../src/kernel/edit";
import { translation, rotation } from "../src/kernel/transform";
import { chamfer, fillet } from "../src/kernel/booleanOps";
import { joinChains } from "../src/state/modify";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { newDocument } from "../src/state/useDocumentStore";

const L = (id: string, ax: number, ay: number, bx: number, by: number): Entity => ({ id, layerId: "layer-1", kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });
const ids = () => {
  let n = 0;
  return () => `n${n++}`;
};

describe("lengthenPolyline dynamic on bulged segments", () => {
  const mk = (): PolylineEntity => ({ id: "p", layerId: "layer-1", kind: "polyline", closed: false, points: [{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 }], bulges: [0.5, 0.5] });
  test("end segment lands on the cursor ray", () => {
    const e = mk();
    const at = { x: 0, y: -20 };
    const out = lengthenPolyline(e, "end", "dynamic", 0, at)!;
    expect(out).not.toBeNull();
    const arc = bulgeArc(e.points[1], e.points[2], e.bulges![1]);
    const last = out.points[2];
    const ang = Math.atan2(last.y - arc.c.y, last.x - arc.c.x);
    expect(Math.abs(Math.sin(ang - Math.atan2(at.y - arc.c.y, at.x - arc.c.x)))).toBeLessThan(1e-6);
    expect(Math.sign(out.bulges![1])).toBe(Math.sign(0.5));
  });
  test("start segment lands on the cursor and keeps arc direction", () => {
    const e = mk();
    const at = { x: 0, y: -20 };
    const out = lengthenPolyline(e, "start", "dynamic", 0, at)!;
    expect(out).not.toBeNull();
    expect(Math.sign(out.bulges![0])).toBe(1);
    const arc = bulgeArc(e.points[0], e.points[1], e.bulges![0]);
    const p = out.points[0];
    expect(Math.hypot(p.x - arc.c.x, p.y - arc.c.y)).toBeCloseTo(arc.r, 4);
    const ang = Math.atan2(p.y - arc.c.y, p.x - arc.c.x);
    expect(Math.abs(Math.sin(ang - Math.atan2(at.y - arc.c.y, at.x - arc.c.x)))).toBeLessThan(1e-6);
  });
});

describe("entityToRing", () => {
  test("rejects open splines", () => {
    const e: Entity = { id: "s", layerId: "layer-1", kind: "spline", mode: "interpolated", closed: false, points: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }] };
    expect(entityToRing(e)).toBeNull();
  });
  test("wall gives a simple CCW rectangle, not a bowtie", () => {
    const w: Entity = { id: "w", layerId: "layer-1", kind: "wall", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, thickness: 10, justify: "center" } as Entity;
    const ring = entityToRing(w)!;
    expect(ring).not.toBeNull();
    let area = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      area += a.x * b.y - b.x * a.y;
    }
    expect(area / 2).toBeCloseTo(1000, 3);
  });
});

describe("transformEntity dimension textShift", () => {
  test("rotates the text shift vector", () => {
    const d: DimensionEntity = { id: "d", layerId: "layer-1", kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], refs: [null, null], linePoint: { x: 5, y: 3 }, textShift: { x: 2, y: 0 } };
    const r = transformEntity(d, rotation(Math.PI / 2)) as DimensionEntity;
    expect(r.textShift!.x).toBeCloseTo(0, 6);
    expect(r.textShift!.y).toBeCloseTo(2, 6);
    const t = transformEntity(d, translation(50, 50)) as DimensionEntity;
    expect(t.textShift).toEqual({ x: 2, y: 0 });
  });
});

describe("chamfer validation and fillet arc picks", () => {
  const a = L("a", 0, 0, 10, 0);
  const b = L("b", 0, 0, 0, 10);
  const pa = { x: 5, y: 0 };
  const pb = { x: 0, y: 5 };
  test("rejects bad distances and angles", () => {
    expect(chamfer(a, pa, b, pb, { d1: -1, d2: 1 }, "both", ids())).toBeNull();
    expect(chamfer(a, pa, b, pb, { d1: 1, d2: -1 }, "both", ids())).toBeNull();
    expect(chamfer(a, pa, b, pb, { d1: 1, angle: 0 }, "both", ids())).toBeNull();
    expect(chamfer(a, pa, b, pb, { d1: 1, angle: Math.PI }, "both", ids())).toBeNull();
    expect(chamfer(a, pa, b, pb, { d1: 2, d2: 2 }, "both", ids())).not.toBeNull();
  });
  test("fillet pick slightly outside an arc's start keeps the near side", () => {
    const arc: Entity = { id: "c", layerId: "layer-1", kind: "arc", center: { x: 0, y: 0 }, r: 10, start: 0, end: Math.PI / 2 };
    const line = L("l", 4, -20, 4, 20);
    const res = fillet(arc, { x: 10, y: -0.05 }, line, { x: 4, y: 5 }, 1, "both", ids());
    if (res) {
      const na = res.replace.find((x) => x.id === "c");
      if (na && na.kind === "arc") {
        const sweep = (((na.end - na.start) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        expect(sweep).toBeLessThan(Math.PI);
      }
    }
  });
});

describe("joinChains", () => {
  test("keeps and reverses bulges", () => {
    const p1: Entity = { id: "p1", layerId: "layer-1", kind: "polyline", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], bulges: [0.4] };
    const p2: Entity = { id: "p2", layerId: "layer-1", kind: "polyline", closed: false, points: [{ x: 20, y: 0 }, { x: 10, y: 0 }], bulges: [0.3] };
    const r = joinChains([p1, p2])!;
    const out = r.add[0] as PolylineEntity;
    expect(out.points).toHaveLength(3);
    expect(out.bulges![0]).toBeCloseTo(0.4);
    expect(out.bulges![1]).toBeCloseTo(-0.3);
  });
  test("skips splines", () => {
    const s: Entity = { id: "s", layerId: "layer-1", kind: "spline", mode: "interpolated", closed: false, points: [{ x: 10, y: 0 }, { x: 15, y: 5 }, { x: 20, y: 0 }] };
    expect(joinChains([L("a", 0, 0, 10, 0), s])).toBeNull();
  });
  test("fold-back is not collapsed into a line", () => {
    const r = joinChains([L("a", 0, 0, 10, 0), L("b", 10, 0, 4, 0)])!;
    expect(r.add[0].kind).toBe("polyline");
  });
  test("closed loop becomes a closed polyline without duplicate vertex", () => {
    const r = joinChains([L("a", 0, 0, 10, 0), L("b", 10, 0, 10, 10), L("c", 10, 10, 0, 10), L("d", 0, 10, 0, 0)])!;
    const out = r.add[0] as PolylineEntity;
    expect(out.kind).toBe("polyline");
    expect(out.closed).toBe(true);
    expect(out.points).toHaveLength(4);
  });
});

describe("DXF", () => {
  const docWith = (es: Entity[]): CadDocument => {
    const d = newDocument();
    d.units = "mm";
    d.entities = es;
    return d;
  };
  test("gray fills survive a round trip", () => {
    const sq: Entity = { id: "r", layerId: "layer-1", kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10, rotation: 0, cornerRadius: 0, style: { fill: "gray25" } };
    const back = importDxf(exportDxf(docWith([sq]), {}), { units: "mm" });
    expect(back.doc.entities.some((e) => e.style?.fill === "gray25")).toBe(true);
    expect(back.doc.entities.some((e) => e.style?.fill === "solid")).toBe(false);
  });
  test("foreign HATCH ignores elevation point and seed points", () => {
    const dxf = ["0", "SECTION", "2", "ENTITIES", "0", "HATCH", "8", "0", "10", "0", "20", "0", "30", "0", "210", "0", "220", "0", "230", "1", "2", "SOLID", "70", "1", "71", "0", "91", "1", "92", "2", "72", "0", "73", "1", "93", "4", "10", "5", "20", "5", "10", "15", "20", "5", "10", "15", "20", "15", "10", "5", "20", "15", "97", "0", "75", "1", "76", "1", "98", "1", "10", "9", "20", "9", "0", "ENDSEC", "0", "EOF"].join("\n");
    const r = importDxf(dxf, { units: "mm" });
    const poly = r.doc.entities.find((e) => e.kind === "polygon");
    expect(poly?.kind === "polygon" && poly.points).toHaveLength(4);
    if (poly?.kind === "polygon") expect(poly.points.some((p) => p.x === 0 && p.y === 0)).toBe(false);
  });
  test("a spline goes out as one SPLINE, and its cap is not read back as a shape", () => {
    const sp: Entity = { id: "s", layerId: "layer-1", kind: "spline", mode: "interpolated", closed: false, points: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }], style: { startEnding: "arrow" } };
    const dxf = exportDxf(docWith([sp]), {});
    expect(dxf.split(/\r?\n/)).not.toContain("SEQEND");
    const back = importDxf(dxf).doc.entities;
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ kind: "spline", mode: "interpolated", points: sp.kind === "spline" ? sp.points : [], style: { startEnding: "arrow" } });
  });
  test("degenerate records are skipped", () => {
    const dxf = ["0", "SECTION", "2", "ENTITIES", "0", "LWPOLYLINE", "8", "0", "90", "1", "70", "0", "10", "1", "20", "1", "0", "ELLIPSE", "8", "0", "10", "0", "20", "0", "11", "0", "21", "0", "40", "0.5", "0", "ENDSEC", "0", "EOF"].join("\n");
    const r = importDxf(dxf, { units: "mm" });
    expect(r.doc.entities).toHaveLength(0);
  });
  test("mirrored TEXT rotation is reflected", () => {
    const dxf = ["0", "SECTION", "2", "ENTITIES", "0", "TEXT", "8", "0", "10", "0", "20", "0", "40", "2", "1", "Hi", "50", "0", "210", "0", "220", "0", "230", "-1", "0", "ENDSEC", "0", "EOF"].join("\n");
    const t = importDxf(dxf, { units: "mm" }).doc.entities[0];
    expect(t.kind === "text" && Math.abs(t.rotation - Math.PI)).toBeLessThan(1e-9);
  });
});

describe("native JSON hardening", () => {
  test("bad groups, scale, units and standard are repaired", () => {
    const d = newDocument();
    d.entities = [{ ...L("a", 0, 0, 1, 1), groups: "oops" as unknown as string[], style: [] as unknown as Entity["style"] }];
    const raw = JSON.parse(serializeDocument(d));
    raw.document.layers[0].scale = null; // Infinity serialises to null
    raw.document.layers[0].lineWeight = -1;
    raw.document.layers[0].name = 5;
    raw.document.layers[0].visible = "yes";
    raw.document.units = "parsecs";
    raw.document.standard = "toString";
    const { doc } = parseDocument(JSON.stringify(raw));
    expect(doc.entities).toHaveLength(1);
    expect(doc.entities[0].groups).toBeUndefined();
    expect(doc.entities[0].style).toBeUndefined();
    expect(doc.layers[0].scale).toBe(1);
    expect(doc.layers[0].name).toBe("Layer");
    expect(doc.layers[0].visible).toBe(true);
    expect(doc.layers[0].locked).toBe(false);
    expect(doc.units).toBe("architectural");
    expect(doc.standard).toBe("ANSI");
  });
  test("dimension refs and textShift are sanitised", () => {
    const d = newDocument();
    const dim = { id: "d", layerId: "layer-1", kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], refs: [{ entityId: 1 }, { entityId: "x", handle: "a" }], linePoint: { x: 1, y: 1 }, textShift: { x: "a" } } as unknown as Entity;
    d.entities = [dim];
    const { doc } = parseDocument(serializeDocument(d));
    const e = doc.entities[0] as DimensionEntity;
    expect(e.refs[0]).toBeNull();
    expect(e.refs[1]).toEqual({ entityId: "x", handle: "a" });
    expect(e.textShift).toBeUndefined();
  });
});
