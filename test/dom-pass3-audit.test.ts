// Pass-3 audit: the App's temaricad:command listener toggles with functional updates, so two
// toggles in the same tick both land (open then closed again) instead of the second being lost.
import { afterAll, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { default: App } = await import("../src/App");

const fire = (id: string) => window.dispatchEvent(new CustomEvent("temaricad:command", { detail: id }));

describe("App command listener", () => {
  test("same-tick toggles of shortcuts and a palette each apply", async () => {
    localStorage.setItem("temaricad.shortcuts.open", "0");
    localStorage.setItem("temaricad.palettes.v1", JSON.stringify({ layers: false }));
    const box = document.createElement("div");
    document.body.appendChild(box);
    const root = createRoot(box);
    await act(async () => root.render(createElement(App)));
    // Two toggles in one tick: open then closed again. A stale closure would leave both open.
    await act(async () => {
      fire("window.shortcuts");
      fire("window.shortcuts");
      fire("window.layers");
      fire("window.layers");
    });
    expect(localStorage.getItem("temaricad.shortcuts.open")).toBe("0");
    expect(JSON.parse(localStorage.getItem("temaricad.palettes.v1")!).layers).toBe(false);
    await act(async () => {
      fire("window.shortcuts");
      fire("window.layers");
    });
    expect(localStorage.getItem("temaricad.shortcuts.open")).toBe("1");
    expect(JSON.parse(localStorage.getItem("temaricad.palettes.v1")!).layers).toBe(true);
    await act(async () => root.unmount());
  });
});
