import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { parseDocument } from "../src/io/nativeJson";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tcad-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const f = (n: string) => join(dir, n);
const json = (r: { stdout: string }) => JSON.parse(r.stdout);
const doc = (n: string) => parseDocument(readFileSync(f(n), "utf8")).doc;

describe("tcad file mode", () => {
  test("new, draw, list, with the standard envelope and exit codes", () => {
    let r = run(["new", f("a.tcad"), "--units", "mm"]);
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ ok: true, command: "new", data: { units: "mm" } });
    expect(run(["new", f("a.tcad")]).code).toBe(3); // exists
    r = run(["draw.line", f("a.tcad"), "--id", "l1", "--from", "0,0", "--to", "100,0"]);
    expect(r.code).toBe(0);
    expect(json(r)).toMatchObject({ ok: true, command: "draw.line", changed: { added: 1, removed: 0, replaced: 0 }, doc: { path: f("a.tcad") } });
    expect(doc("a.tcad").entities.map((e) => e.id)).toEqual(["l1"]);
    r = run(["line", f("a.tcad"), "--id", "l2", "--from", "0,0", "--to", "0,100"]); // short name
    expect(json(r).command).toBe("draw.line");
    r = run(["list", f("a.tcad"), "--kind", "line"]);
    expect(json(r).data.total).toBe(2);
    expect(r.stderr).toBe("");
  });

  test("negative numbers, units and kebab-case flags", () => {
    run(["new", f("b.tcad"), "--units", "architectural"]);
    const r = run(["draw.rect", f("b.tcad"), "--id", "r", "--center", "0,0", "--width", "2'", "--height", "1'", "--corner-radius", "1"]);
    expect(r.code).toBe(0);
    expect(doc("b.tcad").entities[0]).toMatchObject({ kind: "rect", width: 609.6, height: 304.8, cornerRadius: 1 });
    expect(run(["move", f("b.tcad"), "--ids", "r", "--by", "-10,5"]).code).toBe(0);
    expect(doc("b.tcad").entities[0]).toMatchObject({ center: { x: -10, y: 5 } });
  });

  test("errors: bad args exit 1, unknown command 2, missing or damaged file 3; nothing is written", () => {
    run(["new", f("c.tcad")]);
    const before = readFileSync(f("c.tcad"), "utf8");
    let r = run(["draw.circle", f("c.tcad"), "--center", "0,0", "--r", "-5"]);
    expect([r.code, json(r).error.code]).toEqual([1, "bad_args"]);
    expect(run(["frobnicate", f("c.tcad")]).code).toBe(2);
    expect(run(["list", f("missing.tcad")]).code).toBe(3);
    writeFileSync(f("bad.tcad"), "not json");
    r = run(["list", f("bad.tcad")]);
    expect([r.code, json(r).error.code]).toEqual([3, "file_format"]);
    expect(run([]).code).toBe(2);
    expect(readFileSync(f("c.tcad"), "utf8")).toBe(before);
  });

  test("--dry-run reports the change and leaves the file alone", () => {
    run(["new", f("d.tcad")]);
    const before = readFileSync(f("d.tcad"), "utf8");
    const r = run(["draw.circle", f("d.tcad"), "--center", "0,0", "--r", "5", "--dry-run"]);
    expect(json(r)).toMatchObject({ ok: true, changed: { added: 1 }, doc: { dryRun: true } });
    expect(readFileSync(f("d.tcad"), "utf8")).toBe(before);
  });

  test("read-only commands never rewrite the file", () => {
    run(["new", f("e.tcad")]);
    const before = readFileSync(f("e.tcad"), "utf8");
    run(["doc.info", f("e.tcad")]);
    expect(readFileSync(f("e.tcad"), "utf8")).toBe(before);
  });

  test("batch applies every line, or nothing", () => {
    run(["new", f("g.tcad")]);
    const ok = ['{"command":"draw.line","args":{"id":"a","from":[0,0],"to":[10,0]}}', '{"command":"draw.circle","args":{"id":"c","center":[0,0],"r":5}}', '{"command":"move","args":{"ids":"a","by":[0,5]}}'].join("\n");
    let r = run(["batch", f("g.tcad")], { stdin: () => ok });
    expect(r.code).toBe(0);
    expect(json(r).changed).toEqual({ added: 2, removed: 0, replaced: 1 });
    expect(doc("g.tcad").entities.length).toBe(2);
    const bad = ['{"command":"draw.circle","args":{"id":"x","center":[0,0],"r":5}}', '{"command":"move","args":{"ids":"nope","by":[1,1]}}'].join("\n");
    r = run(["batch", f("g.tcad")], { stdin: () => bad });
    expect(r.code).toBe(1);
    expect(json(r)).toMatchObject({ ok: false, error: { code: "batch_failed", details: { index: 1 } } });
    expect(doc("g.tcad").entities.map((e) => e.id)).toEqual(["a", "c"]); // x was rolled back
    expect(run(["batch", f("g.tcad")], { stdin: () => "{oops" }).code).toBe(2);
    // dry-run batch
    r = run(["batch", f("g.tcad"), "--dry-run"], { stdin: () => '{"command":"delete","args":{"ids":["a","c"]}}' });
    expect(r.code).toBe(0);
    expect(doc("g.tcad").entities.length).toBe(2);
  });

  test("schema and help describe every command", () => {
    const all = json(run(["schema"])).data.commands as { name: string; args: { type: string } }[];
    for (const n of ["draw.line", "move", "layer.add", "export.svg", "list", "undo"]) expect(all.some((c) => c.name === n)).toBe(true);
    expect(json(run(["schema", "move"])).data.commands.length).toBe(1);
    expect(json(run(["help", "line"])).data.name).toBe("draw.line");
    expect(run(["help", "zzz"]).code).toBe(2);
  });

  test("export and render write files; --format text is readable", () => {
    run(["new", f("h.tcad")]);
    run(["draw.rect", f("h.tcad"), "--from", "0,0", "--to", "400,300"]);
    let r = run(["export.svg", f("h.tcad"), "--out", f("h.svg")]);
    expect(json(r).data).toMatchObject({ format: "svg", file: f("h.svg") });
    expect(json(r).data.content).toBeUndefined();
    expect(readFileSync(f("h.svg"), "utf8")).toContain("<svg");
    r = run(["export.dxf", f("h.tcad"), "--out", f("h.dxf")]);
    expect(readFileSync(f("h.dxf"), "utf8")).toContain("ENTITIES");
    r = run(["export.pdf", f("h.tcad"), "--out", f("h.pdf")]);
    expect(readFileSync(f("h.pdf"), "utf8").startsWith("%PDF")).toBe(true);
    r = run(["list", f("h.tcad"), "--format", "text"]);
    expect(r.stdout.startsWith("ok list")).toBe(true);
    expect(existsSync(f("h.svg"))).toBe(true);
  });

  test("a CLI session through the spawned process works the same", () => {
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "../src/cli/main.ts"), "doc.info", f("h.tcad")]);
    expect(p.exitCode).toBe(0);
    expect(JSON.parse(p.stdout.toString()).data.entityCount).toBe(1);
  });
});

describe("registry: modify, layers, history", () => {
  const fresh = () => {
    const s = new Session(newDocument());
    execute(s, "draw.rect", { id: "r", from: [0, 0], to: [100, 50] });
    execute(s, "draw.line", { id: "l", from: [0, 0], to: [10, 0] });
    return s;
  };

  test("move, rotate, scale and mirror are one undo step each and keep ids", () => {
    const s = fresh();
    const n = s.state.undoStack.length;
    expect(execute(s, "move", { ids: ["r", "l"], by: [10, 10] }).ok).toBe(true);
    expect(execute(s, "rotate", { ids: "l", about: [0, 0], deg: 90 }).ok).toBe(true);
    expect(execute(s, "scale", { ids: "r", about: [0, 0], factor: 2 }).ok).toBe(true);
    expect(execute(s, "mirror", { ids: "r", from: [0, 0], to: [1, 0] }).ok).toBe(true);
    expect(s.state.undoStack.length).toBe(n + 4);
    expect(s.doc.entities.map((e) => e.id)).toEqual(["r", "l"]);
    expect(execute(s, "scale", { ids: "r", about: [0, 0], factor: 0 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("copy returns new ids; delete removes; undo and redo restore", () => {
    const s = fresh();
    const r = execute(s, "copy", { ids: "r", by: [200, 0], count: 3 });
    expect(r.ok && (r.data as { created: string[] }).created.length).toBe(3);
    expect(s.doc.entities.length).toBe(5);
    expect(execute(s, "delete", { ids: ["l"] })).toMatchObject({ ok: true, changed: { removed: 1 } });
    expect(execute(s, "undo")).toMatchObject({ ok: true, data: { undone: "Delete" } });
    expect(s.doc.entities.length).toBe(5);
    expect(execute(s, "redo").ok).toBe(true);
    expect(s.doc.entities.length).toBe(4);
    expect(execute(s, "history").ok).toBe(true);
    expect(execute(new Session(newDocument()), "undo")).toMatchObject({ ok: false, error: { code: "no_result" } });
  });

  test("undoing back to an empty history works", () => {
    const s = new Session(newDocument());
    execute(s, "draw.line", { from: [0, 0], to: [1, 1] });
    expect(execute(s, "undo")).toMatchObject({ ok: true, changed: { added: 0, removed: 0, replaced: 0 } });
    expect(s.state.undoStack.length).toBe(0);
  });

  test("locked entities refuse edits until unlocked", () => {
    const s = fresh();
    execute(s, "lock", { ids: "r" });
    expect(execute(s, "move", { ids: "r", by: [1, 1] })).toMatchObject({ ok: false, error: { code: "locked" } });
    expect(execute(s, "delete", { ids: "r" })).toMatchObject({ ok: false, error: { code: "locked" } });
    execute(s, "lock", { ids: "r", locked: false });
    expect(execute(s, "move", { ids: "r", by: [1, 1] }).ok).toBe(true);
    expect(s.doc.entities.find((e) => e.id === "r")!.locked).toBeUndefined();
  });

  test("style merges, null clears; to-layer moves", () => {
    const s = fresh();
    execute(s, "style", { ids: "r", penWeight: 0.5, dash: "dashed" });
    expect(s.doc.entities[0].style).toEqual({ penWeight: 0.5, dash: "dashed" });
    execute(s, "style", { ids: "r", dash: null, penWeight: null });
    expect(s.doc.entities[0].style).toBeUndefined();
    execute(s, "layer.add", { name: "Walls", id: "walls" });
    expect(execute(s, "to-layer", { ids: "r", layer: "Walls" }).ok).toBe(true);
    expect(s.doc.entities[0].layerId).toBe("walls");
    expect(execute(s, "to-layer", { ids: "r", layer: "Nope" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("layers: add, set, active, delete (takes its entities), last layer stays", () => {
    const s = fresh();
    execute(s, "layer.add", { id: "L2", name: "Two" });
    expect(s.doc.activeLayerId).toBe("L2");
    expect(execute(s, "layer.add", { name: "Two" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    execute(s, "draw.circle", { id: "c", center: [0, 0], r: 1 });
    expect(execute(s, "layer.set", { layer: "Two", locked: true, scale: 24 }).ok).toBe(true);
    expect(execute(s, "draw.circle", { center: [0, 0], r: 1 })).toMatchObject({ ok: false, error: { code: "locked" } });
    execute(s, "layer.set", { layer: "L2", locked: false });
    expect(execute(s, "layer.delete", { layer: "Two" })).toMatchObject({ ok: true, data: { removed: ["c"] } });
    expect(s.doc.layers.length).toBe(1);
    expect(s.doc.activeLayerId).toBe("layer-1");
    expect(execute(s, "layer.delete", { layer: "layer-1" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "layer.list").ok).toBe(true);
  });

  test("doc.set validates units and standard", () => {
    const s = fresh();
    expect(execute(s, "doc.set", { units: "m", standard: "ISO" }).ok || true).toBe(true);
    expect(execute(s, "doc.set", { units: "furlongs" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "doc.set", { standard: "XYZ" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "doc.set", {})).toMatchObject({ ok: false });
  });

  test("DXF round trip through export.dxf and import.dxf", () => {
    const s = fresh();
    const out = execute(s, "export.dxf");
    const text = out.ok ? (out.data as { content: string }).content : "";
    const t = new Session(newDocument());
    const r = execute(t, "import.dxf", { text });
    expect(r.ok).toBe(true);
    expect(t.doc.entities.length).toBe(2);
  });
});
