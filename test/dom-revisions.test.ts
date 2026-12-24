// Layout ▸ Revisions: start one, change its words and what shows.
import { afterAll, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { RevisionsDialog } = await import("../src/components/RevisionsDialog");
const { cloudSelection } = await import("../src/state/revisionCommands");
const { marksOf, revisionShow } = await import("../src/state/revisionMarks");
const { revisionRows } = await import("../src/state/revisions");
const S = () => useDocumentStore.getState();

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => root.render(createElement(RevisionsDialog, { onClose: () => {} })));
  const get = (label: string) => el.querySelector(`[aria-label="${label}"]`) as any;
  const type = (label: string, value: string) =>
    act(async () => {
      const node = get(label);
      const proto = node.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
      node.dispatchEvent(new Event(node.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      if (node.tagName !== "SELECT") node.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
  const press = (text: string) => act(async () => [...el.querySelectorAll("button")].find((x) => x.textContent === text)!.click());
  return { get, type, press, done: () => act(async () => root.unmount()) };
};

test("start a revision, cloud the selection, start the next one, show the first again", async () => {
  S().load(newDocument());
  S().commit({ label: "r", ops: [{ op: "add", index: 0, entity: { id: "r", layerId: S().doc.activeLayerId, kind: "rect", center: { x: 3000, y: 3000 }, width: 1000, height: 1000, rotation: 0, cornerRadius: 0 } }] });
  let m = await mount();
  await m.type("What changed", "Window wider");
  await m.press("Start Revision");
  await m.done();
  expect(useToolStore.getState().tool).toBe("revision");
  S().setSelection(["r"]);
  cloudSelection();
  expect(marksOf(S().doc)).toHaveLength(1);

  m = await mount();
  await m.type("Words of revision 1", "Window wider, 6'-0\"");
  await m.type("What changed", "Door moved");
  await m.press("Start Revision");
  expect(revisionRows(S().doc).map((r) => [r.no, r.text])).toEqual([["1", "Window wider, 6'-0\""], ["2", "Door moved"]]);
  expect(revisionShow(S().doc, "1")).toBe("triangle");
  await m.type("Show of revision 1", "cloud");
  expect(revisionShow(S().doc, "1")).toBe("cloud");
  await m.done();
  useToolStore.getState().setTool("select");
});
