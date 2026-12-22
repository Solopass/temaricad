// The in-app dialogs, rendered for real: keyboard and button behaviour.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { AppDialogs } = await import("../src/components/AppDialogs");
const { askConfirm, askText, showMessage, useDialogStore } = await import("../src/state/dialogs");

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;

// Unmount before the DOM goes: the dialog store is shared with headless tests, and a mounted
// component would still try to re-render on their updates.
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
  useDialogStore.setState({ queue: [] });
  await act(async () => root.render(createElement(AppDialogs)));
});

const buttons = () => [...box.querySelectorAll("button")].map((b) => b.textContent);
const click = (label: string) => act(async () => void ([...box.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLElement).click());
const key = (key: string, target: EventTarget = window) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    // React tracks the value itself; set through the native setter so onChange fires.
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("AppDialogs", () => {
  test("renders nothing until something is asked", () => {
    expect(box.querySelector("[role=dialog]")).toBeNull();
  });

  test("a prompt starts with its initial text, and OK returns what was typed", async () => {
    let answer: string | null | undefined;
    await act(async () => void askText("Symbol name", "Symbol 1").then((v) => (answer = v)));
    const input = box.querySelector("input") as HTMLInputElement;
    expect(box.textContent).toContain("Symbol name");
    expect(input.value).toBe("Symbol 1");
    await type(input, "Door");
    await click("OK");
    expect(answer).toBe("Door");
    expect(box.querySelector("[role=dialog]")).toBeNull();
  });

  test("Enter in the field accepts, Escape cancels with null", async () => {
    let a: string | null | undefined;
    await act(async () => void askText("Name", "x").then((v) => (a = v)));
    await key("Enter", box.querySelector("input")!);
    expect(a).toBe("x");
    let b: string | null | undefined;
    await act(async () => void askText("Name", "y").then((v) => (b = v)));
    await key("Escape", box.querySelector("input")!);
    expect(b).toBeNull();
  });

  test("a confirm has Cancel and a labelled OK; Enter accepts and Escape declines", async () => {
    let yes: boolean | undefined;
    await act(async () => void askConfirm("Delete layer?", "Delete").then((v) => (yes = v)));
    expect(buttons()).toEqual(["Cancel", "Delete"]);
    await click("Delete");
    expect(yes).toBe(true);
    await act(async () => void askConfirm("Sure?").then((v) => (yes = v)));
    await key("Escape");
    expect(yes).toBe(false);
    await act(async () => void askConfirm("Sure?").then((v) => (yes = v)));
    await key("Enter");
    expect(yes).toBe(true);
  });

  test("a careful confirm: Enter means no, on the button or anywhere; only its own button says yes", async () => {
    for (const how of ["window", "button", "click"]) {
      let answer: Promise<boolean>;
      await act(async () => void (answer = askConfirm("Undo everything?", "Undo Run", { careful: true })));
      expect(document.activeElement?.textContent).toBe("Cancel");
      if (how === "click") await click("Undo Run");
      else if (how === "window") await key("Enter");
      else await click(document.activeElement!.textContent!);
      expect(await answer!).toBe(how === "click");
    }
  });

  test("a message has a single OK and keeps line breaks", async () => {
    let closed = false;
    await act(async () => void showMessage("Area: 4 m²\nPerimeter: 8 m").then(() => (closed = true)));
    expect(buttons()).toEqual(["OK"]);
    expect(box.querySelector("p")!.textContent).toBe("Area: 4 m²\nPerimeter: 8 m");
    await click("OK");
    expect(closed).toBe(true);
  });

  test("requests queue: the second dialog appears when the first is answered", async () => {
    const order: string[] = [];
    await act(async () => {
      void showMessage("first").then(() => order.push("first"));
      void askConfirm("second").then(() => order.push("second"));
    });
    expect(box.textContent).toContain("first");
    expect(box.textContent).not.toContain("second");
    await click("OK");
    expect(box.textContent).toContain("second");
    await click("OK");
    expect(order).toEqual(["first", "second"]);
  });

  test("clicking outside the box cancels it", async () => {
    let v: string | null | undefined;
    await act(async () => void askText("Name", "z").then((r) => (v = r)));
    const overlay = box.querySelector("[role=dialog]")!.parentElement!;
    await act(async () => void overlay.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(v).toBeNull();
  });
});
