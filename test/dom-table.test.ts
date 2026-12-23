// Arrange ▸ Table: type or paste rows, change a table in place.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { TableDialog } = await import("../src/components/TableDialog");
const { selectedTable } = await import("../src/state/tables");
const S = () => useDocumentStore.getState();

beforeEach(() => S().load(newDocument()));

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const table = selectedTable(S().doc, S().selection);
  if (typeof table === "string") throw new Error(table);
  await act(async () => root.render(createElement(TableDialog, { table, onClose: () => {} })));
  const get = (label: string) => el.querySelector(`[aria-label="${label}"]`) as any;
  const press = (b: any) => act(async () => (typeof b === "string" ? [...el.querySelectorAll("button")].find((x) => x.textContent === b)! : b).click());
  const type = (label: string, value: string) =>
    act(async () => {
      const node = get(label);
      const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement, INPUT: HTMLInputElement }[node.tagName as "INPUT"].prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
      node.dispatchEvent(new Event(node.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    });
  return { get, press, type, done: () => act(async () => root.unmount()) };
};
const made = () => (selectedTable(S().doc, S().selection) as any)?.spec;

test("a sheet index is pasted from a spreadsheet, then changed, one undo step each", async () => {
  let m = await mount();
  await m.type("Start from", "2");
  await act(async () => {
    const e = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(e, { clipboardData: { getData: () => "A-1\tPLAN\r\nA-2\tELEVATIONS\r\nA-3\tDETAILS\r\n" } });
    m.get("Row 2, column 1").dispatchEvent(e);
  });
  await m.press("OK");
  await m.done();
  expect(made()).toMatchObject({ rows: [["SHEET", "TITLE"], ["A-1", "PLAN"], ["A-2", "ELEVATIONS"], ["A-3", "DETAILS"]], lines: "grid", header: true });

  m = await mount();
  await m.type("Row 2, column 2", "FLOOR PLAN");
  await m.press(m.get("Remove row 3"));
  await m.press(m.get("Add a row under row 3"));
  await m.type("Row 4, column 1", "A-4");
  await m.press("OK");
  await m.done();
  expect(made().rows).toEqual([["SHEET", "TITLE"], ["A-1", "FLOOR PLAN"], ["A-3", "DETAILS"], ["A-4", ""]]);
  S().undo();
  S().undo();
  expect(S().doc.entities).toEqual([]);
});
