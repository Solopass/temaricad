// A new 3D wall is large enough to read at the drawing's scale, whatever that is.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { dimGeometry, dimStyleOf } from "../src/kernel/dimensions";
import type { CadDocument, DimensionEntity } from "../src/kernel/types";
import { WALL_PRESETS, wallRecipe } from "../src/kernel/wallBuild";
import { PERSPECTIVE_VIEWS } from "../src/kernel/solidViews";
import { applySolidView } from "../src/state/solidViewEdit";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const draw = (args: Record<string, unknown> = {}, layerScale?: number) => {
  const s = new Session(newDocument());
  const run = (command: string, a: Record<string, unknown>) => {
    const r = execute(s, command, a);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  if (layerScale) run("layer.set", { layer: s.doc.activeLayerId, scale: layerScale });
  return { s, run, r: run("draw.wall3d", { at: [0, 0], from: "aluminum-composite", group: "w", notes: true, ...args }) };
};
const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension");

/** The closest two dimension numbers stand to each other, in heights of their letters. A number is about twice as wide as high. */
const apart = (doc: CadDocument) => {
  const k = doc.layers.find((l) => l.id === doc.activeLayerId)!.scale;
  const t = dims(doc).map((d) => dimGeometry(d, k, dimStyleOf(doc), doc.units).text!);
  let least = Infinity;
  t.forEach((a, i) => t.slice(i + 1).forEach((b) => (least = Math.min(least, Math.max(Math.abs(a.pos.y - b.pos.y), Math.abs(a.pos.x - b.pos.x) / 2) / (dimStyleOf(doc).textHeight * k)))));
  return least;
};

test.each(WALL_PRESETS.map((p) => p.id))("%s: the thicknesses don't overlap on a new 1/4\" sheet", (from) => {
  const { s } = draw({ from });
  expect(s.doc.layers[0].scale).toBe(48);
  expect(dims(s.doc).length).toBeGreaterThan(1);
  expect(apart(s.doc)).toBeGreaterThan(1.1);
});

test("the size goes with the layer's scale, and the dimensions stay real", () => {
  const real = draw({ scale: 1 });
  for (const [layerScale, size] of [[1, 1], [12, 1], [24, 1.75], [48, 3.5], [96, 7]]) {
    const { s, r } = draw({}, layerScale);
    expect(r.scale).toBe(size);
    expect(r.bbox[2]).toBeCloseTo(real.r.bbox[2] * size, 4);
    expect(dims(s.doc).map((d) => d.real)).toEqual(dims(real.s.doc).map((d) => d.real));
  }
});

test("a large wall is not blown up past a letter sheet, and a given scale is kept", () => {
  const { r } = draw({ width: "20'", height: "10'" });
  expect(r.scale).toBeGreaterThanOrEqual(1);
  expect(Math.max(r.bbox[2], r.bbox[3]) / 48).toBeLessThanOrEqual(120);
  expect(draw({ scale: 1 }).r.scale).toBe(1);
});

test("a changed wall keeps its size", () => {
  const { s, run } = draw();
  const height = () => {
    const b = run("wall3d.edit", { id: "w", change: [{ layer: "insulation", thickness: "4\"" }] }).bbox;
    return b[3] - b[1];
  };
  expect(height()).toBeGreaterThan(4500);
  expect(apart(s.doc)).toBeGreaterThan(1.1);
});

test("the 3D Wall window draws it the same size, with its middle where the view is", () => {
  const S = () => useDocumentStore.getState();
  S().load(newDocument());
  const { wall } = WALL_PRESETS.find((p) => p.id === "aluminum-composite")!;
  expect(applySolidView(null, wallRecipe(wall, { ...PERSPECTIVE_VIEWS["perspective-right"] }), { x: 100, y: 200 }, true)).toBe(true);
  const pts = S().doc.entities.flatMap((e) => (e.kind === "polyline" ? e.points : []));
  const [x, y] = [pts.map((p) => p.x), pts.map((p) => p.y)];
  const { bbox } = draw().r;
  expect(Math.max(...x) - Math.min(...x)).toBeCloseTo(bbox[2], 3);
  expect((Math.max(...x) + Math.min(...x)) / 2).toBeCloseTo(100, 3);
  expect((Math.max(...y) + Math.min(...y)) / 2).toBeCloseTo(200, 3);
  expect(apart(S().doc)).toBeGreaterThan(1.1);
});
