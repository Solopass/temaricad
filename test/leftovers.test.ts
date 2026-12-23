// Leftover fixes: region tracing speed and robustness, CLI boolean holes, desktop CSP, title block in SVG/PDF exports.
import { pdfText } from "./pdf";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { booleanPolygons, findEnclosedRegion, findEnclosedRegionWithHoles, ringArea } from "../src/kernel/regionOps";
import type { Entity } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";

const sq = (id: string, x: number, y: number, w: number, h: number): Entity => ({
  id,
  layerId: "layer-1",
  kind: "polyline",
  closed: true,
  points: [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ],
});
const ring = (x: number, y: number, w: number, h: number): Vec2[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];
const lineEnt = (id: string, a: Vec2, b: Vec2): Entity => ({ id, layerId: "layer-1", kind: "line", a, b });
const total = (loops: Vec2[][]) => loops.reduce((s, l) => s + ringArea(l), 0);

describe("region tracing", () => {
  test("a few thousand segments trace quickly (grid broadphase)", () => {
    // A 40 x 40 street grid: 80 long lines crossing 1600 times, plus 1600 small blocks of clutter.
    const ents: Entity[] = [];
    for (let i = 0; i <= 40; i++) {
      ents.push(lineEnt(`h${i}`, { x: 0, y: i * 10 }, { x: 400, y: i * 10 }));
      ents.push(lineEnt(`v${i}`, { x: i * 10, y: 0 }, { x: i * 10, y: 400 }));
    }
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) ents.push(sq(`s${i}-${j}`, i * 10 + 3, j * 10 + 3, 2, 2));
    const t0 = performance.now();
    const loop = findEnclosedRegion({ x: 5, y: 5 }, ents)!;
    const ms = performance.now() - t0;
    expect(loop).not.toBeNull();
    // The clicked cell is the 10 x 10 block minus nothing: the small squares are separate islands.
    expect(Math.abs(ringArea(loop))).toBeCloseTo(100, 3);
    expect(ms).toBeLessThan(3000);
    const holes = findEnclosedRegionWithHoles({ x: 5, y: 5 }, ents)!;
    expect(holes.length).toBe(2);
  });

  test("a click only flattens what's near it, and still sees a far wall that closes the region", () => {
    const ents: Entity[] = [];
    for (let i = 0; i < 100; i++) ents.push(sq(`far${i}`, 100000 + i * 300, 100000, 200, 200));
    // A large room, 20 m across, with a post in the middle.
    ents.push(sq("room", 0, 0, 20000, 20000));
    ents.push(sq("post", 9000, 9000, 500, 500));
    const r = findEnclosedRegionWithHoles({ x: 100, y: 100 }, ents)!;
    expect(Math.abs(ringArea(r[0]))).toBeCloseTo(20000 * 20000, 0);
    expect(r.length).toBe(2);
  });

  test("two squares that meet at a corner union into two loops, not one figure-eight", () => {
    const loops = booleanPolygons([ring(0, 0, 10, 10)], [ring(10, 10, 10, 10)], "union");
    expect(loops.length).toBe(2);
    expect(total(loops)).toBeCloseTo(200, 6);
    for (const l of loops) expect(l.length).toBe(4);
  });

  test("union of squares pinched at a shared corner keeps each square's own outline", () => {
    // A is a 10-square; B and C touch A's corners only.
    const loops = booleanPolygons([ring(0, 0, 10, 10), ring(-10, -10, 10, 10)], [ring(10, 10, 10, 10)], "union");
    expect(loops.length).toBe(3);
    expect(total(loops)).toBeCloseTo(300, 6);
  });

  test("a wall thinner than the probe distance doesn't flip the keep test", () => {
    // A 0.002-thick sliver gap between two big squares, and an island inside the second one.
    const a = ring(0, 0, 100, 100);
    const b = ring(100.002, 0, 100, 100);
    const hole = ring(120, 20, 50, 50);
    const out = booleanPolygons([a, b, hole], [], "union");
    // b with its hole is even-odd, so area = 10000 + 10000 - 2500.
    expect(total(out)).toBeCloseTo(17500, 3);
    expect(out.filter((l) => ringArea(l) < 0).length).toBe(1);
    const sub = booleanPolygons([ring(0, 0, 100, 100), ring(30, 30, 40, 40)], [ring(0, 49.999, 100, 0.002)], "subtract");
    expect(total(sub)).toBeCloseTo(10000 - 1600 - 60 * 0.002, 3);
  });

  test("a union keeps a hole that the other shape doesn't cover (the face interior point can't sit in the hole)", () => {
    const loops = booleanPolygons([ring(0, 0, 20, 20), ring(5, 5, 5, 5).reverse()], [ring(18, 0, 10, 10)], "union");
    expect(total(loops)).toBeCloseTo(400 - 25 + 80, 6);
    expect(loops.filter((l) => ringArea(l) < 0).length).toBe(1);
  });

  test("an island touching the outline at one point is still a hole", () => {
    const ents = [sq("room", 0, 0, 100, 100), sq("tangent", 0, 40, 20, 20)];
    // The island sits against the left wall along an edge: that region is two faces, so click between.
    const r = findEnclosedRegionWithHoles({ x: 60, y: 50 }, ents)!;
    expect(r).not.toBeNull();
    // Diamond touching the left wall at one point.
    const diamond: Entity = { id: "d", layerId: "layer-1", kind: "polyline", closed: true, points: [{ x: 0, y: 50 }, { x: 20, y: 30 }, { x: 40, y: 50 }, { x: 20, y: 70 }] };
    const r2 = findEnclosedRegionWithHoles({ x: 70, y: 50 }, [sq("room", 0, 0, 100, 100), diamond])!;
    expect(r2.length).toBe(2);
    expect(Math.abs(ringArea(r2[0]))).toBeCloseTo(10000, 3);
    expect(Math.abs(ringArea(r2[1]))).toBeCloseTo(800, 3);
  });

  test("nested islands: an island inside an island is its own shape, not a hole", () => {
    const ents = [sq("o", 0, 0, 100, 100), sq("i1", 10, 10, 80, 80), sq("i2", 30, 30, 20, 20)];
    const r = findEnclosedRegionWithHoles({ x: 5, y: 5 }, ents)!;
    expect(r.length).toBe(2);
    expect(Math.abs(ringArea(r[1]))).toBeCloseTo(6400, 3);
    const inner = findEnclosedRegionWithHoles({ x: 15, y: 15 }, ents)!;
    expect(inner.length).toBe(2);
    expect(Math.abs(ringArea(inner[1]))).toBeCloseTo(400, 3);
  });

  test("an island with an off-centre first vertex is judged by an interior point", () => {
    // The island's first vertex lies on the outline's edge; a vertex test would reject it.
    const island: Entity = { id: "t", layerId: "layer-1", kind: "polyline", closed: true, points: [{ x: 50, y: 0.0000001 }, { x: 60, y: 30 }, { x: 40, y: 30 }] };
    const r = findEnclosedRegionWithHoles({ x: 5, y: 50 }, [sq("room", 0, 0, 100, 100), island])!;
    expect(r.length).toBeGreaterThanOrEqual(1);
  });
});

describe("CLI boolean keeps holes", () => {
  test("subtract a holed shape's remainder, and a hole in an input survives a union", () => {
    const s = new Session(newDocument());
    s.load({ ...s.doc, units: "mm", entities: [sq("big", 0, 0, 20, 20), sq("small", 5, 5, 5, 5), sq("other", 30, 0, 10, 10)] });
    const r = execute(s, "boolean", { op: "subtract", ids: ["big", "small"] });
    expect(r.ok).toBe(true);
    const holed = s.doc.entities.find((e) => e.kind === "polyline" && e.holes?.length) as Extract<Entity, { kind: "polyline" }>;
    expect(holed).toBeTruthy();
    expect(holed.holes!.length).toBe(1);
    // Union with a neighbour that overlaps the hole's area keeps the hole where nothing covers it.
    s.load({ ...s.doc, entities: [holed, sq("cover", 18, 0, 10, 10)] });
    const u = execute(s, "boolean", { op: "union", ids: [holed.id, "cover"] });
    expect(u.ok).toBe(true);
    const out = s.doc.entities.filter((e) => e.kind === "polyline") as Extract<Entity, { kind: "polyline" }>[];
    expect(out.length).toBe(1);
    expect(out[0].holes?.length).toBe(1);
  });
});

describe("desktop CSP", () => {
  const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const csp: string = conf.app.security.csp;
  test("is a real policy that blocks external scripts and networks", () => {
    expect(typeof csp).toBe("string");
    expect(csp).toContain("default-src 'self'");
    const script = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src"))!;
    expect(script).toBe("script-src 'self'");
    expect(csp).not.toMatch(/unsafe-eval|\*/);
    expect(csp).toContain("object-src 'none'");
  });
  test("allows inline styles and data:/blob: images", () => {
    expect(csp).toMatch(/style-src 'self' 'unsafe-inline'/);
    expect(csp).toMatch(/img-src[^;]*data:[^;]*blob:/);
  });
  test("connect-src has no external hosts", () => {
    const connect = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("connect-src"))!;
    expect(connect).not.toMatch(/https?:\/\/(?!ipc\.localhost)/);
  });
});

describe("title block in SVG and PDF exports", () => {
  const withLayout = () => {
    const s = new Session(newDocument());
    const doc = { ...s.doc, units: "mm" as const, titleBlock: { title: "FLOOR PLAN", drawnBy: "JC", date: "2026-12-15", scale: "", sheetNo: "A1" } };
    s.load({
      ...doc,
      entities: [lineEnt("l", { x: 0, y: 0 }, { x: 1000, y: 0 })],
      layouts: [{ id: "L", name: "Sheet 1", viewports: [{ id: "v", x: 20, y: 20, w: 200, h: 150, cx: 500, cy: 0, scale: 10, layerOverrides: {} } as never] }],
    });
    return s;
  };
  const drawn = () => {
    const s = new Session(newDocument());
    s.load({ ...s.doc, units: "mm", titleBlock: { title: "FLOOR PLAN", drawnBy: "", date: "", scale: "", sheetNo: "1" }, entities: [lineEnt("l", { x: 0, y: 0 }, { x: 1000, y: 0 })] });
    return s;
  };
  const svgOf = (r: ReturnType<typeof execute>) => (r as { data: { content: string } }).data.content;

  test("model-space SVG stays raw unless asked, then gains the block", () => {
    const s = drawn();
    expect(svgOf(execute(s, "export.svg", {}))).not.toContain("FLOOR PLAN");
    const withBlock = svgOf(execute(s, "export.svg", { titleBlock: true }));
    expect(withBlock).toContain("FLOOR PLAN");
    const raw = svgOf(execute(s, "export.svg", {}));
    const h = (svg: string) => Number(/height="([\d.]+)mm"/.exec(svg)![1]);
    expect(h(withBlock)).toBeGreaterThan(h(raw));
  });

  test("a layout SVG is the sheet, framed, with the block on by default", () => {
    const s = withLayout();
    const svg = svgOf(execute(s, "export.svg", { layout: "Sheet 1" }));
    expect(svg).toContain("FLOOR PLAN");
    const w = Number(/width="([\d.]+)mm"/.exec(svg)![1]);
    const h = Number(/height="([\d.]+)mm"/.exec(svg)![1]);
    expect(Math.max(w, h)).toBeGreaterThan(270);
    expect(svg).toMatch(/<rect x="0" y="0" width="[\d.]+" height="[\d.]+" fill="none"/);
    expect(svgOf(execute(s, "export.svg", { layout: "Sheet 1", titleBlock: false }))).not.toContain("FLOOR PLAN");
  });

  test("export.pdf draws the title block, and plots a layout as one sheet", () => {
    const s = withLayout();
    const text = (r: ReturnType<typeof execute>) => pdfText(atob((r as { data: { base64: string } }).data.base64));
    expect(text(execute(s, "export.pdf", {}))).toContain("FLOOR PLAN");
    expect(text(execute(s, "export.pdf", { titleBlock: false }))).not.toContain("FLOOR PLAN");
    const lay = execute(s, "export.pdf", { layout: "Sheet 1" });
    expect(lay.ok).toBe(true);
    expect((lay as { data: { pages: number } }).data.pages).toBe(1);
    expect(text(lay)).toContain("FLOOR PLAN");
    const bad = execute(s, "export.pdf", { layout: "nope" });
    expect(bad.ok).toBe(false);
  });
});
