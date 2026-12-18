// Regressions for audit passes 7 to 10: symbol-edit cycles through wall openings, draw.text escapes,
// wall assembly fills, DXF opening widths and long XDATA, hatch spline edges, grid broadphase,
// large-circle intersections, cyclic symbol paste, partial symbol edit, fillet pieces, DXF merge built-ins.
import { beforeEach, describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { entityOk } from "../src/io/nativeJson";
import { circleCircle } from "../src/kernel/intersections";
import { splitAllSegments } from "../src/kernel/regionOps";
import { fillet } from "../src/kernel/booleanOps";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import type { CadDocument, Entity, SymbolDef, WallEntity } from "../src/kernel/types";
import { copySelection, pasteSelection } from "../src/state/clipboard";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { mergeDxfPatch } from "../src/state/dxfMerge";
import { useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
const dxf = (entities: (string | number)[]) => [section("HEADER", 9, "$INSUNITS", 70, 4), section("ENTITIES", ...entities), raw(0, "EOF")].join("\n");
const inst = (id: string, symbolId: string, layerId: string, extra: Partial<Extract<Entity, { kind: "symbol" }>> = {}): Entity =>
  ({ id, layerId, kind: "symbol", symbolId, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, ...extra }) as Entity;

describe("draw commands", () => {
  test("draw.text rejects text that is only escapes for whitespace", () => {
    const s = new Session(newDocument());
    const r = execute(s, "draw.text", { text: "\\n", at: [0, 0] });
    expect(r.ok).toBe(false);
    expect(execute(s, "draw.text", { text: "a\\nb", at: [0, 0] }).ok).toBe(true);
  });

  test("draw.add refuses a wall whose door nests the symbol being edited in place", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    const door = BUILTIN_SYMBOLS.find((b) => b.id === "builtin:door-single")!;
    const def: SymbolDef = { id: "s-door", name: "My door", origin: { x: 0, y: 0 }, opening: { width: 900 }, entities: [...door.entities] };
    doc.symbols.push(def);
    doc.entities.push(inst("i", "s-door", L));
    const s = new Session(doc);
    s.doc.entities.push({ id: "buf", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, bufferOf: "s-door", bufferInst: "i" } as Entity);
    const r = execute(s, "draw.add", { entity: { kind: "wall", a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 100, openings: [{ id: "o", at: 1500, width: 900, symbolId: "s-door" }] } });
    expect(r.ok).toBe(false);
  });
});

describe("wall assembly fills", () => {
  test("an assembly with an unknown fill pattern name is dropped, a known one kept", () => {
    const wall = (fill: string) => ({ id: "w", layerId: "l", kind: "wall", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, thickness: 1, justify: "center", assembly: { name: "A", layers: [{ name: "x", thickness: 1, fill }] } }) as unknown as WallEntity;
    const bad = wall("no-such-pattern");
    expect(entityOk(bad)).toBe(true);
    expect(bad.assembly).toBeUndefined();
    const good = wall("solid");
    expect(entityOk(good)).toBe(true);
    expect(good.assembly?.layers[0].fill).toBe("solid");
  });
});

describe("DXF round trips", () => {
  test("an edited built-in door keeps its opening width", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    const door = BUILTIN_SYMBOLS.find((b) => b.id === "builtin:door-single")!;
    // Same content as the built-in but edited: one more line.
    doc.symbols.push({ ...door, entities: [...door.entities, { id: "extra", layerId: "", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 10 } } as Entity] });
    doc.entities.push({ id: "w", layerId: L, kind: "wall", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 150, justify: "center", openings: [{ id: "o", at: 2000, width: 1200, symbolId: "builtin:door-single" }] } as WallEntity);
    const back = importDxf(exportDxf(doc, {})).doc;
    const wall = back.entities.find((e) => e.kind === "wall") as WallEntity;
    const def = back.symbols.find((x) => x.id === wall.openings![0].symbolId)!;
    expect(def.opening?.width).toBeCloseTo(door.opening!.width, 6);
  });

  test("a built-in copy with its keys in another order still exports by name", () => {
    const doc = newDocument();
    const door = BUILTIN_SYMBOLS.find((b) => b.id === "builtin:door-single")!;
    const reordered = Object.fromEntries(Object.entries(door).reverse()) as unknown as SymbolDef;
    doc.symbols.push(reordered);
    doc.entities.push({ id: "w", layerId: doc.layers[0].id, kind: "wall", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 150, justify: "center", openings: [{ id: "o", at: 2000, width: 900, symbolId: door.id }] } as WallEntity);
    const back = importDxf(exportDxf(doc, {})).doc;
    expect((back.entities.find((e) => e.kind === "wall") as WallEntity).openings![0].symbolId).toBe(door.id);
  });

  test("long tag lists and dimension texts survive in 200-character XDATA pieces", () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    const tags = Array.from({ length: 60 }, (_, i) => `tag-number-${i}`);
    doc.entities.push({ id: "a", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, tags } as Entity);
    const out = exportDxf(doc, {});
    for (const l of out.split(/\r?\n/)) expect(l.length).toBeLessThanOrEqual(255);
    const back = importDxf(out).doc;
    expect(back.entities.find((e) => e.kind === "line")?.tags).toEqual(tags);
  });

  test("a hatch spline edge with zero fit points keeps the edges after it", () => {
    const hatch = [
      0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, 92, 1, 93, 3,
      72, 4, 94, 2, 73, 0, 74, 0, 95, 6, 96, 3, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 10, 0, 20, 0, 10, 5, 20, 8, 10, 10, 20, 0, 97, 0,
      72, 1, 10, 10, 20, 0, 11, 10, 21, -10,
      72, 1, 10, 10, 20, -10, 11, 0, 21, 0,
      97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0,
    ];
    const r = importDxf(dxf(hatch));
    const pts = (r.doc.entities[0] as Extract<Entity, { kind: "polygon" }>).points;
    expect(pts.length).toBeGreaterThan(6);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(4, 1);
    expect(Math.min(...pts.map((p) => p.y))).toBeCloseTo(-10, 6);
  });

  test("a hatch hole touching its outline at its first vertex stays a hole", () => {
    // Outer 0..100 square; hole is a triangle whose first vertex lies on the outer's bottom edge.
    const loop = (pts: number[][]) => [92, 1, 93, pts.length, ...pts.flatMap(([x, y], i) => { const [nx, ny] = pts[(i + 1) % pts.length]; return [72, 1, 10, x, 20, y, 11, nx, 21, ny]; }), 97, 0];
    const hatch = [0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 2, ...loop([[0, 0], [100, 0], [100, 100], [0, 100]]), ...loop([[50, 0], [70, 40], [30, 40]]), 75, 0, 76, 1, 98, 1, 10, 0, 20, 0];
    const r = importDxf(dxf(hatch));
    const solids = r.doc.entities;
    expect(solids.length).toBe(1);
    expect((solids[0] as Extract<Entity, { kind: "polyline" }>).holes?.length).toBe(1);
  });
});

describe("splitAllSegments", () => {
  test("a long diagonal among many short segments splits the same as brute force", () => {
    const segs: [{ x: number; y: number }, { x: number; y: number }][] = [];
    for (let i = 0; i < 400; i++) segs.push([{ x: i * 25, y: (i * 25) - 0.5 }, { x: i * 25 + 0.2, y: i * 25 + 0.5 }]);
    segs.push([{ x: -1, y: -1 }, { x: 10000, y: 10000 }]);
    const t0 = performance.now();
    const out = splitAllSegments(segs);
    expect(performance.now() - t0).toBeLessThan(2000);
    // The diagonal crosses every short tick once: 400 cuts -> 401 pieces, plus 2 pieces per tick.
    expect(out.length).toBe(401 + 800);
  });
});

describe("circleCircle on big circles", () => {
  test("two crossings 0.02 mm apart stay two points; a true tangent is one", () => {
    const R = 100000;
    // Circles of radius R whose centres are 2R - δ apart cross with half-chord h ≈ sqrt(R·δ).
    const h = 0.01;
    const d = 2 * Math.sqrt(R * R - h * h);
    expect(circleCircle({ x: 0, y: 0 }, R, { x: d, y: 0 }, R).length).toBe(2);
    expect(circleCircle({ x: 0, y: 0 }, R, { x: 2 * R, y: 0 }, R).length).toBe(1);
  });
});

describe("store-level fixes", () => {
  let L: string;
  beforeEach(() => {
    const doc = newDocument();
    doc.layers[0].scale = 1;
    L = doc.layers[0].id;
    S().load(doc);
  });

  test("pasting a cyclic pair that collides with an existing id remaps the back-edge", () => {
    const a: SymbolDef = { id: "a", name: "A", origin: { x: 0, y: 0 }, entities: [{ id: "c1", layerId: "", kind: "circle", center: { x: 0, y: 0 }, r: 1 } as Entity, inst("n1", "b", "")] };
    const b: SymbolDef = { id: "b", name: "B", origin: { x: 0, y: 0 }, entities: [inst("n2", "a", "")] };
    S().load({ ...S().doc, symbols: [a, b], entities: [inst("i", "a", L)] });
    S().setSelection(["i"]);
    expect(copySelection()).toBe(true);
    const other: SymbolDef = { id: "a", name: "Other", origin: { x: 0, y: 0 }, entities: [{ id: "z", layerId: "", kind: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 9 } } as Entity] };
    S().load({ ...newDocument(), symbols: [other] });
    expect(pasteSelection()).toBe(true);
    const syms = S().doc.symbols;
    const newA = syms.find((x) => x.name === "A")!;
    const newB = syms.find((x) => x.name === "B")!;
    expect(newA.id).not.toBe("a");
    expect((newB.entities[0] as Extract<Entity, { kind: "symbol" }>).symbolId).toBe(newA.id);
  });

  test("editing in place is refused when a nested symbol can't be shown, so its reference isn't lost", () => {
    const def: SymbolDef = { id: "s", name: "S", origin: { x: 0, y: 0 }, entities: [{ id: "l", layerId: "", kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 } } as Entity, inst("m", "missing", "")] };
    S().load({ ...S().doc, symbols: [def], entities: [inst("i", "s", L, { scaleX: 2, scaleY: 1 })] });
    S().setSelection(["i"]);
    expect(enterSymbolEdit()).toBe(false);
    expect(S().doc.symbols[0].entities.length).toBe(2);
  });

  test("a fillet arc takes no fill and no group from the first line", () => {
    const a = { id: "a", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, groups: ["g"], style: { fill: "solid", color: "#ff0000" } } as Entity;
    const b = { id: "b", layerId: L, kind: "line", a: { x: 10, y: 0 }, b: { x: 10, y: 10 } } as Entity;
    let n = 0;
    const r = fillet(a, { x: 5, y: 0 }, b, { x: 10, y: 5 }, 2, "both", () => `n${n++}`)!;
    const arc = r.add.find((e) => e.kind === "arc")!;
    expect(arc.style?.fill).toBeUndefined();
    expect(arc.style?.color).toBe("#ff0000");
    expect(arc.groups).toBeUndefined();
  });

  test("a DXF merge brings in the built-in doors its walls use", () => {
    const src: CadDocument = newDocument();
    src.entities.push({ id: "w", layerId: src.layers[0].id, kind: "wall", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 150, justify: "center", openings: [{ id: "o", at: 2000, width: 900, symbolId: "builtin:door-single" }] } as WallEntity);
    const imported = importDxf(exportDxf(src, {})).doc;
    const m = mergeDxfPatch(S().doc, imported, "X");
    S().commit(m.patch);
    expect(S().doc.symbols.some((x) => x.id === "builtin:door-single")).toBe(true);
  });
});
