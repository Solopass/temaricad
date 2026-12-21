// DOM regression tests for the component audit: huge typed numbers, IME Enter, dragging without
// pointer capture, an empty guide, a missing navigator.platform, and symbol previews of curves.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom, type RecordedCtx } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { AgentPanel } = await import("../src/components/AgentPanel");
const { CoordinatesHUD } = await import("../src/components/CoordinatesHUD");
const { Dialog } = await import("../src/components/Dialog");
const { GUIDE_SECTIONS, GuideDialog } = await import("../src/components/GuideDialog");
const { InlineTextOverlay } = await import("../src/components/InlineTextOverlay");
const { LengthField } = await import("../src/components/LengthField");
const { Palette, loadPos } = await import("../src/components/Palette");
// Some embedded browsers leave navigator.platform out. ShortcutBar reads it once, on import.
const platform = navigator.platform;
Object.defineProperty(navigator, "platform", { value: undefined, configurable: true });
const { ShortcutBar } = await import("../src/components/ShortcutBar");
Object.defineProperty(navigator, "platform", { value: platform, configurable: true });
const { SymbolsPalette } = await import("../src/components/SymbolsPalette");
const { viewportRef } = await import("../src/canvas/controller");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");

/** Finite as a number of degrees, but it overflows while being converted to radians. */
const HUGE = "9".repeat(308);

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
beforeAll(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
});
beforeEach(async () => {
  if (root) await act(async () => root.unmount());
  root = createRoot(box);
  localStorage.clear();
});
afterAll(async () => {
  await act(async () => root.unmount());
  uninstallDom();
});

const render = (el: unknown) => act(async () => root.render(el as never));
const typeInto = (el: HTMLTextAreaElement | HTMLInputElement, value: string) =>
  act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const key = (el: Element, k: string, isComposing = false) =>
  act(async () => {
    const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
    Object.defineProperty(e, "isComposing", { value: isComposing });
    el.dispatchEvent(e);
  });
const pointer = (el: EventTarget, type: string, clientX: number, clientY: number, buttons = 1, pointerId = 1) =>
  act(async () => void el.dispatchEvent(new PointerEvent(type, { clientX, clientY, buttons, button: 0, pointerId, bubbles: true, cancelable: true })));
const noCapture = (el: Element) => {
  (el as HTMLElement).setPointerCapture = () => {
    throw new DOMException("No active pointer with the given id is found.", "NotFoundError");
  };
};

describe("typed numbers that overflow", () => {
  test("LengthField marks a huge angle and does not report it", async () => {
    const got: number[] = [];
    await render(createElement(LengthField, { value: 10, kind: "angle", max: 360, onChange: (v: number) => void got.push(v) }));
    const input = box.querySelector("input")!;
    await typeInto(input, HUGE);
    await key(input, "Enter");
    expect(got).toEqual([]);
    expect(input.style.borderColor).not.toBe("");
  });

  test("Dialog shows an error for a huge angle", async () => {
    const got: unknown[] = [];
    await render(createElement(Dialog, { title: "Rotate", fields: [{ key: "a", label: "Angle", kind: "angle", value: 0 }], onOk: (v) => void got.push(v), onCancel() {} }));
    const input = box.querySelector("input")!;
    await typeInto(input, HUGE);
    await key(input, "Enter");
    expect(got).toEqual([]);
    expect(box.textContent).toContain("Invalid number");
  });

  test("the coordinates bar does not place a point at a huge angle", async () => {
    const got: unknown[] = [];
    const before = viewportRef.current;
    viewportRef.current = { typedPoint: (p: unknown) => void got.push(p), currentFrom: () => null } as never;
    try {
      await render(createElement(CoordinatesHUD));
      await typeInto(box.querySelector("input[aria-label=Length]")!, "5");
      await typeInto(box.querySelector("input[aria-label=Angle]")!, HUGE);
      await key(box.querySelector("input[aria-label=Angle]")!, "Enter");
      expect(got).toEqual([]);
      expect(box.textContent).toContain("Invalid number");
      await typeInto(box.querySelector("input[aria-label=Angle]")!, "0");
      await key(box.querySelector("input[aria-label=Angle]")!, "Enter");
      expect(got).toHaveLength(1);
    } finally {
      viewportRef.current = before;
    }
  });
});

describe("Enter that only confirms IME text", () => {
  test("Dialog stays open", async () => {
    let ok = 0;
    await render(createElement(Dialog, { title: "Count", fields: [{ key: "n", label: "N", kind: "count", value: 3 }], onOk: () => void ok++, onCancel() {} }));
    await key(box.querySelector("input")!, "Enter", true);
    expect(ok).toBe(0);
    await key(box.querySelector("input")!, "Enter");
    expect(ok).toBe(1);
  });

  test("the text editor on the drawing stays open", async () => {
    const got: string[] = [];
    await render(createElement(InlineTextOverlay));
    await act(async () => void window.dispatchEvent(new CustomEvent("temaricad:text-edit", { detail: { x: 10, y: 10, initial: "", fontSizePx: 12, onCommit: (t: string) => got.push(t) } })));
    await typeInto(box.querySelector("textarea")!, "한글");
    await key(box.querySelector("textarea")!, "Enter", true);
    expect(got).toEqual([]);
    expect(box.querySelector("textarea")).not.toBeNull();
    await key(box.querySelector("textarea")!, "Enter");
    expect(got).toEqual(["한글"]);
  });
});

describe("dragging a palette", () => {
  const start = { x: 100, y: 100 };
  const mount = async () => {
    // happy-dom does no layout: give the container a size so positions are not clamped to the corner.
    Object.defineProperty(box, "clientWidth", { value: 1000, configurable: true });
    Object.defineProperty(box, "clientHeight", { value: 700, configurable: true });
    await render(createElement(Palette, { id: "t", title: "T", initial: start, children: null }));
    return box.querySelector(".mac-title") as HTMLElement;
  };

  test("works when pointer capture fails, and remembers the last position", async () => {
    const bar = await mount();
    noCapture(bar);
    await pointer(bar, "pointerdown", 110, 110);
    await pointer(bar, "pointermove", 160, 190);
    await pointer(bar, "pointerup", 160, 190, 0);
    expect(loadPos("t", start)).toEqual({ x: 150, y: 180 });
  });

  for (const end of ["pointercancel", "lostpointercapture"])
    test(`${end} ends the drag and remembers the position`, async () => {
      const bar = await mount();
      bar.setPointerCapture = () => {};
      await pointer(bar, "pointerdown", 110, 110);
      await pointer(bar, "pointermove", 160, 190);
      await pointer(bar, end, 160, 190, 0);
      expect(loadPos("t", start)).toEqual({ x: 150, y: 180 });
      await pointer(bar, "pointermove", 400, 400);
      expect((box.firstElementChild as HTMLElement).style.left).toBe("150px");
    });

  test("a release that was never seen does not leave the palette stuck to the pointer", async () => {
    const bar = await mount();
    noCapture(bar);
    await pointer(bar, "pointerdown", 110, 110);
    await pointer(bar, "pointermove", 160, 190);
    await pointer(bar, "pointermove", 400, 400, 0);
    expect((box.firstElementChild as HTMLElement).style.left).toBe("150px");
    expect(loadPos("t", start)).toEqual({ x: 150, y: 180 });
  });
});

test("the agent panel resizes and stops when pointer capture fails", async () => {
  await render(createElement(AgentPanel, { onClose() {} }));
  const panel = box.querySelector(".agent-panel") as HTMLElement;
  const grip = box.querySelector(".agent-grip") as HTMLElement;
  noCapture(grip);
  const h0 = parseInt(panel.style.height);
  await pointer(grip, "pointerdown", 50, 500);
  await pointer(window, "pointermove", 50, 460);
  expect(parseInt(panel.style.height)).toBe(h0 + 40);
  // Another finger does not move it or end the drag.
  await pointer(window, "pointermove", 50, 300, 1, 2);
  await pointer(window, "pointerup", 50, 300, 0, 2);
  await pointer(window, "pointermove", 50, 450);
  expect(parseInt(panel.style.height)).toBe(h0 + 50);
  await pointer(window, "pointerup", 50, 450, 0);
  expect(localStorage.getItem("temaricad.agentPanel.height")).toBe(String(h0 + 50));
  await pointer(window, "pointermove", 50, 400);
  expect(parseInt(panel.style.height)).toBe(h0 + 50);
});

test("the guide opens when it has no sections", async () => {
  const saved = GUIDE_SECTIONS.splice(0);
  try {
    await render(createElement(GuideDialog, { onClose() {} }));
    expect(box.querySelector("[role=dialog]")).not.toBeNull();
    expect(box.querySelector("h2")).toBeNull();
  } finally {
    GUIDE_SECTIONS.push(...saved);
  }
});

test("the shortcut bar works without navigator.platform", async () => {
  await render(createElement(ShortcutBar, { onClose() {} }));
  expect(box.querySelectorAll("kbd").length).toBeGreaterThan(10);
});

test("symbols made only of ellipses or curves have a preview", async () => {
  const doc = newDocument();
  const base = { layerId: doc.activeLayerId };
  doc.symbols = [
    { id: "e", name: "Ellipse", entities: [{ ...base, id: "e1", kind: "ellipse", center: { x: 0, y: 0 }, rx: 20, ry: 10, rotation: 0 }] },
    { id: "s", name: "Spline", entities: [{ ...base, id: "s1", kind: "spline", mode: "interpolated", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 5 }] }] },
  ] as never;
  useDocumentStore.getState().load(doc);
  await render(createElement(SymbolsPalette, { onClose() {} }));
  const drawn = (i: number) => (box.querySelectorAll("canvas")[i].getContext("2d") as RecordedCtx).calls.map(([n]) => n);
  expect(drawn(0)).toContain("ellipse");
  expect(drawn(1).some((n) => n === "lineTo" || n === "bezierCurveTo")).toBe(true);
});
