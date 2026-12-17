// Third-pass audit regressions that need a DOM: canvas controller, symbol fills, palettes, context menu.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom, type RecordedCtx } from "./dom/setup";

installDom();

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { ViewportController } = await import("../src/canvas/controller");
const { worldToScreen } = await import("../src/canvas/camera");
const { drawEntities, CLASSIC } = await import("../src/canvas/render");
const { useDocumentStore, newDocument } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { addLayout, useLayoutStore } = await import("../src/state/layouts");
const { ContextMenu } = await import("../src/components/ContextMenu");
const { AttributesPalette } = await import("../src/components/AttributesPalette");
const { LayersPalette } = await import("../src/components/LayersPalette");
const { SymbolsPalette } = await import("../src/components/SymbolsPalette");
const { updateLayer } = await import("../src/state/layers");
const { useDialogStore, settle } = await import("../src/state/dialogs");

type Entity = ReturnType<typeof useDocumentStore.getState>["doc"]["entities"][number];
const S = () => useDocumentStore.getState();
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });

const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
function mount() {
  const host = document.createElement("div");
  const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
  host.append(grid, stat, over);
  document.body.appendChild(host);
  for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
  over.setPointerCapture = () => {};
  over.releasePointerCapture = () => {};
  return { c: new ViewportController(host, grid, stat, over), over };
}
const ptr = (type: string, x: number, y: number) => new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true });

let m: ReturnType<typeof mount> | null = null;
beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
  useLayoutStore.getState().setActive(null);
  useLayoutStore.getState().setSelected(null);
  useToolStore.getState().setTool("select");
});
afterEach(() => {
  m?.c.dispose();
  m = null;
});
afterAll(uninstallDom);

describe("paper-space viewport interactions", () => {
  function openLayout() {
    const layout = addLayout();
    useLayoutStore.getState().setActive(layout.id);
    m = mount();
    m.c.fitSheet();
    const v = m.c.currentView();
    const cam = { cx: v.cx, cy: v.cy, zoom: v.zoom, width: 800, height: 600 };
    const vp = S().doc.layouts![0].viewports[0];
    return { cam, vp };
  }

  test("a drawing tool near a viewport frame is not hijacked", () => {
    const { cam, vp } = openLayout();
    useToolStore.getState().setTool("line");
    const s = worldToScreen(cam, { x: vp.x, y: vp.y + vp.h / 2 }); // left edge midpoint
    m!.over.dispatchEvent(ptr("pointermove", s.x, s.y));
    m!.over.dispatchEvent(ptr("pointerdown", s.x, s.y));
    expect(useLayoutStore.getState().selectedVpId).toBeNull();
  });

  test("with the Select tool the frame is still selected", () => {
    const { cam, vp } = openLayout();
    const s = worldToScreen(cam, { x: vp.x, y: vp.y + vp.h / 2 });
    m!.over.dispatchEvent(ptr("pointermove", s.x, s.y));
    m!.over.dispatchEvent(ptr("pointerdown", s.x, s.y));
    expect(useLayoutStore.getState().selectedVpId).toBe(vp.id);
  });

  test("restoring a saved model view leaves the layout tab", () => {
    openLayout();
    m!.c.restoreView({ cx: 5, cy: 5, zoom: 2 });
    expect(useLayoutStore.getState().activeId).toBeNull();
    expect(m!.c.currentView()).toMatchObject({ cx: 5, cy: 5, zoom: 2 });
  });
});

describe("symbol fills", () => {
  test("a patterned hatch inside a symbol is drawn as a pattern, not flat gray", () => {
    const sq = { id: "c", layerId: "layer-1", kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }], style: { fill: "ansi31" } } as Entity;
    const inst = { id: "i", layerId: "layer-1", kind: "symbol", symbolId: "s", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity;
    const def = { id: "s", name: "S", origin: { x: 0, y: 0 }, entities: [sq] };
    const ctx = document.createElement("canvas").getContext("2d") as unknown as RecordedCtx;
    drawEntities(ctx, [inst], {
      cam: { cx: 10, cy: 10, zoom: 10, width: 800, height: 600 },
      theme: CLASSIC,
      layers: new Map(S().doc.layers.map((l) => [l.id, l])),
      symbols: { symbols: new Map([["s", def]]) },
    } as unknown as Parameters<typeof drawEntities>[2]);
    const fills = ctx.calls.filter(([n]) => n === "set:fillStyle").map(([, a]) => a[0]);
    expect(fills).not.toContain("#c8c8c8");
    expect(ctx.calls.some(([n]) => n === "stroke")).toBe(true);
  });
});

describe("components", () => {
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
  });
  const render = (el: Parameters<typeof root.render>[0]) => act(async () => root.render(el));
  const setValue = (el: HTMLInputElement, v: string) =>
    act(async () => {
      el.value = v;
    });

  test("ContextMenu offers Finish Symbol while editing a symbol in place", async () => {
    const inst = { id: "i", layerId: "layer-1", kind: "symbol", symbolId: "s", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity;
    const buf = { id: "b", layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 }, bufferOf: "s", bufferInst: "i" } as Entity;
    add(inst, buf);
    S().setSelection(["i"]);
    await render(createElement(ContextMenu));
    await act(async () => void window.dispatchEvent(new CustomEvent("temaricad:contextmenu", { detail: { x: 10, y: 10 } })));
    const labels = [...document.querySelectorAll("[data-context-menu] *")].map((n) => n.textContent);
    expect(labels).toContain("Finish Symbol");
    expect(labels).not.toContain("Edit Symbol in Place");
  });

  test("AttributesPalette shows a custom pattern size and an empty dash as solid", async () => {
    add({ id: "h", layerId: "layer-1", kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], style: { fill: "ansi31", fillScale: 1.5, dash: "" } } as Entity);
    S().setSelection(["h"]);
    await render(createElement(AttributesPalette, { onClose: () => {} }));
    const selects = [...box.querySelectorAll("select")] as HTMLSelectElement[];
    const size = selects.find((s) => [...s.options].some((o) => o.textContent?.includes("×")))!;
    expect(size.value).toBe("1.5");
    expect([...size.options].some((o) => o.value === "1.5")).toBe(true);
    const dash = selects.find((s) => [...s.options].some((o) => o.value === "solid"))!;
    expect(dash.value).toBe("solid");
  });

  test("LayersPalette rewrites a clamped lineweight into the field", async () => {
    const id = S().doc.layers[0].id;
    updateLayer(id, { lineWeight: 0.05 }, "Layer Lineweight");
    await render(createElement(LayersPalette, { onClose: () => {} }));
    const input = box.querySelector(`input[title^="Lineweight"]`) as HTMLInputElement;
    expect(input.value).toBe("0.05");
    await setValue(input, "0.01");
    await act(async () => void input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(S().doc.layers.find((l) => l.id === id)!.lineWeight).toBe(0.05);
    expect(input.value).toBe("0.05");
  });

  test("SymbolsPalette Make ignores a whitespace-only name", async () => {
    add({ id: "l", layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 } } as Entity);
    S().setSelection(["l"]);
    useDialogStore.setState({ queue: [] });
    await render(createElement(SymbolsPalette, { onClose: () => {} }));
    const make = [...box.querySelectorAll("button")].find((b) => b.textContent === "Make") as HTMLElement;
    await act(async () => void make.click());
    const q = useDialogStore.getState().queue[0];
    await act(async () => void settle(q.id, "   "));
    expect(S().doc.symbols.length).toBe(0);
  });
});
