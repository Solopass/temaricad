import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { runAgentTool, type AgentHost } from "../src/agent/tools";

const store = () => useDocumentStore.getState();
const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;
const ent = (id: string) => store().doc.entities.find((e) => e.id === id) as any;
const add = async (shapes: unknown[]) => (await run("add_shapes", { shapes })).added.map((e: any) => e.id) as string[];
const lastLabel = () => store().undoStack.at(-1)?.label;

beforeEach(() => store().load(newDocument()));

describe("copies, style, measure, document", () => {
  test("copy_entities makes a row and a circular pattern in one step each", async () => {
    const [c] = await add([{ kind: "circle", center: { x: 0, y: 0 }, r: 2 }]);
    const row = await run("copy_entities", { ids: [c], dx: 20, count: 4 });
    expect(row.added.length).toBe(4);
    expect(row.added.map((i: string) => ent(i).center.x)).toEqual([20, 40, 60, 80]);
    expect(lastLabel()).toBe("Agent: array");
    const ring = await run("copy_entities", { ids: [c], angleDeg: 90, count: 3, about: { x: 0, y: -10 } });
    const pts = ring.added.map((i: string) => ent(i).center);
    // (0,0) turned 90° CCW about (0,-10) lands at (-10,-10); the third copy (270°) at (10,-10).
    expect(pts[0].x).toBeCloseTo(-10, 9);
    expect(pts[0].y).toBeCloseTo(-10, 9);
    expect(pts[2].x).toBeCloseTo(10, 9);
    await expect(run("copy_entities", { ids: [c] })).rejects.toThrow(/copy in place/);
  });

  test("set_style changes pen, colour, dash and fill; fill skips open shapes", async () => {
    const [r, l] = await add([
      { kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10 },
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 } },
    ]);
    const res = await run("set_style", { ids: [r, l], penWeight: 0.5, color: "#ff0000", dash: "dashed", fill: "ansi31" });
    expect(res.fillSkippedOpenShapes).toEqual([l]);
    expect(ent(r).style).toMatchObject({ penWeight: 0.5, color: "#ff0000", dash: "dashed", fill: "ansi31" });
    expect(ent(l).style.fill).toBeUndefined();
    await run("set_style", { ids: [r], color: "", dash: "solid", fill: "none" });
    expect(ent(r).style.color).toBeUndefined();
    expect(ent(r).style.dash).toBeUndefined();
    expect(ent(r).style.fill).toBeUndefined();
    await expect(run("set_style", { ids: [r], color: "red" })).rejects.toThrow(/#rrggbb/);
  });

  test("measure reports area, perimeter and length", async () => {
    const [r, l] = await add([
      { kind: "rect", center: { x: 0, y: 0 }, width: 100, height: 60 },
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 3, y: 4 } },
    ]);
    const m = await run("measure", { ids: [r, l] });
    expect(m.items[0].area).toBeCloseTo(6000, 3);
    expect(m.items[0].perimeter).toBeCloseTo(320, 3);
    expect(m.items[1].length).toBeCloseTo(5, 6);
    expect(m.bbox.width).toBe(100);
  });

  test("set_document changes units and standard as one agent step", async () => {
    const r = await run("set_document", { units: "mm", standard: "ISO" });
    expect(r).toEqual({ units: "mm", standard: "ISO" });
    expect(lastLabel()).toBe("Agent: document settings");
    await expect(run("set_document", { units: "furlongs" })).rejects.toThrow(/units/);
  });
});

describe("editing", () => {
  test("offset a line", async () => {
    const [l] = await add([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }]);
    const r = await run("offset", { id: l, distance: 5, side: { x: 5, y: 3 } });
    expect(ent(r.added[0]).a.y).toBeCloseTo(5, 9);
  });

  test("fillet and chamfer two lines at a corner", async () => {
    const [h, v] = await add([
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 20, y: 0 } },
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 0, y: 20 } },
    ]);
    const f = await run("fillet", { id1: h, pick1: { x: 10, y: 0 }, id2: v, pick2: { x: 0, y: 10 }, radius: 5 });
    const arc = ent(f.added[0]);
    expect(arc.kind).toBe("arc");
    expect(arc.r).toBeCloseTo(5, 9);
    expect(ent(h).a.x).toBeCloseTo(5, 9);
    store().undo();
    const c = await run("chamfer", { id1: h, pick1: { x: 10, y: 0 }, id2: v, pick2: { x: 0, y: 10 }, d1: 3 });
    expect(ent(c.added[0]).kind).toBe("line");
    expect(lastLabel()).toBe("Agent: chamfer");
    await expect(run("fillet", { id1: h, pick1: { x: 10, y: 0 }, id2: h, pick2: { x: 0, y: 10 }, radius: 5 })).rejects.toThrow(/different/);
  });

  test("trim, extend and split", async () => {
    const [h, v] = await add([
      { kind: "line", a: { x: -10, y: 0 }, b: { x: 10, y: 0 } },
      { kind: "line", a: { x: 0, y: -10 }, b: { x: 0, y: 10 } },
    ]);
    await run("trim", { id: h, pick: { x: 5, y: 0 } });
    expect(Math.max(ent(h).a.x, ent(h).b.x)).toBeCloseTo(0, 9);
    const [short, wall] = await add([
      { kind: "line", a: { x: 20, y: 5 }, b: { x: 25, y: 5 } },
      { kind: "line", a: { x: 40, y: -10 }, b: { x: 40, y: 20 } },
    ]);
    await run("extend", { id: short, pick: { x: 24, y: 5 }, boundaries: [wall] });
    expect(Math.max(ent(short).a.x, ent(short).b.x)).toBeCloseTo(40, 9);
    const s = await run("split", { id: v, at: { x: 0, y: 2 } });
    expect(s.pieces.length).toBe(2);
    await expect(run("trim", { id: h, pick: { x: 500, y: 500 } })).rejects.toThrow(/Nothing to trim/);
  });

  test("boolean union and subtract", async () => {
    const [a, b] = await add([
      { kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10 },
      { kind: "rect", center: { x: 5, y: 0 }, width: 10, height: 10 },
    ]);
    const u = await run("boolean", { op: "union", ids: [a, b] });
    expect(u.added.length).toBe(1);
    expect(store().doc.entities.length).toBe(1);
    const m = await run("measure", { ids: u.added });
    expect(m.items[0].area).toBeCloseTo(150, 3);
    const [c, d, inner] = await add([
      { kind: "rect", center: { x: 100, y: 0 }, width: 10, height: 10 },
      { kind: "circle", center: { x: 105, y: 0 }, r: 2 },
      { kind: "circle", center: { x: 100, y: 0 }, r: 1 },
    ]);
    // A hole fully inside is a known kernel gap: the agent gets told what to do instead.
    await expect(run("boolean", { op: "subtract", ids: [c, inner] })).rejects.toThrow(/can't make a hole yet/);
    const sub = await run("boolean", { op: "subtract", ids: [c, d] });
    expect(sub.added.length).toBe(1);
    expect((await run("measure", { ids: sub.added })).items[0].area).toBeCloseTo(100 - Math.PI * 2, 0);
    const [ln] = await add([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }]);
    await expect(run("boolean", { op: "union", ids: [sub.added[0], ln] })).rejects.toThrow(/not a closed shape/);
  });
});

describe("dimensions, walls, symbols", () => {
  test("a horizontal dimension on a rectangle's corners is associative", async () => {
    const [r] = await add([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }]);
    const d = await run("add_dimension", { type: "horizontal", p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, offset: 10 });
    expect(d.associative).toBe(2);
    const dim = ent(d.added[0]);
    expect(dim.linePoint).toEqual({ x: 50, y: 10 });
    expect(dim.refs[0].entityId).toBe(r);
    await run("move_rotate_scale", { ids: [r], dx: 5 });
    expect(ent(d.added[0]).points[0].x).toBeCloseTo(5, 9);
  });

  test("radius, diameter and angular dimensions", async () => {
    const [c, l1, l2] = await add([
      { kind: "circle", center: { x: 0, y: 0 }, r: 10 },
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } },
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 0, y: 10 } },
    ]);
    expect((await run("add_dimension", { type: "radius", id: c })).associative).toBe(2);
    expect((await run("add_dimension", { type: "diameter", id: c, textAt: { x: 20, y: 20 } })).associative).toBe(2);
    expect((await run("add_dimension", { type: "angular", id1: l1, id2: l2, at: { x: 5, y: 5 } })).associative).toBe(4);
    await expect(run("add_dimension", { type: "radius", id: l1 })).rejects.toThrow(/circle or arc/);
    await expect(run("add_dimension", { type: "horizontal", p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 } })).rejects.toThrow(/same point/);
  });

  test("walls, a window opening in a wall, and a free symbol", async () => {
    const w = await run("add_wall", { a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 150 });
    expect(ent(w.added[0]).thickness).toBe(150);
    const win = await run("insert_symbol", { symbol: "window", position: { x: 1500, y: 100 }, wallId: w.added[0] });
    expect(win.openingIn).toBe(w.added[0]);
    expect(ent(w.added[0]).openings.length).toBe(1);
    const north = await run("insert_symbol", { symbol: "north", position: { x: 0, y: 2000 } });
    expect(ent(north.added[0]).kind).toBe("symbol");
    await expect(run("insert_symbol", { symbol: "unicorn", position: { x: 0, y: 0 } })).rejects.toThrow(/No symbol/);
    expect(store().undoStack.every((p) => p.label.startsWith("Agent: "))).toBe(true);
  });
});
