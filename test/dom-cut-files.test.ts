// File ▸ Export Panel Cutting Files: what is saved, and what the user is told.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { unzipSync } = await import("fflate");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { exportCuttingFiles } = await import("../src/state/fileCommands");
const { subscribeNotices } = await import("../src/state/notices");
await import("../src/api/commands");
const { execute } = await import("../src/api/registry");
const { Session } = await import("../src/api/session");

let saved: { name: string; data: Uint8Array } | null = null;
beforeEach(() => {
  saved = null;
  localStorage.setItem("temaricad.askWhere", "1");
  (window as any).showSaveFilePicker = async (o: any) => ({
    name: o.suggestedName,
    createWritable: async () => ({ write: async (b: Blob) => void (saved = { name: o.suggestedName, data: new Uint8Array(await b.arrayBuffer()) }), close: async () => {} }),
  });
});
let last = "";
afterAll(subscribeNotices((n) => void (last = n?.message ?? "")));
const told = () => last;

test("saves the files of the only layout in the drawing", async () => {
  const s = new Session(newDocument());
  expect(execute(s, "draw.panels", { width: 3000, height: 2000, panelWidth: 1000, panelHeight: 2000, name: "North: wall" }).ok).toBe(true);
  useDocumentStore.getState().load(s.doc);
  await exportCuttingFiles();
  expect(saved!.name).toBe("North- wall cutting files.zip");
  expect(Object.keys(unzipSync(saved!.data)).filter((n) => n.endsWith(".dxf"))).toEqual(["1_back.dxf", "2_back.dxf", "3_back.dxf"]);
  expect(told()).toContain("3 cutting files saved, seen from the back.");
  expect(told()).toContain("not to cut yet");
});

test("without a layout nothing is saved, and it says how to make one", async () => {
  useDocumentStore.getState().load(newDocument());
  await exportCuttingFiles();
  expect(saved).toBeNull();
  expect(told()).toContain("There is no panel layout in this drawing");
});
