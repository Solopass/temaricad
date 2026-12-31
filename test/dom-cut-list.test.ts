// Arrange ▸ Cut List from PDF: a PDF is chosen, a color, and areas and panels are corrected by hand.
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

test("a color is chosen, counted, and corrected by clicking, and the drawing keeps it", async () => {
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
  await act(async () => el.querySelector<HTMLInputElement>('input[name="cut-color"]:not([aria-label])')!.click());
  await until(() => status().includes("panels"));
  expect(status()).toStartWith("17 panels, 3 sizes");
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe("PANEL COLOR A: OAK");
  expect(button("Save Spreadsheet").disabled).toBe(false);

  await act(async () => el.querySelector<HTMLInputElement>('input[aria-label="Area B"]')!.click());
  await until(() => status().startsWith("15"));
  expect(status()).toStartWith("15 panels, 3 sizes");
  const panel = (label: string) => el.querySelector(`g[aria-label="${label}"]`)!;
  const click = (e: Element) => act(async () => void e.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const type = (label: string, text: string) => act(async () => {
    const input = el.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const fixes = () => useDocumentStore.getState().doc.cutFixes?.[0];
  await click(panel("P-2 on page 1"));
  await click(button("Leave Out"));
  await until(() => status().startsWith("14"));
  expect(el.textContent).toContain("1 panel left out");
  // A panel of the area that is left out brings the area back.
  await click([...el.querySelectorAll('g[aria-label="Not counted on page 1"]')].at(-1)!);
  await click(button("Count Its Area"));
  await until(() => status().startsWith("16"));
  expect(status()).toStartWith("16 panels");
  // One panel gets its size, then all of the most common ones.
  await click(panel("P-2 on page 1"));
  await type("Panel width", "31 1/2");
  await click(button("Set Size"));
  await until(() => status().startsWith("16 panels, 4 sizes"));
  expect(el.textContent).toContain('Read as 30" x 24"');
  await click(panel("P-1 on page 1"));
  await type("Panel width", '47 1/4"');
  await click(el.querySelector('input[aria-label="All of this size"]')!);
  await click(button("Set Size"));
  await until(() => el.querySelector("tbody")!.textContent!.includes('47 1/4"'));
  expect(el.querySelector("tbody tr")!.textContent).toStartWith('P-1 ?47 1/4"24"13');
  expect(fixes()!.sizes).toHaveLength(1);
  // The box of one that was missed, drawn on the page.
  await click(button("Add a Panel"));
  const page = el.querySelector('svg[aria-label="The page"]')!;
  const pointer = (what: string, x: number, y: number) => act(async () => void page.dispatchEvent(new MouseEvent(what, { bubbles: true, clientX: x, clientY: y, buttons: 1 })));
  await pointer("pointerdown", 20, 20);
  await pointer("pointermove", 60, 40);
  await pointer("pointerup", 60, 40);
  await until(() => status().startsWith("17"));
  expect(fixes()!.added).toHaveLength(1);
  expect(button("Take Away")).toBeDefined();
  await click(button("Take Away"));
  await until(() => status().startsWith("16"));
  // Undo in the drawing brings it back, and the window follows.
  await act(async () => useDocumentStore.getState().undo());
  await until(() => status().startsWith("17"));
  expect(useDocumentStore.getState().doc.entities).toHaveLength(0);

  // Closed and saved, and the same PDF opened again: everything is as it was.
  const { parseDocument, serializeDocument } = await import("../src/io/nativeJson");
  const saved = serializeDocument(useDocumentStore.getState().doc);
  const before = el.querySelector("tbody")!.textContent;
  await act(async () => useDocumentStore.getState().load(parseDocument(saved).doc));
  await give(pdfOf(cutSheet().board(600, 0, 48, 24, OAK).board(600, 24.5, 48, 24, OAK)), "wall.pdf");
  await until(() => el.querySelector('input[name="cut-color"]') && !el.querySelector("tbody"));
  await until(() => !el.querySelector<HTMLInputElement>('input[name="cut-color"]')!.disabled);
  await act(async () => el.querySelector<HTMLInputElement>('input[name="cut-color"]:not([aria-label])')!.click());
  await until(() => status().includes("panels"));
  expect(status()).toStartWith("17 panels");
  expect(el.querySelector("tbody")!.textContent).toBe(before);

  // Folded edges and waste for this color, then every color at once.
  expect(el.textContent).toContain("Folded edges are not given");
  const set = () => click(el.querySelector('form[aria-label="Folded edges, waste and sheets"] button[type="submit"]')!);
  await set();
  expect(el.querySelector('[role="alert"]')!.textContent).toContain("Only whoever gave the job knows them");
  for (const k of ["left", "right"]) await type(`Folded edge ${k}`, "1");
  await type("Waste", "10");
  await set();
  await until(() => el.querySelector("thead")!.textContent!.includes("Cut width"));
  expect(fixes()!.extras).toMatchObject([{ color: "PANEL COLOR A: OAK", waste: 10, fold: { top: 0, bottom: 0 } }]);
  expect(fixes()!.extras![0].fold!.left).toBeCloseTo(25.4, 3);
  expect(el.querySelector("tbody tr")!.textContent).toContain('47 1/4"24"49 1/4"24"');
  // A second fold is asked about once something folds, and comes on top.
  await type("Second fold left", "1/2");
  await set();
  await until(() => el.querySelector("tbody tr")!.textContent!.includes('49 3/4"'));
  expect(fixes()!.extras![0].fold!.second!.left).toBeCloseTo(12.7, 3);
  expect(el.textContent).toContain('left 1", then again 1/2", right 1"');
  await type("Second fold left", "");
  await set();
  await until(() => el.querySelector("tbody tr")!.textContent!.includes('49 1/4"'));
  expect(fixes()!.extras![0].fold!.second).toBeUndefined();
  // The full sheets come after the list.
  await type("Room for the cutter", "1/4");
  await set();
  expect(el.querySelector('[role="alert"]')!.textContent).toContain("size of a full sheet too");
  await type("Full sheet width", "48");
  await type("Full sheet height", "96");
  await set();
  await until(() => el.querySelector("summary")?.textContent!.includes("full sheets of"));
  expect(fixes()!.extras).toMatchObject([{ waste: 10, stock: { gap: 6.35 } }]);
  expect(el.querySelector("summary")!.textContent).toContain('48" x 96"');
  expect(el.querySelector("details")!.textContent).toContain('1/4" between two pieces, as given');
  expect(button("Save Sheet Layouts").disabled).toBe(false);
  await until(() => !el.querySelector<HTMLInputElement>('input[aria-label="All colors"]')!.disabled);
  await act(async () => el.querySelector<HTMLInputElement>('input[aria-label="All colors"]')!.click());
  await until(() => el.querySelector('table[aria-label="All colors"]'));
  await until(() => !button("Save Spreadsheet").disabled);
  expect(status()).toStartWith("19 panels, 2 colors");
  expect(button("Save Marked PDFs").disabled).toBe(false);
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Waste"]')!.value).toBe("");
  await type("Waste", "5");
  await set();
  await until(() => fixes()!.extras!.length === 2 && el.querySelector('table[aria-label="All colors"]') && !button("Save Spreadsheet").disabled);
  await click(el.querySelectorAll('table[aria-label="All colors"] tbody tr')[1]);
  await until(() => status().startsWith("2 panels"));
  // It has none of its own, so it shows what was given for all.
  expect(el.querySelector<HTMLInputElement>('input[aria-label="Waste"]')!.value).toBe("5");
  await act(async () => root.unmount());
  el.remove();
}, 90_000);

test("the counted panels are put on the drawing, and updated after a correction", async () => {
  useDocumentStore.getState().load(newDocument());
  const { subscribeNotices } = await import("../src/state/notices");
  let told = "";
  const stop = subscribeNotices((n) => void (told = n?.message ?? told));
  const pdf = pdfOf(cutSheet());
  let closed = 0;
  const openIt = async (label: string) => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => root.render(createElement(CutListDialog, { onClose: () => void closed++ })));
    const until = async (what: () => unknown) => { for (let i = 0; i < 300 && !what(); i++) await act(async () => Bun.sleep(30)); };
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => pdf.slice().buffer }] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await until(() => el.querySelector('input[name="cut-color"]'));
    await act(async () => el.querySelector<HTMLInputElement>('input[name="cut-color"]:not([aria-label])')!.click());
    await until(() => el.querySelector("tbody"));
    const button = [...el.querySelectorAll("button")].find((b) => b.textContent === label)!;
    expect(button.disabled).toBe(false);
    const n = closed;
    await act(async () => button.click());
    await until(() => closed > n);
    await act(async () => root.unmount());
    el.remove();
  };
  const outlines = () => useDocumentStore.getState().doc.entities.filter((e) => e.kind !== "text");
  await openIt("Put Panels on Drawing");
  expect([closed, outlines().length]).toEqual([1, 15]);
  expect(told).toContain("15 panels");
  await openIt("Update Panels on Drawing");
  expect([closed, outlines().length]).toEqual([2, 15]);
  stop();
}, 60_000);
