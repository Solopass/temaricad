// A file or value of the wrong kind is refused, and the open drawing stays.
import { beforeEach, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument } from "../src/io/nativeJson";
import { storeSession } from "../src/state/storeSession";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const st = () => useDocumentStore.getState();
const run = (name: string, args: Record<string, unknown>) => execute(storeSession, name, args);
const refused = (name: string, args: Record<string, unknown>) => {
  const r = run(name, args);
  return r.ok ? "accepted" : r.error.message;
};
beforeEach(() => {
  st().load(newDocument());
  run("draw.line", { from: [0, 0], to: [900, 0] });
});

const WRONG = ["", "not a drawing", "1\n2\n3", '{"format":"temaricad"}', "AC1032\0\0\x01"];

test("text that isn't DXF never replaces the drawing", async () => {
  const { doc } = st();
  for (const text of WRONG) {
    expect(refused("import.dxf", { text })).toContain("not a DXF");
    expect(refused("import.dxf", { text, merge: true })).toContain("not a DXF");
    let asked = 0;
    const open = runAgentTool("open_drawing", { path: "a.dxf", _file: { base64: btoa(text || " ") } }, { confirm: async () => (asked++, true), zoomFit() {} });
    await expect(open).rejects.toThrow(/not a DXF/);
    expect(asked).toBe(0);
  }
  expect(st().doc).toBe(doc);
  expect(doc.entities).toHaveLength(1);
});

test("a drawing with nothing in it is still a DXF", () => {
  expect(importDxf(exportDxf(newDocument(), {})).doc.entities).toHaveLength(0);
});

test("text that isn't a TemariCad drawing is refused", () => {
  for (const text of ["", "not a drawing", "{}", "[]", "null", "0\nSECTION"]) expect(() => parseDocument(text)).toThrow();
});

test("values of the wrong kind are refused", () => {
  const made = run("draw.table", { rows: [["A", "1"]], at: [0, 0] });
  const id = made.ok ? (made.data as { created: string[] }).created[0] : "";
  for (const column of ["abc", -100, 1.5]) expect(refused("table.edit", { id, set: [{ row: 0, column, text: "9" }] })).toContain("no column");
  expect(refused("doc.titleBlock", { parties: [{ role: {}, name: "X" }] })).toContain('"parties[0].role" must be text');
  expect(refused("doc.titleBlock", { revisions: [{ no: 1, date: "", text: "" }] })).toContain('"revisions[0].no" must be text');
  for (const name of ["fillet", "chamfer"]) expect(refused(name, { first: { id: {}, at: [0, 0] }, second: { id: "x", at: [0, 0] }, radius: 1, d1: 1 })).not.toContain("[object");
});
