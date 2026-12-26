// Window ▸ Notes for the AI: click a panel, type, read the AI's question, answer it, and take finished notes away.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, newId, useDocumentStore } = await import("../src/state/useDocumentStore");
const { NotesPalette } = await import("../src/components/NotesPalette");
const { useNotesView, stepNote } = await import("../src/state/aiNotes");
const { noteOnSelection } = await import("../src/state/noteCommands");
const { methodDef } = await import("../src/tools/defs");
const { DrawTool } = await import("../src/tools/runtime");
const { useToolStore } = await import("../src/state/useToolStore");
const S = () => useDocumentStore.getState();

const square = (id: string, x: number) => ({ op: "add" as const, index: 0, entity: { id, layerId: S().doc.activeLayerId, kind: "rect" as const, center: { x, y: 500 }, width: 1000, height: 1000, rotation: 0, cornerRadius: 0 } });
const click = (method: string, ...pts: [number, number][]) => {
  const t = new DrawTool(methodDef("note", method), { doc: () => S().doc, index: () => S().index, commit: (p: any) => S().commit(p), selection: () => S().selection, setSelection: () => {}, settings: () => useToolStore.getState().settings, tolerance: () => 5, newId } as any);
  for (const [x, y] of pts) {
    const e = { p: { x: 0, y: 0 }, raw: { x, y }, screen: { x, y }, shift: false, alt: false, ctrl: false };
    if (method === "area") e.p = { x, y };
    t.down(e);
    t.up(e);
  }
};

test("mark, write, answer, finish", async () => {
  S().load(newDocument());
  S().commit({ label: "r", ops: [square("a", 500), square("b", 5000)] });
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(NotesPalette, { onClose: () => {} })));
  const write = (label: string, value: string) =>
    act(async () => {
      const node = el.querySelector(`[aria-label="${label}"]`) as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(node, value);
      node.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (text: string) => act(async () => [...el.querySelectorAll("button")].find((x) => x.textContent!.includes(text))!.click());

  const depth = S().undoStack.length;
  // Inside the first square, far from its lines.
  await act(async () => click("object", [400, 450]));
  expect(useNotesView.getState().draft?.on).toEqual(["a"]);
  expect(S().undoStack).toHaveLength(depth);
  await write("What should happen here?", "make this 23 1/2 in high");
  await press("Add");
  expect(S().doc.aiNotes).toMatchObject([{ no: 1, state: "open", on: ["a"], said: [{ by: "person", text: "make this 23 1/2 in high" }] }]);

  // Nothing there: the point itself. And an area by two corners.
  await act(async () => click("object", [90000, 90000]));
  expect(useNotesView.getState().draft).toEqual({ box: { minX: 90000, minY: 90000, maxX: 90000, maxY: 90000 } });
  await act(async () => click("area", [900, 800], [100, 200]));
  expect(useNotesView.getState().draft).toEqual({ box: { minX: 100, minY: 200, maxX: 900, maxY: 800 } });
  S().setSelection(["b"]);
  await act(async () => noteOnSelection());
  expect(useNotesView.getState().draft?.on).toEqual(["b"]);
  await act(async () => useNotesView.setState({ draft: null }));

  await act(async () => S().commit(stepNote(S().doc, 1, { by: "ai", question: "Is that with the folded edge?" }).patch));
  expect(el.textContent).toContain("Question for you: Is that with");
  await press("make this 23 1/2");
  await write("Your answer", "without");
  await press("Send");
  expect(S().doc.aiNotes![0]).toMatchObject({ state: "open" });
  expect(S().doc.aiNotes![0].said).toHaveLength(3);

  // Done but not certain stays when the finished ones go.
  await act(async () => S().commit(stepNote(S().doc, 1, { by: "ai", did: "Done.", check: true }).patch));
  expect((([...el.querySelectorAll("button")].find((x) => x.textContent === "Remove Finished")) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => S().commit(stepNote(S().doc, 1, { by: "ai", did: "Checked." }).patch));
  await press("Remove Finished");
  expect(S().doc.aiNotes).toBeUndefined();
  await act(async () => root.unmount());
});
