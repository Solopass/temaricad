// Tables and spec blocks, and bold text.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { pdfText } from "./pdf";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { layoutTable, readTable } from "../src/kernel/table";
import { textWidth, wrapText } from "../src/kernel/textMetrics";
import type { TextEntity } from "../src/kernel/types";
import { newDocument } from "../src/state/useDocumentStore";

const start = () => {
  const s = new Session(newDocument());
  const run = (command: string, args: Record<string, unknown>) => {
    const r = execute(s, command, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  run("layer.set", { layer: "Layer 1", scale: 10 });
  return { s, run };
};
const texts = (s: Session) => s.doc.entities.filter((e): e is TextEntity => e.kind === "text");
const SPEC = [["PANEL TYPE:", "ALUMINUM COMPOSITE MATERIAL"], ["THICKNESS:", "4MM W/ .020 ALUM EXTERIOR AND INTERIOR SHEETS BONDED TO LOW DENSITY (FR) CORE"], ["SYSTEM:", "AMS-5000 DRY SET RAIN SCREEN"]];

test("a spec block wraps long values in their column and moves the next row down", () => {
  const p = layoutTable(readTable({ rows: SPEC, widths: [30, 80] }));
  const at = (t: string) => p.texts.find((x) => x.text.startsWith(t))!;
  expect(at("4MM").text.split("\n").length).toBe(2);
  for (const l of at("4MM").text.split("\n")) expect(textWidth(l, 3)).toBeLessThanOrEqual(80);
  expect(at("4MM").at).toEqual({ x: 30, y: at("THICKNESS").at.y });
  expect(at("THICKNESS").at.y - at("SYSTEM").at.y).toBeGreaterThan(at("PANEL").at.y - at("THICKNESS").at.y + 3);
  expect(p.lines).toEqual([]);
  expect(p.width).toBe(110);
});

test("a grid has every line, a bold heading, and words inside their cells", () => {
  const p = layoutTable(readTable({ rows: [["SHEET", "TITLE"], ["A-1", "PLAN"], ["A-2"]], lines: "grid", header: true, title: "INDEX" }));
  expect(p.lines.length).toBe(1 + 4 + 2 + 1);
  expect(p.texts.filter((t) => t.bold).map((t) => t.text)).toEqual(["INDEX", "SHEET", "TITLE"]);
  for (const t of p.texts) expect(t.at.x - (t.align === "center" ? textWidth(t.text, t.height, t.bold) / 2 : 0)).toBeGreaterThan(0);
  expect(p.texts.at(-1)!.at.y).toBeGreaterThan(-p.height);
});

test("draw, read, change and undo", () => {
  const { s, run } = start();
  const t = run("draw.table", { rows: SPEC, at: [100, 500], widths: [30, 80], group: "t", tags: ["spec"] });
  expect(t.width).toBeCloseTo(1100, 6);
  expect(texts(s).every((e) => e.position.y < 500 && e.position.y >= 500 - t.height - 1e-6 && e.tags?.[0] === "spec")).toBe(true);
  expect(run("table.info", { id: t.created[2] })).toMatchObject({ group: "t", rows: SPEC, widths: [30, 80] });
  const before = s.doc.entities;
  run("table.edit", { id: "t", set: [{ row: 1, column: 1, text: "4MM\\nFR CORE" }], add: [{ before: 2, cells: ["FINISH:", "KYNAR"] }], remove: [0] });
  expect(run("table.info", { id: "t" })).toMatchObject({ rows: [["THICKNESS:", "4MM\nFR CORE"], ["FINISH:", "KYNAR"], SPEC[2]], at: [100, 500] });
  run("undo", {});
  expect(s.doc.entities).toEqual(before);
  run("table.edit", { id: "t", title: "SPEC", lines: "grid" });
  run("table.edit", { id: "t", title: null, lines: null });
  expect(texts(s).map((e) => e.text)).toEqual(before.map((e) => (e as TextEntity).text));
  expect(execute(s, "table.edit", { id: "t", remove: [7] })).toMatchObject({ ok: false, error: { message: expect.stringContaining("rows 0 to 2") } });
  expect(execute(s, "draw.table", { rows: [[""]], at: [0, 0] })).toMatchObject({ ok: false });
});

test("a table that was moved, turned and scaled is drawn again where it is", () => {
  const { s, run } = start();
  run("draw.table", { rows: SPEC, at: [0, 0], title: "M1", lines: "grid", group: "t" });
  const ids = s.doc.entities.map((e) => e.id);
  run("move", { ids, by: [300, 40] });
  run("rotate", { ids, about: [0, 0], deg: 90 });
  run("scale", { ids, about: [0, 0], factor: 2 });
  const before = texts(s);
  run("table.edit", { id: "t", set: [{ row: 0, column: 0, text: SPEC[0][0] }] });
  texts(s).forEach((e, i) => {
    expect(e.position.x).toBeCloseTo(before[i].position.x, 6);
    expect(e.position.y).toBeCloseTo(before[i].position.y, 6);
    expect(e.height).toBeCloseTo(before[i].height, 9);
  });
  run("delete", { ids: [texts(s)[3].id] });
  expect(execute(s, "table.edit", { id: "t", lines: "none" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("by hand") } });
});

test("bold: measured wider, and kept in files, SVG, PDF and DXF; spaces are kept too", () => {
  expect(textWidth("Panels", 10, true)).toBeGreaterThan(textWidth("Panels", 10));
  expect(wrapText("AA BB", 10, textWidth("AA BB", 10) + 0.1, true).length).toBe(2);
  const { s, run } = start();
  run("draw.text", { text: "ACM  M1", at: [0, 0], style: { bold: true } });
  const e = texts(s)[0];
  expect(e.style).toEqual({ bold: true });
  expect(parseDocument(serializeDocument(s.doc)).doc.entities).toEqual(s.doc.entities);
  const svg = run("export.svg", {}).content as string;
  expect(svg).toContain('font-weight="bold"');
  expect(svg).toMatch(/xml:space="preserve"[^>]*>ACM  M1</);
  expect(pdfText(atob(run("export.pdf", {}).base64))).toMatch(/\/F2 [\d.]+ (Tf|0)/);
  expect(importDxf(exportDxf(s.doc, s.index.ctx!)).doc.entities[0]).toMatchObject({ kind: "text", text: "ACM  M1", style: { bold: true } });
  run("style", { ids: [e.id], bold: false });
  expect(texts(s)[0].style).toBeUndefined();
  const t = run("draw.table", { rows: [["a", "b"]], at: [0, 0] });
  const file = JSON.parse(serializeDocument(s.doc));
  file.document.entities.find((x: any) => x.id === t.created[0]).table.rows = 3;
  const back = parseDocument(JSON.stringify(file)).doc.entities.find((x) => x.id === t.created[0]) as TextEntity;
  expect(back.table).toBeUndefined();
  expect(back.text).toBe("a");
});
