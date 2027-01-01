// Windows that load when they are opened: a failed load closes only its own window and can be tried again.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement: h } = await import("react");
const { lazyWindow } = await import("../src/components/lazyWindow");
const { GUIDE_TITLES } = await import("../src/components/MenuBar");
const { GUIDE_SECTIONS } = await import("../src/components/GuideDialog");

afterAll(() => uninstallDom());

test("a window that could not be loaded closes, leaves the others open, and opens on the next try", async () => {
  let online = false;
  let closed = 0;
  const Roof = lazyWindow<{ onClose(): void }>(async () => {
    if (!online) throw new Error("no connection");
    return () => h("p", null, "roof");
  });
  const Table = lazyWindow<{ onClose(): void }>(async () => () => h("p", null, "table"));
  const box = document.createElement("div");
  const root = createRoot(box);
  const show = (roof: boolean) =>
    act(async () => root.render(h("div", null, roof && h(Roof, { key: "r", onClose: () => void closed++ }), h(Table, { key: "t", onClose() {} }))));
  await show(false);
  const quiet = console.error;
  console.error = () => {};
  await show(true);
  console.error = quiet;
  expect(closed).toBe(1);
  expect(box.textContent).toBe("table");
  await show(false);
  online = true;
  await show(true);
  expect(box.textContent).toBe("rooftable");
  await act(async () => root.unmount());
});

test("the Help menu names the chapters of the guide", () => {
  expect(GUIDE_TITLES).toEqual(GUIDE_SECTIONS.map((s) => s.title));
});
