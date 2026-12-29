// The agent's tools for cut lists and the first check of a PDF: what they answer, and what they refuse. Invented sheets only.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { unzipSync } from "fflate";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeCall } from "../bridge/route";
import { forgetCutSheets } from "../src/agent/cutTools";
import { forgetAgentFiles } from "../src/agent/fileTools";
import { writingRulesFor } from "../src/agent/instructions";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { pdfOpener } from "../src/state/pdfFile";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { OAK, cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
const dir = mkdtempSync(join(tmpdir(), "agent-cuts-"));
afterAll(() => {
  pdfOpener.open = open;
  rmSync(dir, { recursive: true, force: true });
});
const store = () => useDocumentStore.getState();
const host: AgentHost = { confirm: async () => true, zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array(), bbox: null }) };
const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
const call = async (name: string, args: object) => JSON.parse((await routeCall({ call: async (n, a) => wire(await runAgentTool(n, wire(a), host)) }, dir, name, args)).text);
beforeEach(() => {
  store().load(newDocument());
  forgetAgentFiles();
  forgetCutSheets();
});
// The one apart from the wall is far from the others, so it is an area of its own; 40" of it are written nowhere.
writeFileSync(join(dir, "wall.pdf"), pdfOf(cutSheet().board(600, 0, 40, 24, OAK)));

test("a list says first what is not certain, and what nobody gave", async () => {
  expect(await call("read_cut_list", { path: "wall.pdf" })).toMatchObject({ colors: ["PANEL COLOR A: OAK", "PANEL COLOR B: SLATE GRAY"] });
  const r = await call("read_cut_list", { path: "wall.pdf", color: "oak" });
  expect(Object.keys(r)[0]).toBe("status");
  expect(r).toMatchObject({ file: "wall.pdf", panels: 16, folds: "not given", waste: "not given" });
  expect(r.sizes[0]).toEqual({ panel: "P-1", count: 11, width: '48"', height: '24"' });
  const doubtful = r.sizes.reduce((s: number, q: { doubtful?: number }) => s + (q.doubtful ?? 0), 0);
  expect(doubtful).toBeGreaterThan(0);
  expect(r.status).toStartWith(`NOT CERTAIN: ${doubtful} of 16 panels`);
  expect(r.doubts.reduce((t: number, d: { count: number }) => t + d.count, 0)).toBe(doubtful);
  expect(r.doubts[0]).toMatchObject({ panels: expect.stringContaining("P-"), why: expect.any(String), ids: [expect.stringMatching(/^1:\d+,\d+$/)] });
  expect(r.tellUser).toContain("folded edges were not given");
  expect(r.tellUser).toContain("Don't call the list certain");
  // Panels with a corner cut out or slanted ends are no rectangles of that size.
  const shaped = r.sizes.reduce((t: number, q: { shape?: string; count: number }) => t + (q.shape ? q.count : 0), 0);
  expect(shaped).toBeGreaterThan(0);
  expect(r.notRectangles).toBe(shaped);
  expect(r.tellUser).toContain("notched or sloped");
  // Without a doubt it is still not checked.
  const gray = await call("read_cut_list", { path: "wall.pdf", color: "gray" });
  expect(gray.status).toContain("nobody has checked");
  expect(gray.tellUser).toContain("nobody has checked");
  const all = await call("read_cut_list", { path: "wall.pdf", color: "All" });
  expect(all.colors.map((c: { panels: number }) => c.panels)).toEqual([16, 2]);
  expect(all.status).toContain("of 18 panels");
  await expect(call("read_cut_list", { path: "wall.pdf", color: "pink" })).rejects.toThrow(/PANEL COLOR A: OAK; PANEL COLOR B/);
  await expect(call("read_cut_list", { path: "wall.pdf", color: "panel color" })).rejects.toThrow(/fits 2 colors/);
  await expect(call("read_cut_list", { path: "wall.pdf", color: "oak", pages: [3] })).rejects.toThrow(/no page 3/);
  // Nothing is drawn by reading.
  expect(store().undoStack).toHaveLength(0);
}, 60_000);

test("corrections go into the drawing, one step each, and can't settle a doubt", async () => {
  await expect(call("correct_cut_list", { action: "leave_out", panel: "P-1" })).rejects.toThrow(/read_cut_list first/);
  const r = await call("read_cut_list", { path: "wall.pdf", color: "oak" });
  const small = r.sizes.find((s: { width: string }) => s.width === '30"').panel;
  await expect(call("correct_cut_list", { action: "set_size", panel: small, width: "31.5" })).rejects.toThrow(/with its unit/);
  const set = await call("correct_cut_list", { action: "set_size", panel: small, width: "31 1/2 in" });
  expect(set.changed).toContain("3 panels");
  // Only what is new: the whole list after every correction would fill the room of a local model.
  expect(set.sizes).toBeUndefined();
  expect(set.newInTheList).toEqual([expect.stringMatching(/^P-\d+: 3 x 31 1\/2" x /)]);
  // One number is many panels: which one has to be said.
  await expect(call("correct_cut_list", { action: "leave_out", panel: "P-1" })).rejects.toThrow(/is 11 panels, so say which one by its id/);
  const alone = r.doubts[0].ids[0];
  // Giving a doubtful panel the size it was read with is no correction.
  await expect(call("correct_cut_list", { action: "set_size", panel: alone, height: '24"' })).rejects.toThrow(/already/);
  expect(await call("correct_cut_list", { action: "leave_out", panel: alone })).toMatchObject({ panels: 15, changedByHand: 4 });
  await call("undo", {});
  expect((await call("correct_cut_list", { action: "leave_out", area: "B" })).panels).toBe(15);
  expect(await call("correct_cut_list", { action: "add", page: 1, at: { x: 600, y: 600 }, width: "40 in", height: "20 in" })).toMatchObject({ panels: 16 });
  await expect(call("correct_cut_list", { action: "add", page: 1, at: { x: 1e6, y: 0 }, width: "40 in", height: "20 in" })).rejects.toThrow(/off the page/);
  await expect(call("correct_cut_list", { action: "keep", panel: alone })).rejects.toThrow(/can't be settled here/);
  expect(store().doc.cutFixes).toHaveLength(1);
  expect(store().undoStack.every((p) => p.label.startsWith("Agent: "))).toBe(true);
}, 60_000);

test("folded edges and waste need the user's words and a unit", async () => {
  await call("read_cut_list", { path: "wall.pdf", color: "oak" });
  await expect(call("set_cut_extras", { fold: "1 in" })).rejects.toThrow(/don't use this tool/);
  await expect(call("set_cut_extras", { said: "one inch folds", fold: "1" })).rejects.toThrow(/with its unit/);
  const r = await call("set_cut_extras", { said: "1 inch folds, 10% waste", fold: "1 in", waste: 10 });
  expect(r).toMatchObject({ folds: '1" on every side', waste: "10%" });
  expect(r.sizes[0]).toMatchObject({ width: '48"', cutWidth: '50"', cutHeight: '26"' });
  expect(r.tellUser).not.toContain("not given");
  await expect(call("export_cut_list", { path: "sheets.pdf", sheets: true })).rejects.toThrow(/size of a full sheet was not given/);
  const s = await call("set_cut_extras", { said: "sheets are 4 by 8 feet", sheet: "48 x 96 in" });
  expect(s).toMatchObject({ waste: "10%", fullSheets: { size: '48" x 96"' } });
  expect(s.fullSheets.buy).toBeGreaterThan(4);
  // Nobody said what the cutter needs, so the answer has to.
  expect(s.fullSheets.notes.join()).toContain('so 1/4" is assumed');
  expect(s.tellUser).toContain("notes");
  const f = await call("export_cut_list", { path: "sheets.pdf", sheets: true });
  expect(f.fullSheets.buy).toBe(s.fullSheets.buy);
  expect(readFileSync(join(dir, "sheets.pdf")).subarray(0, 5).toString()).toBe("%PDF-");
}, 60_000);

test("both files are written, and each time the doubts are told again", async () => {
  await call("read_cut_list", { path: "wall.pdf", color: "oak" });
  const x = await call("export_cut_list", { path: "oak.xlsx" });
  expect(x.status).toContain("NOT CERTAIN");
  expect(Object.keys(unzipSync(new Uint8Array(readFileSync(join(dir, "oak.xlsx")))))).toContain("xl/workbook.xml");
  await call("export_cut_list", { path: "oak.pdf" });
  expect(readFileSync(join(dir, "oak.pdf")).length).toBeGreaterThan(readFileSync(join(dir, "wall.pdf")).length);
  await call("read_cut_list", { path: "wall.pdf", color: "all" });
  await expect(call("export_cut_list", { path: "all.pdf" })).rejects.toThrow(/one color/);
  await call("export_cut_list", { path: "all.xlsx" });
  expect(existsSync(join(dir, "all.xlsx"))).toBe(true);
}, 60_000);

test("the first check gives findings and questions", async () => {
  const r = await call("check_pdf", { path: "wall.pdf", asked: 'Cut list of the 93" x 21" oak panels, M-900' });
  expect(r.findings.length).toBeGreaterThan(0);
  expect(r.questions).toContain("folded edges");
  expect(r.tellUser).toContain("every finding");
}, 60_000);

test("the rules name the tools when the task is about a cut list", () => {
  for (const task of ["make a cut list from walls.pdf", "do a take-off of the oak panels", "check the pdf for problems"]) expect(writingRulesFor(task)).toContain("- read_cut_list");
  expect(writingRulesFor("draw a kitchen")).not.toContain("read_cut_list");
});

test("the counted panels go on the drawing, and the cutting files have their numbers and holes", async () => {
  await expect(call("place_cut_list", {})).rejects.toThrow(/read_cut_list first/);
  await call("read_cut_list", { path: "wall.pdf", color: "all" });
  await expect(call("place_cut_list", {})).rejects.toThrow(/one color/);
  const list = await call("read_cut_list", { path: "wall.pdf", color: "oak" });
  await expect(call("export_panel_cuts", { path: "cuts.zip" })).rejects.toThrow(/place_cut_list/);
  const r = await call("place_cut_list", {});
  expect(r.status).toBe(list.status);
  expect(r).toMatchObject({ placed: 16, tellUser: expect.stringContaining("Don't call the list certain") });
  const cuts = await call("export_panel_cuts", { path: "cuts.zip" });
  const files = Object.keys(unzipSync(readFileSync(join(dir, "cuts.zip")))).filter((f) => f.endsWith(".dxf"));
  expect(files.sort()).toEqual(list.sizes.map((s: { panel: string }) => `PANEL COLOR A- OAK - ${s.panel}_face.dxf`).sort());
  expect(JSON.stringify(cuts)).toContain("NO PANEL HAS HOLES");
  // Its own panels are drawn again without asking; the user's drawing goes back in one step.
  await call("correct_cut_list", { action: "leave_out", panel: (await call("read_cut_list", { path: "wall.pdf", color: "oak" })).doubts[0].ids[0] });
  await call("place_cut_list", { replace: true });
  expect(store().doc.entities.filter((e) => e.kind !== "text")).toHaveLength(15);
  store().undo();
  expect(store().doc.entities.filter((e) => e.kind !== "text")).toHaveLength(16);
}, 60_000);
