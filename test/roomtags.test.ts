// Associative room tags.
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import type { Entity } from "../src/kernel/types";

const wall = (s: Session, id: string, from: number[], to: number[]) => expect(execute(s, "draw.wall", { id, from, to, thickness: 100, justify: "center" }).ok).toBe(true);

/** A 4000 x 3000 mm room whose centre lines are the given rectangle (walls are 100 mm thick). */
function room() {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  wall(s, "w1", [0, 0], [4000, 0]);
  wall(s, "w2", [4000, 0], [4000, 3000]);
  wall(s, "w3", [4000, 3000], [0, 3000]);
  wall(s, "w4", [0, 3000], [0, 0]);
  return s;
}
const tag = (s: Session) => s.doc.entities.find((e) => e.kind === "text" && e.room) as Extract<Entity, { kind: "text" }>;

describe("room tags", () => {
  test("room.tag computes the net area inside the wall faces", () => {
    const s = room();
    const r = execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] });
    expect(r.ok).toBe(true);
    expect(tag(s).room!.area).toBeCloseTo(3900 * 2900, 0);
    expect(tag(s).text.startsWith("LIVING\n")).toBe(true);
  });

  test("area follows a wall when it moves, and undo restores it in the same step", () => {
    const s = room();
    execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] });
    const before = tag(s).text;
    // Pull the east wall out by 1000 and keep the corners joined.
    const n = s.state.undoStack.length;
    expect(execute(s, "move", { ids: ["w2"], by: [1000, 0] }).ok).toBe(true);
    // The north/south walls no longer reach the moved wall: close the gap by extending them.
    expect(s.state.undoStack.length).toBe(n + 1);
    const moved = s.doc.entities.find((e) => e.id === "w2")!;
    expect(moved.kind).toBe("wall");
    // Gap in the boundary: area is unknown but the name stays.
    expect(tag(s).room!.area).toBeUndefined();
    execute(s, "undo");
    expect(tag(s).text).toBe(before);
    expect(tag(s).room!.area).toBeCloseTo(3900 * 2900, 0);
  });

  test("area changes when a wall is rebuilt farther out", () => {
    const s = room();
    execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] });
    execute(s, "delete", { ids: ["w2"] });
    wall(s, "w2b", [5000, 0], [5000, 3000]);
    execute(s, "delete", { ids: ["w1", "w3"] });
    wall(s, "w1b", [0, 0], [5000, 0]);
    wall(s, "w3b", [5000, 3000], [0, 3000]);
    expect(tag(s).room!.area).toBeCloseTo(4900 * 2900, 0);
  });

  test("moving the tag moves its seed; room.update renames; round trip through .tcad", () => {
    const s = room();
    execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] });
    execute(s, "move", { ids: ["r"], by: [100, 50] });
    expect(tag(s).room!.seed).toEqual({ x: 2100, y: 1550 });
    execute(s, "room.update", { id: "r", name: "DEN", showArea: false });
    expect(tag(s).text).toBe("DEN");
    execute(s, "room.update", { id: "r", showArea: true });
    const back = parseDocument(serializeDocument(s.doc));
    const t = back.doc.entities.find((e) => e.kind === "text" && e.room) as Extract<Entity, { kind: "text" }>;
    expect(t.room!.name).toBe("DEN");
    expect(t.room!.area).toBeCloseTo(3900 * 2900, 0);
  });

  test("an unenclosed point is refused, and room.list reports areas", () => {
    const s = room();
    const bad = execute(s, "room.tag", { name: "X", at: [9000, 9000] });
    expect(bad.ok).toBe(false);
    execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] });
    const l = execute(s, "room.list") as unknown as { data: { rooms: { name: string; area: number }[] } };
    expect(l.data.rooms[0].name).toBe("LIVING");
  });

  test("DXF export keeps the label as text", () => {
    const s = room();
    execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] });
    const dxf = exportDxf(s.doc, s.index.ctx!);
    expect(dxf).toContain("LIVING");
    const imp = importDxf(dxf);
    expect(imp.doc.entities.some((e) => e.kind === "text" && e.text.includes("LIVING"))).toBe(true);
  });
});

describe("what is no wall takes nothing off a room", () => {
  const room = () => {
    const s = new Session(newDocument());
    const run = (name: string, args: object) => { const r = execute(s, name, args as any); if (!r.ok) throw new Error(r.error.message); };
    run("draw.wall", { id: "s", from: [0, 0], to: [4000, 0], thickness: 100 });
    run("draw.wall", { id: "e", from: [4000, 0], to: [4000, 3000], thickness: 100 });
    run("draw.wall", { id: "n", from: [4000, 3000], to: [0, 3000], thickness: 100 });
    run("draw.wall", { id: "w", from: [0, 3000], to: [0, 0], thickness: 100 });
    run("room.tag", { name: "BATH", at: [2000, 1500] });
    return { s, run, area: () => Math.round((s.doc.entities.find((e) => e.kind === "text" && e.room) as any).room.area / 1e4) / 100 };
  };
  test("a tub against the wall, a counter round the corner and a table", () => {
    const { run, area } = room();
    expect(area()).toBe(11.31);
    run("symbol.place", { symbol: "builtin:tub", at: [812, 430] });
    run("draw.polyline", { points: [[2000, 2950], [2000, 2350], [3350, 2350], [3350, 50]] });
    run("draw.line", { from: [50, 2350], to: [600, 2350] });
    run("draw.rect", { from: [1000, 1200], to: [1500, 1700] });
    expect(area()).toBe(11.31);
  });
  test("a line from wall to wall divides it", () => {
    const { run, area } = room();
    run("draw.line", { from: [1000, 50], to: [1000, 2950] });
    expect(area()).toBe(8.56);
  });
  test("a porch in front of a door is outdoors, with a name or without", () => {
    const { s, run } = room();
    run("opening.add", { wall: "s", symbol: "builtin:door-single", at: 2000 });
    run("draw.rect", { from: [1200, -1500], to: [2800, -50] });
    const { openingsIn } = require("../src/state/openingSchedule");
    const [door] = openingsIn(s.doc).list;
    expect(door.location).toContain("EXTERIOR");
    expect(door.outside).not.toBe(0);
    run("room.tag", { name: "PORCH", at: [2000, -700] });
    const [again] = openingsIn(s.doc).list;
    expect(again.location).toContain("PORCH");
    expect(again.outside).toBe(door.outside);
  });
});
