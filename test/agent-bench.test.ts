// The checks behind the agent's test drawings (bench/): a right drawing passes all of them, an
// empty or slightly wrong one doesn't.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { REQUESTS } from "../bench/requests";
import { host, picture } from "../bench/window";

const doc = () => useDocumentStore.getState().doc;
const run = (tool: string, args: object) => runAgentTool(tool, args, host) as Promise<any>;
const request = (id: string) => REQUESTS.find((r) => r.id === id)!;
const failed = (id: string, before = doc(), files: string[] = []) => request(id).check(doc(), before, files).filter(([, ok]) => !ok).map(([what]) => what);
async function start(id: string) {
  for (const [tool, args] of request(id).setup ?? []) await run(tool, args);
  return structuredClone(doc());
}
const circles = () => doc().entities.filter((e) => e.kind === "circle");
const wall = (ax: number, ay: number, bx: number, by: number) => ({ a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 200 });
async function house(w: number, h: number) {
  await run("new_drawing", { type: "building", units: "mm" });
  await run("add_walls", { walls: [wall(0, 0, w, 0), wall(w, 0, w, h), wall(w, h, 0, h), wall(0, h, 0, 0)] });
  return doc().entities.filter((e) => e.kind === "wall").map((e) => e.id);
}

beforeEach(() => useDocumentStore.getState().load(newDocument()));

describe("test drawings for the agent", () => {
  test("an empty drawing passes nothing that was asked for", () => {
    for (const r of REQUESTS) expect({ id: r.id, passed: r.check(newDocument(), newDocument(), []).filter(([, ok]) => ok) }).toEqual({ id: r.id, passed: [] });
  });

  test("plate", async () => {
    await run("new_drawing", { type: "part", units: "mm" });
    const hole = (x: number, y: number, r = 3) => ({ kind: "circle", center: { x, y }, r });
    await run("add_shapes", { shapes: [{ kind: "rect", center: { x: 0, y: 0 }, width: 100, height: 60 }, hole(-40, -20), hole(40, -20), hole(40, 20)] });
    expect(failed("plate")).toEqual(["exactly four holes", "a hole 10 mm in from every corner", "saved as plate.tcad"]);
    await run("add_shapes", { shapes: [hole(-40, 20)] });
    expect(failed("plate", doc(), ["plate.tcad"])).toEqual([]);
  });

  test("plate with its holes cut out", async () => {
    await run("new_drawing", { type: "part", units: "mm" });
    const plate = { kind: "rect", center: { x: 50, y: 30 }, width: 100, height: 60 };
    const cut = async (r: number) => {
      const holes = [10, 90].flatMap((x) => [10, 50].map((y) => ({ kind: "circle", center: { x, y }, r })));
      const { added } = await run("add_shapes", { shapes: [plate, ...holes] });
      return run("boolean", { op: "subtract", ids: added.map((e: { id: string }) => e.id) });
    };
    const wrong = await cut(4);
    expect(circles()).toEqual([]);
    expect(failed("plate", doc(), ["plate.tcad"])).toEqual(["holes are 6 mm across"]);
    await run("delete_entities", { ids: wrong.added });
    await cut(3);
    expect(failed("plate", doc(), ["plate.tcad"])).toEqual([]);
  });

  test("dimensions", async () => {
    const before = await start("dimensions");
    await run("add_dimensions", {
      dimensions: [
        { type: "horizontal", p1: { x: 0, y: 0 }, p2: { x: 120, y: 0 }, offset: -10 },
        { type: "vertical", p1: { x: 0, y: 0 }, p2: { x: 0, y: 80 }, offset: -10 },
      ],
    });
    expect(failed("dimensions", before)).toEqual(["hole diameter", "three dimensions, no more"]);
    await run("add_dimensions", { dimensions: [{ type: "diameter", id: circles()[0].id }] });
    expect(failed("dimensions", before)).toEqual([]);
  });

  test("edit", async () => {
    const before = await start("edit");
    expect(failed("edit", before)).toEqual(["the four holes are 8 mm across", "no old holes left"]);
    const small = circles().filter((c) => c.kind === "circle" && c.r === 3);
    await run("delete_entities", { ids: small.map((c) => c.id) });
    await run("add_shapes", { shapes: small.map((c) => ({ kind: "circle", center: (c as { center: object }).center, r: 4 })) });
    expect(failed("edit", before)).toEqual([]);
  });

  test("room", async () => {
    const [bottom, , top] = await house(4200, 3200);
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 1000, y: 3200 }, wallId: top }, { symbol: "window", position: { x: 3000, y: 3200 }, wallId: top }] });
    await run("tag_rooms", { rooms: [{ name: "Bedroom", at: { x: 2000, y: 1500 } }] });
    expect(failed("room")).toEqual(["door in the bottom wall"]);
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 2000, y: 0 }, wallId: bottom }] });
    expect(failed("room")).toEqual([]);
  });

  test("room and floor plan from inside sizes", async () => {
    await run("new_drawing", { type: "building", units: "mm" });
    const one = await run("add_rooms", { thickness: 200, rooms: [{ name: "Bedroom", x: 0, y: 0, width: 4000, height: 3000 }] });
    const { bottom, top } = one.rooms[0].walls;
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 2000, y: 0 }, wallId: bottom }, { symbol: "window", position: { x: 2000, y: 3000 }, wallId: top }] });
    expect(failed("room")).toEqual([]);

    useDocumentStore.getState().load(newDocument());
    await run("new_drawing", { type: "building", units: "mm" });
    const plan = await run("add_rooms", { style: "insulated", rooms: [{ name: "Living", x: 0, y: 0, width: 5000, height: 4000 }, { name: "Bedroom", x: 5100, y: 0, width: 3500, height: 4000 }] });
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 2000, y: 0 }, wallId: plan.rooms[0].walls.bottom }, { symbol: "door-single", position: { x: 5050, y: 2000 }, wallId: plan.rooms[0].walls.right }] });
    await run("set_sheet", { paper: "a3", landscape: true });
    await run("add_layout", { name: "Plan", scale: 50 });
    expect(failed("floor-plan")).toEqual([]);
  });

  test("floor plan", async () => {
    const outside = await house(9000, 6000);
    await run("add_walls", { walls: [wall(4500, 0, 4500, 6000)] });
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 2000, y: 0 }, wallId: outside[0] }] });
    await run("tag_rooms", { rooms: [{ name: "Kitchen", at: { x: 2000, y: 3000 } }, { name: "Bedroom", at: { x: 7000, y: 3000 } }] });
    expect(failed("floor-plan")).toEqual(["a door in every room", "outside walls insulated", "A3 paper", "layout at 1:50", "whole plan on the sheet"]);
    await run("set_wall_style", { walls: [{ ids: outside, style: "insulated" }] });
    await run("set_sheet", { paper: "a3", landscape: true });
    await run("add_layout", { name: "Plan", scale: 50 });
    // Two rooms, but only the kitchen has a door.
    expect(failed("floor-plan")).toEqual(["a door in every room"]);
    const inner = doc().entities.filter((e) => e.kind === "wall").at(-1)!.id;
    await run("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: 4500, y: 3000 }, wallId: inner }] });
    expect(failed("floor-plan")).toEqual([]);
    // A second name in the kitchen: the wall between the two is missing.
    await run("tag_rooms", { rooms: [{ name: "Study", at: { x: 1000, y: 1500 } }] });
    expect(failed("floor-plan")).toEqual(["a wall between all named rooms"]);
    await run("undo", {});
    // Pictures come from the same code as the PNG export.
    expect(picture()!.length).toBeGreaterThan(1000);
    expect(picture(doc().layouts![0].id)!.length).toBeGreaterThan(1000);
  });

  test("shelf", async () => {
    await run("new_drawing", { type: "part", units: "mm" });
    const { bbox } = await run("draw_solids", { name: "shelf", at: { x: 0, y: 0 }, solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 400, d: 300, h: 400, board: 18, repeat: { count: 3, dx: 400 } }] });
    await run("add_shapes", { shapes: [{ kind: "text", name: "title", text: "STACKING SHELF", position: { x: 0, y: -100 }, size: 50 }] });
    expect(failed("shelf")).toEqual(["the name is in the middle"]);
    await run("delete_entities", { ids: ["title"] });
    await run("add_shapes", { shapes: [{ kind: "text", text: "STACKING SHELF", position: { x: (bbox.minX + bbox.maxX) / 2, y: -100 }, size: 50, align: "center" }] });
    expect(failed("shelf")).toEqual([]);
  });
});
