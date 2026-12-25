// File ▸ Save onto Copy of PDF: which file is used, what is asked, and what is saved.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { setHost } = await import("../src/api/host");
const { buildPdf, pdfBytes } = await import("../src/io/pdfWriter");
const { subscribeNotices } = await import("../src/state/notices");
const { pdfSource } = await import("../src/state/ontoPdf");
const { rememberPdf, saveOntoPdf } = await import("../src/state/originalPdf");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
await import("../src/api/commands");
const { execute } = await import("../src/api/registry");
const { Session } = await import("../src/api/session");

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAfbLI3wAAAABJRU5ErkJggg==";
const file = (ops: string, height = 72) => pdfBytes(buildPdf([{ width: 72, height, ops: [ops] }]));
const sheet = file("10 10 20 20 re f");

let asked: string[] = [];
let answer = true;
let saved: { name: string; data: Uint8Array } | null = null;
let picked: { name: string; bytes: Uint8Array } | null = null;
let onto: Uint8Array | null = null;
let last = "";
afterAll(subscribeNotices((n) => void (last = n?.message ?? "")));
afterAll(setHost({ confirm: (m) => (asked.push(m), answer) }));
beforeEach(() => {
  [asked, answer, saved, picked, onto, last] = [[], true, null, null, null, ""];
  rememberPdf(null);
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; // an earlier test file may leave the desktop app switched on
  localStorage.setItem("temaricad.askWhere", "1");
  Object.assign(window, {
    showSaveFilePicker: async (o: { suggestedName: string }) => ({
      name: o.suggestedName,
      getFile: async () => new Blob([(onto ?? new Uint8Array()) as BlobPart]),
      createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, data: new Uint8Array(await b.arrayBuffer()) }), close: async () => {} }),
    }),
    showOpenFilePicker: async () => {
      if (!picked) throw Object.assign(new Error("no"), { name: "AbortError" });
      const { name, bytes } = picked;
      return [{ getFile: async () => ({ name, arrayBuffer: async () => bytes.slice().buffer }) }];
    },
  });
  const s = new Session(newDocument());
  execute(s, "draw.line", { from: [0, 0], to: [100, 100] });
  // As a page of 72 x 72 points comes in: 300 pixels a side.
  const underlay = { at: { x: 0, y: 0 }, size: (25.4 / 300) * 10, w: 300, h: 300, paper: 25.4 / 300, fade: 0.5, pdf: pdfSource(sheet, "sheet.pdf", null, 1) };
  useDocumentStore.getState().load({ ...s.doc, underlay, underlayImage: PNG });
});

test("the PDF chosen a moment ago is used without a question", async () => {
  rememberPdf(sheet);
  await saveOntoPdf();
  expect(asked).toEqual([]);
  expect(saved!.name).toBe("sheet with changes.pdf");
  expect(saved!.data.subarray(0, sheet.length)).toEqual(sheet);
  expect(last).toContain("The original stays as it is.");
});

test("otherwise it is asked for, once", async () => {
  picked = { name: "sheet.pdf", bytes: sheet };
  await saveOntoPdf();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain('"sheet.pdf" was not found');
  expect(saved).not.toBeNull();
  await saveOntoPdf();
  expect(asked).toHaveLength(1);
});

test("another version is only used when the person says so, and never one of another size", async () => {
  picked = { name: "sheet.pdf", bytes: file("0 0 5 5 re f") };
  await saveOntoPdf();
  expect(asked[1]).toContain("not the same file");
  expect(saved).not.toBeNull();
  saved = null;
  picked = { name: "tall.pdf", bytes: file("0 0 5 5 re f", 144) };
  await saveOntoPdf();
  expect(saved).toBeNull();
  expect(last).toContain("another size");
  answer = false;
  await saveOntoPdf();
  expect(saved).toBeNull();
});

test("the original can't be chosen as the place for the copy", async () => {
  rememberPdf(sheet);
  onto = sheet;
  await saveOntoPdf();
  expect(saved).toBeNull();
  expect(last).toContain("That is the original PDF");
});

test("without a PDF behind the drawing it says how to put one there", async () => {
  useDocumentStore.getState().load(newDocument());
  await saveOntoPdf();
  expect(last).toContain("Picture or PDF Behind Drawing");
});

test("the desktop app finds the file again by itself, and notices when it was changed or must not be replaced", async () => {
  const at = "D:\\Jobs\\sheet.pdf";
  const disk: Record<string, Uint8Array> = { [at]: sheet };
  let window_ = "";
  const W = window as unknown as Record<string, unknown>;
  const looked: unknown[] = [];
  W.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (cmd: string, args: any, options: any) => {
      if (cmd === "read_pdf") {
        looked.push(args);
        const hit = args.places.find((p: string) => p in disk);
        if (!hit) throw "not found";
        return disk[hit].slice().buffer;
      }
      if (cmd === "new_file") return `D:\\Jobs\\${args.name}`;
      if (cmd === "plugin:dialog|save") return window_;
      if (cmd === "plugin:fs|read_file") {
        if (!(args.path in disk)) throw new Error("no such file");
        return disk[args.path].slice().buffer;
      }
      if (cmd === "plugin:fs|write_file") disk[decodeURIComponent(options.headers.path)] = args;
      if (cmd === "plugin:fs|rename") {
        disk[args.newPath] = disk[args.oldPath];
        delete disk[args.oldPath];
      }
      return null;
    },
  };
  try {
    localStorage.clear();
    const { doc } = useDocumentStore.getState();
    useDocumentStore.getState().load({ ...doc, underlay: { ...doc.underlay!, pdf: { ...doc.underlay!.pdf!, path: at } } }, { name: "a.tcad", path: "D:\\Drawings\\a.tcad" });
    await saveOntoPdf();
    expect(looked).toEqual([{ drawing: "D:\\Drawings\\a.tcad", places: [at, "D:\\Drawings\\sheet.pdf"] }]);
    expect(asked).toEqual([]);
    expect(disk["D:\\Jobs\\sheet with changes.pdf"].length).toBeGreaterThan(sheet.length);
    expect(last).toContain('Saved as "sheet with changes.pdf" in D:\\Jobs.');
    // The file window, and the person points at the original.
    localStorage.setItem("temaricad.askWhere", "1");
    window_ = at;
    await saveOntoPdf();
    expect(last).toContain("That is the original PDF");
    expect(disk[at]).toEqual(sheet);
    disk[at] = file("0 0 5 5 re f");
    answer = false;
    await saveOntoPdf();
    expect(asked).toEqual([expect.stringContaining("was changed since")]);
  } finally {
    delete W.__TAURI_INTERNALS__;
  }
});
