// A chosen file that the browser can't read (in iCloud and not downloaded yet, say): every window says so.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { CompareDialog } = await import("../src/components/CompareDialog");
const { CutListDialog } = await import("../src/components/CutListDialog");
const { FirstCheckDialog } = await import("../src/components/FirstCheckDialog");
const { HoleJobDialog } = await import("../src/components/HoleJobDialog");
const { PdfButton } = await import("../src/components/PdfButton");
const { PdfPanelsDialog } = await import("../src/components/PdfPanelsDialog");
const { PictureDialog } = await import("../src/components/PictureDialog");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");

const refused = Object.assign(new File(["x"], "Wall.pdf"), { arrayBuffer: () => Promise.reject(new DOMException("The I/O read operation failed.", "NotReadableError")) });

let told = "";
const windows: [string, () => unknown][] = [
  ["Compare", () => createElement(CompareDialog, { onClose() {} } as never)],
  ["Panel Job", () => createElement(CutListDialog, { onClose() {}, guided: true, opened: null } as never)],
  ["First Check", () => createElement(FirstCheckDialog, { onClose() {} } as never)],
  ["Hole Job", () => createElement(HoleJobDialog, { onClose() {} } as never)],
  ["Panels from a PDF", () => createElement(PdfPanelsDialog, { onClose() {} } as never)],
  ["Picture", () => createElement(PictureDialog, { onClose() {} } as never)],
  ["New version", () => createElement(PdfButton, { label: "New", name: "New", busy: false, onFile() {}, onProblem: (t: string) => void (told = t) })],
];

for (const [name, make] of windows)
  test(`${name} says that the file could not be read`, async () => {
    told = "";
    useDocumentStore.getState().load(newDocument());
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => root.render(make() as never));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [refused], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await Bun.sleep(20);
    });
    expect(told + document.body.textContent).toContain('"Wall.pdf" could not be read');
    await act(async () => root.unmount());
    el.remove();
  });
