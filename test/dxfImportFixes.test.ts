// Importing real-world DXF: binary guard, meshes, units, paper space, colours, curved hatches, MTEXT, blocks.
import { describe, expect, test } from "bun:test";
import { aciToHex, dashOfLinetype, exportDxf, hexToAci, importDxf } from "../src/io/dxfCodec";
import { explodeChild } from "../src/state/symbols";
import type { Entity } from "../src/kernel/types";

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
const file = (opts: { header?: (string | number)[]; tables?: (string | number)[]; blocks?: (string | number)[]; entities?: (string | number)[] }) =>
  [opts.header ? section("HEADER", ...opts.header) : "", opts.tables ? section("TABLES", ...opts.tables) : "", opts.blocks ? section("BLOCKS", ...opts.blocks) : "", section("ENTITIES", ...(opts.entities ?? [])), raw(0, "EOF")].filter(Boolean).join("\n");
const units = (n: number, lunits?: number) => [9, "$INSUNITS", 70, n, ...(lunits === undefined ? [] : [9, "$LUNITS", 70, lunits])];
const rect = (w: number, h: number, layer = "0") => [0, "LWPOLYLINE", 8, layer, 90, 4, 70, 1, 10, 0, 20, 0, 10, w, 20, 0, 10, w, 20, h, 10, 0, 20, h];
const bbox = (es: Entity[]) => {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const e of es) if (e.kind === "polyline") for (const p of e.points) (xs.push(p.x), ys.push(p.y));
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};
const ents = (r: ReturnType<typeof importDxf>) => r.doc.entities;

describe("guards", () => {
  test("binary DXF throws an actionable error", () => {
    expect(() => importDxf("AutoCAD Binary DXF\r\n\x1a\x00junk")).toThrow(/ASCII DXF/);
  });
  test("polyface and polygon meshes are skipped with a warning", () => {
    const poly = (flags: number) => [0, "POLYLINE", 8, "0", 66, 1, 70, flags, 0, "VERTEX", 8, "0", 10, 0, 20, 0, 0, "VERTEX", 8, "0", 10, 1, 20, 0, 0, "VERTEX", 8, "0", 10, 1, 20, 1, 0, "SEQEND"];
    const r = importDxf(file({ header: units(4), entities: [...poly(64), ...poly(16), ...poly(0)] }));
    expect(ents(r)).toHaveLength(1);
    expect(r.warnings.join(" ")).toContain("2 3D mesh");
    expect(r.counts.POLYLINE).toBe(1);
  });
});

describe("units", () => {
  const mm = (code: number, lunits?: number, w = 1) => importDxf(file({ header: units(code, lunits), entities: rect(w, 0.5) }));
  test("table and display units", () => {
    expect(bbox(ents(mm(1, 4, 10))).w).toBeCloseTo(254, 6);
    expect(mm(1, 4).doc.units).toBe("architectural");
    expect(mm(1, 3).doc.units).toBe("engineering");
    expect(mm(1, 2).doc.units).toBe("inches");
    expect(bbox(ents(mm(2, 4, 10))).w).toBeCloseTo(3048, 6);
    expect(bbox(ents(mm(4, undefined, 1000))).w).toBeCloseTo(1000, 6);
    expect(mm(6, undefined, 1).doc.units).toBe("m");
    expect(bbox(ents(mm(6, undefined, 1))).w).toBeCloseTo(1000, 6);
    expect(bbox(ents(mm(10, undefined, 1))).w).toBeCloseTo(914.4, 6);
    expect(bbox(ents(mm(14, undefined, 1))).w).toBeCloseTo(100, 6);
    expect(bbox(ents(mm(7, undefined, 1))).w).toBeCloseTo(1e6, 3);
    expect(mm(4).unitsDetected).toBe(true);
  });
  test("unitless files report unitsDetected=false, and an override resolves them", () => {
    const text = file({ header: [...units(0), 9, "$MEASUREMENT", 70, 1], entities: rect(10, 5) });
    const r = importDxf(text);
    expect(r.unitsDetected).toBe(false);
    expect(r.measurement).toBe(1);
    const o = importDxf(text, { units: "cm" });
    expect(o.unitsDetected).toBe(true);
    expect(bbox(ents(o)).w).toBeCloseTo(100, 6);
    expect(importDxf(file({ entities: rect(1, 1) })).unitsDetected).toBe(false);
  });
  test("scale option sets every imported layer's scale", () => {
    const r = importDxf(file({ header: units(4), entities: rect(1, 1, "A") }), { scale: 50 });
    expect(r.doc.layers.every((l) => l.scale === 50)).toBe(true);
  });
});

describe("paper space", () => {
  const vp = (id: number, extra: (string | number)[] = []) => [0, "VIEWPORT", 8, "0", 67, 1, 410, "Sheet A", 10, 100, 20, 80, 40, 200, 41, 120, 69, id, 12, 5000, 22, 3000, 45, 6000, ...extra];
  test("paper-space entities stay off the model and make up a layout with its viewports", () => {
    const text = file({
      header: units(4),
      tables: [0, "TABLE", 2, "LAYER", 0, "LAYER", 2, "HIDE", 5, "2A", 70, 0, 62, 3, 0, "ENDTAB"],
      entities: [...rect(5000, 3000, "WALLS"), 0, "LINE", 8, "TB", 67, 1, 410, "Sheet A", 10, 0, 20, 0, 11, 297, 21, 210, ...vp(1), ...vp(2, [331, "2A"])],
    });
    const r = importDxf(text);
    expect(ents(r)).toHaveLength(1);
    expect(bbox(ents(r))).toEqual({ w: 5000, h: 3000 });
    expect(r.warnings).toEqual([]);
    const lay = r.doc.layouts!;
    expect(lay).toHaveLength(1);
    expect(lay[0].name).toBe("Sheet A");
    expect(lay[0].viewports).toHaveLength(1);
    expect(lay[0].entities).toMatchObject([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 297, y: 210 } }]);
    const v = lay[0].viewports[0];
    expect([v.x, v.y, v.w, v.h]).toEqual([0, 20, 200, 120]);
    expect([v.cx, v.cy]).toEqual([5000, 3000]);
    expect(v.scale).toBe(50);
    const hide = r.doc.layers.find((l) => l.name === "HIDE")!;
    expect(v.layerOverrides).toEqual({ [hide.id]: { frozen: true } });
  });
});

describe("visual style", () => {
  test("ACI palette", () => {
    expect(aciToHex(250)).toBe("#333333");
    expect(aciToHex(254)).toBe("#bebebe");
    expect(aciToHex(255)).toBe("#ffffff");
    expect(aciToHex(30)).toBe("#ff7f00");
    expect(aciToHex(11)).toBe("#ff7f7f");
    expect(aciToHex(12)).toBe("#a50000");
    expect(aciToHex(190)).toBe("#7f00ff");
    expect(aciToHex(0)).toBeUndefined();
    expect(hexToAci(aciToHex(152)!)).toBe(152);
    expect(hexToAci("#000000")).toBe(7);
  });
  test("layer and entity colours, lineweights and linetypes", () => {
    const text = file({
      tables: [0, "TABLE", 2, "LAYER", 0, "LAYER", 2, "L1", 70, 0, 62, 252, 6, "CENTERX2", 370, 35, 0, "LAYER", 2, "L2", 70, 0, 62, 1, 420, 1193046, 370, -3, 0, "ENDTAB"],
      entities: [0, "LINE", 8, "L1", 62, 254, 6, "HIDDEN2", 370, 25, 10, 0, 20, 0, 11, 1, 21, 0, 0, "LINE", 8, "L1", 62, 1, 420, 16711680, 370, -1, 6, "ACAD_ISO02W100", 10, 0, 20, 0, 11, 1, 21, 0, 0, "LINE", 8, "L1", 62, 0, 10, 0, 20, 0, 11, 1, 21, 0],
    });
    const r = importDxf(text, { units: "mm" });
    const l1 = r.doc.layers.find((l) => l.name === "L1")!;
    const l2 = r.doc.layers.find((l) => l.name === "L2")!;
    expect(l1.color).toBe("#696969");
    expect(l1.dash).toBe("center");
    expect(l1.lineWeight).toBe(0.35);
    expect(l2.color).toBe("#123456");
    expect(l2.lineWeight).toBeUndefined();
    const [a, b, c] = ents(r);
    expect(a.style).toEqual({ color: "#bebebe", dash: "hidden", penWeight: 0.25 });
    expect(b.style).toEqual({ color: "#ff0000", dash: "dashed" });
    expect(c.style).toBeUndefined();
  });
  test("linetype names", () => {
    const cases: [string, string | undefined][] = [["DASHED2", "dashed"], ["dashedx2", "dashed"], ["ACAD_ISO03W100", "dashed"], ["HIDDENX2", "hidden"], ["CENTER2", "center"], ["ACAD_ISO08W100", "center"], ["DOT2", "dotted"], ["ACAD_ISO07W100", "dotted"], ["DASHDOT2", "dashdot"], ["PHANTOM", "dashdot"], ["BORDERX2", "dashdot"], ["DIVIDE", "dashdot"], ["ACAD_ISO10W100", "dashdot"], ["CONTINUOUS", undefined], ["BYLAYER", undefined], ["", undefined]];
    for (const [n, want] of cases) expect(dashOfLinetype(n)).toBe(want);
  });
  test("entity pen weight survives an export", () => {
    const r = importDxf(file({ header: units(4), entities: [0, "LINE", 8, "0", 370, 50, 10, 0, 20, 0, 11, 9, 21, 0] }));
    const back = importDxf(exportDxf(r.doc, {}));
    expect(ents(back)[0].style?.penWeight).toBe(0.5);
  });
});

describe("curved hatches", () => {
  const hatch = (body: (string | number)[]) => file({ header: units(4), entities: [0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, ...body, 97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0] });
  const ring = (r: ReturnType<typeof importDxf>) => (ents(r)[0] as Extract<Entity, { kind: "polygon" }>).points;
  test("polyline boundary with bulges is tessellated", () => {
    // A half-circle (bulge 1) over a 10 mm chord, closed by a straight edge.
    const r = importDxf(hatch([92, 3, 72, 1, 73, 1, 93, 2, 10, 0, 20, 0, 42, 1, 10, 10, 20, 0, 42, 0]));
    const pts = ring(r);
    expect(pts.length).toBeGreaterThan(8);
    for (const p of pts) expect(Math.hypot(p.x - 5, p.y)).toBeCloseTo(5, 6);
  });
  test("ellipse edge", () => {
    const r = importDxf(hatch([92, 1, 93, 1, 72, 3, 10, 0, 20, 0, 11, 10, 21, 0, 40, 0.5, 50, 0, 51, 360, 73, 1]));
    const pts = ring(r);
    expect(pts.length).toBeGreaterThan(24);
    for (const p of pts) expect((p.x / 10) ** 2 + (p.y / 5) ** 2).toBeCloseTo(1, 6);
  });
  test("spline edge between a line and an arc is flattened", () => {
    const r = importDxf(hatch([92, 1, 93, 2, 72, 4, 94, 2, 73, 0, 74, 0, 95, 6, 96, 3, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 10, 0, 20, 0, 10, 5, 20, 8, 10, 10, 20, 0, 72, 1, 10, 10, 20, 0, 11, 0, 21, 0]));
    const pts = ring(r);
    expect(pts.length).toBeGreaterThan(6);
    const peak = Math.max(...pts.map((p) => p.y));
    expect(peak).toBeCloseTo(4, 1); // quadratic Bezier apex = half the control height
  });
});

describe("annotations", () => {
  const dim = (ang: number, p2: [number, number]) => file({ header: units(4), entities: [0, "DIMENSION", 8, "0", 2, "*D1", 70, 0, 10, 0, 20, 5, 13, 0, 23, 0, 14, p2[0], 24, p2[1], 50, ang] });
  test("rotated linear dimensions do not collapse to horizontal", () => {
    const rot = importDxf(dim(37, [10, 0]));
    expect(ents(rot).some((e) => e.kind === "dimension" && e.dimType === "horizontal")).toBe(false);
    const along = Math.atan2(7.5355, 10) * 180 / Math.PI; // p1 -> p2 direction
    const aligned = importDxf(dim(along, [10, 7.5355]));
    expect((ents(aligned)[0] as { dimType: string }).dimType).toBe("aligned");
    expect((ents(importDxf(dim(0, [10, 0])))[0] as { dimType: string }).dimType).toBe("horizontal");
    expect((ents(importDxf(dim(90, [10, 0])))[0] as { dimType: string }).dimType).toBe("vertical");
  });
  test("a rotated dimension with a block draws from the block", () => {
    const r = importDxf(
      file({ header: units(4), blocks: [0, "BLOCK", 2, "*D1", 70, 1, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 3, 21, 4, 0, "ENDBLK"], entities: [0, "DIMENSION", 8, "0", 2, "*D1", 70, 0, 10, 0, 20, 5, 13, 0, 23, 0, 14, 10, 24, 0, 50, 37] }),
    );
    expect(ents(r).map((e) => e.kind)).toEqual(["line"]);
  });
  test("multi-line MTEXT is one text entity with clean text", () => {
    const r = importDxf(file({ header: units(4), entities: [0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 71, 1, 50, 30, 1, "{\\fArial|b1;Line one}\\P\\H2x;Two\\~words\\PBrace \\{x\\} and \\\\ \\C1;red\\L\\lunder"] }));
    expect(ents(r)).toHaveLength(1);
    const t = ents(r)[0] as Extract<Entity, { kind: "text" }>;
    expect(t.text).toBe("Line one\nTwo words\nBrace {x} and \\ redunder");
    expect(t.rotation).toBeCloseTo(Math.PI / 6, 9);
  });
  test("LEADER, 3DFACE, TRACE import cleanly; POINT is left out quietly", () => {
    const r = importDxf(
      file({
        header: units(4),
        entities: [
          0, "LEADER", 8, "0", 71, 1, 76, 3, 10, 0, 20, 0, 10, 5, 20, 5, 10, 9, 20, 5,
          0, "3DFACE", 8, "0", 10, 0, 20, 0, 11, 4, 21, 0, 12, 4, 22, 3, 13, 4, 23, 3,
          0, "3DFACE", 8, "0", 10, 0, 20, 0, 11, 4, 21, 0, 12, 4, 22, 3, 13, 0, 23, 3,
          0, "TRACE", 8, "0", 10, 0, 20, 0, 11, 2, 21, 0, 12, 0, 22, 1, 13, 2, 23, 1,
          0, "POINT", 8, "0", 10, 3, 20, 3,
        ],
      }),
    );
    expect(r.warnings).toEqual([]);
    const [lead, tri, quad, trace] = ents(r) as Extract<Entity, { kind: "polyline" }>[];
    expect(ents(r)).toHaveLength(4);
    expect(trace).toMatchObject({ kind: "polygon", style: { fill: "solid" } }); // filled, as SOLID is
    expect(lead.closed).toBe(false);
    expect(lead.style?.startEnding).toBe("arrow");
    expect(lead.points).toHaveLength(3);
    expect(tri.points).toHaveLength(3);
    expect(quad.points).toHaveLength(4);
    expect(quad.points[3]).toEqual({ x: 0, y: 3 });
    expect(trace.points.map((p) => [p.x, p.y])).toEqual([[0, 0], [2, 0], [2, 1], [0, 1]]);
  });
  test("a basic MLEADER gives an arrowed polyline and its text", () => {
    const r = importDxf(file({ header: units(4), entities: [0, "MLEADER", 8, "0", 302, "LEADER{", 304, "LEADER_LINE{", 10, 9, 20, 5, 30, 0, 10, 5, 20, 5, 30, 0, 305, "}", 303, "}", 304, "Note A", 12, 10, 22, 5, 140, 2.5] }));
    const [line, text] = ents(r) as [Extract<Entity, { kind: "polyline" }>, Extract<Entity, { kind: "text" }>];
    expect(line.points[0]).toEqual({ x: 5, y: 5 });
    expect(line.style?.startEnding).toBe("arrow");
    expect(text.text).toBe("Note A");
    expect(r.warnings).toEqual([]);
  });
  test("a LEADER without arrowheads has no ending", () => {
    const r = importDxf(file({ header: units(4), entities: [0, "LEADER", 8, "0", 71, 0, 10, 0, 20, 0, 10, 5, 20, 5] }));
    expect(ents(r)[0].style?.startEnding).toBeUndefined();
  });
});

describe("blocks", () => {
  const blk = [0, "BLOCK", 2, "B", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 62, 0, 10, 0, 20, 0, 11, 1, 21, 0, 0, "ATTDEF", 8, "0", 10, 0, 20, 0, 40, 1, 1, "x", 2, "TAG", 0, "ENDBLK"];
  test("MINSERT array lands on a rotated grid", () => {
    const r = importDxf(file({ header: units(4), blocks: blk, entities: [0, "INSERT", 8, "0", 2, "B", 10, 100, 20, 200, 41, 2, 42, 2, 50, 90, 70, 2, 71, 3, 44, 10, 45, 20] }));
    const syms = ents(r).filter((e) => e.kind === "symbol") as Extract<Entity, { kind: "symbol" }>[];
    expect(syms).toHaveLength(6);
    expect(new Set(syms.map((s) => s.id)).size).toBe(6);
    // Rotated 90 degrees: a column step runs along +y, a row step along -x.
    const at = (c: number, rw: number) => ({ x: 100 - rw * 20, y: 200 + c * 10 });
    for (let rw = 0; rw < 3; rw++) for (let c = 0; c < 2; c++) {
      const want = at(c, rw);
      expect(syms.some((s) => Math.abs(s.position.x - want.x) < 1e-9 && Math.abs(s.position.y - want.y) < 1e-9)).toBe(true);
    }
    expect(syms.every((s) => s.scaleX === 2 && Math.abs(s.rotation - Math.PI / 2) < 1e-9)).toBe(true);
    expect(r.warnings).toEqual([]);
  });
  test("visible ATTRIBs become text; invisible ones do not", () => {
    const att = (flags: number, value: string, y: number) => [0, "ATTRIB", 8, "NOTES", 62, 1, 10, 5, 20, y, 40, 2, 1, value, 2, "TAG", 70, flags, 50, 0];
    const r = importDxf(file({ header: units(4), blocks: blk, entities: [0, "INSERT", 8, "0", 66, 1, 2, "B", 10, 0, 20, 0, ...att(0, "Room 1", 5), ...att(1, "hidden", 6), ...att(0, "Door", 7), 0, "SEQEND", 8, "0"] }));
    const texts = ents(r).filter((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>[];
    expect(texts.map((t) => t.text)).toEqual(["Room 1", "Door"]);
    expect(texts[0].style?.color).toBe("#ff0000");
    expect(r.doc.layers.find((l) => l.id === texts[0].layerId)!.name).toBe("NOTES");
    expect(r.counts.ATTRIB).toBe(2);
    expect(r.warnings).toEqual([]);
  });
  test("ByBlock / layer 0 children carry no colour, so an exploded insert takes the instance's layer and colour", () => {
    const r = importDxf(file({ header: units(4), blocks: blk, entities: [0, "INSERT", 8, "WALLS", 62, 3, 2, "B", 10, 10, 20, 0] }));
    const sym = r.doc.symbols.find((s) => s.name === "B")!;
    expect(sym.entities).toHaveLength(1);
    expect(sym.entities[0].style?.color).toBeUndefined();
    const inst = ents(r)[0] as Extract<Entity, { kind: "symbol" }>;
    expect(inst.style?.color).toBe("#00ff00");
    const T = { a: 1, b: 0, c: 0, d: 1, e: 10, f: 0 } as never;
    const out = explodeChild(sym.entities[0], T, 1, 1, 0, () => "n1", inst.layerId, 0, { doc: r.doc });
    expect(out[0].layerId).toBe(inst.layerId);
    expect(out[0].style?.color).toBeUndefined();
    expect(r.warnings).toEqual([]);
  });
});

describe("restored layer names", () => {
  const layerRec = (dxfName: string, tagName: string) => [0, "LAYER", 2, dxfName, 70, 0, 62, 7, 6, "CONTINUOUS", 1001, "TEMARICAD", 1000, `name=${tagName}`];
  test("colliding TEMARICAD name= tags are made unique, case-insensitively", () => {
    const r = importDxf(file({ header: units(4), tables: [0, "TABLE", 2, "LAYER", ...layerRec("L1", "Walls"), ...layerRec("L2", "walls"), 0, "LAYER", 2, "Walls", 70, 0, 62, 7, 6, "CONTINUOUS", 0, "ENDTAB"], entities: [] }));
    const names = r.doc.layers.map((l) => l.name);
    expect(new Set(names.map((n) => n.toUpperCase())).size).toBe(names.length);
    expect(names).toContain("Walls");
    expect(names).toContain("Walls (2)");
    expect(names).toContain("walls (3)");
  });
});
