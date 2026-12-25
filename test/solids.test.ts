import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { pointInRings, ringArea } from "../src/kernel/regionOps";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { cameraFor } from "../src/kernel/camera3d";
import { type OrbitView, SOLID_VIEWS } from "../src/kernel/solidViews";
import { type Sweep, type Vec3, drawSolids, insetOutline, solidsBox } from "../src/kernel/solids";

type Box = { x: number; y: number; z: number; w: number; d: number; h: number };
const sweep = (b: Box, color = "#808080"): Sweep => ({ axis: "y", outline: [{ x: b.x, y: b.z }, { x: b.x + b.w, y: b.z }, { x: b.x + b.w, y: b.z + b.h }, { x: b.x, y: b.z + b.h }], from: b.y, length: b.d, color });
const EYES = { "iso-right": [1, -1, 1], "iso-left": [-1, -1, 1], "front-right": [Math.SQRT1_2 / 2, -1, Math.SQRT1_2 / 2], "front-left": [-Math.SQRT1_2 / 2, -1, Math.SQRT1_2 / 2] } as const;
const colour = (i: number) => `#${(0x203040 + i * 0x0b0503).toString(16)}`;

/** Which box a line of sight meets first, and on which axis: worked out without the code under test. */
function firstHit(boxes: Box[], e: readonly number[], at: Vec3): { box: number; axis: number; clear: number } | null {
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
        const spot = cameraFor(view, solidsBox([])).project(at);
        const hit = firstHit(boxes, EYES[view], at);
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

  test("a plate with many blocks in front, apart and over each other, shows between them", () => {
    let seed = 5;
    const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    const boxes = [{ x: 0, y: 40, z: 0, w: 400, d: 10, h: 300 }, ...Array.from({ length: 70 }, () => ({ x: rnd(38) * 10, y: rnd(2) * 10, z: rnd(28) * 10, w: 10 + rnd(3) * 10, d: 10 + rnd(2) * 10, h: 10 + rnd(3) * 10 }))];
    const pic = drawSolids(boxes.map((b, i) => sweep(b, colour(i))), "front-right");
    const seen = { plate: 0, block: 0 };
    for (let n = 0; n < 600; n++) {
      const at = { x: rnd(4000) / 10 + 0.0137, y: 40, z: rnd(3000) / 10 + 0.0393 };
      const hit = firstHit(boxes, EYES["front-right"], at);
      if (!hit || hit.clear < 0.5) continue;
      const shown = pic.areas.filter((a) => pointInRings(cameraFor("front-right", solidsBox([])).project(at), [a.outer, ...a.holes]));
      expect(shown.map((a) => a.solid)).toEqual([hit.box]);
      seen[hit.box ? "block" : "plate"]++;
    }
    expect(Math.min(seen.plate, seen.block)).toBeGreaterThan(100);
  });

  test("the same holds in perspective, from any side", () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    let compared = 0;
    for (let round = 0; round < 16; round++) {
      const boxes = Array.from({ length: 7 }, () => ({ x: rnd(8) * 10, y: rnd(8) * 10, z: rnd(8) * 10, w: 10 + rnd(5) * 10, d: 10 + rnd(5) * 10, h: 10 + rnd(5) * 10 }));
      const view: OrbitView = { turn: rnd(360) - 180, tilt: rnd(150) - 70, perspective: [0, 20, 60, 100][round % 4] };
      const solids = boxes.map((b, i) => sweep(b, colour(i)));
      const pic = drawSolids(solids, view);
      // Where the eye is, found from its description: on the line through the middle, so far off that the ball round all boxes fills the angle.
      const [lo, hi] = [0, 1].map((k) => ["x", "y", "z"].map((a, i) => (k ? Math.max : Math.min)(...boxes.map((b) => b[a as "x"] + k * [b.w, b.d, b.h][i]))));
      const mid = lo.map((v, i) => (v + hi[i]) / 2);
      const [t, u] = [(view.turn * Math.PI) / 180, (view.tilt * Math.PI) / 180];
      const back = [Math.sin(t) * Math.cos(u), -Math.cos(t) * Math.cos(u), Math.sin(u)];
      const far = view.perspective ? Math.hypot(...hi.map((v, i) => v - lo[i])) / 2 / Math.sin((view.perspective * Math.PI) / 360) : 0;
      const cam = cameraFor(view, solidsBox(solids));
      for (let n = 0; n < 150; n++) {
        const at = { x: rnd(1300) / 10 + 0.0137, y: rnd(1300) / 10 + 0.0271, z: rnd(1300) / 10 + 0.0393 };
        // Points beyond the ball could be behind the eye.
        if (far && Math.hypot(at.x - mid[0], at.y - mid[1], at.z - mid[2]) > far * 0.7) continue;
        const towards = far ? mid.map((m, i) => m + back[i] * far - [at.x, at.y, at.z][i]) : back;
        const l = Math.hypot(...towards);
        const hit = firstHit(boxes, towards.map((v) => v / l), at);
        if (hit && hit.clear < 1) continue;
        const spot = cam.project(at);
        const shown = pic.areas.filter((a) => pointInRings(spot, [a.outer, ...a.holes]));
        if (!hit) expect(shown).toEqual([]);
        else {
          expect(shown.map((a) => a.solid)).toEqual([hit.box]);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(300);
  });

  test("perspective: far edges are shorter, sizes are true in the middle, and the near corner stays put", () => {
    const box = [sweep({ x: 0, y: 0, z: 0, w: 100, d: 100, h: 100 })];
    const cam = cameraFor({ turn: 0, tilt: 0, perspective: 40 }, solidsBox(box));
    const wide = (y: number) => cam.project({ x: 100, y, z: 0 }).x - cam.project({ x: 0, y, z: 0 }).x;
    expect(wide(50)).toBeCloseTo(100, 6);
    expect(wide(0)).toBeGreaterThan(105);
    expect(wide(100)).toBeLessThan(95);
    expect(cam.project({ x: 0, y: 0, z: 0 })).toEqual({ x: 0, y: 0 });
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

  test("a rail runs left to right, and a perspective view can be asked for by name or by angles", () => {
    const rail = { kind: "rail", points: [{ y: 0, z: 0 }, { y: 50, z: 0 }, { y: 50, z: 10 }, { y: 0, z: 10 }], x: 0, w: 200 };
    const { s, r } = run({ solids: [rail], at: [0, 0], view: "front-right" });
    expect(r.data.bbox[2]).toBeCloseTo(200 + 50 * (Math.SQRT1_2 / 2), 6);
    const box = run({ solids: [{ kind: "box", x: 0, y: 0, z: 0, w: 200, d: 50, h: 10 }], at: [0, 0], view: "front-right" });
    expect(s.doc.entities.length).toBe(box.s.doc.entities.length);
    expect(run({ solids: [rail], at: [0, 0], view: "perspective-left" }).r.ok).toBe(true);
    const own = run({ solids: [rail], at: [0, 0], view: { turn: 20, perspective: 0 } });
    expect((execute(own.s, "solids.info", { id: own.r.data.group }) as any).data.view).toEqual({ turn: 20, tilt: 20, perspective: 0 });
    expect(run({ solids: [rail], at: [0, 0], view: { turn: 500 } }).r.error.message).toMatch(/view.turn.*-180 to 180/);
    expect(run({ solids: [rail], at: [0, 0], view: "sideways" }).r.error.message).toMatch(/perspective-right/);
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

describe("changing a 3D view", () => {
  const solids = [
    { kind: "box", name: "panel", x: 0, y: 0, z: 0, w: 1000, d: 57, h: 1000, color: "#8fa39a" },
    { kind: "box", name: "insulation", x: 0, y: 57, z: 0, w: 1000, d: '6"', h: 1100, layer: "INSULATION" },
  ];
  const start = () => {
    const s = new Session();
    execute(s, "layer.add", { name: "INSULATION" });
    execute(s, "draw.rect", { from: [-500, -500], to: [-400, -400] });
    const layer = s.doc.layers[0].name;
    const r = execute(s, "draw.solids", { solids, at: [100, 200], view: "perspective-right", layer, tags: ["wall-m1"] }) as any;
    expect(r.ok).toBe(true);
    execute(s, "draw.circle", { center: [0, 0], r: 5 });
    return { s, group: r.data.group as string };
  };
  const run = (s: Session, name: string, args: Record<string, unknown>) => execute(s, name, args) as any;
  const shapes = (s: Session, g: string) => s.doc.entities.filter((e) => e.groups?.includes(g)) as any[];
  const outlines = (s: Session, g: string) => shapes(s, g).map((e) => e.points.map((p: any) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]));

  test("the pieces sit on their own layers and carry their names", () => {
    const { s, group } = start();
    const layer = s.doc.layers.find((l) => l.name === "INSULATION")!.id;
    const wool = shapes(s, group).filter((e) => e.tags.includes("insulation"));
    expect(wool.length).toBeGreaterThan(2);
    expect(wool.every((e) => e.layerId === layer && e.tags.includes("wall-m1"))).toBe(true);
    expect(shapes(s, group).filter((e) => e.tags.includes("panel")).every((e) => e.layerId === s.doc.layers[0].id)).toBe(true);
    expect(run(s, "solids.info", { id: group }).data.solids[1].d).toBeCloseTo(152.4, 6);
  });

  test("a change redraws it in place, keeps its group and order, and undoes in one step", () => {
    const { s, group } = start();
    const before = s.doc;
    const r = run(s, "solids.edit", { id: group, change: [{ solid: "insulation", d: '4"', color: "#aa9966" }] });
    expect(r.ok).toBe(true);
    expect(run(s, "solids.info", { id: group }).data.solids[1]).toMatchObject({ name: "insulation", d: 101.6, color: "#aa9966", h: 1100 });
    expect(s.doc.entities[0].kind).toBe("rect");
    expect(s.doc.entities.at(-1)!.kind).toBe("circle");
    expect(shapes(s, group).every((e) => e.tags[0] === "wall-m1")).toBe(true);
    s.undo();
    expect(s.doc.entities).toEqual(before.entities);
  });

  test("editing nothing real gives the same picture, also after it was moved, turned, mirrored and scaled", () => {
    const { s, group } = start();
    const ids = () => shapes(s, group).map((e) => e.id);
    expect(run(s, "move", { ids: ids(), by: [300, 50] }).ok).toBe(true);
    expect(run(s, "rotate", { ids: ids(), about: [0, 0], deg: 30 }).ok).toBe(true);
    expect(run(s, "mirror", { ids: ids(), from: [0, 0], to: [10, 3] }).ok).toBe(true);
    expect(run(s, "scale", { ids: ids(), about: [0, 0], factor: 0.25 }).ok).toBe(true);
    const seen = outlines(s, group);
    const r = run(s, "solids.edit", { id: group, change: [{ solid: "panel", w: 1000 }] });
    expect(r.ok).toBe(true);
    expect(outlines(s, group)).toEqual(seen);
  });

  test("solids can be added, taken out and replaced, and the viewpoint changed", () => {
    const { s, group } = start();
    expect(run(s, "solids.edit", { id: group, remove: ["insulation"], add: [{ kind: "cylinder", x: 10, y: 100, z: 0, r: 5, length: 50 }], view: "iso-left", edgeColor: "#112233" }).ok).toBe(true);
    const info = run(s, "solids.info", { id: shapes(s, group)[0].id }).data;
    expect(info.solids.map((x: any) => x.kind)).toEqual(["box", "cylinder"]);
    expect(info.view).toBe("iso-left");
    expect(shapes(s, group).at(-1).style.color).toBe("#112233");
    expect(run(s, "solids.edit", { id: group, solids: [solids[0]] }).data.solids).toBe(1);
  });

  test("it survives saving, and a damaged description leaves plain shapes", () => {
    const { s, group } = start();
    const again = parseDocument(serializeDocument(s.doc));
    expect(again.doc.entities).toEqual(s.doc.entities);
    const raw = JSON.parse(serializeDocument(s.doc));
    raw.document.entities.find((e: any) => e.view3d).view3d.solids[0].w = -4;
    const { doc, warnings } = parseDocument(JSON.stringify(raw));
    expect(warnings).toEqual([]);
    expect(doc.entities.length).toBe(s.doc.entities.length);
    expect(doc.entities.some((e: any) => e.view3d)).toBe(false);
    expect(group).toBeTruthy();
  });

  test("what can't be done is refused in words, and nothing changes", () => {
    const { s, group } = start();
    const doc = s.doc;
    for (const [args, says] of [
      [{ id: group }, /Give change/],
      [{ id: group, change: [{ solid: "door", w: 3 }] }, /no solid "door".*0 \(panel\), 1 \(insulation\)/],
      [{ id: group, change: [{ solid: "panel", w: 0 }] }, /change\[0\]: "w" must be greater/],
      [{ id: group, change: [{ solid: "panel", layer: "NOPE" }] }, /No layer "NOPE"/],
      [{ id: group, remove: [0, 1] }, /removes every solid/],
      [{ id: group, solids, add: solids }, /whole list/],
      [{ id: s.doc.entities[0].id, view: "iso-left" }, /not a 3D view/],
    ] as const) {
      expect(run(s, "solids.edit", args).error?.message).toMatch(says);
      expect(s.doc).toBe(doc);
    }
    // Something else put in its group would be lost in a redraw.
    const ids = shapes(s, group).map((e) => e.id);
    execute(s, "ungroup", { ids });
    execute(s, "group", { ids: [...ids, s.doc.entities[0].id] });
    expect(run(s, "solids.edit", { id: ids[0], view: "iso-left" }).error.message).toMatch(/changed by hand/);
  });

  test("a copy is a view of its own", () => {
    const { s, group } = start();
    const r = run(s, "copy", { ids: shapes(s, group).map((e) => e.id), by: [5000, 0] });
    expect(r.ok).toBe(true);
    const copy = s.doc.entities.at(-1)!;
    const kept = outlines(s, group);
    expect(run(s, "solids.edit", { id: copy.id, remove: ["panel"] }).ok).toBe(true);
    expect(outlines(s, group)).toEqual(kept);
  });
});
