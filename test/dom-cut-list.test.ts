// Arrange ▸ Cut List from PDF: a PDF is chosen, a color, and areas and panels are left out and counted again.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutListDialog } = await import("../src/components/CutListDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { openPdfHere, pdfOf } = await import("./sheets");
const { OAK, cutSheet } = await import("./cutSheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));

test("a color is chosen, counted, and parts of it left out", async () => {
  useDocumentStore.getState().load(newDocument());
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(CutListDialog, { onClose() {} })));
  const until = async (what: () => unknown) => { for (let i = 0; i < 300 && !what(); i++) await act(async () => Bun.sleep(30)); };
  const give = async (bytes: Uint8Array, name: string) => {
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name, arrayBuffer: async () => bytes.slice().buffer }] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text))!;
  const status = () => el.querySelector('[role="status"]')!.textContent!;
  expect(el.textContent).toContain("A scan has no lines to measure");
  await give(new TextEncoder().encode("hello"), "no.pdf");
  await until(() => el.textContent!.includes("not a PDF"));
  expect(el.textContent).toContain('"no.pdf" is not a PDF.');

  await give(pdfOf(cutSheet().board(600, 0, 48, 24, OAK).board(600, 24.5, 48, 24, OAK)), "wall.pdf");
  await until(() => el.textContent!.includes("SLATE GRAY"));
  expect(button("Save Spreadsheet").disabled).toBe(true);
  await act(async () => el.querySelector<HTMLInputElement>('input[name="cut-color"]')!.click());
  await until(() => status().includes("panels"));
  expect(status()).toStartWith("17 panels, 3 sizes");
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe("PANEL COLOR A: OAK");
  expect(button("Save Spreadsheet").disabled).toBe(false);

  await act(async () => el.querySelector<HTMLInputElement>('input[aria-label="Area B"]')!.click());
  await until(() => status().startsWith("15"));
  expect(status()).toStartWith("15 panels, 3 sizes");
  const panel = (label: string) => el.querySelector(`g[aria-label="${label}"]`)!;
  const click = (e: Element) => act(async () => void e.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await click(panel("P-2 on page 1"));
  await until(() => status().startsWith("14"));
  expect(el.textContent).toContain("1 panel left out");
  // A panel of the area that is left out brings the area back.
  await click([...el.querySelectorAll('g[aria-label="Not counted on page 1"]')].at(-1)!);
  await until(() => status().startsWith("16"));
  expect(status()).toStartWith("16 panels");
  expect(useDocumentStore.getState().doc.entities).toHaveLength(0);
  await act(async () => root.unmount());
  el.remove();
}, 30_000);
