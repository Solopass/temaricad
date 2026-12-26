// The room finish schedule: draw.roomSchedule, what the room tags keep, and the agent's schedule_rooms.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { readFinish, usualFinish } from "../src/kernel/roomFinish";
import type { CadDocument } from "../src/kernel/types";
import { roomSchedulesOf } from "../src/state/roomSchedule";
import { isRoomTag } from "../src/state/roomTags";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

type Any = Record<string, any>;
const ROOMS = [
  { name: "Living", x: 0, y: 0, width: 5000, height: 4000 },
  { name: "Bedroom", x: 5100, y: 0, width: 3500, height: 4000 },
  { name: "Bath", x: 0, y: 4100, width: 2400, height: 2500 },
  { name: "Bedroom", x: 2500, y: 4100, width: 6100, height: 2500 },
];
const house = (units = "mm") => {
  const s = new Session({ ...newDocument(), units } as CadDocument);
  const run = (name: string, args: Any = {}): Any => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as Any;
  };
  run("room.add", { rooms: ROOMS, thickness: 150 });
  return { s, run };
};
const table = (doc: CadDocument) => roomSchedulesOf(doc)[0].spec;
const refused = (s: Session, args: Any) => { const r = execute(s, "draw.roomSchedule", args); return r.ok ? "" : r.error.message; };

describe("draw.roomSchedule", () => {
  test("lists the rooms as one reads the plan, and makes nothing up", () => {
    const { s, run } = house();
    const r = run("draw.roomSchedule");
    expect(r.rooms.map((x: Any) => x.name)).toEqual(["BATH", "BEDROOM", "LIVING", "BEDROOM"]);
    expect(table(s.doc).title).toBe("ROOM FINISH SCHEDULE");
    expect(table(s.doc).rows[0]).toEqual(["ROOM", "FLOOR", "BASE", "WALLS", "CEILING", "CEILING HEIGHT (MM)"]);
    expect(table(s.doc).rows[1]).toEqual(["BATH", "", "", "", "", ""]);
    const notes = r.notes.join(" ");
    for (const w of ["Not all finishes are known", "No ceiling height is known", "More than one room is called BEDROOM"]) expect(notes).toContain(w);
    expect(run("check").problems.filter((p: Any) => p.type === "schedule")).toEqual([]);
  });

  test("what is given wins over what is usual, and all of it is one undo step", () => {
    const { s, run } = house();
    run("draw.roomSchedule", { usual: true, ceilingHeight: 2500, set: [{ room: "bath", floor: "SLATE", height: 2300 }, { at: [6000, 1000], floor: "CORK" }] });
    const rows = table(s.doc).rows;
    expect(rows[1].slice(0, 3)).toEqual(["BATH", "SLATE", "TILE"]);
    expect(rows[1][5]).toBe("2300");
    expect(rows[2].slice(0, 2)).toEqual(["BEDROOM", "CARPET"]);
    expect(rows[4].slice(0, 2)).toEqual(["BEDROOM", "CORK"]);
    expect(rows[4][5]).toBe("2500");
    run("undo");
    expect(roomSchedulesOf(s.doc)).toEqual([]);
    expect(s.doc.entities.filter(isRoomTag).some((e) => e.room.finish)).toBe(false);
  });

  test("numbers stay, a new room gets the next one, and they show under the names", () => {
    const { s, run } = house();
    const first = run("draw.roomSchedule", { numbers: true, usual: true });
    expect(first.rooms.map((x: Any) => x.number)).toEqual(["101", "102", "103", "104"]);
    const bath = () => s.doc.entities.filter(isRoomTag).find((e) => e.room.name === "Bath")!;
    expect(bath().text.split("\n").slice(0, 2)).toEqual(["Bath", "101"]);
    run("room.add", { rooms: [{ name: "Entry", x: 0, y: 6750, width: 2400, height: 2000 }], thickness: 150 });
    expect(run("check").problems.filter((p: Any) => p.type === "schedule")).toHaveLength(1);
    const again = run("draw.roomSchedule");
    expect(again.rooms.map((x: Any) => [x.number, x.name]).at(-1)).toEqual(["105", "ENTRY"]);
    expect(again.schedules[0].group).toBe(first.schedules[0].group);
    expect(roomSchedulesOf(s.doc)).toHaveLength(1);
    // Two can change places, but not share one.
    run("draw.roomSchedule", { set: [{ room: "101", number: "102" }, { room: "102", number: "101" }] });
    expect(bath().room.number).toBe("102");
    expect(refused(s, { set: [{ room: "Living", number: "102" }] })).toContain("taken by BATH");
    expect(refused(s, { set: [{ room: "Bedroom", number: "7" }] })).toContain('Give "at"');
    run("draw.roomSchedule", { numbers: false });
    expect(bath().text).not.toContain("102");
    expect(table(s.doc).rows[0]).not.toContain("NO.");
  });

  test("ceiling heights follow the roof plan, and porches are not listed", () => {
    const { s, run } = house("architectural");
    run("draw.roof", { plate: "8'-1 1/8\"" });
    run("draw.rect", { from: [0, -2000], to: [3000, -200] });
    run("room.tag", { name: "Porch", at: [1500, -1000] });
    const r = run("draw.roomSchedule", { set: [{ room: "Living", height: "9'" }] });
    expect(r.rooms.map((x: Any) => x.ceilingHeight)).toEqual(["8'-0\"", "8'-0\"", "9'-0\"", "8'-0\""]);
    expect(r.rooms.some((x: Any) => x.name === "PORCH")).toBe(false);
    run("draw.roof", { plate: "9'-1 1/8\"" });
    expect(run("check").problems.filter((p: Any) => p.type === "schedule")).toHaveLength(1);
    expect(table(s.doc).rows[1].at(-1)).toBe("8'-0\"");
    expect(run("draw.roomSchedule").rooms[0].ceilingHeight).toBe("9'-0\"");
  });

  test("finishes and the schedule survive saving, a DXF and copying", () => {
    const { s, run } = house();
    run("draw.roomSchedule", { numbers: true, usual: true, ceilingHeight: 2500 });
    const kept = (doc: CadDocument) => doc.entities.filter(isRoomTag).map((e) => [e.room.name, e.room.number, e.room.finish]);
    const back = (parseDocument(serializeDocument(s.doc)) as Any).doc as CadDocument;
    expect(kept(back)).toEqual(kept(s.doc));
    const dxf = importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc;
    expect(kept(dxf)).toEqual(kept(s.doc));
    expect(table(dxf).rows).toEqual(table(s.doc).rows);
  });

  test("says why it can't", () => {
    const { s, run } = house();
    expect(refused(s, { set: [{ room: "Attic", floor: "WOOD" }] })).toContain("There are BATH");
    expect(refused(s, { set: [{ at: [90000, 0], floor: "WOOD" }] })).toContain("no room with a name");
    expect(refused(s, { set: [{ floor: "WOOD" }] })).toContain('either "room" or "at"');
    expect(refused(s, { ceilingHeight: 0 })).toContain("greater than zero");
    expect(refused(new Session({ ...newDocument(), units: "mm" } as CadDocument), {})).toContain("no rooms with a name");
    run("draw.roomSchedule");
    const id = roomSchedulesOf(s.doc)[0].carrier.id;
    const r = execute(s, "table.edit", { id, set: [{ row: 1, column: 1, text: "WOOD" }] });
    expect(r.ok ? "" : r.error.message).toContain("draw.roomSchedule");
  });
});

test("usual finishes go by the name of the room", () => {
  expect(usualFinish("Master Bath").floor).toBe("TILE");
  expect(usualFinish("Master Bath").remarks).toContain("TUB");
  expect(usualFinish("WC").remarks).not.toContain("TUB");
  expect(usualFinish("BEDROOM 2").floor).toBe("CARPET");
  expect(usualFinish("Kitchen / Living").floor).toBe("WOOD");
  expect(usualFinish("Garage").floor).toContain("CONCRETE");
  expect(readFinish({ floor: 3, height: -1 })).toBeNull();
  expect(readFinish({ floor: "WOOD", height: "x", other: 1 })).toEqual({ floor: "WOOD" });
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws it in one step", async () => {
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }, host);
    const r = JSON.stringify(await runAgentTool("schedule_rooms", { set: [{ room: "Cabin", floor: "SLATE" }], usual: true, ceilingHeight: 2500 }, host));
    expect(r).toContain("SLATE");
    expect(r).toContain("proposal");
    expect(r).not.toContain("draw.");
    expect(roomSchedulesOf(S().doc)[0].spec.rows).toHaveLength(2);
  });
});
