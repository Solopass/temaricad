// The hole pattern of a panel on panels of other sizes, and the check of panel holes. All panels here are invented.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import type { CircleEntity } from "../src/kernel/types";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

type S = { doc: { entities: any[]; layers: any[] } };
const run = (s: Session, name: string, args: object = {}) => {
  const r = execute(s, name, args as any);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const start = (units = "mm") => {
  const s = new Session({ ...newDocument(), units } as any);
  run(s, "layer.add", { id: "h", name: "Holes", scale: 10 });
  return s;
};
const [SLIDE, FIX] = [10, 5];
/** A panel with its number, and holes at xs by ys; `fixed` is the column and row of the fixed one. */
function panel(s: Session, mark: string, [x, y, w, h]: number[], holes?: { xs: number[]; ys: number[]; fixed?: [number, number] }, points?: number[][]) {
  run(s, "draw.polyline", { id: mark, closed: true, points: (points ?? [[0, 0], [w, 0], [w, h], [0, h]]).map(([a, b]) => [x + a, y + b]) });
  run(s, "draw.text", { text: mark, at: [x + Math.min(200, w / 2), y + Math.min(200, h / 2)], height: 3, align: "center" });
  holes?.ys.forEach((b, j) => holes.xs.forEach((a, i) => run(s, "draw.circle", { layer: "h", center: [x + a, y + b], r: (holes.fixed?.[0] === i && holes.fixed[1] === j ? FIX : SLIDE) / 2 })));
}
/** 1500 x 1400, 3 by 3 holes 50 mm from the sides and 60 from the top and bottom. */
const wide = { xs: [50, 750, 1450], ys: [60, 700, 1340], fixed: [1, 1] as [number, number] };
const on = (s: S, id: string) => {
  const p = s.doc.entities.find((e) => e.id === id).points;
  const [x0, y0, x1, y1] = [Math.min(...p.map((v: any) => v.x)), Math.min(...p.map((v: any) => v.y)), Math.max(...p.map((v: any) => v.x)), Math.max(...p.map((v: any) => v.y))];
  return s.doc.entities.filter((e): e is CircleEntity => e.kind === "circle" && e.center.x > x0 && e.center.x < x1 && e.center.y > y0 && e.center.y < y1).map((c) => ({ x: +(c.center.x - x0).toFixed(3), y: +(c.center.y - y0).toFixed(3), d: 2 * c.r, tags: c.tags ?? [] }));
};
const xsOf = (hs: { x: number }[]) => [...new Set(hs.map((h) => h.x))].sort((a, b) => a - b);
const ysOf = (hs: { y: number }[]) => [...new Set(hs.map((h) => h.y))].sort((a, b) => a - b);
const words = (r: any) => r.doubts.map((d: any) => d.message).join(" | ");

describe("holes.copy", () => {
  test("the same size gets the same holes, also uneven ones, with nothing in doubt", () => {
    const s = start();
    const odd = { xs: [50, 610, 1450], ys: [60, 760, 1340], fixed: [1, 1] as [number, number] };
    panel(s, "M-1", [0, 0, 1500, 1400], odd);
    panel(s, "M-2", [5000, 0, 1500, 1400]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    expect(r).toMatchObject({ created: 9, doubts: [] });
    expect(on(s, "M-2").map(({ x, y, d }) => [x, y, d])).toEqual(on(s, "M-1").map(({ x, y, d }) => [x, y, d]));
    // Same look, same layer, one undo step.
    expect(s.doc.entities.filter((e) => e.kind === "circle").every((e) => e.layerId === "h")).toBe(true);
    s.undo();
    expect(on(s, "M-2")).toEqual([]);
  });

  test("larger and smaller panels get other numbers of rows and columns, never a stretched pattern", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [5000, 0, 2200, 700]);
    panel(s, "M-3", [10000, 0, 700, 2600]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2", "M-3"] });
    expect(r.panels.map((p: any) => [p.panel, p.columns, p.rows, p.holes])).toEqual([["M-2", 4, 2, 8], ["M-3", 2, 5, 10]]);
    expect(xsOf(on(s, "M-2"))).toEqual([50, 750, 1450, 2150]);
    expect(ysOf(on(s, "M-2"))).toEqual([60, 640]);
    expect(ysOf(on(s, "M-3"))).toEqual([60, 680, 1300, 1920, 2540]);
    for (const id of ["M-2", "M-3"]) expect(on(s, id).filter((h) => h.d === FIX)).toHaveLength(1);
    // Middle column of the odd one; of two in the middle the left one and the upper one.
    expect(on(s, "M-2").find((h) => h.d === FIX)).toMatchObject({ x: 750, y: 640, tags: ["panel hole", "fixed hole"] });
    expect(on(s, "M-3").find((h) => h.d === FIX)).toMatchObject({ x: 50, y: 1300 });
    // Copies are read as well as the first ones.
    expect(run(s, "holes.check")).toMatchObject({ ok: true, fixed: 3 });
  });

  test("a middle row that stands off the middle stays that much off it", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], { ...wide, ys: [60, 712, 1340] });
    panel(s, "M-2", [5000, 0, 1500, 1300]);
    run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    expect(ysOf(on(s, "M-2"))).toEqual([60, 662, 1240]);
  });

  test("a little over the usual distance keeps the count and is told", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [5000, 0, 1540, 1400]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    expect(r.panels[0].columns).toBe(3);
    expect(words(r)).toContain("columns stand 720 mm apart, a little more than the 700 mm of the source");
    expect(run(s, "holes.copy", { from: ["M-1"], to: ["M-2"], spacing: 700, replace: true })).toMatchObject({ removed: 9, panels: [{ columns: 4 }] });
  });

  test("columns and rows are spaced each by themselves: far apart up is no reason for far apart across", () => {
    const s = start("architectural");
    const I = 25.4;
    const six = (w: number, h: number) => ({ xs: [2 * I, (w / 2) * I, (w - 2) * I], ys: [2.5 * I, (h - 2.5) * I], fixed: [1, 0] as [number, number] });
    panel(s, "G-1", [0, 0, 40 * I, 60 * I], six(40, 60));
    panel(s, "G-3", [0, 2000, 64 * I, 60 * I]);
    panel(s, "G-5", [3000, 0, 50 * I, 60 * I]);
    panel(s, "G-6", [6000, 0, 50 * I, 27 * I]);
    const r = run(s, "holes.copy", { from: ["G-1"], to: ["G-3", "G-5", "G-6"] });
    expect(r.panels.map((p: any) => [p.panel, p.columns, p.rows])).toEqual([["G-3", 5, 2], ["G-5", 4, 2], ["G-6", 4, 2]]);
    expect(r.how[0]).toContain(`18" across and 55" up`);
    for (const id of ["G-3", "G-5", "G-6"]) expect(Math.max(...xsOf(on(s, id)).slice(1).map((x, i) => x - xsOf(on(s, id))[i]))).toBeLessThan(18.9 * I);
  });

  test("two columns of a narrow panel don't show how far apart they may be, so its rows do, and that is told", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 350, 1300], { xs: [50, 300], ys: [50, 650, 1250], fixed: [0, 1] });
    panel(s, "M-2", [2000, 0, 1300, 1300]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    expect(r.panels).toMatchObject([{ columns: 3, rows: 3 }]);
    expect(words(r)).toContain("doesn't show how far apart columns may stand, so the 600 mm between its rows was used");
  });

  test("a source with the same neighbours gives the distance to an edge; without one it is told", () => {
    const wall = () => {
      const s = start();
      panel(s, "M-1", [0, 1410, 1500, 1400], wide);
      panel(s, "M-2", [0, 0, 1500, 1400], { ...wide, ys: [90, 700, 1340] });
      panel(s, "M-3", [1510, 1410, 1500, 1200]);
      panel(s, "M-4", [1510, 0, 1500, 1400]);
      return s;
    };
    const s = wall();
    const both = run(s, "holes.copy", { from: ["M-1", "M-2"], to: ["M-3", "M-4"] });
    expect(ysOf(on(s, "M-3"))[0]).toBe(60);
    expect(ysOf(on(s, "M-4"))[0]).toBe(90);
    expect(words(both)).not.toMatch(/bottom/);
    const t = wall();
    const one = run(t, "holes.copy", { from: ["M-1"], to: ["M-3", "M-4"] });
    expect(ysOf(on(t, "M-4"))[0]).toBe(60);
    expect(words(one)).toMatch(/no panel beside them.*M-4 \([^)]*bottom/);
    // Given by hand it is no guess.
    expect(words(run(t, "holes.copy", { from: ["M-1"], to: ["M-4"], edges: { left: 50, right: 50, top: 60, bottom: "75 mm" }, replace: true }))).toBe("");
    expect(ysOf(on(t, "M-4"))[0]).toBe(75);
  });

  test("a notched panel: nothing in the notch, holes added at its corners, and those are pointed out", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [5000, 0, 1500, 1400], undefined, [[0, 0], [500, 0], [500, 600], [1500, 600], [1500, 1400], [0, 1400]]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    const hs = on(s, "M-2");
    expect(hs.some((h) => h.x > 450 && h.y < 660)).toBe(false);
    const doubtful = hs.filter((h) => h.tags.includes("check this hole"));
    expect(doubtful.map((h) => [h.x, h.y])).toEqual([[450, 60]]);
    const d = r.doubts.find((x: any) => /notch/.test(x.message));
    expect(d).toMatchObject({ panels: ["M-2"] });
    expect(s.doc.entities.find((e) => e.id === d.holes[0])?.tags).toContain("check this hole");
  });

  test("a gable: holes under the slope only, and bare corners are told", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [5000, 0, 1500, 1400], undefined, [[0, 0], [1500, 0], [1500, 400], [0, 1400]]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    // Off the slope from (0, 1400) to (1500, 400) by at least the least distance of the pattern.
    for (const h of on(s, "M-2")) expect((1400 - h.y - (h.x * 1000) / 1500) * Math.cos(Math.atan2(1000, 1500))).toBeGreaterThan(49);
    expect(words(r)).toMatch(/slanted corner/);
  });

  test("the row of the fixed hole is a guess when the source has two rows, and not when another source shows it", () => {
    const s = start();
    const low = { xs: wide.xs, ys: [60, 640], fixed: [1, 1] as [number, number] };
    panel(s, "M-1", [0, 0, 1500, 700], low);
    panel(s, "M-2", [5000, 0, 1500, 1400]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    const fixed = on(s, "M-2").find((h) => h.d === FIX)!;
    expect(fixed).toMatchObject({ x: 750, y: 700 });
    expect(fixed.tags).toContain("check this hole");
    expect(words(r)).toMatch(/place of the fixed hole is a guess/);
    panel(s, "M-3", [10000, 0, 1500, 1500], { xs: wide.xs, ys: [60, 750, 1440], fixed: [1, 2] });
    const again = run(s, "holes.copy", { from: ["M-1", "M-3"], to: ["M-2"], replace: true });
    expect(on(s, "M-2").find((h) => h.d === FIX)).toMatchObject({ x: 750, y: 1340 });
    expect(words(again)).not.toMatch(/guess/);
  });

  test("a pattern that leaves out the middle does so on a larger panel too, and says so", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    const mid = s.doc.entities.find((e) => e.kind === "circle" && e.center.x === 750 && e.center.y === 700)!;
    run(s, "delete", { ids: [mid.id] });
    panel(s, "M-2", [5000, 0, 2200, 1400]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
    expect(on(s, "M-2")).toHaveLength(10);
    expect(words(r)).toMatch(/no hole at some places/);
    expect(words(r)).toMatch(/No fixed hole was found/);
  });

  test("strips, panels that say NO HOLES, panels with holes, turned panels", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [5000, 0, 140, 1400]);
    panel(s, "M-3", [6000, 0, 1500, 1400]);
    run(s, "draw.text", { text: "NO HOLES", at: [6500, 900], height: 3 });
    panel(s, "M-4", [8000, 0, 1500, 1400], { xs: [700], ys: [700] });
    // Turned: a rectangle gets its holes along its own edges, another shape does not.
    panel(s, "M-5", [11000, 0, 1500, 1400], undefined, [[300, 0], [1500, 900], [1200, 1300], [0, 400]]);
    panel(s, "M-6", [14000, 0, 1500, 1400], undefined, [[300, 0], [1500, 900], [1000, 1300], [0, 400]]);
    const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-1", "M-2", "M-3", "M-4", "M-5", "M-6"] });
    expect(r.panels.map((p: any) => p.panel)).toEqual(["M-2", "M-5"]);
    expect(xsOf(on(s, "M-2"))).toEqual([70]);
    expect(words(r)).toContain("only 140 mm wide");
    expect(r.skipped.join(" | ")).toMatch(/M-1: the holes come from.*M-3: it says "NO HOLES".*M-4: it has a hole already.*M-6: it stands at an angle/);
    const along = on(s, "M-5").map((h) => ({ x: (h.x - 300) * 0.8 + h.y * 0.6, y: h.y * 0.8 - (h.x - 300) * 0.6 }));
    expect(Math.min(...along.map((q) => q.x))).toBeCloseTo(Math.min(...xsOf(on(s, "M-1"))), 3);
    expect(Math.max(...along.map((q) => q.y))).toBeLessThan(500);
    expect(Math.min(...along.map((q) => q.y))).toBeGreaterThan(20);
    expect(() => run(s, "holes.copy", { from: ["M-1"], to: ["M-4"] })).toThrow(/replace to true/);
  });

  test("rings around a hole go along, and are not holes themselves", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    for (const c of s.doc.entities.filter((e): e is CircleEntity => e.kind === "circle")) run(s, "draw.circle", { center: [c.center.x, c.center.y], r: 20 });
    panel(s, "M-2", [5000, 0, 1500, 1400]);
    expect(run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] }).created).toBe(9);
    expect(on(s, "M-2")).toHaveLength(18);
    expect(run(s, "holes.check")).toMatchObject({ ok: true, holes: 18 });
  });

  test("random sizes: inside, clear of the edges, no farther apart than allowed, one fixed", () => {
    let seed = 7;
    const rnd = (a: number, b: number) => a + Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * (b - a));
    for (const units of ["mm", "architectural"])
      for (let i = 0; i < 60; i++) {
        const s = start(units);
        panel(s, "M-1", [0, 0, 1500, 1400], wide);
        const [w, h] = [rnd(90, 3500), rnd(90, 3500)];
        panel(s, "M-2", [5000, 0, w, h]);
        run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
        const hs = on(s, "M-2");
        const what = `${units} ${w} x ${h}`;
        expect(hs.filter((x) => x.d === FIX).length, what).toBe(1);
        for (const v of [xsOf(hs), ysOf(hs)]) for (let k = 1; k < v.length; k++) expect(v[k] - v[k - 1], what).toBeLessThan(700 * 1.06 + 2);
        for (const x of hs) expect(Math.min(x.x, x.y, w - x.x, h - x.y), what).toBeGreaterThan(Math.min(w / 2, h / 2, 50) - 0.01);
      }
  }, 30_000);

  test("what can't work is refused, and nothing changes", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [5000, 0, 1500, 1400]);
    const before = s.doc;
    expect(() => run(s, "holes.copy", { from: ["M-2"], to: ["M-1"] })).toThrow(/M-2 has no holes to copy/);
    expect(() => run(s, "holes.copy", { from: ["M-1"], to: ["M-9"] })).toThrow(/No panel for "M-9"/);
    expect(() => run(s, "holes.copy", { from: ["M-1"], to: ["M-2"], edges: { top: -3 } })).toThrow(/edges.top/);
    expect(s.doc).toBe(before);
    panel(s, "M-22", [9000, 0, 900, 900]);
    run(s, "text.replace", { find: "M-22", replace: "M-2" });
    expect(() => run(s, "holes.copy", { from: ["M-1"], to: ["m-2"] })).toThrow(/2 panels are marked m-2.*Give the id/);
    expect(run(s, "holes.copy", { from: ["M-1"], to: ["M-22"] }).created).toBe(9);
  });
});

test("a number on several equal panels means all of them, as on walls with one number per kind of panel", () => {
  const s = start();
  panel(s, "M-11", [0, 0, 1500, 1400]);
  panel(s, "M-12", [2000, 0, 1500, 1400], wide);
  panel(s, "M-21", [5000, 0, 1500, 700]);
  panel(s, "M-22", [7000, 0, 1500, 700]);
  for (const id of ["M-11", "M-12", "M-21", "M-22"]) run(s, "text.replace", { find: id, replace: id.slice(0, 3) });
  // Only the second M-1 has holes: they are the pattern.
  const r = run(s, "holes.copy", { from: ["M-1"], to: ["M-2"] });
  expect(r.panels.map((p: any) => p.id)).toEqual(["M-21", "M-22"]);
  expect(on(s, "M-22")).toEqual(on(s, "M-21"));
  expect(on(s, "M-22").length).toBeGreaterThan(3);
  expect(on(s, "M-11")).toEqual([]);
});

describe("holes.check", () => {
  const types = (r: any) => r.problems.map((p: any) => p.type).sort();

  test("numbers used twice: different sizes are a fault, equal ones may be meant", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [2000, 0, 1500, 1400], wide);
    panel(s, "M-3", [4000, 0, 900, 700]);
    run(s, "text.replace", { find: "M-2", replace: "M-1" });
    expect(run(s, "holes.check")).toMatchObject({ ok: true });
    expect(run(s, "holes.check").notes.map((n: any) => n.message).join()).toMatch(/2 equal panels are marked M-1.*No holes on M-3/);
    run(s, "text.replace", { find: "M-3", replace: "M-1" });
    const r = run(s, "holes.check");
    expect(types(r)).toEqual(["double-number"]);
    expect(r.problems[0].ids).toEqual(["M-1", "M-2", "M-3"]);
  });

  test("fixed holes: none, two, and when they can't be told", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [2000, 0, 1500, 1400], { ...wide, fixed: undefined });
    panel(s, "M-3", [4000, 0, 1500, 1400], wide);
    run(s, "draw.circle", { layer: "h", center: [4400, 700], r: FIX / 2 });
    expect(types(run(s, "holes.check"))).toEqual(["more-fixed-holes", "no-fixed-hole"]);
    const t = start();
    panel(t, "M-1", [0, 0, 1500, 1400], { ...wide, fixed: undefined });
    expect(run(t, "holes.check")).toMatchObject({ ok: true, fixed: 0 });
    expect(run(t, "holes.check").notes[0].message).toMatch(/can't be told/);
    // A layer says it where the size doesn't.
    run(t, "layer.add", { id: "f", name: "RIVET_FIXED", scale: 10 });
    run(t, "to-layer", { ids: [t.doc.entities.find((e) => e.kind === "circle" && e.center.x === 750 && e.center.y === 700)!.id], layer: "f" });
    expect(run(t, "holes.check")).toMatchObject({ ok: true, fixed: 1 });
  });

  test("edges: too near, over the edge, in a notch, and holes on top of each other", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], { ...wide, xs: [15, 750, 1450] });
    let r = run(s, "holes.check");
    expect(types(r)).toEqual(["near-edge"]);
    expect(r.problems[0].message).toContain("3 holes of M-1 are too near the edge: 15 mm at the nearest");
    expect(run(s, "holes.check", { edge: 15 }).ok).toBe(true);
    run(s, "draw.circle", { layer: "h", center: [1502, 300], r: 5 });
    run(s, "draw.circle", { layer: "h", center: [760, 710], r: 5 });
    r = run(s, "holes.check");
    expect(types(r)).toEqual(["close-together", "near-edge", "over-edge"]);
    const t = start();
    panel(t, "M-1", [0, 0, 1500, 1400], { xs: [50, 490], ys: [60, 1340], fixed: [0, 1] }, [[0, 0], [500, 0], [500, 600], [1500, 600], [1500, 1400], [0, 1400]]);
    expect(run(t, "holes.check").problems[0].message).toContain("A hole of M-1 is too near the edge: 10 mm");
  });

  test("the greatest distances need the thickness", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    expect(run(s, "holes.check").notes.map((n: any) => n.message).join()).toMatch(/depends on the thickness/);
    expect(run(s, "holes.check", { thickness: 8 }).ok).toBe(true);
    // 6 mm: 60 mm to the edge at most, 550 mm between holes.
    expect(types(run(s, "holes.check", { thickness: 6 }))).toEqual(["far-apart"]);
    expect(types(run(s, "holes.check", { thickness: 5 }))).toEqual(["far-from-edge"]);
  });

  test("a number in a box of its own belongs to the panel around it, and window numbers are not panels", () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    run(s, "draw.rect", { id: "P", from: [2000, 0], to: [3500, 1400] });
    run(s, "draw.rect", { id: "box", from: [2400, 300], to: [2560, 360] });
    run(s, "draw.text", { text: "M-7", at: [2480, 315], height: 4, align: "center" });
    for (const [id, x] of [["w", 4000], ["v", 6000]] as const) {
      run(s, "draw.rect", { id, from: [x, 0], to: [x + 900 + x / 100, 900] });
      run(s, "draw.text", { text: "W1", at: [x + 300, 400], height: 5 });
    }
    expect(run(s, "holes.copy", { from: ["M-1"], to: ["M-7"] }).panels[0]).toMatchObject({ id: "P", holes: 9 });
    expect(run(s, "holes.check")).toMatchObject({ ok: true, panels: 2 });
  });

  test("rivets of a fastening layout are marks without a size, so they are not counted", () => {
    const s = start();
    run(s, "draw.panels", { width: 6000, height: 3000, panelWidth: 1200, panelHeight: 1500, system: "phenolic", group: "g" });
    run(s, "draw.fixings", { layout: "g" });
    expect(run(s, "holes.check")).toMatchObject({ holes: 0, hint: expect.any(String) });
  });
});

describe("the agent", () => {
  const confirms: string[] = [];
  const host = { unattended: false, confirm: async (q: string) => (confirms.push(q), true), zoomFit() {} } as any;
  const agent = (name: string, args: object = {}) => runAgentTool(name, args, host) as Promise<any>;
  beforeEach(() => {
    confirms.length = 0;
    useDocumentStore.getState().load(openDoc());
  });

  test("copies by number, one undo step, passes the doubts on, and asks before it replaces", async () => {
    const s = start();
    panel(s, "M-1", [0, 0, 1500, 1400], wide);
    panel(s, "M-2", [5000, 0, 140, 1400]);
    panel(s, "M-3", [8000, 0, 1500, 1400], wide);
    useDocumentStore.getState().load(s.doc);
    const depth = useDocumentStore.getState().undoStack.length;
    const r = await agent("copy_holes", { from: ["M-1"], to: ["M-2"], edges: { bottom: "2 in" } });
    expect(r).toMatchObject({ created: 3, tellUser: expect.any(String) });
    expect(useDocumentStore.getState().undoStack.length).toBe(depth + 1);
    await agent("copy_holes", { from: ["M-1"], to: ["M-2"], replace: true });
    expect(confirms).toHaveLength(0);
    await agent("copy_holes", { from: ["M-1"], to: ["M-3"], replace: true });
    expect(confirms[0]).toContain("replace 9 holes it didn't draw");
    expect(await agent("check_holes", { thickness: "3/8 in" })).toMatchObject({ holes: 21, fixed: 3 });
    await expect(agent("copy_holes", { from: ["M-1"], to: ["M-8"] })).rejects.toThrow(/No panel/);
  });
});

describe("asking the drawing for panels by number", () => {
  const host = { confirm: async () => true, zoomFit: () => {}, renderPng: async () => ({ png: new Uint8Array(), bbox: null }) };
  const agent = (name: string, args: object) => runAgentTool(name, args, host) as Promise<any>;
  const wall = (count: number) => {
    const s = start();
    for (let i = 0; i < count; i++) panel(s, `M-${i + 1}`, [i * 2000, 0, 1500, 1400], i % 5 ? { ...wide, fixed: undefined } : undefined);
    panel(s, "M-3 ", [0, 5000, 900, 1400]);
    useDocumentStore.getState().load(s.doc);
  };

  test("five of many: size, holes, the number that is there twice and the one that isn't", async () => {
    wall(60);
    const r = await agent("list_entities", { panels: ["M-2", "M-6", "m-3", "M-99"] });
    expect(r.panels.map((p: any) => [p.panel, p.size, p.holes])).toEqual([["M-2", "1500 x 1400 mm", 9], ["M-6", "1500 x 1400 mm", 0], ["M-3", "1500 x 1400 mm", 9], ["M-3", "900 x 1400 mm", 0]]);
    expect(r.panels[0]).toMatchObject({ across: "50 + 2 @ 700 + 50", down: "60 + 2 @ 640 + 60", lowerLeftMm: { x: 2000, y: 0 } });
    expect(r.sameNumber[0]).toContain("Ask the user which one");
    expect(r.notInTheDrawing).toEqual(["M-99"]);
    expect(JSON.stringify(r).length).toBeLessThan(1500);
    await expect(agent("list_entities", { panels: ["M-2"], kind: "text" })).rejects.toThrow(/goes alone/);
    const all = await agent("list_entities", { panels: ["all"] });
    expect(all).toMatchObject({ total: 61, withoutHoles: expect.stringContaining("M-1, M-6, M-11") });
  });

  test("copy_holes does the clear ones and says why the others are left out", async () => {
    wall(12);
    const r = await agent("copy_holes", { from: ["M-2"], to: ["M-1", "M-6", "m-3", "M-99"] });
    expect(r.panels.map((p: any) => p.panel)).toEqual(["M-1", "M-6"]);
    expect(r.leftOut).toEqual([expect.stringMatching(/^m-3 is on 2 panels of different sizes: 1500 x 1400 mm \(M-3\) and 900/), "M-99 is not in the drawing."]);
    expect(r.tellUser).toContain("got no holes and why");
  });

  test("long answers are cut, and say how to ask for less", async () => {
    wall(60);
    const r = await agent("list_entities", { limit: 200, kind: "circle" });
    expect(JSON.stringify(r).length).toBeLessThan(13_000);
    expect(r.entities.length + r.more).toBe(r.total);
    const c = await agent("check_holes", {});
    expect(c.count).toBeGreaterThan(0);
    // Panels with nothing wrong but the missing fixed hole can't be told here, so one thick board makes the many problems.
    const thin = await agent("check_holes", { thickness: 6 });
    expect(thin.problems.find((p: any) => p.type === "far-apart")).toMatchObject({ count: 48, panels: expect.stringContaining("M-2, M-3, M-4, M-5, M-7") });
    expect(JSON.stringify(thin).length).toBeLessThan(5000);
  });
});
