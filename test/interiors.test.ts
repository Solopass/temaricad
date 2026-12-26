// Views of the inside walls of rooms: draw.interiors (state/interiors, kernel/interior) and the agent's draw_interiors.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { CadDocument, DimensionEntity } from "../src/kernel/types";
import { interiorsOf, roomsInside } from "../src/state/interiors";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

type Any = Record<string, any>;
const start = (name: string, width: number, height: number) => {
  const s = new Session({ ...newDocument(), units: "mm" } as CadDocument);
  const run = (command: string, args: Any = {}): Any => {
    const r = execute(s, command, args);
    if (!r.ok) throw new Error(`${command}: ${r.error.message}`);
    return r.data as Any;
  };
  run("room.add", { rooms: [{ name, x: 0, y: 0, width, height }], thickness: 150 });
  const symbol = (id: string, x: number, y: number, rotation = 0) => run("symbol.place", { symbol: `builtin:${id}`, at: [x, y], rotationDeg: rotation });
  const line = (points: number[][], closed = false) => run("draw.add", { entity: { kind: "polyline", points: points.map(([x, y]) => ({ x, y })), closed } });
  return { s, run, symbol, line };
};
const view = (doc: CadDocument, look: string) => interiorsOf(doc).find((v) => v.recipe.look === look)!;
const words = (doc: CadDocument, look: string) => view(doc, look).members.flatMap((e) => (e.kind === "text" ? [e.text] : []));
const sizes = (doc: CadDocument, look: string, way: "h" | "v") =>
  view(doc, look).members.filter((e): e is DimensionEntity => e.kind === "dimension" && e.dimType[0] === way).map((d) => Math.round(Math.hypot(d.points[0].x - d.points[1].x, d.points[0].y - d.points[1].y)));
const shows = (r: Any, look: string) => r.views.find((v: Any) => v.look === look)?.shows;

/** An L of counters along the top and the right wall, with the range in the right one. */
const kitchen = () => {
  const k = start("Kitchen", 4000, 3500);
  k.symbol("fridge", 400, 3110);
  k.symbol("sink", 2000, 3200);
  k.symbol("dishwasher", 2800, 3190);
  k.symbol("stove", 3665, 2000, -90);
  k.line([[800, 3500], [800, 2900], [3400, 2900], [3400, 2380]]);
  k.line([[3400, 1620], [3400, 900], [4000, 900]]);
  return k;
};

describe("draw.interiors", () => {
  test("a kitchen: counters turn the corner, stop at the range, and carry wall cabinets", () => {
    const { s, run } = kitchen();
    const r = run("draw.interiors");
    expect(r.views.map((v: Any) => v.title)).toEqual(["KITCHEN, NORTH", "KITCHEN, EAST"]);
    expect(shows(r, "up")).toEqual(["fridge", "counter", "sink", "dishwasher"]);
    const [room] = roomsInside(s.doc, s.index.ctx);
    const at = (way: string) => room.walls.find((w) => w.way === way)!.things.filter((t) => t.kind === "counter").map((t) => t.at.map(Math.round));
    // Across the picture one counts from left to right: on the right wall that is from the top of the plan down.
    expect(at("up")).toEqual([[800, 4000]]);
    expect(at("right")).toEqual([[-3500, -2380], [-1620, -900]]);
    expect(words(s.doc, "up")).toEqual(expect.arrayContaining(["REF", "DW"]));
    expect(words(s.doc, "right")).toEqual(expect.arrayContaining(["RANGE", "HOOD"]));
    // Counter, wall cabinets and ceiling, then the whole height.
    expect(sizes(s.doc, "up", "v")).toEqual([900, 470, 760, 310, 2440]);
    expect(run("check").problems).toEqual([]);
    const layer = s.doc.layers.find((l) => l.name === "Interior elevations")!;
    expect(layer.scale).toBe(25);
    expect(run("views.list").views).toHaveLength(2);
  });

  test("without wall cabinets, and drawn again in its place", () => {
    const { s, run } = kitchen();
    run("draw.interiors");
    const at = view(s.doc, "up").by;
    const again = run("draw.interiors", { cabinets: false });
    expect(again.views.every((v: Any) => v.replaced)).toBe(true);
    expect(interiorsOf(s.doc)).toHaveLength(2);
    expect(view(s.doc, "up").by).toEqual(at);
    expect(sizes(s.doc, "up", "v")).toEqual([900, 1540, 2440]);
    expect(run("draw.interiors").views).toHaveLength(2);
    expect(view(s.doc, "up").recipe.cabinets).toBe(false);
  });

  test("a bath: tub along one wall, its drain at another, toilet from its middle, mirror over the vanity", () => {
    const { s, run, symbol } = start("Bath", 2700, 1700);
    // The drain is at the left end of the symbol, turned to the top of the plan.
    symbol("tub", 400, 850, -90);
    symbol("toilet", 1200, 1330);
    symbol("vanity", 2080, 1410);
    const r = run("draw.interiors");
    expect(shows(r, "up")).toEqual(["toilet", "vanity"]);
    expect(shows(r, "left")).toEqual(["tub"]);
    expect(words(s.doc, "up")).toEqual(expect.arrayContaining(["TUB", "TILE", "MIRROR"]));
    const [room] = roomsInside(s.doc, s.index.ctx);
    const tub = (way: string) => room.walls.find((w) => w.way === way)!.things.find((t) => t.kind === "tub");
    expect(tub("up")).toMatchObject({ front: false, drain: 400 });
    expect(tub("down")!.drain).toBeUndefined();
    expect(tub("left")).toMatchObject({ front: true });
    // Tub to the middle of the toilet, from there to the vanity.
    expect(sizes(s.doc, "up", "h").slice(1, 3)).toEqual([420, 270]);
  });

  test("the line in a mark or an island is no counter", () => {
    const { s, run, symbol, line } = start("Kitchen", 5000, 5000);
    symbol("stove", 2500, 4670);
    line([[1000, 4400], [1430, 4400]]);
    line([[1500, 2000], [3500, 2000], [3500, 2900], [1500, 2900]], true);
    const r = run("draw.interiors");
    expect(r.views).toHaveLength(1);
    expect(shows(r, "up")).toEqual(["stove"]);
    expect(roomsInside(s.doc, s.index.ctx)[0].walls.flatMap((w) => w.things.map((t) => t.kind))).toEqual(["stove"]);
  });

  test("draws only the part of a long wall that something stands at", () => {
    const { s, run, symbol } = start("Great Room", 9000, 5000);
    symbol("stove", 8000, 4670);
    symbol("fridge", 7000, 4620);
    const r = run("draw.interiors");
    expect(r.views[0].title).toBe("KITCHEN, NORTH");
    const xs = view(s.doc, "up").carrier.points.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(3000);
  });

  test("a room without fixtures when it is named, with its doors and windows from inside", () => {
    const { s, run } = start("Bedroom", 4000, 3500);
    expect(execute(s, "draw.interiors", {})).toMatchObject({ ok: false, error: { code: "no_result" } });
    const top = s.doc.entities.find((e) => e.kind === "wall" && Math.min(e.a.y, e.b.y) > 3400)! as Any;
    // Hinges at the wall's own end: the picture has them where the plan has them.
    run("opening.add", { wall: top.id, symbol: "builtin:window", at: 1000, width: 600, hingeFlip: true });
    run("draw.schedule", { windowHeight: 1500, set: [{ mark: "A", type: "CASEMENT" }] });
    const r = run("draw.interiors", { rooms: ["bedroom"] });
    expect(r.views.map((v: Any) => v.look)).toEqual(["up", "right", "down", "left"]);
    expect(shows(r, "up")).toEqual(["window"]);
    const dash = view(s.doc, "up").members.find((e) => e.kind === "polyline" && !e.closed && e.points.length === 3)! as Any;
    const toRight = dash.points[1].x > dash.points[0].x;
    expect(toRight).toBe(top.b.x > top.a.x);
    expect(execute(s, "draw.interiors", { rooms: ["Attic"] })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("check says when the plan has changed, and drawing again puts it right", () => {
    const { s, run, symbol } = kitchen();
    run("draw.interiors");
    symbol("washer", 1000, 400, 180);
    expect(run("check").problems.filter((p: Any) => p.type === "interior")).toEqual([]);
    const fridge = s.doc.entities.find((e) => e.kind === "symbol" && e.symbolId === "builtin:fridge")!;
    run("move", { ids: [fridge.id], by: [20, 0] });
    expect(run("check").problems.filter((p: Any) => p.type === "interior")).toHaveLength(1);
    run("draw.interiors");
    expect(run("check").problems.filter((p: Any) => p.type === "interior")).toEqual([]);
  });

  test("is still known after saving, and in a DXF", () => {
    const { s, run } = kitchen();
    run("draw.interiors");
    const { doc } = parseDocument(serializeDocument(s.doc)) as Any as { doc: CadDocument };
    expect(interiorsOf(doc).map((v) => v.recipe)).toEqual(interiorsOf(s.doc).map((v) => v.recipe));
    const back = importDxf(exportDxf(s.doc, s.index.ctx ?? {}));
    expect(interiorsOf(back.doc)).toHaveLength(2);
  });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws them in one step", async () => {
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_rooms", { rooms: [{ name: "Bath", x: 0, y: 0, width: 3000, height: 2500 }], thickness: 115 }, host);
    await runAgentTool("insert_symbols", { symbols: [{ symbol: "toilet", position: { x: 1500, y: 2140 } }] }, host);
    const r = (await runAgentTool("draw_interiors", {}, host)) as Any;
    expect(JSON.stringify(r)).toContain("BATH, NORTH");
    expect(interiorsOf(S().doc)).toHaveLength(1);
    S().undo();
    expect(interiorsOf(S().doc)).toHaveLength(0);
  });
});
