// DOM side of the audit round: pan button tracking, tool switch resets the press, duplicate layer names.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { ViewportController } = await import("../src/canvas/controller");
const { CommandLine } = await import("../src/components/CommandLine");
const { LayersPalette } = await import("../src/components/LayersPalette");
const { useDocumentStore, newDocument } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");
const S = () => useDocumentStore.getState();

const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
const ptr = (type: string, x: number, y: number, button = 0) => new PointerEvent(type, { clientX: x, clientY: y, button, pointerId: 1, bubbles: true, cancelable: true });

describe("ViewportController", () => {
  let c: InstanceType<typeof ViewportController> | null = null;
  let over: HTMLCanvasElement;
  beforeEach(() => {
    const doc = newDocument();
    doc.units = "mm";
    S().load(doc);
    useToolStore.getState().setTool("select");
    const host = document.createElement("div");
    const [grid, stat, o] = [0, 1, 2].map(() => document.createElement("canvas"));
    over = o;
    host.append(grid, stat, o);
    document.body.appendChild(host);
    for (const el of [host, o]) el.getBoundingClientRect = () => rect as DOMRect;
    o.setPointerCapture = () => {};
    o.releasePointerCapture = () => {};
    c = new ViewportController(host, grid, stat, o);
  });
  afterEach(() => c?.dispose());

  test("only the button that started a pan ends it", () => {
    over.dispatchEvent(ptr("pointerdown", 100, 100, 1));
    const priv = c as unknown as { panning: { button: number } | null };
    expect(priv.panning?.button).toBe(1);
    over.dispatchEvent(ptr("pointerup", 100, 100, 0));
    expect(priv.panning).not.toBeNull();
    over.dispatchEvent(ptr("pointerup", 100, 100, 1));
    expect(priv.panning).toBeNull();
  });

  test("switching tools forgets a press that was in progress", () => {
    const priv = c as unknown as { toolDown: boolean };
    over.dispatchEvent(ptr("pointerdown", 200, 200, 0));
    expect(priv.toolDown).toBe(true);
    useToolStore.getState().setTool("line");
    expect(priv.toolDown).toBe(false);
  });
});

describe("LayersPalette rename", () => {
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

  test("a unique name is applied", async () => {
    const d = newDocument();
    S().load(d);
    const id = S().doc.layers[0].id;
    await act(async () => root.render(createElement(LayersPalette, { onClose: () => {} })));
    const NAME = S().doc.layers[0].name;
    const name = box.querySelector('span[title^="Double-click"]') as HTMLElement;
    await act(async () => void name.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = [...box.querySelectorAll("input.mac-field")].find((i) => (i as HTMLInputElement).value === NAME) as HTMLInputElement;
    await act(async () => {
      input.value = "Doors";
      input.focus();
      input.blur();
    });
    expect(S().doc.layers.find((l) => l.id === id)!.name).toBe("Doors");
  });

  test("a name another layer already has is refused", async () => {
    const d = newDocument();
    d.layers = [d.layers[0], { ...d.layers[0], id: "l2", name: "Walls" }];
    S().load(d);
    const id = S().doc.layers[0].id;
    const original = S().doc.layers.find((l) => l.id === id)!.name;
    await act(async () => root.render(createElement(LayersPalette, { onClose: () => {} })));
    const name = [...box.querySelectorAll('span[title^="Double-click"]')].find((n) => n.textContent?.startsWith(original)) as HTMLElement;
    // React listens for dblclick at the root; a bubbling event is enough.
    await act(async () => void name.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    const input = [...box.querySelectorAll("input.mac-field")].find((i) => (i as HTMLInputElement).value === original) as HTMLInputElement;
    expect(input).toBeTruthy();
    await act(async () => {
      input.value = "Walls";
      input.focus();
      input.blur();
    });
    expect(S().doc.layers.find((l) => l.id === id)!.name).toBe(original);
  });
});

describe("CommandLine registry lines", () => {
  let root: ReturnType<typeof createRoot>;
  let box: HTMLElement;
  beforeEach(() => {
    S().load(newDocument());
    box = document.createElement("div");
    document.body.appendChild(box);
    root = createRoot(box);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    box.remove();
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
    return box.querySelector("span")!.textContent ?? "";
  };

  test("a string-typed argument keeps what was typed, even when it reads as a number", async () => {
    await submit("draw.line from=0,0 to=10,0 id=007");
    expect(S().doc.entities.some((e) => e.id === "007")).toBe(true);
  });

  test("an explicit dotted command that does not exist is an error, not a point", async () => {
    const msg = await submit("draw.nope x=1");
    expect(msg).toContain("Unknown command");
    expect(await submit("draw.line from")).toContain("Could not read");
  });
});
