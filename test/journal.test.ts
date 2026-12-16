// Undo/redo that survives separate `tcad` runs, through the <file>.journal sidecar.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { journalPath } from "../src/cli/journal";
import { parseDocument } from "../src/io/nativeJson";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tcad-journal-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const f = (n: string) => join(dir, n);
const ids = (n: string) => parseDocument(readFileSync(f(n), "utf8")).doc.entities.map((e) => e.id);
const json = (r: { stdout: string }) => JSON.parse(r.stdout);
const line = (n: string, id: string) => expect(run(["draw.line", f(n), "--id", id, "--from", "0,0", "--to", "10,0"]).code).toBe(0);

describe("cross-run undo", () => {
  test("undo and redo across separate runs", () => {
    run(["new", f("a.tcad"), "--units", "mm"]);
    line("a.tcad", "l1");
    line("a.tcad", "l2");
    expect(existsSync(journalPath(f("a.tcad")))).toBe(true);
    expect(json(run(["history", f("a.tcad")])).data.undo).toEqual(["Draw line", "Draw line"]);
    expect(json(run(["undo", f("a.tcad")])).data.undone).toBe("Draw line");
    expect(ids("a.tcad")).toEqual(["l1"]);
    expect(json(run(["history", f("a.tcad")])).data.redo).toEqual(["Draw line"]);
    expect(run(["redo", f("a.tcad")]).code).toBe(0);
    expect(ids("a.tcad")).toEqual(["l1", "l2"]);
    run(["undo", f("a.tcad")]);
    run(["undo", f("a.tcad")]);
    expect(ids("a.tcad")).toEqual([]);
    expect(run(["undo", f("a.tcad")]).code).toBe(1); // nothing left
  });
  test("a new change clears redo; modify commands undo too", () => {
    run(["new", f("b.tcad"), "--units", "mm"]);
    line("b.tcad", "l1");
    run(["undo", f("b.tcad")]);
    line("b.tcad", "l2");
    expect(run(["redo", f("b.tcad")]).code).toBe(1);
    expect(run(["delete", f("b.tcad"), "--ids", "l2"]).code).toBe(0);
    expect(ids("b.tcad")).toEqual([]);
    run(["undo", f("b.tcad")]);
    expect(ids("b.tcad")).toEqual(["l2"]);
  });
  test("a batch leaves one undo step per command", () => {
    run(["new", f("c.tcad"), "--units", "mm"]);
    const input = [{ command: "draw.line", args: { id: "a", from: [0, 0], to: [1, 1] } }, { command: "draw.line", args: { id: "b", from: [0, 0], to: [2, 2] } }].map((x) => JSON.stringify(x)).join("\n");
    expect(run(["batch", f("c.tcad")], { stdin: () => input }).code).toBe(0);
    run(["undo", f("c.tcad")]);
    expect(ids("c.tcad")).toEqual(["a"]);
  });
  test("a file changed by something else drops the journal", () => {
    run(["new", f("d.tcad"), "--units", "mm"]);
    line("d.tcad", "l1");
    const text = JSON.parse(readFileSync(f("d.tcad"), "utf8"));
    text.document.entities = [];
    writeFileSync(f("d.tcad"), JSON.stringify(text, null, 2));
    expect(run(["undo", f("d.tcad")]).code).toBe(1);
    expect(ids("d.tcad")).toEqual([]);
  });
  test("a corrupt journal is ignored; read-only runs and --dry-run leave history alone", () => {
    run(["new", f("e.tcad"), "--units", "mm"]);
    line("e.tcad", "l1");
    expect(run(["draw.line", f("e.tcad"), "--id", "x", "--from", "0,0", "--to", "5,5", "--dry-run"]).code).toBe(0);
    run(["list", f("e.tcad")]);
    expect(json(run(["history", f("e.tcad")])).data.undo).toEqual(["Draw line"]);
    writeFileSync(journalPath(f("e.tcad")), "{not json");
    expect(run(["undo", f("e.tcad")]).code).toBe(1);
    expect(ids("e.tcad")).toEqual(["l1"]);
  });
  test("new --force starts a fresh history", () => {
    run(["new", f("g.tcad"), "--units", "mm"]);
    line("g.tcad", "l1");
    run(["new", f("g.tcad"), "--force"]);
    expect(run(["undo", f("g.tcad")]).code).toBe(1);
  });
});
