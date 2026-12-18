// DOM regression tests: inline text editor races, title-block sheet number, tool palette keyboard,
// paper-space PNG export and viewport-hidden layers in the tool context.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, recordingContext, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { InlineTextOverlay } = await import("../src/components/InlineTextOverlay");
const { TitleFields } = await import("../src/components/TitleBlockDialog");
const { ToolsPalette } = await import("../src/components/ToolsPalette");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { useLayoutStore, makeLayout } = await import("../src/state/layouts");
const { exportPngFile } = await import("../src/state/fileCommands");
const { ViewportController } = await import("../src/canvas/controller");
const { worldToScreen } = await import("../src/canvas/camera");
const S = () => useDocumentStore.getState();

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
beforeAll(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
afterAll(async () => {
  await act(async () => root.unmount());
  uninstallDom();
});
const render = (el: unknown) => act(async () => root.render(el as never));
const reqEvent = (initial: string, onCommit: (t: string) => void) =>
  act(async () => {
    window.dispatchEvent(new CustomEvent("temaricad:text-edit", { detail: { x: 10, y: 10, initial, fontSizePx: 12, onCommit } }));
    await new Promise((r) => setTimeout(r, 20));
  });
const typeInto = (el: HTMLTextAreaElement | HTMLInputElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("InlineTextOverlay", () => {
  test("a second request commits the first text and keeps the second editor open", async () => {
    await render(createElement(InlineTextOverlay));
    const got: string[] = [];
    await reqEvent("", (t) => got.push(`a:${t}`));
    await typeInto(box.querySelector("textarea")!, "first");
    await reqEvent("", (t) => got.push(`b:${t}`));
    expect(got).toEqual(["a:first"]);
    const ta = box.querySelector("textarea") as HTMLTextAreaElement;
    expect(ta).not.toBeNull();
    await typeInto(ta, "second");
    await act(async () => void ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(got).toEqual(["a:first", "b:second"]);
    await render(null);
  });
});

describe("TitleFields sheet number", () => {
  test("clearing Sheet no. commits once, not again on unmount", async () => {
    S().load({ ...newDocument(), units: "mm" });
    await render(createElement(TitleFields));
    const input = [...box.querySelectorAll("input")][4] as HTMLInputElement;
    expect(input.value).toBe("1");
    await typeInto(input, "");
    await act(async () => void input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    const steps = S().undoStack.length;
    await render(null);
    expect(S().undoStack.length).toBe(steps);
  });
});

describe("ToolsPalette keyboard", () => {
  test("Enter and Space on a tool button select the tool", async () => {
    useToolStore.getState().setTool("select"); // whatever test ran before
    await render(createElement(ToolsPalette));
    const line = [...box.querySelectorAll("button[aria-pressed]")].find((b) => b.getAttribute("aria-pressed") === "false") as HTMLButtonElement;
    expect(line).toBeTruthy();
    useToolStore.getState().setTool("select");
    const want = useToolStore.getState().tool;
    expect(want).toBe("select");
    await act(async () => void line.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    const after = useToolStore.getState().tool;
    expect(after).not.toBe("select");
    useToolStore.getState().setTool("select");
    await act(async () => void line.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
    expect(useToolStore.getState().tool).toBe(after);
    await render(null);
  });
});

describe("Export PNG in a layout", () => {
  test("draws the paper-space sheet (viewport frames) when a layout is open", async () => {
    const doc = newDocument();
    doc.units = "mm";
    S().load(doc);
    const layout = makeLayout(S().doc, "L1");
    S().commit({ label: "layout", ops: [{ op: "docProps", before: { layouts: undefined }, after: { layouts: [layout] } }] });
    useLayoutStore.getState().setActive(layout.id);
    const ctx = recordingContext();
    const protoGet = HTMLCanvasElement.prototype.getContext;
    const protoBlob = HTMLCanvasElement.prototype.toBlob;
    let size = { w: 0, h: 0 };
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      size = { w: this.width, h: this.height };
      return ctx as never;
    } as never;
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) {
      cb(new Blob([new Uint8Array([1])], { type: "image/png" }));
    } as never;
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    const saved: string[] = [];
    (window as unknown as Record<string, unknown>).showSaveFilePicker = async (o: { suggestedName: string }) => ({
      name: o.suggestedName,
      createWritable: async () => ({ write: async () => void saved.push(o.suggestedName), close: async () => {} }),
    });
    try {
      await exportPngFile();
      await new Promise((r) => setTimeout(r, 30));
      expect(ctx.calls.some(([n]) => n === "strokeRect")).toBe(true);
      expect(Math.max(size.w, size.h)).toBe(3200);
    } finally {
      HTMLCanvasElement.prototype.getContext = protoGet;
      HTMLCanvasElement.prototype.toBlob = protoBlob;
      useLayoutStore.getState().setActive(null);
    }
  });
});

describe("ToolContext.layerHidden", () => {
  test("a layer frozen in the viewport under the pointer is hidden to tools", () => {
    const doc = newDocument();
    doc.units = "mm";
    S().load(doc);
    const lid = S().doc.layers[0].id;
    const layout = makeLayout(S().doc, "L1");
    const vp = { ...layout.viewports[0], layerOverrides: { [lid]: { frozen: true } } };
    const withVp = { ...layout, viewports: [vp] };
    S().commit({ label: "layout", ops: [{ op: "docProps", before: { layouts: undefined }, after: { layouts: [withVp] } }] });
    useLayoutStore.getState().setActive(layout.id);
    const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
    const host = document.createElement("div");
    const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
    host.append(grid, stat, over);
    document.body.appendChild(host);
    for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
    const c = new ViewportController(host, grid, stat, over);
    try {
      const priv = c as unknown as { pointer: unknown; toolContext(): { layerHidden?(id: string): boolean }; screenOf(p: { x: number; y: number }): { x: number; y: number } };
      const cam = (c as unknown as { cam: Parameters<typeof worldToScreen>[0] }).cam;
      priv.pointer = { screen: worldToScreen(cam, { x: vp.x + vp.w / 2, y: vp.y + vp.h / 2 }), shift: false, alt: false, ctrl: false };
      expect(priv.toolContext().layerHidden?.(lid)).toBe(true);
      priv.pointer = null;
      expect(priv.toolContext().layerHidden?.(lid)).toBe(false);
    } finally {
      c.dispose();
      useLayoutStore.getState().setActive(null);
    }
  });
});
