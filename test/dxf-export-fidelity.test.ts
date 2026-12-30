// What a DXF export holds for other programs, and that everything comes back the same.
import { describe, expect, test } from "bun:test";
import { dxfWeight, exportDxf, importDxf } from "../src/io/dxfCodec";
import { dxfFills } from "../src/io/dxfFills";
import { primsOf } from "../src/kernel/prims";
import type { CadDocument, Entity, Layer } from "../src/kernel/types";
import { newDocument } from "../src/api/session";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";

const L = "layer-a";
const make = (entities: unknown[], layer: Partial<Layer> = {}, more: Partial<CadDocument> = {}): CadDocument => ({ ...newDocument(), units: "mm", layers: [{ id: L, name: "A", visible: true, locked: false, scale: 1, ...layer }], activeLayerId: L, entities: entities.map((e, i) => ({ id: `e${i}`, layerId: L, ...(e as object) }) as Entity), ...more });
/** Records of the ENTITIES section: type and [code, value] pairs. */
function records(dxf: string) {
  const l = dxf.split("\r\n");
  const out: { type: string; items: [number, string][] }[] = [];
  let on = false;
  for (let i = 0; i + 1 < l.length; i += 2) {
    if (l[i] === "2" && l[i + 1] === "ENTITIES") on = true;
    else if (on && l[i] === "0" && l[i + 1] === "ENDSEC") break;
    else if (on && l[i] === "0") out.push({ type: l[i + 1], items: [] });
    else if (on) out[out.length - 1]?.items.push([Number(l[i]), l[i + 1]]);
  }
  return out;
}
const vals = (r: { items: [number, string][] }, code: number) => r.items.filter(([c]) => c === code).map(([, v]) => v);
const square = (style: object, x = 0) => ({ kind: "polyline", closed: true, points: [{ x, y: 0 }, { x: x + 100, y: 0 }, { x: x + 100, y: 50 }, { x, y: 50 }], style });
const trip = (doc: CadDocument) => importDxf(exportDxf(doc, {})).doc;

describe("colours, weights and names", () => {
  test("exact colours go out as whole numbers in group 420, palette colours by index alone", () => {
    const r = records(exportDxf(make([square({ color: "#939d96" }), square({ color: "#ff0000" })]), {}));
    expect(vals(r[0], 420)).toEqual([String(0x939d96)]);
    expect(vals(r[1], 420)).toEqual([]);
    expect(vals(r[1], 62)).toEqual(["1"]);
  });
  test("only line weights a DXF knows are written, and the exact one comes back", () => {
    expect([0.13, 0.27, 0.28, 3].map(dxfWeight)).toEqual([13, 25, 30, 211]);
    const doc = make([square({ penWeight: 0.27 })], { lineWeight: 0.33 });
    expect(vals(records(exportDxf(doc, {}))[0], 370)).toEqual(["25"]);
    const back = trip(doc);
    expect(back.entities[0].style?.penWeight).toBe(0.27);
    expect(back.layers.find((l) => l.name === "A")?.lineWeight).toBe(0.33);
  });
  test("layer names keep their case and spaces", () => {
    const doc = make([square({})], { name: "Acm Panels / 2" });
    expect(vals(records(exportDxf(doc, {}))[0], 8)).toEqual(["Acm Panels _ 2"]);
    expect(trip(doc).layers.some((l) => l.name === "Acm Panels / 2")).toBe(true);
  });
  test("dashes are sized by the layer's scale", () => {
    const [own, solid] = records(exportDxf(make([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 0 } }, { kind: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 0 }, style: { dash: "solid" } }], { scale: 48, dash: "dashed" }), {}));
    expect(vals(own, 48)).toEqual(["48.0"]);
    expect(vals(solid, 6)).toEqual(["CONTINUOUS"]);
    expect(vals(solid, 48)).toEqual([]);
    expect(trip(make([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 0 }, style: { dash: "solid" } }], { dash: "dashed" })).entities[0].style?.dash).toBe("solid");
  });
});

describe("fills", () => {
  test("a hatch pattern goes out with its real lines, under the shape's outline", () => {
    const [h, shape] = records(exportDxf(make([square({ fill: "crosshatch", fillScale: 2 })], { scale: 10 }), {}));
    expect([h.type, shape.type]).toEqual(["HATCH", "LWPOLYLINE"]);
    expect(vals(h, 2)).toEqual(["ANSI37"]);
    expect(vals(h, 78)).toEqual(["2"]);
    expect(vals(h, 53).map(Number)).toEqual([45, 135]);
    expect(Math.hypot(Number(vals(h, 45)[0]), Number(vals(h, 46)[0]))).toBeCloseTo(3.175 * 20, 5);
  });
  test("grays are gray", () => {
    const [h] = records(exportDxf(make([square({ fill: "gray50", color: "#ff0000" })]), {}));
    expect(vals(h, 420)).toEqual([String(0x9a9a9a)]);
  });
  test("a fade is a gradient, also when another program drew it", () => {
    const dxf = exportDxf(make([square({ fill: "fade", fillColor: "#102030", fillTo: "#f0e0d0", fillAngle: 30 })]), {});
    const [h] = records(dxf);
    expect(vals(h, 450)).toEqual(["1"]);
    expect(vals(h, 421).map(Number)).toEqual([0x102030, 0xf0e0d0]);
    const foreign = importDxf(dxf.replaceAll("TEMARICAD", "OTHER")).doc.entities;
    expect(foreign[0].style).toMatchObject({ fill: "fade", fillColor: "#102030", fillTo: "#f0e0d0" });
    expect(foreign[0].style?.fillAngle).toBeCloseTo(30, 5);
  });
  test("a material becomes a ground with bands and lines on it, and comes back as the material", () => {
    const style = { fill: "brushed-metal", fillColor: "#aabbcc" };
    const doc = make([square(style)]);
    const r = records(exportDxf(doc, {}));
    expect(r.filter((x) => x.type === "HATCH").length).toBeGreaterThan(4);
    const back = trip(doc);
    expect(back.entities).toHaveLength(1);
    expect(back.entities[0].style).toEqual(style);
  });
  test("bands stay inside a shape with a notch", () => {
    const ring = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 100 }, { x: 500, y: 20 }, { x: 0, y: 100 }];
    const area = (p: { x: number; y: number }[]) => Math.abs(p.reduce((s, q, i) => s + q.x * p[(i + 1) % p.length].y - p[(i + 1) % p.length].x * q.y, 0)) / 2;
    const bands = dxfFills({ fill: "painted-metal" }, [ring], 1, "#000000").slice(1);
    const total = bands.flatMap((b) => b.rings).reduce((s, q) => s + area(q), 0);
    expect(total).toBeGreaterThan(0.7 * area(ring));
    expect(total).toBeLessThanOrEqual(area(ring) + 1e-6);
  });
  test("a fill whose shape was deleted elsewhere stays, as a shape", () => {
    const dxf = exportDxf(make([square({ fill: "solid" }), square({}, 500)]), {});
    const cut = dxf.replace(/\r\n0\r\nLWPOLYLINE[\s\S]*?parts=1/, "");
    expect(importDxf(cut).doc.entities.map((e) => e.style?.fill)).toEqual(["solid", undefined]);
  });
});

describe("shapes", () => {
  test("ellipses and curves are real ones, and draw the same", () => {
    const doc = make([
      { kind: "ellipse", center: { x: 5, y: 6 }, rx: 10, ry: 30, rotation: 0.3, start: 0.4, end: 2 },
      { kind: "spline", mode: "interpolated", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 5 }, { x: 50, y: 25 }] },
      { kind: "spline", mode: "interpolated", closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 5 }] },
      { kind: "spline", mode: "bspline", closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 5 }, { x: 20, y: -9 }] },
    ]);
    const dxf = exportDxf(doc, {});
    expect(records(dxf).map((r) => r.type)).toEqual(["ELLIPSE", "SPLINE", "SPLINE", "SPLINE"]);
    const back = importDxf(dxf).doc.entities;
    const { id: _i, layerId: _l, ...spline } = doc.entities[1] as Entity & { kind: "spline" };
    expect(back[1]).toMatchObject(spline);
    // Without our own notes, as another program sees them.
    const other = importDxf(dxf.replaceAll("TEMARICAD", "OTHER")).doc.entities;
    for (const list of [back, other])
      list.forEach((e, i) => {
        const [p, q] = [primsOf(doc.entities[i])[0], primsOf(e)[0]] as unknown as { ev?: (u: number) => { x: number; y: number }; u0: number; u1: number }[];
        if (!p.ev || !q.ev) return;
        for (const t of [0, 0.13, 0.5, 0.77, 1]) {
          const [a, b] = [p.ev(p.u0 + t * (p.u1 - p.u0)), q.ev(q.u0 + t * (q.u1 - q.u0))];
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(1e-5);
        }
      });
    const el = other[0] as Extract<Entity, { kind: "ellipse" }>;
    const at = (e: typeof el, t: number) => ({ x: e.center.x + e.rx * Math.cos(t) * Math.cos(e.rotation) - e.ry * Math.sin(t) * Math.sin(e.rotation), y: e.center.y + e.rx * Math.cos(t) * Math.sin(e.rotation) + e.ry * Math.sin(t) * Math.cos(e.rotation) });
    const src = doc.entities[0] as typeof el;
    for (const k of ["start", "end"] as const) {
      expect(at(el, el[k]!).x).toBeCloseTo(at(src, src[k]!).x, 5);
      expect(at(el, el[k]!).y).toBeCloseTo(at(src, src[k]!).y, 5);
    }
  });
  test("arrow heads are filled", () => {
    const r = records(exportDxf(make([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 90, y: 0 }, style: { endEnding: "arrow" } }]), {}));
    expect(r.map((x) => x.type)).toEqual(["LINE", "SOLID"]);
  });
});

describe("text, groups and what only TemariCad knows", () => {
  const text = (more: object) => ({ kind: "text", position: { x: 10, y: 20 }, text: "ONE", height: 3, rotation: 0, align: "left", ...more });
  test("lines of one text stay one text", () => {
    const words = "18 GA {x} \\ ^ 50%%\n\n(BY OTHERS)";
    const doc = make([text({ text: words, rotation: 0.5, align: "right", widthFactor: 0.8, style: { bold: true } }), text({ text: `${"long words ".repeat(60)}\nend` })]);
    const dxf = exportDxf(doc, {});
    expect(records(dxf).map((r) => r.type)).toEqual(["MTEXT", "MTEXT"]);
    const [a, b] = importDxf(dxf).doc.entities as Extract<Entity, { kind: "text" }>[];
    expect(a).toMatchObject({ text: words, align: "right", widthFactor: 0.8, style: { bold: true } });
    expect(a.position.x).toBeCloseTo(10, 6);
    expect(a.position.y).toBeCloseTo(20, 6);
    expect(a.rotation).toBeCloseTo(0.5, 6);
    expect(b.text.replace(/ +\n/, "\n")).toBe(`${"long words ".repeat(60).trim()}\nend`);
  });
  test("groups come back, one inside the other", () => {
    const back = trip(make([{ ...square({}), groups: ["out", "in"] }, { ...square({}), groups: ["out", "in"] }, { ...square({}), groups: ["out"] }, square({})]));
    expect(back.entities.map((e) => e.groups)).toEqual([["out", "in"], ["out", "in"], ["out"], undefined]);
  });
  test("callouts and slanted dimensions come back whole", () => {
    const doc = make([
      text({ text: "AVB\nBY OTHERS", callout: { points: [{ x: 60, y: 70 }] }, style: { endingSize: 5 } }),
      { kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 40, y: 10 }], refs: [null, null], linePoint: { x: 30, y: -20 }, slant: [{ x: 10, y: -25 }, { x: 50, y: -15 }], real: 152.4 },
    ]);
    const back = trip(doc);
    expect(back.entities).toHaveLength(2);
    expect(back.entities[0]).toMatchObject({ callout: { points: [{ x: 60, y: 70 }] }, style: { endingSize: 5 } });
    expect(back.entities[1]).toMatchObject({ slant: [{ x: 10, y: -25 }, { x: 50, y: -15 }], real: 152.4 });
  });
  test("a dimension stretched in another program shows its new size", () => {
    const dim = { kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], refs: [null, null], linePoint: { x: 20, y: 15 } };
    const dxf = exportDxf(make([dim]), {});
    const moved = dxf.replace("\r\n14\r\n40.0\r\n", "\r\n14\r\n75.0\r\n");
    expect(moved).not.toBe(dxf);
    expect((importDxf(moved).doc.entities[0] as Extract<Entity, { kind: "dimension" }>).points[1].x).toBe(75);
  });
  test("a built-in symbol turned upside down exports upright text in a derived DXF block", () => {
    const gfci = BUILTIN_SYMBOLS.find((b) => b.id === "builtin:outlet-gfci")!;
    const doc = make([{ kind: "symbol", symbolId: gfci.id, position: { x: 0, y: 0 }, rotation: Math.PI, scaleX: 1, scaleY: 1 }], {}, { symbols: [gfci] });
    const dxf = exportDxf(doc, {});
    const ins = records(dxf).find((r) => r.type === "INSERT")!;
    const blockName = vals(ins, 2)[0];
    expect(blockName).toContain("_U180");
    expect(dxf).toContain(`\r\n2\r\n${blockName}\r\n`);
    const lines = dxf.split("\r\n");
    const blkStart = lines.findIndex((v, i) => v === blockName && lines[i - 1] === "2" && i > 0 && lines.slice(Math.max(0, i - 16), i).includes("BLOCK"));
    expect(blkStart).toBeGreaterThan(-1);
    const blkEnd = lines.indexOf("ENDBLK", blkStart);
    const blkSlice = lines.slice(blkStart, blkEnd);
    const textIdx = blkSlice.findIndex((v, i) => v === "TEXT" && blkSlice[i - 1] === "0");
    expect(textIdx).toBeGreaterThan(-1);
    const rotIdx = blkSlice.findIndex((v, i) => i > textIdx && v === "50" && (i - textIdx) % 2 === 1);
    const blockTextRot = rotIdx > -1 ? Number(blkSlice[rotIdx + 1]) : 0;
    const insertRot = Number(vals(ins, 50)[0] ?? 0);
    expect(((blockTextRot + insertRot) % 360 + 360) % 360).toBeCloseTo(0, 6);
  });
});
