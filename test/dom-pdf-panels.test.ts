// Arrange ▸ Panels from PDF: the window shows what was read, puts it in the drawing, and keeps the open points at hand.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { PdfPanelsDialog } = await import("../src/components/PdfPanelsDialog");
const { rememberPdf } = await import("../src/state/originalPdf");
const { pdfOpener } = await import("../src/state/pdfFile");
await import("../src/api/commands");
const { Sheet, openPdfHere, pdfOf } = await import("./sheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => {
  pdfOpener.open = open;
  rememberPdf(null);
});
const S = () => useDocumentStore.getState();

function sheet() {
  const s = new Sheet().rect(0, 0, 40, 60).text([20, 34], "K-1").rect(41, 0, 40, 58).text([61, 34], "K-1").text([200, -40], `SCALE: 1/4" = 1'-0"`);
  for (const x of [2, 38, 43, 79]) for (const y of [2.5, 55.5]) s.dot([x, y], 1.2);
  return s.dot([300, 60], 3).text([345, 60], '7/32" HOLE');
}

test("a PDF is chosen, looked at, put in the drawing and taken back", async () => {
  S().load(newDocument());
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  let closed = 0;
  await act(async () => root.render(createElement(PdfPanelsDialog, { onClose: () => closed++ })));
  expect(el.textContent).toContain("A scan can't be read");
  const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
  const until = async (what: () => unknown) => { for (let i = 0; i < 100 && !what(); i++) await act(async () => Bun.sleep(30)); };
  const give = async (bytes: Uint8Array, name: string) => {
    Object.defineProperty(input, "files", { configurable: true, value: [{ name, arrayBuffer: async () => bytes.slice().buffer }] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  await give(new TextEncoder().encode("hello"), "no.pdf");
  await until(() => el.textContent!.includes("not a PDF"));
  expect(el.textContent).toContain('"no.pdf" is not a PDF.');

  await give(pdfOf(sheet()), "sheet.pdf");
  await until(() => el.textContent!.includes("panels and"));
  expect(el.textContent).toContain("2 panels and 8 holes read");
  expect(el.textContent).toContain("2 panels have this number");
  // 7/32" stays 7/32", whatever the drawing rounds to.
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Holes, black"]')!.value).toBe('7/32"');
  expect(S().doc.entities).toHaveLength(0);

  await act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === "Put in Drawing")!.click());
  expect(S().doc.entities.filter((e) => e.kind === "circle")).toHaveLength(8);
  expect(S().doc.underlay?.pdf?.name).toBe("sheet.pdf");
  expect(el.textContent).toContain("2 panels and 8 holes are in the drawing.");
  expect(el.textContent).toContain("Look at these before anyone cuts or drills");
  await act(async () => S().undo());
  expect(S().doc.entities).toHaveLength(0);
  expect(S().doc.underlay).toBeUndefined();
  // Another drawing closes the list.
  await act(async () => S().load(newDocument()));
  expect(closed).toBe(1);
  await act(async () => root.unmount());
  el.remove();
});
