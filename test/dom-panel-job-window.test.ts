// File ▸ Panel Job: a whole job in one window, step by step, from the PDF to the cutting files and back from the saved job.
import { afterAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { unzipSync } from "fflate";
import { installDom, uninstallDom } from "./dom/setup";

setDefaultTimeout(90_000);
installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { CutListDialog } = await import("../src/components/CutListDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { jobZip, readJobFiles, readJobZip, runJob } = await import("../src/state/jobFile");
type ListRun = import("../src/state/jobFile").ListRun;
const { setHost } = await import("../src/api/host");
const { releaseText, rowKey, stepsNow } = await import("../src/state/jobSteps");
const { openPdfHere, pdfOf } = await import("./sheets");
const { cutSheet } = await import("./cutSheets");
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
afterAll(() => void (pdfOpener.open = open));

let saved: { name: string; data: Uint8Array } | null = null;
beforeEach(() => {
  saved = null;
  localStorage.setItem("temaricad.askWhere", "1");
  (window as unknown as Record<string, unknown>).showSaveFilePicker = async (o: { suggestedName: string }) => ({
    name: o.suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, data: new Uint8Array(await b.arrayBuffer()) }), close: async () => {} }),
  });
  useDocumentStore.getState().load(newDocument());
});
type Opened = NonNullable<Parameters<typeof CutListDialog>[0]["opened"]>;
async function show(opened: Opened | null = null) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  let closed = 0;
  await act(async () => root.render(createElement(CutListDialog, { onClose: () => void closed++, guided: true, opened })));
  const until = async (what: () => unknown) => {
    for (let i = 0; i < 600 && !what(); i++) await act(async () => Bun.sleep(30));
    if (!what()) throw new Error(`Waited in vain. ${el.querySelector('[role="alert"]')?.textContent ?? ""}`);
  };
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent!).startsWith(text));
  const press = async (text: string) => {
    await until(() => button(text) && !button(text)!.disabled);
    await act(async () => button(text)!.click());
  };
  const type = (label: string, text: string) => act(async () => {
    const field = el.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const step = () => el.querySelector('nav [aria-current="step"]')!.textContent!;
  const states = () => el.querySelector('[aria-label="Panels of this job"]')?.textContent ?? "";
  const boxes = () => [...el.querySelectorAll<HTMLInputElement>('[aria-label="Questions of this job"] input[type="checkbox"]')];
  return { el, until, button, press, type, step, states, boxes, closed: () => closed, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}
const pdf = pdfOf(cutSheet());

test("from the PDF to the cutting files in one window, and on from the saved job", async () => {
  const w = await show();
  expect(w.step()).toContain("PDF");
  expect(w.button("Next: Color")!.disabled).toBe(true);
  const input = w.el.querySelector<HTMLInputElement>('input[aria-label="PDF"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "Süd wall.pdf", arrayBuffer: async () => pdf.slice().buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  // One page has nothing to choose.
  await w.until(() => w.step().includes("Color") && w.el.querySelector<HTMLInputElement>('input[name="cut-color"]')?.disabled === false);
  await w.type("Instructions", "Oak, start with M-77");
  await act(async () => w.el.querySelector<HTMLInputElement>('input[name="cut-color"]:not([aria-label])')!.click());
  await w.press("Next: Panels");
  await w.until(() => w.el.querySelectorAll("tbody tr").length === 3);
  await w.press("Next: Folds");

  // What can't be read keeps the step, and what is typed counts without pressing Set.
  await w.type("Folded edge left", "wide");
  await w.press("Next: Questions");
  expect(w.step()).toContain("Folds");
  expect(w.el.querySelector('[role="alert"]')!.textContent).toContain("Type what a folded edge adds");
  for (const k of ["left", "right", "top", "bottom"]) await w.type(`Folded edge ${k}`, '1"');
  for (const [label, text] of [["Full sheet width", "62"], ["Full sheet height", "196"], ["Trimmed off each edge of the sheet", "0"], ["Waste", "0"]] as const) await w.type(label, text);
  await w.press("Next: Questions");
  expect(w.step()).toContain("Questions");

  // The questions are there before anything was saved. An amount can't be ticked.
  await w.until(() => w.el.querySelector('[aria-label="Questions of this job"]'));
  expect(saved).toBeNull();
  expect(w.el.textContent).toContain("M-77");
  expect(w.states()).toContain("Waiting for an answer: 15");
  for (let i = 0; i < w.boxes().length; i++) if (!w.boxes()[i].checked) await act(async () => w.boxes()[i].click());
  expect(w.states()).toContain("Waiting for an answer: 15");
  await w.press("Fill It In: Folds and sheets");
  expect(w.step()).toContain("Folds");
  await w.type("One fold takes off", "0");
  await w.press("Next: Questions");
  // A new job waits for approval, which no tick settles.
  await w.until(() => w.states().includes("Waiting for an answer: 15"));

  // Nothing is released before a person does it, one number at a time.
  await w.press("Next: Approval");
  await w.until(() => w.el.querySelector('[aria-label="Approval set"]'));
  await w.type("Your company", "Acme Panels");
  await w.press("Make Approval Set");
  await w.until(() => saved?.name.endsWith("approval set.pdf") && w.el.querySelector('[aria-label="Message to send with the set"]'));
  expect(w.el.querySelector<HTMLTextAreaElement>('[aria-label="Message to send with the set"]')!.value).toContain("Nothing is made until it is signed");
  expect(w.el.querySelector('[aria-label="Approved panels"]')!.textContent).toContain("0 of 15 approved");
  await act(async () => w.el.querySelector<HTMLInputElement>('input[name="approvalResult"]')!.click());
  await w.type("Who answered", "J. Doe");
  await w.press("Record Answer");
  await w.until(() => w.el.querySelector('[aria-label="Approved panels"]')?.textContent!.includes("15 of 15 approved"));
  saved = null;
  await w.press("Next: Files");
  await w.press("Release P-1");
  expect(w.states()).toContain("Released by you: 11");
  await w.press("Save Whole Job");
  await w.until(() => saved && w.el.querySelector('[aria-label="What to do now"]'));
  const back = readJobZip(saved!.data, saved!.name);
  expect(back.job.asked).toBe("Oak, start with M-77");
  expect(back.job.approval!.info!.company).toBe("Acme Panels");
  expect(back.job.approval!.answers).toMatchObject([{ set: 1, by: "J. Doe", result: "approved" }]);
  expect(Object.values(back.job.released!)[0]).toMatchObject([{ panel: "P-1", count: 11 }]);
  expect(back.job.answered!.length).toBeGreaterThan(1);
  expect(Object.keys(unzipSync(back.cutting!)).some((f) => f.startsWith("Released by you/"))).toBe(true);
  expect(w.el.querySelector('[aria-label="What to do now"]')!.textContent).toContain("with 11 panels");
  await w.press("Close");
  expect(w.closed()).toBe(1);
  await w.unmount();

  // Safari unpacks the ZIP, and a Mac may write the name of the PDF with its accent apart.
  useDocumentStore.getState().load(newDocument());
  const folder = Object.fromEntries(Object.entries(unzipSync(saved!.data)).map(([k, v]) => [`wall job/${k.normalize("NFD")}`, v]));
  const again = readJobFiles(folder, "wall job");
  expect(again.pdf!.name).toBe("Süd wall.pdf");
  const v = await show({ name: "wall job", ...again });
  await v.until(() => v.states());
  expect(v.step()).toContain("Questions");
  expect(v.states()).toContain("Released by you: 11");
  // Taking a panel back needs no new look, and an answer taken back holds its panels again.
  await v.press("Next: Approval");
  await v.press("Next: Files");
  await v.press("Take P-1 back");
  expect(v.states()).toContain("Released by you: 0");
  await v.press("Back");
  await v.press("Back");
  await v.until(() => v.boxes().length);
  await act(async () => v.boxes()[0].click());
  await v.until(() => /Waiting for an answer: [1-9]/.test(v.states()));
  saved = null;
  await v.press("Next: Approval");
  await v.press("Next: Files");
  await v.press("Save Whole Job");
  await v.until(() => saved);
  expect(readJobZip(saved!.data, "x").job.released).toBeUndefined();
  await v.unmount();
});

test("closing asks first when the job is not saved", async () => {
  const w = await show();
  const asked: string[] = [];
  let answer = false;
  const restore = setHost({ confirm: (m) => { asked.push(m); return answer; } });
  try {
    const input = w.el.querySelector<HTMLInputElement>('input[aria-label="PDF"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => pdf.slice().buffer }] });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    await w.until(() => w.el.querySelector<HTMLInputElement>('input[name="cut-color"]')?.disabled === false);
    await act(async () => w.el.querySelector<HTMLInputElement>('input[name="cut-color"]:not([aria-label])')!.click());
    await w.press("Close");
    expect(asked[0]).toContain("not saved");
    expect(w.closed()).toBe(0);
    answer = true;
    await w.press("Close");
    expect(w.closed()).toBe(1);
  } finally {
    restore();
    await w.unmount();
  }
});

test("steps say what is open, and only picked panels without a question are released", () => {
  const now = { file: true, panels: 15, unsure: 2, fold: true, sheet: true, margin: false, needsBend: true, bend: false, left: 3, saved: false };
  const of = (j: Partial<typeof now>) => Object.fromEntries(stepsNow({ ...now, ...j }).map((s) => [s.id, s.open ?? s.state]));
  expect(of({})).toMatchObject({ pdf: "done", color: "done", panels: "2 not sure", folds: "not given: what a fold takes off, trimmed edge", questions: "3 open", files: "not saved yet", approval: "no set made yet" });
  expect(of({ unsure: 0, margin: true, bend: true, left: 0, saved: true })).toMatchObject({ panels: "done", folds: "done", questions: "done", files: "done" });
  expect(stepsNow({ ...now, file: false, panels: 0 }).filter((s) => s.ready).map((s) => s.id)).toEqual(["pdf"]);
  const row = (color: string, id: string, free: number) => ({ key: rowKey(color, id), color, name: color, id, width: 1, height: 1, count: 2, free, released: 0, waits: [] });
  const picked = new Set([rowKey("Oak", "P-1"), rowKey("Oak", "P-2"), rowKey("Slate", "P-1")]);
  expect(releaseText([row("Oak", "P-1", 2), row("Oak", "P-2", 0)], picked)).toBe("P-1");
  expect(releaseText([row("Oak", "P-1", 2), row("Slate", "P-1", 1)], picked)).toBe("Oak: P-1; Slate: P-1");
});

test("leftover pieces and sheets that are cut go into the saved job", async () => {
  const set = { colors: [{ color: "oak", name: "Oak" }], fold: '1"', bend: "0", cuts: true, sheet: "62x196in", gap: '1/4"', margin: "0", waste: 0 };
  const start = { open: await openPdfHere(pdf.slice()), bytes: pdf, name: "wall.pdf", set };
  const first = (await runJob(start))!;
  const answered = (first as ListRun).done.items.map((q) => q.no);
  const run = (await runJob({ ...start, open: await openPdfHere(pdf.slice()), old: first.job, answered, release: "all" }))!;
  const w = await show({ name: "wall job", ...readJobZip(jobZip(run, { name: "wall.pdf", bytes: pdf }), "wall job") });
  await w.until(() => w.states().includes("Released by you: 15"));
  await w.press("Next: Approval");
  await w.press("Next: Files");
  await w.type("Leftover pieces", "62x196 x 2");
  await w.press("Save Whole Job");
  await w.until(() => saved && w.el.querySelector('[aria-label="What to do now"]'));
  const spare = readJobZip(saved!.data, "x");
  expect(spare.job.leftovers).toBe("62x196 x 2");
  expect(Object.keys(unzipSync(spare.cutting!)).some((f) => f.includes("Prior leftover "))).toBe(true);
  expect(w.el.querySelector('[aria-label="What to do now"]')!.textContent).toContain("leftover piece");

  // Without the pieces there are full sheets again, which the shop then cuts.
  await w.type("Leftover pieces", "");
  saved = null;
  await w.press("Save Whole Job");
  await w.until(() => saved);
  const sheets = readJobZip(saved!.data, "x").job.last!.sheets!;
  await w.press("Next: Changes");
  saved = null;
  await w.press("All of these are cut");
  await w.press("Back");
  await w.press("Save Whole Job");
  await w.until(() => saved);
  const cut = readJobZip(saved!.data, "x").job;
  expect(cut.cutSheets).toEqual(sheets);
  expect(cut.last!.sheets).toEqual([]);
  await w.unmount();
});

test("every color at once gets cutting files, a folder for each", async () => {
  const w = await show();
  const input = w.el.querySelector<HTMLInputElement>('input[aria-label="PDF"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => pdf.slice().buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await w.until(() => w.el.querySelector<HTMLInputElement>('input[aria-label="All colors"]')?.disabled === false);
  await act(async () => w.el.querySelector<HTMLInputElement>('input[aria-label="All colors"]')!.click());
  await w.press("Next: Panels");
  await w.press("Next: Folds");
  await w.press("Next: Questions");
  await w.press("Next: Approval");
  await w.press("Next: Files");
  await w.until(() => w.el.querySelector('input[aria-label="Also the cutting files"]'));
  expect(w.el.querySelector<HTMLInputElement>('input[aria-label="Also the cutting files"]')!.checked).toBe(true);
  expect(w.el.querySelector('[aria-label="Leftover pieces"]')).toBeNull();
  await w.press("Save Whole Job");
  await w.until(() => saved && w.el.querySelector('[aria-label="What to do now"]'));
  expect(w.el.querySelector('[aria-label="What to do now"]')!.textContent).toContain("folder for each color");
  const back = readJobZip(saved!.data, saved!.name);
  expect(Object.keys(back.drawings!)).toHaveLength(2);
  const folders = new Set(Object.keys(unzipSync(back.cutting!)).filter((f) => f.endsWith(".dxf")).map((f) => f.split("/")[0]));
  expect(folders.size).toBe(2);
  await w.unmount();
});
