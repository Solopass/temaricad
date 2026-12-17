// DOM regressions for the eighth audit: edits made while the open picker is up, Arrange shortcuts on guides.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { setHost } = await import("../src/api/host");
const { openDrawing } = await import("../src/state/fileCommands");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { serializeDocument } = await import("../src/io/nativeJson");
const { MenuBar } = await import("../src/components/MenuBar");
const S = () => useDocumentStore.getState();
const W = window as unknown as Record<string, unknown>;

beforeAll(() => {
  delete W.__TAURI_INTERNALS__;
});
afterAll(uninstallDom);

describe("openDrawing", () => {
  const other = newDocument();
  other.entities.push({ id: "other", layerId: other.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });
  const edit = () => S().commit({ label: "x", ops: [{ op: "add", entity: { id: `e${Math.random()}`, layerId: S().doc.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 9 } }, index: S().doc.entities.length }] });
  const picker = (during?: () => void) => {
    W.showOpenFilePicker = async () => {
      during?.();
      return [{ name: "b.tcad", getFile: async () => new File([serializeDocument(other)], "b.tcad") }];
    };
  };
  afterAll(() => delete W.showOpenFilePicker);

  test("edits made while the picker is open are not discarded without asking", async () => {
    S().load(newDocument());
    let asked = 0;
    const restore = setHost({ confirm: async () => (asked++, false) });
    picker(edit);
    await openDrawing();
    restore();
    expect(asked).toBe(1);
    expect(S().doc.entities.some((e) => e.id === "other")).toBe(false);
    expect(S().isDirty()).toBe(true);
  });
  test("an untouched drawing opens with no extra prompt", async () => {
    S().load(newDocument());
    let asked = 0;
    const restore = setHost({ confirm: async () => (asked++, true) });
    picker();
    await openDrawing();
    restore();
    expect(asked).toBe(0);
    expect(S().doc.entities.some((e) => e.id === "other")).toBe(true);
  });
});

describe("Arrange shortcuts", () => {
  test("open their dialog for a guide-only selection, and still ignore an empty one", async () => {
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(createElement(MenuBar, { palettes: {} as never, setPalette: () => {} })));
    const d = newDocument();
    d.entities.push({ id: "g", layerId: d.layers[0].id, kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } } as never);
    await act(async () => S().load(d));
    const fire = () => act(async () => void window.dispatchEvent(new CustomEvent("temaricad:command", { detail: "arrange.rotate" })));
    await act(async () => S().setSelection([]));
    await fire();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await act(async () => S().setSelection(["g"]));
    await fire();
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    await act(async () => root.unmount());
    box.remove();
  });
});
