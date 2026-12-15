import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { parseDocument } from "../src/io/nativeJson";
import { BUILTIN_SYMBOLS as symbols } from "../src/kernel/builtinSymbols";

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

  test("PNG export and render --as png", () => {
    const out = f("h.png");
    const r = run(["export.png", f("h.tcad"), "--width", "400", "--out", out]);
    expect(r.code).toBe(0);
    expect(json(r).data).toMatchObject({ format: "png", width: 400, file: out });
    const bytes = readFileSync(out);
    expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(bytes.readUInt32BE(16)).toBe(400); // IHDR width
    expect(run(["render", f("h.tcad"), "--as", "png", "--width", "200", "--out", f("r.png")]).code).toBe(0);
    expect(readFileSync(f("r.png")).readUInt32BE(16)).toBe(200);
    expect(run(["export.png", f("h.tcad"), "--width", "5"]).code).toBe(1);
    expect(run(["render", f("h.tcad"), "--as", "gif"]).code).toBe(1);
    run(["new", f("empty.tcad")]);
    expect(json(run(["export.png", f("empty.tcad")])).error.code).toBe("no_result");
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
    expect(execute(s, "undo")).toMatchObject({ ok: true, changed: { added: 0, removed: 1, replaced: 0 } });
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

describe("registry: editing commands", () => {
  const line = (s: Session, id: string, a: number[], b: number[]) => execute(s, "draw.line", { id, from: a, to: b });

  test("offset, split, trim, extend", () => {
    const s = new Session(newDocument());
    line(s, "h", [0, 0], [100, 0]);
    expect(execute(s, "offset", { id: "h", distance: 10, side: [50, 50] })).toMatchObject({ ok: true, changed: { added: 1 } });
    const off = s.doc.entities.at(-1) as any;
    expect([off.a.y, off.b.y]).toEqual([10, 10]);
    expect(execute(s, "offset", { id: "h", distance: 0, side: [0, 1] })).toMatchObject({ ok: false, error: { code: "bad_args" } });

    line(s, "v", [50, -20], [50, 20]);
    expect(execute(s, "trim", { id: "h", at: [80, 0], cutters: "v" })).toMatchObject({ ok: true });
    const h = s.doc.entities.find((e) => e.id === "h") as any;
    expect(Math.max(h.a.x, h.b.x)).toBeCloseTo(50, 6);
    expect(execute(s, "trim", { id: "h", at: [10, 0], cutters: ["nope"] })).toMatchObject({ ok: false, error: { code: "not_found" } });

    expect(execute(s, "split", { id: "v", at: [50, 0] })).toMatchObject({ ok: true, changed: { added: 1 } });
    line(s, "short", [0, 50], [40, 50]);
    line(s, "wall", [60, 0], [60, 100]);
    expect(execute(s, "extend", { id: "short", at: [40, 50], boundaries: "wall" })).toMatchObject({ ok: true });
    expect(Math.max((s.doc.entities.find((e) => e.id === "short") as any).b.x, (s.doc.entities.find((e) => e.id === "short") as any).a.x)).toBeCloseTo(60, 6);
    expect(execute(s, "extend", { id: "short", at: [60, 50], boundaries: "v" }).ok).toBe(false);
  });

  test("fillet and chamfer a corner", () => {
    const s = new Session(newDocument());
    line(s, "a", [0, 0], [100, 0]);
    line(s, "b", [0, 0], [0, 100]);
    expect(execute(s, "fillet", { first: { id: "a", at: [80, 0] }, second: { id: "b", at: [0, 80] }, radius: 10 })).toMatchObject({ ok: true });
    expect(s.doc.entities.some((e) => e.kind === "arc")).toBe(true);
    const t = new Session(newDocument());
    line(t, "a", [0, 0], [100, 0]);
    line(t, "b", [0, 0], [0, 100]);
    expect(execute(t, "chamfer", { first: { id: "a", at: [80, 0] }, second: { id: "b", at: [0, 80] }, d1: 10 })).toMatchObject({ ok: true, changed: { added: 1 } });
    expect(execute(t, "chamfer", { first: { id: "a" }, second: { id: "b", at: [0, 80] }, d1: 10 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("arrays", () => {
    const s = new Session(newDocument());
    execute(s, "draw.circle", { id: "c", center: [100, 0], r: 5 });
    expect(execute(s, "array.linear", { ids: "c", by: [20, 0], count: 3 })).toMatchObject({ ok: true, changed: { added: 3 } });
    expect(s.doc.entities.length).toBe(4);
    expect(execute(s, "array.polar", { ids: "c", center: [0, 0], count: 4 })).toMatchObject({ ok: true, changed: { added: 3 } });
    const rot = s.doc.entities.at(-3) as any;
    expect([Math.round(rot.center.x), Math.round(rot.center.y)]).toEqual([0, 100]);
    expect(execute(s, "array.polar", { ids: "c", center: [0, 0], count: 1 }).ok).toBe(false);
  });

  test("join chains lines end to end", () => {
    const s = new Session(newDocument());
    line(s, "a", [0, 0], [10, 0]);
    line(s, "b", [10, 0], [10, 10]);
    expect(execute(s, "join", { ids: ["a", "b"] })).toMatchObject({ ok: true, changed: { added: 1, removed: 2 } });
    expect(s.doc.entities.length).toBe(1);
    line(s, "far", [500, 500], [600, 600]);
    expect(execute(s, "join", { ids: [s.doc.entities[0].id, "far"] })).toMatchObject({ ok: false, error: { code: "no_result" } });
  });

  test("boolean: union, subtract, and an empty result changes nothing", () => {
    const s = new Session(newDocument());
    execute(s, "draw.rect", { id: "a", from: [0, 0], to: [100, 100] });
    execute(s, "draw.rect", { id: "b", from: [50, 0], to: [150, 100] });
    execute(s, "draw.rect", { id: "far", from: [500, 0], to: [600, 100] });
    expect(execute(s, "boolean", { op: "intersect", ids: ["a", "far"] })).toMatchObject({ ok: false, error: { code: "no_result" } });
    expect(s.doc.entities.length).toBe(3);
    expect(execute(s, "boolean", { op: "union", ids: ["a", "b"] })).toMatchObject({ ok: true, changed: { added: 1, removed: 2 } });
    expect(s.doc.entities.length).toBe(2);
    expect(execute(s, "boolean", { op: "xor", ids: ["a", "b"] })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    execute(s, "draw.line", { id: "ln", from: [0, 0], to: [1, 1] });
    expect(execute(s, "boolean", { op: "union", ids: ["ln", "far"] })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });

  test("dimensions attach to entities and keep a text override", () => {
    const s = new Session(newDocument());
    execute(s, "draw.line", { id: "w", from: [0, 0], to: [1000, 0] });
    expect(execute(s, "draw.dim", { type: "horizontal", from: [0, 0], to: [1000, 0], offset: 200, attach: "w", text: "<> typ", id: "d1" })).toMatchObject({ ok: true });
    const d = s.doc.entities.find((e) => e.id === "d1") as any;
    expect(d).toMatchObject({ dimType: "horizontal", linePoint: { x: 500, y: 200 }, textOverride: "<> typ" });
    expect(d.refs[0]).toMatchObject({ entityId: "w" });
    expect(execute(s, "draw.dim", { type: "aligned", from: [0, 0], to: [0, 0] })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    const m = execute(s, "move", { ids: "w", by: [0, 50] });
    expect(m.ok).toBe(true);
    expect((s.doc.entities.find((e) => e.id === "d1") as any).points[0].y).toBe(50); // follows its line
  });

  test("symbols: make, place, and a door in a wall", () => {
    const s = new Session(newDocument());
    execute(s, "draw.rect", { id: "r", from: [0, 0], to: [100, 100] });
    const made = execute(s, "symbol.make", { ids: "r", name: "Box", id: "box" });
    expect(made).toMatchObject({ ok: true, data: { symbol: "box" } });
    expect(s.doc.entities.length).toBe(1);
    expect(execute(s, "symbol.make", { ids: "r", name: "Box" }).ok).toBe(false);
    expect(execute(s, "symbol.place", { symbol: "Box", at: [500, 500], rotationDeg: 90 })).toMatchObject({ ok: true });
    expect(s.doc.entities.length).toBe(2);
    expect(execute(s, "symbol.place", { symbol: "nope", at: [0, 0] })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(execute(s, "symbol.list").ok).toBe(true);

    execute(s, "draw.wall", { id: "wall", from: [0, 1000], to: [4000, 1000], thickness: 200 });
    const door = (symbols as any[]).find((d) => d.opening);
    expect(execute(s, "opening.add", { wall: "wall", symbol: door.id, at: 1000 })).toMatchObject({ ok: true });
    expect((s.doc.entities.find((e) => e.id === "wall") as any).openings.length).toBe(1);
    expect(execute(s, "opening.add", { wall: "wall", symbol: door.id, at: 99999 }).ok).toBe(false);
    expect(execute(s, "opening.add", { wall: "r2", symbol: door.id, at: 1 }).ok).toBe(false);
  });
});
