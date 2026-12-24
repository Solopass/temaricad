// What stands beside a panel layout on a sheet of its own doesn't make the text of the wall too small.
import { beforeEach, expect, test } from "bun:test";
import { runAgentTool, type AgentHost } from "../src/agent/tools";
import { drawingWarnings } from "../src/agent/common";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const store = () => useDocumentStore.getState();
const host: AgentHost = { confirm: async () => true, zoomFit: () => {} };
const run = (name: string, args: unknown = {}) => runAgentTool(name, args, host) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const small = () => (drawingWarnings(false).warnings ?? []).filter((w) => /far too|Text too/.test(w));

beforeEach(() => store().load(newDocument()));

const WALL = { name: "p", width: "40'", height: "14'", panelWidth: "4'", panelHeight: "7'", title: "South", openings: [{ x: "6'", y: "3'", width: "5'", height: "4'", name: "W1" }] };

test("no warning about small text for a wall with details and flat patterns, or for walls side by side", async () => {
  await run("draw_panels", WALL);
  await run("draw_panel_details", { panels: "p" });
  await run("draw_panel_flats", { panels: "p" });
  for (let i = 1; i < 6; i++) await run("draw_panels", { ...WALL, name: `p${i}`, title: `Wall ${i}` });
  expect(small()).toEqual([]);
});

test("text that is too small for its wall is still found", async () => {
  await run("draw_panels", WALL);
  const layer = store().doc.activeLayerId;
  store().load({ ...store().doc, layers: store().doc.layers.map((l) => (l.id === layer ? { ...l, scale: 1 } : l)) });
  expect(small().join(" ")).toContain("far too small");
});
