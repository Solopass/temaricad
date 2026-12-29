// Second-pass audit fixes that need a browser-like DOM: stale save handle, clipboard fallback, file-input errors.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);
beforeAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { openDrawing, saveDrawing } = await import("../src/state/fileCommands");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { serializeDocument } = await import("../src/io/nativeJson");
const { copySelection, pasteSelection } = await import("../src/state/clipboard");
const { openFile } = await import("../src/io/platform");

const W = window as unknown as Record<string, unknown>;
const store = () => useDocumentStore.getState();
const line = (id: string, x: number) => ({ id, layerId: store().doc.activeLayerId, kind: "line", a: { x, y: 0 }, b: { x: x + 10, y: 0 } }) as never;
const addLine = (id: string, x: number) => store().commit({ label: "add", ops: [{ op: "add", entity: line(id, x), index: store().doc.entities.length }] });

describe("save handle is tied to the drawing it was opened for", () => {
  test("Save after another drawing loads asks where instead of overwriting the old file", async () => {
    store().load(newDocument(), { name: "Untitled" }); // clean slate: other files share this store
    const writes: string[] = [];
    const handle = { name: "planA.tcad", getFile: async () => new File([serializeDocument(newDocument())], "planA.tcad"), createWritable: async () => ({ write: async () => void writes.push("A"), close: async () => {} }) };
    W.showOpenFilePicker = async () => [handle];
    let picked = 0;
    const other = { name: "b.tcad", getFile: async () => new File([""], "b.tcad"), createWritable: async () => ({ write: async () => void writes.push("B"), close: async () => {} }) };
    W.showSaveFilePicker = async () => (picked++, other);
    await openDrawing();
    expect(store().fileName).toBe("planA.tcad");
    // Saving the opened drawing writes straight back, no picker.
    expect(await saveDrawing()).toBe(true);
    expect(picked).toBe(0);
    expect(writes).toEqual(["A"]);
    // Loaded by some other path (template, recovery, live import).
    store().load(newDocument(), { name: "fresh.tcad" });
    expect(await saveDrawing()).toBe(true);
    expect(picked).toBe(1);
    expect(writes).toEqual(["A", "B"]);
    // And the new handle is remembered for the new drawing.
    expect(await saveDrawing()).toBe(true);
    expect(picked).toBe(1);
    delete W.showOpenFilePicker;
    delete W.showSaveFilePicker;
  });
});

describe("clipboard", () => {
  test("a failed localStorage write does not leave an older copy to be pasted", () => {
    store().load(newDocument(), { name: "c.tcad" });
    addLine("first", 0);
    store().setSelection(["first"]);
    expect(copySelection()).toBe(true);
    addLine("second", 100);
    store().setSelection(["second"]);
    // Storage that refuses writes (quota), but still holds the earlier copy.
    const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    const held = localStorage.getItem("temaricad.clip.v1");
    expect(held).toBeTruthy();
    const full = {
      getItem: (k: string) => store_.get(k) ?? null,
      removeItem: (k: string) => void store_.delete(k),
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    };
    const store_ = new Map([["temaricad.clip.v1", held!]]);
    Object.defineProperty(globalThis, "localStorage", { value: full, configurable: true });
    try {
      expect(copySelection()).toBe(true);
      const before = store().doc.entities.length;
      expect(pasteSelection()).toBe(true);
      const pasted = store().doc.entities.slice(before);
      expect(pasted).toHaveLength(1);
      // Pasted copy of "second" (x from 100), not "first" (x from 0).
      expect((pasted[0] as { a: { x: number } }).a.x).toBeGreaterThan(90);
    } finally {
      Object.defineProperty(globalThis, "localStorage", real);
    }
  });
});

describe("openFile <input> fallback", () => {
  test("a read error rejects instead of hanging", async () => {
    let input: HTMLInputElement | undefined;
    const create = document.createElement.bind(document);
    document.createElement = ((tag: string) => {
      const el = create(tag);
      if (tag === "input") {
        input = el as HTMLInputElement;
        el.click = () => {
          Object.defineProperty(input, "files", { value: [{ name: "x.tcad", arrayBuffer: async () => Promise.reject(new Error("read failed")) }] });
          void (input!.onchange as () => Promise<void>)();
        };
      }
      return el;
    }) as typeof document.createElement;
    try {
      await expect(openFile([{ name: "All", extensions: ["*"] }])).rejects.toThrow("\"x.tcad\" could not be read");
    } finally {
      document.createElement = create;
    }
  });
});
