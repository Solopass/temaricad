// Typing on a sheet, with the mouse and the keys: where words land, what a click selects, and long lines that wrap.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ViewportController } = await import("../src/canvas/controller");
const { worldToScreen } = await import("../src/canvas/camera");
const { InlineTextOverlay } = await import("../src/components/InlineTextOverlay");
const { exportDxf, importDxf } = await import("../src/io/dxfCodec");
const { parseDocument, serializeDocument } = await import("../src/io/nativeJson");
const { shownText } = await import("../src/kernel/textMetrics");
const { copySelection, pasteSelection } = await import("../src/state/clipboard");
const { describeSelection } = await import("../src/state/inspect");
const { addLayout, useLayoutStore } = await import("../src/state/layouts");
const { selectedOnSheet, useSheetSelection } = await import("../src/state/sheetText");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { useToolStore } = await import("../src/state/useToolStore");

const S = () => useDocumentStore.getState();
const sheet = () => S().doc.layouts![0];
const notes = () => sheet().notes ?? [];
const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
let c: InstanceType<typeof ViewportController>;
let over: HTMLCanvasElement;
let typed: { initial: string; widthPx?: number; onCommit(t: string): void } | null = null;
const onEdit = (e: Event) => (typed = (e as CustomEvent).detail);

beforeEach(() => {
  S().load({ ...newDocument(), units: "mm" });
  useToolStore.getState().setTool("select");
  const host = document.createElement("div");
  const [grid, stat, top] = [0, 1, 2].map(() => document.createElement("canvas"));
  host.append(grid, stat, top);
  document.body.appendChild(host);
  for (const el of [host, top]) el.getBoundingClientRect = () => rect as DOMRect;
  top.setPointerCapture = () => {};
  over = top;
  c = new ViewportController(host, grid, stat, top);
  addLayout();
  useLayoutStore.getState().setActive(sheet().id);
  typed = null;
  window.addEventListener("temaricad:text-edit", onEdit);
});
afterEach(() => {
  c.dispose();
  window.removeEventListener("temaricad:text-edit", onEdit);
  useLayoutStore.getState().setActive(null);
  useToolStore.getState().setMethod("text", "place");
  useToolStore.getState().setTool("select");
});

const at = (x: number, y: number) => worldToScreen(c.cam, { x, y });
const send = (type: string, x: number, y: number, o = {}) => {
  const p = at(x, y);
  over.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: 0, pointerId: 1, bubbles: true, cancelable: true, ...o }));
};
const click = (x: number, y: number, o = {}) => (send("pointermove", x, y, o), send("pointerdown", x, y, o), send("pointerup", x, y, o));
const drag = (a: [number, number], b: [number, number]) => (send("pointermove", ...a), send("pointerdown", ...a), c.frame(), send("pointermove", ...b), c.frame(), send("pointerup", ...b));
const key = (k: string, o = {}) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
const type = (x: number, y: number, words: string) => {
  useToolStore.getState().setTool("text");
  click(x, y);
  typed!.onCommit(words);
  useToolStore.getState().setTool("select");
};

describe("typing on a sheet", () => {
  test("words go on the sheet, also over a window, and never into the drawing", () => {
    const vp = sheet().viewports[0];
    type(vp.x + 20, vp.y + 20, "ON THE WINDOW");
    type(5, 5, "IN THE CORNER");
    expect(S().doc.entities).toEqual([]);
    expect(notes().map((n) => n.text)).toEqual(["ON THE WINDOW", "IN THE CORNER"]);
    expect(notes()[0].position.x).toBeCloseTo(vp.x + 20, 0);
    S().undo();
    expect(notes().length).toBe(1);
  });

  test("a paragraph is as wide as the space drawn for it, and breaks by itself", () => {
    useToolStore.getState().setTool("text");
    useToolStore.getState().setMethod("text", "note");
    click(40, 150);
    click(100, 120);
    expect(typed!.widthPx).toBeGreaterThan(0);
    typed!.onCommit("1. ALL PANELS ARE TO BE MEASURED ON SITE BEFORE THEY ARE MADE");
    const [n] = notes();
    expect(n.wrap).toBeCloseTo(60, 3);
    expect(n.position.x).toBeCloseTo(40, 3);
    const lines = shownText(n).split("\n");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[1]).toMatch(/^\u00a0+\S/);
  });

  test("in a drawing it is still in the drawing", () => {
    useLayoutStore.getState().setActive(null);
    type(1000, 1000, "MODEL");
    expect(notes()).toEqual([]);
    expect(S().doc.entities).toMatchObject([{ kind: "text", text: "MODEL" }]);
  });

  test("a room tag is not for a sheet", () => {
    useToolStore.getState().setTool("text");
    useToolStore.getState().setMethod("text", "room");
    click(5, 5);
    expect(typed).toBeNull();
  });
});

describe("changing words on a sheet", () => {
  test("click, drag, arrow, delete and undo", () => {
    type(50, 100, "MOVE ME");
    const p = { ...notes()[0].position };
    click(p.x + 2, p.y + 1);
    expect(selectedOnSheet().length).toBe(1);
    // Taken near its start, the words are held by their start.
    drag([p.x + 2, p.y + 1], [p.x + 22, p.y + 11]);
    expect(notes()[0].position).toEqual({ x: expect.closeTo(p.x + 22, 6), y: expect.closeTo(p.y + 11, 6) });
    const moved = notes()[0].position;
    key("ArrowRight");
    expect(notes()[0].position.x).toBeCloseTo(moved.x + 1, 6);
    key("Delete");
    expect(sheet().notes).toBeUndefined();
    S().undo();
    expect(notes().length).toBe(1);
  });

  test("a double-click edits the words", () => {
    type(50, 100, "OLD");
    const p = notes()[0].position;
    const q = at(p.x + 1, p.y + 1);
    over.dispatchEvent(new MouseEvent("dblclick", { clientX: q.x, clientY: q.y, bubbles: true }));
    expect(typed!.initial).toBe("OLD");
    typed!.onCommit("NEW");
    expect(notes()[0].text).toBe("NEW");
  });

  test("things are selected on the sheet or in the drawing, not both", () => {
    type(50, 100, "HERE");
    const p = notes()[0].position;
    const line = { id: "l", layerId: S().doc.layers[0].id, kind: "line" as const, a: { x: 0, y: 0 }, b: { x: 5, y: 0 } };
    S().commit({ label: "add", ops: [{ op: "add", entity: line, index: 0 }] });
    S().setSelection(["l"]);
    click(p.x + 1, p.y + 1);
    expect(S().selection.size).toBe(0);
    expect(useSheetSelection.getState().ids.size).toBe(1);
    S().setSelection(["l"]);
    expect(useSheetSelection.getState().ids.size).toBe(0);
  });

  test("copy and paste, and Get Info", () => {
    type(50, 100, "TWICE");
    const p = notes()[0].position;
    click(p.x + 1, p.y + 1);
    expect(copySelection()).toBe(true);
    pasteSelection();
    expect(notes().map((n) => n.text)).toEqual(["TWICE", "TWICE"]);
    expect(S().doc.entities).toEqual([]);
    const info = describeSelection()!;
    expect(info.title).toBe("Text on the Sheet");
    const v = Object.fromEntries(info.fields.map((f) => [f.key, f.value as number]));
    info.apply(v as never);
    const same = notes()[1];
    describeSelection()!.apply({ ...v, w: 30, h: 5 } as never);
    expect(notes()[1]).toMatchObject({ position: same.position, wrap: 30, height: 5 });
  });

  test("the grip at the end of a line sets where lines break", () => {
    type(50, 100, "A LONG LINE OF WORDS THAT IS WIDER THAN IT SHOULD BE");
    const n = notes()[0];
    click(n.position.x + 1, n.position.y + 1);
    const { gripsOf } = require("../src/kernel/handles");
    const g = gripsOf(n, { scale: 1, units: "mm", standard: "ansi" }).find((h: { name: string }) => h.name === "wrap").p;
    drag([g.x, g.y], [n.position.x + 40, g.y]);
    expect(notes()[0].wrap).toBeCloseTo(40, 0);
    expect(shownText(notes()[0])).toContain("\n");
  });
});

test("words on our own sheet survive saving, and DXF out and in", () => {
  type(50, 100, "GENERAL NOTES");
  S().commit({ label: "wide", ops: [{ op: "docProps", before: { layouts: S().doc.layouts }, after: { layouts: [{ ...sheet(), notes: [{ ...notes()[0], wrap: 30, hang: true }] }] } }] });
  const [was] = notes();
  expect(parseDocument(serializeDocument(S().doc)).doc.layouts![0].notes).toEqual([was]);
  const [back] = importDxf(exportDxf(S().doc, {})).doc.layouts![0].notes!;
  expect({ text: back.text, align: back.align, hang: back.hang }).toEqual({ text: was.text, align: was.align, hang: true });
  expect(back.position.x).toBeCloseTo(was.position.x, 4);
  expect(back.position.y).toBeCloseTo(was.position.y, 4);
  expect(back.height).toBeCloseTo(was.height, 6);
  expect(back.wrap).toBeCloseTo(30, 4);
});

test("in a paragraph Enter is a new line, and Ctrl+Enter is done", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(InlineTextOverlay)));
  let got = "";
  await act(async () => void window.dispatchEvent(new CustomEvent("temaricad:text-edit", { detail: { x: 5, y: 50, initial: "one", fontSizePx: 12, widthPx: 200, onCommit: (t: string) => (got = t) } })));
  const area = host.querySelector("textarea")!;
  await act(async () => void area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  expect(got).toBe("");
  await act(async () => void area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true })));
  expect(got).toBe("one");
  await act(async () => root.unmount());
});
