import { beforeEach, describe, expect, test } from "bun:test";
import { importDxf } from "../src/io/dxfCodec";
import type { Entity, WallEntity } from "../src/kernel/types";
import { moveHandle } from "../src/kernel/handles";
import { Session } from "../src/api/session";
import { execute } from "../src/api/commands";
import { describeSelection } from "../src/state/inspect";
import { placeSymbolPatch } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { pidAlive } from "../src/cli/live";

const S = () => useDocumentStore.getState();
const dxf = (ents: (string | number)[]) => ["0", "SECTION", "2", "ENTITIES", ...ents, "0", "ENDSEC", "0", "EOF"].join("\n");
const imp = (ents: (string | number)[]) => importDxf(dxf(ents), { units: "mm" });
const FLIP = [210, 0, 220, 0, 230, -1];

beforeEach(() => S().load({ ...newDocument(), units: "mm" }));

describe("DXF extrusion -Z: WCS entities are not mirrored", () => {
  test("LINE keeps its WCS endpoints", () => {
    const l = imp([0, "LINE", 8, "0", 10, 10, 20, 5, 11, 30, 21, 7, ...FLIP]).doc.entities[0] as Extract<Entity, { kind: "line" }>;
    expect(l.a).toEqual({ x: 10, y: 5 });
    expect(l.b).toEqual({ x: 30, y: 7 });
  });
  test("ARC (OCS) is still mirrored", () => {
    const a = imp([0, "ARC", 8, "0", 10, 5, 20, 0, 40, 1, 50, 0, 51, 90, ...FLIP]).doc.entities[0] as Extract<Entity, { kind: "arc" }>;
    expect(a.center.x).toBeCloseTo(-5);
  });
  test("ELLIPSE keeps centre and major axis, and only reverses its sweep", () => {
    const e = imp([0, "ELLIPSE", 8, "0", 10, 10, 20, 5, 11, 20, 21, 0, 40, 0.5, 41, 0, 42, Math.PI / 2, ...FLIP]).doc.entities[0] as Extract<Entity, { kind: "ellipse" }>;
    expect(e.center).toEqual({ x: 10, y: 5 });
    expect(e.rx).toBeCloseTo(20);
    expect(e.rotation).toBeCloseTo(0);
    expect(e.start).toBeCloseTo(2 * Math.PI - Math.PI / 2);
    expect(e.end).toBeCloseTo(0);
  });
  test("SPLINE, XLINE, MTEXT, LEADER, 3DFACE and a 3D POLYLINE stay in WCS", () => {
    const r = imp([
      0, "SPLINE", 8, "0", 70, 8, 71, 1, 10, 10, 20, 1, 10, 20, 20, 2, ...FLIP,
      0, "XLINE", 8, "0", 10, 10, 20, 0, 11, 1, 21, 1, ...FLIP,
      0, "MTEXT", 8, "0", 10, 50, 20, 60, 40, 2, 11, 1, 21, 0, 1, "Hi", ...FLIP,
      0, "LEADER", 8, "0", 71, 1, 10, 7, 20, 8, 10, 9, 20, 10, ...FLIP,
      0, "3DFACE", 8, "0", 10, 0, 20, 0, 11, 4, 21, 0, 12, 4, 22, 4, 13, 4, 23, 4, ...FLIP,
      0, "POLYLINE", 8, "0", 66, 1, 70, 8, 0, "VERTEX", 8, "0", 10, 3, 20, 1, 70, 32, 0, "VERTEX", 8, "0", 10, 6, 20, 2, 70, 32, 0, "SEQEND",
    ]).doc.entities;
    const [sp, xl, tx, ld, fc, pl] = r as any[];
    expect(sp.points[0].x).toBe(10);
    expect(xl.point.x).toBe(10);
    expect(xl.dir.x).toBe(1);
    expect(tx.position.x).toBeCloseTo(50);
    expect(tx.rotation).toBeCloseTo(0);
    expect(ld.points[0].x).toBe(7);
    expect(fc.points[1].x).toBe(4);
    expect(pl.points[0].x).toBe(3);
  });
  test("DIMENSION points are WCS", () => {
    const d = imp([0, "DIMENSION", 8, "0", 70, 1, 10, 50, 20, 20, 13, 0, 23, 0, 14, 100, 24, 0, ...FLIP]).doc.entities[0] as any;
    expect(d.points[1].x).toBe(100);
    expect(d.linePoint.x).toBe(50);
  });
});

describe("VIEWPORT target plus DCS centre", () => {
  const vp = (extra: (string | number)[]) => imp([0, "VIEWPORT", 8, "0", 67, 1, 410, "A", 10, 100, 20, 80, 40, 200, 41, 120, 69, 2, 45, 6000, ...extra]).doc.layouts![0].viewports[0];
  test("12=0 beside a real target", () => expect([vp([12, 0, 22, 0, 17, 5000, 27, 3000]).cx, vp([12, 0, 22, 0, 17, 5000, 27, 3000]).cy]).toEqual([5000, 3000]));
  test("centre only", () => expect(vp([12, 4000, 22, 2000]).cx).toBe(4000));
  test("target only", () => expect(vp([17, 5000, 27, 3000]).cy).toBe(3000));
});

describe("MTEXT \\p paragraph formatting", () => {
  test("is stripped, not turned into a line break", () => {
    const t = imp([0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 2, 1, "{\\pxql;LIVING ROOM\\P12'-0\"}"]).doc.entities[0] as any;
    expect(t.text).toBe("LIVING ROOM\n12'-0\"");
  });
});

describe("opening swing on a justified wall", () => {
  const wall = (): WallEntity => ({ id: "w", layerId: "layer-1", kind: "wall", a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 200, justify: "left" } as WallEntity);
  test("placeSymbolPatch judges from the band centre (y = 100)", () => {
    for (const [y, want] of [[20, true], [180, false]] as const) {
      S().load({ ...newDocument(), entities: [wall()] });
      S().commit(placeSymbolPatch(S().doc, "builtin:door-single", { x: 1500, y }, 1, 0, wall(), "layer-1")!);
      const o = (S().doc.entities[0] as WallEntity).openings![0];
      expect(o.swingFlip).toBe(want);
      // the swing grip would give the same answer
      const again = moveHandle(S().doc.entities[0] as WallEntity, `open:${o.id}:swing`, { x: 1500, y }) as WallEntity;
      expect(!!again.openings![0].swingFlip).toBe(want);
    }
  });
  test("opening.add honours swingFlip on a left-justified wall", () => {
    for (const flip of [false, true]) {
      const s = new Session({ ...newDocument(), units: "mm", entities: [wall()] });
      execute(s, "opening.add", { wall: "w", symbol: "builtin:door-single", at: 1500, swingFlip: flip });
      expect(!!(s.doc.entities[0] as WallEntity).openings![0].swingFlip).toBe(flip);
    }
  });
});

describe("Get Info angle tolerance", () => {
  test("moving a rotated rect keeps its exact rotation", () => {
    const r: Entity = { id: "r", layerId: "layer-1", kind: "rect", center: { x: 0, y: 0 }, width: 100, height: 50, rotation: 1, cornerRadius: 0 };
    S().load({ ...newDocument(), units: "mm", entities: [r] });
    S().setSelection(["r"]);
    const info = describeSelection()!;
    const shown = (+((1 * 180) / Math.PI).toFixed(4) * Math.PI) / 180; // what the dialog hands back
    info.apply({ x: 10, y: 20, w: 100, h: 50, a: shown, c: 0 });
    expect((S().doc.entities[0] as any).rotation).toBe(1);
    expect((S().doc.entities[0] as any).center).toEqual({ x: 10, y: 20 });
  });
});

describe("pidAlive", () => {
  test("rejects pids that are not one process", () => {
    for (const p of [0, -1, NaN, 1.5]) expect(pidAlive(p)).toBe(false);
    expect(pidAlive(process.pid)).toBe(true);
  });
});
