// Floor plans as they are read: whole square feet, and dimensions of the outside that stay outside.
import { expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { formatRoomArea } from "../src/kernel/units";

const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const house = () => {
  const s = new Session({ ...newDocument(), units: "architectural" });
  run(s, "room.add", { rooms: [{ name: "Living", x: 0, y: 0, width: "18'", height: "23'" }, { name: "Bath", x: "18' 4\"", y: 0, width: "7'", height: "23'" }], thickness: "6\"" });
  return s;
};
const told = (s: Session) => run(s, "check").problems.filter((p: any) => p.type === "dimension-inside");

test("room sizes are whole square feet; small ones keep a decimal", () => {
  const ft2 = 304.8 ** 2;
  expect(formatRoomArea(139.5 * ft2, "architectural")).toBe("140 sq ft");
  expect(formatRoomArea(32.953 * ft2, "feet")).toBe("33 sq ft");
  expect(formatRoomArea(4.46 * ft2, "engineering")).toBe("4.5 sq ft");
  expect(formatRoomArea(12.5e6, "mm")).toBe("12.50 m²");
  expect(house().doc.entities.some((e) => e.kind === "text" && e.text === "Living\n414 sq ft")).toBe(true);
});

test("an overall dimension that runs through the house is told, one outside or of a room is not", () => {
  const s = house();
  const o = "-6\"";
  run(s, "draw.dim", { type: "vertical", from: [o, o], to: [o, "23' 6\""], offset: "4'" });
  const west = told(s);
  expect(west).toHaveLength(1);
  expect(west[0].message).toContain("to the left of the building");
  const t = house();
  run(t, "draw.dim", { type: "vertical", from: [o, o], to: [o, "23' 6\""], offset: "-4'" });
  run(t, "draw.dim", { type: "horizontal", from: [o, o], to: ["9'", o], offset: "-3'" });
  run(t, "draw.dim", { type: "horizontal", from: [0, 0], to: ["18'", 0], offset: "5'" });
  expect(told(t)).toHaveLength(0);
  run(t, "draw.dim", { type: "aligned", from: [o, o], to: ["9'", o], offset: "3'" });
  expect(told(t)[0].message).toContain("below the building");
});
