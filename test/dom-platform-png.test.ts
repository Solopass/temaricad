// File picker filters and PNG export, with a DOM.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

// Another test file may leave a fake Tauri runtime behind; these tests are about the browser path.
beforeAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { openFile } = await import("../src/io/platform");
const { openDrawing, exportPngFile } = await import("../src/state/fileCommands");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");

const W = window as unknown as Record<string, unknown>;
const ALL = [{ name: "Drawing", extensions: ["tcad"] }, { name: "All files", extensions: ["*"] }];

describe("openFile with a wildcard filter", () => {
  test("showOpenFilePicker never sees '.*'", async () => {
    let opts: { types?: { accept: Record<string, string[]> }[] } | undefined;
    W.showOpenFilePicker = async (o: typeof opts) => {
      opts = o;
      return [{ name: "a.tcad", getFile: async () => new File(["x"], "a.tcad") }];
    };
    await openFile(ALL);
    expect(JSON.stringify(opts)).not.toContain(".*");
    expect(opts!.types!.length).toBe(1);
    // Only a wildcard: no `types` option at all.
    await openFile([{ name: "All files", extensions: ["*"] }]);
    expect("types" in opts!).toBe(false);
    delete W.showOpenFilePicker;
  });
  test("the <input> fallback leaves accept unset for a wildcard", async () => {
    let input: HTMLInputElement | undefined;
    const create = document.createElement.bind(document);
    document.createElement = ((tag: string) => {
      const el = create(tag);
      if (tag === "input") {
        input = el as HTMLInputElement;
        el.click = () => input!.dispatchEvent(new Event("cancel"));
      }
      return el;
    }) as typeof document.createElement;
    await openFile(ALL);
    expect(input!.accept).toBe("");
    await openFile([{ name: "Drawing", extensions: ["tcad"] }]);
    expect(input!.accept).toBe(".tcad");
    document.createElement = create;
  });
  test("openDrawing reports a picker failure instead of rejecting", async () => {
    W.showOpenFilePicker = async () => {
      throw new TypeError("Invalid extension");
    };
    await openDrawing();
    delete W.showOpenFilePicker;
  });
});

describe("PNG export", () => {
  test("a drawing only on a non-plotting layer is not cropped to a 1 mm box", async () => {
    const sizes: [number, number][] = [];
    const proto = (globalThis as unknown as { HTMLCanvasElement: { prototype: Record<string, unknown> } }).HTMLCanvasElement.prototype;
    proto.toBlob = function (this: HTMLCanvasElement, cb: (b: Blob) => void) {
      sizes.push([this.width, this.height]);
      cb(new Blob(["png"]));
    };
    URL.createObjectURL = () => "blob:x";
    const run = async (plot: boolean | undefined) => {
      const d = newDocument();
      d.layers[0] = { ...d.layers[0], ...(plot === undefined ? {} : { plot }) };
      d.entities.push({ id: "l", layerId: d.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 } });
      useDocumentStore.getState().load(d);
      await exportPngFile();
      return sizes[sizes.length - 1];
    };
    const [w0, h0] = await run(false);
    const empty = newDocument();
    useDocumentStore.getState().load(empty);
    await exportPngFile();
    expect([w0, h0]).toEqual(sizes[sizes.length - 1]);
    // And a plotting layer still frames the drawing (a wide, flat box).
    const [w1, h1] = await run(true);
    expect(w1).toBeGreaterThan(h1 * 3);
  });
});
