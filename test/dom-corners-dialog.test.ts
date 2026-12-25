// Arrange ▸ Room in Inside Corners: the list of corners, leaving one out, cutting out, and making square again.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CornersDialog } = await import("../src/components/CornersDialog");
const { CutDialog } = await import("../src/components/CutDialog");
const { askedCorners } = await import("../src/state/cornerRelief");
const { storeSession } = await import("../src/state/storeSession");
const { execute } = await import("../src/api/commands");
const S = () => useDocumentStore.getState();
const run = (name: string, args: object) => {
  const r = execute(storeSession, name, args as any);
  if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
};
const plate = () => {
  S().load(newDocument());
  run("doc.set", { units: "mm" });
  run("draw.rect", { id: "P", from: [0, 0], to: [200, 100] });
  run("draw.rect", { id: "S", from: [50, 30], to: [90, 48] });
  run("draw.rect", { id: "T", from: [120, 30], to: [160, 48] });
};
const mount = async (what: any) => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(what, { onClose: () => {} })));
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === text)!;
  return { el, status: () => el.querySelector('[role="status"]')!.textContent!, button, press: (text: string) => act(async () => button(text).click()), done: () => act(async () => root.unmount()) };
};
const points = (id: string) => (S().doc.entities.find((e) => e.id === id) as any).points?.length ?? 4;

test("all but one corner are cut out, one step to undo, and made square again", async () => {
  plate();
  const m = await mount(CornersDialog);
  expect(m.status()).toContain("8 corners to cut out");
  await act(async () => m.el.querySelector<HTMLInputElement>('li input[type="checkbox"]')!.click());
  expect(m.status()).toContain("8 corners to cut out, 7 ticked");
  await m.press("Cut Out");
  expect(points("S") + points("T")).toBe(8 + 14);
  expect(m.status()).toContain("1 corner to cut out");
  expect(m.status()).toContain("7 corners cut out already");
  await act(async () => S().undo());
  expect(m.status()).toContain("8 corners to cut out");
  await act(async () => S().redo());
  await m.press("Make Square Again");
  expect(points("S") + points("T")).toBe(8);
  await m.done();
});

test("only the shapes that were selected, with the cutter of the CNC window", async () => {
  plate();
  S().setSelection(["T"]);
  let asked = "";
  const hear = (e: Event) => void (asked = (e as CustomEvent<string>).detail);
  window.addEventListener("temaricad:command", hear);
  const cut = await mount(CutDialog);
  await act(async () => [...cut.el.querySelectorAll<HTMLInputElement>('input[name="cut-what"]')][0].click());
  await cut.press("Make Room…");
  window.removeEventListener("temaricad:command", hear);
  expect(asked).toBe("corners.open");
  expect(askedCorners.cutter).toBe(6);
  await cut.done();
  const m = await mount(CornersDialog);
  expect(m.status()).toContain("4 corners to cut out");
  await m.press("Cut Out");
  expect([points("S"), points("T")]).toEqual([4, 12]);
  await act(async () => S().load(newDocument()));
  expect(m.status()).toContain("No inside corners to cut out");
  await m.done();
});
