import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { plotPdf } from "../src/io/pdfPlotter";
import { PAPER_SIZES, type DisplayList, type Mark } from "../src/io/plot";
import { viewportMarks } from "../src/io/layoutPlot";
import { exportSvg } from "../src/io/svgExporter";
import { cameraFor } from "../src/kernel/camera3d";
import { rotateAbout, transformEntity, translateEntity } from "../src/kernel/edit";
import { PATTERNS } from "../src/kernel/hatch";
import { FADE, MATERIALS, grayOf, paintOf } from "../src/kernel/materials";
import { drawSolids, solidsBox, type Sweep } from "../src/kernel/solids";
import { apply } from "../src/kernel/transform";
import type { Entity, StyleRef } from "../src/kernel/types";
import { buildDisplayList } from "../src/io/plot";

const square: Entity = { id: "s", layerId: "0", kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 500 }, { x: 0, y: 500 }], style: { fill: "wood-light" } } as Entity;
const pts = (e: Entity) => (e as unknown as { points: { x: number; y: number }[] }).points;
const tileMap = (e: Entity) => {
  const p = paintOf(e.style, [pts(e)], "#000000")!.paint;
  if (p.t !== "tile") throw new Error("not a tile");
  return p.map;
};
const listOf = (s: Session): DisplayList => buildDisplayList(s.doc, s.index.ctx!, 0.1);
const drawn = (style: StyleRef) => {
  const s = new Session();
  execute(s, "draw.rect", { from: [0, 0], to: [1000, 500], style, id: "r" });
  return s;
};
const near = (a: { x: number; y: number }, b: { x: number; y: number }, by = 1e-6) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(by);

describe("materials", () => {
  test("tiles hold valid shapes, look the same every time, and are known as fills", () => {
    for (const m of MATERIALS) {
      const shapes = m.shapes();
      expect(shapes.length).toBeGreaterThan(10);
      expect(m.shapes()).toBe(shapes);
      for (const s of shapes) {
        expect(Math.abs(s.shade)).toBeLessThanOrEqual(0.6);
        for (const p of s.pts) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      }
      expect(PATTERNS.find((p) => p.id === m.id)?.painted).toBe(true);
    }
  });

  test("a shape that crosses the edge of the tile comes back in on the other side", () => {
    for (const m of MATERIALS.filter((x) => ["rockwool", "wood-light", "brushed-metal"].includes(x.id))) {
      const keys = new Set(m.shapes().map((s) => s.pts.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(" ")));
      const crossing = m.shapes().filter((s) => s.width && s.pts[0].x < m.w && s.pts[0].x > 0 && s.pts.at(-1)!.x > m.w + 1);
      expect(crossing.length).toBeGreaterThan(0);
      for (const s of crossing) expect(keys.has(s.pts.map((p) => `${(p.x - m.w).toFixed(3)},${p.y.toFixed(3)}`).join(" "))).toBe(true);
    }
  });

  test("grain turns, moves and scales with its shape", () => {
    const T = rotateAbout({ x: 200, y: 100 }, Math.PI / 6);
    const turned = transformEntity(square, T);
    expect(turned.style?.fillAngle).toBeCloseTo(30, 5);
    near(apply(tileMap(turned), { x: 70, y: 40 }), apply(T, apply(tileMap(square), { x: 70, y: 40 })));
    const mapped = { ...square, style: { fill: "rockwool", fillMap: [0.8, 0.1, -0.3, 0.9, 12, 7] } } as Entity;
    const moved = translateEntity(mapped, { x: 5, y: -9 });
    near(apply(tileMap(moved), { x: 10, y: 3 }), { x: apply(tileMap(mapped), { x: 10, y: 3 }).x + 5, y: apply(tileMap(mapped), { x: 10, y: 3 }).y - 9 });
    // Line patterns stay as they were: they never turned.
    expect(transformEntity({ ...square, style: { fill: "brick" } } as Entity, T).style).toEqual({ fill: "brick" });
  });

  test("a fade spans the shape in its direction", () => {
    const p = paintOf({ fill: FADE, fillColor: "#ff0000", fillTo: "#0000ff", fillAngle: 90 }, [pts(square)], "#000000")!;
    expect(p.color).toBe("#800080");
    if (p.paint.t !== "fade") throw new Error();
    expect(p.paint.from.y).toBeCloseTo(0);
    expect(p.paint.to.y).toBeCloseTo(500);
    expect(p.paint.to.x).toBeCloseTo(p.paint.from.x);
  });

  test("on a face of a solid the material lies as it would in space", () => {
    const box: Sweep = { axis: "y", outline: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 900 }, { x: 0, y: 900 }], from: 0, length: 300, color: "#888888", grain: "z" };
    for (const view of ["iso-right", { turn: 40, tilt: 20, perspective: 35 }] as const) {
      const cam = cameraFor(view, solidsBox([box]));
      const areas = drawSolids([box], view).areas;
      expect(areas.length).toBe(3);
      // The front (its middle at x 200, z 450): the grain runs up, so 100 mm along it is 100 mm of height.
      const mid = cam.project({ x: 200, y: 0, z: 450 });
      const middle = (a: (typeof areas)[number]) => ({ x: a.outer.reduce((t, p) => t + p.x / 4, 0), y: a.outer.reduce((t, p) => t + p.y / 4, 0) });
      const off = (a: (typeof areas)[number]) => Math.hypot(middle(a).x - mid.x, middle(a).y - mid.y);
      const front = areas.reduce((a, b) => (off(b) < off(a) ? b : a));
      const at = (k: number) => apply(front.map!, { x: 450 + k, y: -200 });
      near(at(0), mid, 1e-3);
      near(at(1), cam.project({ x: 200, y: 0, z: 451 }), 1e-2);
    }
  });

  test("a view with materials keeps them through a redraw, a save and an edit", () => {
    const s = new Session();
    execute(s, "draw.solids", { at: [0, 0], group: "v", view: "perspective-right", solids: [{ kind: "box", name: "board", x: 0, y: 0, z: 0, w: 300, d: 20, h: 900, material: "wood-dark" }] });
    const areas = () => s.doc.entities.filter((e) => e.style?.fill === "wood-dark");
    expect(areas().length).toBe(3);
    expect(new Set(areas().map((e) => e.style!.fillColor)).size).toBeGreaterThan(1);
    const back = parseDocument(serializeDocument(s.doc)).doc;
    expect(back.entities.map((e) => e.style)).toEqual(s.doc.entities.map((e) => e.style));
    execute(s, "solids.edit", { id: areas()[0].id, change: [{ solid: "board", material: "rockwool" }] });
    expect(areas().length).toBe(0);
    expect(s.doc.entities.filter((e) => e.style?.fill === "rockwool").length).toBe(3);
    expect(execute(s, "draw.solids", { at: [0, 0], solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 1, d: 1, h: 1, material: "cheese" }] })).toMatchObject({ ok: false, error: { message: expect.stringContaining('"material" must be rockwool') } });
  });

  test("SVG and PDF store each texture once however often it is used", () => {
    const s = new Session();
    for (let i = 0; i < 20; i++) execute(s, "draw.rect", { from: [i * 1100, 0], to: [i * 1100 + 1000, 500], style: { fill: "rockwool", fillAngle: i * 7 } });
    const svg = exportSvg(listOf(s), { scale: 10 });
    expect(svg.match(/<pattern [^>]*patternUnits/g)!.length).toBe(1);
    expect(svg.match(/xlink:href="#fill-rockwool-a2916a"/g)!.length).toBe(20);
    const pdf = plotPdf(listOf(s), { scale: 50, paper: PAPER_SIZES.find((p) => p.id === "a1")!, landscape: true }).pdf;
    expect(pdf.match(/\/Subtype \/Form/g)!.length).toBe(1);
    expect(pdf.match(/\/PatternType 1/g)!.length).toBe(20);
    expect(pdf.match(/\/P\d+ scn/g)!.length).toBe(20);
    // Offsets still point at their objects.
    const at = [...pdf.matchAll(/^(\d{10}) 00000 n /gm)].map((m) => Number(m[1]));
    at.forEach((o, i) => expect(pdf.slice(o, o + 12).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });

  test("too small to see: the plain colour, no texture", () => {
    expect(exportSvg(listOf(drawn({ fill: "membrane" })), { scale: 500 })).not.toContain("<pattern");
  });

  test("without colours, materials and fades come out gray", () => {
    const dl = listOf(drawn({ fill: FADE, fillColor: "#ff0000", fillTo: "#00ff00" }));
    const svg = exportSvg(dl, { scale: 10, monochrome: true });
    expect(svg).toContain(`stop-color="${grayOf("#ff0000")}"`);
    expect(svg).not.toContain("#ff0000");
  });

  test("a viewport on a sheet scales the texture with the drawing", () => {
    const dl = listOf(drawn({ fill: "wood-light" }));
    const vp = { id: "v", x: 10, y: 20, w: 100, h: 50, cx: 500, cy: 250, scale: 10 };
    const before = dl.marks.find((m) => m.t === "fill") as Extract<Mark, { t: "fill" }>;
    const after = viewportMarks(dl.marks, vp as never).find((m) => m.t === "fill") as typeof before;
    if (before.paint?.t !== "tile" || after.paint?.t !== "tile") throw new Error("no texture");
    const p = apply(before.paint.map, { x: 30, y: 40 });
    near(apply(after.paint.map, { x: 30, y: 40 }), { x: 10 + 50 + (p.x - 500) / 10, y: 20 + 25 + (p.y - 250) / 10 });
  });

  test("DXF: other programs get the plain colour, TemariCad gets the material back", () => {
    const s = drawn({ fill: "rockwool", fillColor: "#336699", fillAngle: 15, color: "#000000" });
    const dxf = exportDxf(s.doc, s.index.ctx!);
    expect(dxf).toMatch(new RegExp(`\\b420\\r?\\n\\s*${0x336699}\\b`));
    const [e] = importDxf(dxf).doc.entities.filter((x) => x.style?.fill);
    expect(e.style).toMatchObject({ fill: "rockwool", fillColor: "#336699", fillAngle: 15 });
  });

  test("style sets and clears material fields, and damaged ones are dropped from files", () => {
    const s = drawn({ fill: "wood-light", fillColor: "#112233" });
    const style = () => s.doc.entities.find((e) => e.id === "r")!.style!;
    execute(s, "style", { ids: ["r"], fillAngle: 45, fillScale: 2 });
    expect(style()).toMatchObject({ fillAngle: 45, fillScale: 2, fillColor: "#112233" });
    execute(s, "style", { ids: ["r"], fill: "wood-dark" });
    expect(style().fillColor).toBeUndefined();
    expect(execute(s, "style", { ids: ["r"], fillColor: "blue" })).toMatchObject({ ok: false });
    const raw = JSON.parse(serializeDocument(s.doc));
    const find = (o: any): any => (o && typeof o === "object" ? (o.id === "r" ? o : Object.values(o).map(find).find(Boolean)) : null);
    Object.assign(find(raw).style, { fillColor: 'x"/><script>', fillMap: [1, 2, 3] });
    const back = parseDocument(JSON.stringify(raw)).doc.entities.find((e) => e.id === "r")!;
    expect(back.style?.fillColor).toBeUndefined();
    expect(back.style?.fillMap).toBeUndefined();
    expect(back.style?.fill).toBe("wood-dark");
  });
});
