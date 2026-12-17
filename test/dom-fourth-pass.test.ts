// Fourth-pass audit regressions that need a DOM: rulers, plot dialog, title block cancel.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom, recordingContext } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { PlotDialog, parseStoredPlot } = await import("../src/components/PlotDialog");
const { paint } = await import("../src/components/Rulers");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { titleBlockOf } = await import("../src/state/titleBlock");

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
beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  useDocumentStore.getState().load(doc);
  localStorage.clear();
});
const render = (el: unknown) => act(async () => root.render(el as never));
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const btn = (t: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === t) as HTMLButtonElement;

describe("Rulers paint", () => {
  const canvas = () => {
    const c = document.createElement("canvas");
    Object.defineProperty(c, "clientWidth", { value: 800 });
    Object.defineProperty(c, "clientHeight", { value: 22 });
    const ctx = recordingContext();
    c.getContext = (() => ctx) as never;
    return { c, ctx };
  };
  test("terminates at extreme offsets with a tiny step", () => {
    const { c, ctx } = canvas();
    paint(c, { cx: 1e15, cy: 0, zoom: 1e-12, width: 800, height: 600 }, "mm", 1e-6, "top");
    expect(ctx.calls.filter(([n]) => n === "moveTo").length).toBeLessThan(4100);
  });
  test("ignores invalid views", () => {
    const { c, ctx } = canvas();
    paint(c, { cx: NaN, cy: 0, zoom: 1, width: 800, height: 600 }, "mm", 25, "top");
    paint(c, { cx: 0, cy: 0, zoom: 0, width: 800, height: 600 }, "mm", 25, "top");
    expect(ctx.calls.length).toBe(0);
  });
});

describe("PlotDialog", () => {
  test("parseStoredPlot keeps only valid known fields", () => {
    expect(parseStoredPlot('{"margin":999,"landscape":"bad","paper":"nope","fit":true}')).toEqual({ fit: true });
    expect(parseStoredPlot("not json")).toEqual({});
    expect(parseStoredPlot("5")).toEqual({});
  });
  test("survives corrupted storage", async () => {
    localStorage.setItem("temaricad.plot.v1", '{"margin":999,"landscape":"bad"}');
    await render(createElement(PlotDialog, { onClose() {} }));
    expect(box.querySelector("[role=dialog]")).not.toBeNull();
    expect(box.querySelector("select")!.textContent).toContain("Letter");
    await render(null);
  });
  test("Save SVG is disabled when the plot needs too many sheets", async () => {
    // A huge model at 1:1 needs more sheets than the plotter allows.
    useDocumentStore.getState().commit({
      label: "add",
      ops: [{ op: "add", index: 0, entity: { id: "l", layerId: useDocumentStore.getState().doc.activeLayerId, kind: "line", a: { x: 0, y: 0 }, b: { x: 1e7, y: 1e7 } } as never }],
    });
    await render(createElement(PlotDialog, { onClose() {} }));
    expect(btn("Save PDF…").disabled).toBe(true);
    expect(btn("Save SVG…").disabled).toBe(true);
    await render(null);
  });
  test("Cancel discards an uncommitted title edit", async () => {
    await render(createElement(PlotDialog, { onClose() {} }));
    const input = [...box.querySelectorAll("input")].find((i) => i.placeholder === "Untitled") as HTMLInputElement;
    await type(input, "Should Not Stick");
    await act(async () => void btn("Cancel").click());
    await render(null);
    expect(titleBlockOf(useDocumentStore.getState().doc).title).not.toBe("Should Not Stick");
  });
});
