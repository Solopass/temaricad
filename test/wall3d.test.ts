import { expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { MAX_SOLIDS, countSolids, readSolid } from "../src/kernel/solidItems";
import { BAR_SHAPES, PART_KINDS, WALL_PRESETS, type WallPart, placeParts, readWall, wallSolids, wallThickness } from "../src/kernel/wallBuild";

const run = (s: Session, c: string, a: Record<string, unknown>) => execute(s, c, a) as any;
const ok = (s: Session, c: string, a: Record<string, unknown>) => {
  const r = run(s, c, a);
  if (!r.ok) throw new Error(r.error.message);
  return r.data;
};

test("every ready wall is valid, fits in a view, and shows all its layers", () => {
  for (const w of WALL_PRESETS) {
    expect(readWall(w.wall)).toEqual(w.wall);
    const { solids, from } = wallSolids(w.wall);
    expect(countSolids(solids)).toBeLessThan(MAX_SOLIDS / 2);
    for (const s of solids) expect(readSolid(s)).toEqual(s);
    expect(new Set(from).size).toBe(w.wall.layers.length);
    const s = new Session();
    ok(s, "draw.wall3d", { at: [0, 0], from: w.id });
    for (const l of w.wall.layers) expect(s.doc.entities.some((e) => e.tags?.includes(l.name!))).toBe(true);
  }
});

test("layers stand one behind the other; what is within a layer adds nothing", () => {
  const wall = readWall({
    width: 1000,
    height: 1000,
    step: 100,
    layers: [
      { kind: "sheet", thickness: 10 },
      { kind: "gap", thickness: 20 },
      { kind: "sheet", thickness: 100 },
      { kind: "bars", within: true, runs: "across" },
      { kind: "sheet", thickness: 15, cut: { top: -40, left: 5 } },
    ],
  });
  expect(wallThickness(wall)).toBe(145);
  const p = placeParts(wall);
  expect(p.map((x) => [x.y0, x.y1])).toEqual([[0, 10], [10, 30], [30, 130], [30, 130], [130, 145]]);
  expect(p.map((x) => x.z1)).toEqual([800, 800, 900, 900, 1040]);
  expect(p[0].x1).toBe(900);
  // Girts stick out of the insulation at the side you see.
  expect(p[3].x1).toBeGreaterThan(p[2].x1);
  // Seen from the left, the layers step back on the left.
  expect(placeParts(wall, "left")[0]).toMatchObject({ x0: 100, x1: 1000 });
});

test("panels share the wall evenly, or keep their size and leave the rest", () => {
  const boxes = (l: Partial<WallPart>) => wallSolids(readWall({ width: 1000, height: 600, layers: [{ kind: "panels", thickness: 4, joint: 10, ...l }] })).solids.filter((s) => s.kind === "box");
  const [even] = boxes({});
  expect(even.w! * 2 + 10).toBeCloseTo(1000);
  expect(even.repeat).toEqual({ count: 2, dx: even.w! + 10 });
  const set = boxes({ w: 400, h: 600 } as never);
  expect(set.map((s) => [s.x, s.w, s.repeat?.count ?? 1])).toEqual([[0, 400, 2], [820, 180, 1]]);
});

test("every kind and every bar shape draws, both ways", () => {
  for (const shape of BAR_SHAPES)
    for (const runs of ["up", "across"]) {
      const s = new Session();
      ok(s, "draw.wall3d", { at: [0, 0], width: 900, height: 900, layers: [{ kind: "bars", name: "bar", thickness: 90, shape, runs, spacing: 300, material: "brushed-metal" }] });
      expect(s.doc.entities.length).toBeGreaterThan(5);
    }
  for (const kind of PART_KINDS.filter((k) => k !== "gap")) ok(new Session(), "draw.wall3d", { at: [0, 0], layers: [{ kind, thickness: 20 }] });
});

test("thinner insulation moves everything behind it, girts included, in one undo step", () => {
  const s = new Session();
  const { group } = ok(s, "draw.wall3d", { at: [0, 0], from: "aluminum-composite" });
  const before = ok(s, "wall3d.info", { id: group });
  const r = ok(s, "wall3d.edit", { id: group, change: [{ layer: "insulation", thickness: '4"' }] });
  expect(r.wall.thickness).toBeCloseTo(before.total - 50.8);
  const at = (n: string) => r.wall.layers.find((l: { name: string }) => l.name === n);
  expect(at("z-girts").back - at("z-girts").front).toBeCloseTo(101.6);
  expect(at("air barrier").front).toBeCloseTo(at("insulation").back);
  expect(r.group).toBe(group);
});

test("layers can be added, taken out and replaced, and the wall survives a file", () => {
  const s = new Session();
  const { group } = ok(s, "draw.wall3d", { at: [0, 0], from: "corrugated" });
  ok(s, "wall3d.edit", { id: group, add: [{ before: "insulation", kind: "clips", name: "clips", thickness: 12 }, { kind: "sheet", name: "drywall", thickness: 16 }], remove: ["air barrier"], view: "perspective-left" });
  const names = () => ok(s, "wall3d.info", { id: group }).layers.map((l: { name: string }) => l.name);
  expect(names()).toEqual(["ribbed panel", "clips", "insulation", "z-girts", "sheathing", "metal studs", "drywall"]);
  const back = parseDocument(serializeDocument(s.doc)).doc;
  expect(back.entities.find((e) => e.kind === "polyline" && e.view3d)).toEqual(s.doc.entities.find((e) => e.kind === "polyline" && e.view3d));
  expect(run(s, "solids.edit", { id: group, remove: [0] }).error.message).toContain("wall3d.edit");
  ok(s, "solids.edit", { id: group, view: "iso-right" });
  expect(names().length).toBe(7);
  // Copying the description over makes the same wall elsewhere.
  const { layers, width, height } = ok(s, "wall3d.info", { id: group });
  ok(new Session(), "draw.wall3d", { at: [0, 0], layers, width, height });
});

test("what is wrong is said by layer", () => {
  const s = new Session();
  const err = (a: Record<string, unknown>) => run(s, "draw.wall3d", { at: [0, 0], ...a }).error.message;
  expect(err({})).toContain("layers");
  expect(err({ from: "straw" })).toContain("aluminum-composite");
  expect(err({ layers: [{ kind: "sheet" }] })).toContain('layers[0]: missing "thickness"');
  expect(err({ layers: [{ kind: "sheet", thickness: 1, within: true }] })).toContain("layers[0]");
  expect(err({ layers: [{ kind: "sheet", thickness: 1, spacing: 4 }] })).toContain('unknown field "spacing"');
  expect(err({ width: 100, height: 100, step: 60, layers: [{ kind: "sheet", name: "a", thickness: 1 }, { kind: "sheet", thickness: 1 }, { kind: "sheet", thickness: 1 }] })).toContain("layers[0] (a)");
  expect(err({ width: 20, height: 100, layers: [{ kind: "bars", thickness: 50 }] })).toContain("not one bar fits");
});
