import { beforeEach, describe, expect, test } from "bun:test";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { AgentToolError, runAgentTool, type AgentHost } from "../src/agent/tools";
import { AGENT_TOOLS } from "../src/agent/toolDefs";

const store = () => useDocumentStore.getState();
let confirmAnswer = true;
let asked: string[] = [];
let zooms = 0;
const host: AgentHost = {
  confirm: async (m) => {
    asked.push(m);
    return confirmAnswer;
  },
  zoomFit: () => void zooms++,
};
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>;

beforeEach(() => {
  store().load(newDocument());
  confirmAnswer = true;
  asked = [];
  zooms = 0;
});

describe("agent tool definitions", () => {
  test("every tool has a name, description and object schema", () => {
    for (const t of AGENT_TOOLS) {
      expect(t.name).toMatch(/^[a-z_]+$/);
      expect(t.description.length).toBeGreaterThan(10);
      expect(t.inputSchema.type).toBe("object");
    }
  });
});

describe("add_shapes schema", () => {
  // llama.cpp keeps schema property order in its grammar: required fields must come right after
  // `kind`, or a model that already wrote a later field can never add them (text size bug, 2026-12-17).
  test("one branch per kind, kind first, required fields before optional ones", () => {
    const add = AGENT_TOOLS.find((t) => t.name === "add_shapes")!;
    const branches = (add.inputSchema as any).properties.shapes.items.anyOf as any[];
    expect(branches.map((b) => b.properties.kind.const)).toEqual(["line", "polyline", "path", "curve", "rect", "rect", "slot", "circle", "arc", "ellipse", "polygon", "text"]);
    for (const b of branches) {
      const keys = Object.keys(b.properties);
      expect(keys.slice(0, b.required.length)).toEqual(b.required);
      expect(b.additionalProperties).toBe(false);
    }
    expect(branches.at(-1).required).toEqual(["kind", "text", "position", "size"]);
  });

  test("fill comes before color, the order models write them in", () => {
    const shapes = (AGENT_TOOLS.find((t) => t.name === "add_shapes")!.inputSchema as any).properties.shapes.items.anyOf;
    for (const b of shapes) {
      const keys = Object.keys(b.properties);
      if (keys.includes("fill")) expect(keys.indexOf("fill")).toBeLessThan(keys.indexOf("color"));
    }
  });

  test("every tool, and every item inside its lists, puts required arguments first (grammar order)", () => {
    let checked = 0;
    const walk = (name: string, sch: any) => {
      if (!sch || typeof sch !== "object") return;
      if (sch.properties) {
        const req: string[] = sch.required ?? [];
        expect([name, Object.keys(sch.properties).slice(0, req.length)]).toEqual([name, req]);
        checked++;
        for (const [k, v] of Object.entries(sch.properties)) walk(`${name}.${k}`, v);
      }
      walk(`${name}[]`, sch.items);
      (sch.anyOf ?? []).forEach((b: unknown, i: number) => walk(`${name}|${i}`, b));
    };
    for (const t of AGENT_TOOLS) walk(t.name, t.inputSchema);
    expect(checked).toBeGreaterThan(AGENT_TOOLS.length);
  });
});

describe("add_shapes", () => {
  test("adds a batch as one undo step with mm geometry and degrees converted", async () => {
    const r = await run("add_shapes", {
      shapes: [
        { kind: "rect", center: { x: 0, y: 0 }, width: 100, height: 60 },
        { kind: "circle", center: { x: 0, y: 0 }, r: 10 },
        { kind: "arc", center: { x: 5, y: 5 }, r: 3, startDeg: 0, endDeg: 90 },
        { kind: "text", position: { x: 1, y: 2 }, text: "hello", size: 144 },
      ],
    });
    expect(r.added.map((e: any) => e.kind)).toEqual(["rect", "circle", "arc", "text"]);
    expect(store().doc.entities.length).toBe(4);
    expect(store().undoStack.length).toBe(1);
    expect(store().undoStack[0].label).toBe("Agent: add 4 shapes");
    const arc = store().doc.entities.find((e) => e.kind === "arc") as any;
    expect(arc.end).toBeCloseTo(Math.PI / 2, 9);
    const text = store().doc.entities.find((e) => e.kind === "text") as any;
    expect(text.height).toBe(3); // 144 mm in the drawing = 3 mm on paper at 1:48
    await expect(run("add_shapes", { shapes: [{ kind: "text", position: { x: 0, y: 0 }, text: "no size" }] })).rejects.toThrow(/missing 'size'.*144 mm/);
    const { added } = await run("add_shapes", { shapes: [{ kind: "text", position: { x: 0, y: 0 }, text: "small", size: 5 }] });
    const small = store().doc.entities.find((e) => e.id === added[0].id) as any;
    expect(small.height * store().doc.layers[0].scale).toBeCloseTo(5, 9); // 5 mm in the drawing
    expect((await run("list_entities", { kind: "text" })).entities[1].height).toBe(5);
    const alias = await run("add_shapes", { shapes: [{ kind: "text", position: { x: 0, y: 0 }, text: "alias", height: 7 }] });
    const a7 = store().doc.entities.find((e) => e.id === alias.added[0].id) as any;
    expect(a7.height * store().doc.layers[0].scale).toBeCloseTo(7, 9);
    expect(text.layerId).toBe(store().doc.activeLayerId);
    expect(store().index.get(r.added[0].id)).toBeTruthy();
  });

  test("bad arguments are refused with a readable error and change nothing", async () => {
    await expect(run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: -1 }] })).rejects.toThrow(/shapes\[0\] \(circle\): 'r' must be greater than 0/);
    await expect(run("add_shapes", { shapes: [{ kind: "blob" }] })).rejects.toThrow(AgentToolError);
    await expect(run("add_shapes", { shapes: [{ kind: "line", a: { x: 0, y: 0 }, b: { x: "wide", y: 0 } }] })).rejects.toThrow(/not a size/);
    await expect(run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 1, radius: 2 }] })).rejects.toThrow(/unknown field 'radius'/);
    await expect(run("add_shapes", { shapes: [] })).rejects.toThrow(/1 to 100/);
    expect(store().doc.entities.length).toBe(0);
    expect(store().undoStack.length).toBe(0);
  });

  test("refuses a locked layer", async () => {
    const d = newDocument();
    d.layers[0] = { ...d.layers[0], locked: true };
    store().load(d);
    await expect(run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 1 }] })).rejects.toThrow(/is locked/);
  });
});

describe("list, select, transform, delete, layers, undo", () => {
  test("list_entities filters by kind, layer and box", async () => {
    await run("add_shapes", {
      shapes: [
        { kind: "circle", center: { x: 0, y: 0 }, r: 5 },
        { kind: "circle", center: { x: 100, y: 0 }, r: 5 },
        { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } },
      ],
    });
    expect((await run("list_entities", { kind: "circle" })).total).toBe(2);
    expect((await run("list_entities", { bbox: { minX: 90, minY: -10, maxX: 110, maxY: 10 } })).entities[0].center).toEqual({ x: 100, y: 0 });
    expect((await run("list_entities", { layer: "Layer 1" })).total).toBe(3);
    await expect(run("list_entities", { layer: "nope" })).rejects.toThrow(/No layer/);
  });

  test("move_rotate_scale is one undo step and leaves the user's selection alone", async () => {
    const { added } = await run("add_shapes", { shapes: [{ kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }] });
    store().setSelection([]);
    await run("move_rotate_scale", { ids: [added[0].id], dx: 5, dy: 1, angleDeg: 90, about: { x: 0, y: 0 } });
    const line = store().doc.entities[0] as any;
    expect(line.a.x).toBeCloseTo(5, 9);
    expect(line.a.y).toBeCloseTo(1, 9);
    expect(line.b.x).toBeCloseTo(5, 9);
    expect(line.b.y).toBeCloseTo(11, 9);
    expect(store().undoStack.length).toBe(2);
    expect(store().selection.size).toBe(0);
    await expect(run("move_rotate_scale", { ids: [added[0].id] })).rejects.toThrow(/Nothing to do/);
    await expect(run("move_rotate_scale", { ids: ["nope"], dx: 1 })).rejects.toThrow(/No entity/);
  });

  test("locked entities cannot be moved, selected or deleted", async () => {
    const { added } = await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }] });
    const e = store().doc.entities[0];
    store().commit({ label: "Lock", ops: [{ op: "replace", before: e, after: { ...e, locked: true } }] });
    await expect(run("move_rotate_scale", { ids: [added[0].id], dx: 1 })).rejects.toThrow(/Locked/);
    await expect(run("delete_entities", { ids: [added[0].id] })).rejects.toThrow(/Locked/);
    expect(asked.length).toBe(0);
  });

  const circle = (id: string) => ({ id, layerId: store().doc.layers[0].id, kind: "circle" as const, center: { x: 0, y: 0 }, r: 5 });
  const userDraws = (id: string) => store().commit({ label: "Circle", ops: [{ op: "add", entity: circle(id), index: store().doc.entities.length }] });

  test("deleting the user's object asks first; deny changes nothing, allow deletes", async () => {
    userDraws("u1");
    confirmAnswer = false;
    await expect(run("delete_entities", { ids: ["u1"] })).rejects.toThrow(/did not allow/);
    expect(store().doc.entities.length).toBe(1);
    expect(asked[0]).toMatch(/delete 1 object it didn't draw itself \(circle\)/);
    confirmAnswer = true;
    expect((await run("delete_entities", { ids: ["u1"] })).deleted).toBe(1);
    expect(store().doc.entities.length).toBe(0);
  });

  test("the agent deletes what it drew itself without asking, also after changing it", async () => {
    const { added } = await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }] });
    await run("move_rotate_scale", { ids: [added[0].id], dx: 5 });
    expect((await run("delete_entities", { ids: [added[0].id] })).deleted).toBe(1);
    expect(asked).toEqual([]);
  });

  test("an object the user edited, or a mix with the user's objects, asks", async () => {
    const { added } = await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }, { kind: "circle", center: { x: 9, y: 0 }, r: 5 }] });
    userDraws("u1");
    await run("delete_entities", { ids: [added[1].id, "u1"] });
    expect(asked).toEqual([expect.stringContaining("1 object it didn't draw itself")]);
    const e = store().doc.entities.find((x) => x.id === added[0].id)!;
    store().commit({ label: "Move", ops: [{ op: "replace", before: e, after: { ...e } }] });
    await run("delete_entities", { ids: [added[0].id] });
    expect(asked.length).toBe(2);
  });

  test("a piece the agent cut from the user's object is still the user's", async () => {
    store().commit({ label: "Line", ops: [{ op: "add", index: 0, entity: { id: "u1", layerId: store().doc.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } }] });
    await run("split", { id: "u1", at: { x: 5, y: 0 } });
    expect(store().doc.entities.length).toBe(2);
    confirmAnswer = false;
    for (const e of store().doc.entities) await expect(run("delete_entities", { ids: [e.id] })).rejects.toThrow(/did not allow/);
  });

  test("select sets the selection", async () => {
    const { added } = await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }] });
    await run("select", { ids: [added[0].id] });
    expect([...store().selection]).toEqual([added[0].id]);
    await run("select", { ids: [] });
    expect(store().selection.size).toBe(0);
  });

  test("set_layer creates and activates; add_shapes can target a layer by name", async () => {
    expect((await run("set_layer", { name: "Notes" })).created).toBe(true);
    expect((await run("set_layer", { name: "notes" })).created).toBe(false);
    const notes = store().doc.layers.find((l) => l.name === "Notes")!;
    expect(store().doc.activeLayerId).toBe(notes.id);
    await run("add_shapes", { layer: "Layer 1", shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }] });
    expect(store().doc.entities[0].layerId).toBe("layer-1");
  });

  test("undo only undoes the agent's own steps", async () => {
    await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 0, y: 0 }, r: 5 }] });
    store().setUnits("mm"); // the user's own step on top
    await expect(run("undo")).rejects.toThrow(/not the agent's/);
    expect(store().doc.entities.length).toBe(1);
    store().undo(); // user undoes their own step
    await run("add_shapes", { shapes: [{ kind: "circle", center: { x: 9, y: 0 }, r: 5 }] });
    expect((await run("undo", { steps: 5 })).undone).toBe(2);
    expect(store().doc.entities.length).toBe(0);
  });

  test("zoom_fit asks the host; unknown tools are refused", async () => {
    await run("zoom_fit");
    expect(zooms).toBe(1);
    await expect(run("rm_rf")).rejects.toThrow(/Unknown tool/);
  });

  test("get_drawing_info summarises the drawing", async () => {
    await run("add_shapes", { shapes: [{ kind: "rect", center: { x: 0, y: 0 }, width: 100, height: 60 }] });
    const info = await run("get_drawing_info");
    expect(info.entityCount).toBe(1);
    expect(info.byKind).toEqual({ rect: 1 });
    expect(info.bbox).toEqual({ minX: -50, minY: -30, maxX: 50, maxY: 30 });
    expect(info.activeLayer).toBe("Layer 1");
    expect(info.defaultTextHeightMm).toBe(3 * 48);
  });
});
