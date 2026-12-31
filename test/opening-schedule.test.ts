// Door and window numbers on a floor plan and their schedules: draw.schedule and the agent's schedule_openings.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { DOOR_NUMBERS, WINDOW_NUMBERS } from "../src/kernel/openingTags";
import type { TextEntity, WallEntity } from "../src/kernel/types";
import { schedulesOf } from "../src/state/openingSchedule";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";
import { storeSession } from "../src/state/storeSession";

const FT = 304.8;
const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const door = (s: Session, wall: string, at: number, symbol = "door-single", more: object = {}) => run(s, "opening.add", { wall, at: at * FT, symbol: `builtin:${symbol}`, ...more });
/** 24 x 16 ft, an inner wall at 10 ft: LIVING at the right, BED at the left. Walls run with the building at their left. */
function house(units = "architectural", [right, left] = ["Living", "Bed"]) {
  const s = new Session({ ...newDocument(), units } as any);
  const wall = (id: string, a: number[], b: number[]) => run(s, "draw.wall", { id, from: a.map((v) => v * FT), to: b.map((v) => v * FT), thickness: 152.4 });
  wall("south", [0, 0], [24, 0]);
  wall("east", [24, 0], [24, 16]);
  wall("north", [24, 16], [0, 16]);
  wall("west", [0, 16], [0, 0]);
  wall("inner", [10, 0], [10, 16]);
  door(s, "inner", 8, "door-single", { hingeFlip: false });
  door(s, "south", 16, "door-single", { hingeFlip: false });
  door(s, "south", 5, "window");
  door(s, "north", 6, "window");
  door(s, "west", 8, "window", { scale: 2 });
  run(s, "room.tag", { name: right, at: [17 * FT, 11 * FT] });
  run(s, "room.tag", { name: left, at: [5 * FT, 11 * FT] });
  return s;
}
const numbers = (s: { doc: { entities: any[] } }, tag: string) => s.doc.entities.filter((e): e is TextEntity => e.kind === "text" && !!e.tags?.includes(tag));
const rows = (s: { doc: any }, kind: string) => schedulesOf(s.doc).find((t) => t.spec.openings === kind)?.spec.rows;
const wallOf = (s: Session, id: string) => s.doc.entities.find((e) => e.id === id) as WallEntity;
const problems = (s: Session) => run(s, "check").problems.filter((p: any) => p.type === "schedule");

describe("draw.schedule", () => {
  test("doors one by one with their rooms and hand, windows by kind, sizes in feet and inches", () => {
    const s = house();
    const r = run(s, "draw.schedule", { doorHeight: "6'-8\"" });
    expect(rows(s, "door")).toEqual([
      ["MARK", "LOCATION", "WIDTH", "HEIGHT", "HAND", "TYPE"],
      ["1", "LIVING / EXTERIOR", `3'-0"`, `6'-8"`, "LH", "SWING"],
      ["2", "BED / LIVING", `3'-0"`, `6'-8"`, "LH", "SWING"],
    ]);
    expect(rows(s, "window")).toEqual([["MARK", "QTY", "WIDTH", "HEIGHT"], ["A", "2", `3'-0"`, ""], ["B", "1", `6'-0"`, ""]]);
    expect(numbers(s, DOOR_NUMBERS).map((t) => t.text).sort()).toEqual(["1", "2"]);
    expect(numbers(s, WINDOW_NUMBERS).map((t) => t.text).sort()).toEqual(["A", "A", "B"]);
    // Heights are asked for, not made up.
    expect(r.usual).toEqual({ windowHeight: `4'-0"`, windowSill: `2'-8"` });
    expect(r.notes[0]).toContain("windows A, B");
    expect(run(s, "check").problems).toEqual([]);
  });

  test("the hand of a door: from outside, or from the side it is pushed", () => {
    // Every way to hang the front door. The wall runs to the right, with outdoors below it.
    const hand = (hingeFlip: boolean, swingFlip: boolean, wall = "south") => {
      const s = house();
      const w = wallOf(s, wall);
      const at = w.openings!.find((o) => o.symbolId === "builtin:door-single")!;
      s.commit({ label: "", ops: [{ op: "replace", before: w, after: { ...w, openings: w.openings!.map((o) => (o === at ? { ...o, hingeFlip, swingFlip } : o)) } }] });
      return run(s, "draw.schedule").doors[wall === "south" ? 0 : 1].hand;
    };
    // Into the house, seen from below: hinges at the left, then at the right.
    expect([hand(false, false), hand(true, false)]).toEqual(["LH", "RH"]);
    // Out of the house towards that person.
    expect([hand(false, true), hand(true, true)]).toEqual(["LHR", "RHR"]);
    // An inside door has no reverse.
    expect([hand(false, false, "inner"), hand(true, false, "inner"), hand(false, true, "inner"), hand(true, true, "inner")]).toEqual(["LH", "RH", "RH", "LH"]);
  });

  test("numbers stay when the plan changes, and the tables follow", () => {
    const s = house();
    run(s, "draw.schedule");
    door(s, "south", 21, "window");
    door(s, "east", 8, "door-double");
    expect(problems(s)).toHaveLength(3);
    const where = schedulesOf(s.doc).map((t) => t.at);
    run(s, "draw.schedule");
    expect(problems(s)).toEqual([]);
    expect(rows(s, "door")!.map((r) => r.slice(0, 3).join())).toEqual(["MARK,LOCATION,WIDTH", `1,LIVING / EXTERIOR,3'-0"`, `2,BED / LIVING,3'-0"`, `3,LIVING / EXTERIOR,6'-0"`]);
    expect(rows(s, "window")![1][1]).toBe("3");
    expect(schedulesOf(s.doc)).toHaveLength(2);
    expect(schedulesOf(s.doc)[0].at).toEqual(where[0]);
    // The table that grew doesn't run into the one below it.
    expect(schedulesOf(s.doc)[1].at.y).toBeLessThan(where[1].y);
    // A door that goes leaves its number free: a new one doesn't take it.
    const w = wallOf(s, "inner");
    s.commit({ label: "", ops: [{ op: "replace", before: w, after: { ...w, openings: [] } }] });
    door(s, "inner", 12);
    expect(run(s, "draw.schedule").doors.map((d: any) => d.mark)).toEqual(["1", "3", "4"]);
    expect(run(s, "draw.schedule", { renumber: true }).doors.map((d: any) => d.mark)).toEqual(["1", "2", "3"]);
    // Nothing to do is no step to undo.
    const before = s.doc;
    run(s, "draw.schedule");
    expect(s.doc).toBe(before);
  });

  test("a window that differs gets its own letter; types and remarks get a column", () => {
    const s = house();
    run(s, "draw.schedule", { windowHeight: 1200, windowSill: 900 });
    const r = run(s, "draw.schedule", { set: [{ at: [18 * FT, 16 * FT], height: 600, sill: 1500 }, { mark: "B", type: "CASEMENT", remarks: "TEMPERED GLASS" }] });
    expect(r.windows.map((w: any) => [w.mark, w.count])).toEqual([["A", 1], ["B", 1], ["C", 1]]);
    expect(rows(s, "window")![0]).toEqual(["MARK", "QTY", "WIDTH", "HEIGHT", "SILL HEIGHT", "TYPE", "REMARKS"]);
    expect(rows(s, "window")![2].slice(5)).toEqual(["CASEMENT", "TEMPERED GLASS"]);
    // A new window of a known width joins its kind, with its height.
    door(s, "north", 18, "window", { scale: 2 });
    const b = run(s, "draw.schedule").windows.find((w: any) => w.mark === "B");
    expect(b).toMatchObject({ count: 2, type: "CASEMENT" });
  });

  test("other numbers, and what can't be", () => {
    const s = house();
    run(s, "draw.schedule", { set: [{ mark: "1", newMark: "2" }, { mark: "2", newMark: "1" }] });
    expect(run(s, "draw.schedule").doors.map((d: any) => d.location)).toEqual(["BED / LIVING", "LIVING / EXTERIOR"]);
    expect(() => run(s, "draw.schedule", { set: [{ mark: "1", newMark: "2" }] })).toThrow(/taken/);
    expect(() => run(s, "draw.schedule", { set: [{ mark: "A", newMark: "B" }] })).toThrow(/another kind/);
    expect(() => run(s, "draw.schedule", { set: [{ mark: "9", height: 3 }] })).toThrow(/There are A, B, 1, 2|There are 1, 2, A, B/);
    expect(() => run(s, "draw.schedule", { set: [{ mark: "1" }] })).toThrow(/nothing to change/);
    expect(() => run(new Session(newDocument()), "draw.schedule")).toThrow(/no doors or windows/);
    const t = schedulesOf(s.doc)[0].carrier.id;
    expect(() => run(s, "table.edit", { id: t, set: [{ row: 1, column: 1, text: "X" }] })).toThrow(/draw.schedule/);
    run(s, "table.edit", { id: t, title: "DOORS" });
    run(s, "draw.schedule", { doorHeight: 2100 });
    expect(schedulesOf(s.doc).some((x) => x.spec.title === "DOORS")).toBe(true);
  });

  test("equal doors can share a number", () => {
    const s = house();
    run(s, "draw.schedule", { doors: "type" });
    expect(rows(s, "door-types")).toEqual([["MARK", "QTY", "WIDTH", "HEIGHT", "HAND", "TYPE"], ["1", "2", `3'-0"`, "", "LH", "SWING"]]);
    // It stays that way, until it is changed back.
    expect(run(s, "draw.schedule").doors).toHaveLength(1);
    expect(run(s, "draw.schedule", { doors: "each" }).doors.map((d: any) => d.mark)).toEqual(["1", "2"]);
  });

  test("numbers are clear of the dimensions, whichever comes first, and take nothing from a room", () => {
    for (const units of ["architectural", "mm"])
      for (const first of ["draw.planDims", "draw.schedule"]) {
        const s = house(units);
        const area = run(s, "room.list").rooms?.map((r: any) => r.area);
        run(s, first);
        const alone = first === "draw.schedule" ? null : s.doc.entities.filter((e) => e.kind === "dimension");
        const r = run(s, first === "draw.schedule" ? "draw.planDims" : "draw.schedule");
        expect(r.notes?.join() ?? "").not.toMatch(/stands between|no free place/);
        const all = s.doc.entities.filter((e) => e.kind === "dimension");
        if (alone) expect(all).toEqual(alone);
        // Still where a second look wants them.
        const tags = numbers(s, DOOR_NUMBERS).concat(numbers(s, WINDOW_NUMBERS)).map((e) => e.id);
        run(s, "draw.schedule");
        expect(numbers(s, DOOR_NUMBERS).concat(numbers(s, WINDOW_NUMBERS)).map((e) => e.id)).toEqual(tags);
        expect(run(s, "room.list").rooms?.map((x: any) => x.area)).toEqual(area);
        expect(run(s, "check").problems).toEqual([]);
      }
  });

  test("a number moved by hand to a free place stays there", () => {
    const s = house();
    run(s, "draw.schedule");
    const [t] = numbers(s, DOOR_NUMBERS).filter((e) => e.text === "1");
    const ids = s.doc.entities.filter((e) => e.groups?.at(-1) === t.groups!.at(-1)).map((e) => e.id);
    run(s, "move", { ids, by: [0, 800] });
    const at = numbers(s, DOOR_NUMBERS).find((e) => e.text === "1")!.position;
    run(s, "draw.schedule", { doorHeight: 2032 });
    expect(numbers(s, DOOR_NUMBERS).find((e) => e.text === "1")!.position).toEqual(at);
  });

  test("saving keeps numbers, heights and the schedule; damaged ones are dropped", () => {
    const s = house();
    run(s, "draw.schedule", { doorHeight: 2032, set: [{ mark: "A", remarks: "TEMPERED" }] });
    const back = parseDocument(serializeDocument(s.doc)) as any;
    expect(back.doc.entities).toEqual(s.doc.entities);
    const bad = JSON.parse(serializeDocument(s.doc));
    const w = JSON.stringify(bad).replace(/"height":2032/g, '"height":-5');
    expect((parseDocument(w) as any).doc.entities.find((e: any) => e.id === "inner").openings[0].height).toBeUndefined();
    // A DXF holds them too, for when it comes back.
    const dxf = importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc;
    const schedule = (d: typeof s.doc) => d.entities.flatMap((e) => (e.kind === "wall" ? (e.openings ?? []).map((o) => [o.mark, Math.round(o.height ?? 0), o.remarks]) : [])).sort();
    expect(schedule(dxf)).toEqual(schedule(s.doc));
    expect(execute(new Session(dxf), "check").ok).toBe(true);
    expect(schedulesOf(dxf)).toHaveLength(2);
    expect(problems(new Session(dxf))).toEqual([]);
  });
});

describe("in the app", () => {
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  const agent = (name: string, args: object = {}) => runAgentTool(name, args, host) as Promise<any>;
  beforeEach(() => useDocumentStore.getState().load(openDoc()));

  test("the agent's schedule_openings is one undo step and asks for heights", async () => {
    await agent("new_drawing", { type: "building", units: "architectural" });
    const r = await agent("add_rooms", { thickness: "6 in", rooms: [{ name: "Studio", x: 0, y: 0, width: "20 ft", height: "14 ft" }] });
    await expect(agent("schedule_openings")).rejects.toThrow(/insert_symbols/);
    await agent("insert_symbols", { symbols: [{ symbol: "door-single", position: { x: "10 ft", y: 0 }, wallId: r.rooms[0].walls.bottom }, { symbol: "window", position: { x: "10 ft", y: "14 ft" }, wallId: r.rooms[0].walls.top }] });
    const depth = useDocumentStore.getState().undoStack.length;
    const made = await agent("schedule_openings", { doorHeight: "6 ft 8 in" });
    expect(made).toMatchObject({ numbers: 2, doors: [{ mark: "1", height: `6'-8"`, location: "STUDIO / EXTERIOR" }], windows: [{ mark: "A", height: null }] });
    expect(made.tellUser).toContain("Heights are missing");
    expect(useDocumentStore.getState().undoStack.length).toBe(depth + 1);
    const again = await agent("schedule_openings", { set: [{ at: { x: "10 ft", y: "14 ft" }, height: "4 ft", type: "SLIDING" }] });
    expect(again.windows).toMatchObject([{ mark: "A", height: `4'-0"`, type: "SLIDING" }]);
    expect(again.tellUser).toBeUndefined();
    await expect(agent("edit_table", { name: "door schedule", rows: [["x"]] })).rejects.toThrow(/schedule_openings/);
  });

  test("double swing and pocket doors report hands", () => {
    const s = house();
    door(s, "east", 8, "door-double", { swingFlip: false });
    door(s, "north", 16, "door-double", { swingFlip: true });
    door(s, "inner", 4, "door-pocket", { hingeFlip: false });
    const doors = run(s, "draw.schedule").doors;
    const hands = doors.map((d: any) => d.hand);
    expect(hands).toContain("LH/RH");
    expect(hands).toContain("LHR/RHR");
    expect(hands.some((h: string) => h === "PKT L" || h === "PKT R")).toBe(true);
  });

  test("doors can be numbered by room (101A, 102A) and persist on rerun", () => {
    const s = house();
    const res = run(s, "draw.schedule", { doors: "room", renumber: true });
    expect(res.doors.map((d: any) => d.mark)).toEqual(["101A", "102A"]);
    expect(numbers(s, DOOR_NUMBERS).map((t) => t.text).sort()).toEqual(["101A", "102A"]);
    // Adding a second door to LIVING keeps 101A/102A and assigns 101B without re-specifying doors: "room".
    door(s, "east", 8, "door-single");
    const next = run(s, "draw.schedule");
    expect(next.doors.map((d: any) => d.mark).sort()).toEqual(["101A", "101B", "102A"]);
  });

  test("two rooms of one name have numbers of their own, and a number in a name stays that room's", () => {
    const marks = (first: string, second: string) => {
      const s = house("architectural", [first, second]);
      return run(s, "draw.schedule", { doors: "room", renumber: true }).doors.map((d: any) => d.mark).sort();
    };
    expect(marks("Bed", "Bed")).toEqual(["101A", "102A"]);
    expect(marks("Living", "Office 101")).toEqual(["101A", "102A"]);
    expect(marks("Office 101", "Living")).toEqual(["101A", "102A"]);
  });
});

describe("schedules follow the plan in the app", () => {
  beforeEach(() => useDocumentStore.getState().load({ ...openDoc(), units: "architectural" } as any));
  const app = storeSession as unknown as Session;

  test("a new door gets its number and its row in the same undo step, and undo takes all of it back", () => {
    run(app, "draw.wall", { id: "south", from: [0, 0], to: [24 * FT, 0], thickness: 152.4 });
    door(app, "south", 16);
    run(app, "draw.schedule", {});
    const before = useDocumentStore.getState().undoStack.length;
    door(app, "south", 6, "door-single", { swingFlip: true });
    expect(useDocumentStore.getState().undoStack.length).toBe(before + 1);
    expect(numbers(app, DOOR_NUMBERS).map((t) => t.text).sort()).toEqual(["1", "2"]);
    expect(wallOf(app, "south").openings!.map((o) => o.mark).sort()).toEqual(["1", "2"]);
    expect(rows(app, "door")!.length).toBe(3);
    expect(problems(app)).toEqual([]);
    useDocumentStore.getState().undo();
    expect(wallOf(app, "south").openings).toHaveLength(1);
    expect(numbers(app, DOOR_NUMBERS).map((t) => t.text)).toEqual(["1"]);
    expect(rows(app, "door")!.length).toBe(2);
  });

  test("a locked schedule doesn't stop the edit of a wall, and check says it is behind", () => {
    run(app, "draw.wall", { id: "south", from: [0, 0], to: [24 * FT, 0], thickness: 152.4 });
    door(app, "south", 16);
    run(app, "draw.schedule", {});
    const s = useDocumentStore.getState();
    const table = schedulesOf(s.doc)[0];
    s.commit({ label: "lock", ops: table.members.map((e) => ({ op: "replace" as const, before: e, after: { ...e, locked: true } })) });
    door(app, "south", 6);
    expect(wallOf(app, "south").openings).toHaveLength(2);
    expect(problems(app).length).toBeGreaterThan(0);
  });
});

test("a new door without hardware of its own joins the type that has it", () => {
  const s = house();
  run(s, "draw.schedule", { doors: "type" });
  run(s, "draw.schedule", { set: [{ mark: "1", hardware: "LEVER", roughOpening: '38" x 82"' }] });
  door(s, "inner", 3, "door-single", { hingeFlip: false });
  const doors = run(s, "draw.schedule").doors;
  expect(doors).toHaveLength(1);
  expect(doors[0]).toMatchObject({ count: 3, hardware: "LEVER" });
});
