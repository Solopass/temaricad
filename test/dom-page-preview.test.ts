// PagePreview: HiDPI backing store, and the Plot dialog's preview leaves out what plotting omits.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { PagePreview } = await import("../src/components/PagePreview");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { addLayout, useLayoutStore } = await import("../src/state/layouts");

type Calls = { calls: [string, unknown[]][] };
let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
beforeAll(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});
afterAll(async () => {
  await act(async () => root.unmount());
  (window as { devicePixelRatio: number }).devicePixelRatio = 1;
  uninstallDom();
});
beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  const hidden = { ...doc.layers[0], id: "noplot", name: "No Plot", plot: false };
  doc.layers.push(hidden);
  doc.entities = [
    { id: "g", layerId: doc.activeLayerId, kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    { id: "n", layerId: "noplot", kind: "line", a: { x: 0, y: 0 }, b: { x: 50, y: 50 } },
  ];
  useDocumentStore.getState().load(doc);
});

async function draw(plotOnly: boolean) {
  await act(async () => root.render(createElement(PagePreview, { height: 100, plotOnly })));
  const canvas = box.querySelector("canvas") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d") as unknown as Calls;
  const calls = ctx.calls.splice(0);
  await act(async () => root.render(null));
  return { canvas, calls };
}

describe("PagePreview", () => {
  test("backing store is scaled by devicePixelRatio", async () => {
    (window as { devicePixelRatio: number }).devicePixelRatio = 2;
    const { canvas, calls } = await draw(false);
    expect(canvas.height).toBe(200);
    expect(calls.some(([n, a]) => n === "setTransform" && a[0] === 2 && a[3] === 2)).toBe(true);
    (window as { devicePixelRatio: number }).devicePixelRatio = 1;
  });
  test("plotOnly leaves out guides and non-plotting layers", async () => {
    const all = (await draw(false)).calls.filter(([n]) => n === "stroke").length;
    const plotted = (await draw(true)).calls.filter(([n]) => n === "stroke").length;
    expect(plotted).toBeLessThan(all);
  });
  test("on a layout tab, the plot preview shows that sheet", async () => {
    const layout = addLayout();
    useLayoutStore.getState().setActive(layout.id);
    const sheet = (await draw(true)).calls;
    useLayoutStore.getState().setActive(null);
    // Each window is clipped to its place on the paper; the model page has none.
    expect(sheet.filter(([n]) => n === "clip").length).toBeGreaterThanOrEqual(layout.viewports.length);
    expect((await draw(true)).calls.filter(([n]) => n === "clip").length).toBe(0);
  });
});
