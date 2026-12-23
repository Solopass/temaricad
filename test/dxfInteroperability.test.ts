// DXF fidelity proof: hand-built fixtures that mimic what AutoCAD, BricsCAD, QCAD, LibreCAD, Rhino, Fusion 360 and Revit write,
// checked for exact size, separation of paper space, visual style, curves, blocks, merge, and a full edit + export round trip.
// The fixtures are built here, not exported from real programs; real-world files would make this suite stronger.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { run } from "../src/cli/run";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { serializeDocument } from "../src/io/nativeJson";
import { EntityIndex, snap, type Entity, type Modifiers } from "../src/kernel";

type V = string | number;
const raw = (...v: V[]) => v.map(String).join("\n");
const section = (name: string, body: V[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
const dxf = (o: { header?: V[]; tables?: V[]; blocks?: V[]; entities?: V[] }) =>
  [o.header ? section("HEADER", o.header) : "", o.tables ? section("TABLES", o.tables) : "", o.blocks ? section("BLOCKS", o.blocks) : "", section("ENTITIES", o.entities ?? []), raw(0, "EOF")].filter(Boolean).join("\n");
const hdr = (insunits: number, lunits?: number): V[] => [9, "$INSUNITS", 70, insunits, ...(lunits === undefined ? [] : [9, "$LUNITS", 70, lunits])];
const rect = (w: number, h: number, layer = "REF", extra: V[] = []): V[] => [0, "LWPOLYLINE", 8, layer, ...extra, 90, 4, 70, 1, 10, 0, 20, 0, 10, w, 20, 0, 10, w, 20, h, 10, 0, 20, h];
const line = (x1: number, y1: number, x2: number, y2: number, layer = "0", extra: V[] = []): V[] => [0, "LINE", 8, layer, ...extra, 10, x1, 20, y1, 11, x2, 21, y2];
const ok = <T>(e: ReturnType<typeof execute>) => {
  if (!e.ok) throw new Error(`${e.command}: ${e.error.message}`);
  return e.data as T;
};
const load = (text: string, args: Record<string, unknown> = {}) => {
  const s = new Session(newDocument());
  ok(execute(s, "import.dxf", { text, ...args }));
  return s;
};
const TOL = 1e-4;

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "dxf-proof-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("units and extents", () => {
  // The same 3048 x 1524 mm (10'-0" x 5'-0") reference rectangle, in each unit system a CAD program may write.
  const cases: { name: string; header: V[]; w: number; h: number; units: string; detected: boolean }[] = [
    { name: "inches, architectural display", header: hdr(1, 4), w: 120, h: 60, units: "architectural", detected: true },
    { name: "inches, decimal display", header: hdr(1, 2), w: 120, h: 60, units: "inches", detected: true },
    { name: "inches, engineering display", header: hdr(1, 3), w: 120, h: 60, units: "engineering", detected: true },
    { name: "feet", header: hdr(2), w: 10, h: 5, units: "engineering", detected: true },
    { name: "millimetres", header: hdr(4), w: 3048, h: 1524, units: "mm", detected: true },
    { name: "centimetres", header: hdr(5), w: 304.8, h: 152.4, units: "cm", detected: true },
    { name: "metres", header: hdr(6), w: 3.048, h: 1.524, units: "m", detected: true },
    { name: "yards", header: hdr(10), w: 3048 / 914.4, h: 1524 / 914.4, units: "m", detected: true },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const r = importDxf(dxf({ header: c.header, entities: rect(c.w, c.h) }));
      expect(r.unitsDetected).toBe(c.detected);
      expect(r.doc.units).toBe(c.units as never);
      const s = load(dxf({ header: c.header, entities: rect(c.w, c.h) }));
      const bb = ok<{ width: { mm: number }; height: { mm: number } }>(execute(s, "bbox"));
      expect(Math.abs(bb.width.mm - 3048)).toBeLessThan(TOL);
      expect(Math.abs(bb.height.mm - 1524)).toBeLessThan(TOL);
      const m = ok<{ perimeter: { mm: number }; area: { mm2: number } }>(execute(s, "measure", { id: s.doc.entities[0].id }));
      expect(Math.abs(m.perimeter.mm - 9144)).toBeLessThan(TOL);
      expect(Math.abs(m.area.mm2 - 3048 * 1524)).toBeLessThan(TOL * 3048 * 1524 * 1e-3);
      const d = ok<{ distance: { mm: number } }>(execute(s, "measure", { from: [0, 0], to: [3048, 0] }));
      expect(Math.abs(d.distance.mm - 3048)).toBeLessThan(TOL);
    });
  }
  test("unitless files are flagged, and an explicit units override sizes them", () => {
    const text = dxf({ header: hdr(0), entities: rect(1000, 500) });
    const r = importDxf(text);
    expect(r.unitsDetected).toBe(false);
    expect(r.warnings.join(" ")).toContain("units");
    for (const [units, mm] of [["mm", 1], ["cm", 10], ["m", 1000], ["inches", 25.4], ["feet", 304.8]] as const) {
      const s = load(text, { units });
      const bb = ok<{ width: { mm: number } }>(execute(s, "bbox"));
      expect(Math.abs(bb.width.mm - 1000 * mm)).toBeLessThan(TOL);
      expect(ok<{ unitsDetected: boolean }>(execute(new Session(newDocument()), "import.dxf", { text, units })).unitsDetected).toBe(true);
    }
  });
});

describe("paper space", () => {
  const vp = (id: number, name: string, extra: V[] = []): V[] => [0, "VIEWPORT", 8, "VPORTS", 67, 1, 410, name, 10, 148.5, 20, 105, 40, 200, 41, 120, 69, id, 12, 5000, 22, 2500, 45, 6000, ...extra];
  const text = dxf({
    header: hdr(4),
    tables: [0, "TABLE", 2, "LAYER", 0, "LAYER", 2, "FURN", 5, "1F", 70, 0, 62, 5, 0, "ENDTAB"],
    entities: [
      ...rect(10000, 5000, "WALLS", [67, 0]),
      ...line(0, 2500, 10000, 2500, "WALLS"),
      ...rect(420, 297, "TITLEBLOCK", [67, 1, 410, "A3"]),
      ...line(10, 10, 410, 10, "TITLEBLOCK", [67, 1, 410, "A3"]),
      0, "TEXT", 8, "TITLEBLOCK", 67, 1, 410, "A3", 10, 20, 20, 20, 40, 5, 1, "PROJECT",
      ...vp(1, "A3"),
      ...vp(2, "A3", [331, "1F"]),
    ],
  });
  test("model bbox holds only model-space geometry", () => {
    const s = load(text);
    expect(s.doc.entities).toHaveLength(2);
    const bb = ok<{ bbox: number[] }>(execute(s, "bbox"));
    expect(bb.bbox).toEqual([0, 0, 10000, 5000]);
    expect(importDxf(text).warnings).toEqual([]);
  });
  test("the viewport becomes a layout window with the right scale and centre", () => {
    const r = importDxf(text);
    expect(r.doc.layouts).toHaveLength(1);
    const [l] = r.doc.layouts!;
    expect(l.name).toBe("A3");
    expect(l.viewports).toHaveLength(1); // the id-1 overall viewport is not a window
    const v = l.viewports[0];
    expect(v.scale).toBeCloseTo(6000 / 120, 9);
    expect([v.cx, v.cy]).toEqual([5000, 2500]);
    expect([v.x, v.y, v.w, v.h]).toEqual([48.5, 45, 200, 120]);
    expect(v.layerOverrides).toEqual({ [r.doc.layers.find((x) => x.name === "FURN")!.id]: { frozen: true } });
    // The layout is usable: it lists and plots.
    const s = load(text);
    expect(ok<{ layouts: unknown[] }>(execute(s, "layout.list")).layouts).toHaveLength(1);
  });
});

describe("visual style parity", () => {
  const text = dxf({
    header: hdr(4),
    tables: [
      0, "TABLE", 2, "LAYER",
      0, "LAYER", 2, "A-WALL", 70, 0, 62, 252, 6, "CENTERX2", 370, 50,
      0, "LAYER", 2, "A-GLAZ", 70, 0, 62, 4, 420, 11141375, 6, "ACAD_ISO02W100", 370, 25,
      0, "LAYER", 2, "A-OFF", 70, 1, 62, -30, 6, "HIDDEN2", 370, -3,
      0, "ENDTAB",
    ],
    entities: [
      ...line(0, 0, 1, 0, "A-WALL", [62, 250]),
      ...line(0, 1, 1, 1, "A-WALL", [62, 254, 6, "HIDDEN2", 370, 35]),
      ...line(0, 2, 1, 2, "A-WALL", [62, 5, 420, 16777215, 6, "DASHED2"]),
      ...line(0, 3, 1, 3, "A-GLAZ", [62, 256, 6, "BYLAYER"]),
      ...line(0, 4, 1, 4, "A-GLAZ", [62, 0, 6, "BYBLOCK", 370, -2]),
    ],
  });
  const r = importDxf(text);
  const layer = (n: string) => r.doc.layers.find((l) => l.name === n)!;
  test("layers", () => {
    expect(layer("A-WALL")).toMatchObject({ color: "#696969", dash: "center", lineWeight: 0.5, visible: true });
    expect(layer("A-GLAZ")).toMatchObject({ color: "#aa00ff", dash: "dashed", lineWeight: 0.25 });
    expect(layer("A-OFF")).toMatchObject({ visible: false, frozen: true, color: "#ff7f00", dash: "hidden" });
    expect(layer("A-OFF").lineWeight).toBeUndefined();
  });
  test("entities", () => {
    const [a, b, c, d, e] = r.doc.entities;
    expect(a.style).toEqual({ color: "#333333" });
    expect(b.style).toEqual({ color: "#bebebe", dash: "hidden", penWeight: 0.35 });
    expect(c.style).toEqual({ color: "#ffffff", dash: "dashed" }); // true colour beats the index
    expect(d.style).toBeUndefined(); // ByLayer
    expect(e.style).toBeUndefined(); // ByBlock, lineweight ByBlock
    expect(r.warnings).toEqual([]);
  });
  test("a style survives export and re-import", () => {
    const back = importDxf(exportDxf(r.doc, {}));
    expect(back.doc.entities.map((x) => x.style?.penWeight)).toEqual([undefined, 0.35, undefined, undefined, undefined]);
    expect(back.doc.entities[1].style?.dash).toBe("hidden");
    expect(back.doc.layers.find((l) => l.name === "A-WALL")).toMatchObject({ dash: "center", lineWeight: 0.5 });
  });
});

describe("curved hatches and annotations", () => {
  const hatch = (loops: V[]): V[] => [0, "HATCH", 8, "H", 2, "SOLID", 70, 1, 91, 1, ...loops, 97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0];
  const polygonOf = (e: Entity) => (e as Extract<Entity, { kind: "polygon" }>).points;
  test("bulged polyline, ellipse and spline edges flatten to curves, not chords", () => {
    const bulged = importDxf(dxf({ header: hdr(4), entities: hatch([92, 3, 72, 1, 73, 1, 93, 2, 10, 0, 20, 0, 42, 1, 10, 100, 20, 0, 42, 0]) }));
    const pts = polygonOf(bulged.doc.entities[0]);
    expect(pts.length).toBeGreaterThanOrEqual(19);
    expect(pts.every((p) => Math.abs(Math.hypot(p.x - 50, p.y) - 50) < 1e-6)).toBe(true);
    const ell = importDxf(dxf({ header: hdr(4), entities: hatch([92, 1, 93, 1, 72, 3, 10, 0, 20, 0, 11, 100, 21, 0, 40, 0.4, 50, 0, 51, 360, 73, 1]) }));
    expect(polygonOf(ell.doc.entities[0]).every((p) => Math.abs((p.x / 100) ** 2 + (p.y / 40) ** 2 - 1) < 1e-9)).toBe(true);
    const spl = importDxf(dxf({ header: hdr(4), entities: hatch([92, 1, 93, 2, 72, 4, 94, 2, 73, 0, 74, 0, 95, 6, 96, 3, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 10, 0, 20, 0, 10, 50, 20, 80, 10, 100, 20, 0, 72, 1, 10, 100, 20, 0, 11, 0, 21, 0]) }));
    const sp = polygonOf(spl.doc.entities[0]);
    expect(sp.length).toBeGreaterThan(8);
    expect(Math.max(...sp.map((p) => p.y))).toBeCloseTo(40, 0);
    for (const r of [bulged, ell, spl]) expect(r.warnings).toEqual([]);
  });
  test("a 37-degree rotated dimension is not a horizontal one", () => {
    const text = dxf({ header: hdr(4), blocks: [0, "BLOCK", 2, "*D3", 70, 1, 10, 0, 20, 0, ...line(0, 0, 80, 60, "0"), 0, "ENDBLK"], entities: [0, "DIMENSION", 8, "0", 2, "*D3", 70, 0, 10, 0, 20, 5, 13, 0, 23, 0, 14, 100, 24, 0, 50, 37] });
    const r = importDxf(text);
    expect(r.doc.entities.some((e) => e.kind === "dimension")).toBe(false);
    expect(r.doc.entities.map((e) => e.kind)).toEqual(["line"]);
  });
  test("multi-line MTEXT is one clean text entity", () => {
    const r = importDxf(dxf({ header: hdr(4), entities: [0, "MTEXT", 8, "TEXT", 10, 0, 20, 0, 40, 2.5, 71, 1, 1, "{\\fArial|b0|i0;Room}\\PArea:\\~12\\H2x;m2\\P\\C3;Done"] }));
    expect(r.doc.entities).toHaveLength(1);
    expect((r.doc.entities[0] as Extract<Entity, { kind: "text" }>).text).toBe("Room\nArea: 12m2\nDone");
  });
  test("LEADER, 3DFACE and TRACE import with no warnings", () => {
    const r = importDxf(dxf({ header: hdr(4), entities: [0, "LEADER", 8, "0", 71, 1, 76, 2, 10, 0, 20, 0, 10, 20, 20, 10, 0, "3DFACE", 8, "0", 10, 0, 20, 0, 11, 9, 21, 0, 12, 9, 22, 4, 13, 9, 23, 4, 0, "TRACE", 8, "0", 10, 0, 20, 0, 11, 5, 21, 0, 12, 0, 22, 2, 13, 5, 23, 2] }));
    expect(r.warnings).toEqual([]);
    const [lead, face, trace] = r.doc.entities as Extract<Entity, { kind: "polyline" }>[];
    expect(lead.style?.startEnding).toBe("arrow");
    expect(face.points).toHaveLength(3);
    expect(trace).toMatchObject({ kind: "polygon", style: { fill: "solid" } });
    expect(trace.points).toHaveLength(4);
  });
});

describe("blocks", () => {
  const blk: V[] = [0, "BLOCK", 2, "CHAIR", 70, 0, 10, 0, 20, 0, ...line(0, 0, 400, 0, "0", [62, 0]), ...line(0, 0, 0, 400, "0"), 0, "ATTDEF", 8, "0", 10, 0, 20, 0, 40, 50, 1, "?", 2, "TAG", 70, 0, 0, "ENDBLK"];
  const text = dxf({
    header: hdr(4),
    blocks: blk,
    entities: [
      0, "INSERT", 8, "FURN", 62, 1, 2, "CHAIR", 10, 1000, 20, 1000, 50, 90, 70, 2, 71, 3, 44, 600, 45, 700,
      0, "INSERT", 8, "FURN", 66, 1, 2, "CHAIR", 10, 5000, 20, 0,
      0, "ATTRIB", 8, "TAGS", 62, 3, 10, 5000, 20, 500, 40, 80, 1, "Chair A", 2, "TAG", 70, 0,
      0, "ATTRIB", 8, "TAGS", 10, 5000, 20, 600, 40, 80, 1, "secret", 2, "NOTE", 70, 1,
      0, "SEQEND", 8, "FURN",
    ],
  });
  const s = load(text);
  test("MINSERT lands on the rotated grid; ATTRIBs are visible-only text", () => {
    const syms = s.doc.entities.filter((e) => e.kind === "symbol") as Extract<Entity, { kind: "symbol" }>[];
    expect(syms).toHaveLength(7);
    const grid = syms.filter((x) => x.position.x !== 5000);
    const got = grid.map((x) => `${Math.round(x.position.x)},${Math.round(x.position.y)}`).sort();
    const want: string[] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) want.push(`${Math.round(1000 - r * 700)},${Math.round(1000 + c * 600)}`);
    expect(got).toEqual(want.sort());
    const texts = s.doc.entities.filter((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>[];
    expect(texts.map((t) => t.text)).toEqual(["Chair A"]);
    expect(s.doc.layers.find((l) => l.id === texts[0].layerId)!.name).toBe("TAGS");
    expect(importDxf(text).warnings).toEqual([]);
  });
  test("exploding an insert hands its layer and colour to the contents", () => {
    const inst = s.doc.entities.find((e) => e.kind === "symbol")!;
    ok(execute(s, "symbol.explode", { ids: [inst.id] }));
    const parts = s.doc.entities.filter((e) => e.kind === "line");
    expect(parts).toHaveLength(2);
    expect(parts.every((p) => p.layerId === inst.layerId)).toBe(true);
    expect(parts.every((p) => p.style?.color === undefined)).toBe(true);
  });
});

describe("guardrails", () => {
  test("binary DXF is refused with ASCII-DXF advice, through the registry too", () => {
    expect(() => importDxf("AutoCAD Binary DXF\r\n\x1a\x00\x00")).toThrow(/ASCII DXF/);
    const e = execute(new Session(newDocument()), "import.dxf", { text: "AutoCAD Binary DXF\r\n\x1a\x00" });
    expect(e.ok).toBe(false);
  });
  test("3D meshes are skipped, 2D geometry around them is kept", () => {
    const mesh = (flags: number): V[] => [0, "POLYLINE", 8, "0", 66, 1, 70, flags, 0, "VERTEX", 8, "0", 10, 0, 20, 0, 30, 5, 0, "VERTEX", 8, "0", 10, 9, 20, 0, 30, 5, 0, "VERTEX", 8, "0", 10, 9, 20, 9, 30, 9, 0, "SEQEND"];
    const r = importDxf(dxf({ header: hdr(4), entities: [...mesh(64), ...line(0, 0, 5, 0), ...mesh(16)] }));
    expect(r.doc.entities.map((e) => e.kind)).toEqual(["line"]);
    expect(r.warnings.join(" ")).toContain("2 3D mesh");
  });
});

describe("merge import", () => {
  const sample = dxf({ header: hdr(4), blocks: [0, "BLOCK", 2, "B", 70, 0, 10, 0, 20, 0, ...line(0, 0, 1, 0), 0, "ENDBLK"], entities: [...line(0, 0, 100, 0, "WALLS"), ...rect(50, 50, "WALLS"), 0, "INSERT", 8, "FURN", 2, "B", 10, 5, 20, 5] });
  test("into a non-empty .tcad through the CLI: prefixed layers, intact originals, one undo restores the file", () => {
    const f = join(dir, "merge.tcad");
    const s = new Session(newDocument());
    s.doc.units = "mm";
    ok(execute(s, "draw.line", { id: "mine", from: [0, 0], to: [10, 10] }));
    writeFileSync(f, serializeDocument(s.doc));
    const before = readFileSync(f, "utf8");
    const r = run(["import.dxf", f, "--args", JSON.stringify({ text: sample, merge: true, prefix: "site" })]);
    expect(r.code).toBe(0);
    const read = () => JSON.parse(readFileSync(f, "utf8")).document;
    const doc = read();
    expect(doc.entities[0].id).toBe("mine");
    expect(doc.entities).toHaveLength(4);
    expect(doc.layers.map((l: { name: string }) => l.name)).toContain("site / WALLS");
    expect(new Set(doc.entities.map((e: { id: string }) => e.id)).size).toBe(4);
    const u = run(["undo", f]);
    expect(u.code).toBe(0);
    expect(read().entities).toHaveLength(1);
    expect(read().layers.map((l: { name: string }) => l.name)).toEqual(JSON.parse(before).document.layers.map((l: { name: string }) => l.name));
  });
  test("in memory: one undo restores the exact document", () => {
    const s = new Session(newDocument());
    ok(execute(s, "draw.line", { id: "mine", from: [0, 0], to: [10, 10] }));
    const before = JSON.stringify(s.doc);
    ok(execute(s, "import.dxf", { text: sample, merge: true }));
    expect(s.doc.entities.length).toBe(4);
    s.undo();
    expect(JSON.stringify(s.doc)).toBe(before);
  });
});

describe("end-to-end: import, keep drafting, export, re-import", () => {
  const external = dxf({
    header: [...hdr(4), 9, "$LUNITS", 70, 2],
    tables: [0, "TABLE", 2, "LAYER", 0, "LAYER", 2, "A-WALL", 70, 0, 62, 7, 0, "LAYER", 2, "A-ANNO", 70, 0, 62, 1, 370, 18, 0, "LAYER", 2, "A-DOOR", 70, 0, 62, 3, 6, "DASHED", 0, "ENDTAB"],
    entities: [
      ...line(0, 0, 6000, 0, "A-WALL"),
      ...line(6000, 0, 6000, 4000, "A-WALL"),
      ...line(0, 4000, 6000, 4000, "A-WALL"),
      ...line(0, 0, 0, 3000, "A-WALL"), // stops short of the top wall
      ...line(-500, 2000, 3000, 2000, "A-DOOR"), // a cutter that crosses the left wall
      0, "CIRCLE", 8, "A-DOOR", 10, 3000, 20, 2000, 40, 450,
      0, "TEXT", 8, "A-ANNO", 10, 100, 20, 100, 40, 150, 1, "LIVING",
    ],
  });
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  const all: Modifiers = { endpoint: true, midpoint: true, center: true, quadrant: true, intersection: true, perpendicular: false, tangent: false, nearest: false, insertion: true };

  test("edit, render and round-trip with no drift", () => {
    const s = load(external);
    const ids = s.doc.entities.filter((e) => e.kind === "line").map((e) => e.id);
    const [bottom, , top, left, cutter] = ids;
    expect(s.doc.layers.map((l) => l.name).sort()).toEqual(["0", "A-ANNO", "A-DOOR", "A-WALL"]);

    // Snap to an imported endpoint, like a cursor near the corner would.
    const sn = snap({ x: 6010, y: 10 }, new EntityIndex(s.doc.entities, undefined), { modifiers: all, tolerance: 30 });
    expect(sn.kind).toBe("endpoint");
    expect(near(sn.point, { x: 6000, y: 0 })).toBeLessThan(1e-9);

    // Trim the left wall at the cutter, and extend it up to the top wall's line.
    ok(execute(s, "trim", { id: left, at: [0, 1000], cutters: [cutter] }));
    ok(execute(s, "extend", { id: left, at: [0, 3000], boundaries: [top] }));
    const lefts = s.doc.entities.filter((e) => e.kind === "line" && Math.abs(e.a.x) < 1e-6 && Math.abs(e.b.x) < 1e-6) as Extract<Entity, { kind: "line" }>[];
    expect(Math.max(...lefts.flatMap((l) => [l.a.y, l.b.y]))).toBeCloseTo(4000, 6);

    // A new wall from the snapped corner, and an associative dimension attached to imported geometry.
    ok(execute(s, "draw.wall", { id: "new-wall", from: [sn.point.x, sn.point.y], to: [9000, 0], thickness: 200 }));
    ok(execute(s, "draw.dim", { id: "new-dim", type: "horizontal", from: [0, 0], to: [6000, 0], offset: 500, attach: [bottom, bottom] }));
    const dim = s.doc.entities.find((e) => e.id === "new-dim") as Extract<Entity, { kind: "dimension" }>;
    expect(dim.refs.some(Boolean)).toBe(true);

    // Renders: SVG through the registry, PNG through the CLI.
    const svg = ok<{ content: string }>(execute(s, "export.svg"));
    expect(svg.content.length).toBeGreaterThan(1000);
    expect(svg.content).toContain("<svg");
    const f = join(dir, "e2e.tcad");
    writeFileSync(f, serializeDocument(s.doc));
    const png = join(dir, "e2e.png");
    expect(run(["export.png", f, "--width", "800", "--out", png]).code).toBe(0);
    expect(existsSync(png)).toBe(true);
    const bytes = readFileSync(png);
    expect(bytes.length).toBeGreaterThan(500);
    expect([...bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);

    // Export -> re-import: coordinates, units, layers and the continuation edits all come back.
    const back = importDxf(exportDxf(s.doc, s.index.ctx ?? {}));
    expect(back.warnings).toEqual([]);
    expect(back.doc.units).toBe(s.doc.units);
    expect(back.doc.layers.map((l) => l.name).sort()).toEqual(s.doc.layers.map((l) => l.name).sort());
    const lines = (d: typeof s.doc) => d.entities.filter((e) => e.kind === "line") as Extract<Entity, { kind: "line" }>[];
    const key = (l: Extract<Entity, { kind: "line" }>) => [l.a, l.b].map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort().join("|");
    const want = lines(s.doc).map(key).sort();
    const got = lines(back.doc).map(key).sort();
    expect(got).toEqual(want);
    let drift = 0;
    for (const l of lines(s.doc)) {
      const m = lines(back.doc).find((x) => key(x) === key(l))!;
      drift = Math.max(drift, near(m.a, l.a), near(m.b, l.b));
    }
    expect(drift).toBeLessThan(1e-3);
    const wall = back.doc.entities.find((e) => e.kind === "wall") as Extract<Entity, { kind: "wall" }>;
    expect(wall).toBeDefined();
    expect(near(wall.a, sn.point)).toBeLessThan(1e-3);
    expect(near(wall.b, { x: 9000, y: 0 })).toBeLessThan(1e-3);
    expect(wall.thickness).toBeCloseTo(200, 6);
    const dim2 = back.doc.entities.find((e) => e.kind === "dimension") as Extract<Entity, { kind: "dimension" }>;
    expect(dim2.dimType).toBe("horizontal");
    expect(near(dim2.points[1], { x: 6000, y: 0 })).toBeLessThan(1e-3);
    const living = back.doc.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(living.text).toBe("LIVING");
    expect(back.doc.layers.find((l) => l.name === "A-ANNO")!.lineWeight).toBe(0.18);
  });

  test("an imperial drawing keeps its display units through a round trip", () => {
    for (const lunits of [4, 3, 2]) {
      const first = importDxf(dxf({ header: hdr(1, lunits), entities: rect(120, 60) }));
      const back = importDxf(exportDxf(first.doc, {}));
      expect(back.doc.units).toBe(first.doc.units);
      const bb = back.doc.entities[0] as Extract<Entity, { kind: "polyline" }>;
      expect(Math.max(...bb.points.map((p) => p.x))).toBeCloseTo(3048, 6);
    }
  });
});
