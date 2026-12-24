// DOM regressions for the Pass-2 audit: Title Block fields commit one field at a time,
// startup recovery vs a clean drawing opened meanwhile, and Reset Palettes clamps.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { TitleFields } = await import("../src/components/TitleBlockDialog");
const { Palette } = await import("../src/components/Palette");
const { useAppLifecycle } = await import("../src/components/useAppLifecycle");
const { useDialogStore, settle } = await import("../src/state/dialogs");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { titleBlockOf } = await import("../src/state/titleBlock");
const { serializeDocument } = await import("../src/io/nativeJson");
const S = () => useDocumentStore.getState();
delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;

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
const render = (el: unknown) => act(async () => root.render(el as never));
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("TitleFields", () => {
  test("Enter in one field keeps another field's unsaved edit, and both commit", async () => {
    S().load(newDocument());
    await render(createElement(TitleFields));
    const [title, drawnBy] = [...box.querySelectorAll("input")] as HTMLInputElement[];
    await typeInto(title, "Ground floor");
    await typeInto(drawnBy, "JC");
    await act(async () => void drawnBy.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(titleBlockOf(S().doc).drawnBy).toBe("JC");
    expect(title.value).toBe("Ground floor");
    await act(async () => void title.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(titleBlockOf(S().doc).title).toBe("Ground floor");
    expect(titleBlockOf(S().doc).drawnBy).toBe("JC");
    await render(null);
  });

  test("committing a field keeps a value another writer stored meanwhile", async () => {
    S().load(newDocument());
    await render(createElement(TitleFields));
    const inputs = [...box.querySelectorAll("input")] as HTMLInputElement[];
    await typeInto(inputs[1], "Me");
    // A live update (e.g. tcad --live) lands outside React before the field is committed.
    const { setTitleBlock } = await import("../src/state/titleBlockChange");
    setTitleBlock({ ...titleBlockOf(S().doc), date: "2026-12-18" });
    await act(async () => void inputs[1].dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(titleBlockOf(S().doc).date).toBe("2026-12-18");
    expect(titleBlockOf(S().doc).drawnBy).toBe("Me");
    await render(null);
  });
});

describe("startup recovery", () => {
  const KEY = "temaricad.recovery.v1";
  test("a clean drawing opened while the question is up is not replaced without asking, and declining clears the old copy", async () => {
    S().load(newDocument());
    useDocumentStore.setState({ loadSeq: 0, version: 0 });
    // The dialog store is shared across test files run in one process: start without leftover questions.
    useDialogStore.setState({ queue: [] });
    const saved = newDocument();
    saved.entities.push({ id: "rec", layerId: saved.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });
    localStorage.setItem(KEY, JSON.stringify({ savedAt: new Date().toISOString(), fileName: "Lost.tcad", text: serializeDocument(saved) }));
    const Probe = () => (useAppLifecycle(), null);
    try {
      await render(createElement(Probe));
      await tick();
      expect(useDialogStore.getState().queue.length).toBe(1);
      // A saved drawing is opened (clean) while the question is up.
      const opened = newDocument();
      opened.entities.push({ id: "opened", layerId: opened.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 2, y: 0 } });
      await act(async () => S().load(opened, { name: "Opened.tcad" }));
      expect(S().isDirty()).toBe(false);
      await act(async () => settle(useDialogStore.getState().queue[0].id, true));
      await tick();
      const q = useDialogStore.getState().queue;
      expect(q.length).toBe(1);
      expect(q[0].message).toContain("Opened.tcad");
      await act(async () => settle(q[0].id, false));
      await tick();
      expect(S().doc.entities.some((e) => e.id === "opened")).toBe(true);
      expect(localStorage.getItem(KEY)).toBeNull();
    } finally {
      await render(null);
      localStorage.removeItem(KEY);
    }
  });
});

describe("Palette", () => {
  test("Reset Palettes clamps the default position into the container", async () => {
    localStorage.removeItem("temaricad.palette.p2");
    await render(createElement(Palette, { id: "p2", title: "P", initial: { x: 5000, y: 5000 }, children: null }));
    await act(async () => void window.dispatchEvent(new Event("temaricad:reset-palettes")));
    await tick();
    const el = box.firstElementChild as HTMLElement;
    const parent = box;
    expect(parseFloat(el.style.left)).toBeLessThanOrEqual(Math.max(0, parent.clientWidth - el.offsetWidth));
    expect(parseFloat(el.style.top)).toBeLessThanOrEqual(Math.max(20, parent.clientHeight - el.offsetHeight));
    await render(null);
  });
});
