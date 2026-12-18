// Pass-5 audit: the Selection tool's Filter dropdown offers Double Lines.
import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { MethodsBar } = await import("../src/components/MethodsBar");
const { useToolStore } = await import("../src/state/useToolStore");

describe("MethodsBar selection filter", () => {
  test("lists Double Lines right after Lines", async () => {
    useToolStore.getState().setTool("select");
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(createElement(MethodsBar)));
    const select = [...box.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === "line"))!;
    const values = [...select.options].map((o) => o.value);
    expect(values).toContain("doubleLine");
    expect(values.indexOf("doubleLine")).toBe(values.indexOf("line") + 1);
    expect(select.querySelector('option[value="doubleLine"]')!.textContent).toBe("Double Lines");
    await act(async () => root.unmount());
    box.remove();
  });
});
