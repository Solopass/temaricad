import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DimensionEntity, Entity, SymbolDef } from "../src/kernel/types";
import { EntityIndex, snap, type Modifiers } from "../src/kernel";
import { extendTo } from "../src/kernel/booleanOps";
import { lengthenPolyline } from "../src/kernel/lengthen";
import { dimGeometry, STANDARDS } from "../src/kernel/dimensions";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { entityOk } from "../src/io/nativeJson";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { run } from "../src/cli/run";
import { explodeChild, makeSymbolPatch } from "../src/state/symbols";
import { scaling } from "../src/kernel/transform";
import { addLayout } from "../src/state/layouts";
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

describe("1. registry numeric bounds", () => {
  test("draw.spline rejects degree 0, -5 and 10 with bad_args, accepts 3", () => {
    const s = new Session();
    for (const degree of [0, -5, 10]) {
      const r = execute(s, "draw.spline", { points: [[0, 0], [10, 0], [20, 10], [30, 0], [40, 5]], degree });
      expect(r).toMatchObject({ ok: false, error: { code: "bad_args", details: { argument: "degree" } } });
    }
    expect(execute(s, "draw.spline", { points: [[0, 0], [10, 0], [20, 10], [30, 0], [40, 5]], degree: 3 })).toMatchObject({ ok: true });
  });
});

describe("2. extendTo on an arc", () => {
  const arc = (): Entity => ({ id: "a", layerId: L, kind: "arc", center: { x: 0, y: 0 }, r: 10, start: 0, end: Math.PI / 2 }) as Entity;
  test("a boundary crossing the drawn part does not shrink the arc", () => {
    // A short segment crossing the drawn part at 45 degrees only.
    const cross = line("b", 6, 6, 8, 8);
    expect(extendTo(arc(), { x: 0, y: 10 }, [cross])).toBeNull();
    expect(extendTo(arc(), { x: 10, y: 0 }, [cross])).toBeNull();
  });
  test("a boundary on the free extension still extends, in both directions", () => {
    // y = -5 hits the circle at angle -30deg (= 330deg) in the gap, beyond the start end.
    const atStart = extendTo(arc(), { x: 10, y: 0 }, [line("b", -20, -5, 20, -5)]);
    expect(atStart).not.toBeNull();
    const a = atStart!.replace[0] as Extract<Entity, { kind: "arc" }>;
    expect(a.start).toBeCloseTo((Math.PI * 2) - Math.asin(0.5), 6);
    // x = -5 hits at 120deg, beyond the end.
    const atEnd = extendTo(arc(), { x: 0, y: 10 }, [line("c", -5, -20, -5, 20)]);
    expect(atEnd).not.toBeNull();
    expect((atEnd!.replace[0] as Extract<Entity, { kind: "arc" }>).end).toBeCloseTo((Math.PI * 2) / 3, 6);
  });
});

describe("3. lengthenPolyline with a short bulges array", () => {
  test("produces a dense numeric bulges array accepted by entityOk", () => {
    const p = { id: "p", layerId: L, kind: "polyline", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 5 }, { x: 30, y: 5 }], bulges: [0, 0, 0.3] } as unknown as Entity;
    const r = lengthenPolyline(p as never, "end", "delta", 2) as { bulges?: unknown[] } | null;
    expect(r).not.toBeNull();
    expect(r!.bulges!.length).toBe(4);
    expect(r!.bulges!.every((x) => typeof x === "number")).toBe(true);
    expect(entityOk(JSON.parse(JSON.stringify(r)))).toBe(true);
    const short = { ...p, bulges: [0.2] } as never;
    const r2 = lengthenPolyline(short, "start", "delta", 2) as { bulges?: unknown[] } | null;
    if (r2?.bulges) expect(r2.bulges.every((x) => typeof x === "number")).toBe(true);
  });
});

describe("4. alignment vs track priority", () => {
  const mods = { alignment: true } as Partial<Modifiers> as Modifiers;
  test("an alignment crossing with geometry beats a bare tracking ray", () => {
    const idx = new EntityIndex([line("h", -50, 10, 50, 10)]);
    const r = snap({ x: 5.2, y: 9.9 }, idx, { modifiers: mods, tolerance: 0.6, angleStep: Math.PI / 2 }, { anchors: [{ x: 5, y: 0 }] });
    expect(r.kind).toBe("alignment");
    expect(r.point.x).toBeCloseTo(5, 9);
    expect(r.point.y).toBeCloseTo(10, 9);
    expect(r.entityIds).toEqual(["h"]);
  });
  test("a two-guide alignment point from `from` plus an anchor wins", () => {
    const idx = new EntityIndex([]);
    const r = snap({ x: 10.3, y: 4.7 }, idx, { modifiers: mods, tolerance: 0.6, angleStep: Math.PI / 2 }, { anchors: [{ x: 0, y: 5 }], from: { x: 10, y: 0 } });
    expect(r.point.x).toBeCloseTo(10, 9);
    expect(r.point.y).toBeCloseTo(5, 9);
    expect(r.guides.length).toBe(2);
  });
});

describe("5. DXF string codes and closed curves", () => {
  const rt = (entities: Entity[]) => {
    const doc = newDocument();
    doc.entities = entities.map((e) => ({ ...e, layerId: doc.layers[0].id }));
    return importDxf(exportDxf(doc, { units: "mm" } as never), { units: "mm" }).doc.entities;
  };
  test("a room name whose 200-char XDATA chunk ends on a space survives", () => {
    for (const name of ["a ".repeat(150), "b" + "a ".repeat(150)]) {
      const room = { id: "r", layerId: "", kind: "text", position: { x: 0, y: 0 }, text: `${name}\n1 m²`, height: 3, rotation: 0, align: "left", room: { name, seed: { x: 1, y: 1 }, showArea: true, area: 1000000 } } as Entity;
      const back = rt([room]);
      expect((back[0] as Extract<Entity, { kind: "text" }>).room?.name).toBe(name);
    }
  });
  test("TEXT keeps trailing spaces", () => {
    const t = { id: "t", layerId: "", kind: "text", position: { x: 0, y: 0 }, text: "ab  ", height: 3, rotation: 0, align: "left" } as Entity;
    expect((rt([t])[0] as Extract<Entity, { kind: "text" }>).text).toBe("ab  ");
  });
  test("a closed spline and a full ellipse come back closed, without a duplicate vertex", () => {
    const sp = { id: "s", layerId: "", kind: "spline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], mode: "interpolated", closed: true } as unknown as Entity;
    const el = { id: "e", layerId: "", kind: "ellipse", center: { x: 0, y: 0 }, rx: 10, ry: 5, rotation: 0 } as Entity;
    const doc = newDocument();
    doc.entities = [sp, el].map((e) => ({ ...e, layerId: doc.layers[0].id }));
    const dxf = exportDxf(doc, { units: "mm" } as never);
    const back = importDxf(dxf, { units: "mm" }).doc.entities;
    for (const e of back) {
      const pts = (e as { points?: { x: number; y: number }[] }).points;
      if (pts && (e as { closed?: boolean }).closed) expect(Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y)).toBeGreaterThan(1e-6);
    }
    expect(back.some((e) => (e as { closed?: boolean }).closed)).toBe(true);
    expect(back.filter((e) => (e as { closed?: boolean }).closed).length).toBe(1);
    expect(back.find((e) => e.kind === "ellipse")).toMatchObject({ rx: expect.closeTo(10, 5), ry: expect.closeTo(5, 5) });
    expect(back.find((e) => e.kind === "ellipse")).not.toHaveProperty("start");
  });
});

describe("6. symbols", () => {
  test("makeSymbolPatch strips locked too", () => {
    add(line("a", 0, 0, 10, 0, { locked: true, groups: ["g"], bufferOf: "s", bufferInst: "i" } as Partial<Entity>));
    const made = makeSymbolPatch(S().doc, S().index, ["a"], "X")!;
    const def = (made.patch.ops[0] as { after: SymbolDef }).after;
    const e = def.entities[0];
    expect([e.locked, e.groups, e.bufferOf, e.bufferInst]).toEqual([undefined, undefined, undefined, undefined]);
  });
  test("explodeChild flips doubleLine justify under a mirror, not under a plain scale", () => {
    const dl = { id: "d", layerId: L, kind: "doubleLine", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, width: 2, justify: "left" } as Entity;
    const ex = (sx: number, sy: number) => {
      const r = explodeChild(dl, scaling(sx, sy), sx, sy, 0, () => "n", L, 0, { doc: S().doc });
      return (r[0] as Extract<Entity, { kind: "doubleLine" }>).justify;
    };
    expect(ex(2, -1)).toBe("right");
    expect(ex(-2, 1)).toBe("right");
    expect(ex(2, 1)).toBe("left");
    expect(ex(-2, -1)).toBe("left");
  });
});

describe("7. viewport.delete and default names", () => {
  test("the last viewport of a layout cannot be deleted", () => {
    const s = new Session();
    execute(s, "layout.add", {});
    const l = s.doc.layouts![0];
    expect(l.viewports.length).toBeGreaterThan(0);
    for (const vp of l.viewports.slice(1)) expect(execute(s, "viewport.delete", { layout: l.id, viewport: vp.id })).toMatchObject({ ok: true });
    const last = s.doc.layouts![0].viewports[0];
    expect(execute(s, "viewport.delete", { layout: l.id, viewport: last.id })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(s.doc.layouts![0].viewports.length).toBe(1);
  });
  test("layer.add and layout.add pick a free default name after deleting an earlier one", () => {
    const s = new Session();
    execute(s, "layer.add", {});
    execute(s, "layer.add", {});
    const names = () => s.doc.layers.map((x) => x.name);
    const first = s.doc.layers.find((x) => x.name === "Layer 2");
    expect(first).toBeDefined();
    execute(s, "layer.delete", { layer: "Layer 2" });
    expect(execute(s, "layer.add", {})).toMatchObject({ ok: true });
    expect(new Set(names()).size).toBe(names().length);

    execute(s, "layout.add", {});
    execute(s, "layout.add", {});
    execute(s, "layout.delete", { layout: "Layout 1" });
    expect(execute(s, "layout.add", {})).toMatchObject({ ok: true });
    const ln = s.doc.layouts!.map((x) => x.name);
    expect(new Set(ln).size).toBe(ln.length);
  });
  test("addLayout (UI) picks a free name", () => {
    addLayout();
    addLayout();
    const first = S().doc.layouts![0];
    S().commit({ label: "del", ops: [{ op: "layouts", before: S().doc.layouts, after: S().doc.layouts!.slice(1) } as never] });
    expect(first).toBeDefined();
    addLayout();
    const names = S().doc.layouts!.map((x) => x.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("8. CLI journal and batch", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tcad-audit-"));
  });
  const f = (n: string) => join(dir, n);
  test("a file with a matching journal is not dirty", () => {
    run(["new", f("a.tcad"), "--units", "mm"]);
    run(["draw.line", f("a.tcad"), "--from", "0,0", "--to", "10,0"]);
    const r = JSON.parse(run(["doc.info", f("a.tcad")]).stdout);
    expect(r.data.dirty).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
  test("batch rejects non-object args and non-object lines with bad_args, exit 2", () => {
    run(["new", f("b.tcad"), "--units", "mm"]);
    for (const bad of ['{"command":"doc.info","args":[1]}', '{"command":"doc.info","args":"x"}', "[1]", "null"]) {
      const r = run(["batch", f("b.tcad")], { stdin: () => bad });
      expect(r.code).toBe(2);
      expect(JSON.parse(r.stdout).error.code).toBe("bad_args");
    }
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("9. SelectTool translation grips keep dimensions attached", () => {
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
  const dim = (refs: [string, string][], pts: { x: number; y: number }[]): DimensionEntity => ({ id: "dim", layerId: L, kind: "dimension", dimType: "horizontal", points: pts, refs: refs.map(([entityId, handle]) => ({ entityId, handle })), linePoint: { x: 0, y: 20 } });
  const value = () => dimGeometry(S().doc.entities.find((e) => e.id === "dim") as DimensionEntity, 1, STANDARDS.ANSI, "mm").value;

  test("dragging a circle's center keeps its diameter dimension", () => {
    add({ id: "c", layerId: L, kind: "circle", center: { x: 0, y: 0 }, r: 5 } as Entity, dim([["c", "quad:2"], ["c", "quad:0"]], [{ x: -5, y: 0 }, { x: 5, y: 0 }]));
    S().setSelection(["c"]);
    const t = new SelectTool(ctx());
    t.down(at(0, 0));
    t.move(at(20, 10, 900, 900));
    t.up(at(20, 10, 900, 900));
    const c = S().doc.entities.find((e) => e.id === "c") as Extract<Entity, { kind: "circle" }>;
    expect(c.center).toEqual({ x: 20, y: 10 });
    const d = S().doc.entities.find((e) => e.id === "dim") as DimensionEntity;
    expect(d.refs.every(Boolean)).toBe(true);
    expect(value()).toBeCloseTo(10, 6);
  });
  test("dragging a line's midpoint keeps its length dimension", () => {
    add(line("l", 0, 0, 10, 0), dim([["l", "a"], ["l", "b"]], [{ x: 0, y: 0 }, { x: 10, y: 0 }]));
    S().setSelection(["l"]);
    const t = new SelectTool(ctx());
    t.down(at(5, 0));
    t.move(at(8, 6, 900, 900));
    t.up(at(8, 6, 900, 900));
    const d = S().doc.entities.find((e) => e.id === "dim") as DimensionEntity;
    expect(d.refs.every(Boolean)).toBe(true);
    expect(value()).toBeCloseTo(10, 6);
  });
});
