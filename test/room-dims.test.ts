// Dimensions inside rooms: draw.roomDims (state/roomDims) and the agent's dimension_plan with inside.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { dimGeometry, dimStyleOf, textBox } from "../src/kernel/dimensions";
import type { CadDocument, DimensionEntity } from "../src/kernel/types";
import { ROOM_DIMS, roomSpans } from "../src/state/roomDims";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

type Any = Record<string, any>;
const plan = (rooms: Any[]) => {
  const s = new Session({ ...newDocument(), units: "mm" } as CadDocument);
  const run = (name: string, args: Any = {}): Any => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as Any;
  };
  if (rooms.length) run("room.add", { rooms, thickness: 150 });
  return { s, run };
};
const ours = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension" && !!e.tags?.includes(ROOM_DIMS));
const sizes = (doc: CadDocument) => ours(doc).map((d) => `${d.dimType[0]}${Math.round(Math.hypot(d.points[0].x - d.points[1].x, d.points[0].y - d.points[1].y))}`).sort();

test("a room with a corner cut out has two widths and two lengths, and slanted walls none", () => {
  const ring = (p: number[][]) => p.map(([x, y]) => ({ x, y }));
  const ell = roomSpans(ring([[0, 0], [6000, 0], [6000, 3000], [2000, 3000], [2000, 5000], [0, 5000]]));
  expect(ell.map((s) => [s.way, s.to - s.from])).toEqual([["x", 6000], ["y", 5000], ["y", 3000], ["x", 2000]]);
  const roof = roomSpans(ring([[0, 0], [4000, 0], [3000, 2000], [1000, 2000]]));
  expect(roof.map((s) => [s.way, s.to - s.from])).toEqual([["y", 2000]]);
});

describe("draw.roomDims", () => {
  const ROOMS = [
    { name: "Living", x: 0, y: 0, width: 5000, height: 4000 },
    { name: "Bedroom", x: 5100, y: 0, width: 3500, height: 4000 },
    { name: "Bath", x: 0, y: 4100, width: 2400, height: 2500 },
  ];
  test("measures every room between its walls, and the same two walls once", () => {
    const { s, run } = plan(ROOMS);
    const r = run("draw.roomDims");
    expect(r).toMatchObject({ name: ROOM_DIMS, rooms: 3 });
    expect(r.notes).toBeUndefined();
    expect(sizes(s.doc)).toEqual(["h2400", "h3500", "h5000", "v2500", "v4000"]);
    expect(run("check").problems).toEqual([]);
  });

  test("numbers lie on no name, no door swing and no furniture", () => {
    const { s, run } = plan(ROOMS);
    const wall = s.doc.entities.find((e) => e.kind === "wall" && Math.abs(e.a.x - 5050) < 60 && Math.abs(e.b.x - 5050) < 60)!;
    run("opening.add", { wall: wall.id, at: 1000, symbol: "builtin:door-single" });
    run("draw.rect", { from: [1500, 700], to: [3500, 1300] });
    run("draw.roomDims");
    const k = s.doc.layers[0].scale;
    for (const d of ours(s.doc)) {
      const box = textBox(dimGeometry(d, k, dimStyleOf(s.doc), s.doc.units).text!);
      const [x0, x1, y0, y1] = [Math.min(...box.map((p) => p.x)), Math.max(...box.map((p) => p.x)), Math.min(...box.map((p) => p.y)), Math.max(...box.map((p) => p.y))];
      expect(x1 < 1500 || x0 > 3500 || y1 < 700 || y0 > 1300).toBe(true);
    }
    expect(run("check").problems.filter((p: Any) => p.type === "text-overlap")).toEqual([]);
  });

  test("again after a wall has moved it replaces its own, and check says when", () => {
    const { s, run } = plan(ROOMS);
    run("draw.planDims");
    const outside = s.doc.entities.filter((e) => e.tags?.includes("plan dimensions")).length;
    run("draw.roomDims");
    const before = ours(s.doc).length;
    const right = s.doc.entities.find((e) => e.kind === "wall" && e.a.x > 8500 && e.b.x > 8500)!;
    run("move", { ids: [right.id], by: [-500, 0] });
    expect(run("check").problems.some((p: Any) => p.message.includes("draw.roomDims"))).toBe(true);
    const again = run("draw.roomDims");
    expect(again.replaced).toBe(before);
    expect(sizes(s.doc)).toContain("h3000");
    expect(run("check").problems.some((p: Any) => p.message.includes("draw.roomDims"))).toBe(false);
    expect(s.doc.entities.filter((e) => e.tags?.includes("plan dimensions"))).toHaveLength(outside);
    run("undo");
    expect(sizes(s.doc)).toContain("h3500");
  });

  test("a size that somebody has dimensioned is not given twice, and one without a place is named", () => {
    const { s, run } = plan([{ name: "Hall", x: 0, y: 0, width: 5000, height: 4000 }]);
    run("draw.dim", { type: "horizontal", from: [0, 1000], to: [5000, 1000], offset: 0 });
    run("draw.roomDims");
    expect(sizes(s.doc)).toEqual(["v4000"]);
    const small = plan([{ name: "Shaft of a very long name", x: 0, y: 0, width: 700, height: 700 }]);
    const r = execute(small.s, "draw.roomDims", {});
    expect(r.ok ? "" : r.error.message).toContain("Shaft of a very long name");
  });

  test("says why it can't", () => {
    const { s } = plan([]);
    expect(execute(s, "draw.roomDims", {})).toMatchObject({ ok: false, error: { code: "no_result" } });
  });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("gets them with inside, in the same call as the outside", async () => {
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }, host);
    const r = (await runAgentTool("dimension_plan", { inside: true }, host)) as Any;
    expect(JSON.stringify(r)).toContain('"insideRooms":2');
    expect(ours(S().doc)).toHaveLength(2);
    S().undo();
    expect(S().doc.entities.some((e) => e.kind === "dimension")).toBe(false);
  });
});
