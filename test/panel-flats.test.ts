// Flat patterns and the corners of the building. A shop cuts from these, so the outlines are checked by hand for known
// panels, and by their area and folds for many random walls.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { dimGeometry, dimStyleOf, textBox } from "../src/kernel/dimensions";
import { flatPattern } from "../src/kernel/flatPattern";
import { type PanelLayout, layoutPanels, panelNotes, readPanels } from "../src/kernel/panels";
import { panelWorkbook } from "../src/kernel/panelList";
import { sheetOrder } from "../src/kernel/panelOrder";
import { pointInRings } from "../src/kernel/regionOps";
import type { DimensionEntity, PolylineEntity, TextEntity } from "../src/kernel/types";
import { flatsOf } from "../src/state/panelFlats";
import { panelsOf } from "../src/state/panels";
import { newDocument } from "../src/state/useDocumentStore";

/** 1000 x 2000 mm, edges of 22 mm with 2 taken off for the fold: 20 more on each side, folds 1 mm inside the face. */
const plain = (o: object = {}): PanelLayout => readPanels({ width: 1000, height: 2000, panelWidth: 1000, panelHeight: 2000, joint: 0, returns: [22], fold: 2, ...o });
const flat = (p: PanelLayout, n = 0) => flatPattern(p, layoutPanels(p, "mm").panels[n]);
const has = (ring: { x: number; y: number }[], x: number, y: number) => ring.some((q) => Math.abs(q.x - x) < 1e-6 && Math.abs(q.y - y) < 1e-6);

test("a plain panel: edges on all sides, the corners cut out", () => {
  const f = flat(plain());
  expect(f.box).toEqual({ x0: -20, y0: -20, x1: 1020, y1: 2020 });
  // Lower left corner: the bottom edge stops 4 mm short, the one at the side runs to the fold.
  for (const [x, y] of [[4, -20], [4, 1], [1, 1], [-20, 1]]) expect(has(f.outer, x, y)).toBe(true);
  expect(f.outer).toHaveLength(16);
  expect(f.folds).toHaveLength(4);
  // The folds are 1 mm inside the face, half of what a fold takes off.
  expect(f.folds.map((l) => (l.a.x === l.b.x ? `x${l.a.x}` : `y${l.a.y}`)).sort()).toEqual(["x1", "x999", "y1", "y1999"]);
  expect(f.slits).toHaveLength(0);
});

test("a window: its edges fold back too, with a hole drilled in each corner", () => {
  const f = flat(plain({ openings: [{ x: 300, y: 500, width: 400, height: 600 }] }));
  const [hole] = f.holes;
  // 400 x 600 in the finished panel, so 360 x 560 is cut out.
  expect(hole).toHaveLength(4);
  for (const [x, y] of [[320, 520], [680, 520], [680, 1080], [320, 1080]]) expect(has(hole, x, y)).toBe(true);
  expect(f.slits).toHaveLength(4);
  for (const [x, y] of [[299, 499], [701, 499], [701, 1101], [299, 1101]]) expect(has(f.reliefs, x, y)).toBe(true);
  expect(f.folds).toHaveLength(8);
  expect(f.clash).toBeUndefined();
  // Narrower than its own folded edges: said, not hidden.
  expect(flat(plain({ openings: [{ x: 300, y: 500, width: 30, height: 600 }] })).clash).toBe(true);
});

test("a panel that wraps a corner is as long as both faces, less one fold", () => {
  const p = plain({ corners: { right: { kind: "wraps", size: 150 } }, sheet: [1300, 4000], direction: "up", weight: 10 });
  const pic = layoutPanels(p, "mm");
  const f = flat(p);
  expect(f.box).toEqual({ x0: -20, y0: -20, x1: 1000 + 150 - 2 + 20, y1: 2020 });
  expect(pic.types[0].flat).toEqual([1188, 2040]);
  const corner = f.folds.filter((l) => l.corner);
  expect(corner).toEqual([{ a: { x: 999, y: 1 }, b: { x: 999, y: 1999 }, corner: true }]);
  // The edges at the top and bottom open like a V there, so that they don't meet behind the corner.
  for (const [x, y] of [[999, 1999], [978, 2020], [1020, 2020], [999, 1], [978, -20], [1020, -20]]) expect(has(f.outer, x, y)).toBe(true);
  // The mirrored panel is the same one turned over.
  const left = flat(plain({ corners: { left: { kind: "wraps", size: 150 } } }));
  expect(left.area).toBeCloseTo(f.area, 6);
  expect(left.folds.find((l) => l.corner)!.a.x).toBe(1);
  expect(left.box.x0).toBe(-168);
  // The sheet has to be wide enough for both faces.
  expect(sheetOrder(p, pic)!.sheets).toHaveLength(1);
  expect(sheetOrder({ ...p, sheet: [1150, 4000] }, pic)!.tooLarge).toEqual(["1"]);
  expect(pic.types[0].area).toBe(1150 * 2000);
  const [head, row] = panelWorkbook(p, pic, "mm")[0].rows;
  expect(row[head.indexOf("Around the corner")]).toBe("150 at the right");
  expect(row[head.indexOf("Flat width (mm)")]).toBe(1188);
});

test("two folds: the second one lies the depth of the first behind it, and its corners are mitred", () => {
  const f = flat(plain({ returns: [22, 15] }));
  expect(f.box.x0).toBe(-(20 + 13));
  // Middle of the grooves: 1 inside the face, and 22 - 2 further out.
  expect([...new Set(f.folds.filter((l) => l.a.x === l.b.x && l.a.x < 100).map((l) => l.a.x))].sort((a, b) => a - b)).toEqual([-19, 1]);
  expect(f.outer).toHaveLength(24);
  expect(f.clash).toBeUndefined();
});

test("the next wall leaves room for the panels that wrap, and an inside corner a joint", () => {
  const p = readPanels({ width: 3000, height: 1000, panelWidth: 1000, panelHeight: 1000, joint: 16, returns: [25], fold: 2, corners: { left: { kind: "covered", size: 150 }, right: { kind: "inside" } } });
  const { panels } = layoutPanels(p, "mm");
  expect(panels[0].x).toBe(166);
  const last = panels.at(-1)!;
  expect(last.x + last.width).toBeCloseTo(3000 - 16, 6);
  const notes = panelNotes(p, "mm").join("\n");
  expect(notes).toContain("THE FIRST 150 MM AT THE LEFT ARE COVERED BY THE PANELS OF THE NEXT WALL");
  expect(notes).toContain("INSIDE CORNER AT THE RIGHT");
  const read = (o: object) => () => layoutPanels(readPanels({ width: 3000, height: 1000, panelWidth: 1000, panelHeight: 1000, joint: 16, returns: [25], fold: 2, ...o }), "mm");
  expect(read({ returns: undefined, corners: { left: { kind: "wraps", size: 150 } } })).toThrow(/Phenolic boards meet at the corner/);
  expect(read({ corners: { left: { kind: "wraps", size: 30 } } })).toThrow(/at least 50 mm/);
  expect(read({ corners: { left: { kind: "covered", size: 150 } }, openings: [{ x: 100, y: 0, width: 500, height: 500 }] })).toThrow(/next wall's panels cover/);
  expect(read({ corners: { left: { kind: "wraps", size: 150 } }, openings: [{ x: 0, y: 200, width: 500, height: 500 }] })).toThrow(/can't be folded around it/);
  expect(read({ corners: { up: { kind: "inside" } } })).toThrow(/must be {left, right}/);
});

test("many random walls: what is cut is the face and its edges, and every fold lies inside the piece", () => {
  let seed = 11;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const some = <T,>(l: readonly T[]) => l[Math.floor(rnd() * l.length)];
  const between = (a: number, b: number) => Math.round(a + rnd() * (b - a));
  let drawn = 0;
  for (let n = 0; n < 120; n++) {
    const [width, height] = [between(3000, 9000), between(2000, 5000)];
    const openings: { x: number; y: number; width: number; height: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const o = { width: between(500, 1500), height: between(500, 1500), x: 0, y: 0 };
      o.x = between(300, width - o.width - 300);
      o.y = between(0, height - o.height);
      if (!openings.some((b) => o.x < b.x + b.width + 200 && b.x < o.x + o.width + 200 && o.y < b.y + b.height + 200 && b.y < o.y + o.height + 200)) openings.push(o);
    }
    const p = readPanels({ width, height, panelWidth: between(900, 1500), panelHeight: between(1200, 3000), joint: 16, returns: some([[25], [25, 15]]), fold: 2, across: "even", up: "even", around: some(["notch", "joints"]), openings, corners: { left: some([{ kind: "wraps", size: 150 }, { kind: "inside" }, null]), right: some([{ kind: "wraps", size: 200 }, null]) } });
    for (const { panel: q } of layoutPanels(p, "mm").types) {
      const f = flatPattern(p, q);
      if (f.clash) continue;
      drawn++;
      const rings = [f.outer, ...f.holes];
      const e = p.returns!.reduce((s, r) => s + r - 2, 0);
      const wrap = (q.wrap?.left ?? 0) + (q.wrap?.right ?? 0);
      const around = [q.outer, ...q.holes].flatMap((r) => r.map((a, i) => Math.hypot(a.x - r[(i + 1) % r.length].x, a.y - r[(i + 1) % r.length].y))).reduce((a, b) => a + b, 0) + 2 * wrap;
      const face = q.area + wrap * q.height;
      // The face and a strip along every side; only corners and what the folds take off are missing.
      expect(f.area).toBeGreaterThan(face);
      expect(f.area).toBeLessThan(face + around * e + 1);
      const corners = q.outer.length + q.holes.length * 4 + 4;
      expect(f.area).toBeGreaterThan(face + around * e - corners * (2 * e * e + 20 * e) - 4 * q.height - 1);
      for (const l of f.folds) {
        const [mx, my, len] = [(l.a.x + l.b.x) / 2, (l.a.y + l.b.y) / 2, Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y)];
        const nx = (l.b.y - l.a.y) / len;
        const ny = -(l.b.x - l.a.x) / len;
        for (const d of [-0.9, 0.9]) expect(pointInRings({ x: mx + nx * d, y: my + ny * d }, rings)).toBe(true);
      }
    }
  }
  expect(drawn).toBeGreaterThan(300);
});

// ------------------------------------------------------------- what the test on a real computer found

test("a joint beside an opening goes to its side, instead of a cut-out of 1/8 inch", () => {
  const FT = 304.8;
  const openings = [6, 18].map((x) => ({ x: x * FT, y: 3 * FT, width: 5 * FT, height: 4 * FT })).concat([{ x: 30 * FT, y: 0, width: 3 * FT, height: 7 * FT }]);
  const p = readPanels({ width: 40 * FT, height: 14 * FT, panelWidth: 4 * FT, panelHeight: 7 * FT, joint: 8, around: "notch", across: "even", up: "even", system: "phenolic", openings });
  const pic = layoutPanels(p, "architectural");
  // The upper row starts just above the windows, so none of it is cut.
  for (const q of pic.panels.slice(0, 10)) expect(q.cuts).toEqual([]);
  expect(pic.warnings.some((w) => w.startsWith("A cut-out less than"))).toBe(false);
  const notes = panelNotes(p, "architectural", pic).join("\n");
  expect(notes).toContain('JOINTS BETWEEN PANELS SIDE BY SIDE 11/32", ONE ABOVE THE OTHER 13/32". 5/16" AROUND OPENINGS');
  // Sizes that were asked for are kept, and it is said.
  const own = layoutPanels({ ...p, up: "bottom", panelHeight: 7 * FT - 5 }, "architectural");
  expect(own.panels.at(-1)!.height).toBeCloseTo(7 * FT - 5, 6);
  expect(own.warnings.some((w) => w.startsWith("A cut-out less than"))).toBe(true);
});

test("no line runs through the words of a dimension, and no letter hides a size where there is room", () => {
  const cross = (a: { x: number; y: number }, b: { x: number; y: number }, box: { x0: number; y0: number; x1: number; y1: number }) => {
    // All lines are level or upright.
    const [x0, x1, y0, y1] = [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)];
    return x0 < box.x1 && x1 > box.x0 && y0 < box.y1 && y1 > box.y0;
  };
  const W = [
    [{ x: "10'", y: "3'", width: "4'", height: "4'" }, { x: "14'-0 1/2\"", y: "3'", width: "4'", height: "4'" }, { x: "22'", y: "4'", width: "4'", height: "4'" }],
    [{ x: "6'", y: "3'", width: "5'", height: "4'" }, { x: "18'", y: "3'", width: "5'", height: "4'" }, { x: "30'", y: 0, width: "3'", height: "7'" }],
  ];
  for (const openings of W)
    for (const around of ["joints", "notch"]) {
      const s = new Session(newDocument());
      const r = execute(s, "draw.panels", { group: "p", system: "phenolic", width: "40'", height: "14'", panelWidth: "4'", panelHeight: "7'", sizes: true, around, openings, marks: "ABCDEFGHKL", grids: [{ name: "1", x: "2'" }, { name: "2", x: "26'" }] });
      if (!r.ok) throw new Error(r.error.message);
      const k = s.doc.layers.find((l) => l.id === s.doc.activeLayerId)!.scale;
      const st = dimStyleOf(s.doc);
      const dims = s.doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension").map((d) => dimGeometry(d, k, st, s.doc.units));
      const lines = [...dims.flatMap((d) => d.lines), ...s.doc.entities.flatMap((e) => (e.kind === "line" ? [[e.a, e.b] as const] : []))].filter(([a, b]) => Math.abs(a.x - b.x) < 1e-6 || Math.abs(a.y - b.y) < 1e-6);
      for (const d of dims) {
        const pts = textBox(d.text!);
        const box = { x0: Math.min(...pts.map((q) => q.x)) + 0.1 * k, x1: Math.max(...pts.map((q) => q.x)) - 0.1 * k, y0: Math.min(...pts.map((q) => q.y)) + 0.1 * k, y1: Math.max(...pts.map((q) => q.y)) - 0.1 * k };
        expect({ words: d.text!.str, crossed: lines.filter(([a, b]) => cross(a, b, box)).length }).toEqual({ words: d.text!.str, crossed: 0 });
      }
    }
});

// ------------------------------------------------------------- in the drawing

const drawing = () => {
  const s = new Session(newDocument());
  const run = (c: string, a: object = {}) => {
    const r = execute(s, c, a as Record<string, unknown>);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  run("draw.panels", { group: "p", width: "20'", height: "14'", panelWidth: "4'", panelHeight: "7'", around: "notch", name: "North", openings: [{ x: "6'", y: "3'", width: "5'", height: "4'" }], corners: { left: { kind: "wraps", size: '6"' } } });
  return { s, run, of: (g: string) => s.doc.entities.filter((e) => e.groups?.at(-1) === g) };
};
const words = (es: { kind: string }[]) => es.flatMap((e) => (e.kind === "text" ? [(e as TextEntity).text] : [])).join("\n");

test("draw.flats: the panels that need a drawing, on a sheet of their own, one undo step", () => {
  const { s, run, of } = drawing();
  const before = s.doc;
  const r = run("draw.flats", { layout: "p", group: "f" });
  expect(r.sheet).toContain('"Flat Patterns" tab');
  expect(s.doc.layouts!.at(-1)!.name).toBe("Flat Patterns");
  const all = words(of("f"));
  for (const w of ["FLAT PATTERNS: NORTH", "OUTSIDE CORNER", "CORNER OF A CUT-OUT", "FOLD AROUND THE CORNER", "TEST BEND", '6" AROUND THE CORNER', "PLAIN RECTANGLES LIKE"]) expect(all).toContain(w);
  // The size of each is that of the list.
  const { panels } = run("panels.info", { id: "p" });
  for (const p of r.patterns) {
    const t = panels.find((x: any) => x.number === p.panel);
    expect(p.width).toBeCloseTo(t.flat[0], 1);
    expect(p.height).toBeCloseTo(t.flat[1], 1);
  }
  expect(() => run("draw.flats", { layout: "p" })).toThrow(/flat patterns already/);
  expect(run("check").total).toBe(0);
  s.undo();
  expect(s.doc.entities).toEqual(before.entities);
  expect(s.doc.layouts ?? []).toEqual(before.layouts ?? []);
});

test("the flat patterns follow their layout, and survive saving and DXF", () => {
  const { s, run, of } = drawing();
  run("draw.details", { layout: "p", group: "d" });
  run("draw.flats", { layout: "p", group: "f" });
  const letters = () => run("details.info", { id: "d" }).details.map((x: any) => x.letter).join("");
  expect(letters()).toBe("ABCDEFGH");
  expect(run("details.info", { id: "d" }).settings.wrap).toBeCloseTo(152.4, 6);
  run("panels.edit", { id: "p", corners: { left: { kind: "wraps", size: '8"' }, right: { kind: "inside" } }, returns: ['1 1/2"'] });
  expect(words(of("f"))).toContain('8" AROUND THE CORNER');
  expect(run("details.info", { id: "d" }).settings.wrap).toBeCloseTo(203.2, 6);
  const carrier = (d: typeof s.doc) => d.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panelFlats)!;
  expect(carrier(s.doc).panelFlats!.of.returns![0]).toBeCloseTo(38.1, 6);
  const saved = parseDocument(serializeDocument(s.doc)) as any;
  const doc = saved.doc ?? saved;
  expect(flatsOf(doc, carrier(doc))).toMatchObject({ set: { layout: "p" } });
  const back = importDxf(exportDxf(s.doc, s.index.ctx!)) as any;
  const from = back.doc ?? back;
  const there = carrier(from);
  const found = flatsOf(from, there);
  expect(found).not.toBe("changed");
  expect(found).toBeTruthy();
  expect(panelsOf(from, from.entities.find((e: any) => e.panels))).not.toBe("changed");
  // Flat boards have no folds to draw.
  run("panels.edit", { id: "p", corners: null, system: "phenolic" });
  expect(words(of("f"))).not.toContain("GROOVES");
  expect(words(of("f"))).toContain("SHARP ONES CRACK");
});

test("details for doors and inside corners, where the wall has them", () => {
  const kinds = (o: object) => {
    const s = new Session(newDocument());
    execute(s, "draw.panels", { group: "p", width: "20'", height: "14'", panelWidth: "4'", panelHeight: "7'", ...o });
    const r = execute(s, "draw.details", { layout: "p" });
    if (!r.ok) throw new Error(r.error.message);
    const marks = s.doc.entities.filter((e) => e.groups?.at(-1) === "p" && e.kind === "circle").length;
    return [(r.data as any).details.map((d: any) => d.letter).join(""), marks];
  };
  const door = { x: "6'", y: 0, width: "3'", height: "7'" };
  expect(kinds({ openings: [door] })).toEqual(["ABCDEKL", 7]);
  expect(kinds({ openings: [{ ...door, kind: "window" }] })).toEqual(["ABCDEFH", 7]);
  expect(kinds({ corners: { left: { kind: "inside" }, right: { kind: "inside" } } })).toEqual(["ABCDJ", 5]);
});
