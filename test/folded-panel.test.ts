// One panel as the shop cuts it: draw.foldedPanel and draw_folded_panel, and the cutting files of it. Invented sizes only.
import { afterAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeCall } from "../bridge/route";
import { forgetCutSheets } from "../src/agent/cutTools";
import { forgetAgentFiles } from "../src/agent/fileTools";
import { writingRulesFor } from "../src/agent/instructions";
import { type AgentHost, runAgentTool } from "../src/agent/tools";
import { run } from "../src/cli/run";
import { parseDocument } from "../src/io/nativeJson";
import { flatPieces } from "../src/state/flatPiece";
import { pdfOpener } from "../src/state/pdfFile";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { cutSheet } from "./cutSheets";
import { openPdfHere, pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const { open } = pdfOpener;
pdfOpener.open = openPdfHere;
const dir = mkdtempSync(join(tmpdir(), "folded-"));
afterAll(() => {
  pdfOpener.open = open;
  rmSync(dir, { recursive: true, force: true });
});
const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
let k = 0;
const plan = (units = "architectural") => {
  const file = join(dir, `p${++k}.tcad`);
  tcad("new", file, "--units", units);
  const doc = () => parseDocument(readFileSync(file, "utf8")).doc;
  return {
    file, doc,
    draw: (args: object) => tcad("draw.foldedPanel", file, "--args", JSON.stringify(args)),
    cut: (...a: string[]) => { const out = join(dir, `c${++k}.zip`); const r = tcad("panels.cut", file, "--out", out, ...a); return { ...r, files: r.ok ? unzipSync(readFileSync(out)) : {} }; },
    layer: (name: string) => { const d = doc(); const l = d.layers.find((x) => x.name === name); return d.entities.filter((e) => e.layerId === l?.id); },
    words: () => doc().entities.flatMap((e) => (e.kind === "text" ? [e.text] : [])).join("\n").replace(/\s+/g, " "),
  };
};
const IN = 25.4;
const vertices = (dxf: string) => dxf.split("LWPOLYLINE").slice(1).map((s) => { const v = [...s.split("\r\n0\r\n")[0].matchAll(/\r\n10\r\n([-\d.]+)\r\n20\r\n([-\d.]+)/g)]; return v.map((m) => [Number(m[1]), Number(m[2])]); });

test("a plain panel: outline, fold lines, sizes, number and quantity, and nothing that wasn't given", () => {
  const p = plan();
  const r = p.draw({ panel: "P-3", width: "40 in", height: "20 in", fold: "1 in", quantity: 4 });
  expect(r.data).toMatchObject({ panel: "P-3", quantity: 4, face: { text: '40" x 20"' }, flat: { text: '42" x 22"' }, foldLines: 4, notGiven: ["how much one fold takes off"] });
  expect(p.layer("Cut")).toHaveLength(1);
  expect(p.layer("Fold lines")).toHaveLength(4);
  expect(p.doc().layers.find((l) => l.name === "Fold lines")!.cut).toEqual({ kind: "engrave" });
  const spans = p.doc().entities.flatMap((e) => (e.kind === "dimension" ? [Math.hypot(e.points[1].x - e.points[0].x, e.points[1].y - e.points[0].y) / IN] : [])).map((v) => +v.toFixed(3));
  expect(spans).toEqual(expect.arrayContaining([42, 40, 22, 20, 1]));
  expect(p.words()).toContain("PANEL P-3 QTY 4");
  expect(p.words()).toContain("NOT GIVEN: HOW MUCH ONE FOLD TAKES OFF.");
  // One clean file as drawn, with the fold lines on their own layer and no words.
  const out = join(dir, "one.dxf");
  expect(tcad("export.cut", p.file, "--out", out).data).toMatchObject({ ready: true, parts: 1, holes: 0, width: 42, height: 22 });
  const dxf = readFileSync(out, "utf8");
  expect(dxf).not.toMatch(/\r\n(MTEXT|TEXT|DIMENSION)\r\n/);
  // The files for the shop.
  const c = p.cut();
  expect(c.data).toMatchObject({ side: "back", panels: 4, inFiles: 4, layers: ["CUT", "VGROOVE"], files: [{ name: "P-3_back.dxf", count: 4, folded: true }] });
  const [ring] = vertices(strFromU8(c.files["P-3_back.dxf"]));
  expect(ring).toHaveLength(12);
  // The one after replacing it is the only one.
  expect(p.draw({ panel: "P-3", width: "40 in", height: "20 in" }).error.message).toContain("already");
  p.draw({ panel: "P-3", width: "41 in", height: "20 in", fold: 0, replace: true });
  expect(p.layer("Cut")).toHaveLength(1);
  expect(p.layer("Fold lines")).toHaveLength(0);
  expect(p.words()).toContain("NO FOLDED EDGES, AS GIVEN");
});

test("without folds only the face is drawn, and that is said on the drawing, in the answer and in the files", () => {
  const p = plan("mm");
  const r = p.draw({ panel: "A-1", width: 600, height: 300, notches: [{ at: "top-left", width: 80, height: 30 }, { at: "bottom", width: 50, height: 60, from: "middle" }, { at: "right", width: 40, height: 60, from: 120 }] });
  expect(r.data).toMatchObject({ folds: "not given", foldLines: 0, notGiven: ["whether edges fold back, and how much", "how many to cut"], flat: { width: 600, height: 300 } });
  expect(r.data.quantity).toBeUndefined();
  expect(p.words()).toContain("ONLY THE VISIBLE FACE IS DRAWN");
  const [f] = flatPieces(p.doc());
  expect(f.rings[0].map((q) => [+q.x.toFixed(3), +q.y.toFixed(3)])).toEqual([[0, 0], [275, 0], [275, 60], [325, 60], [325, 0], [600, 0], [600, 120], [560, 120], [560, 180], [600, 180], [600, 300], [80, 300], [80, 270], [0, 270]]);
  const c = p.cut();
  expect(c.data).toMatchObject({ side: "face", layers: ["CUT"] });
  expect(c.data.check).toEqual(expect.arrayContaining(["Nobody has said whether edges fold back, and how much: A-1.", "Nobody has said how many to cut: A-1. The list says 1."]));
});

test("sides, notches and windows that nobody named are drawn without folds and named", () => {
  const p = plan();
  const all = { panel: "P-9", width: "60 in", height: "36 in", top: "1 in", left: "2 in", bend: "0.08 in", notches: [{ at: "top-right", width: "10 in", height: "8 in" }], openings: [{ x: "30 in", y: "12 in", width: "8 in", height: "8 in" }], holes: [{ x: "3 in", y: "3 in", d: "1/4 in", fixed: true }, { x: "57 in", y: "3 in", d: "1/4 in" }] };
  const r = p.draw(all);
  expect(r.data).toMatchObject({ folds: 'left 2", top 1"', flat: { text: '62" x 37"' }, foldLines: 2, holes: 2 });
  expect(r.data.notGiven).toEqual(["whether the right, bottom edges fold back (drawn without)", "whether the edges of the cut-outs fold back (drawn without)", "how many to cut"]);
  // The holes keep their place on the face, also in a mirrored file.
  const c = p.cut();
  expect(c.data.layers).toEqual(["CUT", "VGROOVE", "DRILL", "RIVET_FIXED", "RIVET_SLIDE"]);
  const dxf = strFromU8(c.files["P-9_back.dxf"]);
  const fixed = /\r\n8\r\nRIVET_FIXED\r\n[\s\S]*?\r\n10\r\n([\d.]+)\r\n20\r\n([\d.]+)/.exec(dxf)!;
  expect([Number(fixed[1]), Number(fixed[2])]).toEqual([57, 3]);
  expect(tcad("cut.check", p.file).data).toMatchObject({ ready: true, parts: 1 });
  // With them named, the notch folds too.
  const q = p.draw({ ...all, right: 0, bottom: "0 in", notchFold: "1 in", quantity: 1, replace: true });
  expect(q.data.notGiven).toBeUndefined();
  expect(q.data.foldLines).toBeGreaterThan(5);
});

test("what doesn't fit or can't be meant is refused, and nothing changes", () => {
  const p = plan();
  const base = { width: "40 in", height: "20 in" };
  for (const [args, why] of [
    [{ width: 40, height: 20 }, /with its unit/],
    [{ ...base, fold: "1" }, /with its unit/],
    [{ width: "40 in" }, /both width and height/],
    [{}, /number of a panel/],
    [{ panel: "P-1" }, /no panel P-1 on this drawing/],
    [{ ...base, notches: [{ at: "top", width: "4 in", height: "2 in" }] }, /distance from the left edge/],
    [{ ...base, notches: [{ at: "top-left", width: "4 in", height: "20 in" }] }, /as large as the panel/],
    [{ ...base, notches: [{ at: "top-left", width: "4 in", height: "4 in" }], openings: [{ x: "2 in", y: "10 in", width: "6 in", height: "8 in" }] }, /meet/],
    [{ ...base, holes: [{ x: "39.95 in", y: "4 in", d: "1/4 in" }] }, /over an edge/],
    [{ ...base, fold: "3 in", notchFold: "3 in", notches: [{ at: "top", width: "4 in", height: "6 in", from: "10 in" }] }, /run into each other/],
  ] as const) expect(p.draw(args).error.message).toMatch(why);
  expect(p.doc().entities).toHaveLength(0);
});

test("a second panel gets a sheet of its own, and two with one number that differ get no file", () => {
  const p = plan();
  p.draw({ panel: "P-1", width: "40 in", height: "20 in", fold: "1 in", quantity: 2 });
  expect(p.draw({ panel: "P-2", width: "90 in", height: "30 in", fold: "1 in", quantity: 3 }).data.sheet).toContain("Panel P-2");
  expect(p.cut().data).toMatchObject({ panels: 5, files: [{ panel: "P-1", count: 2 }, { panel: "P-2", count: 3 }] });
  // Moved by hand, the file still starts at its own corner; a fold line taken away is gone from it.
  const line = p.layer("Fold lines")[0].id;
  tcad("delete", p.file, "--args", JSON.stringify({ ids: [line] }));
  const files = p.cut().files;
  expect(strFromU8(files["P-1_back.dxf"]).match(/\r\nLINE\r\n/g)).toHaveLength(3);
});

test("a panel by its number, from a cut list and from the drawing with its holes", () => {
  const pdf = join(dir, "wall.pdf");
  writeFileSync(pdf, pdfOf(cutSheet()));
  const list = tcad("cutlist", pdf, "--color", "oak").data;
  const p = plan();
  const r = tcad("draw.foldedPanel", p.file, "--pdf", pdf, "--color", "oak", "--panel", "P-1", "--fold", "1 in");
  expect(r.data).toMatchObject({ panel: "P-1", quantity: list.sizes[0].count, from: "the cut list", face: { text: '48" x 24"' }, flat: { text: '50" x 26"' } });
  expect(p.doc().underlay).toBeUndefined();
  expect(tcad("draw.foldedPanel", p.file, "--pdf", pdf, "--color", "oak", "--panel", "P-99").error.message).toContain("no panel P-99 in this cut list");

  const q = plan();
  tcad("cutlist.draw", q.file, "--pdf", pdf, "--color", "oak");
  tcad("cutlist.extra", q.file, "--fold", "1 1/2 in");
  const d = q.draw({ panel: "p1", holes: [{ x: "2 in", y: "2 in", d: "1/4 in" }] });
  expect(d.data).toMatchObject({ panel: "P-1", quantity: list.sizes[0].count, from: "the panels on the drawing", folds: '1 1/2" on every side', flat: { text: '51" x 27"' }, holes: 1 });
  // The flat piece takes the place of the panels with its number; the others stay as they were.
  const c = q.cut();
  expect(c.data.files.map((f: { panel: string }) => f.panel).sort()).toEqual(list.sizes.map((s: { panel: string }) => s.panel).sort());
  expect(c.data.panels).toBe(list.panels);
  expect(tcad("panels.number", q.file).data.changed).toEqual([]);
});

// ---- The local AI ----
const store = () => useDocumentStore.getState();
const host: AgentHost = { confirm: async () => true, zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array(), bbox: null }) };
const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
const call = async (name: string, args: object) => JSON.parse((await routeCall({ call: async (n, a) => wire(await runAgentTool(n, wire(a), host)) }, dir, name, args)).text);
beforeEach(() => {
  store().load(newDocument());
  forgetAgentFiles();
  forgetCutSheets();
});

test("the AI draws a panel in one call and one undo step, and gets the cutting file from it", async () => {
  const r = await call("draw_folded_panel", { panel: "P-5", width: "30 in", height: "20 in", fold: "1 in", quantity: 2 });
  expect(r).toMatchObject({ panel: "P-5", quantity: 2, face: '30" x 20"', flat: '32" x 22"', foldLines: 4 });
  expect(r.tellUser).toContain("how much one fold takes off");
  expect(r.tellUser).toContain("Don't call it checked or ready to cut");
  await call("export_cutting", { path: "P-5.dxf" });
  expect(readFileSync(join(dir, "P-5.dxf"), "utf8")).toContain("Fold lines");
  await call("export_panel_cuts", { path: "P-5.zip" });
  expect(Object.keys(unzipSync(readFileSync(join(dir, "P-5.zip"))))).toContain("P-5_back.dxf");
  store().undo();
  expect(store().doc.entities).toHaveLength(0);
  await expect(call("draw_folded_panel", { width: "30", height: "20" })).rejects.toThrow(/with its unit/);
});

test("the AI takes a panel from the list it counted last", async () => {
  writeFileSync(join(dir, "sheet.pdf"), pdfOf(cutSheet()));
  await expect(call("draw_folded_panel", { panel: "P-1" })).rejects.toThrow(/no panel P-1/);
  const list = await call("read_cut_list", { path: "sheet.pdf", color: "oak" });
  const r = await call("draw_folded_panel", { panel: "P-1" });
  expect(r).toMatchObject({ quantity: list.sizes[0].count, from: "the cut list", folds: "not given", notGiven: ["whether edges fold back, and how much"] });
  await call("set_cut_extras", { said: "one inch folds", fold: "1 in" });
  expect(await call("draw_folded_panel", { panel: "P-1", replace: true })).toMatchObject({ folds: '1" on every side', flat: '50" x 26"' });
});

test("the rules name the tool for panels", () => {
  expect(writingRulesFor("Draw panel P-3 as a flat piece with 1 inch folds")).toContain("- draw_folded_panel");
  expect(writingRulesFor("draw a kitchen")).not.toContain("draw_folded_panel");
});
