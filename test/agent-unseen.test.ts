// What an AI without eyes can't notice in its drawing, and is told in words or spared.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/registry";
import { storeSession } from "../src/state/storeSession";
import { labelProblems } from "../src/state/doorSwing";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { host } from "../bench/window";

const S = () => useDocumentStore.getState();
const doc = () => S().doc;
const run = (tool: string, args: object) => runAgentTool(tool, args, host) as Promise<any>;
/** A new drawing, whatever was there before. */
const start = (type: string, units: string) => { S().load(newDocument()); return run("new_drawing", { type, units }); };
const scales = () => doc().layers.map((l) => l.scale);

beforeEach(() => S().load(newDocument()));

describe("a scale where the words can be read", () => {
  const panels = { name: "north", at: { x: 0, y: 0 }, width: "30 ft", height: "12 ft", panelWidth: "4 ft", panelHeight: "8 ft" };

  test("a wall on a part drawing gets the scale of a wall, on the sheet", async () => {
    await start("part", "imperial");
    const r = await run("draw_panels", panels);
    expect(r.scaleChanged).toMatch(/1:\d\d now/);
    expect(scales()[0]).toBeGreaterThanOrEqual(24);
    expect(r.warnings?.join() ?? "").not.toContain("off the sheet");
    await expect(run("set_document", { scale: 1 })).rejects.toThrow(/Keep the scale/);
  });

  test("rooms, walls and walls in 3D too", async () => {
    for (const [tool, args] of [
      ["add_rooms", { rooms: [{ name: "Hall", x: 0, y: 0, width: 6000, height: 2000 }] }],
      ["add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 6000, y: 0 } }] }],
      ["draw_wall_view", { name: "w", at: { x: 0, y: 0 }, width: 6000, height: 3000, layers: [{ kind: "sheet", thickness: 20, name: "board" }] }],
    ] as const) {
      await start("part", "mm");
      expect((await run(tool, args)).scaleChanged).toBeString();
      expect(scales()[0]).toBeGreaterThan(10);
    }
  });

  test("small parts, a second thing and other scales stay as they are", async () => {
    await start("part", "mm");
    await run("add_walls", { walls: [{ a: { x: 0, y: 0 }, b: { x: 900, y: 0 } }] });
    expect(scales()).toEqual([1]);
    expect(await run("add_walls", { walls: [{ a: { x: 0, y: 900 }, b: { x: 9000, y: 900 } }] })).not.toHaveProperty("scaleChanged");
    expect(scales()).toEqual([1]);
    await start("building", "imperial");
    expect(await run("draw_panels", panels)).not.toHaveProperty("scaleChanged");
    expect(scales()).toEqual([48]);
  });
});

describe("doors and windows", () => {
  type Side = "bottom" | "top" | "left" | "right";
  let wall: (room: string, side: Side) => string;
  const put = (symbol: string, room: string, side: Side, x: number, y: number) => ({ symbol, position: { x, y }, wallId: wall(room, side) });
  beforeEach(async () => {
    await start("building", "mm");
    const r = await run("add_rooms", { rooms: [{ name: "Hall", x: 0, y: 0, width: 8000, height: 1500 }, { name: "Bath", x: 0, y: 1600, width: 2500, height: 2500 }, { name: "Living", x: 2600, y: 1600, width: 5400, height: 2500 }], thickness: 100 });
    wall = (room, side) => [r.rooms.find((q: any) => q.name === room).walls[side]].flat()[0];
  });

  test("the answer says between which rooms each one is", async () => {
    // The window for the living room lands in the part of the back wall that is the bathroom's.
    const r = await run("insert_symbols", { symbols: [put("window", "Living", "top", 1200, 4100), put("door-single", "Bath", "bottom", 700, 1600)] });
    expect(r.placed.map((p: any) => [...p.between].sort())).toEqual([["Bath", "outside"], ["Bath", "Hall"]]);
    expect(r.placed[0]).not.toHaveProperty("opening");
  });

  test("a bathroom door to the garden is told, one to the hall is not", async () => {
    const inside = [put("door-single", "Bath", "bottom", 700, 1600), put("door-single", "Living", "bottom", 5000, 1600), put("door-single", "Hall", "left", 0, 750)];
    expect((await run("insert_symbols", { symbols: inside })).warnings).toBeUndefined();
    const r = await run("insert_symbols", { symbols: [put("door-single", "Bath", "top", 1200, 4100)] });
    expect(r.warnings.join()).toMatch(/from "Bath" straight to the outside/);
    expect((execute(storeSession, "room.check", {}) as any).data.problems.map((p: any) => p.problem)).toEqual(["bath_outdoors"]);
    // The advice works as it stands.
    const [, call] = /insert_symbols (\{.*\})\./.exec(r.warnings[0])!;
    expect((await run("insert_symbols", JSON.parse(call))).warnings).toBeUndefined();
  });

  test("a room name makes way for the swing of a door", async () => {
    const before = doc().entities.find((e) => e.kind === "text" && e.room?.name === "Hall") as any;
    const steps = S().undoStack.length;
    const r = await run("insert_symbols", { symbols: [put("door-single", "Hall", "bottom", 4000, 0)] });
    expect(r.namesMoved).toContain("Hall");
    expect(S().undoStack.length).toBe(steps + 1);
    const after = doc().entities.find((e) => e.id === before.id) as any;
    expect(after.position).not.toEqual(before.position);
    expect(after.room.area).toBe(before.room.area);
    expect(labelProblems(doc(), S().index.ctx)).toEqual([]);
    // Put back by hand it is found, with a free place.
    await run("tag_rooms", { rooms: [{ id: before.id, at: before.position }] });
    const [p] = labelProblems(doc(), S().index.ctx);
    expect(p).toMatchObject({ problem: "door_hits_label", name: "Hall" });
    expect(p.labelSpot).toEqual(after.position);
  });
});
