// File ▸ Export for CNC Cutting: what the window finds, how it follows repairs, and what it saves.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutDialog } = await import("../src/components/CutDialog");
const { storeSession } = await import("../src/state/storeSession");
const { execute } = await import("../src/api/commands");
const S = () => useDocumentStore.getState();
const run = (name: string, args: object) => {
  const r = execute(storeSession, name, args as any);
  if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
};

let saved: { name: string; text: string } | null = null;
beforeEach(() => {
  saved = null;
  localStorage.setItem("temaricad.askWhere", "1");
  (window as any).showSaveFilePicker = async (o: any) => ({
    name: o.suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, text: await b.text() }), close: async () => {} }),
  });
  S().load(newDocument());
  run("doc.set", { units: "mm" });
});

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(CutDialog, { onClose: () => {} })));
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === text);
  return {
    status: () => el.querySelector('[role="status"]')!.textContent!,
    button,
    press: (text: string) => act(async () => button(text)!.click()),
    done: () => act(async () => root.unmount()),
  };
};

test("an open outline is named, and the window says ready once it is closed", async () => {
  run("draw.line", { from: [0, 0], to: [100, 0] });
  run("draw.line", { from: [100, 0], to: [100, 50] });
  run("draw.line", { from: [100, 50], to: [0, 0.5] });
  run("draw.text", { text: "SHELF", at: [10, 70], height: 5 });
  const m = await mount();
  expect(m.status()).toContain("Not ready yet: 1 thing to look at");
  expect(m.button("Show")).toBeDefined();
  expect(m.button("Export Anyway")).toBeDefined();
  await act(async () => run("draw.line", { from: [0, 0.5], to: [0, 0] }));
  expect(m.status()).toContain("Ready to cut");
  expect(m.status()).toContain("1 part, 0 holes. Overall 100 x 50 mm, area 2");
  await m.press("Export DXF");
  await act(async () => void (await Bun.sleep(20)));
  expect(saved!.name).toEndWith(".dxf");
  expect(saved!.text).toContain("LWPOLYLINE");
  expect(saved!.text).not.toContain("SHELF");
  await m.done();
});

test("it opens with the selected shapes, and keeps them when others are selected", async () => {
  run("draw.rect", { id: "R", from: [0, 0], to: [40, 30] });
  run("draw.circle", { id: "C", center: [200, 0], r: 10 });
  S().setSelection(["R"]);
  const m = await mount();
  expect(m.status()).toContain("Overall 40 x 30 mm");
  await act(async () => S().setSelection(["C"]));
  expect(m.status()).toContain("Overall 40 x 30 mm");
  await m.press("Use Selection");
  expect(m.status()).toContain("Overall 20 x 20 mm");
  await m.done();
});

test("a layer's work and depth are set in the window, and go into the file's layer names", async () => {
  run("draw.rect", { from: [0, 0], to: [300, 600] });
  run("layer.add", { name: "Shelf" });
  run("draw.rect", { from: [0, 290], to: [300, 310] });
  const m = await mount();
  expect(m.status()).toContain("1 part, 1 hole");
  const work = document.querySelector<HTMLSelectElement>('select[aria-label="Work on Shelf"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(work, "pocket");
    work.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(S().doc.layers.find((l) => l.name === "Shelf")!.cut).toEqual({ kind: "pocket" });
  expect(m.status()).toContain("1 part, 0 holes, 1 shape not cut through");
  await act(async () => run("layer.set", { layer: "Shelf", depth: 10 }));
  await m.press("Export DXF");
  await act(async () => void (await Bun.sleep(20)));
  expect(saved!.text).toContain("Shelf_pocket_10mm");
  await act(async () => S().undo());
  await act(async () => S().undo());
  expect(S().doc.layers.find((l) => l.name === "Shelf")!.cut).toBeUndefined();
  await m.done();
});
