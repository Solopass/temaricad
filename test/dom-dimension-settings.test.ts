// Layout ▸ Dimension Settings: each control changes the drawing, and a bad size is put back.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { DimStyleDialog } = await import("../src/components/DimStyleDialog");
const S = () => useDocumentStore.getState();

beforeEach(() => S().load({ ...newDocument(), units: "mm" }));

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(DimStyleDialog, { onClose: () => {} })));
  const get = <T extends Element>(label: string) => el.querySelector(`[aria-label="${label}"]`) as unknown as T;
  return { el, get, done: () => act(async () => root.unmount()) };
};
const choose = (node: HTMLSelectElement | HTMLInputElement, value: string, type: string) =>
  act(async () => {
    const proto = node.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event(type, { bubbles: true }));
  });

test("decimals, unit, arrows and text height change the drawing; Use Standard clears them", async () => {
  const m = await mount();
  await choose(m.get<HTMLSelectElement>("Decimals"), "0", "change");
  await act(async () => m.get<HTMLInputElement>("Show the unit").click());
  await choose(m.get<HTMLSelectElement>("Arrows"), "tick", "change");
  const h = m.get<HTMLInputElement>("Text height, paper mm");
  await choose(h, "5", "input");
  await act(async () => h.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(S().doc.dimStyle).toEqual({ decimals: 0, unitLabel: false, textHeight: 5, arrow: "tick" });
  expect(m.el.textContent).toContain("read like 2438.");
  await choose(h, "-3", "input");
  await act(async () => h.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(S().doc.dimStyle?.textHeight).toBe(5);
  expect(h.value).toBe("5");
  await act(async () => [...m.el.querySelectorAll("button")].find((b) => b.textContent === "Use Standard")!.click());
  expect(S().doc.dimStyle).toBeUndefined();
  await m.done();
});

test("feet and inches offer fractions instead of decimals", async () => {
  S().load({ ...newDocument(), units: "architectural" });
  const m = await mount();
  expect(m.get("Decimals")).toBeNull();
  await choose(m.get<HTMLSelectElement>("Nearest fraction"), "2", "change");
  expect(S().doc.dimStyle).toEqual({ fraction: 2 });
  await m.done();
});
