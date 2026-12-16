import { describe, expect, test } from "bun:test";
import { EntityIndex, dist, snap } from "../src/kernel";
import { interpretInput, parseCoord, resolveCommand } from "../src/input/commandLine";

describe("command line", () => {
  test("names and aliases start the matching tool", () => {
    expect(resolveCommand("line")).toEqual({ type: "tool", tool: "line" });
    expect(resolveCommand("L")).toEqual({ type: "tool", tool: "line" });
    expect(resolveCommand("MOVE")).toEqual({ type: "tool", tool: "modify", method: "move" });
    expect(resolveCommand("co")).toEqual({ type: "tool", tool: "modify", method: "copy" });
    expect(resolveCommand("TR")).toEqual({ type: "tool", tool: "trim" });
    expect(resolveCommand("EX")).toEqual({ type: "tool", tool: "extend" });
    expect(resolveCommand("O")).toEqual({ type: "tool", tool: "offset" });
    expect(resolveCommand("F")).toEqual({ type: "tool", tool: "fillet" });
    expect(resolveCommand("RO")).toEqual({ type: "run", id: "arrange.rotate" });
    expect(resolveCommand("SCALE")).toEqual({ type: "run", id: "arrange.scale" });
    expect(resolveCommand("MI")).toEqual({ type: "tool", tool: "modify", method: "mirror" });
    expect(resolveCommand("nope")).toBeNull();
  });

  test("absolute, relative, and polar points", () => {
    const base = { x: 10, y: 20 };
    expect(parseCoord("100,50", "mm", base)).toEqual({ x: 100, y: 50 });
    expect(parseCoord("@5, -2", "mm", base)).toEqual({ x: 15, y: 18 });
    const polar = parseCoord("@50<90", "mm", base)!;
    expect(polar.x).toBeCloseTo(10, 6);
    expect(polar.y).toBeCloseTo(70, 6);
    expect(parseCoord("LINE", "mm", base)).toBeNull();
  });

  test("an empty line repeats when idle and finishes while a command is running", () => {
    expect(interpretInput("", { units: "mm", base: { x: 0, y: 0 }, busy: false }).type).toBe("repeat");
    expect(interpretInput("  ", { units: "mm", base: { x: 0, y: 0 }, busy: true }).type).toBe("finish");
    expect(interpretInput("move", { units: "mm", base: { x: 0, y: 0 }, busy: false })).toEqual({
      type: "action",
      action: { type: "tool", tool: "modify", method: "move" },
    });
    const pt = interpretInput("@10,0", { units: "mm", base: { x: 1, y: 2 }, busy: true });
    expect(pt).toEqual({ type: "point", p: { x: 11, y: 2 } });
  });
});

describe("object snap tracking", () => {
  const idx = new EntityIndex([]);
  const settings = { modifiers: { alignment: true }, tolerance: 0.6, angleStep: Math.PI / 2 };

  test("a polar ray from an acquired point pulls the cursor onto the line", () => {
    const res = snap({ x: 30, y: 0.4 }, idx, settings, { anchors: [{ x: 0, y: 0 }] });
    expect(res.kind).toBe("track");
    expect(res.point.y).toBeCloseTo(0, 6);
    expect(res.point.x).toBeCloseTo(30, 6);
    expect(res.guides.length).toBeGreaterThan(0);
  });

  test("two acquired points meet at the crossing of their rays", () => {
    const res = snap({ x: 10.3, y: 4.7 }, idx, settings, { anchors: [{ x: 0, y: 5 }, { x: 10, y: 0 }] });
    expect(dist(res.point, { x: 10, y: 5 })).toBeLessThan(1e-6);
    expect(res.guides.length).toBe(2);
  });
});
