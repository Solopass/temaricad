// What went wrong when a local model worked on real panel jobs in the night of 2026-12-27. Everything here is invented.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeCall } from "../bridge/route";
import { forgetCutSheets } from "../src/agent/cutTools";
import { forgetAgentFiles } from "../src/agent/fileTools";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { pdfOpener } from "../src/state/pdfFile";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
const dir = mkdtempSync(join(tmpdir(), "agent-run-"));
afterAll(() => {
  pdfOpener.open = open;
  rmSync(dir, { recursive: true, force: true });
});
const store = () => useDocumentStore.getState();
const host: AgentHost = { confirm: async () => true, zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array(), bbox: null }) };
const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
const call = async (name: string, args: object = {}) => JSON.parse((await routeCall({ call: async (n, a) => wire(await runAgentTool(n, wire(a), host)) }, dir, name, args)).text);
beforeEach(() => {
  store().load(newDocument());
  forgetAgentFiles();
  forgetCutSheets();
});
writeFileSync(join(dir, "wall.pdf"), pdfOf(cutSheet()));
/** The same wall with the mark of a window on one panel and small rings on the others, as a legend or a detail has them. */
const marks = cutSheet().text([24, 12], "W-1");
for (let k = 1; k < 12; k++) for (const dx of [3, 45]) for (const dy of [3, 21]) marks.dot([(k % 4) * 48.5 + dx, Math.floor(k / 4) * 24.5 + dy], 1.2);
writeFileSync(join(dir, "marks.pdf"), pdfOf(marks));

const inches = (list: number[][]) => list.map(([x, y]) => ({ x: `${x} in`, y: `${y} in` }));
const box = (x: number, y: number, w: number, h: number, more = {}) => ({ kind: "polyline", closed: true, points: inches([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]), ...more });
const line = (a: number[], b: number[], more = {}) => ({ kind: "polyline", closed: false, points: inches([a, b]), ...more });
const number = (text: string, x: number, y: number) => ({ kind: "text", text, position: { x: `${x} in`, y: `${y} in` }, size: "2 in", align: "center" });
const holes = (x: number, y: number, at: number[][]) => at.map(([a, b]) => ({ kind: "circle", center: { x: `${x + a} in`, y: `${y + b} in` }, r: "0.15 in" }));

describe("a sheet that tells its panels apart by color", () => {
  test("is not read by numbers: nothing stays on the drawing, and the colors are named", async () => {
    await expect(call("read_panels", { path: "wall.pdf" })).rejects.toThrow(/No panels were found.*tells its panels apart by color.*OAK; PANEL COLOR B/);
    await expect(call("read_panels", { path: "marks.pdf" })).rejects.toThrow(/Nothing was drawn\. \d+ outlines.*read_cut_list with "pages": \[1\].*PANEL COLOR A: OAK; PANEL COLOR B: SLATE GRAY/);
    expect(store().doc.entities).toHaveLength(0);
    expect(store().doc.underlay).toBeFalsy();
    await expect(call("read_panels", { path: "wall.pdf", only: ["OAK"] })).rejects.toThrow(/use read_cut_list/);
  }, 60_000);

  test("its panels are listed in short, and the list says that it doesn't know materials", async () => {
    await call("read_cut_list", { path: "wall.pdf", color: "oak" });
    await call("place_cut_list");
    const r = await call("list_entities", { kind: "polyline", limit: 5 });
    expect(r.hint).toContain("read_cut_list with that color");
    expect(r.entities[0]).toMatchObject({ lowerLeft: { x: expect.any(Number) }, width: expect.any(Number), height: expect.any(Number) });
    expect(r.entities[0].points).toBeUndefined();
    expect(r.entities[0].name).toBeUndefined();
    expect(JSON.stringify(await call("list_entities", { limit: 200 })).length).toBeLessThan(7_000);
  }, 60_000);

  test("sizes that grow by the same amount again and again are folded edges, and don't go in by hand", async () => {
    const { sizes } = await call("read_cut_list", { path: "wall.pdf", color: "oak" });
    expect(sizes[0]).toMatchObject({ panel: "P-1", width: '48"', height: '24"' });
    const grow = () => call("correct_cut_list", { action: "set_size", panel: "P-1", width: "52 in", height: "28 in" });
    for (let k = 0; k < 2; k++) {
      await grow();
      await call("undo");
    }
    await expect(grow()).rejects.toThrow(/third size in a row that is larger by the same amount.*set_cut_extras/);
  }, 60_000);
});

describe("numbers without a unit on real panels", () => {
  test("are refused in a drawing in inches, and text with its unit goes through", async () => {
    await call("add_shapes", { shapes: [box(0, 0, 60, 40), number("M-1", 30, 20), ...holes(0, 0, [[2, 2], [58, 2], [2, 38], [58, 38], [30, 38]]), box(70, 0, 60, 40), number("M-2", 100, 20)] });
    // A model that starts anew has not yet written a size in inches.
    store().load({ ...store().doc });
    const copy = (edges: object) => call("copy_holes", { from: ["M-1"], to: ["M-2"], edges });
    await expect(copy({ left: 2, right: 2, top: 2.5 })).rejects.toThrow(/Nothing was changed.*edges\.left 2.*"2 in"/);
    await expect(call("check_holes", { edge: 1.5 })).rejects.toThrow(/"1\.5 in"/);
    expect(store().doc.entities.filter((e) => e.kind === "circle")).toHaveLength(5);
    expect(await copy({ left: "2 in", right: "2 in", top: "2 1/2 in" })).toMatchObject({ created: expect.any(Number) });
  });
});

describe("a cutting file that would not give the part", () => {
  const folds = [line([2, 2], [58, 2]), line([2, 38], [58, 38]), line([2, 2], [2, 38]), line([58, 2], [58, 38])];
  test("with nothing on a layer that is cut through is no file, unless the piece is cut already", async () => {
    await call("set_layer", { name: "FOLD", work: "engrave" });
    await call("add_shapes", { shapes: [box(0, 0, 60, 40, { name: "outline" }), ...folds] });
    expect(await call("check_cutting", { meant: ["layer"] })).toMatchObject({ ready: false, problems: [{ type: "blank" }] });
    await expect(call("export_cutting", { path: "a.dxf" })).rejects.toThrow(/No file was made\. Nothing is cut through.*"FOLD" \(engrave\)/);
    expect((await call("check_cutting", { meant: ["blank"] })).problems).toEqual([]);
    await call("set_layer", { name: "CUT", work: "through", ids: ["outline"] });
    expect(await call("export_cutting", { path: "a.dxf" })).toMatchObject({ ready: true, parts: 1 });
  });

  test("with the fold lines on the edge itself has no folded sides", async () => {
    await call("set_layer", { name: "CUT", work: "through" });
    await call("add_shapes", { shapes: [{ kind: "polyline", closed: true, points: inches([[0, 0], [2, 0], [2, 2], [58, 2], [58, 0], [60, 0], [60, 40], [58, 40], [58, 38], [2, 38], [2, 40], [0, 40]]) }] });
    await call("set_layer", { name: "FOLD", work: "engrave" });
    await call("add_shapes", { shapes: folds });
    await expect(call("export_cutting", { path: "b.dxf", meant: ["slant", "layer"] })).rejects.toThrow(/2 engraved lines lie on the edge that is cut.*draw_folded_panel/);
  });

  test("with the outline on a layer for words is stopped, and so is a groove as deep as the sheet", async () => {
    await call("set_layer", { name: "TEXT" });
    await call("add_shapes", { shapes: [box(0, 0, 60, 40)] });
    await expect(call("export_cutting", { path: "c.dxf" })).rejects.toThrow(/on layer "TEXT".*set_layer/);
    await expect(call("set_layer", { name: "FOLD", work: "engrave", depth: "0.5 in" })).rejects.toThrow(/too deep for engrave/);
    await call("set_layer", { name: "FOLD", work: "engrave", depth: "0.1 in" });
    await call("add_shapes", { shapes: [line([0, 2], [60, 2])] });
    await call("set_layer", { name: "CUT", work: "through", ids: [store().doc.entities[0].id] });
    expect((await call("export_cutting", { path: "c.dxf" })).tellUser).toMatch(/FOLD 0\.1 in.*your guess/);
  });
});

test("the files of panels whose holes are still to come say so in their names", async () => {
  await call("add_shapes", { shapes: [
    box(0, 0, 60, 40), number("M-1", 30, 20), ...holes(0, 0, [[2, 2], [58, 2], [2, 38], [58, 38], [30, 38]]),
    box(70, 0, 60, 40), number("M-2", 100, 20),
    box(140, 0, 60, 40), number("M-3", 170, 20), ...holes(140, 0, [[58, 2]]),
  ] });
  const r = await call("export_panel_cuts", { path: "wall.zip" });
  const files = unzipSync(readFileSync(join(dir, "wall.zip")));
  expect(Object.keys(files).filter((n) => n.endsWith(".dxf")).sort()).toEqual(["M-1_face.dxf", "M-2_face_NO HOLES.dxf", "M-3_face_ONLY 1 HOLE.dxf"]);
  expect(r.check.join()).toMatch(/WITHOUT HOLES: M-2\..*ONLY 1 HOLE, where others have up to 5: M-3/);
  expect(strFromU8(files["READ ME FIRST.txt"])).toContain("Don't cut them before somebody has said that they need none");
});
