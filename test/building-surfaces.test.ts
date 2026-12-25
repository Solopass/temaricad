// Fills with real sizes (siding, shingles, tile, ...) and the electrical and laundry symbols.
import { expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { dxfFills } from "../src/io/dxfFills";
import { entityHatch, hatchScale, patternById, PATTERNS } from "../src/kernel/hatch";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import type { Entity } from "../src/kernel/types";

const wall = (fill: string): Entity => ({ id: `w-${fill}`, layerId: "0", kind: "polyline", closed: true, points: [[0, 10], [3000, 10], [3000, 2448.4], [0, 2448.4]].map(([x, y]) => ({ x, y })), style: { fill } }) as Entity;

test("8 ft of lap siding has 16 courses at any layer scale", () => {
  const p = patternById("lap-siding")!;
  for (const layer of [1, 48, 96]) expect(entityHatch(wall("lap-siding"), p.id, hatchScale(p, layer)).result!.segs.length).toBe(16);
  expect(entityHatch(wall("lap-siding"), p.id, hatchScale(p, 48, 2)).result!.segs.length).toBe(8);
  // A drafting pattern still follows the paper.
  expect(hatchScale(patternById("ansi31")!, 48, 2)).toBe(96);
});

test("no surface is too dense for the side of a house, and DXF gets the same sizes", () => {
  const side = [[0, 0], [12192, 0], [12192, 6000], [0, 6000]].map(([x, y]) => ({ x, y }));
  const surfaces = PATTERNS.filter((p) => p.real);
  expect(surfaces.length).toBeGreaterThan(4);
  for (const p of surfaces) {
    expect(entityHatch({ id: "s", layerId: "0", kind: "polyline", closed: true, points: side } as Entity, p.id, 1).result!.dense).toBe(false);
    const [fill] = dxfFills({ fill: p.id }, [side], 48, "#000000");
    expect(fill).toMatchObject({ t: "lines", scale: 1 });
  }
  const [lap] = dxfFills({ fill: "lap-siding" }, [side], 48, "#000000");
  expect(Math.abs((lap as any).lines[0].step.y)).toBeCloseTo(152.4, 6);
});

test("every built-in symbol can be placed or cut into a wall", () => {
  const s = new Session(newDocument());
  execute(s, "draw.wall", { id: "w", from: [0, 0], to: [40000, 0], thickness: 150 } as any);
  let at = 0;
  for (const d of BUILTIN_SYMBOLS) {
    at += 3000;
    const r = d.opening ? execute(s, "opening.add", { wall: "w", symbol: d.id, at } as any) : execute(s, "symbol.place", { symbol: d.id, at: [at, 5000] } as any);
    expect(r.ok ? d.id : `${d.id}: ${r.error.message}`).toBe(d.id);
    if (!d.opening) at -= 3000;
  }
  expect(new Set(BUILTIN_SYMBOLS.map((d) => d.id)).size).toBe(BUILTIN_SYMBOLS.length);
});
