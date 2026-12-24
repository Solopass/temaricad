// The Plot, Sheet and Title Block dialogs count as open modals, and Plot flushes a pending title edit before exporting.
import { pdfText } from "./pdf";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { modalOpen } = await import("../src/canvas/controller");
const { PlotDialog } = await import("../src/components/PlotDialog");
const { SheetDialog } = await import("../src/components/SheetDialog");
const { TitleBlockDialog } = await import("../src/components/TitleBlockDialog");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { titleBlockOf } = await import("../src/state/titleBlock");

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;

afterAll(async () => {
  await act(async () => root.unmount());
  uninstallDom();
});
beforeAll(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

const render = (el: unknown) => act(async () => root.render(el as never));
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("dialogs are modals", () => {
  for (const [name, label, C] of [
    ["PlotDialog", "Plot", PlotDialog],
    ["SheetDialog", "Rulers and Drawing Size", SheetDialog],
    ["TitleBlockDialog", "Title Block", TitleBlockDialog],
  ] as const) {
    test(name, async () => {
      expect(modalOpen()).toBe(false);
      await render(createElement(C, { onClose() {} }));
      expect(modalOpen()).toBe(true);
      expect(box.querySelector("[role=dialog]")?.getAttribute("aria-label")).toBe(label);
      expect(box.querySelector("[aria-modal=true]")).not.toBeNull();
      await render(null);
      expect(modalOpen()).toBe(false);
    });
  }
});

describe("PlotDialog title flush", () => {
  for (const [button, ext] of [
    ["Save SVG", "svg"],
    ["Save PDF", "pdf"],
  ] as const) {
    test(`${button} exports an unblurred title edit`, async () => {
      const doc = newDocument();
      doc.units = "mm";
      useDocumentStore.getState().load(doc);
      // Another test file may leave a fake Tauri bridge on the window; this one wants the browser save path.
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
      const saved: { name: string; text: string }[] = [];
      // The picker, so that the test can read what is written.
      localStorage.setItem("temaricad.askWhere", "1");
      (window as unknown as Record<string, unknown>).showSaveFilePicker = async (o: { suggestedName: string }) => ({
        name: o.suggestedName,
        createWritable: async () => ({
          write: async (b: Blob) => void saved.push({ name: o.suggestedName, text: pdfText(Array.from(new Uint8Array(await b.arrayBuffer()), (c) => String.fromCharCode(c)).join("")) }),
          close: async () => {},
        }),
      });
      let closed = 0;
      await render(createElement(PlotDialog, { onClose: () => void closed++ }));
      const input = [...box.querySelectorAll("input")].find((i) => i.placeholder === "Untitled") as HTMLInputElement;
      await type(input, "Flush Probe");
      // No blur: the click alone must carry the edit into the export.
      await act(async () => void ([...box.querySelectorAll("button")].find((b) => b.textContent === button) as HTMLElement).click());
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(closed).toBe(1);
      expect(titleBlockOf(useDocumentStore.getState().doc).title).toBe("Flush Probe");
      const out = saved.find((s) => s.name.endsWith(`.${ext}`));
      expect(out).toBeDefined();
      expect(out!.text).toContain("Flush Probe");
      await render(null);
    });
  }
});
