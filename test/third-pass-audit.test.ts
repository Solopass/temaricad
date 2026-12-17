// Third-pass audit regressions (headless): kernel, API, CLI, ruler labels, guide markdown.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { run } from "../src/cli/run";
import { fillRings } from "../src/kernel/hatch";
import { intersectEntities } from "../src/kernel";
import { lengthenSpline } from "../src/kernel/lengthen";
import { splinePrim } from "../src/kernel";
import type { Entity, SplineEntity } from "../src/kernel/types";
import { tickLabel } from "../src/components/Rulers";
import { MarkdownView } from "../src/components/GuideDialog";

const ellipse = (id: string, cx: number, cy: number, rx: number, ry: number, extra: object = {}) => ({ id, layerId: "layer-1", kind: "ellipse", center: { x: cx, y: cy }, rx, ry, rotation: 0, ...extra }) as Entity;

describe("kernel", () => {
  test("curveCurve keeps tangent hits that flattened bboxes would miss", () => {
    // Two ellipses touching at (0, 50); flattened extrema sit a hair below/above the true tangent.
    const hits = intersectEntities(ellipse("a", 0, 0, 100, 50), ellipse("b", 0, 100, 100, 50));
    expect(hits.length).toBeGreaterThan(0);
  });

  test("fillRings accepts a full ellipse given explicit 0..2π", () => {
    expect(fillRings(ellipse("e", 0, 0, 10, 5, { start: 0, end: 2 * Math.PI }))).not.toBeNull();
    expect(fillRings(ellipse("e", 0, 0, 10, 5, { start: 0, end: Math.PI }))).toBeNull();
  });

  const spline = (): SplineEntity => ({
    id: "s", layerId: "layer-1", kind: "spline", mode: "bspline", closed: false,
    points: [{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 70, y: 10 }, { x: 80, y: 10 }],
  }) as SplineEntity;
  const len = (e: SplineEntity) => splinePrim(e)!.pts.reduce((s, p, i, a) => (i ? s + Math.hypot(p.x - a[i - 1].x, p.y - a[i - 1].y) : 0), 0);

  test("lengthenSpline never folds the end past its neighbour", () => {
    const s = spline();
    const r = lengthenSpline(s, "end", "delta", -5);
    if (r) {
      const adj = r.points[r.points.length - 2];
      const end = r.points[r.points.length - 1];
      // end stays on the outward side of the adjacent point (no doubling back)
      expect((end.x - adj.x) * 1 + (end.y - adj.y) * 0).toBeGreaterThan(0);
      expect(len(r)).toBeCloseTo(len(s) - 5, 0);
    }
  });

  test("lengthenSpline returns null for an unreachable shrink", () => {
    expect(lengthenSpline(spline(), "end", "total", 1)).toBeNull();
  });
});

describe("group id", () => {
  test("reusing an existing group id is rejected", () => {
    const s = new Session(newDocument());
    for (const id of ["a", "b", "c", "d"]) execute(s, "draw.line", { id, from: [0, 0], to: [10, 0] });
    expect(execute(s, "group", { ids: ["a", "b"], id: "g1" }).ok).toBe(true);
    const r = execute(s, "group", { ids: ["c", "d"], id: "g1" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("bad_args");
    expect(execute(s, "group", { ids: ["a", "b", "c"], id: "g1" }).ok).toBe(false);
  });
});

describe("tcad new", () => {
  test("unknown flags are rejected with exit 2 and write nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "tcad-new-"));
    try {
      const f = join(dir, "plan.tcad");
      const r = run(["new", f, "--unit", "mm"]);
      expect(r.code).toBe(2);
      expect(JSON.parse(r.stdout).error.code).toBe("bad_args");
      expect(run(["new", f, "--units", "mm"]).code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ruler labels", () => {
  const labels = (units: Parameters<typeof tickLabel>[1], step: number, n = 5) => Array.from({ length: n }, (_, i) => tickLabel(i * step, units, step));
  test.each([
    ["mm", 0.2],
    ["mm", 0.5],
    ["inches", 25.4 / 16],
    ["architectural", 25.4 / 16],
    ["m", 0.2],
    ["feet", 304.8 / 100],
  ] as const)("%s at step %f gives distinct labels", (units, step) => {
    const l = labels(units, step);
    expect(new Set(l).size).toBe(l.length);
  });
  test("coarse steps keep short labels", () => {
    expect(labels("mm", 10)).toEqual(["0", "10", "20", "30", "40"]);
  });
});

describe("guide markdown", () => {
  test("lines starting with # that are not headings terminate", () => {
    const html = renderToStaticMarkup(createElement(MarkdownView, { body: "intro\n#ff0000\n#1\n#######\n#\n# Real heading\ntail", query: "" }));
    expect(html).toContain("#ff0000");
    expect(html).toContain("Real heading");
    expect(html).toContain("tail");
  });
});
