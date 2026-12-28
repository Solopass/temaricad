// Arrange ▸ Folded Panel Drawing: the shop drawing of one panel from the window.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { FoldedPanelDialog } = await import("../src/components/FoldedPanelDialog");
const { flatPieces } = await import("../src/state/flatPiece");

const { execute } = await import("../src/api/commands");
const { storeSession } = await import("../src/state/storeSession");

beforeEach(() => useDocumentStore.getState().load(newDocument()));
async function show() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  let closed = false;
  await act(async () => root.render(createElement(FoldedPanelDialog, { onClose: () => void (closed = true) })));
  const field = (label: string) => el.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  const type = (label: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field(label)), "value")!.set!.call(field(label), text);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
  const enter = (label: string) => act(async () => void field(label).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === text)!;
  const press = (text: string) => act(async () => button(text).click());
  return { el, field, type, enter, button, press, status: () => el.querySelector('[role="status"]')!.textContent!, closed: () => closed, close: () => act(async () => { root.unmount(); el.remove(); }) };
}
const pieces = () => flatPieces(useDocumentStore.getState().doc, useDocumentStore.getState().index.ctx);

test("a panel is drawn from what is typed, and what nobody gave is named and not guessed", async () => {
  const w = await show();
  expect(w.status()).toBe("Type the width and the height of the visible face.");
  expect(w.button("Draw").disabled).toBe(true);
  await w.type("Panel number", "P-3");
  await w.type("Width", "93 1/2");
  await w.type("Height", "23 1/2");
  expect(w.status()).toContain("Not given:");
  await w.type("Every side", "2");
  // As the job giver said: 93 1/2 x 23 1/2 is cut 97 1/2 x 27 1/2.
  expect(w.status()).toContain('Flat piece: 97 1/2" x 27 1/2".');
  expect(w.status()).toContain("how many to cut");
  await w.type("How many to cut", "4");
  expect(w.status()).not.toContain("how many to cut");
  // A second fold, inward, adds to that. Without the first one it says so.
  await w.type("Second fold", "1/2");
  expect(w.status()).toContain('Flat piece: 98 1/2" x 28 1/2".');
  await w.type("Second fold left", "0");
  expect(w.status()).toContain('Flat piece: 98" x 28 1/2".');
  await w.type("Every side", "");
  expect(w.status()).toContain("folds a first time too");
  await w.type("Every side", "2");
  await w.type("Second fold", "");
  await w.type("Second fold left", "");
  expect(w.status()).toContain('Flat piece: 97 1/2" x 27 1/2".');
  await w.type("What one fold takes off", "0");
  expect(w.status()).not.toContain("Not given");

  await w.press("Add a Notch");
  expect(w.status()).toBe("Type both sizes of notch 1.");
  await w.type("Notch 1 width", "100");
  await w.type("Notch 1 height", "4");
  expect(w.status()).toContain("Notch 1");
  expect(w.status()).not.toContain("notches[");
  await w.type("Notch 1 width", "6");
  await w.press("Add a Hole");
  await w.type("from left", "10");
  await w.type("from bottom", "5");
  await w.type("width", "1/4");
  await w.type("Left", "wide");
  await w.enter("Left");
  await w.press("Draw");
  expect(w.el.querySelector('[role="alert"]')!.textContent).toContain('"wide" is not a length');
  expect(pieces()).toHaveLength(0);
  await w.type("Left", "");
  await w.press("Draw");
  expect(w.closed()).toBe(true);
  expect(pieces()).toHaveLength(1);
  await w.close();

  // The same number again is drawn anew, in the place of the old one.
  const two = await show();
  await two.type("Panel number", "P-3");
  await two.type("Width", "40");
  await two.type("Height", "20");
  await two.type("Every side", "0");
  expect(two.el.textContent).toContain("is replaced");
  await two.press("Draw Anew");
  expect(two.closed()).toBe(true);
  expect(pieces()).toHaveLength(1);
  await two.close();

  // Or taken from a panel on the drawing, with its number and its size.
  for (const [command, args] of [["draw.rect", { from: [9000, 0], to: [9000 + 40 * 25.4, 20 * 25.4] }], ["draw.text", { text: "M-1", at: [9400, 200], height: 1.5 }]] as const) expect(execute(storeSession, command, args).ok).toBe(true);
  const three = await show();
  await act(async () => three.field("A panel on the drawing").click());
  await three.type("Every side", "1");
  expect(three.status()).toContain('Flat piece: 42" x 22".');
  await three.press("Draw");
  expect(pieces().map((p) => p.mark).sort()).toEqual(["M-1", "P-3"]);
  await three.close();
});
