// File ▸ Compare Versions: two PDFs are chosen and gone through, and an old drawing against the open one gives clouds.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CompareDialog } = await import("../src/components/CompareDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { serializeDocument } = await import("../src/io/nativeJson");
const { execute } = await import("../src/api/commands");
const { storeSession } = await import("../src/state/storeSession");
const { Sheet, openPdfHere, pdfOf } = await import("./sheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));
const S = () => useDocumentStore.getState();

const until = async (what: () => unknown) => { for (let i = 0; i < 200 && !what(); i++) await act(async () => Bun.sleep(30)); };
async function dialog() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  let closed = 0;
  await act(async () => root.render(createElement(CompareDialog, { onClose: () => closed++ })));
  const give = async (label: string, bytes: Uint8Array, name: string) => {
    const input = el.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name, arrayBuffer: async () => bytes.slice().buffer }] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  const press = (text: string) => act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === text || b.getAttribute("aria-label") === text)!.click());
  return { el, give, press, status: () => el.querySelector('[role="status"]')?.textContent ?? "", closed: () => closed, end: () => act(async () => root.unmount()) };
}

test("two PDFs", async () => {
  S().load(newDocument());
  const sheet = (x: number) => new Sheet().rect(0, 0, 60, 60).text([30, 40], "K-1").dot([x, 20], 2).text([200, -40], `SCALE: 1/4" = 1'-0"`);
  const d = await dialog();
  await d.give("Old version", pdfOf(sheet(20)), "a.pdf");
  await d.give("New version", new TextEncoder().encode(serializeDocument(newDocument())), "b.tcad");
  await until(() => d.el.textContent!.includes("One version is a PDF"));
  await d.give("New version", pdfOf(sheet(26)), "b.pdf");
  await until(() => d.status() === "1 change");
  expect(d.status()).toBe("1 change");
  expect(d.el.textContent).toContain(`1 circle moved about 6" to the right.`);
  await d.press("Next change");
  expect(d.el.querySelector('[aria-current="true"]')!.textContent).toContain("circle moved");
  expect(S().doc.entities).toHaveLength(0);
  await d.end();
}, 30_000);

test("the open drawing and its old version", async () => {
  S().load(newDocument());
  execute(storeSession, "draw.rect", { from: [0, 0], to: [1000, 600] });
  const before = new TextEncoder().encode(serializeDocument(S().doc));
  execute(storeSession, "draw.circle", { center: [500, 300], r: 20 });
  const d = await dialog();
  await d.press("This Drawing");
  await d.give("Old version", before, "wall A.tcad");
  await until(() => d.status() === "1 change");
  await d.press("Put Clouds on Drawing");
  expect(S().doc.entities.filter((e) => e.revision && e.kind === "polyline")).toHaveLength(1);
  expect(S().doc.titleBlock!.revisions![0].text).toBe("CHANGES SINCE WALL A");
  expect(d.closed()).toBe(1);
  S().undo();
  expect(S().doc.entities).toHaveLength(2);
  await d.end();
}, 30_000);
