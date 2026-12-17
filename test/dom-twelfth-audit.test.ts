// DOM regressions for the twelfth audit: stale command points and the zoom-window cursor in the
// controller, nested symbol fill colours, duplicate layout names, layer rename Escape, LengthField
// Enter/Escape, and Arrange items for locked-only selections.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom, type RecordedCtx } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { ViewportController } = await import("../src/canvas/controller");
const { drawEntities, CLASSIC } = await import("../src/canvas/render");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const { addLayout, useLayoutStore } = await import("../src/state/layouts");
const { useDialogStore, settle } = await import("../src/state/dialogs");
const { subscribeNotices } = await import("../src/state/notices");
const { LayoutTabs } = await import("../src/components/LayoutTabs");
const { LayersPalette } = await import("../src/components/LayersPalette");
const { LengthField } = await import("../src/components/LengthField");
const { MenuBar } = await import("../src/components/MenuBar");

type Entity = ReturnType<typeof useDocumentStore.getState>["doc"]["entities"][number];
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
  return { c: new ViewportController(host, grid, stat, over), over };
}
const ptr = (type: string, x: number, y: number) => new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true });

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
  useLayoutStore.getState().setActive(null);
  useToolStore.getState().setTool("select");
});

describe("7. ViewportController command points and zoom window", () => {
  let m: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    m?.c.dispose();
    m = null;
  });
  type Priv = { commandPoints: unknown[]; zoomWin: unknown };

  test("a committed change with no command in progress drops the old command points", () => {
    m = mount();
    const priv = m.c as unknown as Priv;
    priv.commandPoints = [{ x: 1, y: 1 }];
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "l", layerId: S().doc.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 } } as Entity, index: 0 }] });
    expect(priv.commandPoints).toEqual([]);
  });

  test("a release that leaves the tool idle drops them too", () => {
    m = mount();
    const priv = m.c as unknown as Priv;
    priv.commandPoints = [{ x: 1, y: 1 }];
    m.over.dispatchEvent(ptr("pointermove", 300, 300));
    m.over.dispatchEvent(ptr("pointerdown", 300, 300));
    m.over.dispatchEvent(ptr("pointerup", 300, 300));
    expect(priv.commandPoints).toEqual([]);
  });

  test("cancelling the tool, switching tools or loading a drawing leaves zoom-window mode and its cursor", () => {
    m = mount();
    const priv = m.c as unknown as Priv;
    m.c.startZoomWindow();
    expect(m.over.style.cursor).toBe("crosshair");
    m.c.cancelCurrentTool();
    expect(priv.zoomWin).toBeNull();
    expect(m.over.style.cursor).toBe("");

    m.c.startZoomWindow();
    useToolStore.getState().setTool("line");
    expect(priv.zoomWin).toBeNull();
    expect(m.over.style.cursor).toBe("");

    m.c.startZoomWindow();
    S().load(newDocument());
    expect(priv.zoomWin).toBeNull();
    expect(m.over.style.cursor).toBe("");
  });
});

describe("6. nested symbol fills", () => {
  test("a sub-symbol's own colour reaches its fills", () => {
    const sq = { id: "c", layerId: "", kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }], style: { fill: "solid" } } as Entity;
    const inner = { id: "inner", name: "Inner", origin: { x: 0, y: 0 }, entities: [sq] };
    const child = { id: "ci", layerId: "", kind: "symbol", symbolId: "inner", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, style: { color: "#ff0000" } } as Entity;
    const outer = { id: "outer", name: "Outer", origin: { x: 0, y: 0 }, entities: [child] };
    const inst = { id: "i", layerId: S().doc.layers[0].id, kind: "symbol", symbolId: "outer", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, style: { color: "#0000ff" } } as Entity;
    const ctx = document.createElement("canvas").getContext("2d") as unknown as RecordedCtx;
    drawEntities(ctx, [inst], {
      cam: { cx: 10, cy: 10, zoom: 10, width: 800, height: 600 },
      theme: CLASSIC,
      layers: new Map(S().doc.layers.map((l) => [l.id, l])),
      symbols: { symbols: new Map([["inner", inner], ["outer", outer]]) },
    } as unknown as Parameters<typeof drawEntities>[2]);
    const fills = ctx.calls.filter(([n]) => n === "set:fillStyle").map(([, a]) => String(a[0]).toLowerCase());
    expect(fills).toContain("#ff0000");
    expect(fills).not.toContain("#0000ff");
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

  test("8. renaming a layout tab to another layout's name is refused with a notice", async () => {
    const a = addLayout();
    const b = addLayout();
    const notices: string[] = [];
    const off = subscribeNotices((n) => n && notices.push(n.message));
    try {
      await act(async () => root.render(createElement(LayoutTabs)));
      const tab = [...box.querySelectorAll("button")].find((x) => x.textContent === b.name) as HTMLElement;
      useDialogStore.setState({ queue: [] });
      await act(async () => void tab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
      const q = useDialogStore.getState().queue[0];
      expect(q).toBeTruthy();
      await act(async () => void settle(q.id, a.name));
      await act(async () => {});
      expect(S().doc.layouts!.find((l) => l.id === b.id)!.name).toBe(b.name);
      expect(notices.some((m) => m.includes(`"${a.name}" already exists`))).toBe(true);
    } finally {
      off();
    }
  });

  test("9a. Escape in the layer rename field does not commit on the blur that follows", async () => {
    const id = S().doc.layers[0].id;
    const original = S().doc.layers[0].name;
    await act(async () => root.render(createElement(LayersPalette, { onClose: () => {} })));
    const span = box.querySelector('span[title^="Double-click"]') as HTMLElement;
    await act(async () => void span.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = [...box.querySelectorAll("input.mac-field")].find((i) => (i as HTMLInputElement).value === original) as HTMLInputElement;
    await act(async () => {
      input.focus();
      input.value = "Renamed";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      // Some browsers blur an input as it is removed; simulate that late blur.
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(S().doc.layers.find((l) => l.id === id)!.name).toBe(original);
  });

  test("9b. LengthField: Enter calls onChange once, Escape clears the error mark", async () => {
    const calls: number[] = [];
    await act(async () => root.render(createElement(LengthField, { value: 10, kind: "number", onChange: (v: number) => void calls.push(v) })));
    const input = box.querySelector("input") as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      input.focus();
      set.call(input, "12");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      // Enter commits, then blurs the field; that blur must not commit again.
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(calls).toEqual([12]);

    await act(async () => {
      input.focus();
      set.call(input, "abc");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(input.style.borderColor).not.toBe("");
    await act(async () => {
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(input.style.borderColor).toBe("");
  });

  test("9c. Arrange transforms are disabled when only locked objects are selected", async () => {
    const d = newDocument();
    d.entities.push({ id: "k", layerId: d.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 }, locked: true } as Entity);
    S().load(d);
    S().setSelection(["k"]);
    await act(async () => root.render(createElement(MenuBar, { palettes: {} as never, setPalette: () => {} })));
    const title = [...box.querySelectorAll("button")].find((x) => x.textContent === "Arrange") as HTMLElement;
    await act(async () => void title.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    const item = (label: string) => [...box.querySelectorAll(".mac-menu-item")].find((x) => x.textContent?.startsWith(label)) as HTMLElement | undefined;
    for (const label of ["Step and Repeat…", "Polar Array…", "Rotate…", "Scale…"]) expect(item(label)?.getAttribute("aria-disabled")).toBe("true");
    // Duplicate acts on editable objects only too (sixth-pass audit).
    expect(item("Duplicate")?.getAttribute("aria-disabled")).toBe("true");
  });
});
