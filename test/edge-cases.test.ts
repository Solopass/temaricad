// Edge cases: plain wall openings in regions, zero-length wall fills, join tags, locked viewports, frozen/locked grips.
import { beforeEach, describe, expect, test } from "bun:test";
import { fillRings } from "../src/kernel/hatch";
import { findEnclosedRegionWithHoles, ringArea } from "../src/kernel/regionOps";
import { solveWalls } from "../src/kernel/wallSolver";
import type { Entity, Layout } from "../src/kernel/types";
import { joinChains } from "../src/state/modify";
import { deleteViewport } from "../src/state/viewportEdit";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { SelectTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";

const S = () => useDocumentStore.getState();

describe("plain wall openings close regions", () => {
  const wall = (id: string, a: number[], b: number[], openings?: Extract<Entity, { kind: "wall" }>["openings"]): Entity =>
    ({ id, layerId: "l", kind: "wall", a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, thickness: 100, justify: "center", ...(openings ? { openings } : {}) }) as Entity;
  // The context the store builds: each wall's solved outline, tied to the wall it was solved for.
  const solved = (es: Entity[]) => {
    const walls = es as Extract<Entity, { kind: "wall" }>[];
    const solvedWalls = solveWalls(walls);
    const wallPrims = new Map(walls.map((w) => [w.id, { entity: w, ...solvedWalls.get(w.id)! }]));
    return { ents: es, ctx: { wallPrims } };
  };
  const room = (openings?: Extract<Entity, { kind: "wall" }>["openings"]) =>
    solved([wall("w1", [0, 0], [4000, 0], openings), wall("w2", [4000, 0], [4000, 3000]), wall("w3", [4000, 3000], [0, 3000]), wall("w4", [0, 3000], [0, 0])]);

  test("a room stays enclosed across an opening with no symbol", () => {
    const { ents, ctx } = room([{ id: "o1", at: 2000, width: 900 }]);
    const rings = findEnclosedRegionWithHoles({ x: 2000, y: 1500 }, ents, ctx);
    expect(rings).not.toBeNull();
    // The opening is shut across the wall's middle, so the room takes in the inner half of the gap.
    expect(ringArea(rings![0])).toBeCloseTo(3900 * 2900 + 900 * 50, 0);
  });
});

describe("fillRings", () => {
  test("a zero-length wall has no fill", () => {
    const w: Entity = { id: "w", layerId: "l", kind: "wall", a: { x: 5, y: 5 }, b: { x: 5, y: 5 }, thickness: 2, justify: "center" };
    expect(fillRings(w)).toBeNull();
  });
});

describe("joinChains tags", () => {
  const line = (id: string, ax: number, bx: number, tags?: string[]): Entity => ({ id, layerId: "l", kind: "line", a: { x: ax, y: 0 }, b: { x: bx, y: 0 }, ...(tags ? { tags } : {}) }) as Entity;
  test("merges and dedupes tags", () => {
    const r = joinChains([line("a", 0, 1, ["x", "y"]), line("b", 1, 2, ["y", "z"])])!;
    expect(r.add[0].tags).toEqual(["x", "y", "z"]);
  });
  test("omits tags when no member has any", () => {
    const r = joinChains([line("a", 0, 1), line("b", 1, 2)])!;
    expect("tags" in r.add[0]).toBe(false);
  });
});

describe("deleteViewport", () => {
  test("refuses a locked viewport", () => {
    const vp = (id: string, locked?: boolean) => ({ id, x: 0, y: 0, w: 10, h: 10, cx: 0, cy: 0, scale: 1, ...(locked ? { locked } : {}) });
    const layout = { id: "L", name: "L", viewports: [vp("a", true), vp("b")] } as unknown as Layout;
    expect(deleteViewport(layout, "a")).toBeNull();
    expect(deleteViewport(layout, "missing")).toBeNull();
    expect(deleteViewport(layout, "b")?.viewports.map((v) => v.id)).toEqual(["a"]);
  });
});

describe("SelectTool locks and frozen layers", () => {
  beforeEach(() => {
    const doc = newDocument();
    doc.units = "mm";
    doc.layers[0].scale = 1;
    S().load(doc);
  });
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
  const at = (x: number, y: number, extra: Partial<PointerInfo> = {}): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x: x * 10, y: -y * 10 }, shift: false, alt: false, ctrl: false, ...extra });
  const add = (e: Entity) => S().commit({ label: "add", ops: [{ op: "add", entity: e, index: S().doc.entities.length }] });
  const line = (id: string, layerId: string, extra: Partial<Entity> = {}): Entity => ({ id, layerId, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ...extra }) as Entity;

  test("a frozen layer is not clickable", () => {
    const doc = S().doc;
    S().commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id: "F", name: "F", visible: true, locked: false, frozen: true, scale: 1 }, index: doc.layers.length }] });
    add(line("f", "F"));
    const t = new SelectTool(ctx());
    t.down(at(5, 0, { alt: true }));
    t.up(at(5, 0, { alt: true }));
    expect(S().selection).not.toContain("f");
  });

  test("an Alt-selected locked entity cannot be grip-dragged", () => {
    add(line("a", "layer-1", { locked: true }));
    const t = new SelectTool(ctx());
    t.down(at(5, 0, { alt: true }));
    t.up(at(5, 0, { alt: true }));
    expect(S().selection).toContain("a");
    t.down(at(10, 0));
    t.move(at(10, 20, { screen: { x: 100, y: -200 } }));
    expect(t.overlay().shapes.length).toBe(0);
    t.up(at(10, 20, { screen: { x: 100, y: -200 } }));
    const a = S().doc.entities.find((e) => e.id === "a") as Extract<Entity, { kind: "line" }>;
    expect(a.b).toEqual({ x: 10, y: 0 });
  });
});
