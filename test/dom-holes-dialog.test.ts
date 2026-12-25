// Arrange ▸ Panel Holes: panels taken from the selection, the preview, copying, and the check that follows the drawing.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { HolesDialog } = await import("../src/components/HolesDialog");
const { storeSession } = await import("../src/state/storeSession");
const { execute } = await import("../src/api/commands");
const S = () => useDocumentStore.getState();
const run = (name: string, args: object) => {
  const r = execute(storeSession, name, args as any);
  if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
};

test("copy from one panel to a narrow one, with its doubt shown before and after", async () => {
  S().load(newDocument());
  run("doc.set", { units: "mm" });
  run("draw.rect", { id: "A", from: [0, 0], to: [1500, 1400] });
  run("draw.text", { text: "M-1", at: [300, 300], height: 3 });
  for (const x of [50, 750, 1450]) for (const y of [60, 700, 1340]) run("draw.circle", { center: [x, y], r: x === 750 && y === 700 ? 2.5 : 5 });
  run("draw.rect", { id: "B", from: [3000, 0], to: [3140, 1400] });
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(HolesDialog, { onClose: () => {} })));
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === text || b.textContent === text)!;
  const press = (text: string) => act(async () => button(text).click());
  expect(el.textContent).toContain("Nothing wrong found");
  expect(button("Copy Holes").disabled).toBe(true);
  // The text on a panel stands for it too.
  await act(async () => S().setSelection([S().doc.entities.find((e) => e.kind === "text")!.id]));
  await press("From: use selection");
  await act(async () => S().setSelection(["B"]));
  await press("To: use selection");
  expect(el.textContent).toContain("B: 3 holes, 1 column and 3 rows");
  expect(el.textContent).toContain("only 140 mm wide");
  await press("Copy Holes");
  expect(S().doc.entities.filter((e) => e.kind === "circle")).toHaveLength(12);
  expect(el.textContent).toContain("3 holes drawn on 1 panel.");
  expect(el.textContent).toContain("only 140 mm wide");
  // The check follows the drawing.
  await act(async () => run("draw.circle", { center: [10, 300], r: 5 }));
  expect(el.textContent).toContain("1 thing to look at");
  await act(async () => S().load(newDocument()));
  expect(el.textContent).toContain("No holes found");
  await act(async () => root.unmount());
});

test("Dimension Holes takes the selected panels, or all with holes, and replaces its own", async () => {
  S().load(newDocument());
  run("doc.set", { units: "mm" });
  for (const [id, x] of [["A", 0], ["B", 3000]] as const) {
    run("draw.rect", { id, from: [x, 0], to: [x + 1500, 1400] });
    for (const a of [50, 1450]) for (const y of [60, 1340]) run("draw.circle", { center: [x + a, y], r: 5 });
  }
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(HolesDialog, { onClose: () => {} })));
  const press = () => act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === "Dimension Holes")!.click());
  const made = () => S().doc.entities.filter((e) => e.kind === "dimension").length;
  expect(el.textContent).toContain("Nothing selected, so: A, B");
  await act(async () => S().setSelection(["B"]));
  expect(el.textContent).toContain("Selected: B");
  await press();
  expect(made()).toBe(8);
  expect(el.textContent).toContain("8 dimensions on 1 panel.");
  await press();
  expect(made()).toBe(8);
  await act(async () => root.unmount());
});
