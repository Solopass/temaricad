import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { pointInRings, ringArea } from "../src/kernel/regionOps";
import { SOLID_VIEWS } from "../src/kernel/solidViews";
import { type Sweep, type Vec3, drawSolids, insetOutline, projectPoint } from "../src/kernel/solids";

type Box = { x: number; y: number; z: number; w: number; d: number; h: number };
const sweep = (b: Box, color = "#808080"): Sweep => ({ axis: "y", outline: [{ x: b.x, y: b.z }, { x: b.x + b.w, y: b.z }, { x: b.x + b.w, y: b.z + b.h }, { x: b.x, y: b.z + b.h }], from: b.y, length: b.d, color });
const EYES = { "iso-right": [1, -1, 1], "iso-left": [-1, -1, 1], "front-right": [Math.SQRT1_2 / 2, -1, Math.SQRT1_2 / 2], "front-left": [-Math.SQRT1_2 / 2, -1, Math.SQRT1_2 / 2] } as const;
const colour = (i: number) => `#${(0x203040 + i * 0x0b0503).toString(16)}`;

/** Which box a line of sight meets first, and on which axis: worked out without the code under test. */
function firstHit(boxes: Box[], view: keyof typeof EYES, at: Vec3): { box: number; axis: number; clear: number } | null {
  const e = EYES[view];
  const p = [at.x, at.y, at.z];
  const hits = boxes.flatMap((b, box) => {
    const lo = [b.x, b.y, b.z];
    const hi = [b.x + b.w, b.y + b.d, b.z + b.h];
    let near = Infinity, far = -Infinity, axis = 0;
    for (let k = 0; k < 3; k++) {
      const [s, t] = [(lo[k] - p[k]) / e[k], (hi[k] - p[k]) / e[k]].sort((a, c) => a - c);
      if (t < near) ((near = t), (axis = k));
      far = Math.max(far, s);
    }
    return near > far + 1e-6 ? [{ box, axis, t: near }] : [];
  }).sort((a, b) => b.t - a.t);
  return hits.length ? { box: hits[0].box, axis: hits[0].axis, clear: hits.length > 1 ? hits[0].t - hits[1].t : Infinity } : null;
}

describe("3D views", () => {
  test("every visible spot shows the box that is really in front, also where boxes cross or touch", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    let compared = 0;
    for (let round = 0; round < 12; round++) {
      // Whole numbers on a coarse grid, so faces often line up exactly.
      const boxes = Array.from({ length: 7 }, () => ({ x: rnd(8) * 10, y: rnd(8) * 10, z: rnd(8) * 10, w: 10 + rnd(5) * 10, d: 10 + rnd(5) * 10, h: 10 + rnd(5) * 10 }));
      const view = SOLID_VIEWS[round % 4];
      const pic = drawSolids(boxes.map((b, i) => sweep(b, colour(i))), view);
      // One colour per box and direction, read from a view of that box alone.
      const looks = boxes.map((b, i) => drawSolids([sweep(b, colour(i))], view).areas);
      for (let n = 0; n < 150; n++) {
        const at = { x: rnd(1300) / 10 + 0.0137, y: rnd(1300) / 10 + 0.0271, z: rnd(1300) / 10 + 0.0393 };
        const spot = projectPoint(view, at);
        const hit = firstHit(boxes, view, at);
        if (hit && hit.clear < 0.5) continue;
        const shown = pic.areas.filter((a) => pointInRings(spot, [a.outer, ...a.holes]));
        if (!hit) expect(shown).toEqual([]);
        else {
          expect(shown.length).toBe(1);
          expect(shown[0].color).toBe(looks[hit.box].find((a) => pointInRings(spot, [a.outer]))!.color);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(300);
  });

  test("the order of the solids doesn't matter", () => {
    const boxes = [{ x: 0, y: 0, z: 0, w: 100, d: 50, h: 20 }, { x: 10, y: 10, z: 20, w: 20, d: 20, h: 60 }, { x: 60, y: -20, z: 0, w: 20, d: 20, h: 90 }].map((b, i) => sweep(b, colour(i)));
    const sum = (s: Sweep[]) => {
      const by: Record<string, number> = {};
      for (const a of drawSolids(s, "iso-right").areas) by[a.color] = Math.round((by[a.color] ?? 0) + Math.abs(ringArea(a.outer)) - a.holes.reduce((n, h) => n + Math.abs(ringArea(h)), 0));
      return by;
    };
    expect(sum([...boxes].reverse())).toEqual(sum(boxes));
  });

  test("a board that is too thick leaves nothing inside", () => {
    const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }];
    expect(insetOutline(sq, 10)!.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[10, 10], [90, 10], [90, 50], [10, 50]]);
    expect(insetOutline(sq, 30)).toBeNull();
  });
});

describe("draw.solids", () => {
  const run = (args: Record<string, unknown>, s = new Session()) => ({ s, r: execute(s, "draw.solids", args) as any });
  const box = { kind: "box", x: 0, y: 0, z: 0, w: 100, d: 50, h: 40 };

  test("one box: three areas, three outlines, placed by its lower left corner, one undo step", () => {
    const { s, r } = run({ solids: [box], at: [10, 20], view: "front-right", tags: ["crate"] });
    expect(r.ok).toBe(true);
    expect(s.doc.entities.length).toBe(6);
    expect(s.doc.entities.every((e) => e.groups?.[0] === r.data.group && e.tags?.[0] === "crate")).toBe(true);
    const deep = 50 * (Math.SQRT1_2 / 2);
    expect(r.data.bbox.map((v: number) => +v.toFixed(6))).toEqual([10, 20, 110 + deep, 60 + deep].map((v) => +v.toFixed(6)));
    s.undo();
    expect(s.doc.entities.length).toBe(0);
  });

  test("a shelf box is hollow, shows its back panel, and repeats", () => {
    const { s, r } = run({ solids: [{ ...box, board: 5, back: "#112233", repeat: { count: 3, dx: 100 } }], at: [0, 0], view: "front-left" });
    expect(r.ok).toBe(true);
    expect(s.doc.entities.filter((e) => e.style?.color === "#112233" && e.style.fill).length).toBe(3);
    expect(r.data.bbox[2]).toBeCloseTo(300 + 50 * (Math.SQRT1_2 / 2), 6);
  });

  test("a cylinder is one smooth surface: a top and a side outline", () => {
    const { s } = run({ solids: [{ kind: "cylinder", x: 0, y: 0, z: 0, r: 20, length: 100 }], at: [0, 0] });
    expect(s.doc.entities.filter((e) => !e.style?.fill).length).toBe(2);
  });

  test("mistakes are named and nothing is drawn", () => {
    for (const [solid, says] of [
      [{ kind: "ball" }, /solids\[0\]: "kind" must be box/],
      [{ ...box, h: 0 }, /"h" must be greater than zero/],
      [{ ...box, height: 3 }, /unknown field "height".*x, y, z, w, d, h/],
      [{ ...box, board: 25 }, /too thick/],
      [{ ...box, back: "#ffffff" }, /give "board" too/],
      [{ ...box, repeat: { count: 2 } }, /needs dx, dy or dz/],
      [{ kind: "slab", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], z: 0, h: 5 }, /go round an area/],
    ] as const) {
      const { s, r } = run({ solids: [solid], at: [0, 0] });
      expect(r.ok).toBe(false);
      expect(r.error.message).toMatch(says);
      expect(s.doc.entities.length).toBe(0);
    }
  });
});
