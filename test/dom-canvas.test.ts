// The canvas controller driven by real DOM events, with a recording 2D context.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom, type RecordedCtx } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { ViewportController } = await import("../src/canvas/controller");
const { useDocumentStore, newDocument } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { fillEntity, CLASSIC } = await import("../src/canvas/render");
const { booleanSelection } = await import("../src/state/arrange");

const S = () => useDocumentStore.getState();

const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
function mount() {
  const host = document.createElement("div");
  const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
  host.append(grid, stat, over);
  document.body.appendChild(host);
  for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
  over.setPointerCapture = () => {};
  over.releasePointerCapture = () => {};
  const c = new ViewportController(host, grid, stat, over);
  return { c, host, grid, stat, over };
}
const ptr = (type: string, x: number, y: number, extra: PointerEventInit = {}) =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true, ...extra });
const click = (el: HTMLElement, x: number, y: number) => {
  el.dispatchEvent(ptr("pointermove", x, y));
  el.dispatchEvent(ptr("pointerdown", x, y));
  el.dispatchEvent(ptr("pointerup", x, y));
};

let m: ReturnType<typeof mount> | null = null;
beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
  useToolStore.getState().setTool("select");
});
afterEach(() => {
  m?.c.dispose();
  m = null;
});

describe("ViewportController in a DOM", () => {
  test("two clicks with the Line tool add a line", () => {
    m = mount();
    useToolStore.getState().setTool("line");
    const before = S().doc.entities.length;
    click(m.over, 200, 200);
    click(m.over, 400, 300);
    const added = S().doc.entities.slice(before);
    expect(added.length).toBe(1);
    expect(added[0].kind).toBe("line");
  });

  test("frames draw to the canvases without throwing", () => {
    m = mount();
    useToolStore.getState().setTool("line");
    click(m.over, 100, 100);
    click(m.over, 300, 100);
    m.c.frame();
    const grid = m.grid.getContext("2d") as unknown as RecordedCtx;
    const stat = m.stat.getContext("2d") as unknown as RecordedCtx;
    expect(grid.calls.length).toBeGreaterThan(0);
    expect(stat.calls.some(([n]) => n === "stroke")).toBe(true);
  });

  test("the wheel zooms and the mouse stays over the same point", () => {
    m = mount();
    const wheel = (dy: number) => m!.over.dispatchEvent(new WheelEvent("wheel", { clientX: 400, clientY: 300, deltaY: dy, deltaMode: 1, bubbles: true, cancelable: true }));
    const z0 = m.c.currentView().zoom;
    wheel(-3);
    expect(m.c.currentView().zoom).toBeGreaterThan(z0);
    wheel(3);
    expect(m.c.currentView().zoom).toBeCloseTo(z0, 6);
  });

  test("a disposed controller no longer reacts (StrictMode mounts twice)", () => {
    const first = mount();
    first.c.dispose();
    m = mount();
    useToolStore.getState().setTool("line");
    const before = S().doc.entities.length;
    // Events on the first, disposed canvas do nothing at all.
    click(first.over, 200, 200);
    click(first.over, 400, 300);
    expect(S().doc.entities.length).toBe(before);
    // The live one still works, and draws exactly one line (not two from a leaked listener).
    click(m.over, 200, 200);
    click(m.over, 400, 300);
    expect(S().doc.entities.length).toBe(before + 1);
  });

  test("typing in a text field does not trigger tool shortcuts", () => {
    m = mount();
    const input = document.createElement("input");
    document.body.appendChild(input);
    const tool = useToolStore.getState().tool;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true, cancelable: true }));
    expect(useToolStore.getState().tool).toBe(tool);
    input.remove();
  });
});

describe("filled shapes with holes on the canvas", () => {
  test("outline and island go into one path filled with the even-odd rule", () => {
    const sq = (id: string, x: number, y: number, s: number) => ({
      id,
      layerId: "layer-1",
      kind: "polyline" as const,
      closed: true,
      points: [
        { x, y },
        { x: x + s, y },
        { x: x + s, y: y + s },
        { x, y: y + s },
      ],
    });
    S().commit({ label: "add", ops: [sq("a", 0, 0, 20), sq("b", 5, 5, 5)].map((entity, i) => ({ op: "add" as const, entity, index: i })) });
    S().setSelection(["a", "b"]);
    expect(booleanSelection("subtract")).toBe(true);
    const e = { ...S().doc.entities[0], style: { fill: "solid" } } as (typeof S extends () => infer R ? R : never)["doc"]["entities"][number];
    const ctx = document.createElement("canvas").getContext("2d") as unknown as RecordedCtx;
    fillEntity(ctx, e, {
      cam: { cx: 10, cy: 10, zoom: 10, width: 800, height: 600 },
      theme: CLASSIC,
      layers: new Map(S().doc.layers.map((l) => [l.id, l])),
      symbols: { symbols: new Map() },
    } as unknown as Parameters<typeof fillEntity>[2]);
    const names = ctx.calls.map(([n]) => n);
    // 8 corners in all: the outline's 4 and the hole's 4, in a single beginPath ... fill.
    expect(names.filter((n) => n === "beginPath").length).toBe(1);
    expect(names.filter((n) => n === "moveTo").length).toBe(2);
    expect(names.filter((n) => n === "lineTo").length).toBe(6);
    const fill = ctx.calls.find(([n]) => n === "fill")!;
    expect(fill[1]).toEqual(["evenodd"]);
  });
});
