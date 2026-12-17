// Regressions for the eighth audit: built-ins copied by draw.add, explode keeps child tags and groups,
// unique wall opening ids, --save-as on read-only commands, PNG checks before a live batch, atomic bridge file.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { exportDxf } from "../src/io/dxfCodec";
import { entityOk } from "../src/io/nativeJson";
import { breakForCrossing } from "../src/kernel/wallSolver";
import type { Entity, SymbolDef, WallEntity } from "../src/kernel/types";
import { run, runLive } from "../src/cli/run";
import { BRIDGE_FILE, tcadBridge } from "../src/bridge/vitePlugin";
import { Relay } from "../src/bridge/relay";
import { explodeSelection } from "../src/state/symbols";
import { useDocumentStore } from "../src/state/useDocumentStore";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tcad-a8-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const f = (n: string) => join(dir, n);
const json = (r: { stdout: string }) => JSON.parse(r.stdout);

describe("draw.add copies the built-in symbols it uses", () => {
  test("a built-in instance lands in doc.symbols and in the DXF, and undoes in one step", () => {
    const s = new Session(newDocument());
    const r = execute(s, "draw.add", { entity: { kind: "symbol", symbolId: "builtin:door-single", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } });
    expect(r.ok).toBe(true);
    expect(s.doc.symbols.map((x) => x.id)).toContain("builtin:door-single");
    expect(exportDxf(s.doc, s.index.ctx!)).toMatch(/\r?\nINSERT\r?\n/);
    s.undo();
    expect(s.doc.entities.length).toBe(0);
    expect(s.doc.symbols.length).toBe(0);
  });
  test("two wall openings on the same built-in add it once; one already present is not added again", () => {
    const s = new Session(newDocument());
    const wall = { kind: "wall", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 200, openings: [{ id: "o1", at: 1000, width: 900, symbolId: "builtin:door-single" }, { id: "o2", at: 3000, width: 900, symbolId: "builtin:door-single" }] };
    expect(execute(s, "draw.add", { entity: wall }).ok).toBe(true);
    expect(s.doc.symbols.filter((x) => x.id === "builtin:door-single").length).toBe(1);
    expect(execute(s, "draw.add", { entity: { ...wall, a: { x: 0, y: 3000 }, b: { x: 5000, y: 3000 } } }).ok).toBe(true);
    expect(s.doc.symbols.filter((x) => x.id === "builtin:door-single").length).toBe(1);
  });
});

describe("explodeSelection keeps child tags and groups", () => {
  test("tags merge and the instance's groups enclose the child's", () => {
    const S = () => useDocumentStore.getState();
    const doc = newDocument();
    const L = doc.layers[0].id;
    const def: SymbolDef = { id: "s1", name: "S", origin: { x: 0, y: 0 }, entities: [{ id: "c", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 }, tags: ["leaf"], groups: ["inner"] } as Entity, { id: "d", layerId: L, kind: "line", a: { x: 0, y: 1 }, b: { x: 5, y: 1 } } as Entity] };
    doc.symbols.push(def);
    doc.entities.push({ id: "i", layerId: L, kind: "symbol", symbolId: "s1", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, tags: ["door"], groups: ["outer"] } as Entity);
    doc.entities.push({ id: "j", layerId: L, kind: "symbol", symbolId: "s1", position: { x: 0, y: 9 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    S().load(doc);
    S().setSelection(["i", "j"]);
    explodeSelection();
    const lines = S().doc.entities.filter((e) => e.kind === "line");
    expect(lines.length).toBe(4);
    const leafy = lines.filter((e) => e.tags?.includes("leaf"));
    expect(leafy.map((e) => e.tags)).toContainEqual(["leaf", "door"]);
    expect(leafy.map((e) => e.groups)).toContainEqual(["outer", "inner"]);
    expect(leafy.map((e) => e.groups)).toContainEqual(["inner"]);
    // No empty arrays on a plain child of a plain instance.
    expect(lines.some((e) => !("tags" in e) && !("groups" in e))).toBe(true);
  });
});

describe("wall opening ids", () => {
  const wall = (openings: WallEntity["openings"]): WallEntity => ({ id: "w", layerId: "l", kind: "wall", a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, thickness: 200, justify: "center", openings }) as WallEntity;
  const cutter: WallEntity = { id: "c", layerId: "l", kind: "wall", a: { x: 2000, y: -1000 }, b: { x: 2000, y: 1000 }, thickness: 200, justify: "center" } as WallEntity;
  test("a crossing break never reuses an id a moved opening still has", () => {
    const first = breakForCrossing(wall([]), cutter)!;
    const id = first.openings![0].id;
    const moved = wall([{ ...first.openings![0], at: 500 }]);
    const again = breakForCrossing(moved, cutter)!;
    expect(again.openings!.length).toBe(2);
    expect(new Set(again.openings!.map((o) => o.id)).size).toBe(2);
    expect(again.openings![0].id).toBe(id);
  });
  test("entityOk renames repeated opening ids and keeps the openings", () => {
    const w = wall([{ id: "a", at: 500, width: 800 }, { id: "a", at: 2000, width: 800 }, { id: "b", at: 3000, width: 800 }]);
    expect(entityOk(w)).toBe(true);
    expect(w.openings!.map((o) => o.id)).toEqual(["a", "a_2", "b"]);
  });
});

describe("--save-as on a read-only command", () => {
  test("is rejected and writes nothing; mutating commands still accept it", () => {
    expect(run(["new", f("ro.tcad")]).code).toBe(0);
    const r = run(["doc.info", f("ro.tcad"), "--save-as", f("ro2.tcad")]);
    expect(r.code).toBe(2);
    expect(json(r).error.code).toBe("bad_args");
    expect(readdirSync(dir)).not.toContain("ro2.tcad");
    const ok = run(["doc.set", f("ro.tcad"), "--units", "mm", "--save-as", f("ro3.tcad")]);
    expect(ok.code).toBe(0);
    expect(json(ok).doc.path).toBe(f("ro3.tcad"));
  });
});

describe("live PNG options are checked before the app runs the batch", () => {
  test("a bad background fails without contacting the app", async () => {
    let hits = 0;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (hits++, Response.json({ ok: true, command: "batch", data: { results: [] } })) });
    try {
      const d = mkdtempSync(join(dir, "live-"));
      writeFileSync(join(d, BRIDGE_FILE), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));
      const lines = [JSON.stringify({ command: "draw.line", args: { from: [0, 0], to: [1, 1] } }), JSON.stringify({ command: "export.png", args: { background: "not-a-colour" } })].join("\n");
      const r = await runLive(["batch", "--live"], { cwd: d, stdin: () => lines });
      expect(r.code).toBe(2);
      expect(json(r).error.code).toBe("bad_args");
      expect(hits).toBe(0);
    } finally {
      server.stop(true);
    }
  });
});

describe("vite bridge file", () => {
  test("is written via a temp file, private, with nothing left behind", () => {
    const root = mkdtempSync(join(dir, "vp-"));
    writeFileSync(join(root, BRIDGE_FILE), "{}", { mode: 0o644 });
    const server = { config: { root }, ws: { on() {} }, middlewares: { use() {} }, httpServer: { address: () => ({ port: 5173 }), listening: true, once() {} } };
    (tcadBridge({ relay: new Relay({ timeoutMs: 20 }) }).configureServer as (s: unknown) => void)(server);
    expect(JSON.parse(readFileSync(join(root, BRIDGE_FILE), "utf8")).url).toBe("http://127.0.0.1:5173");
    expect(readdirSync(root).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    if (process.platform !== "win32") expect(statSync(join(root, BRIDGE_FILE)).mode & 0o777).toBe(0o600);
  });
});
