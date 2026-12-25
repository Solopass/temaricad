// The CNC window: laying the parts out on sheets is off until it is asked for, and saves a zip.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { unzipSync } = await import("fflate");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutDialog } = await import("../src/components/CutDialog");
await import("../src/api/commands");
const { execute } = await import("../src/api/registry");
const { Session } = await import("../src/api/session");

let saved: { name: string; data: Uint8Array } | null = null;
beforeEach(() => {
  saved = null;
  localStorage.setItem("temaricad.askWhere", "1");
  (window as any).showSaveFilePicker = async (o: any) => ({
    name: o.suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, data: new Uint8Array(await b.arrayBuffer()) }), close: async () => {} }),
  });
});

test("ticking it shows the sheets, and Export Sheets saves a file for each", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const s = new Session({ ...newDocument(), units: "mm" });
  for (let i = 0; i < 3; i++) expect(execute(s, "draw.rect", { from: [i * 2000, 0], to: [i * 2000 + 1000, 2000] }).ok).toBe(true);
  useDocumentStore.getState().load(s.doc);
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  await act(async () => root.render(createElement(CutDialog, { onClose() {} })));
  const button = (name: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === name);
  expect(button("Export DXF")).toBeDefined();
  expect(button("Export Sheets")).toBeUndefined();
  const tick = [...box.querySelectorAll("label")].find((l) => l.textContent!.includes("Fit the parts"))!.querySelector("input")!;
  await act(async () => tick.click());
  expect(box.querySelector('[aria-label="Sheets"]')!.textContent).toContain("3 parts on 3 sheets");
  await act(async () => void button("Export Sheets")!.click());
  await act(async () => void (await Bun.sleep(20)));
  expect(saved!.name).toEndWith("sheets.zip");
  expect(Object.keys(unzipSync(saved!.data)).filter((n) => n.endsWith(".dxf"))).toEqual(["Sheet 1 of 3.dxf", "Sheet 2 of 3.dxf", "Sheet 3 of 3.dxf"]);
  await act(async () => root.unmount());
  box.remove();
});
