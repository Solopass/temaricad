// Sixth-pass fixes: grip-dragged dimension handles, hidden/frozen walls, degenerate fillets,
// pinched region islands, PDF colours, and dimension-text edits across a reload.
import { beforeEach, describe, expect, test } from "bun:test";
import type { DimensionEntity, Entity } from "../src/kernel/types";
import { fillet } from "../src/kernel/booleanOps";
import { findEnclosedRegionWithHoles } from "../src/kernel/regionOps";
import { moveHandle } from "../src/kernel/handles";
import { plotPdf } from "../src/io/pdfPlotter";
import { setHost } from "../src/api/host";
import { editDimensionText } from "../src/state/dimEdit";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const L = "layer-1";
const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
const get = (id: string) => S().doc.entities.find((e) => e.id === id)!;
const dim = (id: string, refs: [string, string][], pts: { x: number; y: number }[]): DimensionEntity =>
  ({ id, layerId: L, kind: "dimension", dimType: "horizontal", points: pts, refs: refs.map(([entityId, handle]) => ({ entityId, handle })), linePoint: { x: 0, y: 30 } }) as DimensionEntity;
const wall = (id: string, ax: number, ay: number, bx: number, by: number, layerId = L): Entity =>
  ({ id, layerId, kind: "wall", a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 2, justify: "center" }) as Entity;

beforeEach(() => {
  const doc = newDocument();
  doc.units = "mm";
  S().load(doc);
});

describe("grip drags keep dimensions attached", () => {
  test("circle: dragging quad:1 keeps the radius dimension on quad:0", () => {
    const c = { id: "c", layerId: L, kind: "circle", center: { x: 0, y: 0 }, r: 10 } as Entity;
    add(c, dim("d", [["c", "center"], ["c", "quad:0"]], [{ x: 0, y: 0 }, { x: 10, y: 0 }]));
    const after = moveHandle(c, "quad:1", { x: 0, y: 20 });
    S().commit({ label: "grip", ops: [{ op: "replace", before: c, after, grip: { handle: "quad:1", to: { x: 0, y: 20 } } }] });
    const d = get("d") as DimensionEntity;
    expect(d.refs.every(Boolean)).toBe(true);
    expect(d.points[1].x).toBeCloseTo(20, 6);
  });
  test("wall: dragging grip b keeps a dimension on corner:b1", () => {
    const w = wall("w", 0, 0, 100, 0);
    add(w, dim("d", [["w", "corner:a1"], ["w", "corner:b1"]], [{ x: 0, y: 1 }, { x: 100, y: 1 }]));
    const after = moveHandle(w, "b", { x: 150, y: 0 });
    S().commit({ label: "grip", ops: [{ op: "replace", before: w, after, grip: { handle: "b", to: { x: 150, y: 0 } } }] });
    const d = get("d") as DimensionEntity;
    expect(d.refs.every(Boolean)).toBe(true);
    expect(d.points[1].x).toBeCloseTo(150, 6);
  });
});

describe("hidden and frozen walls leave the junctions", () => {
  const faceXs = (id: string) => {
    const p = S().index.ctx!.wallPrims!.get(id)!.prims.filter((q) => q.t === "seg") as { a: { x: number; y: number }; b: { x: number; y: number } }[];
    return p.length;
  };
  const setLayer = (patch: object) => {
    const before = S().doc.layers.find((l) => l.id === "L2")!;
    S().commit({ label: "layer", ops: [{ op: "layer", before, after: { ...before, ...patch }, index: S().doc.layers.indexOf(before) }] });
  };
  beforeEach(() => {
    S().commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id: "L2", name: "Two", visible: true, locked: false }, index: S().doc.layers.length } as never] });
    add(wall("h", -10, 0, 10, 0), wall("v", 0, -10, 0, 10, "L2"));
  });
  for (const [name, patch, undo] of [["hiding", { visible: false }, { visible: true }], ["freezing", { frozen: true }, { frozen: false }]] as const) {
    test(`${name} the crossing wall's layer removes the gap, and restoring brings it back`, () => {
      const withGap = faceXs("h");
      setLayer(patch);
      expect(faceXs("h")).toBeLessThan(withGap);
      setLayer(undo);
      expect(faceXs("h")).toBe(withGap);
    });
  }
});

describe("fillet", () => {
  test("a circle and its tangent line never give a zero-length (full circle) arc", () => {
    const circle = { id: "c", layerId: L, kind: "circle", center: { x: 0, y: 0 }, r: 10 } as Entity;
    const line = { id: "l", layerId: L, kind: "line", a: { x: -50, y: 10 }, b: { x: 50, y: 10 } } as Entity;
    let n = 0;
    const res = fillet(circle, { x: 0, y: 10 }, line, { x: 5, y: 10 }, 5, "none", () => `n${n++}`);
    for (const a of res?.add ?? []) if (a.kind === "arc") expect(a.start).not.toBe(a.end);
  });
});

describe("region islands", () => {
  test("two inner squares touching at a corner come out as two simple holes", () => {
    const sq = (id: string, x: number, y: number, s: number): Entity =>
      ({ id, layerId: L, kind: "polyline", closed: true, points: [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }] }) as Entity;
    const rings = findEnclosedRegionWithHoles({ x: 1, y: 1 }, [sq("o", 0, 0, 100), sq("a", 20, 20, 20), sq("b", 40, 40, 20)])!;
    expect(rings.length).toBe(3);
    for (const r of rings) expect(r.length).toBe(4);
  });
});

describe("pdf colours", () => {
  test("a non-hex colour name plots black, not cyan", () => {
    const b = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
    const mk = (color: string) => ({ marks: [{ t: "stroke", pts: [{ x: 0, y: 0 }, { x: 5, y: 5 }], closed: false, pen: 0.2, color }], bbox: b }) as never;
    const o = { paper: { w: 210, h: 297 }, landscape: false, scale: 1 } as never;
    const text = (c: string) => plotPdf(mk(c), o).pdf;
    expect(text("red")).not.toContain("0 0.933");
    expect(text("red")).toContain("0 0 0 RG");
    expect(text("#ff0000")).toContain("1 0 0 RG");
  });
});

describe("dimension text edit across a reload", () => {
  test("does not commit into a drawing loaded while the prompt was open", async () => {
    const l = { id: "x", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as Entity;
    const d = dim("d", [["x", "a"], ["x", "b"]], [{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    add(l, d);
    const doc2 = newDocument();
    doc2.entities = [{ ...d }];
    setHost({ ...(await import("../src/api/host")).host(), prompt: async () => { S().load(doc2); return "NEW"; } } as never);
    await editDimensionText(get("d") as DimensionEntity);
    expect((get("d") as DimensionEntity).textOverride).toBeUndefined();
  });
});
