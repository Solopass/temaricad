import { beforeEach, describe, expect, test } from "bun:test";
import type { Entity } from "../src/kernel/types";
import { importDxf } from "../src/io/dxfCodec";
import { entityOk } from "../src/io/nativeJson";
import { offsetEntity } from "../src/kernel/booleanOps";
import { lengthenArc, lengthenLine, lengthenPolyline } from "../src/kernel/lengthen";
import { dist } from "../src/kernel/vec";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { parseArgv } from "../src/cli/run";
import { importLibraryOps } from "../src/state/symbols";
import { plotPdf } from "../src/io/pdfPlotter";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { SelectTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";

const S = () => useDocumentStore.getState();
const L = "layer-1";
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const line = (id: string, ax: number, ay: number, bx: number, by: number, extra: Partial<Entity> = {}): Entity => ({ id, layerId: L, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, ...extra }) as Entity;

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

const dxf = (blocks: string[], ents: string[]) => ["0", "SECTION", "2", "BLOCKS", ...blocks, "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", ...ents, "0", "ENDSEC", "0", "EOF"].join("\n");
const block = (name: string) => ["0", "BLOCK", "8", "0", "2", name, "10", "0", "20", "0", "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "5", "21", "5", "0", "ENDBLK"];

describe("DXF mirrored INSERT", () => {
  const mirrored = (deg: number) => {
    const r = importDxf(dxf(block("B"), ["0", "INSERT", "8", "0", "2", "B", "10", "0", "20", "0", "50", String(deg), "230", "-1"]), { units: "mm" });
    const s = r.doc.entities.find((e) => e.kind === "symbol") as Extract<Entity, { kind: "symbol" }>;
    const c = Math.cos(s.rotation), n = Math.sin(s.rotation);
    // Image of the unit axes under R(rot) * S(sx, sy).
    return { x: { x: c * s.scaleX, y: n * s.scaleX }, y: { x: -n * s.scaleY, y: c * s.scaleY } };
  };
  test("rot 0 maps (1,0) to (-1,0) and (0,1) to (0,1)", () => {
    const m = mirrored(0);
    expect(m.x.x).toBeCloseTo(-1, 6);
    expect(m.x.y).toBeCloseTo(0, 6);
    expect(m.y.x).toBeCloseTo(0, 6);
    expect(m.y.y).toBeCloseTo(1, 6);
  });
  test("rot 90 equals diag(-1,1) * R(90)", () => {
    // diag(-1,1)*R(90): (1,0)->(0,1)->(0,1); (0,1)->(-1,0)->(1,0)
    const m = mirrored(90);
    expect(m.x.x).toBeCloseTo(0, 6);
    expect(m.x.y).toBeCloseTo(1, 6);
    expect(m.y.x).toBeCloseTo(1, 6);
    expect(m.y.y).toBeCloseTo(0, 6);
  });
});

describe("DXF TEXT alignment and HATCH loops", () => {
  test("TEXT with 72=0, 73=2 sits at (11, 21)", () => {
    const r = importDxf(dxf([], ["0", "TEXT", "8", "0", "10", "0", "20", "0", "11", "40", "21", "25", "40", "2.5", "1", "Hi", "72", "0", "73", "2"]), { units: "mm" });
    const t = r.doc.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.position.x).toBeCloseTo(40, 6);
    expect(t.position.y).toBeCloseTo(25, 6);
  });
  test("TEXT left/baseline keeps (10, 20)", () => {
    const r = importDxf(dxf([], ["0", "TEXT", "8", "0", "10", "7", "20", "8", "11", "40", "21", "25", "40", "2.5", "1", "Hi"]), { units: "mm" });
    const t = r.doc.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.position).toEqual({ x: 7, y: 8 });
  });
  test("a polyline hatch loop missing 93 does not eat the next loop", () => {
    const loop2 = ["92", "2", "72", "0", "73", "1", "93", "3", "10", "50", "20", "50", "10", "60", "20", "50", "10", "60", "20", "60"];
    const bad = ["92", "2", "72", "0", "73", "1"];
    const r = importDxf(dxf([], ["0", "HATCH", "8", "0", "2", "SOLID", "70", "1", "91", "2", ...bad, ...loop2, "98", "0"]), { units: "mm" });
    const e = r.doc.entities[0] as Extract<Entity, { kind: "polyline" }> | undefined;
    // The bad loop is dropped; the good one is not consumed by it.
    expect(e?.points?.[0]?.x).toBeCloseTo(50, 6);
    expect(e?.points).toHaveLength(3);
    // Old behaviour: the bad loop swallowed loop 2's vertices and came back as a duplicate hole.
    expect((e as { holes?: unknown }).holes).toBeUndefined();
  });
});

describe("SelectTool grip priority", () => {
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
  const at = (x: number, y: number, sx = x * 10, sy = -y * 10): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x: sx, y: sy }, shift: false, alt: false, ctrl: false });
  const drag = () => {
    const t = new SelectTool(ctx());
    t.down(at(10, 0));
    t.move(at(10, 7, 900, 900));
    t.up(at(10, 7, 900, 900));
  };
  test("an endpoint grip over a locked entity still drags", () => {
    add(line("lock", 10, -5, 10, 5, { locked: true }), line("l", 0, 0, 10, 0));
    S().setSelection(["l"]);
    drag();
    const l = S().doc.entities.find((e) => e.id === "l") as Extract<Entity, { kind: "line" }>;
    expect(l.b).toEqual({ x: 10, y: 7 });
  });
  test("an endpoint grip on a corner of a grouped rectangle still drags", () => {
    add(line("g1", 10, 0, 20, 0, { groups: ["G"] }), line("g2", 10, 0, 10, 10, { groups: ["G"] }), line("l", 0, 0, 10, 0));
    S().setSelection(["l"]);
    drag();
    const l = S().doc.entities.find((e) => e.id === "l") as Extract<Entity, { kind: "line" }>;
    expect(l.b).toEqual({ x: 10, y: 7 });
  });
});

describe("closed spline offset", () => {
  test("no duplicated closing vertex", () => {
    const pts = Array.from({ length: 8 }, (_, i) => ({ x: 50 * Math.cos((i * Math.PI) / 4), y: 50 * Math.sin((i * Math.PI) / 4) }));
    const sp = { id: "s", layerId: L, kind: "spline", points: pts, mode: "interpolated", closed: true } as Entity;
    const out = offsetEntity(sp, 5, { x: 0, y: 0 }, () => "o");
    const o = out?.add[0] as Extract<Entity, { kind: "spline" }>;
    expect(o).toBeTruthy();
    expect(dist(o.points[0], o.points[o.points.length - 1])).toBeGreaterThan(1e-3);
  });
});

describe("draw.add style round trip", () => {
  test("fillScale and endings are accepted, bad ones rejected", () => {
    const s = new Session();
    const ok = execute(s, "draw.add", { entity: { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, style: { fillScale: 2, startEnding: "arrow", endEnding: "dot" } } });
    expect(ok).toMatchObject({ ok: true });
    expect(execute(s, "draw.add", { entity: { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, style: { fillScale: 0 } } })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "draw.add", { entity: { kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, style: { endEnding: "bogus" } } })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });
});

describe("buffer fields and symbol openings", () => {
  test("entityOk strips bufferOf and bufferInst", () => {
    const e = line("a", 0, 0, 1, 1, { bufferOf: "d", bufferInst: "i" } as Partial<Entity>);
    expect(entityOk(e)).toBe(true);
    expect((e as { bufferOf?: unknown }).bufferOf).toBeUndefined();
    expect((e as { bufferInst?: unknown }).bufferInst).toBeUndefined();
  });
  test("importLibraryOps rejects a non-positive opening", () => {
    const lib = (opening: unknown) => JSON.stringify({ format: "tcsym", symbols: [{ id: "x", name: "X", origin: { x: 0, y: 0 }, entities: [], opening }] });
    expect(() => importLibraryOps(S().doc, lib({ width: -3 }))).toThrow();
    expect(() => importLibraryOps(S().doc, lib("wide"))).toThrow();
    expect(() => importLibraryOps(S().doc, lib({ width: 900 }))).not.toThrow();
  });
  test("importLibraryOps strips buffer markers from symbol children", () => {
    const text = JSON.stringify({ format: "tcsym", symbols: [{ id: "x", name: "X", origin: { x: 0, y: 0 }, entities: [line("c", 0, 0, 1, 1, { bufferOf: "d" } as Partial<Entity>)] }] });
    const { ops } = importLibraryOps(S().doc, text);
    expect(JSON.stringify(ops)).not.toContain("bufferOf");
  });
});

describe("CLI string-or-list flags", () => {
  test("numeric values stay strings", () => {
    const p = parseArgv(["--cutters", "101", "--boundaries", "202", "--attach", "303", "--tag", "2026", "--tags", "7"]);
    expect(p.flags).toMatchObject({ cutters: "101", boundaries: "202", attach: "303", tag: "2026", tags: ["7"] });
  });
});

describe("lengthen guards", () => {
  test("NaN and Infinity targets return null", () => {
    const ln = { id: "l", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as Extract<Entity, { kind: "line" }>;
    expect(lengthenLine(ln, "b", "total", NaN)).toBeNull();
    expect(lengthenLine(ln, "b", "total", Infinity)).toBeNull();
    const arc = { id: "a", layerId: L, kind: "arc", center: { x: 0, y: 0 }, r: 10, start: 0, end: 1 } as Extract<Entity, { kind: "arc" }>;
    expect(lengthenArc(arc, "end", "total", NaN)).toBeNull();
    expect(lengthenArc(arc, "end", "total", Infinity)).toBeNull();
  });
  test("a zero-length bulged end segment returns null", () => {
    const p = { id: "p", layerId: L, kind: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }], bulges: [0, 0.5], closed: false } as Extract<Entity, { kind: "polyline" }>;
    expect(lengthenPolyline(p, "end", "delta", 5)).toBeNull();
  });
});

describe("multi-page PDF keeps tall narrow text", () => {
  test("a multi-line note whose lower lines reach the lower tile is drawn there", () => {
    const str = Array.from({ length: 30 }, () => "x").join("\n");
    const dl = {
      marks: [
        { t: "stroke", pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false, pen: 0.2, color: "#000" },
        { t: "stroke", pts: [{ x: 0, y: 400 }, { x: 10, y: 400 }], closed: false, pen: 0.2, color: "#000" },
        { t: "text", pos: { x: 5, y: 400 }, str, height: 10, angle: 0, align: "left", color: "#000" },
      ],
      bbox: { minX: 0, minY: 0, maxX: 300, maxY: 400 },
    } as never;
    const r = plotPdf(dl, { paper: { w: 210, h: 297 }, landscape: false, scale: 1 } as never);
    expect(r.pages).toBeGreaterThan(1);
    // Every sheet that the note reaches into carries it, not only the top one.
    expect(r.pdf.split("(x) Tj").length - 1).toBeGreaterThan(30 * 1);
  });
});
