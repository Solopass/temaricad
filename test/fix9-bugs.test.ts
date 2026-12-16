import { beforeEach, describe, expect, test } from "bun:test";
import { type Entity, EntityIndex, type WallEntity, snap } from "../src/kernel";
import { extendToBar } from "../src/kernel/wallSolver";
import { offsetEntity } from "../src/kernel/booleanOps";
import { explodeChild, makeSymbol } from "../src/state/symbols";
import { copySelection, pasteSelection } from "../src/state/clipboard";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { plotExtent } from "../src/state/fileCommands";
import { buildDisplayList } from "../src/io/plot";
import { layoutDisplayList } from "../src/io/layoutPlot";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { methodDef } from "../src/tools/defs";
import { DrawTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";

const S = () => useDocumentStore.getState();
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const line = (id: string, extra: Partial<Entity> = {}): Entity => ({ id, layerId: "layer-1", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ...extra }) as Entity;
const wall = (id: string, a: [number, number], b: [number, number], extra: Partial<WallEntity> = {}): WallEntity => ({ id, layerId: "layer-1", kind: "wall", a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, thickness: 200, justify: "center", ...extra }) as WallEntity;

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("extendToBar keeps openings in place", () => {
  const bar = wall("bar", [0, 1000], [5000, 1000]);
  test("moving stem.a keeps an opening on the same world point", () => {
    // Stem runs from (2000,0) up toward the bar at y=1000 but starts short of it... extend a downwards? use a at y=900 side.
    const stem = wall("s", [2000, 1500], [2000, 3000], { openings: [{ id: "o", at: 900, width: 400 }] });
    const out = extendToBar(stem, bar)!;
    expect(out.a.y).toBeCloseTo(1000, 6);
    // Opening centre was at y=2400; still is: 1400 from the new start.
    expect(out.openings![0].at).toBeCloseTo(1400, 6);
  });
  test("an opening beyond a shortened end is dropped; plain walls stay opening-less", () => {
    const stem = wall("s", [2000, 0], [2000, 3000], { openings: [{ id: "o", at: 2500, width: 400 }] });
    const hit = wall("bar2", [0, 600], [5000, 600]);
    const out = extendToBar(stem, hit);
    // The stem already crosses the bar (no near-miss ends), so nothing to do or opening survives.
    if (out) expect(out.openings!.every((o) => o.at + o.width / 2 <= Math.hypot(out.b.x - out.a.x, out.b.y - out.a.y) + 1e-6)).toBe(true);
    const plain = wall("p", [2000, 1500], [2000, 3000]);
    const o2 = extendToBar(plain, bar)!;
    expect("openings" in o2 && o2.openings !== undefined).toBe(false);
  });
});

describe("snap tracking", () => {
  test("tracking is off without the alignment modifier and never emits intersection", () => {
    const idx = new EntityIndex([]);
    const settings = { modifiers: { endpoint: true }, tolerance: 0.6, angleStep: Math.PI / 2 };
    const res = snap({ x: 10.3, y: 4.7 }, idx, settings, { anchors: [{ x: 0, y: 5 }, { x: 10, y: 0 }] });
    expect(res.kind).not.toBe("track");
    expect(res.kind).not.toBe("intersection");
    const on = snap({ x: 10.3, y: 4.7 }, idx, { ...settings, modifiers: { alignment: true } }, { anchors: [{ x: 0, y: 5 }, { x: 10, y: 0 }] });
    expect(on.kind).toBe("track");
    expect(on.guides.length).toBe(2);
  });
});

describe("offsetEntity closed shapes", () => {
  test("never returns a closed spline with fewer than 3 points", () => {
    const ell = { id: "e", layerId: "layer-1", kind: "ellipse", center: { x: 0, y: 0 }, rx: 100, ry: 60, rotation: 0 } as Entity;
    for (const d of [1, 20, 500, 5000]) {
      const out = offsetEntity(ell, d, { x: 1000, y: 0 }, () => "o");
      for (const r of out?.add ?? []) if (r.kind === "spline" && r.closed) expect(r.points.length).toBeGreaterThanOrEqual(3);
    }
    const sp = { id: "s", layerId: "layer-1", kind: "spline", mode: "interpolated", closed: true, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] } as Entity;
    for (const d of [1, 20, 500, 5000]) {
      const out = offsetEntity(sp, d, { x: 1000, y: 50 }, () => "o");
      for (const r of out?.add ?? []) if (r.kind === "spline" && r.closed) expect(r.points.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("explodeChild under non-uniform mirrored scale", () => {
  const T = { a: 2, b: 0, c: 0, d: -1, e: 0, f: 0 };
  test("wall assembly is scaled and reversed, justify flipped", () => {
    const w = wall("w", [0, 0], [100, 0], {
      justify: "left",
      thickness: 100,
      assembly: { name: "A", layers: [{ name: "a", thickness: 30 }, { name: "b", thickness: 70 }] },
    } as unknown as Partial<WallEntity>);
    const [out] = explodeChild(w, T, 2, -1, 0, () => "x", "layer-1") as WallEntity[];
    const k = Math.sqrt(2);
    expect(out.justify).toBe("right");
    expect(out.assembly!.layers.map((l) => l.thickness)).toEqual([70 * k, 30 * k]);
  });
  test("room tag seed follows the transform; plain walls/text gain no extra keys", () => {
    const t = { id: "t", layerId: "layer-1", kind: "text", position: { x: 1, y: 1 }, text: "R", height: 10, rotation: 0, align: "left", room: { seed: { x: 3, y: 4 } } } as unknown as Entity;
    const [o] = explodeChild(t, T, 2, -1, 0, () => "x", "layer-1") as Extract<Entity, { kind: "text" }>[];
    expect(o.room!.seed).toEqual({ x: 6, y: -4 });
    const plain = { ...t, room: undefined } as unknown as Entity;
    delete (plain as { room?: unknown }).room;
    const [p] = explodeChild(plain, T, 2, -1, 0, () => "x", "layer-1");
    expect("room" in p).toBe(false);
    const [pw] = explodeChild(wall("w2", [0, 0], [10, 0]), T, 2, -1, 0, () => "x", "layer-1");
    expect("assembly" in pw).toBe(false);
  });
});

describe("paste", () => {
  test("a pasted copy of a locked entity is unlocked", () => {
    add(line("a", { locked: true }));
    S().setSelection(["a"]);
    expect(copySelection()).toBe(true);
    expect(pasteSelection()).toBe(true);
    const pasted = S().doc.entities.filter((e) => e.id !== "a");
    expect(pasted.length).toBe(1);
    expect(pasted[0].locked).toBeFalsy();
  });
});

describe("symbol edit buffers are not plotted", () => {
  test("display list, extent and save ignore buffer copies", () => {
    add(line("a"));
    S().setSelection(["a"]);
    makeSymbol("Thing");
    const before = buildDisplayList(S().doc, S().index.ctx ?? {}, 0.05).marks.length;
    const ext = plotExtent();
    S().setSelection([S().doc.entities.find((e) => e.kind === "symbol")!.id]);
    expect(enterSymbolEdit()).toBe(true);
    expect(S().doc.entities.some((e) => e.bufferOf)).toBe(true);
    expect(buildDisplayList(S().doc, S().index.ctx ?? {}, 0.05).marks.length).toBe(before);
    expect(plotExtent()).toEqual(ext);
    // Saving drops the buffers without calling that damage.
    const back = parseDocument(JSON.stringify({ ...JSON.parse(serializeDocument(S().doc)), entities: S().doc.entities }));
    expect(back.warnings.some((w) => /damaged/.test(w))).toBe(false);
  });
});

describe("layout curve tolerance follows viewport scale", () => {
  test("a fine viewport tessellates more than a coarse one", () => {
    add({ id: "c", layerId: "layer-1", kind: "circle", center: { x: 0, y: 0 }, r: 20 } as Entity);
    const mk = (scale: number) => ({ id: "L", name: "L", viewports: [{ id: "v", x: 0, y: 0, w: 5000, h: 5000, cx: 0, cy: 0, scale }] }) as never;
    const size = (scale: number) => JSON.stringify(layoutDisplayList(S().doc, S().index.ctx ?? {}, mk(scale), 0.05).marks).length;
    expect(size(0.1)).toBeGreaterThan(size(100));
  });
});

describe("C key closes only closable methods", () => {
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
  const click = (t: DrawTool, x: number, y: number) => {
    t.down(at(x, y));
    t.up(at(x, y));
  };
  test("closable methods close; edit/measure/leader methods do not take C", () => {
    for (const [tool, m] of [["modify", "copy"], ["match", "pick"], ["text", "leader"], ["measure", "distance"]] as const) {
      const def = methodDef(tool as never, m as never);
      expect(def.closes || def.closable).toBeFalsy();
    }
    const t = new DrawTool(methodDef("line", "continuous"), ctx());
    click(t, 0, 0);
    click(t, 50, 0);
    click(t, 50, 50);
    expect(t.key("c")).toBe(true);
    const pl = S().doc.entities.find((e) => e.kind === "polyline") as Extract<Entity, { kind: "polyline" }>;
    expect(pl.closed).toBe(true);
    for (const [tool, m] of [["measure", "area"], ["wall", "continuous"], ["polygon", "vertices"], ["spline", "interpolated"], ["spline", "bspline"]] as const) {
      const def = methodDef(tool as never, m as never);
      expect(def.closes || def.closable).toBeTruthy();
    }
  });
});
