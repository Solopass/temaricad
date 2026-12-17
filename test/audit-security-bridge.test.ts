// Audit round: JSON hardening, editPatch index maths, DXF merge remapping, command registry, line syntax,
// layout text clipping, and the live batch outer envelope.
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { parseCall } from "../src/api/lineSyntax";
import { entityOk, parseDocument, serializeDocument } from "../src/io/nativeJson";
import { plotPaper } from "../src/io/pdfPlotter";
import { exportSvg } from "../src/io/svgExporter";
import { viewportMarks } from "../src/io/layoutPlot";
import { mergeDxfPatch } from "../src/state/dxfMerge";
import { editPatch } from "../src/state/ops";
import { roomArea } from "../src/state/roomTags";
import { makeLayout } from "../src/state/layouts";
import type { Entity, PaperViewport, SymbolDef } from "../src/kernel/types";

const L = "layer-1";
const fresh = () => {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  return s;
};
const ok = (r: ReturnType<typeof execute>) => {
  expect(r.ok).toBe(true);
  return (r as { data: Record<string, any> }).data;
};
const line = (id: string, extra: object = {}) => ({ id, layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ...extra }) as Entity;
const add = (s: Session, ...es: Entity[]) => s.commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: s.doc.entities.length + i })) });

describe("nativeJson hardening", () => {
  const withOverrides = (raw: string) => {
    const d = newDocument();
    d.layouts = [makeLayout(d, "A")];
    const obj = JSON.parse(serializeDocument(d));
    obj.document.layouts[0].viewports[0].layerOverrides = JSON.parse(raw);
    return parseDocument(JSON.stringify(obj)).doc.layouts![0].viewports[0].layerOverrides;
  };
  test("readOverrides skips __proto__, constructor and prototype keys", () => {
    const ov = withOverrides('{"__proto__":{"frozen":true},"constructor":{"frozen":true},"prototype":{"color":"#f00"},"l1":{"frozen":true}}')!;
    expect(Object.getPrototypeOf(ov)).toBe(Object.prototype);
    expect((ov as Record<string, unknown>).frozen).toBeUndefined();
    expect(Object.keys(ov)).toEqual(["l1"]);
  });
  test("a spline needs 3 points when closed and drops mismatched weights", () => {
    const sp = (extra: object) => ({ id: "s", layerId: L, kind: "spline", mode: "bspline", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], closed: false, ...extra }) as unknown as Entity;
    expect(entityOk(sp({ closed: true }))).toBe(false);
    const bad = sp({ weights: [1] });
    expect(entityOk(bad)).toBe(true);
    expect((bad as { weights?: number[] }).weights).toBeUndefined();
    const good = sp({ weights: [1, 2] });
    expect(entityOk(good)).toBe(true);
    expect((good as { weights?: number[] }).weights).toEqual([1, 2]);
  });
  test("polyline bulges must fit the vertices; valid ones are kept", () => {
    const pl = (bulges: number[]) => ({ id: "p", layerId: L, kind: "polyline", closed: false, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 1 }], bulges }) as unknown as Entity;
    for (const b of [[0.5, 0], [0.5, 0, 0]]) {
      const e = pl(b);
      expect(entityOk(e)).toBe(true);
      expect((e as { bulges?: number[] }).bulges).toEqual(b);
    }
    const long = pl([1, 1, 1, 1]);
    expect(entityOk(long)).toBe(true);
    expect((long as { bulges?: number[] }).bulges).toBeUndefined();
  });
});

describe("editPatch with duplicate removals", () => {
  test("add indices follow the removes actually emitted, and undo round-trips", () => {
    const s = fresh();
    add(s, line("a"), line("b"), line("c"));
    const patch = editPatch(s.doc, "t", { replace: [], remove: ["a", "a", "b"], add: [line("n")] });
    expect(patch.ops.filter((o) => o.op === "add")).toMatchObject([{ index: 1 }]);
    const before = JSON.stringify(s.doc.entities);
    s.commit(patch);
    expect(s.doc.entities.map((e) => e.id)).toEqual(["c", "n"]);
    s.undo();
    expect(JSON.stringify(s.doc.entities)).toBe(before);
  });
});

describe("mergeDxfPatch remaps references and groups", () => {
  test("dimension refs and groups follow the new ids; the result audits clean", () => {
    const s = fresh();
    add(s, line("keep"));
    const imp = newDocument();
    imp.entities = [
      line("a", { groups: ["g1"] }),
      line("b", { groups: ["g1", "g2"] }),
      { id: "d", layerId: L, kind: "dimension", dimType: "linear", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], refs: [{ entityId: "a", handle: "a" }, { entityId: "zzz", handle: "a" }], linePoint: { x: 0, y: 5 } } as unknown as Entity,
    ];
    const sym = { id: "S", name: "S", origin: { x: 0, y: 0 }, entities: [line("a", { groups: ["g1"] })] } as SymbolDef;
    imp.symbols = [sym];
    const snapshot = JSON.stringify(imp);
    const { patch } = mergeDxfPatch(s.doc, imp, "p");
    expect(JSON.stringify(imp)).toBe(snapshot);
    s.commit(patch);
    const ents = s.doc.entities;
    const [a, b, d] = ents.slice(1) as [Entity, Entity, Extract<Entity, { kind: "dimension" }>];
    expect(new Set(ents.map((e) => e.id)).size).toBe(ents.length);
    expect(a.id).not.toBe("a");
    expect(d.refs[0]).toEqual({ entityId: a.id, handle: "a" });
    expect(d.refs[1]).toBeNull();
    expect(a.groups![0]).toBe(b.groups![0]);
    expect(a.groups![0]).not.toBe("g1");
    expect(b.groups![1]).not.toBe("g2");
    expect(s.doc.symbols[0].entities[0].groups![0]).toBe(a.groups![0]);
    expect(ok(execute(s, "audit")).orphanedDimRefs).toEqual([]);
  });
});

describe("symbol-edit buffers are not geometry", () => {
  const box = (s: Session, extra: object = {}) => {
    const pts = [[0, 0], [100, 0], [100, 100], [0, 100]];
    pts.forEach((p, i) => add(s, line(`w${i}`, { a: { x: p[0], y: p[1] }, b: { x: pts[(i + 1) % 4][0], y: pts[(i + 1) % 4][1] }, ...extra })));
  };
  test("room area and hatch ignore a buffer and the instance being edited", () => {
    const s = fresh();
    box(s);
    // A buffer copy of a tight inner box would otherwise become the smallest enclosing region.
    const pts = [[40, 40], [60, 40], [60, 60], [40, 60]];
    pts.forEach((p, i) => add(s, line(`buf${i}`, { a: { x: p[0], y: p[1] }, b: { x: pts[(i + 1) % 4][0], y: pts[(i + 1) % 4][1] }, bufferOf: "sym", bufferInst: "inst" })));
    add(s, { id: "inst", layerId: L, kind: "symbol", symbolId: "sym", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    // Seed inside the inner box: only the outer square is real geometry here.
    expect(roomArea({ x: 50, y: 50 }, s.doc, s.index.ctx)).toBe(100 * 100);
    const h = ok(execute(s, "draw.hatch", { at: [50, 50], id: "h" }));
    const hatch = s.doc.entities.find((e) => e.id === "h") as Extract<Entity, { kind: "polyline" }>;
    expect(h).toBeDefined();
    expect(hatch.points.length).toBe(4);
    expect(Math.max(...hatch.points.map((p) => p.x))).toBe(100);
  });
  test("hatch ignores text and guides", () => {
    const s = fresh();
    box(s);
    add(s, { id: "g", layerId: L, kind: "guide", point: { x: 50, y: 0 }, dir: { x: 0, y: 1 } } as Entity);
    expect(execute(s, "draw.hatch", { at: [50, 50], id: "h" }).ok).toBe(true);
    expect((s.doc.entities.find((e) => e.id === "h") as { points: unknown[] }).points.length).toBe(4);
  });
});

describe("registry commands", () => {
  test("draw.guide accepts a degree string", () => {
    const s = fresh();
    ok(execute(s, "draw.guide", { point: [0, 0], angle: "45°", id: "g" }));
    const g = s.doc.entities.find((e) => e.id === "g") as Extract<Entity, { kind: "guide" }>;
    expect(g.dir.x).toBeCloseTo(Math.SQRT1_2);
    expect(g.dir.y).toBeCloseTo(Math.SQRT1_2);
    ok(execute(s, "draw.guide", { point: [0, 0], angle: 90, id: "g2" }));
  });
  test("opening.add hingeFlip flips the new opening even when it lands before an existing one", () => {
    const s = fresh();
    ok(execute(s, "draw.wall", { id: "w", from: [0, 0], to: [6000, 0], thickness: 100, justify: "center" }));
    ok(execute(s, "opening.add", { wall: "w", symbol: "builtin:door-single", at: 4000, hingeFlip: false }));
    const wall = () => s.doc.entities.find((e) => e.id === "w") as Extract<Entity, { kind: "wall" }>;
    const first = wall().openings![0].id;
    ok(execute(s, "opening.add", { wall: "w", symbol: "builtin:door-single", at: 1000, hingeFlip: true }));
    const flips = new Map(wall().openings!.map((o) => [o.id, o.hingeFlip]));
    expect(wall().openings).toHaveLength(2);
    expect(flips.get(first)).toBe(false);
    expect([...flips].filter(([id]) => id !== first).map(([, f]) => f)).toEqual([true]);
  });
  test("audit flags a guide with NaN coordinates or no direction", () => {
    const s = fresh();
    add(s, { id: "g1", layerId: L, kind: "guide", point: { x: Number.NaN, y: 0 }, dir: { x: 1, y: 0 } } as Entity, { id: "g2", layerId: L, kind: "guide", point: { x: 0, y: 0 }, dir: { x: 0, y: 0 } } as Entity, { id: "g3", layerId: L, kind: "guide", point: { x: 0, y: 0 }, dir: { x: 1, y: 0 } } as Entity);
    const r = ok(execute(s, "audit"));
    expect(r.invalidBBox).toEqual(["g1", "g2"]);
    expect(r.ok).toBe(false);
  });
  test("purge keeps empty locked and frozen layers", () => {
    const s = fresh();
    const mk = (id: string, extra: object) => s.commit({ label: "l", ops: [{ op: "layer", before: null, after: { id, name: id, visible: true, locked: false, color: "#000", ...extra } as never, index: s.doc.layers.length }] });
    mk("lk", { locked: true });
    mk("fz", { frozen: true });
    mk("plain", {});
    const r = ok(execute(s, "purge"));
    expect(r.removedLayers).toEqual(["plain"]);
    expect(s.doc.layers.map((l) => l.id)).toEqual(expect.arrayContaining(["lk", "fz"]));
  });
  test("symbol.explode merges instance and child tags and groups", () => {
    const s = fresh();
    s.commit({ label: "sym", ops: [{ op: "symbolDef", before: null, after: { id: "d", name: "d", origin: { x: 0, y: 0 }, entities: [line("c", { tags: ["child", "both"], groups: ["cg"] })] } as SymbolDef, index: 0 }] });
    add(s, { id: "i", layerId: L, kind: "symbol", symbolId: "d", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, tags: ["inst", "both"], groups: ["ig"] } as Entity);
    const r = ok(execute(s, "symbol.explode", { ids: ["i"] }));
    const e = s.doc.entities.find((x) => x.id === r.created[0])!;
    expect([...(e.tags ?? [])].sort()).toEqual(["both", "child", "inst"]);
    expect(e.groups).toEqual(["ig", "cg"]);
  });
});

describe("in-app line syntax", () => {
  test("an inch mark inside a bracketed value does not open a quoted string", () => {
    const c = parseCall(`draw.line from=[0,0] to=[12'-6",0] id=a`)!;
    expect(c.args.id).toBe("a");
    expect(c.args.to).toBe(`[12'-6",0]`);
  });
  test("quoted strings still work after =, [, comma and colon", () => {
    expect(parseCall(`x.y text="a b" id=q`)!.args).toEqual({ text: "a b", id: "q" });
    expect(parseCall(`x.y ids=["a b", "c d"]`)!.args.ids).toEqual(["a b", "c d"]);
  });
});

describe("layout export clips text to its viewport", () => {
  const vp: PaperViewport = { id: "v", x: 10, y: 10, w: 20, h: 20, cx: 0, cy: 0, scale: 1 };
  const text = (x: number, y: number) => ({ t: "text" as const, pos: { x, y }, angle: 0, str: "HELLO WORLD", height: 4, align: "left" as const, color: "#000" });
  test("a text whose anchor is just outside but whose body overlaps is kept, with a clip", () => {
    const [m] = viewportMarks([text(-12, 0)], vp);
    expect(m).toMatchObject({ t: "text", clip: [10, 10, 20, 20] });
    expect(viewportMarks([text(-500, 0)], vp)).toHaveLength(0);
  });
  test("SVG wraps it in a clipPath and PDF in q ... re W n ... Q", () => {
    const marks = viewportMarks([text(-12, 0)], vp);
    const svg = exportSvg({ marks, bbox: null }, { scale: 1, sheet: { w: 100, h: 100 } });
    expect(svg).toMatch(/<clipPath id="vp0"><rect x="10" y="70" width="20" height="20"\/>/);
    expect(svg).toContain('<g clip-path="url(#vp0)">');
    const { pdf } = plotPaper({ marks, bbox: null }, { w: 100, h: 100 }, { scale: 1, paper: { w: 100, h: 100 } as never, landscape: false });
    expect(pdf).toMatch(/q\n[^\n]* re W n\n/);
  });
});
