// Drawings opened with a double-click: what happens to the drawing that is already open.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";
installDom();
afterAll(uninstallDom);

const { openFromDesktop, watchOpenedFiles } = await import("../src/agent/openedFiles");
const { EMPTY_RUN, useAgentRun } = await import("../src/agent/agentRun");
const { settle, useDialogStore } = await import("../src/state/dialogs");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { serializeDocument } = await import("../src/io/nativeJson");

const W = window as any;
const store = () => useDocumentStore.getState();
const line = (id: string) => ({ op: "add" as const, entity: { id, kind: "line" as const, layerId: "layer-1", a: { x: 0, y: 0 }, b: { x: 9, y: 0 } } });
const draw = (id = "mine") => store().commit({ label: "Line", ops: [line(id)] } as never);
const question = async () => {
  for (let i = 0; i < 50 && !useDialogStore.getState().queue.length; i++) await Bun.sleep(1);
  return useDialogStore.getState().queue[0] as any;
};
let waiting: string[] = [];
let files: Record<string, string> = {};

beforeEach(() => {
  waiting = [];
  files = { "C:\\d\\plan.tcad": serializeDocument(newDocument()), "C:\\d\\bad.tcad": "not a drawing" };
  W.__TAURI_INTERNALS__ = {
    transformCallback: () => 1,
    invoke: async (cmd: string, args: any) => {
      if (cmd === "take_opened_files") return waiting.splice(0);
      if (cmd === "plugin:fs|read_file") {
        if (!(args.path in files)) throw new Error("no such file");
        return [...new TextEncoder().encode(files[args.path])];
      }
      if (cmd === "plugin:event|listen") return 1;
      return null;
    },
  };
  store().load(newDocument());
});
afterEach(() => {
  for (const q of useDialogStore.getState().queue) settle(q.id, false);
  useAgentRun.setState({ ...EMPTY_RUN });
  delete W.__TAURI_INTERNALS__;
});

test("with nothing unsaved the file opens and saves back to its own path", async () => {
  expect(await openFromDesktop("C:\\d\\plan.tcad")).toBe(true);
  expect([store().fileName, store().filePath, store().isDirty()]).toEqual(["plan.tcad", "C:\\d\\plan.tcad", false]);
});

test("unsaved work stays unless the user agrees, and Enter means Cancel", async () => {
  draw();
  const no = openFromDesktop("C:\\d\\plan.tcad");
  const q = await question();
  expect(q.careful).toBe(true);
  settle(q.id, false);
  expect(await no).toBe(false);
  expect(store().doc.entities.map((e) => e.id)).toEqual(["mine"]);
  const yes = openFromDesktop("C:\\d\\plan.tcad");
  settle((await question()).id, true);
  expect(await yes).toBe(true);
  expect(store().fileName).toBe("plan.tcad");
});

test("work added while the question is up is asked about again", async () => {
  draw();
  const p = openFromDesktop("C:\\d\\plan.tcad");
  const q = await question();
  draw("later");
  settle(q.id, true);
  const again = await question();
  expect(again.id).not.toBe(q.id);
  settle(again.id, false);
  expect(await p).toBe(false);
  expect(store().doc.entities).toHaveLength(2);
});

test("nothing is replaced while an agent is drawing", async () => {
  useAgentRun.setState({ phase: "working" });
  const before = store().doc;
  expect(await openFromDesktop("C:\\d\\plan.tcad")).toBe(false);
  expect(store().doc).toBe(before);
});

test("the open file with unsaved changes is not read again", async () => {
  await openFromDesktop("C:\\d\\plan.tcad");
  draw();
  expect(await openFromDesktop("c:/d/PLAN.tcad")).toBe(false);
  expect(store().doc.entities).toHaveLength(1);
  expect(useDialogStore.getState().queue).toHaveLength(0);
});

test("a broken or missing file leaves the drawing alone, without asking", async () => {
  draw();
  expect(await openFromDesktop("C:\\d\\bad.tcad")).toBe(false);
  expect(await openFromDesktop("C:\\d\\gone.tcad")).toBe(false);
  expect(store().doc.entities.map((e) => e.id)).toEqual(["mine"]);
  expect(useDialogStore.getState().queue).toHaveLength(0);
});

test("the file the app was started with is opened", async () => {
  waiting = ["C:\\d\\plan.tcad"];
  await watchOpenedFiles();
  for (let i = 0; i < 50 && store().fileName !== "plan.tcad"; i++) await Bun.sleep(1);
  expect(store().filePath).toBe("C:\\d\\plan.tcad");
});

test("File > New and Open leave the drawing alone while an agent draws in it", async () => {
  const { newDrawing, openDrawing } = await import("../src/state/fileCommands");
  const { host, setHost } = await import("../src/api/host");
  const { askConfirm } = await import("../src/state/dialogs");
  const confirm = host().confirm;
  setHost({ confirm: (m) => askConfirm(m) });
  store().load(newDocument());
  draw("theirs");
  const { loadSeq } = store();
  useAgentRun.setState({ ...EMPTY_RUN, phase: "working" });
  await newDrawing();
  await openDrawing();
  expect(useDialogStore.getState().queue).toEqual([]);
  expect(store().loadSeq).toBe(loadSeq);
  // Also when the agent was started while the question was open.
  useAgentRun.setState({ ...EMPTY_RUN });
  const asked = newDrawing();
  const q = await question();
  useAgentRun.setState({ ...EMPTY_RUN, phase: "working" });
  settle(q.id, true);
  await asked;
  expect(store().loadSeq).toBe(loadSeq);
  useAgentRun.setState({ ...EMPTY_RUN });
  setHost({ confirm });
});
