// DOM regressions for the ninth audit: startup recovery vs autosave and later edits; quoted command-line values.
import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { useAppLifecycle } = await import("../src/components/useAppLifecycle");
const { CommandLine } = await import("../src/components/CommandLine");
const { useDialogStore, settle } = await import("../src/state/dialogs");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { serializeDocument } = await import("../src/io/nativeJson");
const S = () => useDocumentStore.getState();
delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;

const KEY = "temaricad.recovery.v1";
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

describe("startup recovery", () => {
  test("autosave waits for the answer, and Restore asks before replacing edits made meanwhile", async () => {
    S().load(newDocument());
    const saved = newDocument();
    saved.entities.push({ id: "rec", layerId: saved.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });
    const original = JSON.stringify({ savedAt: new Date().toISOString(), fileName: "Lost.tcad", text: serializeDocument(saved) });
    localStorage.setItem(KEY, original);
    // Catch the autosave timer so it can be fired by hand.
    const ticks: (() => void)[] = [];
    const realSet = globalThis.setInterval;
    globalThis.setInterval = ((fn: () => void, ms: number) => (ms === 30_000 ? (ticks.push(fn), 0) : realSet(fn, ms))) as typeof setInterval;
    const box = document.createElement("div");
    const root = createRoot(box);
    const Probe = () => (useAppLifecycle(), null);
    try {
      await act(async () => root.render(createElement(Probe)));
      await tick();
      expect(useDialogStore.getState().queue.length).toBe(1);
      // An edit arrives while the question is up; the autosave tick must not overwrite the offered copy.
      await act(async () => S().commit({ label: "x", ops: [{ op: "add", entity: { id: "mine", layerId: S().doc.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 5 } }, index: 0 }] }));
      for (const t of ticks) t();
      await tick();
      expect(localStorage.getItem(KEY)).toBe(original);
      // Restore → a second question about the new edits; declining keeps them.
      await act(async () => settle(useDialogStore.getState().queue[0].id, true));
      await tick();
      const q = useDialogStore.getState().queue;
      expect(q.length).toBe(1);
      await act(async () => settle(q[0].id, false));
      await tick();
      expect(S().doc.entities.some((e) => e.id === "mine")).toBe(true);
      expect(S().doc.entities.some((e) => e.id === "rec")).toBe(false);
      // Once answered, autosave runs again.
      for (const t of ticks) t();
      await tick();
      expect(localStorage.getItem(KEY)).not.toBe(original);
    } finally {
      globalThis.setInterval = realSet;
      await act(async () => root.unmount());
      localStorage.removeItem(KEY);
    }
  });
});

describe("CommandLine raw values", () => {
  test("id=… inside an earlier quoted value does not replace the real id", async () => {
    S().load(newDocument());
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(createElement(CommandLine)));
    const input = box.querySelector("input") as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      set.call(input, 'draw.text text="see id=foo" at=0,0 id=42');
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await act(async () => root.unmount());
    box.remove();
    const t = S().doc.entities.find((e) => e.kind === "text");
    expect(t?.id).toBe("42");
  });
});
