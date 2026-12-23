// Arrange ▸ Panel Details: from a selected layout, then changed in place.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { PanelDetailsDialog } = await import("../src/components/PanelDetailsDialog");
const { selectedDetails } = await import("../src/state/panelDetails");
const { selectedPanels } = await import("../src/state/panels");
const { execute } = await import("../src/api/registry");
const { storeSession } = await import("../src/state/storeSession");
await import("../src/api/commands");
const S = () => useDocumentStore.getState();

beforeEach(() => S().load(newDocument()));

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const found = selectedDetails(S().doc, S().selection) as any;
  const layout = found ? null : (selectedPanels(S().doc, S().selection) as any);
  await act(async () => root.render(createElement(PanelDetailsDialog, { found, layout, onClose: () => {} })));
  const get = (label: string) => el.querySelector(`[aria-label="${label}"]`) as any;
  const press = (b: string) => act(async () => ([...el.querySelectorAll("button")].find((x) => x.textContent === b)!).click());
  const click = (label: string) => act(async () => void get(label).click());
  return { el, get, press, click, done: () => act(async () => root.unmount()) };
};
const made = () => S().doc.entities.flatMap((e) => (e.kind === "polyline" && e.panelDetails ? [e.panelDetails] : []));

test("a selected layout gets its details in one step; opened again they change in place", async () => {
  const r = execute(storeSession, "draw.panels", { group: "p", width: 6000, height: 4000, panelWidth: 1200, panelHeight: 2000, openings: [{ x: 1500, y: 1000, width: 1500, height: 1200 }] });
  if (!r.ok) throw new Error(r.error.message);
  S().setSelection(S().doc.entities.filter((e) => e.groups?.includes("p")).map((e) => e.id));
  const before = S().doc.entities;
  let m = await mount();
  expect(m.get("Kind of panel").disabled).toBe(true);
  expect(m.get("Preview").querySelectorAll("path").length).toBeGreaterThan(5);
  await m.click("OUTSIDE CORNER");
  await m.press("OK");
  await m.done();
  expect(made()).toHaveLength(1);
  expect(made()[0]).toMatchObject({ layout: "p", system: "composite" });
  expect(made()[0].details).not.toContain("corner");
  expect(S().doc.layouts?.at(-1)?.name).toBe("Panel Details");
  S().undo();
  expect(S().doc.entities).toEqual(before);
  S().redo();

  S().setSelection(S().doc.entities.filter((e) => e.kind === "polyline" && e.panelDetails).flatMap((e) => S().doc.entities.filter((x) => x.groups?.at(-1) === e.groups!.at(-1)).map((x) => x.id)));
  m = await mount();
  expect(m.el.textContent).toContain("Change Panel Details");
  await m.click("OUTSIDE CORNER");
  await m.press("OK");
  await m.done();
  expect(made()).toHaveLength(1);
  expect(made()[0].details).toContain("corner");
});

test("without any detail there is nothing to draw", async () => {
  const m = await mount();
  for (const box of m.el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) await act(async () => box.click());
  expect(m.el.querySelector('[role="alert"]')!.textContent).toContain("Choose at least one");
  expect(([...m.el.querySelectorAll("button")].find((b) => b.textContent === "OK") as HTMLButtonElement).disabled).toBe(true);
  await m.done();
});
