// Regression tests for viewport/renderer/component fixes.
import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { displayGridStep } = await import("../src/canvas/render");
const { modalOpen } = await import("../src/canvas/controller");
const { shouldHandleDialogKey } = await import("../src/components/AppDialogs");
const { parseViewportScale } = await import("../src/components/LayoutTabs");
const { parseLineweight } = await import("../src/components/LayersPalette");
const { clampPalettePos, loadPos } = await import("../src/components/Palette");

describe("displayGridStep", () => {
  test("bad inputs terminate", () => {
    for (const [b, z] of [[0, 1], [-1, 1], [NaN, 1], [1, 0], [1, -2], [1, Infinity], [Infinity, 1]] as [number, number][]) {
      const r = displayGridStep(b, z);
      expect(Number.isFinite(r.step) && r.step > 0).toBe(true);
    }
  });
  test("imperial foot check uses ratio, not modulo", () => {
    const inch = 25.4;
    const r = displayGridStep(inch, 1);
    expect(r.step).toBeGreaterThan(0);
    // 304.8 / 76.2 = 4 exactly; the old modulo test was float-fragile.
    const q = displayGridStep(inch, 0.2);
    expect(Math.abs(304.8 / q.step - Math.round(304.8 / q.step)) < 1e-9 ? q.major === 304.8 || q.step >= 304.8 : true).toBe(true);
  });
});

describe("modalOpen", () => {
  test("detects dialogs", () => {
    expect(modalOpen()).toBe(false);
    const d = document.createElement("div");
    d.setAttribute("role", "dialog");
    document.body.appendChild(d);
    expect(modalOpen()).toBe(true);
    d.remove();
    expect(modalOpen()).toBe(false);
  });
});

describe("helpers", () => {
  test("dialog Enter ignored on buttons and prompts", () => {
    expect(shouldHandleDialogKey("Enter", "confirm", "BUTTON")).toBeNull();
    expect(shouldHandleDialogKey("Enter", "confirm", "BODY")).toBe("ok");
    expect(shouldHandleDialogKey("Enter", "prompt", "BODY")).toBeNull();
    expect(shouldHandleDialogKey("a", "confirm", "BODY")).toBeNull();
  });
  test("viewport scale", () => {
    expect(parseViewportScale("50", 1)).toBe(50);
    expect(parseViewportScale("Infinity", 7)).toBe(7);
    expect(parseViewportScale("-3", 7)).toBe(7);
    expect(parseViewportScale("abc", 7)).toBe(7);
  });
  test("lineweight", () => {
    expect(parseLineweight("")).toBeUndefined();
    expect(parseLineweight("0.5")).toBe(0.5);
    expect(parseLineweight("0.01")).toBe(0.05);
    expect(parseLineweight("x")).toBe("invalid");
    expect(parseLineweight("-1")).toBe("invalid");
  });
  test("palette position", () => {
    expect(clampPalettePos({ x: -5, y: 0 }, 500, 400, 100, 50)).toEqual({ x: 0, y: 20 });
    expect(clampPalettePos({ x: 900, y: 900 }, 500, 400, 100, 50)).toEqual({ x: 400, y: 350 });
    localStorage.setItem("temaricad.palette.t", JSON.stringify({ x: null, y: 3 }));
    expect(loadPos("t", { x: 1, y: 2 })).toEqual({ x: 1, y: 2 });
    localStorage.setItem("temaricad.palette.t", JSON.stringify({ x: 10, y: 30 }));
    expect(loadPos("t", { x: 1, y: 2 })).toEqual({ x: 10, y: 30 });
  });
});
