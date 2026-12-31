import { describe, expect, test } from "bun:test";
import { hardwareArg, stockArg, trimArg } from "../src/api/commands/cutList";
import { type StockCount, usedOf } from "../src/state/cutStock";

describe("trim by side", () => {
  test("one amount, or one for all and those that differ", () => {
    expect(trimArg('1/4"')).toEqual({ margin: 6.35 });
    expect(trimArg('1/4", top=1/2"')).toEqual({ margins: { left: 6.35, right: 6.35, top: 12.7, bottom: 6.35 } });
    expect(trimArg("sides=5mm; top=0; bottom=0")).toEqual({ margins: { left: 5, right: 5, top: 0, bottom: 0 } });
    expect(trimArg('left=1", right=1", top=1", bottom=1"')).toEqual({ margin: 25.4 });
    expect(() => trimArg('top=1/2"')).toThrow();
    expect(() => trimArg('1/4", top=1/2')).toThrow();
  });
  test("a new trim takes the place of the old one", () => {
    const sided = stockArg({ sheet: "48 x 96 in", margin: '0, left=1/2"' })!;
    expect(sided.margins?.left).toBeCloseTo(12.7);
    expect(sided.margin).toBeUndefined();
    expect(stockArg({ gap: "6mm" }, sided)!.margins).toEqual(sided.margins!);
    const one = stockArg({ margin: "5mm" }, sided)!;
    expect(one.margin).toBe(5);
    expect(one.margins).toBeUndefined();
  });
  test("notches in or out", () => {
    expect(hardwareArg({ notches: "out" })).toEqual({ noNotches: true });
    expect(hardwareArg({ notches: "in" })).toEqual({ noNotches: false });
    expect(() => hardwareArg({ notches: "maybe" })).toThrow();
  });
  test("usedOf returns 0 instead of NaN or Infinity for zero-area stock", () => {
    const stock = { width: 0, height: 1000 } as StockCount;
    expect(usedOf(stock, { times: 1, places: [{ piece: 0, x: 0, y: 0, w: 100, h: 100, turned: false }] })).toBe(0);
    expect(usedOf({ width: 1000, height: 0 } as StockCount, { times: 1, places: [] })).toBe(0);
  });
});
