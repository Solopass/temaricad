// A set of sheets: the full title block, titles and numbers per sheet, the index, and one PDF of all of it.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { layoutTitle, sheetRoom, titleBlockLocal } from "../src/state/titleBlock";

function start() {
  const s = new Session(newDocument());
  const run = (c: string, a: object = {}) => {
    const r = execute(s, c, a as Record<string, unknown>);
    if (!r.ok) throw new Error(`${c}: ${r.error?.message}`);
    return r.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return { s, run };
}
const TITLE = { form: "strip", title: "Library", project: "Invented library", jobNo: "P-1", status: "NOT FOR CONSTRUCTION", sheetNo: "P-101", parties: [{ role: "Architect", name: "Nobody" }], revisions: [{ no: "1", date: "2026-12-23", text: "For review" }] };
const WALL = { group: "p", at: [0, 0], width: "40'", height: "14'", panelWidth: "4'", panelHeight: "7'", name: "South", openings: [{ x: "6'", y: "3'", width: "5'", height: "4'", name: "W1" }] };

function set() {
  const t = start();
  t.run("doc.sheet", { paper: "archD", landscape: true });
  t.run("doc.titleBlock", TITLE);
  t.run("draw.panels", WALL);
  const model = t.s.doc.activeLayerId;
  t.run("layer.add", { name: "Details", scale: 1 });
  t.run("layer.active", { layer: model });
  t.run("draw.details", { layout: "p", scale: 4, layer: "Details" });
  t.run("layout.add", { name: "South", title: "South elevation", show: ["p"] });
  t.run("layout.set", { layout: "South", place: 1 });
  t.run("layout.set", { layout: "Panel Details", number: "P-501", title: "Panel details" });
  return t;
}
const words = (s: Session, name: string) => layoutTitle(s.doc, s.doc.layouts!.find((l) => l.name === name)!)!.texts.map((t) => t.str);

test("every sheet says what it shows, with its own number", () => {
  const { s } = set();
  expect(words(s, "South")).toEqual(expect.arrayContaining(["SOUTH ELEVATION", "P-101", "INVENTED LIBRARY", "NOT FOR CONSTRUCTION", "Nobody", "For review", "SHEET 1 OF 2"]));
  expect(words(s, "Panel Details")).toEqual(expect.arrayContaining(["PANEL DETAILS", "P-501", "SHEET 2 OF 2"]));
});

test("windows and details stay clear of the strip, on the paper of the set", () => {
  const { s, run } = set();
  for (const l of s.doc.layouts!) {
    const paper = l.paper ?? { w: 914.4, h: 609.6 };
    expect(paper).toEqual({ w: 914.4, h: 609.6 });
    const room = sheetRoom(s.doc, paper);
    for (const v of l.viewports) expect(v.x + v.w).toBeLessThanOrEqual(room.x + room.w + 0.01);
  }
  const small = run("layout.add", { name: "Too small", show: ["p"], scale: 5 });
  expect(small.warnings[0]).toContain("smaller scale");
});

test("the title and the frame stay on the paper", () => {
  const { s } = set();
  const m = titleBlockLocal(s.doc, s.doc.layouts![0]);
  const x0 = 914.4 - 8 - m.w;
  for (const [a, b] of m.lines) for (const q of [a, b]) {
    expect(q.x + x0).toBeGreaterThanOrEqual(8 - 1e-6);
    expect(q.x + x0).toBeLessThanOrEqual(914.4 - 8 + 1e-6);
    expect(q.y).toBeGreaterThanOrEqual(-1e-6);
    expect(q.y).toBeLessThanOrEqual(609.6 - 16 + 1e-6);
  }
  // Letter paper has no room for it.
  s.load({ ...s.doc, sheet: { paperId: "letter", landscape: true, pagesX: 1, pagesY: 1 } });
  expect(titleBlockLocal(s.doc).h).toBe(22);
});

test("the index and the circles name the sheets, and follow changes", () => {
  const { s, run } = set();
  run("sheets.index", { at: [0, 50000], group: "i" });
  expect(run("table.info", { id: "i" }).rows).toEqual([["SHEET", "TITLE"], ["P-101", "SOUTH ELEVATION"], ["P-501", "PANEL DETAILS"]]);
  expect(run("sheets.update").layouts).toBe(1);
  expect(run("panels.info", { id: "p" }).layout.detailSheet).toBe("P-501");
  run("layout.set", { layout: "Panel Details", number: "P-900" });
  expect(run("sheets.update")).toMatchObject({ indexes: 1, layouts: 1 });
  expect(run("table.info", { id: "i" }).rows[2][0]).toBe("P-900");
  expect(run("panels.info", { id: "p" }).layout.detailSheet).toBe("P-900");
  expect(run("sheets.update")).toMatchObject({ indexes: 0, layouts: 0 });
  // One undo takes back all of it.
  run("undo");
  run("undo");
  expect(run("table.info", { id: "i" }).rows[2][0]).toBe("P-501");
  expect(s.doc.entities.length).toBeGreaterThan(0);
});

test("one PDF holds every sheet, and the model first when the others are its details", () => {
  const { run } = set();
  expect(run("export.pdf", { all: true }).pages).toBe(2);
  run("layout.delete", { layout: "South" });
  expect(run("export.pdf", { all: true }).pages).toBe(2);
  const { run: bare } = start();
  expect(() => bare("export.pdf", { all: true })).toThrow(/no layouts/);
});

test("the set is the same after saving, and from its DXF", () => {
  const { s, run } = set();
  run("sheets.index", { at: [0, 50000], group: "i" });
  const back = parseDocument(serializeDocument(s.doc)).doc;
  expect(back.titleBlock).toEqual(s.doc.titleBlock!);
  expect(back.layouts).toEqual(s.doc.layouts!);
  const dxf = importDxf(exportDxf(s.doc, s.index.ctx ?? {}, { titleBlock: (l) => layoutTitle(s.doc, l) })).doc;
  expect(dxf.titleBlock).toEqual(s.doc.titleBlock!);
  expect(dxf.layouts!.map(({ title, number }) => [title, number])).toEqual([["South elevation", undefined], ["Panel details", "P-501"]]);
});

test("scales are written as on a scale ruler, and wood runs with its arrow", () => {
  const { s, run } = start();
  run("layer.set", { layer: s.doc.activeLayerId, scale: 32 });
  expect(titleBlockLocal(s.doc).texts.map((t) => t.str)).toContain(`3/8" = 1'-0"`);
  run("draw.panels", { ...WALL, system: "phenolic", material: "wood-light", direction: "up" });
  expect(s.doc.entities.find((e) => e.style?.fill === "wood-light")!.style!.fillAngle).toBe(90);
});
