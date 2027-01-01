// The Panel Job window for a job with holes: step by step from the PDF to the ZIP, and on from the ZIP after an answer. Invented sheets only.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { HoleJobDialog } = await import("../src/components/HoleJobDialog");
const { pdfOpener } = await import("../src/state/pdfFile");
const { jobZip, readJobZip, runJob } = await import("../src/state/jobFile");
const { host, setHost } = await import("../src/api/host");
const { openPdfHere } = await import("./sheets");
import type { HolesRun } from "../src/state/jobFile";
const { wall } = await import("./holeSheets");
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
async function show(opened: Parameters<typeof HoleJobDialog>[0]["opened"]) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  let closed = false;
  await act(async () => root.render(createElement(HoleJobDialog, { onClose: () => void (closed = true), opened })));
  const until = async (what: () => unknown) => {
    for (let i = 0; i < 600 && !what(); i++) await act(async () => Bun.sleep(30));
    if (!what()) throw new Error(`Waited in vain. ${el.querySelector('[role="alert"]')?.textContent ?? ""}`);
  };
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text))!;
  const press = (text: string) => act(async () => button(text).click());
  const field = (label: string) => el.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const type = async (label: string, text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field(label)), "value")!.set!.call(field(label), text);
      field(label).dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void field(label).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  };
  const step = () => el.querySelector('nav [aria-current="step"]')!.textContent!;
  const go = (name: string) => act(async () => [...el.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent!.includes(`. ${name}`))!.click());
  const result = () => el.querySelector('[aria-label="Result"]')?.textContent ?? "";
  const make = async () => {
    await go("Holes");
    await press("Make Holes");
    await until(() => el.querySelector('[aria-label="Result"]') || el.querySelector('[role="alert"]'));
  };
  const save = async () => {
    saved = null;
    await go("Files");
    await until(() => button("Save Whole Job") && !button("Save Whole Job").disabled);
    await press("Save Whole Job");
    await until(() => saved && button("Saved"));
    return unzipSync(saved!.data);
  };
  return { el, until, button, press, field, type, step, go, result, make, save, closed: () => closed, close: () => act(async () => { root.unmount(); el.remove(); }) };
}

test("the panels without holes are chosen, and every file of the job comes in one ZIP that goes on", async () => {
  const w = await show(null);
  const input = w.field("PDF");
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => wall().slice().buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await w.until(() => w.el.textContent!.includes("Panels that get holes"));
  expect(w.step()).toContain("Panels");
  expect(w.el.textContent).toContain("Panels that get holes: 5 of 5");
  // The sheet says that K-14 gets none, and K-1 has its holes.
  await w.type("Panel numbers", "K-9 to K-14");
  await w.press("Only These");
  expect(w.el.querySelector('[role="alert"]')!.textContent).toContain("K-14");
  await w.type("Panel numbers", "K-9 to K-99");
  await w.press("Only These");
  expect(w.el.querySelector('[role="alert"]')!.textContent).toContain("There is no panel K-99");
  // One is taken out by clicking it on the page.
  await act(async () => void w.el.querySelector('[aria-label="K-13 gets holes"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(w.el.textContent).toContain("Panels that get holes: 4 of 5");
  await w.go("Holes");
  await w.type("All panels, bottom edge", "wide");
  expect(w.field("All panels, bottom edge").getAttribute("aria-invalid")).toBe("true");
  await w.type("All panels, bottom edge", "");
  // What can't be read stays on its step.
  await w.type("All panels, bottom edge", "wide");
  await w.press("Next: Questions");
  expect(w.step()).toContain("Holes");
  await w.type("All panels, bottom edge", "");
  await w.make();
  expect(w.result()).toContain("24 holes on 4 panels");
  expect(w.result()).toContain('2 1/2" + 19 1/2" + 3"');
  await w.press("Next: Questions");
  const questions = () => w.el.querySelector('[aria-label="Questions of this job"]')!.textContent!;
  expect(questions()).toContain("How thick are the panels?");
  expect(questions()).toContain("Fill It In: Holes");
  const files = await w.save();
  expect(Object.keys(files).sort()).toEqual(["Cutting files.zip", "Drawing.tcad", "Hole list.xlsx", "Questions to send.txt", "Read this first.txt", "job.json", "wall with holes.pdf", "wall.pdf"]);

  // The answers: 4" at the foot of K-9, and the thickness.
  await w.go("Holes");
  await w.type("Panel thickness", "3/8");
  await w.press("Other Distances");
  await w.type("Panels of row 2", "K-9");
  await w.type("Row 2, bottom edge", "4");
  await w.make();
  const again = await w.save();
  await w.go("Questions");
  await w.until(() => w.el.querySelector('[aria-label="Questions of this job"]'));
  expect(w.el.textContent).toContain("K-9: 3 holes moved.");
  expect(strFromU8(again["Questions to send.txt"])).not.toContain("How thick");
  expect(strFromU8(again["Read this first.txt"])).toContain("CHANGED SINCE THE LAST RUN");
  await w.close();

  // Opened again, everything stands in its field.
  const back = await show({ name: saved!.name, ...readJobZip(saved!.data, saved!.name) });
  // A saved job opens at its questions, and the holes are placed without a button.
  await back.until(() => back.el.querySelector('[aria-label="Questions of this job"]'));
  expect(back.step()).toContain("Questions");
  await back.go("Panels");
  expect(back.el.textContent).toContain("Panels that get holes: 4 of 5");
  await back.go("Holes");
  expect(back.field("Row 2, bottom edge").value).toBe('4"');
  expect(back.field("Panels of row 2").value).toBe("K-9");
  await back.go("Files");
  await back.until(() => back.button("Open as Drawing"));
  // Nothing was changed, so it is still the job in the ZIP.
  expect(back.button("Saved")?.disabled).toBe(true);
  await back.press("Open as Drawing");
  await back.until(back.closed);
  expect(useDocumentStore.getState().doc.entities.filter((e) => e.kind === "circle").length).toBeGreaterThan(24);
  await back.close();
}, 120_000);

test("a job of tcad opens with its words, and a hole width that nobody knows is asked for", async () => {
  const pdf = { name: "wall.pdf", bytes: wall("") };
  const run = (await runJob({ open: await openPdfHere(pdf.bytes.slice()), bytes: pdf.bytes, name: pdf.name, set: { holes: "all", leave: "K-13, K-12", edges: "sides=3; K-9: bottom=80mm", spacing: 20 } }))!;
  const w = await show({ name: "job.zip", ...readJobZip(jobZip(run, pdf), "job.zip") });
  await w.until(() => w.result() || w.el.querySelector('[aria-label="Questions of this job"]'));
  await w.go("Panels");
  expect(w.el.textContent).toContain("Panels that get holes: 3 of 5");
  await w.go("Holes");
  expect(w.field("All panels, left edge").value).toBe('3"');
  expect(w.field("Row 2, bottom edge").value).toBe('3.15"');
  expect(w.field("Most between two holes").value).toBe('20"');
  expect(w.field("Width of black holes").value).toBe("");
  await w.make();
  expect(w.el.textContent).toContain("No cutting files yet");
  await w.type("Width of black holes", "5/16");
  await w.type("Width of blue holes", "7/32");
  expect(w.el.querySelector('[aria-label="Result"]')).toBeNull();
  await w.make();
  expect(w.el.textContent).not.toContain("No cutting files yet");
  await w.close();
}, 120_000);

test("a new version of the PDF keeps the holes of the panels that are as before, and shows them at once", async () => {
  const pdf = { name: "wall.pdf", bytes: wall() };
  const run = (await runJob({ open: await openPdfHere(pdf.bytes.slice()), bytes: pdf.bytes, name: pdf.name, set: { holes: ["K-9 to K-12"], edges: "sides=3, top=3" } }))! as HolesRun;
  const w = await show({ name: "job.zip", ...readJobZip(jobZip(run, pdf), "job.zip") });
  await w.until(() => w.el.querySelector('[aria-label="Questions of this job"]'));
  await w.go("Changes");
  const text = Array.from(pdf.bytes, (c) => String.fromCharCode(c)).join("").replace("(K-12) Tj", "(K-21) Tj");
  const input = w.field("New version of the PDF");
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall rev 2.pdf", arrayBuffer: async () => Uint8Array.from(text, (c) => c.charCodeAt(0)).buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await w.until(() => w.el.querySelector('[aria-label="What changed"]') && w.el.querySelector('[aria-label="Questions of this job"]') || w.el.querySelector('[role="alert"]'));
  expect(w.el.querySelector('[role="alert"]')).toBeNull();
  expect(w.el.textContent).toContain("K-12 is K-21 now");
  const files = await w.save();
  expect(strFromU8(files["What changed.txt"])).toContain("wall.pdf is replaced by wall rev 2.pdf");
  const job = readJobZip(saved!.data, saved!.name).job;
  const holes = (m: string, j = job) => j.last!.holes!.panels.find((p) => p.mark === m)!.holes;
  for (const m of ["K-9", "K-10", "K-11"]) expect(holes(m)).toEqual(holes(m, run.job));
  expect(holes("K-21")).toEqual(holes("K-12", run.job));
  // The fields say the same as the job, so making them again moves nothing.
  await w.go("Holes");
  await w.type("Panel thickness", "3/8");
  await w.make();
  const again = await w.save();
  expect(Object.keys(again)).toContain("What changed.txt");
  expect(readJobZip(saved!.data, saved!.name).job.kept).toHaveLength(4);
  await w.close();
}, 120_000);

test("clearing a detected hole size persists as unknown across save and reload", async () => {
  const w = await show(null);
  const input = w.field("PDF");
  Object.defineProperty(input, "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => wall().slice().buffer }] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await w.until(() => w.el.textContent!.includes("Panels that get holes"));
  await w.go("Holes");
  expect(w.field("Width of black holes").value).not.toBe("");
  await w.type("Width of black holes", "");
  await w.make();
  expect(w.el.textContent).toContain("No cutting files yet");
  const files = await w.save();
  expect(JSON.parse(strFromU8(files["job.json"])).holeSize).toContain("black=unknown");
  await w.close();

  const back = await show({ name: saved!.name, ...readJobZip(saved!.data, saved!.name) });
  await back.until(() => back.el.querySelector('[aria-label="Questions of this job"]'));
  await back.go("Holes");
  expect(back.field("Width of black holes").value).toBe("");
  await back.close();
}, 120_000);

test("the set to send out for approval is made in the window, and goes into the saved job", async () => {
  const w = await show(null);
  Object.defineProperty(w.field("PDF"), "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => wall().slice().buffer }] });
  await act(async () => void w.field("PDF").dispatchEvent(new Event("change", { bubbles: true })));
  await w.until(() => w.el.textContent!.includes("Panels that get holes"));
  await w.go("Approval");
  await w.until(() => w.button("Make Approval Set") && !w.button("Make Approval Set").disabled);
  await w.press("Make Approval Set");
  await w.until(() => saved);
  expect(saved!.name).toContain("approval set.pdf");
  await w.until(() => w.el.querySelector('[aria-label="Message to send with the set"]'));
  expect(w.el.querySelector<HTMLTextAreaElement>('[aria-label="Message to send with the set"]')!.value).toContain("Nothing is drilled");
  const zip = await w.save();
  expect(Object.keys(zip)).toContain("Approval set.pdf");
  expect(strFromU8(zip["job.json"])).toContain('"needed": true');
});

test("ticking the box before making holes puts the approval set into the saved job", async () => {
  const w = await show(null);
  Object.defineProperty(w.field("PDF"), "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => wall().slice().buffer }] });
  await act(async () => void w.field("PDF").dispatchEvent(new Event("change", { bubbles: true })));
  await w.until(() => w.el.textContent!.includes("Panels that get holes"));
  await w.go("Approval");
  await w.until(() => w.el.textContent!.includes("Save an approval set with the job"));
  const box = [...w.el.querySelectorAll("label")].find((l) => l.textContent!.startsWith("Save an approval set"))!.querySelector("input")!;
  expect(box.checked).toBe(false);
  await act(async () => box.click());
  expect(box.checked).toBe(true);
  const zip = await w.save();
  expect(Object.keys(zip)).toContain("Approval set.pdf");
  await w.close();
}, 120_000);

test("a question can be ticked before the job was ever saved, and closing asks first", async () => {
  const asks: string[] = [];
  const w = await show(null);
  Object.defineProperty(w.field("PDF"), "files", { configurable: true, value: [{ name: "wall.pdf", arrayBuffer: async () => wall().slice().buffer }] });
  await act(async () => void w.field("PDF").dispatchEvent(new Event("change", { bubbles: true })));
  await w.until(() => w.el.textContent!.includes("Panels that get holes"));
  await w.go("Questions");
  await w.until(() => w.el.querySelector('[aria-label="Questions of this job"]'));
  const box = w.el.querySelector<HTMLInputElement>('[aria-label^="Answered:"], [aria-label^="Looked at:"]')!;
  const text = box.closest("li")!.querySelector("span")!.textContent!.replace(/^\d+\. /, "").replace(/ Holds .*$/, "");
  await act(async () => box.click());
  const files = await w.save();
  expect(JSON.parse(strFromU8(files["job.json"])).answered).toEqual([text]);
  await w.go("Holes");
  await w.type("Panel thickness", "3/8");
  const real = host();
  setHost({ ...real, confirm: async (m: string) => (asks.push(m), false) });
  await w.press("Close");
  expect(asks[0]).toContain("not saved");
  expect(w.closed()).toBe(false);
  setHost(real);
  await w.close();
}, 120_000);
