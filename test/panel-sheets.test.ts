// A wall with details and flat patterns is a set of sheets: each plots by itself, has its own number, and says what is true of it.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session, newDocument } from "../src/api/session";
import { textBox, dimGeometry, dimStyleOf } from "../src/kernel/dimensions";
import { flatPattern } from "../src/kernel/flatPattern";
import { layoutPanels, readPanels } from "../src/kernel/panels";
import { entityBBox } from "../src/kernel/prims";
import type { BBox, CadDocument, DimensionEntity, Entity, TextEntity } from "../src/kernel/types";
import { setOnSheet } from "../src/state/sheetModel";
import { sheetNumber, titleBlockLocal } from "../src/state/titleBlock";

function start() {
  const s = new Session(newDocument());
  const run = (c: string, a: object = {}) => {
    const r = execute(s, c, a as Record<string, unknown>);
    if (!r.ok) throw new Error(`${c}: ${r.error?.message}`);
    return r.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const say = (c: string, a: object) => {
    const r = execute(s, c, a as Record<string, unknown>);
    return r.ok ? "" : (r.error?.message ?? "");
  };
  return { s, run, say };
}
const words = (doc: CadDocument, group: string) => doc.entities.flatMap((e) => (e.kind === "text" && e.groups?.includes(group) ? [e.text.replace(/\s+/g, " ")] : []));
const WALL = { group: "p", width: "40'", height: "14'", panelWidth: "4'", panelHeight: "7'", name: "South", openings: [{ x: "6'", y: "3'", width: "5'", height: "4'", name: "W1" }] };
const METRIC = { group: "p", width: 12000, height: 4000, panelWidth: 1200, panelHeight: 2000, around: "notch", returns: [25, 20], name: "South", openings: [{ x: 3000, y: 900, width: 1500, height: 1200, name: "W1" }] };

test("the wall's own sheet is one page, at its scale and where it stands on the page", () => {
  const { s, run } = start();
  run("draw.panels", WALL);
  const k = s.doc.layers.find((l) => l.id === s.doc.activeLayerId)!.scale;
  const before = run("export.pdf", { scale: k, compress: false });
  expect(before.pages).toBe(1);
  run("draw.details", { layout: "p" });
  run("draw.flats", { layout: "p" });
  expect(s.doc.layouts!.map((l) => l.name)).toEqual(["Panel Details", "Flat Patterns"]);
  const after = run("export.pdf", { scale: k, compress: false });
  expect(after.pages).toBe(1);
  const text = atob(after.base64);
  expect(text).toContain("PANEL SCHEDULE");
  expect(text).not.toContain("OUTSIDE CORNER");
  // The lower left corner of the wall is where it is on the page.
  const wall = s.doc.entities.find((e) => e.kind === "polyline" && e.panels) as Extract<Entity, { kind: "polyline" }>;
  const at = (v: number) => (v / k) * (72 / 25.4);
  const [x, y] = [at(wall.points[0].x), at(wall.points[0].y)];
  const near = [...text.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]\b/g)].some((m) => Math.abs(+m[1] - x) < 0.01 && Math.abs(+m[2] - y) < 0.01);
  expect(near).toBe(true);
  // Fitted to a page it is still only the wall.
  expect(run("export.pdf").scale).toBeLessThan(1.2 * k);
  // A drawing of nothing but details plots them.
  const only = start();
  only.run("draw.details", { at: [50000, 0] });
  expect(only.run("export.pdf", { scale: 48 }).pages).toBeGreaterThanOrEqual(1);
});

test("sheets count on from the first", () => {
  const { s, run } = start();
  run("draw.panels", WALL);
  run("draw.details", { layout: "p" });
  run("draw.flats", { layout: "p" });
  const numbers = () => [undefined, ...s.doc.layouts!].map((l) => sheetNumber(s.doc, l));
  expect(numbers()).toEqual(["1", "2", "3"]);
  expect(titleBlockLocal(s.doc, s.doc.layouts![1]).texts.at(-1)!.str).toBe("3");
  run("doc.titleBlock", { sheetNo: "A-099" });
  expect(numbers()).toEqual(["A-099", "A-100", "A-101"]);
  run("doc.titleBlock", { sheetNo: "P" });
  expect(numbers()).toEqual(["P", "P-2", "P-3"]);
  // With a sheet for the wall too, the sheets are the layouts.
  const b = start();
  b.run("draw.rect", { from: [0, 0], to: [1000, 500] });
  b.run("layout.add", { name: "One" });
  b.run("layout.add", { name: "Two", center: [100, 100] });
  expect(b.s.doc.layouts!.map((l) => sheetNumber(b.s.doc, l))).toEqual(["1", "2"]);
});

test("a flat pattern gives the size of every side of a cut-out, however shallow", () => {
  const { s, run } = start();
  run("doc.set", { units: "mm" });
  run("draw.panels", METRIC);
  const p = readPanels(run("panels.info", { id: "p" }).settings ?? (s.doc.entities.find((e) => e.kind === "polyline" && e.panels) as any).panels); // eslint-disable-line @typescript-eslint/no-explicit-any
  const shallow = layoutPanels(p, "mm").panels.filter((q) => q.outer.length > 4);
  expect(shallow.length).toBeGreaterThan(0);
  for (const q of shallow) {
    const f = flatPattern(p, q);
    // Three across and three up: both ends, and the side of the opening.
    for (const list of [f.cuts.x, f.cuts.y]) expect(new Set(list.map((v) => v.toFixed(3))).size).toBeGreaterThanOrEqual(3);
    for (const x of f.cuts.x) expect(f.outer.some((v) => Math.abs(v.x - x) < 1e-6)).toBe(true);
    for (const y of f.cuts.y) expect(f.outer.some((v) => Math.abs(v.y - y) < 1e-6)).toBe(true);
  }
  const f = run("draw.flats", { layout: "p", group: "f" });
  expect(f.patterns.length).toBeGreaterThan(1);
  const dims = s.doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension" && !!e.groups?.includes("f"));
  // For each cut panel: two parts across that add up to the whole.
  const across = dims.filter((d) => Math.abs(d.points[0].y - d.points[1].y) < 1e-6).map((d) => d.real!);
  const flat = flatPattern(p, shallow[0]);
  const xs = [...new Set(flat.cuts.x.map((v) => +v.toFixed(3)))].sort((a, b) => a - b);
  for (let i = 1; i < xs.length; i++) expect(across.some((v) => Math.abs(v - (xs[i] - xs[i - 1])) < 0.01)).toBe(true);
});

test("words between gridlines stand clear of the circles and of the lines", () => {
  for (const near of [300, 600, 900, 1500])
    for (const units of ["mm", "architectural"]) {
      const { s, run } = start();
      run("doc.set", { units });
      run("draw.panels", { ...METRIC, grids: [{ name: "A", x: near }, { name: "B", x: 6000 }, { name: "B1", x: 6700 }, { name: "C", x: 12000 - near }] });
      const k = s.doc.layers.find((l) => l.id === s.doc.activeLayerId)!.scale;
      const mine = s.doc.entities.filter((e) => e.groups?.includes("p"));
      const circles = mine.flatMap((e) => (e.kind === "circle" && Math.abs(e.r - 4.5 * k) < 1e-6 ? [e] : []));
      expect(circles.length).toBe(4);
      const lines = mine.flatMap((e) => (e.kind === "line" && e.style?.dash === "center" ? [e] : []));
      for (const d of mine) {
        if (d.kind !== "dimension") continue;
        const t = dimGeometry(d, k, dimStyleOf(s.doc), s.doc.units).text!;
        const q = textBox(t);
        const [x0, x1, y0, y1] = [Math.min(...q.map((v) => v.x)), Math.max(...q.map((v) => v.x)), Math.min(...q.map((v) => v.y)), Math.max(...q.map((v) => v.y))];
        for (const c of circles) expect(Math.hypot(c.center.x - Math.min(Math.max(c.center.x, x0), x1), c.center.y - Math.min(Math.max(c.center.y, y0), y1))).toBeGreaterThan(c.r);
        for (const l of lines) if (Math.abs(l.a.x - l.b.x) < 1e-6) expect(l.a.x > x0 && l.a.x < x1 && Math.max(l.a.y, l.b.y) > y0 && Math.min(l.a.y, l.b.y) < y1).toBe(false);
      }
    }
});

test("details follow the ends of the wall, and give the joint of their own direction", () => {
  const { s, run } = start();
  run("draw.panels", { ...WALL, corners: { right: { kind: "inside" } } });
  run("draw.details", { layout: "p", group: "d" });
  expect(words(s.doc, "d")).toContain("INSIDE CORNER");
  run("panels.edit", { id: "p", corners: { right: null } });
  expect(words(s.doc, "d")).not.toContain("INSIDE CORNER");
  run("panels.edit", { id: "p", corners: { right: { kind: "inside" } } });
  expect(words(s.doc, "d")).toContain("INSIDE CORNER");

  const b = start();
  b.run("draw.panels", { ...WALL, system: "phenolic", around: "notch" });
  b.run("draw.details", { layout: "p", group: "d" });
  const { joints } = layoutPanels((b.s.doc.entities.find((e) => e.kind === "polyline" && e.panels) as any).panels, b.s.doc.units); // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(joints.across).not.toEqual(joints.up);
  const set = b.s.doc.entities.find((e) => e.kind === "polyline" && e.panelDetails) as Extract<Entity, { kind: "polyline" }>;
  const j = set.panelDetails!.joints!;
  if (j.upright) expect(j.upright).toEqual(joints.across!);
  if (j.level) expect(j.level).toEqual(joints.up!);
});

test("notes and title blocks say only what is so", () => {
  const plain = start();
  plain.run("draw.panels", { ...WALL, system: "phenolic", openings: [] });
  plain.run("draw.flats", { layout: "p", group: "f" });
  expect(words(plain.s.doc, "f").join(" ")).not.toContain("INSIDE CORNERS");
  const cut = start();
  cut.run("draw.panels", { ...WALL, system: "phenolic", around: "notch" });
  cut.run("draw.flats", { layout: "p", group: "f" });
  expect(words(cut.s.doc, "f").join(" ")).toContain("INSIDE CORNERS");

  const { s, run, say } = start();
  const scale = () => titleBlockLocal(s.doc).texts[3].str;
  expect(scale()).toBe(`1/4" = 1'-0"`);
  run("doc.set", { units: "mm" });
  expect(scale()).toBe("1:48");
  const said = run("draw.panels", METRIC).sheet;
  expect(said).toContain("1:48");
  expect(said).not.toContain("1'-0");
  expect(say("draw.panels", { ...METRIC, levels: [{ name: "Level 1", y: 90000 }] })).toStartWith("Level 1 is too far");
  expect(say("draw.panels", { ...METRIC, levels: [{ name: "Roof", y: 90000 }] })).toStartWith("Level Roof is too far");
});

test("dimensions and notes stay clear of the panel list, also where they reach past the wall", () => {
  const door = { x: 1500, y: 0, width: 1000, height: 2100, name: "D1" };
  const window = { x: 6000, y: 900, width: 3000, height: 1500, name: "W1" };
  for (const units of ["mm", "architectural"])
    for (const scale of [50, 100, 200])
      for (const [width, height] of [[4000, 2700], [7000, 2700], [12000, 4200]])
        for (const at of [undefined, [2000, 3000]]) {
          const { s, run } = start();
          run("doc.set", { units });
          run("layer.set", { layer: s.doc.activeLayerId, scale });
          run("draw.panels", { group: "p", name: "North wall", width, height, panelWidth: 1200, panelHeight: 2100, openings: width > 9000 ? [door, window] : [door], ...(at ? { at } : {}) });
          const boxes = (own: boolean): BBox[] => s.doc.entities.filter((e) => !!e.groups?.includes("p") === own).flatMap((e) => entityBBox(e, s.index.ctx) ?? []);
          const list = boxes(false);
          const all = { minX: Math.min(...list.map((b) => b.minX)), maxX: Math.max(...list.map((b) => b.maxX)), minY: Math.min(...list.map((b) => b.minY)), maxY: Math.max(...list.map((b) => b.maxY)) };
          const hits = boxes(true).filter((b) => b.minX < all.maxX && b.maxX > all.minX && b.minY < all.maxY && b.maxY > all.minY);
          expect({ units, scale, width, at, hits }).toEqual({ units, scale, width, at, hits: [] });
        }
});

test("a list added later stands clear of the notes too", () => {
  const { s, run } = start();
  run("doc.set", { units: "mm" });
  run("layer.set", { layer: s.doc.activeLayerId, scale: 100 });
  run("draw.panels", { group: "p", width: 12000, height: 4200, panelWidth: 1200, panelHeight: 2100, table: false, openings: [{ x: 1500, y: 0, width: 1000, height: 2100 }, { x: 6000, y: 900, width: 3000, height: 1500 }] });
  run("panels.edit", { id: "p", table: true });
  const of = (own: boolean) => s.doc.entities.filter((e) => e.kind === "text" && !!e.groups?.includes("p") === own).flatMap((e) => entityBBox(e, s.index.ctx) ?? []);
  expect(of(false).length).toBeGreaterThan(10);
  expect(Math.min(...of(false).map((b) => b.minX))).toBeGreaterThan(Math.max(...of(true).map((b) => b.maxX)));
});

test("metric dimensions are bare millimetres and a note says so, unless the drawing has a style of its own", () => {
  const { s, run } = start();
  run("doc.set", { units: "mm" });
  run("draw.panels", METRIC);
  const dims = s.doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension");
  expect(dims.every((d) => /^(\d+ @ )?[\d.]+( = [\d.]+)?$/.test(d.textOverride ?? ""))).toBe(true);
  expect(dims.some((d) => d.textOverride === "12000")).toBe(true);
  expect(words(s.doc, "p").join(" ")).toContain("DIMENSIONS ARE IN MM");
  const own = start();
  own.run("doc.set", { units: "mm" });
  own.run("doc.dimStyle", { decimals: 1, unitLabel: true });
  own.run("draw.panels", METRIC);
  expect(own.s.doc.entities.some((e) => e.kind === "dimension" && e.textOverride === "12000")).toBe(false);
});

/** Pairs of a layout, its list and its sets that lie over each other. */
function covered(s: Session, ids: string[]): string[] {
  const box = (id: string) => s.doc.entities.filter((e) => e.groups?.at(-1) === id).flatMap((e) => entityBBox(e, s.index.ctx) ?? []);
  const all = ids.map((id) => {
    const parts = box(id);
    const whole = { minX: Math.min(...parts.map((b) => b.minX)), maxX: Math.max(...parts.map((b) => b.maxX)), minY: Math.min(...parts.map((b) => b.minY)), maxY: Math.max(...parts.map((b) => b.maxY)) };
    return { id, parts, whole };
  });
  // Lists and sets are full rectangles; the wall is what it is made of, so a list may stand beside its notes.
  return all.flatMap((a, i) => all.slice(i + 1).flatMap((b) => (a.parts.some((p) => p.minX < b.whole.maxX && p.maxX > b.whole.minX && p.minY < b.whole.maxY && p.maxY > b.whole.minY) ? [`${a.id} over ${b.id}`] : [])));
}

// Every unit and paper by itself, so that one that takes too long or fails stands out.
for (const units of ["architectural", "mm"] as const)
  for (const paper of ["letter", "archD"])
    test(`a wall that grows moves its list, details and flat patterns out of its way: ${units}, ${paper}`, () => {
      const imperial = { width: "36'", height: "9'", panelWidth: "4'", panelHeight: "7'", name: "South", openings: [{ x: "6'", y: "3'", width: "5'", height: "4'", name: "W1" }] };
      const metric = { width: 11000, height: 2700, panelWidth: 1200, panelHeight: 2100, name: "South", openings: [{ x: 1800, y: 900, width: 1500, height: 1200, name: "W1" }] };
      const wall = units === "mm" ? metric : imperial;
      for (const at of [undefined, [2000, 6000]])
        for (const sets of [false, true])
          for (const change of [{ width: units === "mm" ? 12800 : "42'" }, { width: units === "mm" ? 30000 : "100'" }, { height: units === "mm" ? 9000 : "30'" }, { name: "South", finish: "M1 ALZINC JADE, ".repeat(6) }]) {
            const { s, run } = start();
            run("doc.set", { units });
            run("doc.sheet", { paper });
            run("draw.panels", { group: "p", ...wall, ...(at ? { at } : {}) });
            if (sets) {
              run("draw.details", { layout: "p", group: "d" });
              run("draw.flats", { layout: "p", group: "f" });
            }
            const ids = ["p", s.doc.entities.flatMap((e) => (e.kind === "text" && e.table?.panels ? [e.groups!.at(-1)!] : []))[0], ...(sets ? ["d", "f"] : [])];
            const before = JSON.stringify(s.doc.entities);
            expect(covered(s, ids)).toEqual([]);
            run("panels.edit", { id: "p", ...change });
            expect({ units, paper, at, sets, change, hits: covered(s, ids) }).toEqual({ units, paper, at, sets, change, hits: [] });
            // Every sheet still shows its set in the middle.
            for (const l of s.doc.layouts ?? []) expect(setOnSheet(s.doc, l)).toBeDefined();
            run("undo");
            expect(JSON.stringify(s.doc.entities)).toBe(before);
          }
    });

test("a list that is not in the way stays where it was put, also on the wall", () => {
  const { s, run } = start();
  run("draw.panels", WALL);
  const list = () => s.doc.entities.filter((e) => e.kind === "text" && !e.groups?.includes("p"));
  const first = () => (list()[0] as TextEntity).position;
  const was = first();
  run("panels.edit", { id: "p", width: "39'" });
  run("panels.edit", { id: "p", finish: "M1" });
  expect(first()).toEqual(was);
  // Put on the wall by hand: that is where it belongs.
  run("move", { ids: s.doc.entities.filter((e) => !e.groups?.includes("p")).map((e) => e.id), by: [-6000, 0] });
  const on = first();
  run("panels.edit", { id: "p", width: "60'" });
  expect(first().x).toBeCloseTo(on.x, 6);
  expect(first().y).toBeCloseTo(on.y, 6);
});
