// Drawings of the window and door types: draw.openingTypes (state/openingTypes) and the agent's draw_window_types.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { CadDocument, DimensionEntity, PolylineEntity } from "../src/kernel/types";
import { TYPES, typesOf } from "../src/state/openingTypes";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

type Any = Record<string, any>;
/** A box of four walls, 8 x 6 m: its bottom wall runs to the right with outdoors below. */
const house = () => {
  const s = new Session({ ...newDocument(), units: "mm" } as CadDocument);
  const run = (name: string, args: Any = {}): Any => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as Any;
  };
  run("room.add", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 8000, height: 6000 }], thickness: 150 });
  /** In the wall that is at x, y. */
  const put = (symbol: string, x: number, y: number, width: number, more: Any = {}) => {
    const w = s.doc.entities.find((e) => e.kind === "wall" && (Math.abs(e.a.y - e.b.y) < 1 ? Math.abs(e.a.y - y) < 160 : Math.abs(e.a.x - x) < 160)) as Any;
    return run("opening.add", { wall: w.id, symbol, at: Math.hypot(x - w.a.x, y - w.a.y), width, ...more });
  };
  const window = (x: number, y: number, width: number, more: Any = {}) => put("builtin:window", x, y, width, more);
  const door = (x: number, y: number, width: number) => put("builtin:door-single", x, y, width);
  return { s, run, window, door };
};
const parts = (doc: CadDocument) => typesOf(doc)[0].members;
const words = (doc: CadDocument) => parts(doc).flatMap((e) => (e.kind === "text" ? [e.text] : []));
const sizes = (doc: CadDocument) => parts(doc).filter((e): e is DimensionEntity => e.kind === "dimension").map((d) => `${d.dimType[0]}${Math.round(Math.hypot(d.points[0].x - d.points[1].x, d.points[0].y - d.points[1].y))}`).sort();

describe("draw.openingTypes", () => {
  test("draws each kind once, with its size, its letter and how many there are", () => {
    const { s, run, window } = house();
    window(1500, -75, 1200);
    window(4000, -75, 1200);
    window(6500, -75, 600);
    run("draw.schedule", { windowHeight: 1500, windowSill: 600, set: [{ mark: "A", type: "CASEMENT" }, { mark: "B", type: "AWNING", height: 600, remarks: "OBSCURE" }] });
    const r = run("draw.openingTypes");
    expect(r.types.map((t: Any) => [t.marks[0], t.count, t.type])).toEqual([["A", 2, "CASEMENT"], ["B", 1, "AWNING"]]);
    expect(r.notes).toBeUndefined();
    expect(sizes(s.doc)).toEqual(["h1200", "h600", "v1500", "v600"]);
    for (const w of ["A", "B", "CASEMENT", "SILL 600 MM ABOVE FLOOR", "2 PLACES", "1 PLACE", "OBSCURE"]) expect(words(s.doc)).toContain(w);
    const layer = s.doc.layers.find((l) => l.name === "Window types")!;
    expect(layer.scale).toBe(25);
    expect(parts(s.doc).every((e) => e.layerId === layer.id)).toBe(true);
    expect(run("check").problems).toEqual([]);
  });

  test("makes up no height, and says so", () => {
    const { s, run, window } = house();
    window(1500, -75, 1200);
    const r = run("draw.openingTypes");
    expect(r.types[0].height).toBeNull();
    expect(sizes(s.doc)).toEqual(["h1200"]);
    expect(words(s.doc)).toContain("HEIGHT NOT GIVEN");
    expect(r.notes.join(" ")).toContain("no letter or number on the plan yet");
  });

  test("dashed lines meet at the hinges, and one letter with both sides says so", () => {
    const tip = (doc: CadDocument) => {
      const [frame, dash] = [typesOf(doc)[0].carrier, parts(doc).find((e): e is PolylineEntity => e.kind === "polyline" && !e.closed && e.points.length === 3)!];
      const xs = frame.points.map((p) => p.x);
      return dash.points[1].x > (Math.min(...xs) + Math.max(...xs)) / 2 ? "right" : "left";
    };
    const drawn = (...flips: boolean[]) => {
      const { s, run, window } = house();
      flips.forEach((hingeFlip, i) => window(1500 + 2500 * i, -75, 700, { hingeFlip }));
      run("draw.schedule", { windowHeight: 1500, set: [{ mark: "A", type: "CASEMENT" }] });
      run("draw.openingTypes");
      return s.doc;
    };
    // Seen from outside the bottom wall, right on the plan is right in the picture.
    const doc = drawn(false);
    const wall = doc.entities.find((e) => e.kind === "wall" && e.openings?.length)! as Any;
    const right = wall.b.x > wall.a.x;
    expect(tip(doc)).toBe(right ? "left" : "right");
    expect(tip(drawn(true))).toBe(right ? "right" : "left");
    const said = (d: CadDocument) => words(d).join(" ").includes("HINGED LEFT AND RIGHT");
    expect([said(drawn(true, true)), said(drawn(true, false))]).toEqual([false, true]);
  });

  test("check says when a window has changed since", () => {
    const { s, run, window } = house();
    window(1500, -75, 700);
    run("draw.schedule", { windowHeight: 1500, set: [{ mark: "A", type: "CASEMENT" }] });
    run("draw.openingTypes");
    run("draw.schedule", { set: [{ mark: "A", height: 1300 }] });
    expect(run("check").problems.map((p: Any) => p.message).join()).toContain("draw.openingTypes");
    run("draw.openingTypes");
    expect(sizes(s.doc)).toEqual(["h700", "v1300"]);
    expect(run("check").problems).toEqual([]);
  });

  test("puts equal doors together, and keeps its place and settings when called again", () => {
    const { s, run, window, door } = house();
    door(1500, -75, 900);
    door(5000, -75, 900);
    door(8075, 3000, 800);
    window(1500, 6075, 1200);
    run("draw.schedule", { doorHeight: 2100, windowHeight: 1200 });
    const r = run("draw.openingTypes", { doors: true });
    expect(r.types.map((t: Any) => [t.kind, t.count])).toEqual([["window", 1], ["door", 2], ["door", 1]]);
    expect(words(s.doc).some((w) => /^DOORS \d, \d$/.test(w))).toBe(true);
    const [at, titles] = [typesOf(s.doc)[0].carrier.points[0], run("views.list").views.length];
    const again = run("draw.openingTypes");
    expect(again).toMatchObject({ replaced: true });
    expect(again.types).toHaveLength(3);
    expect(typesOf(s.doc)).toHaveLength(1);
    expect(typesOf(s.doc)[0].carrier.points[0]).toEqual(at);
    expect(run("views.list").views).toHaveLength(titles);
  });

  test("is still known after saving and opening", () => {
    const { s, run, window } = house();
    window(1500, -75, 1200);
    run("draw.openingTypes");
    const { doc } = parseDocument(serializeDocument(s.doc)) as Any as { doc: CadDocument };
    expect(typesOf(doc)[0].recipe).toEqual(typesOf(s.doc)[0].recipe);
  });

  test("says why it can't", () => {
    const { s } = house();
    expect(execute(s, "draw.openingTypes", {})).toMatchObject({ ok: false, error: { code: "no_result" } });
  });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws them in one step", async () => {
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }, host);
    const wall = S().doc.entities.find((e) => e.kind === "wall" && Math.abs(e.a.y - e.b.y) < 1)!.id;
    await runAgentTool("insert_symbols", { symbols: [{ symbol: "window", position: { x: 3000, y: 0 }, wallId: wall }] }, host);
    const r = (await runAgentTool("draw_window_types", {}, host)) as Any;
    expect(JSON.stringify(r)).toContain("schedule_openings");
    expect(S().doc.entities.some((e) => e.tags?.includes(TYPES) || (e.kind === "polyline" && e.openingTypes))).toBe(true);
    S().undo();
    expect(typesOf(S().doc)).toHaveLength(0);
  });
});
