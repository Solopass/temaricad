// Arrange ▸ Open Saved Job: the ZIP that Save Whole Job made goes on in the cut list window. Invented sheets only.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutListDialog } = await import("../src/components/CutListDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { jobZip, readJobZip, runJob } = await import("../src/state/jobFile");
const { rulesToFixes } = await import("../src/state/savedJob");
const { openPdfHere, pdfOf } = await import("./sheets");
const { cutSheet } = await import("./cutSheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));

let saved: { name: string; data: Uint8Array } | null = null;
beforeEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; // an earlier test file may leave the desktop app switched on
  saved = null;
  localStorage.setItem("temaricad.askWhere", "1");
  (window as unknown as Record<string, unknown>).showSaveFilePicker = async (o: { suggestedName: string }) => ({
    name: o.suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, data: new Uint8Array(await b.arrayBuffer()) }), close: async () => {} }),
  });
  useDocumentStore.getState().load(newDocument());
});
type Opened = NonNullable<Parameters<typeof CutListDialog>[0]["opened"]>;
async function show(opened: Opened | null) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(CutListDialog, { onClose() {}, opened })));
  const until = async (what: () => unknown) => {
    for (let i = 0; i < 600 && !what(); i++) await act(async () => Bun.sleep(30));
    if (!what()) throw new Error(`Waited in vain. ${el.querySelector('[role="alert"]')?.textContent ?? ""}`);
  };
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text))!;
  const save = async () => {
    await act(async () => Bun.sleep(50));
    saved = null;
    await until(() => button("Save Whole Job") && !button("Save Whole Job").disabled);
    await act(async () => button("Save Whole Job").click());
    await until(() => saved && !button("Save Whole Job").disabled);
    return readJobZip(saved!.data, saved!.name);
  };
  return { el, until, button, save, close: () => act(async () => { root.unmount(); el.remove(); }) };
}
const pdf = { name: "wall.pdf", bytes: pdfOf(cutSheet()) };
const cliJob = async (set: Parameters<typeof runJob>[0]["set"]) => (await runJob({ open: await openPdfHere(pdf.bytes.slice()), bytes: pdf.bytes, name: pdf.name, set }))!;
const rows = (el: HTMLElement) => [...el.querySelectorAll("tbody tr")].map((r) => r.textContent!);

test("a saved job opens with its color, its rules and its questions, and a second run says what changed", async () => {
  const run = await cliJob({ colors: [{ color: "oak", name: "Oak", first: "30x24" }], fold: '1"', asked: "Oak please" });
  const w = await show({ name: "wall job.zip", ...readJobZip(jobZip(run, pdf), "wall job.zip") });
  await w.until(() => rows(w.el).length);
  expect(rows(w.el)[0]).toStartWith('P-130"24"32"26"3');
  expect(w.el.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe("Oak");
  expect(w.el.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Oak please");
  // The rule of the job is a correction of the drawing now, where the window changes it.
  expect(useDocumentStore.getState().doc.cutFixes![0].extras).toEqual([{ fold: { left: 25.4, right: 25.4, top: 25.4, bottom: 25.4 } }]);

  // One panel is larger than it was read, and the question about waste is answered.
  const key = run.job.last!.numbers["PANEL COLOR A: OAK"].find((q) => q.id === "P-1")!.key;
  await act(async () => void (await import("../src/api/commands")).execute((await import("../src/state/storeSession")).storeSession, "cutlist.set", { pdf: useDocumentStore.getState().doc.cutFixes![0].pdf, panel: key, width: '31"' }));
  await w.until(() => rows(w.el)[0]?.endsWith("10 sq ft") || rows(w.el)[0]?.includes('26"2'));
  const box = [...w.el.querySelectorAll<HTMLLabelElement>('[aria-label="Questions of this job"] label')].find((l) => l.textContent!.includes("waste"))!.querySelector("input")!;
  await act(async () => box.click());
  const two = await w.save();
  expect(two.job).toMatchObject({ pdf: "wall.pdf", asked: "Oak please", answered: [expect.stringContaining("waste")] });
  expect(two.job.fold).toBeUndefined();
  expect(two.fixes!.extras).toHaveLength(1);
  expect(w.el.textContent).toContain("Changed since the last run");
  expect(w.el.textContent).toContain("Oak: P-1: 2, before 3.");
  const files = unzipSync(saved!.data);
  expect(strFromU8(files["Questions to send.txt"])).not.toContain("waste");
  expect(strFromU8(files["Read this first.txt"])).toContain("CHANGED SINCE THE LAST RUN");
  // Nothing more: the same numbers again.
  await w.save();
  expect(w.el.textContent).toContain("Nothing changed");
  await w.close();
}, 90_000);

test("the window says which panels wait, and a person releases the others", async () => {
  const run = await cliJob({ colors: [{ color: "oak", name: "Oak" }], fold: '1"', waste: 0, sheet: "62x196in", gap: '1/4"', margin: '1/2"', turn: false });
  const w = await show({ name: "wall job.zip", ...readJobZip(jobZip(run, pdf), "wall job.zip") });
  await w.until(() => rows(w.el).length);
  const counts = () => w.el.querySelector('[aria-label="Panels of this job"]')!.textContent;
  // Only the notched panel is held: nobody said whether its notch folds.
  expect(counts()).toContain("No open question: 14");
  expect(counts()).toContain("Waiting for an answer: 1");
  expect(w.el.querySelector('[aria-label="Questions of this job"]')!.textContent).toContain("Holds 1 panel.");
  const typed = async (text: string) => {
    const input = w.el.querySelector<HTMLInputElement>('input[aria-label="Panels to release"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await typed("P-99");
  await act(async () => w.button("Save Whole Job").click());
  await w.until(() => w.el.querySelector('[role="alert"]')?.textContent!.includes("no panel P-99"));
  await typed("all");
  const two = await w.save();
  expect(Object.values(two.job.released!)[0].reduce((s, r) => s + r.count, 0)).toBe(14);
  expect(counts()).toContain("Released by you: 14");
  expect(w.el.querySelector<HTMLInputElement>('input[aria-label="Panels to release"]')!.value).toBe("");
  await w.close();
}, 90_000);

test("a damaged panel is cut again from the saved job, and the next saved job knows of it", async () => {
  const run = await cliJob({ colors: [{ color: "oak", name: "Oak" }], fold: '1"' });
  const w = await show({ name: "wall job.zip", ...readJobZip(jobZip(run, pdf), "wall job.zip") });
  await w.until(() => rows(w.el).length);
  const type = async (label: string, text: string) => {
    const input = w.el.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await type("Damaged panels and how many", "P-99");
  await act(async () => w.button("Save Recut").click());
  await w.until(() => w.el.querySelector('[role="alert"]')?.textContent!.includes("no panel P-99"));
  expect(saved).toBeNull();
  await type("Damaged panels and how many", "P-1 x 2");
  await act(async () => w.button("Save Recut").click());
  await w.until(() => w.el.textContent!.includes("Recut 1 is saved."));
  expect(saved!.name).toBe("Recut 1 - P-1 x 2.zip");
  expect(Object.keys(unzipSync(saved!.data)).sort()).toEqual(["DO NOT CUT YET - Oak - P-1 x 2_back.dxf", "Read this first.txt", "Recut labels.pdf"]);
  const two = await w.save();
  expect(two.job.recuts).toMatchObject([{ no: 1, panels: [{ panel: "P-1", count: 2 }] }]);
  expect(w.el.textContent).toContain("Nothing changed");
  await w.close();
}, 90_000);

test("a job of all colors opens with all of them, and one without its PDF asks for it", async () => {
  const run = await cliJob({ waste: 5 });
  const back = readJobZip(jobZip(run, pdf), "all job.zip");
  const w = await show({ name: "all job.zip", ...back, pdf: null });
  expect(w.el.querySelector('[role="alert"]')!.textContent).toContain('Choose "wall.pdf" to go on');
  const input = w.el.querySelector<HTMLInputElement>('input[type="file"]')!;
  const give = async (name: string, bytes: Uint8Array) => {
    Object.defineProperty(input, "files", { configurable: true, value: [{ name, arrayBuffer: async () => bytes.slice().buffer }] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  await give("other.pdf", pdfOf(cutSheet().text([10, 200], "REV 2")));
  await w.until(() => w.el.querySelector('[role="alert"]')?.textContent!.includes("not the PDF"));
  await give("wall.pdf", pdf.bytes);
  await w.until(() => w.el.querySelector('table[aria-label="All colors"]'));
  expect(rows(w.el)).toHaveLength(2);
  const two = await w.save();
  expect(two.job.colors ?? []).toEqual([]);
  expect(w.el.textContent).toContain("Nothing changed");
  await w.close();
}, 90_000);

test("the drawing and the cutting files come along when they are ticked, with the folds of the window", async () => {
  const run = await cliJob({ colors: [{ color: "oak" }], fold: '1"' });
  const w = await show({ name: "cuts job.zip", ...readJobZip(jobZip(run, pdf), "cuts job.zip") });
  await w.until(() => rows(w.el).length);
  const box = () => [...w.el.querySelectorAll("label")].find((l) => l.textContent!.includes("the cutting files"))!.querySelector("input")!;
  expect(box().checked).toBe(false);
  await act(async () => box().click());
  const two = await w.save();
  expect(two.job.cuts).toBe(true);
  const files = unzipSync(saved!.data);
  expect(Object.keys(files)).toContain("Drawing.tcad");
  // The same as from the command line, where the folds are a rule of the job.
  const cli = await cliJob({ colors: [{ color: "oak" }], fold: '1"', cuts: true });
  if (cli.kind !== "list") throw new Error("A cut list was asked for.");
  const dxfs = (zip: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(zip)).filter(([k]) => k.endsWith(".dxf")).map(([k, v]) => [k, strFromU8(v)]));
  const mine = dxfs(files["Cutting files.zip"]);
  expect(Object.keys(mine).length).toBeGreaterThan(0);
  expect(mine).toEqual(dxfs(cli.cuts!.zip!));
  await w.close();
  // The job opens with it ticked. Without the tick, the files are left out again.
  const again = await show({ name: "cuts job.zip", ...two });
  await again.until(() => rows(again.el).length);
  const ticked = [...again.el.querySelectorAll("label")].find((l) => l.textContent!.includes("the cutting files"))!.querySelector("input")!;
  expect(ticked.checked).toBe(true);
  await act(async () => ticked.click());
  expect((await again.save()).job.cuts).toBeUndefined();
  expect(Object.keys(unzipSync(saved!.data))).not.toContain("Cutting files.zip");
  await again.close();
}, 90_000);

test("a new version of the PDF takes the place of the old one, with its numbers, corrections and what changed", async () => {
  const run = await cliJob({ colors: [{ color: "oak", name: "Oak" }], fold: '1"' });
  const before = Object.fromEntries(run.job.last!.numbers["PANEL COLOR A: OAK"].map((q) => [q.key, q.id]));
  const w = await show({ name: "wall job.zip", ...readJobZip(jobZip(run, pdf), "wall job.zip") });
  await w.until(() => rows(w.el).length);
  const [key, id] = Object.entries(before)[0];
  await act(async () => void (await import("../src/api/commands")).execute((await import("../src/state/storeSession")).storeSession, "cutlist.set", { pdf: useDocumentStore.getState().doc.cutFixes![0].pdf, panel: key, width: '31"' }));
  await act(async () => Bun.sleep(100));
  const give = async (bytes: Uint8Array) => {
    await w.until(() => !w.el.querySelector<HTMLInputElement>('input[aria-label="New version of the PDF"]')!.disabled);
    const input = w.el.querySelector<HTMLInputElement>('input[aria-label="New version of the PDF"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall rev 2.pdf", arrayBuffer: async () => bytes.slice().buffer }] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  };
  await give(pdf.bytes);
  await w.until(() => w.el.querySelector('[role="alert"]')?.textContent!.includes("the same PDF"));
  await give(pdfOf(cutSheet().text([10, 200], "REV 2")));
  await w.until(() => w.el.textContent!.includes("No panel changed.") && rows(w.el).length);
  expect(w.el.textContent).toContain("wall rev 2.pdf");
  const two = await w.save();
  expect(two.pdf!.name).toBe("wall rev 2.pdf");
  expect(two.fixes!.panels).toEqual([expect.objectContaining({ panel: key, width: 787.4 })]);
  expect(two.fixes!.extras).toHaveLength(1);
  const now = Object.fromEntries(two.job.last!.numbers["PANEL COLOR A: OAK"].map((q) => [q.key, q.id]));
  for (const [k, v] of Object.entries(before)) if (k !== key) expect(now[k]).toBe(v);
  expect(now[key]).not.toBe(id);
  const files = unzipSync(saved!.data);
  expect(strFromU8(files["What changed.txt"])).toContain("No panel changed.");
  expect(Object.keys(files)).toContain("What changed marked.pdf");
  expect(strFromU8(files["Read this first.txt"])).toContain("THE PDF IS A NEW VERSION");
  await w.close();
}, 90_000);

test("rules of a job file move to the corrections, those of one color to that color", () => {
  const src = { name: "a.pdf", bytes: 1, print: "0".repeat(16) };
  const { file, fixes } = rulesToFixes({ pdf: "a.pdf", waste: 5, prefix: "Q-", colors: [{ color: "oak", fold: '1"', skip: ["B"] }] }, { pdf: src, panels: [], areas: [], sizes: [], added: [], extras: [{ color: "OAK", waste: 10 }] }, src);
  expect(file).toEqual({ pdf: "a.pdf", prefix: "Q-", colors: [{ color: "oak", skip: ["B"] }] });
  expect(fixes!.extras).toEqual([{ color: "OAK", waste: 5, fold: { left: 25.4, right: 25.4, top: 25.4, bottom: 25.4 } }, { waste: 5 }]);
  expect(rulesToFixes({ pdf: "a.pdf" }, undefined, src).fixes).toBeNull();
});

test("profile and fasteners are chosen in the window, and their questions go", async () => {
  const run = await cliJob({ colors: [{ color: "oak", name: "Oak" }], fold: '1"', waste: 0, profile: "all", fasteners: "all", fastenerSpacing: '16"' });
  const w = await show({ name: "wall job.zip", ...readJobZip(jobZip(run, pdf), "wall job.zip") });
  await w.until(() => rows(w.el).length);
  const lines = () => w.el.querySelector('[aria-label="Edges, profile and fasteners"]')!.textContent!;
  expect(lines()).toContain("Profile: 171.0 ft on all edges");
  expect(lines()).toContain("Still open: how far the first one is from a corner");
  const field = <T extends HTMLElement>(label: string) => w.el.querySelector<T>(`[aria-label="${label}"]`)!;
  const set = async (label: string, value: string) => {
    const el = field<HTMLInputElement | HTMLSelectElement>(label);
    await act(async () => {
      Object.getOwnPropertyDescriptor(el.tagName === "SELECT" ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype, "value")!.set!.call(el, value);
      el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    });
  };
  expect(field<HTMLInputElement>("Fasteners at most apart").value).toBe('16"');
  await set("Profile", "none");
  await set("Fasteners from a corner", '2"');
  await act(async () => w.button("Set").click());
  await w.until(() => lines().includes("Profile: None, as given."));
  expect(lines()).toMatch(/Fasteners: \d+ places on all edges .* 2" from the corners/);
  const two = await w.save();
  expect(two.fixes!.extras!.at(-1)).toMatchObject({ hardware: { profile: [], fasteners: ["left", "right", "top", "bottom"], spacing: 406.4, end: 50.8 } });
  expect(strFromU8(unzipSync(saved!.data)["Questions to send.txt"])).not.toMatch(/metal profile|clips, screws/);
  expect(w.el.textContent).toContain("Oak: edge profile 0 ft, before 171 ft.");
  await w.close();
}, 90_000);
