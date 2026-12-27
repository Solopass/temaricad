// Arrange ▸ Cut List from PDF ▸ Save Whole Job: everything of one job in a ZIP.
import { afterAll, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutListDialog } = await import("../src/components/CutListDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { openPdfHere, pdfOf } = await import("./sheets");
const { cutSheet } = await import("./cutSheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));

test("the whole job is saved in one file, with the size that was said to be P-1", async () => {
  let saved: { name: string; data: Uint8Array } | null = null;
  localStorage.setItem("temaricad.askWhere", "1");
  (window as unknown as Record<string, unknown>).showSaveFilePicker = async (o: { suggestedName: string }) => ({
    name: o.suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, data: new Uint8Array(await b.arrayBuffer()) }), close: async () => {} }),
  });
  useDocumentStore.getState().load(newDocument());
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(CutListDialog, { onClose() {} })));
  const until = async (what: () => unknown) => { for (let i = 0; i < 600 && !what(); i++) await act(async () => Bun.sleep(30)); };
  const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => pdfOf(cutSheet()).slice().buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await until(() => el.textContent!.includes("SLATE GRAY"));
  await until(() => !el.querySelector<HTMLInputElement>('input[name="cut-color"]')!.disabled);
  await act(async () => el.querySelector<HTMLInputElement>('input[name="cut-color"]:not([aria-label])')!.click());
  await until(() => el.querySelector("tbody"));
  const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const size = el.querySelector<HTMLInputElement>('input[aria-label="Size of P-1"]')!;
  const enter = () => act(async () => void size.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await type(size, "wide");
  await enter();
  expect(el.querySelector('[role="alert"]')!.textContent).toContain("Type the size of P-1");
  await type(size, "30 x 24");
  await enter();
  await until(() => el.querySelector("tbody tr")!.textContent!.startsWith('P-130"24"3'));
  expect(el.querySelector("tbody tr")!.textContent).toStartWith('P-130"24"3');
  await type(el.querySelector<HTMLTextAreaElement>('textarea[aria-label="What the job giver wrote"]')!, "Start with M-77");
  const button = [...el.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Save Whole Job"))!;
  await until(() => !button.disabled);
  await act(async () => void button.click());
  await until(() => saved);
  expect(saved!.name).toEndWith(" job.zip");
  const files = unzipSync(saved!.data);
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["Read this first.txt", "Questions to send.txt", "PANEL COLOR A OAK cut list.xlsx", "PANEL COLOR A OAK marked up.pdf"]));
  expect(strFromU8(files["Questions to send.txt"])).toContain("M-77");
  await act(async () => root.unmount());
  el.remove();
}, 90_000);
