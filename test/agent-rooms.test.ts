// Rooms from their inside size (add_rooms, room.add) and the checks for rooms without a door or with two names.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import type { WallEntity } from "../src/kernel/types";
import { roomProblems } from "../src/state/roomCheck";
import { doorProblems } from "../src/state/doorSwing";
import { roomArea, roomSize } from "../src/state/roomTags";
import { storeSession } from "../src/state/storeSession";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { host } from "../bench/window";

const doc = () => useDocumentStore.getState().doc;
const run = (tool: string, args: object) => runAgentTool(tool, args, host) as Promise<any>;
const walls = () => doc().entities.filter((e): e is WallEntity => e.kind === "wall");
const room = (name: string, x: number, y: number, width: number, height: number) => ({ name, x, y, width, height });
const undoSteps = () => useDocumentStore.getState().undoStack.length;

beforeEach(async () => {
  useDocumentStore.getState().load(newDocument());
  await run("new_drawing", { type: "building", units: "mm" });
});

describe("add_rooms", () => {
  test("the inside is the size given, and the walls go outside it", async () => {
    const r = await run("add_rooms", { rooms: [room("Bedroom", 0, 0, 4000, 3000)], thickness: 200 });
    expect(r.rooms[0]).toMatchObject({ name: "Bedroom", insideMm: { width: 4000, height: 3000 }, areaMm2: 12e6 });
    expect(walls().length).toBe(4);
    expect(Object.keys(r.rooms[0].walls)).toEqual(["bottom", "right", "top", "left"]);
    expect(new Set(Object.values(r.rooms[0].walls)).size).toBe(4);
    expect(undoSteps()).toBe(1);
    // A layered wall has another thickness: the inside stays.
    await run("set_wall_style", { walls: [{ ids: walls().map((w) => w.id), style: "double-cavity" }] });
    expect(roomSize({ x: 2000, y: 1500 }, doc())).toMatchObject({ width: 4000, height: 3000, rectangle: true });
  });

  test("doors and windows don't change the area", async () => {
    const r = await run("add_rooms", { rooms: [room("Bedroom", 0, 0, 4000, 3000)], thickness: 200 });
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 2000, y: 0 }, wallId: r.rooms[0].walls.bottom }, { symbol: "window", position: { x: 2000, y: 3000 }, wallId: r.rooms[0].walls.top }] });
    expect(roomArea({ x: 2000, y: 1500 }, doc())).toBeCloseTo(12e6, 0);
  });

  test("layered outside walls have their outside layer outside", async () => {
    await run("add_rooms", { rooms: [room("A", 0, 0, 4000, 3000)], style: "insulated" });
    for (const w of walls()) {
      expect(w.thickness).toBe(182);
      expect(w.assembly?.layers[0].name).toBe("Siding"); // the first layer is on the right-hand side
      const right = { x: w.b.y - w.a.y, y: -(w.b.x - w.a.x) };
      const mid = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
      expect(right.x * (mid.x - 2000) + right.y * (mid.y - 1500)).toBeGreaterThan(0);
    }
  });

  // Every layout: rooms, then the number of walls it should take.
  const layouts: Record<string, [ReturnType<typeof room>[], number]> = {
    "two side by side": [[room("A", 0, 0, 4000, 3000), room("B", 4100, 0, 3000, 3000)], 5],
    "taller neighbour": [[room("A", 0, 0, 4000, 3000), room("B", 4100, 0, 3000, 4500)], 7],
    "lower neighbour": [[room("A", 0, 0, 4000, 3000), room("B", 4100, 0, 3000, 2000)], 7],
    "neighbour out of line at both ends": [[room("A", 0, 0, 4000, 3000), room("B", 4100, 1000, 3000, 3000)], 9],
    "one wide room under three": [[room("A", 0, 0, 10000, 4000), room("B", 0, 4100, 4000, 3000), room("C", 4100, 4100, 1800, 3000), room("D", 6000, 4100, 4000, 3000)], 7],
    "two by two": [[room("A", 0, 0, 4000, 3000), room("B", 4100, 0, 3000, 3000), room("C", 0, 3100, 4000, 3000), room("D", 4100, 3100, 3000, 3000)], 6],
    "wide on narrow": [[room("A", 0, 0, 4000, 3000), room("B", 0, 3100, 5000, 3000)], 7],
    "round a corner": [[room("A", 0, 0, 4000, 3000), room("B", 4100, 0, 3000, 5000), room("C", 0, 3100, 4000, 3500)], 8],
    "apart": [[room("A", 0, 0, 4000, 3000), room("B", 6000, 0, 3000, 3000)], 8],
  };
  for (const [what, [rooms, count]] of Object.entries(layouts)) {
    test(`${what}: every room keeps its size, together or one at a time`, async () => {
      const sizes = () => rooms.map((r) => roomSize({ x: r.x + 10, y: r.y + 10 }, doc())).map((s) => s && [Math.round(s.width), Math.round(s.height)]);
      const asked = rooms.map((r) => [r.width, r.height]);
      const made = await run("add_rooms", { rooms, thickness: 200 });
      expect(sizes()).toEqual(asked);
      expect(walls().length).toBe(count);
      expect(undoSteps()).toBe(1);
      const ids = new Set(walls().map((w) => w.id));
      for (const r of made.rooms) for (const side of Object.values(r.walls).flat()) expect(ids.has(side as string)).toBe(true);
      expect(roomProblems(doc()).map((p) => p.problem)).toEqual(rooms.map(() => "no_door"));

      await run("undo", {});
      expect(walls()).toEqual([]);
      for (const r of rooms) await run("add_rooms", { rooms: [r], thickness: 100 });
      expect(sizes()).toEqual(asked);
    });
  }

  test("uses a wall that is already there", async () => {
    await run("add_walls", { walls: [[0, 0, 5000, 0], [5000, 0, 5000, 4000], [5000, 4000, 0, 4000], [0, 4000, 0, 0]].map(([x, y, u, v]) => ({ a: { x, y }, b: { x: u, y: v }, thickness: 200 })) });
    const right = walls()[1].id;
    const r = await run("add_rooms", { rooms: [room("Store", 5100, 100, 2000, 3800)], thickness: 200 });
    expect(r.rooms[0].walls.left).toBe(right);
    expect(walls().length).toBe(7);
    // A closet in the corner of the first room.
    const c = await run("add_rooms", { rooms: [room("Closet", 100, 100, 1000, 800)], thickness: 100 });
    expect(c.walls.length).toBe(2);
    expect(c.rooms[0].insideMm).toEqual({ width: 1000, height: 800 });
  });

  test("says what to change when rooms don't fit, and draws nothing", async () => {
    const add = (...rooms: object[]) => run("add_rooms", { rooms, thickness: 200 });
    await expect(add(room("A", 0, 0, 4000, 3000), room("B", 4000, 0, 3000, 3000))).rejects.toThrow(/no space for a wall between "A" and "B"/);
    await expect(add(room("A", 0, 0, 4000, 3000), room("B", 3000, 0, 3000, 3000))).rejects.toThrow(/"B" overlaps "A"/);
    await expect(add(room("A", 0, 0, 0, 3000))).rejects.toThrow(/'width' must be greater than 0/);
    await expect(run("add_rooms", { rooms: [room("A", 0, 0, 4000, 3000)], style: "log" })).rejects.toThrow(/'style' must be one of/);
    expect(doc().entities).toEqual([]);
    await add(room("A", 0, 0, 4000, 3000));
    await expect(add(room("B", 4300, 0, 3000, 3000))).rejects.toThrow(/left side of "B" is only 100 mm from wall .* put this side at x = 4200/);
    await expect(add(room("B", 4100, 0, 3000, 3000))).rejects.toThrow(/faces are at x = 4000 and 4200, runs through the inside of "B"/);
    expect(walls().length).toBe(4);
  });

  test("a room without a name gets no label", async () => {
    const r = await run("add_rooms", { rooms: [room("", 0, 0, 4000, 3000)], thickness: 200 });
    expect(r.rooms[0].insideMm).toEqual({ width: 4000, height: 3000 });
    expect(doc().entities.every((e) => e.kind === "wall")).toBe(true);
  });

  test("the command takes unit text and needs a thickness", () => {
    const rooms = [{ name: "A", x: 0, y: 0, width: "4 m", height: "3 m" }];
    expect(execute(storeSession, "room.add", { rooms })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(storeSession, "room.add", { rooms, thickness: "20 cm" })).toMatchObject({ ok: true, data: { rooms: [{ inside: { width: 4000, height: 3000 } }] } });
    expect(execute(storeSession, "room.list")).toMatchObject({ data: { rooms: [{ inside: [4000, 3000], area: 12e6 }] } });
    expect(execute(storeSession, "room.check")).toMatchObject({ data: { ok: false, problems: [{ problem: "no_door", names: ["A"] }] } });
  });
});

describe("room warnings", () => {
  const box = (w: number, h: number) => [[0, 0, w, 0], [w, 0, w, h], [w, h, 0, h], [0, h, 0, 0]].map(([x, y, u, v]) => ({ a: { x, y }, b: { x: u, y: v }, thickness: 200 }));

  test("two names in one space, until the wall is there", async () => {
    await run("add_walls", { walls: box(10000, 4000) });
    const r = await run("tag_rooms", { rooms: [{ name: "Living", at: { x: 2000, y: 2000 } }, { name: "Bedroom", at: { x: 8000, y: 2000 } }] });
    expect(r.rooms[0].insideMm).toEqual({ width: 9800, height: 3800 });
    expect(r.warnings.join("\n")).toMatch(/"Living" and "Bedroom" are in one space/);
    const w = await run("add_walls", { walls: [{ a: { x: 6000, y: 0 }, b: { x: 6000, y: 4000 }, thickness: 100 }] });
    expect(w.warnings).toBeUndefined();
  });

  test("a closed room with no door, with a spot that works as given", async () => {
    const r = await run("add_rooms", { rooms: [room("Living", 0, 0, 5000, 4000), room("Bath", 5100, 0, 2000, 4000)], thickness: 200 });
    expect(r.warnings).toBeUndefined(); // doors come next
    const outer = { symbol: "door-single", position: { x: 2000, y: 0 }, wallId: r.rooms[0].walls.bottom };
    // A window is no way in, and nor is a door that only lies on the wall.
    const first = await run("insert_symbols", { symbols: [outer, { symbol: "window", position: { x: 6000, y: 0 }, wallId: r.rooms[1].walls.bottom }, { symbol: "door-single", position: { x: 5050, y: 3000 } }] });
    expect(first.warnings.length).toBe(1);
    expect(first.warnings[0]).toMatch(/"Bath" has no door yet\. For a door to "Living"/);
    expect((await run("view_drawing", {})).warnings).toEqual(first.warnings);
    const fix = JSON.parse(first.warnings[0].match(/insert_symbols (\{.*\})\.$/)[1]);
    expect((await run("insert_symbols", fix)).warnings).toBeUndefined();
    expect(roomProblems(doc())).toEqual([]);
  });

  test("rooms sketched with lines need no doors", async () => {
    await run("add_shapes", { shapes: [{ kind: "rect", center: { x: 2000, y: 1500 }, width: 4000, height: 3000 }] });
    expect((await run("tag_rooms", { rooms: [{ name: "Stage", at: { x: 2000, y: 1500 } }] })).warnings).toBeUndefined();
  });
});

const door = (x: number, y: number, wallId: string, more: object = {}) => ({ symbol: "door-single", position: { x, y }, wallId, ...more });
const said = (r: any) => (r.warnings ?? []).join("\n") as string;
/** The call a warning gives, ready to send. */
const call = (r: any, about: RegExp) => JSON.parse(r.warnings.find((w: string) => about.test(w)).match(/insert_symbols (\{.*\})\.$/)[1]);

describe("ways through a plan", () => {
  // Living and Kitchen below, Bath above both: the plan the local model drew on 2026-12-23.
  const plan = async (kitchen = "Kitchen") => {
    const r = await run("add_rooms", { rooms: [room("Living", 0, 0, 4000, 3500), room(kitchen, 4200, 0, 2800, 3500), room("Bath", 0, 3700, 7000, 2000)], thickness: 200 });
    const [living, k, bath] = r.rooms;
    return { living: living.walls, kitchen: k.walls, bath: bath.walls };
  };
  const wallAt = (side: string | string[]) => [side].flat()[0];

  test("a kitchen behind the bathroom, with a door that solves it", async () => {
    const w = await plan();
    const r = await run("insert_symbols", { symbols: [door(2000, 0, wallAt(w.living.bottom)), door(2000, 3600, wallAt(w.living.top)), door(5600, 3600, wallAt(w.kitchen.top))] });
    expect(r.warnings).toHaveLength(1);
    expect(said(r)).toMatch(/"Kitchen" can only be reached through "Bath".*For a door from "Kitchen" to "Living"/);
    expect((await run("insert_symbols", call(r, /Kitchen/))).warnings).toBeUndefined();
    expect(roomProblems(doc())).toEqual([]);
  });

  test("a closet or laundry may be behind the bathroom, and Hall / Bath is a way through", async () => {
    for (const name of ["Walk-in Closet", "Laundry"]) {
      useDocumentStore.getState().load(newDocument());
      await run("new_drawing", { type: "building", units: "mm" });
      const w = await plan(name);
      expect((await run("insert_symbols", { symbols: [door(2000, 0, wallAt(w.living.bottom)), door(2000, 3600, wallAt(w.living.top)), door(5600, 3600, wallAt(w.kitchen.top))] })).warnings).toBeUndefined();
    }
    const bath = doc().entities.find((e) => e.kind === "text" && e.room?.name === "Bath")!;
    const laundry = doc().entities.find((e) => e.kind === "text" && e.room?.name === "Laundry")!;
    await run("tag_rooms", { rooms: [{ id: laundry.id, name: "Kitchen" }] });
    expect(roomProblems(doc()).map((p) => p.problem)).toEqual(["through_bathroom"]);
    await run("tag_rooms", { rooms: [{ id: bath.id, name: "Hall / Bath" }] });
    expect(roomProblems(doc())).toEqual([]);
  });

  test("a second way round, a garden door doesn't count as one", async () => {
    const w = await plan();
    await run("insert_symbols", { symbols: [door(2000, 0, wallAt(w.living.bottom)), door(2000, 3600, wallAt(w.living.top)), door(5600, 3600, wallAt(w.kitchen.top)), door(5600, 0, wallAt(w.kitchen.bottom))] });
    expect(roomProblems(doc())).toMatchObject([{ problem: "through_bathroom", names: ["Kitchen"], through: ["Bath"] }]);
  });

  test("a hall without a name is a way through", async () => {
    const r = await run("add_rooms", { rooms: [room("Living", 0, 0, 4000, 3000), room("", 0, 3100, 8100, 1200), room("Bedroom", 4100, 0, 4000, 3000), room("Bath", 0, 4400, 8100, 2000)], thickness: 200 });
    const top = (i: number) => wallAt(r.rooms[i].walls.top);
    expect((await run("insert_symbols", { symbols: [door(2000, 0, wallAt(r.rooms[0].walls.bottom)), door(2000, 3050, top(0)), door(6000, 3050, top(2)), door(4000, 4350, top(1))] })).warnings).toBeUndefined();
  });

  test("rooms whose doors only lead to each other, once every room has a door", async () => {
    const w = await plan("Bedroom");
    const first = await run("insert_symbols", { symbols: [door(5600, 3600, wallAt(w.kitchen.top))] });
    expect(said(first)).toMatch(/"Living" has no door yet/);
    expect(said(first)).not.toMatch(/can't be reached/);
    const r = await run("insert_symbols", { symbols: [door(2000, 0, wallAt(w.living.bottom))] });
    expect(said(r)).toMatch(/"Bedroom" and "Bath" can't be reached from the other rooms/);
    expect(roomProblems(doc()).map((p) => p.problem)).toEqual(["cut_off"]);
    expect((await run("insert_symbols", call(r, /Bedroom/))).warnings).toBeUndefined();
  });

  test("two flats, each with a front door, are not cut off", async () => {
    const r = await run("add_rooms", { rooms: [room("Flat 1", 0, 0, 4000, 3000), room("Flat 2", 4200, 0, 4000, 3000)], thickness: 200 });
    expect((await run("insert_symbols", { symbols: [door(2000, 0, wallAt(r.rooms[0].walls.bottom)), door(6000, 0, wallAt(r.rooms[1].walls.bottom))] })).warnings).toBeUndefined();
  });

  test("a missing door is put to the living room before the bathroom, and never from a bedroom to the bathroom only", async () => {
    await run("add_rooms", { rooms: [room("Bedroom", 0, 0, 3000, 3000), room("Bath", 3100, 0, 6000, 3000), room("Living", 0, 3100, 3000, 3000)], thickness: 200 });
    const to = Object.fromEntries(roomProblems(doc()).map((p) => [p.names[0], p.doorSpot?.to]));
    expect(to).toEqual({ Bedroom: "Living", Bath: "Bedroom", Living: "Bedroom" });
  });
});

describe("doors that hit a wall", () => {
  // One long wall along y = 3000 with another wall standing on it at x = 4000.
  const setup = async () => {
    const r = await run("add_walls", { walls: [[0, 0, 8000, 0], [8000, 0, 8000, 6000], [8000, 6000, 0, 6000], [0, 6000, 0, 0], [0, 3000, 8000, 3000], [4000, 3000, 4000, 0]].map(([x, y, u, v]) => ({ a: { x, y }, b: { x: u, y: v }, thickness: 100 })) });
    return { long: r.added[4].id as string, cross: r.added[5].id as string };
  };

  test("a doorway with the end of a wall in it: the warning's call moves the door", async () => {
    const { long, cross } = await setup();
    const r = await run("insert_symbols", { symbols: [door(4100, 2950, long)] });
    expect(said(r)).toMatch(new RegExp(`The door at .* in wall ${long} can't open: it runs into wall ${cross}\\. This place is free`));
    expect(execute(storeSession, "room.check")).toMatchObject({ data: { ok: false, problems: [{ problem: "door_hits_wall", wall: long, hits: [cross] }] } });
    const steps = undoSteps();
    expect((await run("insert_symbols", call(r, /can't open/))).warnings).toBeUndefined();
    expect(undoSteps()).toBe(steps + 1);
    expect(walls().find((w) => w.id === long)!.openings).toHaveLength(1);
    expect(doorProblems(doc())).toEqual([]);
    await run("undo", {});
    expect(walls().find((w) => w.id === long)!.openings![0].at).toBeCloseTo(4100, 3);
  });

  test("a door just over a wall is moved, and the answer says where to", async () => {
    const { long } = await setup();
    const r = await run("insert_symbols", { symbols: [door(4450, 2950, long)] });
    expect(r.warnings).toBeUndefined();
    expect(r.placed[0].movedTo.x).toBeGreaterThan(4450);
    expect(r.placed[0].movedTo.x).toBeLessThanOrEqual(4600);
  });

  test("a door beside a wall, or one that swings to the free side, is fine", async () => {
    const { long } = await setup();
    const r = await run("insert_symbols", { symbols: [door(3450, 2950, long), door(4550, 2950, long)] });
    expect(r.warnings).toBeUndefined();
    expect(r.placed.every((p: any) => !p.movedTo)).toBe(true);
  });

  test("too narrow a room: the door is turned to the other side", async () => {
    await run("add_walls", { walls: [[0, 0, 5000, 0], [0, 800, 5000, 800]].map(([x, y, u, v]) => ({ a: { x, y }, b: { x: u, y: v }, thickness: 100 })) });
    const [w] = walls();
    const r = await run("insert_symbols", { symbols: [door(2500, 50, w.id)] });
    expect(said(r)).toMatch(/can't open/);
    expect(call(r, /can't open/).symbols[0].position).toEqual({ x: 2500, y: -50 });
    // Windows and walls added later.
    await run("insert_symbols", call(r, /can't open/));
    expect(doorProblems(doc())).toEqual([]);
    const later = await run("add_walls", { walls: [{ a: { x: 0, y: -600 }, b: { x: 5000, y: -600 }, thickness: 100 }] });
    expect(said(later)).toMatch(/can't open.*There is no free place/);
    await run("insert_symbols", { symbols: [{ symbol: "window", position: { x: 1000, y: 0 }, wallId: w.id }] });
    expect(doorProblems(doc())).toHaveLength(1);
  });

  test("replace needs a door or window at that place, keeps its size and can change its kind", async () => {
    const { long } = await setup();
    await run("insert_symbols", { symbols: [door(2000, 2950, long, { scale: 0.8 })] });
    await expect(run("insert_symbols", { symbols: [door(1500, 2950, long, { replace: { x: 6000, y: 3000 } })] })).rejects.toThrow(/no door or window at 'replace'/);
    await expect(run("insert_symbols", { symbols: [{ symbol: "north", position: { x: 0, y: 0 }, replace: { x: 2000, y: 3000 } }] })).rejects.toThrow(/'replace' needs/);
    await run("insert_symbols", { symbols: [door(1500, 2950, long, { replace: { x: 2000, y: 3000 } })] });
    expect(walls().find((w) => w.id === long)!.openings).toMatchObject([{ at: 1500, width: 914.4 * 0.8 }]);
    await run("insert_symbols", { symbols: [{ symbol: "window", position: { x: 1500, y: 3000 }, wallId: long, replace: { x: 1500, y: 3000 } }] });
    expect(walls().find((w) => w.id === long)!.openings).toMatchObject([{ symbolId: "builtin:window" }]);
  });
});
