// Pass-6 audit: multi-line dimension text (box, canvas, plot), no-op dimension replaces in
// withDependents, and loopback-only bridge URLs.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { STANDARDS, textBox } from "../src/kernel/dimensions";
import { LINE_HEIGHT } from "../src/kernel/textMetrics";
import type { DimensionEntity } from "../src/kernel/types";
import { buildDisplayList } from "../src/io/plot";
import { drawDimension, type DrawContext } from "../src/canvas/render";
import { findBridge } from "../src/cli/live";

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe("multi-line dimension text", () => {
  test("textBox grows by LINE_HEIGHT per extra line and is unchanged for one line", () => {
    const one = textBox({ pos: { x: 0, y: 0 }, angle: 0, str: "AB", height: 2 });
    expect(one[2].y - one[1].y).toBeCloseTo(2);
    const three = textBox({ pos: { x: 0, y: 0 }, angle: 0, str: "AB\nCD\nEF", height: 2 });
    expect(three[2].y - three[1].y).toBeCloseTo(2 * LINE_HEIGHT * 2 + 2);
    expect(three[0].y + three[2].y).toBeCloseTo(0); // still centred on pos
  });

  const dim = (text?: string): DimensionEntity => ({
    id: "d",
    layerId: "",
    kind: "dimension",
    dimType: "horizontal",
    points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
    refs: [null, null],
    linePoint: { x: 500, y: 300 },
    ...(text === undefined ? {} : { textOverride: text }),
  });

  test("drawDimension stacks each line around the text position", () => {
    const calls: [string, number, number][] = [];
    const ctx = new Proxy({} as Record<string | symbol, unknown>, {
      get: (_, k) => (k === "fillText" ? (s: string, x: number, y: number) => calls.push([s, x, y]) : () => {}),
      set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    const dc = {
      cam: { center: { x: 500, y: 300 }, zoom: 1, width: 800, height: 600 },
      theme: { ink: "#000" },
      layers: new Map(),
      symbols: {},
      showWeights: false,
      dimStyle: STANDARDS.ANSI,
      units: "mm",
    } as unknown as DrawContext;
    drawDimension(ctx, dim("A\nB\nC"), dc);
    expect(calls.map((c) => c[0])).toEqual(["A", "B", "C"]);
    const step = calls[1][2] - calls[0][2];
    expect(step).toBeGreaterThan(0);
    expect(calls[2][2] - calls[1][2]).toBeCloseTo(step);
    expect(calls[0][2] + calls[2][2]).toBeCloseTo(0);
    calls.length = 0;
    drawDimension(ctx, dim("Only"), dc);
    expect(calls).toEqual([["Only", 0, 0]]);
  });

  test("plot centres the whole block, not just the first line", () => {
    const doc = newDocument();
    const one = { ...dim("A"), layerId: doc.layers[0].id };
    const two = { ...dim("A\nB"), id: "d2", layerId: doc.layers[0].id };
    doc.entities = [one, two];
    const texts = buildDisplayList(doc, {}, 1).marks.filter((m) => m.t === "text") as { pos: { x: number; y: number }; height: number; str: string }[];
    const [a, b] = texts;
    expect(b.str).toBe("A\nB");
    // The two-line block's first baseline sits half a line higher than the single line's.
    expect(b.pos.y - a.pos.y).toBeCloseTo((LINE_HEIGHT * b.height) / 2);
  });
});

describe("withDependents skips no-op dimension replaces", () => {
  const setup = () => {
    const s = new Session(newDocument());
    s.doc.units = "mm";
    expect(execute(s, "draw.line", { from: "0,0", to: "100,0", id: "L" }).ok).toBe(true);
    const r = execute(s, "draw.dim", { type: "horizontal", from: "0,0", to: "100,0", at: "50,20", attach: "L", id: "D" });
    expect(r.ok).toBe(true);
    const d = s.doc.entities.find((e) => e.id === "D") as DimensionEntity;
    expect(d.refs.every((x) => x?.entityId === "L")).toBe(true);
    return s;
  };

  test("style, tag, lock on a dimensioned line replace only the line", () => {
    const s = setup();
    const style = execute(s, "style", { ids: "L", color: "#ff0000" });
    expect(style.ok && style.changed).toMatchObject({ replaced: 1 });
    const tag = execute(s, "tag.add", { ids: "L", tags: ["wall"] });
    expect(tag.ok && tag.changed).toMatchObject({ replaced: 1 });
  });

  test("a move still carries the dimension", () => {
    const s = setup();
    const r = execute(s, "move", { ids: "L", by: "0,10" });
    expect(r.ok && r.changed).toMatchObject({ replaced: 2 });
    const d = s.doc.entities.find((e) => e.id === "D") as DimensionEntity;
    expect(d.points[0].y).toBeCloseTo(10);
  });

  test("a mirror that leaves the measured points in place still flips the dimension line", () => {
    const s = setup();
    const r = execute(s, "mirror", { ids: "L", from: "0,0", to: "100,0" });
    expect(r.ok).toBe(true);
    const d = s.doc.entities.find((e) => e.id === "D") as DimensionEntity;
    expect(d.linePoint.y).toBeCloseTo(-20);
    expect(dist(d.points[0], { x: 0, y: 0 }) + dist(d.points[1], { x: 100, y: 0 })).toBeCloseTo(0);
  });
});

describe("findBridge only accepts loopback URLs", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "tcad-pass6-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const at = (url: unknown) => {
    const f = join(dir, `b${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify({ url, token: "abc" }));
    return () => findBridge(dir, f);
  };

  test("local http with a port is accepted", () => {
    expect(at("http://127.0.0.1:5183")().url).toBe("http://127.0.0.1:5183");
    expect(at("http://localhost:4321")().token).toBe("abc");
  });

  test("remote, https, credentials, paths, queries and missing ports are refused", () => {
    for (const url of [
      "https://example.com",
      "http://example.com:5183",
      "https://127.0.0.1:5183",
      "http://user:pw@127.0.0.1:5183",
      "http://127.0.0.1:5183/x",
      "http://127.0.0.1:5183?q=1",
      "http://127.0.0.1:5183#h",
      "http://127.0.0.1",
      "http://127.0.0.1.evil.com:5183",
      "not a url",
    ])
      expect(at(url)).toThrow(/not a local/);
  });
});
