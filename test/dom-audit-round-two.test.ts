// Second-pass audit regressions that need a DOM: layout PNG export, download URL lifetime,
// "another drawing was opened meanwhile" guards, Get Info on a zero-length line, and a command
// that is half-finished when a new drawing loads.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom, type RecordedCtx } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { ViewportController } = await import("../src/canvas/controller");
const { SymbolsPalette } = await import("../src/components/SymbolsPalette");
const { runCommand } = await import("../src/input/runCommand");
const { saveFile } = await import("../src/io/platform");
const { exportPngFile, importDxfIntoDrawing, openDrawing } = await import("../src/state/fileCommands");
const { useDialogStore } = await import("../src/state/dialogs");
const { describeSelection } = await import("../src/state/inspect");
const { makeLayout, useLayoutStore } = await import("../src/state/layouts");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");

afterAll(uninstallDom);
const S = () => useDocumentStore.getState();
const W = window as unknown as Record<string, unknown>;
beforeAll(() => {
  delete W.__TAURI_INTERNALS__;
});
beforeEach(() => {
  const d = newDocument();
  d.units = "mm";
  S().load(d);
  useDialogStore.setState({ queue: [] });
});
afterEach(() => {
  useLayoutStore.getState().setActive(null);
  delete W.showOpenFilePicker;
});

const line = (id: string, a: [number, number], b: [number, number], layerId: string) => ({ id, layerId, kind: "line" as const, a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] } });

describe("layout PNG export", () => {
  test("entities on layers that do not plot stay out of a layout's PNG", async () => {
    const proto = (globalThis as unknown as { HTMLCanvasElement: { prototype: Record<string, unknown> } }).HTMLCanvasElement.prototype;
    let calls: RecordedCtx["calls"] = [];
    proto.toBlob = function (this: HTMLCanvasElement, cb: (b: Blob) => void) {
      calls = (this.getContext("2d") as unknown as RecordedCtx).calls;
      cb(new Blob(["png"]));
    };
    URL.createObjectURL = () => "blob:x";
    const strokes = async (withHidden: boolean) => {
      const d = newDocument();
      d.units = "mm";
      const [l1] = d.layers;
      d.layers = [l1, { ...l1, id: "nop", name: "No plot", plot: false }];
      d.entities = [line("a", [0, 0], [500, 0], l1.id), ...(withHidden ? [line("b", [0, 100], [500, 100], "nop")] : [])];
      const layout = makeLayout(d, "L");
      d.layouts = [layout];
      S().load(d);
      useLayoutStore.getState().setActive(layout.id);
      await exportPngFile();
      return calls.filter(([n]) => n === "lineTo").length;
    };
    const without = await strokes(false);
    const withIt = await strokes(true);
    expect(without).toBeGreaterThan(0);
    expect(withIt).toBe(without);
  });
});

describe("saveFile download", () => {
  test("a file that took longer than a click counts goes to the downloads", async () => {
    delete W.__TAURI_INTERNALS__;
    W.showSaveFilePicker = async () => { throw Object.assign(new Error("Must be handling a user gesture"), { name: "SecurityError" }); };
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => {};
    try {
      expect(await saveFile({ suggestedName: "job.zip", filters: [], data: new Uint8Array([1]) })).toEqual({ name: "job.zip", path: null });
    } finally {
      delete W.showSaveFilePicker;
    }
  });
  test("the object URL is kept for 30 seconds", async () => {
    // Other test files may leave a fake Tauri runtime or file picker behind; this is the plain browser download.
    delete W.__TAURI_INTERNALS__;
    delete W.showSaveFilePicker;
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (typeof ms === "number" && ms >= 1000) delays.push(ms);
      return real(fn, 0, ...rest);
    }) as typeof setTimeout;
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => {};
    try {
      await saveFile({ suggestedName: "a.txt", filters: [], data: new Uint8Array([1]) });
    } finally {
      globalThis.setTimeout = real;
    }
    expect(delays).toContain(30_000);
    expect(delays).not.toContain(1000);
  });
});

describe("another drawing opened while a dialog or picker was up", () => {
  test("Import DXF into Drawing does not merge into the new drawing", async () => {
    const dxf = "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDSEC\n0\nEOF\n";
    W.showOpenFilePicker = async () => [{ name: "a.dxf", getFile: async () => new File([dxf], "a.dxf") }];
    const run = importDxfIntoDrawing();
    // The picker is async: replace the drawing before it resolves.
    S().load(newDocument());
    await run;
    expect(S().doc.entities).toHaveLength(0);
    // Unchanged drawing: the import goes through.
    W.showOpenFilePicker = async () => [{ name: "a.dxf", getFile: async () => new File([dxf], "a.dxf") }];
    await importDxfIntoDrawing();
    await Promise.resolve();
    expect(S().doc.entities.length).toBeGreaterThan(0);
  });

  test("File > Open of a wrong file keeps the open drawing", async () => {
    const d = newDocument();
    S().load({ ...d, entities: [line("a", [0, 0], [10, 0], d.layers[0].id)] });
    const seq = S().loadSeq;
    for (const name of ["a.dxf", "a.tcad", "a.txt"])
      for (const text of ["", "not a drawing", "{}", "AC1032\0\0"]) {
        W.showOpenFilePicker = async () => [{ name, getFile: async () => new File([text], name) }];
        await openDrawing();
        await importDxfIntoDrawing();
        expect(S().loadSeq).toBe(seq);
        expect(S().doc.entities.map((e) => e.id)).toEqual(["a"]);
      }
  });

  const withLine = () => {
    S().commit({ label: "add", ops: [{ op: "add", entity: line("a", [0, 0], [10, 0], S().doc.layers[0].id), index: 0 }] });
    S().setSelection(["a"]);
  };
  /** A different drawing that happens to have an object with the same id selected, so a stale answer would find it. */
  const loadOther = () => {
    const d = newDocument();
    d.units = "mm";
    d.entities = [line("a", [0, 0], [10, 0], d.layers[0].id)];
    S().load(d);
    S().setSelection(["a"]);
  };
  const answerPrompt = (v: string) => {
    const q = useDialogStore.getState().queue[0];
    expect(q?.kind).toBe("prompt");
    (q as { resolve(v: string | null): void }).resolve(v);
  };

  test("Arrange > Make Symbol does not make a symbol in the new drawing", async () => {
    withLine();
    runCommand("arrange.symbol", { cancelTool() {} } as never);
    loadOther();
    answerPrompt("Thing");
    await Promise.resolve();
    await Promise.resolve();
    expect(S().doc.symbols).toHaveLength(0);
  });

  test("Make in the Symbols palette does the same", async () => {
    withLine();
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(createElement(SymbolsPalette, { onClose() {} })));
    const make = [...box.querySelectorAll("button")].find((b) => b.textContent === "Make") as HTMLElement;
    await act(async () => void make.click());
    loadOther();
    answerPrompt("Thing");
    await act(async () => {
      await Promise.resolve();
    });
    expect(S().doc.symbols).toHaveLength(0);
    await act(async () => root.unmount());
    box.remove();
  });
});

describe("Get Info", () => {
  test("typing the same point for both ends of a line changes nothing", () => {
    S().commit({ label: "add", ops: [{ op: "add", entity: line("a", [0, 0], [10, 0], S().doc.layers[0].id), index: 0 }] });
    S().setSelection(["a"]);
    const info = describeSelection()!;
    const before = S().doc;
    info.apply({ x1: 3, y1: 3, x2: 3, y2: 3 });
    expect(S().doc).toBe(before);
    info.apply({ x1: 0, y1: 0, x2: 20, y2: 0 });
    expect((S().doc.entities[0] as ReturnType<typeof line>).b.x).toBe(20);
  });
});

describe("a command in progress when a drawing loads", () => {
  test("the Line tool forgets its first point", () => {
    const host = document.createElement("div");
    const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
    host.append(grid, stat, over);
    document.body.appendChild(host);
    const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
    for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
    over.setPointerCapture = () => {};
    over.releasePointerCapture = () => {};
    const c = new ViewportController(host, grid, stat, over);
    useToolStore.getState().setTool("line");
    const ptr = (type: string, x: number, y: number) => new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true });
    const click = (x: number, y: number) => {
      over.dispatchEvent(ptr("pointermove", x, y));
      over.dispatchEvent(ptr("pointerdown", x, y));
      over.dispatchEvent(ptr("pointerup", x, y));
    };
    click(200, 200);
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    click(400, 300); // would have closed a line from the old drawing's first point
    expect(S().doc.entities).toHaveLength(0);
    click(500, 350);
    expect(S().doc.entities).toHaveLength(1);
    c.dispose();
    useToolStore.getState().setTool("select");
  });
});
