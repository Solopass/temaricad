// Arrange ▸ 3D Wall: start from a ready wall, change it, save it for another drawing.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { WallViewDialog } = await import("../src/components/WallViewDialog");
const { selectedView } = await import("../src/state/solidViewEdit");
const { settle, useDialogStore } = await import("../src/state/dialogs");
const S = () => useDocumentStore.getState();

beforeEach(() => {
  localStorage.removeItem("temaricad.walls.v1");
  useDialogStore.setState({ queue: [] });
  S().load({ ...newDocument(), units: "inches" });
});

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const view = selectedView();
  if (typeof view === "string") throw new Error(view);
  await act(async () => root.render(createElement(WallViewDialog, { view, onClose: () => {}, onPieces: () => {} })));
  const get = <T extends HTMLElement>(label: string) => el.querySelector(`[aria-label="${label}"]`) as unknown as T;
  const press = (text: string) => act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === text)!.click());
  const pick = (name: string) => act(async () => [...el.querySelectorAll<HTMLElement>("[role=option]")].find((b) => b.textContent!.includes(name))!.click());
  return { el, get, press, pick, done: () => act(async () => root.unmount()) };
};
const put = (node: HTMLElement, value: string, type = "change") =>
  act(async () => {
    Object.getOwnPropertyDescriptor(node.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event(type, { bubbles: true }));
  });
const typed = async (m: Awaited<ReturnType<typeof mount>>, label: string, value: string) => {
  const node = m.get(label).querySelector("input")!;
  await put(node, value, "input");
  await act(async () => node.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
};
const made = () => (selectedView() as any).recipe.wall;

test("a ready wall is drawn, opened again, and changed in one undo step each", async () => {
  let m = await mount();
  await put(m.get("Start from"), "phenolic");
  await m.press("OK");
  await m.done();
  expect(S().undoStack.length).toBe(1);
  expect(made().layers[0].screws).toBeGreaterThan(0);

  m = await mount();
  expect(m.el.textContent).toContain("Change 3D Wall");
  // It came with callouts and dimensions; the window doesn't add them again.
  expect(S().doc.entities.filter((e) => e.kind === "text").length).toBe(8);
  expect(m.get<HTMLInputElement>("Callouts and dimensions").checked).toBe(false);
  await m.pick("insulation");
  await act(async () => {
    const note = m.get<HTMLTextAreaElement>("Callout");
    note.value = "{thickness} ROCKWOOL";
    note.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await typed(m, "Thickness", "4");
  await typed(m, "Right", "9");
  await m.pick("metal studs");
  await put(m.get("Shape"), "tube");
  await put(m.get("Add a layer"), "sheet");
  await m.press("OK");
  await m.done();
  expect(S().undoStack.length).toBe(2);
  expect(S().doc.entities.filter((e) => e.kind === "text").length).toBe(8);
  expect(S().doc.entities.some((e) => e.kind === "text" && e.text === '4.0000" ROCKWOOL')).toBe(true);
  const w = made();
  expect(w.layers.find((l: any) => l.name === "insulation")).toMatchObject({ thickness: 101.6, cut: { right: 228.6 } });
  expect(w.layers.at(-1)).toMatchObject({ kind: "sheet", name: "board" });
  expect(w.layers.at(-2).shape).toBe("tube");
}, 30_000); // the test's stand-in for a browser reads the textures slowly

test("a change that can't be is refused with a reason, and the wall stays", async () => {
  const m = await mount();
  await m.pick("insulation");
  // The girts would have nothing to sit in.
  await m.press("▲");
  expect(m.el.querySelector("[role=alert]")!.textContent).toBe("");
  await m.pick("z-girts");
  await m.press("▲");
  await m.press("▲");
  await m.press("▲");
  expect(m.el.querySelector("[role=alert]")!.textContent).toContain("first layer");
  await m.done();
}, 30_000);

test("a wall is saved by name and starts another drawing", async () => {
  let m = await mount();
  await m.pick("insulation");
  await typed(m, "Thickness", "3");
  await act(async () => [...m.el.querySelectorAll("button")].find((b) => b.textContent === "Save…")!.click());
  await act(async () => settle(useDialogStore.getState().queue[0].id, "Jade"));
  await m.done();
  S().load({ ...newDocument(), units: "inches" });
  m = await mount();
  await put(m.get("Start from"), "saved:Jade");
  await m.press("OK");
  await m.done();
  expect(made().layers.find((l: any) => l.name === "insulation").thickness).toBeCloseTo(76.2);
}, 30_000);
