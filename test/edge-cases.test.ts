import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandError } from "../src/api/registry";
import { rasterize } from "../src/api/rasterize";
import { run } from "../src/cli/run";
import { extendTo, fillet } from "../src/kernel/booleanOps";
import { splinePrim } from "../src/kernel/prims";
import type { Entity } from "../src/kernel/types";

const L = (id: string, ax: number, ay: number, bx: number, by: number): Entity => ({ id, layerId: "layer-1", kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });
const ids = () => {
  let n = 0;
  return () => `n${n++}`;
};

describe("splinePrim explicit knots", () => {
  const points = [{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 3, y: 2 }, { x: 4, y: 0 }];
  const finite = (c: NonNullable<ReturnType<typeof splinePrim>>) => c.t === "curve" && c.pts.length >= 2 && c.pts.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y));
  test("all-zero and non-monotonic knots fall back to uniform", () => {
    for (const knots of [[0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 2, 1, 1, 1], [0, 0, 0, 0, NaN, 1, 1, 1]]) {
      const c = splinePrim({ points, mode: "bspline", closed: false, knots })!;
      expect(finite(c)).toBe(true);
    }
  });
  test("valid clamped knots are used as given", () => {
    const c = splinePrim({ points, mode: "bspline", closed: false, knots: [0, 0, 0, 0, 5, 5, 5, 5] })!;
    expect(c.t === "curve" && c.u1).toBe(5);
  });
});

describe("extendTo", () => {
  test("zero-length open polyline returns null", () => {
    const p: Entity = { id: "p", layerId: "layer-1", kind: "polyline", closed: false, points: [{ x: 1, y: 1 }, { x: 1, y: 1 }] };
    expect(extendTo(p, { x: 1, y: 1 }, [L("b", 5, -5, 5, 5)])).toBeNull();
  });
  test("does not extend to the missing half of a partial ellipse", () => {
    const line = L("l", 0, 0, 1, 0);
    const lower: Entity = { id: "e", layerId: "layer-1", kind: "ellipse", center: { x: 5, y: -1 }, rx: 2, ry: 2, rotation: 0, start: Math.PI, end: 2 * Math.PI };
    expect(extendTo(line, { x: 1, y: 0 }, [lower])).toBeNull();
    const upper: Entity = { ...lower, start: 0, end: Math.PI } as Entity;
    expect(extendTo(line, { x: 1, y: 0 }, [upper])).not.toBeNull();
  });
});

describe("fillet arc trimming", () => {
  const arc: Entity = { id: "c", layerId: "layer-1", kind: "arc", center: { x: 0, y: 0 }, r: 10, start: 0, end: Math.PI / 2 };
  test("extends the arc when the tangent point is past its end", () => {
    const res = fillet(arc, { x: 7, y: 7 }, L("l", -20, -3, 20, -3), { x: 5, y: -3 }, 1, "both", ids())!;
    const na = res.replace.find((x) => x.id === "c");
    expect(na && na.kind === "arc").toBe(true);
    if (na && na.kind === "arc") {
      const ang = Math.atan2(-2, Math.sqrt(81 - 4)) + 2 * Math.PI;
      expect(na.start).toBeCloseTo(ang, 6);
      expect(na.end).toBeCloseTo(Math.PI / 2, 9);
    }
  });
  test("returns null instead of a full circle when the arc collapses", () => {
    expect(fillet(arc, { x: 10, y: -0.05 }, L("l", -20, -1, 20, -1), { x: 5, y: -1 }, 1, "both", ids())).toBeNull();
  });
});

describe("PNG errors", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "tcad-edge-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("rasterize wraps resvg errors as CommandError", () => {
    expect(() => rasterize(svg, 100, "not-a-color")).toThrow(CommandError);
  });
  test("export.png with a bad background returns an ok:false envelope", () => {
    const f = join(dir, "a.tcad");
    run(["new", f]);
    run(["draw.line", f, "--from", "0,0", "--to", "100,0"]);
    const r = run(["export.png", f, "--background", "not-a-color"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });
});
