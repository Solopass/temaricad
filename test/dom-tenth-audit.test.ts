// DOM regressions for the tenth audit: nullable string args on the command line, Space chords,
// trackpad flicks vs wheel ticks, and the inline text editor's size for existing text.
import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { CommandLine } = await import("../src/components/CommandLine");
const { ViewportController, isWheelZoom } = await import("../src/canvas/controller");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const S = () => useDocumentStore.getState();

const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
function mount() {
  const host = document.createElement("div");
  const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
  host.append(grid, stat, over);
  document.body.appendChild(host);
  for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
  return { c: new ViewportController(host, grid, stat, over), over, host };
}

describe("10. command line keeps typed text for nullable string args", () => {
  test("style ids=e1 color=123456 dash=4 sets the colour string", async () => {
    const d = newDocument();
    S().load(d);
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "e1", layerId: S().doc.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 } }, index: 0 }] });
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(createElement(CommandLine)));
    const input = box.querySelector("input") as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      set.call(input, "style ids=e1 color=123456 dash=4");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => root.unmount());
    box.remove();
    const e = S().doc.entities.find((x) => x.id === "e1");
    expect(e?.style?.color).toBe("123456");
    expect(e?.style?.dash).toBe("4");
  });
});

describe("7. Space chords", () => {
  test("Ctrl/Alt/Cmd+Space are not swallowed; plain Space still is", () => {
    S().load(newDocument());
    const { c, host } = mount();
    try {
      const press = (init: KeyboardEventInit) => {
        const ev = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true, ...init });
        window.dispatchEvent(ev);
        window.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
        return ev.defaultPrevented;
      };
      expect(press({})).toBe(true);
      expect(press({ ctrlKey: true })).toBe(false);
      expect(press({ altKey: true })).toBe(false);
      expect(press({ metaKey: true })).toBe(false);
    } finally {
      c.dispose();
      host.remove();
    }
  });
});

describe("8. wheel: trackpad flick pans, wheel tick zooms", () => {
  test("isWheelZoom", () => {
    const ev = (o: Partial<{ ctrlKey: boolean; deltaMode: number; deltaX: number; deltaY: number; wheelDeltaY: number }>) => ({ ctrlKey: false, deltaMode: 0, deltaX: 0, deltaY: 0, ...o });
    // Mouse wheel ticks: Chromium on Windows (100 px, wheelDelta 120), Firefox lines, a pinch.
    expect(isWheelZoom(ev({ deltaY: 100, wheelDeltaY: -120 }))).toBe(true);
    expect(isWheelZoom(ev({ deltaY: 125, wheelDeltaY: -120 }))).toBe(true);
    expect(isWheelZoom(ev({ deltaY: 3, deltaMode: 1 }))).toBe(true);
    expect(isWheelZoom(ev({ deltaY: 2, ctrlKey: true }))).toBe(true);
    // No legacy field: the old rule (a big pure-vertical delta zooms).
    expect(isWheelZoom(ev({ deltaY: 100 }))).toBe(true);
    // Trackpad: wheelDeltaY is -3 × deltaY, so even a long flick pans.
    expect(isWheelZoom(ev({ deltaY: 80, wheelDeltaY: -240 }))).toBe(false);
    expect(isWheelZoom(ev({ deltaY: -150.5, wheelDeltaY: 451 }))).toBe(false);
    expect(isWheelZoom(ev({ deltaY: 10, wheelDeltaY: -30 }))).toBe(false);
    expect(isWheelZoom(ev({ deltaX: 4, deltaY: 120 }))).toBe(false);
  });
});

describe("9. double-click text edits at the text's own size", () => {
  test("the editor uses the entity's height, not the tool's", () => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    const L = S().doc.layers[0].id;
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "t", layerId: L, kind: "text", position: { x: 0, y: 0 }, text: "Hi", height: 3, rotation: 0, align: "left" }, index: 0 }] });
    useToolStore.getState().setTool("select");
    const { c, over, host } = mount();
    const sizes: number[] = [];
    const on = (e: Event) => sizes.push((e as CustomEvent).detail.fontSizePx);
    window.addEventListener("temaricad:text-edit", on);
    try {
      const cam = c as unknown as { cam: { zoom: number }; screenOf(p: { x: number; y: number }): { x: number; y: number } };
      // A zoom where the text (3 → 12 px) and the tool height (9 → 36 px) both land inside the 11–48 px clamp.
      const k = S().doc.layers[0].scale ?? 1;
      cam.cam = { ...cam.cam, zoom: 4 / k };
      useToolStore.getState().setSetting("textHeight", 9);
      const s = cam.screenOf({ x: 0, y: 0 });
      over.dispatchEvent(new MouseEvent("dblclick", { clientX: s.x + 2, clientY: s.y - 2, bubbles: true }));
      expect(sizes.length).toBe(1);
      expect(sizes[0]).toBeCloseTo(12, 5);
    } finally {
      useToolStore.getState().setSetting("textHeight", 3);
      window.removeEventListener("temaricad:text-edit", on);
      c.dispose();
      host.remove();
    }
  });
});
