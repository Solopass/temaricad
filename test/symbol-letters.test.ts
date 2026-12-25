// Letters in the app's own symbols can be read whichever way the symbol is turned.
import { expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { symbolTexts } from "../src/kernel/prims";
import type { Entity } from "../src/kernel/types";

type Placed = Extract<Entity, { kind: "symbol" }>;
const placed = (symbolId: string, deg: number) => {
  const s = new Session(newDocument());
  const r = execute(s, "symbol.place", { symbol: symbolId, at: [1000, 1000], rotationDeg: deg } as any);
  if (!r.ok) throw new Error(r.error.message);
  const e = s.doc.entities.find((x): x is Placed => x.kind === "symbol")!;
  const [t] = symbolTexts(e, s.index.ctx);
  const k = s.index.ctx?.layerScale?.(e.layerId) ?? 1;
  const up = 0.36 * t.height * k;
  return { deg: Math.round((t.rotation * 180) / Math.PI), middle: { x: t.position.x - Math.sin(t.rotation) * up, y: t.position.y + Math.cos(t.rotation) * up } };
};

test("never upside down, and in the same place of the symbol", () => {
  const [level, over] = [placed("builtin:outlet-gfci", 0), placed("builtin:outlet-gfci", 180)];
  expect([level.deg, over.deg]).toEqual([0, 0]);
  expect(over.middle.x - 1000).toBeCloseTo(1000 - level.middle.x, 6);
  expect(over.middle.y - 1000).toBeCloseTo(1000 - level.middle.y, 6);
  expect(placed("builtin:smoke", 90).deg).toBe(90);
  expect(placed("builtin:smoke", 270).deg).toBe(90);
  expect(placed("builtin:smoke", 135).deg).toBe(-45);
});
