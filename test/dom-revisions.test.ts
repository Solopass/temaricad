// Layout ▸ Revisions: start one, change its words and what shows.
import { afterAll, expect, test } from "bun:test";
import { snap } from "../src/kernel/snapEngine";
import type { PointerInfo, ToolContext } from "../src/tools/runtime";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, newId, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { RevisionsDialog } = await import("../src/components/RevisionsDialog");
const { cloudSelection } = await import("../src/state/revisionCommands");
const { marksOf, revisionShow } = await import("../src/state/revisionMarks");
const { revisionRows, startRevision } = await import("../src/state/revisions");
const { methodDef } = await import("../src/tools/defs");
const { DrawTool } = await import("../src/tools/runtime");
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
  // The tool was last used another way, and pressing its key would go on to the next.
  useToolStore.getState().setMethod("revision", "triangle");
  let m = await mount();
  await m.type("What changed", "Window wider");
  await m.press("Start Revision");
  await m.done();
  expect(useToolStore.getState().tool).toBe("revision");
  expect(useToolStore.getState().methods.revision).toBe("box");
  S().setSelection(["r"]);
  cloudSelection();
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

test("a double-click makes one mark, so one undo takes it away", () => {
  S().load(newDocument());
  S().commit({ label: "r", ops: [{ op: "add", index: 0, entity: { id: "r", layerId: S().doc.activeLayerId, kind: "rect", center: { x: 3000, y: 3000 }, width: 1000, height: 1000, rotation: 0, cornerRadius: 0 } }] });
  S().commit(startRevision(S().doc, { no: "1", date: "2026-01-01", text: "Window wider" }, newId));
  const ctx: ToolContext = { doc: () => S().doc, index: () => S().index, commit: (p) => S().commit(p), selection: () => S().selection, setSelection: (ids) => S().setSelection(ids), settings: () => useToolStore.getState().settings, tolerance: () => 10, newId: () => newId(), openText: () => {} };
  for (const [method, x] of [["object", 2500], ["triangle", 6000]] as const) {
    const t = new DrawTool(methodDef("revision", method), ctx);
    const click = (dx: number) => {
      const p = { x: x + dx, y: 3000 };
      const e = { p, raw: p, screen: p, shift: false, alt: false, ctrl: false } as PointerInfo;
      t.down(e);
      t.up(e);
    };
    click(0);
    click(1);
    expect(marksOf(S().doc)).toHaveLength(1);
    S().undo();
    expect(marksOf(S().doc)).toHaveLength(0);
  }
  // The second click snaps to the first triangle: to its middle, or, zoomed out, to what is nearest.
  for (const [modifiers, tolerance] of [[{ center: true }, 200], [{ endpoint: true }, 1000], [{ midpoint: true }, 1000]] as const) {
    const t = new DrawTool(methodDef("revision", "triangle"), ctx);
    const raw = { x: 6000, y: 3000 };
    t.down({ p: raw, raw, screen: raw } as PointerInfo);
    t.up({ p: raw, raw, screen: raw } as PointerInfo);
    const { point: p } = snap(raw, S().index, { tolerance, modifiers });
    expect(Math.hypot(p.x - raw.x, p.y - raw.y)).toBeGreaterThan(10);
    t.down({ p, raw, screen: raw } as PointerInfo);
    expect(marksOf(S().doc)).toHaveLength(1);
    S().undo();
  }
  // A mark somewhere else is another mark.
  const t = new DrawTool(methodDef("revision", "triangle"), ctx);
  for (const x of [6000, 7000]) t.down({ p: { x, y: 3000 }, raw: { x, y: 3000 }, screen: { x, y: 3000 } } as PointerInfo);
  expect(marksOf(S().doc)).toHaveLength(2);
});
