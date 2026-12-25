// Drawings the sweep starts from, each made with the tools themselves and built once per run.
import { newDocument } from "../../src/state/useDocumentStore";
import type { CadDocument } from "../../src/kernel/types";
import { call, report, start, store } from "./world";

async function must(tool: string, args: unknown) {
  const r = await call(tool, args);
  if (!r.ok) report(tool, args, `the sweep's own setup was refused: ${r.error}`, "it works", "low");
  return r.data;
}

const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAfbLI3wAAAABJRU5ErkJggg==";

const builders: Record<string, () => Promise<void>> = {
  "empty drawing": async () => {},
  "composite wall": async () => {
    await must("new_drawing", { type: "building", units: "architectural" });
    await must("draw_panels", { name: "north", width: "24 ft", height: "12 ft", panelWidth: "4 ft", panelHeight: "4 ft", title: "North elevation", openings: [{ x: "6 ft", y: "3 ft", width: "4 ft", height: "4 ft", name: "W1" }] });
  },
  "phenolic wall (mm)": async () => {
    await must("new_drawing", { type: "building", units: "mm" });
    await must("draw_panels", { name: "south", width: 6000, height: 3000, panelWidth: 1200, panelHeight: 1500, system: "phenolic" });
  },
  "wall with fastening layout and sections": async () => {
    start(await fixture("composite wall"));
    await must("draw_panel_fixings", { panels: "north", name: "fix" });
    await must("draw_panel_sections", { panels: "north", name: "sec" });
  },
  "plate with notes and a sheet": async () => {
    await must("add_shapes", { shapes: [{ kind: "rect", name: "plate", from: { x: 0, y: 0 }, to: { x: 200, y: 100 } }, { kind: "circle", name: "hole", center: { x: 50, y: 50 }, r: 10 }, { kind: "line", name: "edge", a: { x: 0, y: 130 }, b: { x: 200, y: 130 } }, { kind: "text", name: "note", text: "PLATE A - 6 mm steel", position: { x: 0, y: 150 }, size: 5 }] });
    await must("add_layout", { name: "S1" });
    await must("add_sheet_text", { layout: "S1", text: "GENERAL NOTES\n1. All steel.", at: { x: 15, y: 190 } });
    await must("add_revision", { text: "First issue" });
  },
  "drilled panels": async () => {
    await must("new_drawing", { type: "building", units: "mm" });
    await must("add_shapes", { shapes: [
      { kind: "rect", name: "one", from: { x: 0, y: 0 }, to: { x: 1500, y: 1400 } },
      { kind: "text", text: "M-1", position: { x: 300, y: 300 }, size: 100 },
      { kind: "rect", name: "two", from: { x: 1510, y: 0 }, to: { x: 3610, y: 2000 } },
      { kind: "text", text: "M-2", position: { x: 1800, y: 300 }, size: 100 },
      ...[50, 750, 1450].flatMap((x, i) => [60, 700, 1340].map((y, j) => ({ kind: "circle", center: { x, y }, r: i === 1 && j === 1 ? 2.5 : 5 }))),
    ] });
  },
  "rooms": async () => {
    await must("new_drawing", { type: "building", units: "architectural" });
    await must("add_rooms", { rooms: [{ name: "Living", x: 0, y: 0, width: "16 ft", height: "12 ft" }] });
  },
  "drawing over a picture": async () => {
    start(await fixture("plate with notes and a sheet"));
    const doc = store().doc;
    store().load({ ...doc, underlay: { at: { x: 0, y: 0 }, size: 400, w: 1, h: 1, fade: 0.5 }, underlayImage: PIXEL } as CadDocument);
  },
};

const made = new Map<string, CadDocument>();

export async function fixture(name: string): Promise<CadDocument> {
  let doc = made.get(name);
  if (!doc) {
    start(newDocument(), name);
    await builders[name]();
    doc = structuredClone(store().doc);
    made.set(name, doc);
  }
  return doc;
}

/** Start a fresh copy of a fixture. */
export async function on(name: string) {
  start(await fixture(name), name);
}
