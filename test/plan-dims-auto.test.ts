// All the outside dimensions of a floor plan in one step: draw.planDims and the agent's dimension_plan.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { dimGeometry, dimStyleOf } from "../src/kernel/dimensions";
import { handlesOf, moveHandle, resolveHandle } from "../src/kernel/handles";
import type { DimensionEntity, WallEntity } from "../src/kernel/types";
import { dimensionFloorPlan } from "../src/state/planDimsCommand";
import { replacePatch } from "../src/state/ops";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

const FT = 304.8;
const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const start = (units = "architectural") => new Session({ ...newDocument(), units } as any);
/** A wall in feet; openings as [feet from its start, symbol]. */
function wall(s: Session, id: string, a: number[], b: number[], openings: [number, string?, object?][] = [], inches = 6) {
  run(s, "draw.wall", { id, from: a.map((v) => v * FT), to: b.map((v) => v * FT), thickness: inches * 25.4 });
  for (const [at, symbol = "window", more = {}] of openings) run(s, "opening.add", { wall: id, at: at * FT, symbol: `builtin:${symbol}`, ...more });
}
/** 24 x 16 ft on the wall centres, one inner wall at 10 ft. */
function house(units?: string) {
  const s = start(units);
  wall(s, "south", [0, 0], [24, 0], [[5], [16, "door-single"]]);
  wall(s, "east", [24, 0], [24, 16]);
  wall(s, "north", [24, 16], [0, 16], [[6]]);
  wall(s, "west", [0, 16], [0, 0]);
  wall(s, "inner", [10, 0], [10, 16], [[8, "door-single"]], 4);
  return s;
}
const dims = (s: { doc: { entities: any[] } }) => s.doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension");
const words = (s: Session, d: DimensionEntity) => dimGeometry(d, 48, dimStyleOf(s.doc), s.doc.units).text!.str;
/** The numbers of a side, one list per string from the building outwards. */
function strings(s: Session, type: "horizontal" | "vertical", side: -1 | 1) {
  const at = (d: DimensionEntity) => (type === "horizontal" ? d.linePoint.y : d.linePoint.x);
  const along = (d: DimensionEntity) => (type === "horizontal" ? d.points[0].x : d.points[0].y);
  const mine = dims(s).filter((d) => d.dimType === type && (side < 0 ? at(d) < 0 : at(d) > 3000));
  return [...new Set(mine.map(at))].sort((a, b) => (a - b) * side).map((v) => mine.filter((d) => at(d) === v).sort((a, b) => along(a) - along(b)).map((d) => words(s, d)));
}

describe("draw.planDims", () => {
  test("openings by their middle, inner walls, then the whole length; nothing twice", () => {
    const s = house();
    const r = run(s, "draw.planDims");
    expect(strings(s, "horizontal", -1)).toEqual([[`5'-3"`, `11'-0"`, `8'-3"`], [`10'-3"`, `14'-3"`], [`24'-6"`]]);
    // The inner wall is told below already, and so is the whole length.
    expect(strings(s, "horizontal", 1)).toEqual([[`18'-3"`, `6'-3"`]]);
    expect(strings(s, "vertical", -1)).toEqual([[`16'-6"`]]);
    expect(strings(s, "vertical", 1)).toEqual([]);
    expect(r).toMatchObject({ openings: 3, openingsLeftOut: 1, sides: { bottom: ["openings", "walls", "overall"], left: ["overall"], top: ["openings"], right: [] } });
    expect(run(s, "check").problems).toEqual([]);
    expect(run(s, "audit").orphanedDimRefs ?? []).toEqual([]);
  });

  test("each string adds up to the length of its side", () => {
    const s = house("mm");
    run(s, "draw.planDims");
    const bottom = dims(s).filter((d) => d.dimType === "horizontal" && d.linePoint.y < 0);
    const sums = new Map<string, number>();
    for (const d of bottom) sums.set(d.groupId!, (sums.get(d.groupId!) ?? 0) + Math.abs(d.points[1].x - d.points[0].x));
    expect(sums.size).toBe(3);
    for (const sum of sums.values()) expect(sum).toBeCloseTo(24.5 * FT, 6);
  });

  test("metric plans measure both edges of the openings, in whole mm without the unit", () => {
    const s = house("mm");
    run(s, "draw.planDims");
    expect(strings(s, "horizontal", -1)[0]).toHaveLength(5);
    expect(s.doc.dimStyle).toEqual({ decimals: 0, unitLabel: false });
    expect(words(s, dims(s)[0])).toMatch(/^\d+$/);
    s.undo();
    expect(s.doc.dimStyle).toBeUndefined();
    expect(dims(s)).toHaveLength(0);
    // Settings that are there stay.
    const t = house("mm");
    run(t, "doc.dimStyle", { decimals: 1 });
    run(t, "draw.planDims", { openings: "center" });
    expect(t.doc.dimStyle).toEqual({ decimals: 1 });
    expect(strings(t, "horizontal", -1)[0]).toHaveLength(3);
  });

  test("again after a change it replaces its own dimensions and leaves others", () => {
    const s = house();
    run(s, "draw.dim", { id: "mine", type: "horizontal", from: [0, "8'"], to: ["10'", "8'"] });
    const n = run(s, "draw.planDims").created.length;
    run(s, "opening.add", { wall: "east", at: 8 * FT, symbol: "builtin:window" });
    const r = run(s, "draw.planDims");
    expect(r.replaced).toBe(n);
    expect(dims(s)).toHaveLength(r.created.length + 1);
    expect(strings(s, "vertical", 1)).toEqual([[`8'-3"`, `8'-3"`]]);
    s.undo();
    expect(dims(s)).toHaveLength(n + 1);
    s.redo();
    expect(dims(s)).toHaveLength(r.created.length + 1);
  });

  test("a wing that steps back gets its corners, and dimension lines stay outside the whole building", () => {
    const s = start();
    wall(s, "a", [0, 0], [12, 0], [[6]]);
    wall(s, "b", [12, 0], [12, 8]);
    wall(s, "c", [12, 8], [24, 8], [[6]]);
    wall(s, "d", [24, 8], [24, 20]);
    wall(s, "e", [24, 20], [0, 20]);
    wall(s, "f", [0, 20], [0, 0]);
    run(s, "draw.planDims");
    expect(strings(s, "horizontal", -1)).toEqual([[`6'-3"`, `6'-3"`, `5'-9"`, `6'-3"`], [`12'-6"`, `12'-0"`], [`24'-6"`]]);
    expect(strings(s, "vertical", 1)).toEqual([[`8'-0"`, `12'-6"`]]);
    for (const d of dims(s)) expect(d.dimType === "horizontal" ? d.linePoint.y : d.linePoint.x).not.toBeWithin(-76, 20 * FT);
    expect(run(s, "check").problems).toEqual([]);
  });

  test("goes around a porch and a door that swings out, and says when a title is in between", () => {
    const s = house();
    run(s, "draw.rect", { from: ["2'", "-5'"], to: ["8'", "-3\""] });
    run(s, "draw.text", { text: "PORCH", at: ["5'", "-3'"], align: "center" });
    expect(run(s, "draw.planDims").notes).toBeUndefined();
    for (const d of dims(s)) if (d.dimType === "horizontal" && d.linePoint.y < 0) expect(d.linePoint.y).toBeLessThan(-5 * FT);
    run(s, "draw.text", { text: "FLOOR PLAN", at: ["12'", "-6'"], align: "center", id: "title" });
    const [note] = run(s, "draw.planDims").notes;
    expect(note).toContain('"FLOOR PLAN" (title) stands between');
    const y = Number(/less than (-\d+)/.exec(note)![1]);
    run(s, "move", { ids: ["title"], by: [0, y - 200 + 6 * FT] });
    expect(run(s, "draw.planDims").notes).toBeUndefined();
  });

  test("small spaces between windows: no number lies on another one or on a line", () => {
    const s = start();
    const small = { scale: 0.4 };
    wall(s, "a", [0, 0], [14, 0], [[1.2, "window", small], [2.7, "window", small], [4.2, "window", small], [6.5], [12.8, "window", small]]);
    wall(s, "b", [14, 0], [14, 10]);
    wall(s, "c", [14, 10], [0, 10]);
    wall(s, "d", [0, 10], [0, 0]);
    run(s, "draw.planDims");
    expect(run(s, "check").problems).toEqual([]);
  });

  test("a whole length that is dimensioned by hand is not repeated", () => {
    const s = house();
    run(s, "draw.dim", { type: "horizontal", from: ["-3\"", "-3\""], to: ["24' 3\"", "-3\""], offset: "-10'" });
    expect(run(s, "draw.planDims").created).toHaveLength(8);
    expect(run(s, "check").problems).toEqual([]);
  });

  test("two buildings, loose walls and slanted walls", () => {
    const s = house();
    wall(s, "g1", [60, 0], [72, 0]);
    wall(s, "g2", [72, 0], [72, 8]);
    wall(s, "g3", [72, 8], [60, 0]);
    wall(s, "loose", [100, 0], [110, 0]);
    const r = run(s, "draw.planDims");
    expect(r.buildings).toBe(2);
    expect(r.notes[0]).toContain("1 slanted outside wall");
    const one = run(s, "draw.planDims", { ids: ["g1", "g2", "g3"] });
    expect(one.buildings).toBeUndefined();
    // Those of the house are still there.
    expect(dims(s)).toHaveLength(r.created.length);
  });

  test("refuses a drawing without a plan, and a locked layer", () => {
    const s = start();
    run(s, "draw.rect", { from: [0, 0], to: [5000, 4000] });
    expect(() => run(s, "draw.planDims")).toThrow(/no floor plan/);
    const t = house();
    run(t, "layer.set", { layer: t.doc.layers[0].id, locked: true });
    expect(() => run(t, "draw.planDims")).toThrow(/locked/);
    expect(dims(t)).toHaveLength(0);
  });

  test("a dimension follows its window when the window is dragged", () => {
    const s = house();
    run(s, "draw.planDims");
    const w = s.doc.entities.find((e) => e.id === "south") as WallEntity;
    const o = w.openings![0];
    const on = dims(s).filter((d) => d.refs.some((r) => r?.handle.startsWith(`open:${o.id}:at`)));
    expect(on).toHaveLength(2);
    expect(handlesOf(w).some((h) => h.name.startsWith("open:"))).toBe(false);
    const grip = `open:${o.id}:at`;
    const to = { x: 6 * FT, y: 0 };
    const after = moveHandle(w, grip, to) as WallEntity;
    s.commit(replacePatch("Drag", [[w, after]], { grip: { handle: grip, to } }));
    const d = dims(s).find((x) => x.id === on[0].id)!;
    const i = d.refs.findIndex((r) => r?.handle.startsWith(grip));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(d.points[i].x).toBeCloseTo(6 * FT, 6);
    expect(resolveHandle(after, d.refs[i]!.handle)!.x).toBeCloseTo(6 * FT, 6);
  });
});

describe("in the app", () => {
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  const agent = (name: string, args: object = {}) => runAgentTool(name, args, host) as Promise<any>;
  beforeEach(() => useDocumentStore.getState().load(openDoc()));

  test("the agent's dimension_plan needs no numbers and is one undo step", async () => {
    await agent("new_drawing", { type: "building", units: "architectural" });
    const r = await agent("add_rooms", { thickness: "6 in", rooms: [{ name: "Studio", x: 0, y: 0, width: "20 ft", height: "14 ft" }] });
    await agent("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: "10 ft", y: 0 }, wallId: r.rooms[0].walls.bottom }] });
    const depth = useDocumentStore.getState().undoStack.length;
    const made = await agent("dimension_plan");
    expect(made).toMatchObject({ added: 4, openings: 1 });
    expect(made.warnings).toBeUndefined();
    expect(useDocumentStore.getState().undoStack.length).toBe(depth + 1);
    // Its name works in the other tools.
    expect((await agent("delete_entities", { ids: ["plan dimensions"] })).deleted).toBe(4);
    await expect(agent("dimension_plan", { openings: "sides" })).rejects.toThrow(/center or edges/);
    useDocumentStore.getState().load(openDoc());
    await expect(agent("dimension_plan")).rejects.toThrow(/no floor plan/);
  });

  test("Arrange ▸ Dimension Floor Plan", () => {
    const s = house();
    useDocumentStore.getState().load(s.doc);
    dimensionFloorPlan();
    expect(dims(useDocumentStore.getState())).toHaveLength(9);
    dimensionFloorPlan();
    expect(dims(useDocumentStore.getState())).toHaveLength(9);
  });
});
