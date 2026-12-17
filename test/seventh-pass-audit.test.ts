// Seventh-pass audit regressions.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
import { solveWalls } from "../src/kernel/wallSolver";
import { hatchRings } from "../src/kernel/hatch";
import { explodeChild } from "../src/state/symbols";
import { apply, multiply, rotation, scaling } from "../src/kernel/transform";
import { createLineHandler, type McpTarget } from "../src/cli/mcp";
import { parseArgv } from "../src/cli/run";
import { handleRequest } from "../src/bridge/client";
import type { Entity } from "../src/kernel/types";

installDom();
afterAll(uninstallDom);

const { ViewportController } = await import("../src/canvas/controller");
const { worldToScreen } = await import("../src/canvas/camera");
const { useDocumentStore, newDocument } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { addLayout, useLayoutStore } = await import("../src/state/layouts");
const { exportDxf } = await import("../src/io/dxfCodec");
const S = () => useDocumentStore.getState();

describe("1. tJoin on grazing walls", () => {
  const wall = (id: string, ax: number, ay: number, bx: number, by: number, t = 2): Extract<Entity, { kind: "wall" }> => ({ id, layerId: "L", kind: "wall", a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: t, justify: "center" });
  test("a wall ending in a 2° neighbour's band stays within 4 x thickness", () => {
    const ang = (2 * Math.PI) / 180;
    // v runs along x; w ends inside v's band at x = 50, coming in at 2 degrees.
    const v = wall("v", 0, 0, 100, 0);
    const w = wall("w", 50 - 200 * Math.cos(ang), 200 * Math.sin(ang) * 0.9 + 0.1 - 0.1, 50, 0.5);
    const out = solveWalls([v, w]).get("w")!;
    let maxX = -Infinity;
    let minX = Infinity;
    for (const p of out.prims) {
      if (p.t !== "seg") continue;
      for (const q of [p.a, p.b]) {
        maxX = Math.max(maxX, q.x);
        minX = Math.min(minX, q.x);
      }
    }
    expect(maxX).toBeLessThan(50 + 4 * 2 + 1e-6);
    expect(minX).toBeGreaterThan(w.a.x - 4 * 2 - 1);
  });
  test("a 90 degree T-join still cuts square into the through wall", () => {
    const out = solveWalls([wall("v", 0, 0, 100, 0), wall("w", 50, 40, 50, 0)]).get("w")!;
    const ys = out.prims.flatMap((p) => (p.t === "seg" ? [p.a.y, p.b.y] : []));
    expect(Math.min(...ys)).toBeCloseTo(1, 6);
  });
});

describe("2. dashed hatch limit inside the dash loop", () => {
  test("a huge dashed span bails out to dense without allocating the whole span", () => {
    const pat = { id: "fine-dash", label: "fine", families: [{ angle: 0, origin: [0, 0] as [number, number], shift: 0, spacing: 50, dashes: [1, -1] }] };
    const ring = [{ x: 0, y: 0 }, { x: 1e7, y: 0 }, { x: 1e7, y: 100 }, { x: 0, y: 100 }];
    const t0 = performance.now();
    const r = hatchRings([ring], pat, 1)!;
    expect(r.dense).toBe(true);
    expect(r.segs.length + r.dots.length).toBeLessThan(30000);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe("3. exploded arcs under nested non-uniform transforms", () => {
  const cases: [string, ReturnType<typeof multiply>][] = [
    ["scale(2,1) * rot90", multiply(scaling(2, 1), rotation(Math.PI / 2))],
    ["scale(2,1) * rot-90", multiply(scaling(2, 1), rotation(-Math.PI / 2))],
    ["rot30 * scale(-2,1)", multiply(rotation(Math.PI / 6), scaling(-2, 1))],
    ["rot45 * scale(-2,1) * rot90", multiply(multiply(rotation(Math.PI / 4), scaling(-2, 1)), rotation(Math.PI / 2))],
  ];
  for (const [name, T] of cases) {
    test(name, () => {
      const arc = { id: "a", layerId: "L", kind: "arc", center: { x: 3, y: 1 }, r: 10, start: 0.35, end: 2.27 } as Entity;
      let n = 0;
      const out = explodeChild(arc, T, 1, 1, 0, () => `x${n++}`, "L", 0, { doc: S().doc });
      const el = out[0] as Extract<Entity, { kind: "ellipse" }>;
      expect(el.kind).toBe("ellipse");
      const c = Math.cos(el.rotation);
      const s = Math.sin(el.rotation);
      const at = (t: number) => ({ x: el.center.x + el.rx * Math.cos(t) * c - el.ry * Math.sin(t) * s, y: el.center.y + el.rx * Math.cos(t) * s + el.ry * Math.sin(t) * c });
      const src = (u: number) => apply(T, { x: 3 + 10 * Math.cos(u), y: 1 + 10 * Math.sin(u) });
      const det = T.a * T.d - T.b * T.c;
      const [s0, e0] = [el.start!, el.end!];
      const [a0, a1] = det >= 0 ? [0.35, 2.27] : [0.35, 2.27];
      // Endpoints of the exploded arc are the mapped endpoints (in either order for a mirror).
      const ends = [src(a0), src(a1)];
      const got = [at(s0), at(e0)];
      const d = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y);
      const direct = Math.max(d(got[0], ends[0]), d(got[1], ends[1]));
      const swapped = Math.max(d(got[0], ends[1]), d(got[1], ends[0]));
      expect(det >= 0 ? direct : swapped).toBeLessThan(1e-9);
      // Midpoint of the source arc lies on the exploded arc.
      const mid = src((a0 + a1) / 2);
      const onEllipse = (() => {
        const dx = mid.x - el.center.x;
        const dy = mid.y - el.center.y;
        const u = (dx * c + dy * s) / el.rx;
        const v = (-dx * s + dy * c) / el.ry;
        return Math.abs(Math.hypot(u, v) - 1);
      })();
      expect(onEllipse).toBeLessThan(1e-9);
    });
  }
});

describe("4. controller: release outside a viewport", () => {
  const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
  const ptr = (type: string, x: number, y: number) => new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true });
  beforeEach(() => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    useToolStore.getState().setTool("select");
  });
  test("a marquee released outside the viewport ends the drag", () => {
    const layout = addLayout();
    useLayoutStore.getState().setActive(layout.id);
    const host = document.createElement("div");
    const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
    host.append(grid, stat, over);
    document.body.appendChild(host);
    for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
    over.setPointerCapture = () => {};
    over.releasePointerCapture = () => {};
    const c = new ViewportController(host, grid, stat, over);
    try {
      c.fitSheet();
      const v = c.currentView();
      const cam = { cx: v.cx, cy: v.cy, zoom: v.zoom, width: 800, height: 600 };
      const vp = S().doc.layouts![0].viewports[0];
      const inside = worldToScreen(cam, { x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 });
      const inside2 = worldToScreen(cam, { x: vp.x + vp.w / 2 + vp.w / 8, y: vp.y + vp.h / 2 + vp.h / 8 });
      const outside = worldToScreen(cam, { x: vp.x - vp.w, y: vp.y - vp.h });
      const tool = () => (c as unknown as { tool: { busy(): boolean } }).tool;
      over.dispatchEvent(ptr("pointermove", inside.x, inside.y));
      over.dispatchEvent(ptr("pointerdown", inside.x, inside.y));
      over.dispatchEvent(ptr("pointermove", inside2.x, inside2.y));
      expect(tool().busy()).toBe(true);
      over.dispatchEvent(ptr("pointerup", outside.x, outside.y));
      expect(tool().busy()).toBe(false);
    } finally {
      c.dispose();
      useLayoutStore.getState().setActive(null);
    }
  });
});

describe("5. live batch rollback keeps loadSeq", () => {
  test("a failed batch after import.dxf never rolls loadSeq backward; a good one bumps it", () => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    const dxf = exportDxf(S().doc, {});
    const before = S().loadSeq;
    const bad = handleRequest({ id: "b", batch: [{ command: "import.dxf", args: { text: dxf } }, { command: "no.such.command", args: {} }] });
    expect(bad.ok).toBe(false);
    // Dialogs that captured `before` must still see a change after the rollback, so it only ever grows.
    expect(S().loadSeq).toBeGreaterThan(before);
    const afterBad = S().loadSeq;
    const good = handleRequest({ id: "g", batch: [{ command: "import.dxf", args: { text: dxf } }] });
    expect(good.ok).toBe(true);
    expect(S().loadSeq).toBeGreaterThan(afterBad);
  });
});

describe("6. MCP error ids and -- string flags", () => {
  test("an unexpected throw echoes the request id; notifications get no reply", async () => {
    const target = {
      call: async () => {
        throw new Error("boom");
      },
      batch: async () => {
        throw new Error("boom");
      },
    } as unknown as McpTarget;
    const out: string[] = [];
    const h = createLineHandler(target, (t) => out.push(t));
    void h.push(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "doc_info", arguments: {} } }));
    await h.done();
    expect(out.length).toBe(1);
    const r = JSON.parse(out[0]);
    expect(r.id).toBe(7);
    expect(r.error.code).toBe(-32603);
  });
  test("parseArgv takes a -- prefixed value for a string flag", () => {
    const p = parseArgv(["draw.text", "plan.tcad", "--text", "-- note --", "--at", "0,0"], new Set(), new Set(["text"]));
    expect(p.flags.text).toBe("-- note --");
    expect(p.positionals).toEqual(["draw.text", "plan.tcad"]);
  });
  test("a reserved value flag without a value is still missing, and -- stays a separator", () => {
    expect(parseArgv(["draw.line", "plan.tcad", "--out"]).missing).toEqual(["out"]);
    expect(parseArgv(["draw.line", "plan.tcad", "--out", "--", "x"]).missing).toEqual(["out"]);
    const p = parseArgv(["draw.text", "plan.tcad", "--text", "--", "--at", "0,0"], new Set(), new Set(["text"]));
    // A string flag with no value is missing too (it used to become `true` and fail later as a type error).
    expect(p.missing).toEqual(["text"]);
    expect(p.flags.text).toBeUndefined();
    expect(p.positionals).toContain("--at");
  });
});
