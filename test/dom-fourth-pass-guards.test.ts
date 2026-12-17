// DOM regressions for the fourth-pass guard audit: zoomFit during an in-place symbol edit,
// literal "null" for non-nullable strings on the command line, and validated palette state.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { ViewportController } = await import("../src/canvas/controller");
const { CommandLine } = await import("../src/components/CommandLine");
const { loadOpen } = await import("../src/App");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useLayoutStore } = await import("../src/state/layouts");

type Entity = ReturnType<typeof useDocumentStore.getState>["doc"]["entities"][number];
const S = () => useDocumentStore.getState();

const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
function mount() {
  const host = document.createElement("div");
  const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
  host.append(grid, stat, over);
  document.body.appendChild(host);
  for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
  return new ViewportController(host, grid, stat, over);
}

describe("3. zoomFit during an in-place symbol edit", () => {
  let c: InstanceType<typeof ViewportController> | null = null;
  afterEach(() => {
    c?.dispose();
    c = null;
  });
  test("fits the edit buffer, not the hidden instance", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    doc.symbols.push({ id: "sym", name: "S", origin: { x: 0, y: 0 }, entities: [{ id: "c", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as Entity] });
    doc.entities.push(
      { id: "inst", layerId: L, kind: "symbol", symbolId: "sym", position: { x: 100000, y: 100000 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity,
      { id: "buf", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 10 }, bufferOf: "sym", bufferInst: "inst" } as Entity,
    );
    S().load(doc);
    useLayoutStore.getState().setActive(null);
    c = mount();
    c.zoomFit();
    const cam = (c as unknown as { cam: { cx: number; cy: number } }).cam;
    expect(cam.cx).toBeCloseTo(5, 3);
    expect(cam.cy).toBeCloseTo(5, 3);
  });
});

async function typeLine(line: string) {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => root.render(createElement(CommandLine)));
  const input = box.querySelector("input") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(input, line);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void box.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await act(async () => root.unmount());
  box.remove();
}

describe("4. CommandLine null for string arguments", () => {
  test('a non-nullable string keeps the text "null"; a nullable one still clears', async () => {
    S().load(newDocument());
    await typeLine("draw.text text=null at=0,0 id=t1");
    const t = S().doc.entities.find((e) => e.id === "t1") as { text?: string } | undefined;
    expect(t?.text).toBe("null");
    await typeLine("style ids=t1 color=#ff0000");
    expect((S().doc.entities.find((e) => e.id === "t1") as { style?: { color?: string } }).style?.color).toBe("#ff0000");
    await typeLine("style ids=t1 color=null");
    expect((S().doc.entities.find((e) => e.id === "t1") as { style?: { color?: string } }).style?.color).toBeUndefined();
  });
});

describe("7. loadOpen validates stored palette state", () => {
  const KEY = "temaricad.palettes.v1";
  afterEach(() => localStorage.removeItem(KEY));
  test("keeps known boolean keys and ignores the rest", () => {
    const def = loadOpen();
    localStorage.setItem(KEY, JSON.stringify({ layers: !def.layers, symbols: "yes", modifiers: 1, junk: true }));
    const got = loadOpen();
    expect(got).toEqual({ ...def, layers: !def.layers });
    expect("junk" in got).toBe(false);
  });
  test("non-object JSON falls back to the defaults", () => {
    const def = loadOpen();
    for (const v of ["[true]", "null", "42", '"x"', "{bad"]) {
      localStorage.setItem(KEY, v);
      expect(loadOpen()).toEqual(def);
    }
  });
});
