// Pass-7 audit (DOM): toggling Chamfer "By angle" must not leave the other field's text or error mark.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { LengthField } = await import("../src/components/LengthField");
const { MethodsBar } = await import("../src/components/MethodsBar");

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  useDocumentStore.getState().load(doc);
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

const fieldFor = (label: string) =>
  [...box.querySelectorAll("label")].find((l) => l.querySelector("span")?.textContent === label)?.querySelector("input") as HTMLInputElement | undefined;

describe("Chamfer By angle field", () => {
  test("Distance 2 and Angle show their own formats when the numbers match", async () => {
    const T = useToolStore.getState();
    T.setTool("chamfer");
    T.setSetting("chamferAngle", 45);
    T.setSetting("chamferD2", 45);
    T.setSetting("chamferByAngle", false);
    await act(async () => root.render(createElement(MethodsBar)));
    expect(fieldFor("Distance 2")!.value).not.toContain("°");
    await act(async () => useToolStore.getState().setSetting("chamferByAngle", true));
    expect(fieldFor("Angle")!.value).toBe("45°");
    await act(async () => useToolStore.getState().setSetting("chamferByAngle", false));
    expect(fieldFor("Distance 2")!.value).not.toContain("°");
  });

  test("LengthField reformats when only kind changes", async () => {
    const props = { value: 45, onChange: () => {} };
    await act(async () => root.render(createElement(LengthField, { ...props, kind: "angle" })));
    const input = box.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("45°");
    await act(async () => root.render(createElement(LengthField, { ...props, kind: "length" })));
    expect((box.querySelector("input") as HTMLInputElement).value).not.toContain("°");
  });
});
