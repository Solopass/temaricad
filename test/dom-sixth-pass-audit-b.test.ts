// DOM regressions for the sixth-pass audit: TitleFields across a drawing reload, and locked-only
// selections in the Arrange menu, the context menu and the Attributes palette.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { titleBlockOf } = await import("../src/state/titleBlock");
const { TitleFields } = await import("../src/components/TitleBlockDialog");
const { MenuBar } = await import("../src/components/MenuBar");
const { ContextMenu } = await import("../src/components/ContextMenu");
const { AttributesPalette } = await import("../src/components/AttributesPalette");

type Entity = ReturnType<typeof useDocumentStore.getState>["doc"]["entities"][number];
const S = () => useDocumentStore.getState();

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
beforeAll(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
afterAll(async () => {
  await act(async () => root.unmount());
  uninstallDom();
});
beforeEach(async () => {
  await act(async () => root.render(null));
  const d = newDocument();
  d.units = "mm";
  S().load(d);
});
const render = (el: unknown) => act(async () => root.render(el as never));
const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

function loadWith(...ents: Entity[]) {
  const d = newDocument();
  d.units = "mm";
  for (const e of ents) d.entities.push({ ...e, layerId: d.layers[0].id } as Entity);
  S().load(d);
}
const lockedLine = { id: "k", layerId: "", kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 }, locked: true, style: { color: "#ff0000" } } as unknown as Entity;

describe("6. TitleFields and a drawing reload", () => {
  test("unsaved edits from the old drawing are dropped, not written into the new one", async () => {
    await render(createElement(TitleFields));
    const title = () => box.querySelectorAll("input")[0] as HTMLInputElement;
    await typeInto(title(), "Old drawing title");
    // Load another drawing while the field still holds an uncommitted edit.
    await act(async () => loadWith());
    expect(title().value).toBe(titleBlockOf(S().doc).title);
    const steps = S().undoStack.length;
    await render(null);
    expect(S().undoStack.length).toBe(steps);
    expect(titleBlockOf(S().doc).title).not.toBe("Old drawing title");
  });

  test("a flush after a reload with no re-render writes nothing", async () => {
    const flushRef = { current: null as (() => void) | null };
    await render(createElement(TitleFields, { flushRef, flushOnUnmount: false }));
    await typeInto(box.querySelectorAll("input")[0] as HTMLInputElement, "Stale");
    // Reload without letting React re-render, then flush.
    const d = newDocument();
    d.units = "mm";
    await act(async () => {
      useDocumentStore.setState({ loadSeq: S().loadSeq + 1, doc: d });
      flushRef.current?.();
    });
    expect(titleBlockOf(S().doc).title).not.toBe("Stale");
  });
});

describe("7. locked-only selections", () => {
  test("Arrange items that edit are disabled; Unlock stays", async () => {
    loadWith(lockedLine, { ...lockedLine, id: "k2" } as Entity);
    S().setSelection(["k", "k2"]);
    await render(createElement(MenuBar, { palettes: {} as never, setPalette: () => {} }));
    const title = [...box.querySelectorAll("button")].find((x) => x.textContent === "Arrange") as HTMLElement;
    await act(async () => void title.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    const item = (label: string) => [...box.querySelectorAll(".mac-menu-item")].find((x) => x.textContent?.startsWith(label)) as HTMLElement | undefined;
    for (const label of ["Group", "Lock", "Union", "Intersect", "Duplicate", "Bring to Front", "Send to Back", "Make Symbol…"]) expect([label, item(label)?.getAttribute("aria-disabled")]).toEqual([label, "true"]);
    expect(item("Unlock")?.getAttribute("aria-disabled")).not.toBe("true");
  });

  test("the context menu offers only Unlock", async () => {
    loadWith(lockedLine);
    S().setSelection(["k"]);
    await render(createElement(ContextMenu));
    await act(async () => void window.dispatchEvent(new CustomEvent("temaricad:contextmenu", { detail: { x: 10, y: 10 } })));
    const labels = [...document.querySelectorAll("[data-context-menu] > div")].map((n) => n.textContent).filter(Boolean);
    expect(labels).toEqual(["Unlock"]);
  });

  test("the context menu adds Unlock beside edits for a mixed selection", async () => {
    loadWith(lockedLine, { ...lockedLine, id: "u", locked: false } as Entity);
    S().setSelection(["k", "u"]);
    await render(createElement(ContextMenu));
    await act(async () => void window.dispatchEvent(new CustomEvent("temaricad:contextmenu", { detail: { x: 10, y: 10 } })));
    const labels = [...document.querySelectorAll("[data-context-menu] > div")].map((n) => n.textContent).filter(Boolean);
    expect(labels).toContain("Lock");
    expect(labels).toContain("Unlock");
    // One editable object: no two-object items.
    expect(labels).not.toContain("Group");
  });

  test("the Attributes palette ignores a locked selection", async () => {
    loadWith(lockedLine);
    S().setSelection(["k"]);
    await render(createElement(AttributesPalette, { onClose: () => {} }));
    expect(box.textContent).not.toContain("Editing the selection");
  });
});
