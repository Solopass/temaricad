// Arrange ▸ First Check of a PDF: findings, their places, and the questions to send.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { FirstCheckDialog } = await import("../src/components/FirstCheckDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { openPdfHere, pdfOf } = await import("./sheets");
const { cutSheet } = await import("./cutSheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));

test("findings lead to their place, and the questions can be changed", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(FirstCheckDialog, { onClose() {} })));
  const until = async (what: () => unknown) => { for (let i = 0; i < 300 && !what(); i++) await act(async () => Bun.sleep(30)); };
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent!.includes(text))!;
  const status = () => el.querySelector('[role="status"]')!.textContent!;
  const click = (e: Element) => act(async () => void e.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const area = (label: string) => el.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
  const type = (label: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area(label), text);
    area(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("Copy Questions").disabled).toBe(true);
  const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
  const bytes = pdfOf(cutSheet(50), cutSheet(50).text([250, 60], "MATCH LINE"));
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => bytes.slice().buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await until(() => status().includes("to know"));
  expect(status()).toContain("0 to ask");
  expect(area("Questions to send").value).toBe("");

  await type("What the job giver wrote", 'Start with M-9, 48" x 25"');
  await click(button("Check Again"));
  await until(() => status().startsWith("2 to ask"));
  expect(area("Questions to send").value).toContain("1. You mention M-9");
  // The match line is on page 2.
  await click(button("match line"));
  expect(el.querySelector<HTMLSelectElement>('select[aria-label="Show page"]')!.value).toBe("2");
  expect(button("match line").getAttribute("aria-pressed")).toBe("true");

  // What was typed stays when the usual questions come and go.
  await type("Questions to send", "Hi Sam, which size?");
  const usual = el.querySelector<HTMLInputElement>('input[aria-label="Also ask the usual questions"]')!;
  await act(async () => usual.click());
  expect(area("Questions to send").value).toContain("Hi Sam, which size?\nAre the sizes");
  await act(async () => usual.click());
  expect(area("Questions to send").value).toBe("Hi Sam, which size?");
  expect(button("Copy Questions").disabled).toBe(false);
  await act(async () => root.unmount());
  el.remove();
}, 30_000);
