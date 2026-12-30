// "Measured on site" in the cut list window. Invented sheets only.
import { afterAll, afterEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);
// Another test file can leave it behind, and then saving goes to the installed app.
delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutListDialog } = await import("../src/components/CutListDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { readJobZip, runJob, jobZip } = await import("../src/state/jobFile");
const { openPdfHere, pdfOf } = await import("./sheets");
const { cutSheet } = await import("./cutSheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));

let close: (() => Promise<void>) | undefined;
// act() gives no real promise, so it has to be awaited here: left open, it stops every window after it.
afterEach(async () => { await close?.(); });

test("a length is typed, its difference shared out, taken back and saved", async () => {
  let saved: { name: string; data: Uint8Array } | null = null;
  localStorage.setItem("temaricad.askWhere", "1");
  (window as unknown as Record<string, unknown>).showSaveFilePicker = async (o: { suggestedName: string }) => ({
    name: o.suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, data: new Uint8Array(await b.arrayBuffer()) }), close: async () => {} }),
  });
  useDocumentStore.getState().load(newDocument());
  const pdf = { name: "wall.pdf", bytes: pdfOf(cutSheet()) };
  const run = (await runJob({ open: await openPdfHere(pdf.bytes.slice()), bytes: pdf.bytes, name: pdf.name, set: { colors: [{ color: "oak", name: "Oak" }], fold: '1"', waste: 0 } }))!;
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  // Also when it fails: a window that stays disturbs the test files after this one.
  close = () => act(async () => { root.unmount(); el.remove(); });
  await act(async () => root.render(createElement(CutListDialog, { onClose() {}, opened: { name: "wall job.zip", ...readJobZip(jobZip(run, pdf), "wall job.zip") } })));
  const until = async (what: () => unknown) => {
    for (let i = 0; i < 600 && !what(); i++) await act(async () => Bun.sleep(20));
    if (!what()) throw new Error(`Waited in vain. ${el.querySelector('[role="alert"]')?.textContent ?? ""}`);
  };
  const at = <T extends Element>(label: string) => el.querySelector<T>(`[aria-label="${label}"]`)!;
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text))!;
  const type = (label: string, text: string) => act(async () => {
    const f = at<HTMLInputElement | HTMLSelectElement>(label);
    const of = f.tagName === "SELECT" ? window.HTMLSelectElement : window.HTMLInputElement;
    Object.getOwnPropertyDescriptor(of.prototype, "value")!.set!.call(f, text);
    f.dispatchEvent(new Event(f.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  const sizes = () => [...el.querySelectorAll("tbody tr")].map((r) => r.textContent!).join(" | ");
  const sites = () => useDocumentStore.getState().doc.cutFixes?.[0].site;
  await until(() => at("Which length was measured") && sizes().includes("P-2"));

  await type("Which length was measured", "1");
  await until(() => at("What is measured"));
  await type("Measured length", "30");
  await act(async () => button("Add").click());
  expect(el.querySelector('[role="alert"]')!.textContent).toContain("too far off");
  await type("Measured length", '225 1/2"');
  await until(() => !button("Add").disabled);
  await act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === "Add")!.click());
  await until(() => at("Who takes up S-1"));
  // Nothing changes before somebody chooses.
  expect(sites()![0].moves).toBeUndefined();
  expect(at("Who takes up S-1").textContent).toContain("(suggested)");
  await until(() => !at<HTMLSelectElement>("Who takes up S-1").disabled);
  await type("Who takes up S-1", "last");
  await until(() => sizes().includes('31 1/2"24"'));
  expect(sites()![0].moves).toHaveLength(3);
  await until(() => !button("Save Whole Job").disabled);
  await act(async () => button("Save Whole Job").click());
  await until(() => saved && !button("Save Whole Job").disabled);
  expect(readJobZip(saved!.data, saved!.name).fixes!.site).toEqual(sites()!);

  // One step to undo, and one to take it back.
  await act(async () => at<HTMLButtonElement>("Take S-1 back").click());
  await until(() => !sizes().includes('31 1/2"'));
  expect(sites()).toBeUndefined();
  await act(async () => void useDocumentStore.getState().undo());
  await until(() => sizes().includes('31 1/2"24"'));
}, 90_000);

test("site measurement inputs are disabled and ignore submit while busy", async () => {
  const { SiteSizes } = await import("../src/components/SiteSizes");
  const bytes = pdfOf(cutSheet());
  const run = (await runJob({ open: await openPdfHere(bytes.slice()), bytes, name: "wall.pdf", set: { colors: [{ color: "oak", name: "Oak" }], fold: '1"', waste: 0 } }))!;
  const lists = run.kind === "list" ? run.done.lists.map((l) => l.list) : [];
  let calls = 0;
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  close = () => act(async () => { root.unmount(); el.remove(); });
  await act(async () => root.render(createElement(SiteSizes, { lists, known: [], sites: [], panel: null, pdf: "wall.pdf", busy: true, onSites: () => { calls++; return true; }, onLook() {}, onProblem() {}, onSave() {} })));
  expect(el.querySelector<HTMLInputElement>('[aria-label="Measured length"]')!.disabled).toBe(true);
  expect(el.querySelector<HTMLInputElement>('[aria-label="What the drawing says there"]')!.disabled).toBe(true);
  await act(async () => el.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(calls).toBe(0);
});
