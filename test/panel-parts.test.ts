// One set of panels from the PDF to the cutting files: a cut list put on the drawing, holes on it, corrections, numbers for
// panels that differ, and the files. Invented sheets only.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { parseDocument } from "../src/io/nativeJson";
import { originOf } from "../src/state/cutPanels";
import { OAK, cutSheet } from "./cutSheets";
import { pdfOf } from "./sheets";

setDefaultTimeout(60_000);
const dir = mkdtempSync(join(tmpdir(), "parts-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const tcad = (...a: string[]) => { const r = run(a); return { code: r.code, ...JSON.parse(r.stdout || r.stderr) }; };
let k = 0;
const job = (sheet = cutSheet()) => {
  const [pdf, plan, zip] = [join(dir, `wall${++k}.pdf`), join(dir, `job${k}.tcad`), join(dir, `cut${k}.zip`)];
  writeFileSync(pdf, pdfOf(sheet));
  tcad("new", plan, "--units", "architectural");
  const doc = () => parseDocument(readFileSync(plan, "utf8")).doc;
  return {
    pdf, plan, doc,
    draw: (...a: string[]) => tcad("cutlist.draw", plan, "--pdf", pdf, "--color", "oak", ...a),
    list: () => tcad("cutlist", pdf, "--color", "oak", "--drawing", plan, "--pieces").data,
    cut: (...a: string[]) => { const r = tcad("panels.cut", plan, "--out", zip, ...a); return { ...r, files: r.ok ? unzipSync(readFileSync(zip)) : {} }; },
    /** The panels with a number, as their outlines. */
    outlines: () => doc().entities.filter((e) => originOf(e)),
  };
};
type Size = { panel: string; count: number };

test("the drawing, the list and the cutting files have the same panels and numbers", () => {
  const j = job();
  const before = tcad("cutlist", j.pdf, "--color", "oak").data;
  const d = j.draw();
  expect(d.data).toMatchObject({ color: "PANEL COLOR A: OAK", panels: 15 });
  expect(d.data.sizes.map((s: Size) => [s.panel, s.count])).toEqual(before.sizes.map((s: Size) => [s.panel, s.count]));
  // One page lies behind the drawing, and the panels are where it shows them.
  expect(j.doc().underlay?.pdf?.page).toBe(1);
  expect(j.outlines()).toHaveLength(15);
  expect(j.draw().error.message).toContain("on the drawing already (15)");
  const c = j.cut();
  expect(c.data).toMatchObject({ panels: 15, inFiles: 15, layers: ["CUT"], side: "face" });
  expect(c.data.files.map((f: Size) => [f.panel, f.count])).toEqual(before.sizes.map((s: Size) => [s.panel, s.count]));
  expect(c.data.files[0]).toMatchObject({ name: "PANEL COLOR A- OAK - P-1_face.dxf", width: 1219.2, height: 609.6 });
  expect(Object.keys(c.files)).toEqual(expect.arrayContaining(["PANEL COLOR A- OAK - P-1_face.dxf", "Cutting list.xlsx", "READ ME FIRST.txt"]));
  const words = strFromU8(c.files["READ ME FIRST.txt"]);
  expect(words).toContain("DO NOT CUT YET");
  expect(words).toContain("Nobody has said whether edges fold back");
  expect(words).toContain("NO PANEL HAS HOLES");
});

test("holes go into the files, and panels of one size with other holes get their own number everywhere", () => {
  const j = job();
  j.draw();
  // Four holes on every whole panel, five on one of them.
  const whole = j.outlines().filter((e) => e.kind === "polyline" && e.points.length === 4).map((e) => (e.kind === "polyline" ? e.points : [])).filter((p) => Math.abs(p[1].x - p[0].x) > 1200);
  expect(whole).toHaveLength(11);
  const steps = whole.flatMap((p, i) => {
    const [x, y] = [Math.min(...p.map((q) => q.x)), Math.min(...p.map((q) => q.y))];
    return [[50, 50], [1169.2, 50], [50, 559.6], [1169.2, 559.6], ...(i === 5 ? [[609.6, 304.8]] : [])].map(([u, v]) => JSON.stringify({ command: "draw.circle", args: { center: [x + u, y + v], r: 4 } }));
  });
  expect(run(["batch", j.plan], { stdin: () => steps.join("\n") }).code).toBe(0);
  // Not alike, so no file, and it says why.
  const first = j.cut();
  expect(first.data.left).toEqual([{ panels: ["P-1"], why: expect.stringContaining("different holes") }]);
  expect(Object.keys(first.files)).not.toContain("PANEL COLOR A- OAK - P-1_face.dxf");
  expect(tcad("panels.number", j.plan).data.changed).toEqual([{ id: expect.any(String), from: "P-1", to: "P-1A" }]);
  const c = j.cut();
  expect(c.data.left).toBeUndefined();
  expect(c.data.files.slice(0, 2).map((f: Size & { holes: number }) => [f.panel, f.count, f.holes])).toEqual([["P-1", 10, 4], ["P-1A", 1, 5]]);
  const dxf = strFromU8(c.files["PANEL COLOR A- OAK - P-1A_face.dxf"]);
  expect(dxf.match(/\bCIRCLE\b/g)).toHaveLength(5);
  // The list that is counted again has the same numbers.
  const sizes = j.list().sizes;
  expect(sizes.slice(0, 2).map((s: Size) => [s.panel, s.count])).toEqual([["P-1", 10], ["P-1A", 1]]);
  // From the back the holes are mirrored.
  expect(j.cut("--side", "back").data.files[0].name).toBe("PANEL COLOR A- OAK - P-1_back.dxf");
  // The same holes again: one number again.
  const middle = j.doc().entities.filter((e) => e.kind === "circle").at(5 * 4 + 4)!;
  tcad("delete", j.plan, "--args", JSON.stringify({ ids: [middle.id] }));
  expect(tcad("panels.number", j.plan).data.changed).toEqual([{ id: expect.any(String), from: "P-1A", to: "P-1" }]);
});

test("after a correction only the corrected panel gets a new number, and its holes are named", () => {
  const j = job();
  j.draw();
  const old = j.list().pieces as { id: string; panel: string; width: string }[];
  const small = old.filter((p) => p.width === '30"');
  expect(small.map((p) => p.panel)).toEqual(["P-2", "P-2", "P-2"]);
  const at = j.outlines().find((e) => originOf(e)!.key === small[0].id)!;
  if (at.kind === "polyline") tcad("draw.circle", j.plan, "--args", JSON.stringify({ center: [at.points[0].x + 60, at.points[0].y + 60], r: 4 }));
  tcad("cutlist.set", j.plan, "--panel", small[0].id, "--width", '31 1/2"');
  // The drawing knows the PDF and the color.
  const d = tcad("cutlist.draw", j.plan, "--replace");
  expect(d.data).toMatchObject({ panels: 15, removed: 30, check: [expect.stringContaining("another size now")] });
  const now = new Map((j.list().pieces as typeof old).map((p) => [p.id, p.panel]));
  // P-3 is the notched one, so the next free number is P-4.
  for (const p of old) expect(now.get(p.id)).toBe(p.id === small[0].id ? "P-4" : p.panel);
  tcad("cutlist.omit", j.plan, "--panel", small[0].id);
  expect(j.draw("--replace").data.check[0]).toContain("no longer in the list");
});

test("folded edges as given are in the files, unfolded and from the back, at the cut size of the list", () => {
  const j = job();
  j.draw();
  expect(j.cut().data.check.join()).toContain("Nobody has said whether edges fold back");
  tcad("cutlist.extra", j.plan, "--fold", '1"');
  const whole = j.outlines().find((e) => e.kind === "polyline" && e.points.length === 4 && Math.abs(e.points[1].x - e.points[0].x) > 1200)!;
  // One hole near the left edge of a whole panel, which is at the right when seen from the back.
  if (whole.kind === "polyline") tcad("draw.circle", j.plan, "--args", JSON.stringify({ center: [Math.min(...whole.points.map((p) => p.x)) + 100, Math.min(...whole.points.map((p) => p.y)) + 200], r: 4 }));
  tcad("panels.number", j.plan);
  const c = j.cut();
  expect(c.data).toMatchObject({ side: "back", inFiles: 15, layers: ["CUT", "SLIT", "VGROOVE", "DRILL"] });
  const file = (panel: string) => c.data.files.find((f: { panel: string }) => f.panel === panel);
  expect(file("P-1A")).toMatchObject({ name: "PANEL COLOR A- OAK - P-1A_back.dxf", width: 1270, height: 660.4, holes: 1, folded: true });
  const dxf = strFromU8(c.files["PANEL COLOR A- OAK - P-1A_back.dxf"]).replace(/\r/g, "");
  // 48" + 1" - 100 mm from the left, 1" + 200 mm up, in inches.
  expect(dxf.includes("\n10\n45.062992\n20\n8.874016\n")).toBe(true);
  // Every file is as large as the list says that the panel is cut.
  const cuts = new Map((j.list().sizes as { panel: string; cutWidth: string; cutHeight: string }[]).map((s) => [s.panel, s]));
  const inches = (mm: number) => `${+(mm / 25.4).toFixed(3)}"`;
  for (const f of c.data.files as { panel: string; width: number; height: number }[]) expect([f.panel, inches(f.width), inches(f.height)]).toEqual([f.panel, cuts.get(f.panel)!.cutWidth, cuts.get(f.panel)!.cutHeight]);
  const said = c.data.check.join("\n");
  expect(said).toContain('Folded edges as given, 1" on every side');
  expect(said).toContain("how much one fold takes off");
  expect(said).toContain("Edges in notches and windows fold like the side they face");
  tcad("cutlist.extra", j.plan, "--bend", '0.08"');
  expect(j.cut().data.check.join()).not.toContain("takes off");
  expect(j.cut().data.files.map((f: Size & { width: number }) => f.width)).toEqual(c.data.files.map((f: { width: number }) => f.width));
  // None is told apart from not said.
  tcad("cutlist.extra", j.plan, "--fold", "0");
  expect(j.cut().data).toMatchObject({ inFiles: 15, side: "face" });
  expect(j.cut().data.check.join()).not.toMatch(/fold/i);
  // Too deep for the panels.
  tcad("cutlist.extra", j.plan, "--fold", '20"');
  expect(JSON.stringify(j.cut())).toContain("run into each other");
  expect(tcad("cutlist.extra", j.plan, "--bend", '3"').error.message).toContain("at most 20 mm");
});

test("slanted panels are cut straight, thin ones are not lost, and doubts reach the list", () => {
  const s = cutSheet();
  // A panel on a slope with square ends, and a strip.
  const [c0, s0] = [Math.cos(0.3), Math.sin(0.3)];
  const at = (x: number, y: number): [number, number] => [20 + x * c0 - y * s0, 200 + x * s0 + y * c0];
  s.fill([at(0, 0), at(60, 0), at(60, 20), at(0, 20)], OAK).board(0, 73.5, 48, 2.2, OAK);
  const j = job(s);
  expect(j.draw().data.panels).toBe(17);
  const c = j.cut();
  expect(c.data.inFiles).toBe(17);
  const sizes = c.data.files.map((f: { width: number; height: number }) => [Math.round(f.width / 25.4), Math.round(f.height / 25.4)]);
  expect(sizes).toContainEqual([60, 20]);
  expect(sizes).toContainEqual([48, 2]);
  expect(c.data.check.join("\n")).toContain("Not sure.");
});

test("numbers of the sheet itself change only when asked", () => {
  const plan = join(dir, "own.tcad");
  tcad("new", plan, "--units", "mm");
  const rect = (x: number, w: number) => [{ command: "draw.rect", args: { from: [x, 0], to: [x + w, 800] } }, { command: "draw.text", args: { text: "M-1", at: [x + 300, 300], height: 1.5 } }, { command: "draw.circle", args: { center: [x + 50, 50], r: 4 } }];
  run(["batch", plan], { stdin: () => [...rect(0, 1000), ...rect(1010, 1000), ...rect(2020, 900), ...rect(3000, 700).map((q) => (q.args.text ? { ...q, args: { ...q.args, text: "M-2" } } : q))].map((q) => JSON.stringify(q)).join("\n") });
  expect(tcad("panels.number", plan).data.changed).toEqual([]);
  expect(tcad("panels.cut", plan, "--out", join(dir, "own.zip")).data).toMatchObject({ inFiles: 1, left: [{ panels: ["M-1 (1000 x 800 and 900 x 800)"], why: expect.stringContaining("different sizes") }] });
  expect(tcad("panels.number", plan, "--sheet").data.changed).toEqual([{ id: expect.any(String), from: "M-1", to: "M-1A" }]);
  expect(tcad("panels.cut", plan, "--out", join(dir, "own.zip")).data.inFiles).toBe(4);
});

test("another color with the same numbers is refused, also in batch", () => {
  const j = job();
  j.draw();
  expect(tcad("cutlist.draw", j.plan, "--pdf", j.pdf, "--color", "gray").error.message).toContain("Use a new drawing for each color");
  const r = run(["batch", j.plan], { stdin: () => JSON.stringify({ command: "cutlist.draw", args: { pdf: j.pdf, color: "gray", prefix: "G-" } }) });
  expect(JSON.parse(r.stdout).data.results[0].data).toMatchObject({ panels: 2, numbers: 1 });
  expect(tcad("cutlist.draw", j.plan, "--pdf", j.pdf).code).toBe(2);
});

test("corrections find the PDF by the panels on the drawing when no page lies behind it", () => {
  const j = job();
  tcad("draw.rect", j.plan, "--args", JSON.stringify({ from: [-5000, 0], to: [-4000, 100] }));
  j.draw();
  tcad("underlay.remove", j.plan);
  const id = j.list().pieces[0].id;
  expect(tcad("cutlist.omit", j.plan, "--panel", id).ok).toBe(true);
  expect(j.doc().cutFixes![0].pdf).toMatchObject({ name: expect.stringMatching(/^wall\d+\.pdf$/) });
  expect(tcad("cutlist.draw", j.plan, "--pdf", j.pdf, "--replace").data.panels).toBe(14);
});
