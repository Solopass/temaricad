// Escape with an in-app dialog over a modal: only the dialog closes.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement, Fragment } = await import("react");
const { AppDialogs } = await import("../src/components/AppDialogs");
const { useEscape } = await import("../src/components/useEscape");
const { askConfirm, askDxfUnits, useDialogStore } = await import("../src/state/dialogs");

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
let parentClosed = 0;

function Parent() {
  useEscape(() => parentClosed++);
  return null;
}

afterAll(async () => {
  await act(async () => root.unmount());
  uninstallDom();
});
beforeAll(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
beforeEach(async () => {
  parentClosed = 0;
  useDialogStore.setState({ queue: [] });
  await act(async () => root.render(createElement(Fragment, null, createElement(Parent), createElement(AppDialogs))));
});

const escape = () => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));

describe("useEscape under an in-app dialog", () => {
  test("Escape cancels the confirm and leaves the modal underneath open", async () => {
    let answer: boolean | undefined;
    await act(async () => void askConfirm("Discard?").then((a) => (answer = a)));
    await escape();
    expect(answer).toBe(false);
    expect(useDialogStore.getState().queue.length).toBe(0);
    expect(parentClosed).toBe(0);
    await escape();
    expect(parentClosed).toBe(1);
  });

  test("the DXF units dialog (which uses useEscape itself) still cancels on Escape", async () => {
    let answer: unknown = "pending";
    await act(async () => void askDxfUnits("a.dxf").then((a) => (answer = a)));
    await escape();
    expect(answer).toBeNull();
    expect(parentClosed).toBe(0);
  });
});
