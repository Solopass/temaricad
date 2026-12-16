import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { shouldSubmitOnSpace } = await import("../src/components/CommandLine");
const { clampPages, SheetDialog } = await import("../src/components/SheetDialog");
const { arrangeError } = await import("../src/components/MenuBar");
const { rulerSetup } = await import("../src/components/Rulers");
const { effectiveSymbolId } = await import("../src/components/MethodsBar");
const { clampOverlay } = await import("../src/components/InlineTextOverlay");
const { TemplateDialog } = await import("../src/components/TemplateDialog");
const { Dialog } = await import("../src/components/Dialog");

const probe = { get: () => undefined, isAlias: () => false };

describe("command line space", () => {
  test("coordinates and unit expressions keep their spaces", () => {
    expect(shouldSubmitOnSpace(`12'-4 3/8",0`, probe)).toBe(false);
    expect(shouldSubmitOnSpace("3 m, 2 m", probe)).toBe(false);
    expect(shouldSubmitOnSpace("100,50", probe)).toBe(false);
  });
  test("known commands and empty line submit", () => {
    expect(shouldSubmitOnSpace("line", probe)).toBe(true);
    expect(shouldSubmitOnSpace("", probe)).toBe(true);
    expect(shouldSubmitOnSpace("  ", probe)).toBe(true);
  });
});

describe("helpers", () => {
  test("clampPages", () => {
    expect(clampPages("")).toBe(1);
    expect(clampPages("99")).toBe(25);
    expect(clampPages("3")).toBe(3);
  });
  test("arrangeError", () => {
    expect(arrangeError("scale", { k: 0 })).not.toBeNull();
    expect(arrangeError("scale", { k: 2 })).toBeNull();
    expect(arrangeError("step", { n: 0 })).not.toBeNull();
    expect(arrangeError("step", { n: 1 })).toBeNull();
    expect(arrangeError("polar", { n: 1, a: 1 })).not.toBeNull();
    expect(arrangeError("polar", { n: 3, a: 0 })).not.toBeNull();
    expect(arrangeError("polar", { n: 3, a: 1 })).toBeNull();
    expect(arrangeError("step", { n: 1000 }, 20)).not.toBeNull();
    expect(arrangeError("step", { n: 1000 }, 5)).toBeNull();
    expect(arrangeError("polar", { n: 1000, a: Math.PI * 2 }, 20)).not.toBeNull();
  });
  test("rulerSetup uses paper mm in a layout", () => {
    expect(rulerSetup(true, "architectural", 25.4)).toEqual({ units: "mm", grid: 10 });
    expect(rulerSetup(false, "architectural", 25.4)).toEqual({ units: "architectural", grid: 25.4 });
  });
  test("effectiveSymbolId falls back", () => {
    expect(effectiveSymbolId("gone", [["a", "A"], ["b", "B"]])).toBe("a");
    expect(effectiveSymbolId("b", [["a", "A"], ["b", "B"]])).toBe("b");
  });
  test("clampOverlay stays inside the parent", () => {
    expect(clampOverlay(900, 590, { clientWidth: 1000, clientHeight: 600 })).toEqual({ left: 836, top: 556 });
    expect(clampOverlay(-5, -5, { clientWidth: 1000, clientHeight: 600 })).toEqual({ left: 4, top: 4 });
  });
});

describe("Escape closes dialogs", () => {
  const esc = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  const mount = async (el: unknown) => {
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(el as never));
    return root;
  };
  test("TemplateDialog, SheetDialog, Dialog", async () => {
    let n = 0;
    const r1 = await mount(createElement(TemplateDialog, { onClose: () => n++ }));
    await act(async () => void esc());
    expect(n).toBe(1);
    await act(async () => r1.unmount());
    const r2 = await mount(createElement(SheetDialog, { onClose: () => n++ }));
    await act(async () => void esc());
    expect(n).toBe(2);
    await act(async () => r2.unmount());
    const r3 = await mount(createElement(Dialog, { title: "T", fields: [], onOk() {}, onCancel: () => n++ }));
    await act(async () => void esc());
    expect(n).toBe(3);
    await act(async () => r3.unmount());
    await act(async () => void esc());
    expect(n).toBe(3);
  });
});
