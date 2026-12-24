// Arrange ▸ Panel Layout: from a selected wall, then changed in place.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { installDom, uninstallDom } from "./dom/setup";

installDom();
afterAll(uninstallDom);

const { createRoot } = await import("react-dom/client");
const { act, createElement } = await import("react");
const { newDocument, useDocumentStore } = await import("../src/state/useDocumentStore");
const { PanelsDialog } = await import("../src/components/PanelsDialog");
const { selectedPanels } = await import("../src/state/panels");
const { addPatch } = await import("../src/state/ops");
const { entityBBox } = await import("../src/kernel/prims");
const S = () => useDocumentStore.getState();
const IN = 25.4;

beforeEach(() => S().load(newDocument()));

const mount = async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const found = selectedPanels(S().doc, S().selection);
  if (typeof found === "string") throw new Error(found);
  await act(async () => root.render(createElement(PanelsDialog, { found, onClose: () => {} })));
  const get = (label: string) => {
    const n = el.querySelector(`[aria-label="${label}"]`) as any;
    return n.tagName === "SPAN" ? n.querySelector("input") : n;
  };
  const press = (b: string) => act(async () => ([...el.querySelectorAll("button")].find((x) => x.textContent === b)!).click());
  const type = async (label: string, value: string) => {
    await act(async () => {
      const node = get(label);
      const proto = { SELECT: HTMLSelectElement, INPUT: HTMLInputElement }[node.tagName as "INPUT"].prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(node, value);
      node.dispatchEvent(new Event(node.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
    });
    await act(async () => void get(label).dispatchEvent(new Event("focusout", { bubbles: true })));
  };
  return { el, get, press, type, done: () => act(async () => root.unmount()) };
};
const made = () => (selectedPanels(S().doc, S().selection) as any)?.layout;
const rows = () => (S().doc.entities.find((e) => e.kind === "text" && e.table) as any)?.table.rows;

test("a selected wall with a window becomes a layout; a change redraws it and its table", async () => {
  const base = { layerId: S().doc.activeLayerId, rotation: 0, cornerRadius: 0, kind: "rect" as const };
  S().commit(addPatch(S().doc, "Rectangle", [
    { ...base, id: "w", center: { x: 100 * IN, y: 48 * IN }, width: 200 * IN, height: 96 * IN },
    { ...base, id: "o", center: { x: 80 * IN, y: 50 * IN }, width: 40 * IN, height: 40 * IN },
  ]));
  S().setSelection(["w", "o"]);
  let m = await mount();
  expect(m.el.textContent).toContain("a wall with 1 opening");
  await m.press("OK");
  await m.done();
  expect(made()).toMatchObject({ width: 5080, panelWidth: 1219.2, joint: 15.875, system: "composite", around: "joints", openings: [{ x: 1524, y: 762, width: 1016, height: 1016 }] });
  // 40 + 40 + 80 wide beside the window and 30 + 40 + 26 high: every panel is a rectangle.
  expect(rows()[0]).toContain("FLAT WIDTH");
  expect(rows()[0]).not.toContain("CUT-OUTS (W x H)");

  m = await mount();
  await m.type("Panel width", '60"');
  await m.type("Joint", "500'");
  expect(m.el.querySelector('[role="alert"]')!.textContent).toContain("joint");
  await m.type("Joint", '1"');
  await m.type("Around openings", "notch");
  await m.type("Across", "left");
  await m.type("Up", "bottom");
  await m.type("First columns", '10", 20"');
  await m.press("OK");
  await m.done();
  expect(made()).toMatchObject({ panelWidth: 60 * IN, joint: IN, columns: [10 * IN, 20 * IN] });
  // 10 + 20 + 60 + 60 with their joints leave 47: a joint and a panel of 46.
  expect(rows().at(-1)[1]).toBe("5");
  S().undo();
  S().undo();
  expect(S().doc.entities.map((e) => e.id)).toEqual(["w", "o"]);
});

test("the ends of the wall as corners, and its flat patterns from the menu", async () => {
  const { drawFlatPatterns } = await import("../src/state/flatCommands");
  let m = await mount();
  await m.type("Left end", "wraps");
  await m.type("Around the left corner", '8"');
  await m.type("Right end", "inside");
  await m.press("OK");
  await m.done();
  expect(made().corners).toEqual({ left: { kind: "wraps", size: 8 * IN }, right: { kind: "inside" } });
  drawFlatPatterns();
  const flats = () => S().doc.entities.filter((e) => e.kind === "polyline" && e.panelFlats);
  expect(flats()).toHaveLength(1);
  // They follow the layout; asking again adds none.
  drawFlatPatterns();
  expect(flats()).toHaveLength(1);
  m = await mount();
  await m.type("Left end", "end");
  await m.press("OK");
  await m.done();
  expect(made().corners).toEqual({ right: { kind: "inside" } });
  expect((flats()[0] as any).panelFlats.of.corners).toEqual({ right: { kind: "inside" } });
});

test("a typed value is never dropped without a word", async () => {
  const m = await mount();
  const ok = () => [...m.el.querySelectorAll("button")].find((x) => x.textContent === "OK") as HTMLButtonElement;
  const alert = () => m.el.querySelector('[role="alert"]')!.textContent;
  // A good value in one field leaves the complaint about another standing.
  await m.type("Gridlines", "1 at 2'");
  await m.type("Floors", "Level 1: 0");
  expect(alert()).toContain("Gridlines");
  expect(ok().disabled).toBe(true);
  await m.type("Gridlines", "1: 2'");
  expect(ok().disabled).toBe(false);
  // So does a size that can't be read: OK would go on with the one before it.
  await m.type("Panel width", "4x'");
  expect(alert()).toContain("Panel width");
  expect(ok().disabled).toBe(true);
  // Enter while the window isn't in front brings no blur; the next value still counts.
  await act(async () => void m.get("Panel height").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await m.type("Panel height", "6'");
  await m.type("Panel width", "3'");
  expect(ok().disabled).toBe(false);
  // Two changes before the window is drawn again both count.
  await m.press("Add");
  await m.type("Left end", "inside");
  await m.type("Right end", "inside");
  await m.type("Second fold", `3/4"`);
  await m.type("Folded edge", `1 1/4"`);
  await m.press("OK");
  await m.done();
  const mm = (v: any): any => JSON.parse(JSON.stringify(v), (_, x) => (typeof x === "number" ? +x.toFixed(6) : x));
  expect(mm(made())).toMatchObject({ panelWidth: 914.4, panelHeight: 1828.8, grids: [{ name: "1", x: 609.6 }], levels: [{ name: "Level 1", y: 0 }], corners: { left: { kind: "inside" }, right: { kind: "inside" } }, returns: [31.75, 19.05] });
});

test("a gable is typed as places and heights, and a soffit gets a joint at its edges", async () => {
  const d = await mount();
  await d.type("Top of wall", "0: 10', 20': 16', 40': 10'");
  expect(d.el.textContent).toContain("40'-0\" x 16'-0\", from its outline");
  await d.type("Top of wall", "nonsense");
  expect(d.el.querySelector('[role="alert"]')!.textContent).toContain("Top of wall");
  await d.type("Top of wall", "0: 10', 20': 15', 40': 10'");
  await d.press("OK");
  await d.done();
  expect(made().outline.map((q: any) => [q.x / 304.8, q.y / 304.8].map((v) => +v.toFixed(6)))).toEqual([[0, 0], [40, 0], [40, 10], [20, 15], [0, 10]]);
  const e = await mount();
  expect(e.get("Top of wall").value).toContain("20'-0\": 15'-0\"");
  await e.type("Top of wall", "");
  await e.type("Panels on", "soffit");
  expect(e.el.textContent).toContain("Soffit edge");
  expect(e.el.textContent).toContain("Lights and other openings");
  expect(e.el.textContent).not.toMatch(/Wall edge|Windows and doors|next wall/);
  await e.type("Degrees it leans", "3");
  await e.press("OK");
  await e.done();
  expect(made()).toMatchObject({ face: "soffit", tilt: 3, edge: made().joint });
  expect(made().outline).toBeUndefined();
});

test("a wall made longer in the window doesn't grow over its list", async () => {
  let m = await mount();
  await m.type("Wall width", "36'");
  await m.type("Wall height", "14'");
  await m.press("OK");
  await m.done();
  m = await mount();
  await m.type("Wall width", "60'");
  await m.press("OK");
  await m.done();
  const { doc, index } = S();
  const wall = doc.entities.find((e) => e.kind === "polyline" && e.panels)!;
  const list = doc.entities.filter((e) => e.groups?.at(-1) === doc.entities.find((x) => x.kind === "text" && x.table)!.groups!.at(-1));
  const [w, ...rest] = [wall, ...list].map((e) => entityBBox(e, index.ctx)!);
  expect(w.maxX - w.minX).toBeCloseTo(60 * 12 * IN, 3);
  expect(rest.filter((b) => b.minX < w.maxX && b.maxX > w.minX && b.minY < w.maxY && b.maxY > w.minY)).toEqual([]);
});
