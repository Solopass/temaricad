// Regression tests for five audited bugs: HATCH arc edges, export.pdf errors, name trimming, --save-as journals, locked padlock.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { importDxf } from "../src/io/dxfCodec";
import { run } from "../src/cli/run";
import { CLASSIC, drawEntities } from "../src/canvas/render";

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const hatchDxf = (edge: (string | number)[]) =>
  raw(0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, 92, 1, 93, 1, 72, 2, ...edge, 97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0, 0, "ENDSEC", 0, "EOF");
const fresh = () => {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  return s;
};

describe("HATCH arc edges", () => {
  const pointsOf = (txt: string) => {
    const r = importDxf(txt);
    return r.doc.entities.flatMap((e) => (e.kind === "polygon" || e.kind === "polyline" ? e.points : []));
  };
  test("extreme end angle finishes at once with finite points", () => {
    const t0 = Date.now();
    const pts = pointsOf(hatchDxf([10, 0, 20, 0, 40, 5, 50, 0, 51, -1e12, 73, 1]));
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(pts.length).toBeGreaterThan(0);
    for (const p of pts) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });
  test("NaN values and non-positive radius skip the edge", () => {
    for (const edge of [[10, 0, 20, 0, 40, 5, 50, "abc", 51, 90, 73, 1], [10, "x", 20, 0, 40, 5, 50, 0, 51, 90, 73, 1], [10, 0, 20, 0, 40, 0, 50, 0, 51, 90, 73, 1]])
      for (const p of pointsOf(hatchDxf(edge))) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });
  test("equal angles make a full circle in either direction", () => {
    for (const ccw of [1, 0]) {
      const pts = pointsOf(hatchDxf([10, 0, 20, 0, 40, 5, 50, 30, 51, 30, 73, ccw]));
      expect(pts.length).toBeGreaterThanOrEqual(12);
      for (const p of pts) expect(Math.hypot(p.x, p.y)).toBeCloseTo(5, 6);
      expect(Math.min(...pts.map((p) => p.y))).toBeLessThan(-2);
    }
  });
});

describe("HATCH ellipse edges", () => {
  const ell = (edge: (string | number)[]) =>
    importDxf(hatchDxf(edge).replace("72\n2\n", "72\n3\n")).doc.entities.flatMap((e) => (e.kind === "polygon" || e.kind === "polyline" ? e.points : []));
  test("extreme angle finishes at once; NaN skips the edge", () => {
    const t0 = Date.now();
    const pts = ell([10, 0, 20, 0, 11, 10, 21, 0, 40, 0.5, 50, 0, 51, -1e12, 73, 1]);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(pts.length).toBeGreaterThan(0);
    for (const p of [...pts, ...ell([10, 0, 20, 0, 11, 10, 21, 0, 40, 0.5, 50, "abc", 51, 90, 73, 1])]) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });
  test("equal angles give a full ellipse", () => {
    const pts = ell([10, 0, 20, 0, 11, 10, 21, 0, 40, 0.5, 50, 0, 51, 0, 73, 1]);
    for (const p of pts) expect((p.x / 10) ** 2 + (p.y / 5) ** 2).toBeCloseTo(1, 6);
    expect(Math.min(...pts.map((p) => p.x))).toBeLessThan(-5);
  });
});

describe("export.pdf", () => {
  test("too many sheets is bad_args, not internal", () => {
    const s = fresh();
    execute(s, "draw.line", { from: [0, 0], to: [500000, 300000] });
    const r = execute(s, "export.pdf", { scale: 1 }) as { ok: boolean; error?: { code: string } };
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("bad_args");
  });
});

describe("name trimming", () => {
  test("layout.add trims and rejects blank", () => {
    const s = fresh();
    execute(s, "draw.line", { from: [0, 0], to: [100, 100] });
    expect((execute(s, "layout.add", { name: "   " }) as { ok: boolean }).ok).toBe(false);
    expect((execute(s, "layout.add", { name: "  A-1  " }) as { ok: boolean }).ok).toBe(true);
    expect(s.doc.layouts?.map((l) => l.name)).toEqual(["A-1"]);
    expect((execute(s, "layout.add", { name: "A-1 " }) as { ok: boolean }).ok).toBe(false);
  });
  test("layer.add trims, rejects blank and duplicates", () => {
    const s = fresh();
    expect((execute(s, "layer.add", { name: "  " }) as { ok: boolean }).ok).toBe(false);
    expect((execute(s, "layer.add", { name: " Walls " }) as { ok: boolean }).ok).toBe(true);
    expect(s.doc.layers.some((l) => l.name === "Walls")).toBe(true);
    expect((execute(s, "layer.add", { name: "Walls  " }) as { ok: boolean }).ok).toBe(false);
  });
  test("layer.set trims, rejects blank and duplicates", () => {
    const s = fresh();
    execute(s, "layer.add", { name: "A" });
    execute(s, "layer.add", { name: "B" });
    expect((execute(s, "layer.set", { layer: "B", name: "   " }) as { ok: boolean }).ok).toBe(false);
    expect((execute(s, "layer.set", { layer: "B", name: " A " }) as { ok: boolean }).ok).toBe(false);
    expect((execute(s, "layer.set", { layer: "B", name: " C " }) as { ok: boolean }).ok).toBe(true);
    expect(s.doc.layers.some((l) => l.name === "C")).toBe(true);
  });
});

describe("--save-as journal", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "tcad-five-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("removes a stale journal next to the target", () => {
    const f = (n: string) => join(dir, n);
    run(["new", f("a.tcad")]);
    run(["new", f("b.tcad")]);
    writeFileSync(f("b.tcad.journal"), "stale");
    const r = run(["doc.set", f("a.tcad"), "--units", "mm", "--save-as", f("b.tcad")]);
    expect(r.code).toBe(0);
    expect(existsSync(f("b.tcad.journal"))).toBe(false);
  });
});

describe("locked padlock", () => {
  test("drawn once for a locked entity, with or without endings", () => {
    const s = fresh();
    execute(s, "draw.line", { from: [0, 0], to: [100, 0], id: "l" });
    const e = { ...s.doc.entities.find((x) => x.id === "l")!, locked: true };
    for (const ending of [false, true]) {
      let rects = 0;
      const ctx = new Proxy({}, { get: (_t, k) => (k === "strokeRect" ? () => rects++ : k === "measureText" ? () => ({ width: 0 }) : () => {}), set: () => true }) as unknown as CanvasRenderingContext2D;
      const ent = ending ? { ...e, style: { ...e.style, startEnding: "arrow", endEnding: "arrow" } } : e;
      drawEntities(ctx, [ent as typeof e], {
        cam: { cx: 50, cy: 0, zoom: 4, width: 800, height: 600 },
        theme: CLASSIC,
        layers: new Map(s.doc.layers.map((l) => [l.id, l])),
        symbols: { symbols: new Map() },
        showWeights: false,
        dimStyle: {},
        units: s.doc.units,
      } as unknown as Parameters<typeof drawEntities>[2]);
      expect(rects).toBe(1);
    }
  });
});
