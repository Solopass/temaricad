// Arrange ▸ Cut List from PDF: panels without color and walls on two sheets are settled with one button each.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

setDefaultTimeout(60_000);
installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutListDialog } = await import("../src/components/CutListDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { Sheet, openPdfHere, pdfOf } = await import("./sheets");
const { GRAY, OAK } = await import("./cutSheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));

test("Count Them and Leave Out", async () => {
  // Grid lines 1 and 2 on both sheets, the second with other joints, and two panels without color on the first.
  const wall = (widths: number[]) => {
    const s = new Sheet().board(700, 400, 20, 12, OAK).text([765, 406], "OAK PANELS").board(700, 380, 20, 12, GRAY).text([770, 386], "GRAY PANELS").text([200, -60], `SCALE: 1/4" = 1'-0"`);
    for (const [i, x] of [0, 194].entries()) s.dot([x, 180], 9, "0 0 0", true).text([x, 180], String(i + 1));
    for (let r = 0; r < 3; r++) widths.reduce((x, w) => { s.board(x, r * 24.5, w, 24, OAK); if (!r) s.dim(x, x + w, -14, `${w}"`); return x + w + 0.5; }, 0);
    return s.dim(0, 24, -14, '24"', true);
  };
  const pdf = pdfOf(wall([48, 48, 48, 48]).rect(194, 0, 30, 24).rect(194, 24.5, 30, 24), wall([72, 72, 49]));
  useDocumentStore.getState().load(newDocument());
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(CutListDialog, { onClose() {} })));
  const until = async (what: () => unknown) => { for (let i = 0; i < 500 && !what(); i++) await act(async () => Bun.sleep(30)); };
  const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => pdf.slice().buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await until(() => el.textContent!.includes("OAK PANELS") && !el.querySelector<HTMLInputElement>('input[name="cut-color"]')!.disabled);
  await act(async () => el.querySelector<HTMLInputElement>('input[name="cut-color"]:not([aria-label])')!.click());
  const button = (name: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name && !b.disabled);
  const count = () => Number(/(\d+) panels/.exec(el.querySelector('[role="status"]')?.textContent ?? "")?.[1]);
  await until(() => count() === 21 && button("Leave Out"));
  expect(count()).toBe(21);
  await act(async () => button("Leave Out")!.click());
  await until(() => count() === 12);
  expect(count()).toBe(12);
  expect(button("Leave Out")).toBeUndefined();
  await until(() => button("Count Them"));
  await act(async () => button("Count Them")!.click());
  await until(() => count() === 14);
  expect(count()).toBe(14);
  expect(button("Count Them")).toBeUndefined();
  await act(async () => root.unmount());
});
