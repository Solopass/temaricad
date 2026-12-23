// Arrange ▸ 3D View: a new view, changing one, and what the fields refuse.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { SolidViewDialog, readOutline, outlineText } = await import("../src/components/SolidViewDialog");
const { selectedView } = await import("../src/state/solidViewEdit");
const S = () => useDocumentStore.getState();

beforeEach(() => S().load({ ...newDocument(), units: "mm" }));

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  let closed = 0;
  const view = selectedView();
  if (typeof view === "string") throw new Error(view);
  await act(async () => root.render(createElement(SolidViewDialog, { view, onClose: () => void closed++ })));
  const get = <T extends HTMLElement>(label: string) => el.querySelector(`[aria-label="${label}"]`) as unknown as T;
  const press = (text: string) => act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === text)!.click());
  return { el, get, press, closed: () => closed, done: () => act(async () => root.unmount()) };
};
const put = (node: HTMLElement, value: string, type = "change") =>
  act(async () => {
    const proto = node.tagName === "SELECT" ? HTMLSelectElement.prototype : node.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event(type, { bubbles: true }));
  });
const typed = async (node: HTMLElement, value: string) => {
  await put(node, value, "input");
  await act(async () => node.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
};
const field = (m: Awaited<ReturnType<typeof mount>>, label: string) => m.get(label).querySelector("input")!;

test("a new view is drawn, selected, and can be opened again and changed in one undo step each", async () => {
  let m = await mount();
  expect(m.el.textContent).toContain("New 3D View");
  await typed(m.get("Name"), "insulation");
  await typed(field(m, "Depth"), "150");
  await put(m.get("Add a piece"), "rail");
  await typed(m.get("Corners"), "150, 0\n150, 60\n155, 60\n155, 0");
  await put(m.get("Seen from"), "front-right");
  await m.press("OK");
  expect(m.closed()).toBe(1);
  await m.done();
  expect(S().undoStack.length).toBe(1);
  expect(S().selection.size).toBe(S().doc.entities.length);
  const made = selectedView() as any;
  expect(made.recipe.view).toBe("front-right");
  expect(made.recipe.solids[0]).toMatchObject({ kind: "box", name: "insulation", d: 150 });
  expect(made.recipe.solids[1].points[2]).toEqual({ y: 155, z: 60 });

  m = await mount();
  expect(m.el.textContent).toContain("Change 3D View");
  await typed(field(m, "Depth"), "100");
  await m.press("OK");
  await m.done();
  expect(S().undoStack.length).toBe(2);
  expect((selectedView() as any).recipe.solids[0].d).toBe(100);
  expect((selectedView() as any).recipe.solids.length).toBe(2);
});

test("a size that can't be is named and not taken over; Cancel leaves the drawing alone", async () => {
  const m = await mount();
  await typed(field(m, "Width"), "0");
  expect(m.get("3D View").querySelector('[role="alert"]')!.textContent).toContain('"w" must be greater than zero');
  await put(m.get("Add a piece"), "slab");
  await typed(m.get("Corners"), "0, 0\n10, 0\nten");
  expect(m.get("3D View").querySelector('[role="alert"]')!.textContent).toContain("Line 3");
  await m.press("Cancel");
  expect(m.closed()).toBe(1);
  expect(S().doc.entities.length).toBe(0);
  await m.done();
});

test("a selection with two views, or a view changed by hand, says why it can't be opened", async () => {
  for (let i = 0; i < 2; i++) {
    const m = await mount();
    await m.press("OK");
    await m.done();
    S().setSelection([]);
  }
  S().setSelection(S().doc.entities.map((e) => e.id));
  expect(selectedView()).toMatch(/one 3D view at a time/);
  const g = S().doc.entities[0].groups![0];
  S().commit({ label: "Delete", ops: [{ op: "remove", entity: S().doc.entities[1], index: 1 }] });
  const rest = S().doc.entities.filter((e) => e.groups?.[0] === g).map((e) => e.id);
  S().setSelection(rest);
  expect(selectedView()).toMatch(/changed by hand/);
});

test("corners as text go there and back, with bent sides", () => {
  const points = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 0, z: 0, via: { x: 50, z: 50 } }];
  const text = outlineText({ kind: "profile", points, y: 0, d: 5 }, String);
  expect(text).toBe("0, 0\n100, 0\n0, 0 via 50, 50");
  expect(readOutline("profile", text, Number)).toEqual(points);
});
