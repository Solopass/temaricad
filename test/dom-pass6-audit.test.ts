// Pass-6 audit, DOM side: the in-app command line reads numeric ids/tags as strings (like the CLI)
// and shows the error on hover; custom hex colours show in the Layers palette dropdowns.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { CommandLine } = await import("../src/components/CommandLine");
const { LayersPalette } = await import("../src/components/LayersPalette");
const { useDocumentStore, newDocument } = await import("../src/state/useDocumentStore");
const { useLayoutStore } = await import("../src/state/layouts");
const S = () => useDocumentStore.getState();

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
beforeEach(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  useLayoutStore.setState({ activeId: null, selectedVpId: null });
});

describe("CommandLine string-or-list arguments", () => {
  beforeEach(() => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
  });
  const submit = async (text: string) => {
    await act(async () => root.render(createElement(CommandLine)));
    const input = box.querySelector("input") as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => void box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    return box.querySelector("span") as HTMLSpanElement;
  };

  test("numeric ids and tags are read as strings", async () => {
    await submit("draw.line from=0,0 to=10,0 id=123");
    expect((await submit("move ids=123 by=5,0")).textContent).not.toContain("must");
    const line = S().doc.entities.find((e) => e.id === "123");
    expect(line?.kind === "line" && line.a.x).toBe(5);
    await submit("tag.add ids=123 tags=42");
    expect(S().doc.entities.find((e) => e.id === "123")?.tags).toEqual(["42"]);
    await submit("tag.add ids=123 tags=wall");
    expect(S().doc.entities.find((e) => e.id === "123")?.tags).toContain("wall");
  });

  test("hovering a failed line shows the error, not the prompt", async () => {
    const span = await submit("draw.nope x=1");
    expect(span.textContent).toContain("Unknown command");
    expect(span.title).toBe(span.textContent!);
  });
});

describe("LayersPalette custom colours", () => {
  test("a layer's and a viewport override's custom hex colour are shown as selected", async () => {
    const d = newDocument();
    const id = d.layers[0].id;
    d.layers[0] = { ...d.layers[0], color: "#123456" };
    d.layouts = [{ id: "lo", name: "L", viewports: [{ id: "vp", x: 0, y: 0, w: 10, h: 10, cx: 0, cy: 0, scale: 1, layerOverrides: { [id]: { color: "#abcdef" } } }] }];
    S().load(d);
    useLayoutStore.setState({ activeId: "lo", selectedVpId: "vp" });
    await act(async () => root.render(createElement(LayersPalette, { onClose: () => {} })));
    const layer = box.querySelector('select[title="Colour"]') as HTMLSelectElement;
    expect(layer.value).toBe("#123456");
    expect(layer.selectedOptions[0]?.textContent).toBe("#123456");
    const vp = box.querySelector('select[title="Colour in this viewport only"]') as HTMLSelectElement;
    expect(vp.value).toBe("#abcdef");
    expect(vp.selectedOptions[0]?.textContent).toBe("#abcdef");
  });
});
