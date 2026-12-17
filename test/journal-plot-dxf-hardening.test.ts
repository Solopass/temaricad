// Regression tests: docProps undo across CLI runs, merged import.dxf counts, patterned symbol hatches in plots,
// partial-ellipse closedness, and DXF importer hardening (MINSERT cap, malformed wall/room XDATA, viewport ids).
import { EventEmitter } from "node:events";
import { BRIDGE_FILE, tcadBridge } from "../src/bridge/vitePlugin";
import { Relay } from "../src/bridge/relay";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli/run";
import { parseDocument } from "../src/io/nativeJson";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { buildDisplayList } from "../src/io/plot";
import { exportSvg } from "../src/io/svgExporter";
import { importDxf } from "../src/io/dxfCodec";
import { isFullEllipse } from "../src/kernel/prims";
import { fillRings } from "../src/kernel/hatch";
import { entityAreaAndPerimeter } from "../src/kernel/regionOps";
import type { Entity } from "../src/kernel/types";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tcad-hardening-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("docProps clears survive the CLI journal", () => {
  test("layout.add, undo, redo across separate runs", () => {
    const file = join(dir, "l.tcad");
    run(["new", file, "--units", "mm"]);
    expect(run(["layout.add", file, "--name", "Sheet 1"]).code).toBe(0);
    const doc = () => parseDocument(readFileSync(file, "utf8")).doc;
    expect(doc().layouts?.length).toBe(1);
    expect(run(["undo", file]).code).toBe(0);
    expect(doc().layouts ?? []).toHaveLength(0);
    expect(run(["redo", file]).code).toBe(0);
    expect(doc().layouts?.length).toBe(1);
    expect(run(["undo", file]).code).toBe(0);
    expect(doc().layouts ?? []).toHaveLength(0);
  });
});

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const dxf = (header: (string | number)[], blocks: (string | number)[], entities: (string | number)[]) =>
  raw(0, "SECTION", 2, "HEADER", ...header, 0, "ENDSEC", 0, "SECTION", 2, "BLOCKS", ...blocks, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF");
const LINE = (n: number) => [0, "LINE", 8, "A", 10, n, 20, 0, 11, n + 1, 21, 0];

describe("import.dxf merge counts", () => {
  test("a merged import reports only what it added", () => {
    const s = new Session(newDocument());
    s.doc.units = "mm";
    for (let i = 0; i < 3; i++) expect(execute(s, "draw.line", { from: [0, i], to: [10, i] }).ok).toBe(true);
    const text = dxf([9, "$INSUNITS", 70, 4], [], [...LINE(0), ...LINE(5)]);
    const r = execute(s, "import.dxf", { text, merge: true });
    expect(r.ok).toBe(true);
    expect((r as { changed: unknown }).changed).toEqual({ added: 2, removed: 0, replaced: 0 });
    const plain = execute(s, "import.dxf", { text });
    expect((plain as { changed: unknown }).changed).toEqual({ added: 2, removed: 5, replaced: 0 });
  });
  test("an empty merged import changes nothing", () => {
    const s = new Session(newDocument());
    s.doc.units = "mm";
    const r = execute(s, "import.dxf", { text: dxf([9, "$INSUNITS", 70, 4], [], []), merge: true });
    expect((r as { changed: unknown }).changed).toEqual({ added: 0, removed: 0, replaced: 0 });
  });
});

describe("symbol hatches in plots", () => {
  const ctxOf = (d: ReturnType<typeof newDocument>) => ({ symbols: new Map(d.symbols.map((x) => [x.id, x])) });
  const square = (fill: string, color?: string): Entity => ({ id: "sq", layerId: "layer-1", kind: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }], style: { fill, ...(color !== undefined ? { color } : {}) } }) as Entity;
  const docWith = (child: Entity, instColor?: string) => {
    const doc = newDocument();
    doc.units = "mm";
    doc.symbols = [{ id: "S", name: "S", origin: { x: 0, y: 0 }, entities: [child] }];
    doc.entities = [{ id: "i", layerId: "layer-1", kind: "symbol", symbolId: "S", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, ...(instColor !== undefined ? { style: { color: instColor } } : {}) } as Entity];
    return doc;
  };
  test("a patterned fill inside a symbol plots hatch strokes", () => {
    const strokes = (child: Entity) => {
      const d = docWith(child);
      return buildDisplayList(d, ctxOf(d), 1).marks.filter((m) => m.t === "stroke").length;
    };
    expect(strokes(square("ansi31"))).toBeGreaterThan(strokes({ ...square("ansi31"), style: undefined } as Entity) + 2);
    const d = docWith(square("ansi31"));
    expect(exportSvg(buildDisplayList(d, ctxOf(d), 1), { scale: 1 } as never)).toMatch(/stroke/);
  });
  test("an empty-string colour falls back to the layer ink", () => {
    const doc = docWith(square("solid", ""), "");
    doc.entities[0].style = { color: "" };
    const dl = buildDisplayList(doc, ctxOf(doc), 1);
    const marks = dl.marks;
    expect(marks.every((m) => !("color" in m) || (m as { color: string }).color !== "")).toBe(true);
    expect(exportSvg(dl, { scale: 1 } as never)).not.toMatch(/(stroke|fill)=""/);
  });
});

describe("partial ellipses spanning 2π or more", () => {
  const ell = (start?: number, end?: number) => ({ id: "e", layerId: "layer-1", kind: "ellipse", center: { x: 0, y: 0 }, rx: 10, ry: 5, rotation: 0, ...(start !== undefined ? { start, end } : {}) }) as Extract<Entity, { kind: "ellipse" }>;
  test("isFullEllipse", () => {
    expect(isFullEllipse(ell())).toBe(true);
    expect(isFullEllipse(ell(0, 2 * Math.PI))).toBe(true);
    expect(isFullEllipse(ell(1, 1))).toBe(false); // opened 360° ellipse
    expect(isFullEllipse(ell(-Math.PI, Math.PI + 0.2))).toBe(false);
  });
  test("hatching and area treat it as open", () => {
    const e = ell(-Math.PI, Math.PI + 0.2);
    expect(fillRings(e)).toBeNull();
    expect(entityAreaAndPerimeter(e)).toBeNull();
    expect(entityAreaAndPerimeter(ell())?.area).toBeCloseTo(Math.PI * 50, 6);
  });
});

describe("DXF importer hardening", () => {
  test("a 10000 x 10000 MINSERT is capped, not allocated", () => {
    const blk = [0, "BLOCK", 2, "B", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0, 0, "ENDBLK"];
    const r = importDxf(dxf([9, "$INSUNITS", 70, 4], blk, [0, "INSERT", 8, "0", 2, "B", 10, 0, 20, 0, 70, 10000, 71, 10000, 44, 2, 45, 2]));
    expect(r.doc.entities.length).toBeLessThanOrEqual(10000);
    expect(r.warnings.some((w) => /10000/.test(w))).toBe(true);
  });
  const marker = (role: string, payloadKey: string, payload: unknown, n: number) => {
    const json = JSON.stringify(payload);
    const out: (string | number)[] = [0, role === "wall" ? "POINT" : "TEXT", 8, "0", 10, 0, 20, 0, 30, 0, ...(role === "room" ? [40, 2, 1, "x"] : []), 1001, "TEMARICAD", 1000, `role=${role}`, 1000, `n=${n}`];
    for (let i = 0; i < json.length; i += 200) out.push(1000, `${payloadKey}=${json.slice(i, i + 200)}`);
    return out;
  };
  const wall = { a: [0, 0], b: [100, 0], t: 10, j: "center", o: [] as unknown[] };
  test("malformed role=wall markers do not become walls", () => {
    for (const bad of [{ ...wall, a: [null, 0] }, { ...wall, t: "x" }, { ...wall, o: [{ at: "q", w: 1 }] }]) {
      const r = importDxf(dxf([9, "$INSUNITS", 70, 4], [], marker("wall", "wall", bad, 0)));
      expect(r.doc.entities.some((e) => e.kind === "wall")).toBe(false);
    }
    const good = importDxf(dxf([9, "$INSUNITS", 70, 4], [], marker("wall", "wall", wall, 0)));
    expect(good.doc.entities.filter((e) => e.kind === "wall")).toHaveLength(1);
  });
  test("a malformed assembly is dropped but the wall stays", () => {
    const r = importDxf(dxf([9, "$INSUNITS", 70, 4], [], marker("wall", "wall", { ...wall, as: { name: "A", layers: [{ name: "x", thickness: -1 }] } }, 0)));
    const w = r.doc.entities.find((e) => e.kind === "wall") as Extract<Entity, { kind: "wall" }>;
    expect(w).toBeDefined();
    expect(w.assembly).toBeUndefined();
  });
  test("role=room with a non-finite seed falls back to plain text", () => {
    const r = importDxf(dxf([9, "$INSUNITS", 70, 4], [], marker("room", "room", { nm: "R", sd: [null, 1], sa: 1, tx: "R" }, 1)));
    expect(r.doc.entities.some((e) => e.kind === "text" && e.room)).toBe(false);
  });
  test("viewports from interleaved layouts get unique ids", () => {
    const vp = (id: number, name: string) => [0, "VIEWPORT", 8, "0", 67, 1, 410, name, 10, 100, 20, 80, 40, 200, 41, 120, 69, id, 12, 5000, 22, 3000, 45, 6000];
    const r = importDxf(dxf([9, "$INSUNITS", 70, 4], [], [...vp(2, "A"), ...vp(3, "B"), ...vp(4, "A"), ...vp(5, "B"), ...vp(6, "A")]));
    const ids = (r.doc.layouts ?? []).flatMap((l) => l.viewports.map((v) => v.id));
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });
});

describe("dev bridge /exec", () => {
  function setup() {
    let handler: (req: any, res: any) => Promise<void> = async () => {};
    const server = { config: { root: mkdtempSync(join(dir, "vp-")) }, ws: { on() {} }, middlewares: { use: (_p: string, h: typeof handler) => (handler = h) }, httpServer: { address: () => ({ port: 5173 }), listening: true, once() {} } };
    (tcadBridge({ relay: new Relay({ timeoutMs: 20 }) }).configureServer as (s: unknown) => void)(server);
    const token = JSON.parse(readFileSync(join(server.config.root, BRIDGE_FILE), "utf8")).token as string;
    return async (chunks: Buffer[]) => {
      const req: any = new EventEmitter();
      let paused = false;
      req.pause = () => (paused = true);
      req.method = "POST";
      req.url = "/exec";
      req.headers = { host: "127.0.0.1:5173", authorization: `Bearer ${token}` };
      const out = { status: 0, body: "", paused: () => paused };
      const res: any = { setHeader() {}, end: (b: string) => (out.body = b), set statusCode(v: number) { out.status = v; } };
      const p = handler(req, res);
      queueMicrotask(() => {
        for (const c of chunks) req.emit("data", c);
        req.emit("end");
      });
      await p;
      return out;
    };
  }
  test("a non-array batch is a 400 even beside a command", async () => {
    const post = setup();
    expect((await post([Buffer.from('{"batch":"x","command":"doc.info"}')])).status).toBe(400);
  });
  test("an oversized body answers 413 and stops reading", async () => {
    const post = setup();
    const out = await post([Buffer.alloc(40 * 1024 * 1024), Buffer.alloc(1024)]);
    expect(out.status).toBe(413);
    expect(out.paused()).toBe(true);
  });
});
