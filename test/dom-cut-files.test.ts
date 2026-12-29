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

test("numbered panels that are drawn get files too, and unlike ones their own number", async () => {
  const s = new Session(newDocument());
  const { READ_TAG } = await import("../src/state/panelHoles");
  for (const x of [0, 1100]) {
    execute(s, "draw.rect", { from: [x, 0], to: [x + 1000, 800] });
    execute(s, "draw.text", { text: "P-1", at: [x + 300, 300], height: 1.5 });
  }
  execute(s, "draw.circle", { center: [50, 50], r: 4 });
  execute(s, "draw.circle", { center: [1150, 90], r: 4 });
  const doc = { ...s.doc, entities: s.doc.entities.map((e) => ({ ...e, tags: [READ_TAG, "place 1:10,10", "from pdf 0123456789abcdef 100 wall.pdf", "color OAK"] })) };
  useDocumentStore.getState().load(doc);
  await exportCuttingFiles();
  expect(told()).toContain("1 panel got another number");
  expect(Object.keys(unzipSync(saved!.data)).filter((n) => n.endsWith(".dxf")).sort()).toEqual(["OAK - P-1A_face.dxf", "OAK - P-1_face.dxf"]);
  expect(told()).toContain("1 panel got another number");
  const texts = () => useDocumentStore.getState().doc.entities.flatMap((e) => (e.kind === "text" ? [e.text] : []));
  expect(texts()).toEqual(["P-1", "P-1A"]);
  useDocumentStore.getState().undo();
  expect(texts()).toEqual(["P-1", "P-1"]);
});

test("one number on panels of two colors gets no file, as nobody could tell which color it is for", async () => {
  const s = new Session(newDocument());
  const { READ_TAG } = await import("../src/state/panelHoles");
  const { drawnParts, partFiles } = await import("../src/state/panelParts");
  for (const [x, mark] of [[0, "P-1"], [1100, "P-1"], [2200, "P-2"]] as const) {
    execute(s, "draw.rect", { from: [x, 0], to: [x + 1000, 800] });
    execute(s, "draw.text", { text: mark, at: [x + 300, 300], height: 1.5 });
  }
  let k = 0;
  const doc = { ...s.doc, entities: s.doc.entities.map((e) => ({ ...e, tags: [READ_TAG, "place 1:10,10", "from pdf 0123456789abcdef 100 wall.pdf", `color ${e.kind !== "text" && k++ === 0 ? "SLATE" : "OAK"}`] })) };
  const r = partFiles(doc, drawnParts(doc));
  expect(r.files.map((f) => f.name)).toEqual(["OAK - P-2_face.dxf"]);
  expect(r.left).toMatchObject([{ panels: ["P-1"], why: expect.stringContaining("different types or colors") }]);
});
