// Import DXF into an existing drawing, and the unit prompt for unitless files.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { askDxfUnits, settle, useDialogStore } from "../src/state/dialogs";
import { installDom, uninstallDom } from "./dom/setup";

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const dxf = (header: (string | number)[], blocks: (string | number)[], entities: (string | number)[]) =>
  raw(0, "SECTION", 2, "HEADER", ...header, 0, "ENDSEC", 0, "SECTION", 2, "BLOCKS", ...blocks, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF");
const BLK = [0, "BLOCK", 2, "B", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0, 0, "ENDBLK"];
const SAMPLE = dxf([9, "$INSUNITS", 70, 4], BLK, [0, "LINE", 8, "WALLS", 10, 0, 20, 0, 11, 100, 21, 0, 0, "LWPOLYLINE", 8, "0", 90, 3, 70, 1, 10, 0, 20, 0, 10, 5, 20, 0, 10, 5, 20, 5, 0, "INSERT", 8, "WALLS", 2, "B", 10, 20, 20, 20]);

const prepared = () => {
  const s = new Session(newDocument());
  s.doc.units = "mm";
  expect(execute(s, "draw.line", { from: [0, 0], to: [10, 0], id: "mine" }).ok).toBe(true);
  return s;
};

describe("import.dxf merge", () => {
  test("adds prefixed layers, blocks and objects as one undoable step", () => {
    const s = prepared();
    const before = JSON.stringify(s.doc);
    const layersBefore = s.doc.layers.map((l) => l.name);
    const r = execute(s, "import.dxf", { text: SAMPLE, merge: true, prefix: "plan" });
    expect(r.ok).toBe(true);
    const data = (r as { data: { merged: { layers: number; symbols: number; entities: number } } }).data;
    expect(data.merged).toEqual({ layers: 2, symbols: 1, entities: 3 });
    expect(s.doc.entities).toHaveLength(4);
    expect(s.doc.entities[0].id).toBe("mine");
    expect(s.doc.layers.map((l) => l.name)).toEqual([...layersBefore, "plan / 0", "plan / WALLS"]);
    expect(s.doc.symbols).toHaveLength(1);
    const walls = s.doc.layers.find((l) => l.name === "plan / WALLS")!;
    expect(s.doc.entities.filter((e) => e.layerId === walls.id)).toHaveLength(2);
    const inst = s.doc.entities.find((e) => e.kind === "symbol") as { symbolId: string };
    expect(inst.symbolId).toBe(s.doc.symbols[0].id);
    expect(s.doc.symbols[0].entities[0].layerId).toBe(s.doc.layers.find((l) => l.name === "plan / 0")!.id);
    expect(s.doc.activeLayerId).toBeDefined();
    expect(s.state.undoStack.length).toBe(2); // the line, then the import
    s.undo();
    expect(JSON.stringify(s.doc)).toBe(before);
    s.redo();
    expect(s.doc.entities).toHaveLength(4);
  });
  test("merging twice never collides ids, and layer names stay unique", () => {
    const s = prepared();
    expect(execute(s, "import.dxf", { text: SAMPLE, merge: true }).ok).toBe(true);
    expect(execute(s, "import.dxf", { text: SAMPLE, merge: true }).ok).toBe(true);
    const ids = [...s.doc.entities.map((e) => e.id), ...s.doc.symbols.map((d) => d.id), ...s.doc.layers.map((l) => l.id)];
    expect(new Set(ids).size).toBe(ids.length);
    const names = s.doc.layers.map((l) => l.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("dxf / walls (2)");
    expect(s.doc.entities).toHaveLength(7);
  });
  test("without merge it still replaces the drawing, and reports unitsDetected", () => {
    const s = prepared();
    const r = execute(s, "import.dxf", { text: SAMPLE });
    expect(r).toMatchObject({ ok: true, data: { entityCount: 3, unitsDetected: true } });
    expect(s.doc.entities).toHaveLength(3);
    const u = execute(prepared(), "import.dxf", { text: dxf([], [], [0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0]) });
    expect(u).toMatchObject({ ok: true, data: { unitsDetected: false } });
  });
  test("scale and units arguments", () => {
    const s = prepared();
    const r = execute(s, "import.dxf", { text: dxf([], [], [0, "LINE", 8, "A", 10, 0, 20, 0, 11, 2, 21, 0]), units: "m", scale: 50, merge: true });
    expect(r.ok).toBe(true);
    const l = s.doc.entities.filter((e) => e.kind === "line")[1] as { b: { x: number } };
    expect(l.b.x).toBe(2000);
    expect(s.doc.layers.find((x) => x.name === "DXF / A")!.scale).toBe(50);
    expect(execute(s, "import.dxf", { text: SAMPLE, scale: 0 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "import.dxf", { text: SAMPLE, merge: "yes" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });
  test("a binary DXF is refused with an actionable error and leaves the drawing alone", () => {
    const s = prepared();
    const r = execute(s, "import.dxf", { text: "AutoCAD Binary DXF\r\n\x1a\x00", merge: true });
    expect(r).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect((r as { error: { message: string } }).error.message).toContain("ASCII DXF");
    expect(s.doc.entities).toHaveLength(1);
  });
});

describe("unit prompt dialog", () => {
  beforeEach(() => useDialogStore.setState({ queue: [] }));
  test("resolves with the choice, or null when cancelled", async () => {
    const a = askDxfUnits("plan.dxf", "inches");
    const req = useDialogStore.getState().queue[0];
    expect(req).toMatchObject({ kind: "dxfUnits", fileName: "plan.dxf", initial: "inches" });
    settle(req.id, { units: "feet", scale: 50 });
    expect(await a).toEqual({ units: "feet", scale: 50 });
    const b = askDxfUnits("plan.dxf");
    settle(useDialogStore.getState().queue[0].id, null);
    expect(await b).toBeNull();
  });
});

describe("unit prompt dialog, rendered", () => {
  let root: { render(n: unknown): void; unmount(): void };
  let box: HTMLElement;
  let act: (f: () => Promise<void>) => Promise<void>;
  let createElement: (c: unknown) => unknown;
  let AppDialogs: unknown;
  beforeAll(async () => {
    installDom();
    const { createRoot } = await import("react-dom/client");
    const react = await import("react");
    act = react.act as never;
    createElement = react.createElement as never;
    AppDialogs = (await import("../src/components/AppDialogs")).AppDialogs;
    box = document.createElement("div");
    document.body.appendChild(box);
    root = createRoot(box);
  });
  afterAll(async () => {
    await act(async () => root.unmount());
    uninstallDom();
  });
  test("picking units and a scale answers the request", async () => {
    useDialogStore.setState({ queue: [] });
    await act(async () => root.render(createElement(AppDialogs)));
    let p!: ReturnType<typeof askDxfUnits>;
    await act(async () => void (p = askDxfUnits("plan.dxf")));
    expect(box.textContent).toContain("plan.dxf");
    const sel = box.querySelector("select") as HTMLSelectElement;
    const input = box.querySelector("input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, "architectural");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1:50");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void ([...box.querySelectorAll("button")].find((b) => b.textContent === "Import") as HTMLElement).click());
    expect(await p).toEqual({ units: "architectural", scale: 50 });
    // A bad scale keeps the dialog open; Cancel answers null.
    let q!: ReturnType<typeof askDxfUnits>;
    await act(async () => void (q = askDxfUnits("x.dxf")));
    const inp = box.querySelector("input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(inp, "abc");
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void ([...box.querySelectorAll("button")].find((b) => b.textContent === "Import") as HTMLElement).click());
    expect(box.textContent).toContain("above zero");
    await act(async () => void ([...box.querySelectorAll("button")].find((b) => b.textContent === "Cancel") as HTMLElement).click());
    expect(await q).toBeNull();
  });
});
