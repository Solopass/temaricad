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
    const res = await run("set_style", { changes: [{ ids: [r, l], penWeight: 0.5, color: "#ff0000", dash: "dashed", fill: "ansi31" }] });
    expect(res.fillSkippedOpenShapes).toEqual([l]);
    expect(ent(r).style).toMatchObject({ penWeight: 0.5, color: "#ff0000", dash: "dashed", fill: "ansi31" });
    expect(ent(l).style.fill).toBeUndefined();
    await run("set_style", { changes: [{ ids: [r], color: "" }, { ids: [r], dash: "solid", fill: "none" }] });
    expect(ent(r).style.color).toBeUndefined();
    expect(ent(r).style.dash).toBeUndefined();
    expect(ent(r).style.fill).toBeUndefined();
    await expect(run("set_style", { changes: [{ ids: [r], color: "red" }] })).rejects.toThrow(/#rrggbb/);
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
    expect(r).toEqual({ units: "mm", standard: "ISO", scale: "1:48" });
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

  describe("subtract never loses anything silently", () => {
    const bar = { kind: "rect", center: { x: 50, y: 10 }, width: 100, height: 20 };
    const middle = { kind: "rect", center: { x: 50, y: 10 }, width: 10, height: 40 };
    const areaOf = async (ids: string[]) => (await run("measure", { ids })).items.reduce((n: number, i: { area: number }) => n + i.area, 0);

    test("a hole in one half, after another cutter split the shape", async () => {
      const ids = await add([bar, middle, { kind: "circle", center: { x: 20, y: 10 }, r: 4 }]);
      const r = await run("boolean", { op: "subtract", ids });
      expect([r.added.length, r.holes]).toEqual([2, 1]);
      expect(r.added.map((id: string) => ent(id).holes?.length ?? 0).sort()).toEqual([0, 1]);
    });

    test("a split keeps both halves, and each can be cut", async () => {
      const ids = await add([bar, middle, { kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10 }]);
      const r = await run("boolean", { op: "subtract", ids });
      expect(r.added.length).toBe(2);
      expect(await areaOf(r.added)).toBeCloseTo(2000 - 200 - 25, 3);
    });

    test("a huge cutter that trims a sliver", async () => {
      const ids = await add([bar, { kind: "rect", center: { x: 5097.5, y: 10 }, width: 10000, height: 10000 }]);
      expect(await areaOf((await run("boolean", { op: "subtract", ids })).added)).toBeCloseTo(1950, 2);
    });

    test("a cutter inside what is already gone changes nothing; one that misses is refused", async () => {
      const ids = await add([bar, middle, { kind: "circle", center: { x: 50, y: 10 }, r: 2 }]);
      const [far] = await add([{ kind: "circle", center: { x: 500, y: 10 }, r: 2 }]);
      await expect(run("boolean", { op: "subtract", ids: [ids[0], far] })).rejects.toThrow(/doesn't overlap/);
      expect(await areaOf((await run("boolean", { op: "subtract", ids })).added)).toBeCloseTo(1800, 3);
    });

    test("removing everything is refused", async () => {
      const ids = await add([bar, { kind: "rect", center: { x: 50, y: 10 }, width: 300, height: 300 }]);
      await expect(run("boolean", { op: "subtract", ids })).rejects.toThrow(/whole first shape/);
    });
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
    const [h1, h2] = await add([
      { kind: "circle", center: { x: 98, y: 2 }, r: 1 },
      { kind: "circle", center: { x: 102, y: -2 }, r: 1 },
    ]);
    const sub = await run("boolean", { op: "subtract", ids: [c, d, inner, h1, h2] });
    expect([sub.added.length, sub.holes]).toEqual([1, 3]);
    expect(ent(sub.added[0]).holes.length).toBe(3);
    expect((await run("measure", { ids: sub.added })).items[0].area).toBeCloseTo(100 - Math.PI * 2 - 3 * Math.PI, 0);
    expect((await run("list_entities", {})).entities.find((e: any) => e.id === sub.added[0]).holes).toBe(3);
    // The holes survive the next cut, and filling one makes it solid again.
    const [edge, plug] = await add([
      { kind: "rect", center: { x: 95, y: 5 }, width: 2, height: 2 },
      { kind: "circle", center: { x: 100, y: 0 }, r: 1.5 },
    ]);
    const cut = await run("boolean", { op: "subtract", ids: [sub.added[0], edge] });
    expect(ent(cut.added[0]).holes.length).toBe(3);
    const plugged = await run("boolean", { op: "union", ids: [cut.added[0], plug] });
    expect(ent(plugged.added[0]).holes.length).toBe(2);
    sub.added = plugged.added;
    const [ln] = await add([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }]);
    await expect(run("boolean", { op: "union", ids: [sub.added[0], ln] })).rejects.toThrow(/not a closed shape/);
  });
});

describe("newer drawing features", () => {
  test("a frozen layer is off limits, like a locked one", async () => {
    const [r] = await add([{ kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10 }]);
    const l = store().doc.layers[0];
    store().commit({ label: "Freeze", ops: [{ op: "layer", before: l, after: { ...l, frozen: true }, index: 0 }] });
    await expect(add([{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }])).rejects.toThrow(/frozen/);
    await expect(run("add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 9, y: 0 } }] })).rejects.toThrow(/frozen/);
    await expect(run("delete_entities", { ids: [r] })).rejects.toThrow(/not editable/);
    const scale = store().doc.layers[0].scale;
    await run("set_document", { units: "mm", scale: scale + 1 });
    expect(store().doc.layers[0].scale).toBe(scale);
    expect((await run("get_drawing_info")).layers[0].frozen).toBe(true);
  });

  test("boolean keeps the first shape's group and all tags", async () => {
    const [a, b] = await add([
      { kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10 },
      { kind: "rect", center: { x: 5, y: 0 }, width: 10, height: 10 },
    ]);
    store().commit({ label: "Tag", ops: [a, b].map((id, i) => ({ op: "replace" as const, before: ent(id), after: { ...ent(id), tags: [`t${i}`], ...(i ? {} : { groups: ["g"] }) } })) });
    expect(ent((await run("boolean", { op: "union", ids: [a, b] })).added[0])).toMatchObject({ groups: ["g"], tags: ["t0", "t1"] });
  });

  test("a style that is already set adds no undo step", async () => {
    const [r] = await add([{ kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10, color: "#ff0000" }]);
    const n = store().undoStack.length;
    expect((await run("set_style", { changes: [{ ids: [r], color: "#ff0000" }] })).changed).toBe(0);
    expect(store().undoStack.length).toBe(n);
  });
});

describe("dimensions, walls, symbols", () => {
  test("a horizontal dimension on a rectangle's corners is associative", async () => {
    const [r] = await add([{ kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }]);
    const d = await run("add_dimensions", { dimensions: [{ type: "horizontal", p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, offset: 10 }] });
    expect(d.added[0].attachedPoints).toBe(2);
    const dim = ent(d.added[0].id);
    expect(dim.linePoint).toEqual({ x: 50, y: 10 });
    expect(dim.refs[0].entityId).toBe(r);
    await run("move_rotate_scale", { ids: [r], dx: 5 });
    expect(ent(d.added[0].id).points[0].x).toBeCloseTo(5, 9);
  });

  test("radius, diameter and angular dimensions", async () => {
    const [c, l1, l2] = await add([
      { kind: "circle", center: { x: 0, y: 0 }, r: 10 },
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } },
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 0, y: 10 } },
    ]);
    expect((await run("add_dimensions", { dimensions: [{ type: "radius", id: c }] })).added[0].attachedPoints).toBe(2);
    expect((await run("add_dimensions", { dimensions: [{ type: "diameter", id: c, textAt: { x: 20, y: 20 } }] })).added[0].attachedPoints).toBe(2);
    expect((await run("add_dimensions", { dimensions: [{ type: "angular", id1: l1, id2: l2, at: { x: 5, y: 5 } }] })).added[0].attachedPoints).toBe(4);
    await expect(run("add_dimensions", { dimensions: [{ type: "radius", id: l1 }] })).rejects.toThrow(/circle or arc/);
    await expect(run("add_dimensions", { dimensions: [{ type: "horizontal", p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 } }] })).rejects.toThrow(/same point/);
  });

  test("walls, a window opening in a wall, and a free symbol", async () => {
    const w = await run("add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 150 }] });
    expect(ent(w.added[0].id).thickness).toBe(150);
    const win = await run("insert_symbols", { symbols: [{ symbol: "window", position: { x: 1500, y: 100 }, wallId: w.added[0].id }] });
    expect(win.placed[0].openingIn).toBe(w.added[0].id);
    expect(ent(w.added[0].id).openings.length).toBe(1);
    const north = await run("insert_symbols", { symbols: [{ symbol: "north", position: { x: 0, y: 2000 } }] });
    expect(ent(north.placed[0].id).kind).toBe("symbol");
    await expect(run("insert_symbols", { symbols: [{ symbol: "unicorn", position: { x: 0, y: 0 } }] })).rejects.toThrow(/no symbol/);
    expect(store().undoStack.every((p) => p.label.startsWith("Agent: "))).toBe(true);
  });
});

describe("batches", () => {
  test("add_shapes styles shapes as they are drawn, in one undo step", async () => {
    const r = await run("add_shapes", {
      shapes: [
        { kind: "circle", center: { x: 0, y: 0 }, r: 5, color: "#ff00aa", fill: "solid" },
        { kind: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 0 }, color: "#00ff00", penWeight: 0.7, dash: "dashed" },
        { kind: "polyline", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], fill: "solid" },
      ],
    });
    expect(ent(r.added[0].id).style).toMatchObject({ color: "#ff00aa", fill: "solid" });
    expect(ent(r.added[1].id).style).toMatchObject({ color: "#00ff00", penWeight: 0.7, dash: "dashed" });
    expect(r.fillSkippedOpenShapes).toEqual([r.added[2].id]);
    expect(store().undoStack.length).toBe(1);
  });

  test("walls, then doors and windows (two in one wall), are one step each", async () => {
    const w = await run("add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 6000, y: 0 }, thickness: 150 }, { a: { x: 6000, y: 0 }, b: { x: 6000, y: 4000 }, thickness: 150 }] });
    expect(w.added.length).toBe(2);
    const s = await run("insert_symbols", {
      symbols: [
        { symbol: "window", position: { x: 1500, y: 0 }, wallId: w.added[0].id },
        { symbol: "door-single", position: { x: 4000, y: 50 }, wallId: w.added[0].id },
        { symbol: "north", position: { x: 0, y: 5000 } },
        { symbol: "north", position: { x: 500, y: 5000 } },
      ],
    });
    expect(s.placed.length).toBe(4);
    expect(ent(w.added[0].id).openings.length).toBe(2);
    expect(store().undoStack.length).toBe(2);
    store().undo();
    expect(ent(w.added[0].id).openings ?? []).toEqual([]);
    expect(store().doc.entities.length).toBe(2);
    store().redo();
    expect(ent(w.added[0].id).openings.length).toBe(2);
    expect(store().doc.entities.length).toBe(4);
  });

  test("a door far from the wall it names is refused, with the right wall in the message", async () => {
    const w = await run("add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 6000, y: 0 } }, { a: { x: 0, y: 4000 }, b: { x: 6000, y: 4000 } }] });
    const [low, high] = w.added.map((x: any) => x.id);
    await expect(run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 3000, y: 4000 }, wallId: low }] })).rejects.toThrow(new RegExp(`4000 mm away from wall ${low}. The wall nearest to that position is ${high}`));
    expect(ent(low).openings ?? []).toEqual([]);
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 3000, y: 4000 }, wallId: high }] });
    expect(ent(high).openings.length).toBe(1);
  });

  test("symbols that fit are placed and the others reported", async () => {
    const r = await run("insert_symbols", { symbols: [{ symbol: "unicorn", position: { x: 0, y: 0 } }, { symbol: "north", position: { x: 0, y: 0 } }] });
    expect(r.placed.length).toBe(1);
    expect(r.failed).toEqual([{ item: 0, error: expect.stringMatching(/no symbol 'unicorn'/) }]);
    expect(store().doc.entities.length).toBe(1);
    expect(store().undoStack.length).toBe(1);
  });

  test("one bad item stops the whole batch and is named", async () => {
    await expect(run("add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 9, y: 0 } }, { a: { x: 1, y: 1 }, b: { x: 1, y: 1 } }] })).rejects.toThrow(/walls\[1\]: a and b are the same point/);
    await expect(run("add_dimensions", { dimensions: [] })).rejects.toThrow(/1 to 100/);
    expect(store().doc.entities.length).toBe(0);
    expect(store().undoStack.length).toBe(0);
  });
});

describe("scale and size warnings", () => {
  const plate = { kind: "rect", center: { x: 0, y: 0 }, width: 80, height: 50 };
  const width = { type: "horizontal", p1: { x: -40, y: -25 }, p2: { x: 40, y: -25 }, offset: -10 };

  test("the plate from the live run: 1:48 dimensions warn, and the suggested fix clears it", async () => {
    await add([plate]);
    const d = await run("add_dimensions", { dimensions: [width] });
    expect(d.warnings[0]).toMatch(/far too big.*set_document \{"scale": 1\}/);
    const r = await run("set_document", { scale: 1 });
    expect(r.scale).toBe("1:1");
    expect(r.warnings).toBeUndefined();
  });

  test("new_drawing part and building pick units and scale, and new layers follow", async () => {
    await run("new_drawing", { type: "part", units: "mm" });
    await add([plate]);
    expect((await run("add_dimensions", { dimensions: [width] })).warnings).toBeUndefined();
    expect(store().doc.units).toBe("mm");
    expect((await run("new_drawing", { type: "building", units: "feet" })).scale).toBe("1:48");
    expect((await run("new_drawing", { type: "building", units: "m" })).scale).toBe("1:100");
    expect((await run("set_layer", { name: "Walls" })).scale).toBe("1:100");
    await run("set_document", { scale: 50 });
    expect(store().doc.layers.map((l) => l.scale)).toEqual([50, 50]);
    store().undo();
    expect(store().doc.layers.map((l) => l.scale)).toEqual([100, 100]);
    await expect(run("new_drawing", {})).rejects.toThrow(/part or building/);
  });

  test("text far out of proportion is named; sensible text is not", async () => {
    await run("new_drawing", { type: "part", units: "mm" });
    const r = await run("add_shapes", { shapes: [plate, { kind: "text", text: "A", position: { x: 0, y: 0 }, size: 60 }, { kind: "text", text: "B", position: { x: 0, y: 0 }, size: 5 }] });
    expect(r.warnings).toEqual([`Text too big for a drawing 80 mm across: ${r.added[1].id}. Resize it with move_rotate_scale {"ids", "scale"}.`]);
  });

  test("changing the scale says which text became too small, and the named fix works", async () => {
    const r = await run("add_shapes", { shapes: [plate, { kind: "text", text: "A", position: { x: 0, y: 0 }, size: 5 }] });
    const id = r.added[1].id;
    expect((await run("set_document", { scale: 1 })).warnings[0]).toContain(`Text too small for a drawing 80 mm across: ${id}`);
    await run("move_rotate_scale", { ids: [id], scale: 48 });
    expect((await run("set_document", { units: "mm" })).warnings).toBeUndefined();
    expect((await run("list_entities", { kind: "text" })).entities[0].height).toBeCloseTo(5, 3);
  });

  test("no scale advice when layers differ on purpose or are locked", async () => {
    await add([plate]);
    const l = store().doc.layers[0];
    await run("add_dimensions", { dimensions: [width] });
    store().commit({ label: "detail layer", ops: [{ op: "layer", before: null, after: { ...l, id: "d", name: "Detail", scale: 1 }, index: 1 }] });
    await run("set_layer", { name: "Detail" });
    expect((await run("add_dimensions", { dimensions: [width] })).warnings).toBeUndefined();
  });

  test("setting the same units again adds no undo step", async () => {
    await run("new_drawing", { type: "part", units: "mm" });
    await run("set_document", { units: "mm", scale: 1 });
    expect(store().undoStack.length).toBe(0);
    expect(store().isDirty()).toBe(false);
    await expect(run("set_document", {})).rejects.toThrow(/Give units/);
  });

  test("set_document leaves locked layers alone", async () => {
    const l = store().doc.layers[0];
    store().commit({ label: "lock", ops: [{ op: "layer", before: l, after: { ...l, locked: true }, index: 0 }] });
    await run("set_document", { units: "mm", scale: 1 });
    expect(store().doc.layers[0].scale).toBe(48);
  });
});

describe("results stay sound", () => {
  test("trim and extend ignore hidden layers and dimensions unless they are named", async () => {
    const [cut, wall] = await add([
      { kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
      { kind: "line", a: { x: 80, y: -9 }, b: { x: 80, y: 9 } },
    ]);
    await run("set_layer", { name: "Hidden" });
    const [ghost] = await add([{ kind: "line", a: { x: 30, y: -9 }, b: { x: 30, y: 9 } }]);
    const l = store().doc.layers[1];
    store().commit({ label: "hide", ops: [{ op: "layer", before: l, after: { ...l, visible: false }, index: 1 }] });
    await run("trim", { id: cut, pick: { x: 10, y: 0 } });
    expect(ent(cut).a.x).toBeCloseTo(80, 9);
    store().undo();
    await run("trim", { id: cut, pick: { x: 10, y: 0 }, cutters: [ghost, wall] });
    expect(ent(cut).a.x).toBeCloseTo(30, 9);
  });

  test("runaway scaling is refused and changes nothing", async () => {
    const [c] = await add([{ kind: "circle", center: { x: 5, y: 0 }, r: 5 }]);
    await expect(run("copy_entities", { ids: [c], scale: 100, count: 200 })).rejects.toThrow(/too big or too far/);
    await expect(run("move_rotate_scale", { ids: [c], scale: 1e7, about: { x: 1e7, y: 0 } })).rejects.toThrow(/too big or too far/);
    expect(store().doc.entities.length).toBe(1);
    expect(ent(c).r).toBe(5);
  });
});
