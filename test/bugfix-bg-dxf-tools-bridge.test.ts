import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { installDom, uninstallDom } from "./dom/setup";
import { exportSvg } from "../src/io/svgExporter";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { Session, newDocument as newSessionDoc } from "../src/api/session";
import { execute } from "../src/api/commands";
import "../src/api/commands/png";
import { methodDef } from "../src/tools/defs";
import { DrawTool, SelectTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";
import { handleRequest } from "../src/bridge/client";
import { BRIDGE_FILE, tcadBridge } from "../src/bridge/vitePlugin";
import { Relay } from "../src/bridge/relay";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import type { Entity } from "../src/kernel/types";

installDom();
afterAll(uninstallDom);
const { ViewportController } = await import("../src/canvas/controller");

const S = () => useDocumentStore.getState();

// ---------------------------------------------------------------- 1. background
describe("SVG / PNG background", () => {
  const dl = { marks: [{ t: "stroke", pts: [{ x: 0, y: 0 }, { x: 10, y: 10 }], color: "#000000", pen: 0.25, closed: false }], bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 } } as never;
  test("exportSvg keeps the white rect by default, honours a colour and drops it for none", () => {
    expect(exportSvg(dl, { scale: 1 })).toContain('<rect width="100%" height="100%" fill="#ffffff"/>');
    expect(exportSvg(dl, { scale: 1, background: "#ff0000" })).toContain('fill="#ff0000"/>');
    expect(exportSvg(dl, { scale: 1, background: "none" })).not.toContain('width="100%"');
  });

  const session = () => {
    const s = new Session(newSessionDoc());
    execute(s, "draw.line", { from: [0, 0], to: [100, 100] });
    return s;
  };
  test("export.svg takes background and rejects a non-string", () => {
    const s = session();
    const svg = execute(s, "export.svg", { background: "none" }) as { ok: true; data: { content: string } };
    expect(svg.data.content).not.toContain('width="100%"');
    expect(execute(s, "export.svg", { background: 5 }).ok).toBe(false);
  });

  // First pixel of the PNG: [colour type, alpha] (color type 6 is RGBA, first pixel's alpha is raw whatever the row filter).
  const corner = (b64: string) => {
    const buf = Buffer.from(b64, "base64");
    const idat: Buffer[] = [];
    for (let i = 8; i < buf.length; ) {
      const len = buf.readUInt32BE(i);
      if (buf.toString("ascii", i + 4, i + 8) === "IDAT") idat.push(buf.subarray(i + 8, i + 8 + len));
      i += 12 + len;
    }
    const raw = inflateSync(Buffer.concat(idat));
    return { rgba: buf[25] === 6, px: [...raw.subarray(1, 5)] };
  };
  test("export.png: none is transparent, default is opaque white, a colour is used", () => {
    const s = session();
    const png = (a: object) => (execute(s, "export.png", { width: 64, ...a }) as { ok: true; data: { base64: string } }).data.base64;
    const none = corner(png({ background: "none" }));
    expect(none.rgba).toBe(true);
    expect(none.px[3]).toBe(0);
    expect(corner(png({})).px).toEqual([255, 255, 255, 255]);
    expect(corner(png({ background: "#ff0000" })).px).toEqual([255, 0, 0, 255]);
  });
});

// ---------------------------------------------------------------- 2. DXF
describe("DXF round trip", () => {
  const roundTrip = (entities: Entity[], setup?: (d: ReturnType<typeof newDocument>) => void) => {
    const doc = newDocument();
    setup?.(doc);
    doc.entities = entities.map((e) => ({ ...e, layerId: doc.layers[0].id }));
    return importDxf(exportDxf(doc, { units: "mm" } as never), { units: "mm" }).doc.entities;
  };
  const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];

  test("a filled polyline keeps its hole inside and the fill on the outer polyline", () => {
    const back = roundTrip([{ id: "p", layerId: "", kind: "polyline", closed: true, points: sq(0, 0, 100), holes: [sq(20, 20, 20), sq(60, 60, 20)], style: { fill: "solid" } } as Entity]);
    const polys = back.filter((e) => e.kind === "polyline");
    expect(polys).toHaveLength(1);
    const p = polys[0] as Extract<Entity, { kind: "polyline" }>;
    expect(p.holes).toHaveLength(2);
    expect(p.style?.fill).toBe("solid");
  });

  test("tags survive on wall, text, room tag, dimension and symbol, once", () => {
    const tags = ["a", "b"];
    const back = roundTrip(
      [
        { id: "w", layerId: "", kind: "wall", a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, thickness: 100, justify: "center", tags },
        { id: "t", layerId: "", kind: "text", position: { x: 0, y: 500 }, text: "one\ntwo", height: 3, rotation: 0, align: "left", tags },
        { id: "r", layerId: "", kind: "text", position: { x: 0, y: 900 }, text: "Kitchen\n5 m²", height: 3, rotation: 0, align: "left", tags, room: { name: "Kitchen", seed: { x: 5, y: 5 }, showArea: true, area: 5e6 } },
        { id: "d", layerId: "", kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 500, y: 0 }], refs: [null, null], linePoint: { x: 0, y: 100 }, tags },
        { id: "s", layerId: "", kind: "symbol", symbolId: "sym", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, tags },
      ] as Entity[],
      (d) => {
        d.symbols = [{ id: "sym", name: "S", origin: { x: 0, y: 0 }, entities: [{ id: "l", layerId: d.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 5 } } as Entity] }];
      },
    );
    for (const kind of ["wall", "dimension", "symbol"] as const) expect(back.find((e) => e.kind === kind)?.tags).toEqual(tags);
    const room = back.find((e) => e.kind === "text" && e.room) as Extract<Entity, { kind: "text" }>;
    expect(room.tags).toEqual(tags);
    expect(room.room?.name).toBe("Kitchen");
    const plain = back.filter((e) => e.kind === "text" && !e.room);
    expect(plain[0].tags).toEqual(tags);
  });

  test("one TEMARICAD block per entity: a tagged room tag writes a single header on its TEXT", () => {
    const doc = newDocument();
    doc.entities = [{ id: "r", layerId: doc.layers[0].id, kind: "text", position: { x: 0, y: 0 }, text: "K\n5", height: 3, rotation: 0, align: "left", tags: ["x"], room: { name: "K", seed: { x: 0, y: 0 } } } as Entity];
    const dxf = exportDxf(doc, { units: "mm" } as never).split("\r\n");
    const text = dxf.indexOf("TEXT");
    const next = dxf.indexOf("TEXT", text + 1);
    expect(dxf.slice(text, next).filter((l) => l === "TEMARICAD")).toHaveLength(1);
  });

  test("a zero-scale INSERT is skipped as degenerate", () => {
    const doc = newDocument();
    doc.symbols = [{ id: "sym", name: "S", origin: { x: 0, y: 0 }, entities: [{ id: "l", layerId: doc.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 5 } } as Entity] }];
    doc.entities = [{ id: "s", layerId: doc.layers[0].id, kind: "symbol", symbolId: "sym", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity];
    const dxf = exportDxf(doc, { units: "mm" } as never).replace(/\r\n42\r\n1\r\n/, "\r\n42\r\n0\r\n").replace(/\r\n0\r\nINSERT\r\n([\s\S]*?)\r\n10\r\n/, (m) => m.replace(/(\r\n10\r\n)$/, "\r\n41\r\n0\r\n$1"));
    const back = importDxf(dxf, { units: "mm" });
    expect(back.doc.entities.filter((e) => e.kind === "symbol")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- 3. tools
const ctx = (): ToolContext => ({
  doc: () => S().doc,
  index: () => S().index,
  commit: (p) => S().commit(p),
  selection: () => S().selection,
  setSelection: (x) => S().setSelection(x),
  settings: () => useToolStore.getState().settings,
  tolerance: () => 0.5,
  newId: () => `n${Math.random().toString(36).slice(2)}`,
});
const at = (x: number, y: number): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x, y }, shift: false, alt: false, ctrl: false });

describe("tools", () => {
  beforeEach(() => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
  });
  test("DrawTool Enter: false when idle or on a fixed-point tool, true when finishing a many tool", () => {
    const two = new DrawTool(methodDef("line", "twoPoint")!, ctx());
    expect(two.key("Enter")).toBe(false);
    two.down(at(1, 1));
    two.up(at(1, 1));
    expect(two.key("Enter")).toBe(false);
    const many = new DrawTool(methodDef("line", "continuous")!, ctx());
    expect(many.key("Enter")).toBe(false);
    for (const p of [at(0, 0), at(10, 0), at(10, 10)]) {
      many.down(p);
      many.up(p);
    }
    expect(many.key("Enter")).toBe(true);
    expect(S().doc.entities.some((e) => e.kind === "polyline")).toBe(true);
  });

  test("SelectTool does not grip-edit a grouped circle's centre", () => {
    const add = (groups?: string[]) => {
      const c = { id: "c", layerId: S().doc.layers[0].id, kind: "circle", center: { x: 0, y: 0 }, r: 10, ...(groups ? { groups } : {}) } as Entity;
      S().commit({ label: "add", ops: [{ op: "add", entity: c, index: 0 }] });
      S().setSelection(["c"]);
    };
    const drag = () => {
      const t = new SelectTool(ctx());
      t.down(at(0, 0));
      t.move(at(0, 30));
      t.up(at(0, 30));
    };
    add(["g1"]);
    drag();
    expect((S().doc.entities.find((e) => e.id === "c") as Extract<Entity, { kind: "circle" }>).center).toEqual({ x: 0, y: 0 });
  });
});

// ---------------------------------------------------------------- 4. room tag double click
describe("room tag double-click", () => {
  const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) };
  test("edits the name, keeps it, and undoes in one step", () => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    const tag = { id: "rt", layerId: S().doc.layers[0].id, kind: "text", position: { x: 0, y: 0 }, text: "Kitchen", height: 3, rotation: 0, align: "left", room: { name: "Kitchen", seed: { x: 1e6, y: 1e6 }, showArea: false } } as Entity;
    S().commit({ label: "add", ops: [{ op: "add", entity: tag, index: 0 }] });
    useToolStore.getState().setTool("select");
    const host = document.createElement("div");
    const [grid, stat, over] = [0, 1, 2].map(() => document.createElement("canvas"));
    host.append(grid, stat, over);
    document.body.appendChild(host);
    for (const el of [host, over]) el.getBoundingClientRect = () => rect as DOMRect;
    const c = new ViewportController(host, grid, stat, over);
    try {
      const s = (c as unknown as { screenOf(p: { x: number; y: number }): { x: number; y: number } }).screenOf({ x: 0, y: 0 });
      let seen: { initial: string; onCommit: (t: string) => void } | null = null;
      const on = (e: Event) => (seen = (e as CustomEvent).detail);
      window.addEventListener("temaricad:text-edit", on);
      const dbl = () => over.dispatchEvent(new MouseEvent("dblclick", { clientX: s.x + 2, clientY: s.y - 2, bubbles: true }));
      const room = () => (S().doc.entities.find((e) => e.id === "rt") as Extract<Entity, { kind: "text" }>);
      dbl();
      expect(seen!.initial).toBe("Kitchen");
      seen!.onCommit("   ");
      expect(room().room!.name).toBe("Kitchen");
      seen!.onCommit("Kitchen");
      expect(S().undoStack.length).toBe(1);
      seen!.onCommit(" Pantry ");
      expect(room().room!.name).toBe("Pantry");
      expect(room().text).toBe("Pantry");
      S().undo();
      expect(room().room!.name).toBe("Kitchen");
      expect(room().text).toBe("Kitchen");
      window.removeEventListener("temaricad:text-edit", on);
    } finally {
      c.dispose();
    }
  });
});

// ---------------------------------------------------------------- 5/6. bridges
describe("bridge validation", () => {
  test("handleRequest answers bad_args for a malformed batch before running anything", () => {
    const before = S().doc;
    for (const batch of ["x", [5], [{ args: {} }], [{ command: 1 }], [{ command: "doc.info", args: [] }]]) {
      const r = handleRequest({ id: "b", batch: batch as never });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("bad_args");
    }
    expect(S().doc).toBe(before);
  });

  test("the Vite middleware refuses an Origin header and compares the token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tcad-vp-"));
    let handler: (req: any, res: any) => Promise<void> = async () => {};
    const server = { config: { root: dir }, ws: { on() {} }, middlewares: { use: (_p: string, h: typeof handler) => (handler = h) }, httpServer: { address: () => ({ port: 5173 }), listening: true, once() {} } };
    (tcadBridge({ relay: new Relay({ timeoutMs: 20 }) }).configureServer as (s: unknown) => void)(server);
    const token = JSON.parse(readFileSync(join(dir, BRIDGE_FILE), "utf8")).token as string;
    const call = async (headers: Record<string, string>) => {
      const req: any = new EventEmitter();
      req.method = "GET";
      req.url = "/status";
      req.headers = { host: "127.0.0.1:5173", ...headers };
      const out = { status: 0 };
      const res: any = { setHeader() {}, end() {}, set statusCode(v: number) { out.status = v; } };
      await handler(req, res);
      return out.status;
    };
    expect(await call({ authorization: `Bearer ${token}` })).toBe(200);
    expect(await call({ authorization: `Bearer ${token}`, origin: "https://evil.example" })).toBe(403);
    expect(await call({ authorization: `Bearer ${token.slice(0, -1)}x` })).toBe(401);
    expect(await call({ authorization: "Bearer short" })).toBe(401);
    expect(await call({})).toBe(401);
  });
});
