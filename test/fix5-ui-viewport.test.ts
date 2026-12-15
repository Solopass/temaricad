import { describe, expect, test } from "bun:test";
import { wheelZoomFactor } from "../src/canvas/controller";
import { resolveTypedPoint } from "../src/components/CoordinatesHUD";
import { clampPalettePos } from "../src/components/Palette";

describe("fix5 ui/viewport", () => {
  test("wheel zoom factor handles pixel, line and page modes", () => {
    expect(wheelZoomFactor(-100, 0, false)).toBeCloseTo(Math.exp(0.15));
    expect(wheelZoomFactor(-3, 1, false)).toBeCloseTo(Math.exp(0.15));
    expect(wheelZoomFactor(-1, 2, false)).toBeCloseTo(Math.exp(0.5));
    expect(wheelZoomFactor(-1, 2, true)).toBeCloseTo(Math.exp(2));
  });
  test("blank HUD edits are unset and inactive branches are not parsed", () => {
    const base = { x: 0, y: 0 };
    const pt = { x: 5, y: 7 };
    expect(resolveTypedPoint({ x: "  ", y: "" }, "mm" as never, base, pt)).toEqual(pt);
    // garbage in an inactive branch (x) must not throw when dx is active
    const p = resolveTypedPoint({ dx: "10", x: "garbage!!" }, "mm" as never, base, pt);
    expect(p.x).toBeCloseTo(10);
    expect(p.y).toBeCloseTo(7);
    const q = resolveTypedPoint({ len: "10", ang: "90", dx: "zzz" }, "mm" as never, base, pt);
    expect(q.x).toBeCloseTo(0);
    expect(q.y).toBeCloseTo(10);
  });
  test("palette clamp", () => {
    expect(clampPalettePos({ x: -5, y: 0 }, 500, 500, 100, 100)).toEqual({ x: 0, y: 20 });
  });
});
