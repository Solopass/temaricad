// Panel layouts. The sizes in the list are used to make real panels, so the arithmetic is checked on its own:
// by hand for known walls, and against the wall itself for many random ones.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { type Panel, type PanelLayout, flatText, layoutPanels, panelNotes, panelRows, readPanels, sizeText } from "../src/kernel/panels";
import { entityBBox } from "../src/kernel/prims";
import { pointInRings } from "../src/kernel/regionOps";
import type { DimensionEntity, PolylineEntity, TextEntity } from "../src/kernel/types";
import { activeScale, sheetPages } from "../src/state/sheetModel";
import { besideLines } from "../src/state/panels";
import { drawingTitle } from "../src/state/titleBlock";
import { newDocument } from "../src/state/useDocumentStore";

const IN = 25.4;
const FT = 304.8;
/** All in inches. */
const wall = (o: Record<string, any>): PanelLayout => {
  const mm = (v: any): any => (typeof v === "number" ? v * IN : Array.isArray(v) ? v.map(mm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mm(x)])) : v);
  const { start, textHeight, ...rest } = o;
  return readPanels({ ...mm({ width: 200, height: 96, panelWidth: 48, panelHeight: 96, joint: 0.5, ...rest }), ...(start === undefined ? {} : { start }) });
};
const sizes = (p: PanelLayout) => layoutPanels(p, "architectural").types.map((t) => `${t.mark}: ${t.count} of ${sizeText(t.width, "architectural")} x ${sizeText(t.height, "architectural")}`);

test("full panels with their joints, and one cut panel for the rest", () => {
  // 4 x 48 + 4 joints of 1/2 = 194, so 6 is left of 200.
  expect(sizes(wall({}))).toEqual(['1: 4 of 48" x 96"', '2: 1 of 6" x 96"']);
  expect(layoutPanels(wall({ across: "right" }), "architectural").panels.map((q) => sizeText(q.width, "architectural"))).toEqual(['6"', '48"', '48"', '48"', '48"']);
  // Exactly 4 panels and 3 joints: nothing is cut.
  expect(sizes(wall({ width: 193.5 }))).toEqual(['1: 4 of 48" x 96"']);
  // Room at the edges counts.
  expect(sizes(wall({ width: 194.5, height: 97, edge: 0.5 }))).toEqual(['1: 4 of 48" x 96"']);
});

test("centred: equal ends that are never slivers; even: equal panels no wider than allowed", () => {
  // 3 full ones: 200 - 3 x 48 - 4 x 1/2 = 54, so 27 at each end.
  expect(sizes(wall({ across: "center" }))).toEqual(['1: 2 of 27" x 96"', '2: 3 of 48" x 96"']);
  // 5 panels, 4 joints: 198 / 5 = 39.6; to the nearest 1/32" below, and the joints take the rest.
  const p = layoutPanels(wall({ across: "even" }), "architectural");
  expect(p.types.map((t) => [t.count, sizeText(t.width, "architectural")])).toEqual([[5, '39 19/32"']]);
  const joint = (200 - 5 * (39 + 19 / 32)) / 4;
  expect((p.panels[1].x - p.panels[0].x - p.panels[0].width) / IN).toBeCloseTo(joint, 9);
  expect(p.panels[4].x + p.panels[4].width).toBeCloseTo(200 * IN, 6);
  expect(sizes(wall({ width: 197.5, across: "even", panelWidth: 40 }))).toEqual(['1: 5 of 39 3/32" x 96"']);
});

test("own column widths and row heights, then full panels", () => {
  expect(layoutPanels(wall({ columns: [20, 30] }), "architectural").panels.map((q) => q.width / IN).map((v) => +v.toFixed(6))).toEqual([20, 30, 48, 48, 48, 3.5]);
  expect(() => wall({ columns: [150, 60] })).toThrow(/add up to/);
  expect(() => wall({ columns: [20], across: "even" })).toThrow(/across: left/);
});

test("a window: notched panels with what to cut out, or joints along its sides", () => {
  // Second panel spans 48.5 to 96.5. The window with its 1/2" gap takes 60 - 1/2 to 120 + 1/2, 30 - 1/2 to 70 + 1/2.
  const o = [{ x: 60, y: 30, width: 60, height: 40 }];
  const p = layoutPanels(wall({ openings: o }), "architectural");
  expect(p.panels.length).toBe(5);
  const cut = (q: Panel) => q.cuts!.map((c) => [c.x, c.y, c.width, c.height].map((v) => +(v / IN).toFixed(6)));
  expect(p.panels.map(cut)).toEqual([[], [[11, 29.5, 37, 41]], [[0, 29.5, 23.5, 41]], [], []]);
  expect(p.panels[1].outer.length).toBe(8);
  expect(p.panels[1].area / IN ** 2).toBeCloseTo(48 * 96 - 37 * 41, 6);
  expect(panelRows(p, "architectural")[2]).toEqual(["2", "1", '48"', '96"', "21.5", '37" x 41", 11" from left, 29 1/2" from bottom']);

  const j = layoutPanels(wall({ openings: o, around: "joints" }), "architectural");
  expect(j.panels.every((q) => q.outer.length === 4 && !q.holes.length)).toBe(true);
  // Left of the window: 0 to 59.5, as 48 + joint + 11. Above it: 60 to 120, as 48 + joint + 11.5.
  const top = j.panels.filter((q) => q.y + q.height > 95 * IN).map((q) => [q.x / IN, q.width / IN].map((v) => +v.toFixed(6)));
  expect(top).toEqual([[0, 48], [48.5, 11], [60, 48], [108.5, 11.5], [120.5, 48], [169, 31]]);
});

test("a window inside one panel is a hole; one across a panel splits it in two", () => {
  const p = layoutPanels(wall({ width: 48, openings: [{ x: 10, y: 40, width: 20, height: 20 }] }), "architectural");
  expect(p.panels.length).toBe(1);
  expect(p.panels[0].holes[0].length).toBe(4);
  expect(sizes(wall({ width: 48, openings: [{ x: 0, y: 40, width: 48, height: 20 }] }))).toEqual(['1: 1 of 48" x 35 1/2"', '2: 1 of 48" x 39 1/2"']);
});

test("the same number means the same panel: not mirrored, not turned", () => {
  // Doors in the corners of two panels: left and right hand are different panels.
  const p = layoutPanels(wall({ width: 96.5, openings: [{ x: 0, y: 0, width: 20, height: 80 }, { x: 76.5, y: 0, width: 20, height: 80 }] }), "architectural");
  expect(p.types.map((t) => t.count)).toEqual([1, 1]);
  const q = layoutPanels(wall({ width: 96.5, openings: [{ x: 0, y: 0, width: 20, height: 80 }, { x: 48.5, y: 0, width: 20, height: 80 }], gap: 0 }), "architectural");
  expect(q.types.map((t) => t.count)).toEqual([2]);
  const each = layoutPanels(wall({ numbers: "each", prefix: "A-", start: 101 }), "architectural");
  expect(each.panels.map((x) => x.mark)).toEqual(["A-101", "A-102", "A-103", "A-104", "A-105"]);
});

test("thin strips and pieces are pointed out", () => {
  expect(layoutPanels(wall({ width: 194.25 }), "architectural").warnings).toEqual([expect.stringMatching(/1\/4" x 96"/)]);
  expect(layoutPanels(wall({ width: 193.75 }), "architectural").warnings).toEqual([expect.stringMatching(/strip of 1\/4" is left open at the right/)]);
  // The first panel ends at 48; the window's gap starts at 1 1/2 and at 46 on the other side of it.
  expect(layoutPanels(wall({ width: 48, openings: [{ x: 2, y: 30, width: 43.5, height: 40 }] }), "architectural").warnings).toEqual(['Less than 4" is left beside a cut-out: 1.']);
  expect(() => wall({ openings: [{ x: 190, y: 0, width: 20, height: 20 }] })).toThrow(/sticks out/);
  expect(() => wall({ openings: [{ x: 10, y: 0, width: 20, height: 20 }, { x: 20, y: 10, width: 20, height: 20 }] })).toThrow(/overlap/);
});

test("sizes in words", () => {
  expect([47.5, 0.25, 48, 39 + 19 / 32, 10 + 3 / 64, 47.9999999].map((v) => sizeText(v * IN, "architectural"))).toEqual(['47 1/2"', '1/4"', '48"', '39 19/32"', '10 3/64"', '48"']);
  expect(sizeText(1200.04, "mm")).toBe("1200");
});

test("many random walls: panels keep their joints and gaps, and nothing is left bare", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const some = <T,>(l: readonly T[]) => l[Math.floor(rnd() * l.length)];
  const between = (a: number, b: number) => Math.round((a + rnd() * (b - a)) * 16) / 16;
  for (let n = 0; n < 300; n++) {
    const [w, h] = [between(60, 400), between(40, 200)];
    const joint = some([0, 0.25, 0.5, 0.75]);
    const openings: any[] = [];
    for (let i = 0; i < 4; i++) {
      const o = { width: between(10, 70), height: between(10, 60), x: 0, y: 0 };
      o.x = between(0, Math.max(0, w - o.width));
      o.y = between(0, Math.max(0, h - o.height));
      if (o.x + o.width <= w && o.y + o.height <= h && !openings.some((b) => o.x < b.x + b.width && b.x < o.x + o.width && o.y < b.y + b.height && b.y < o.y + o.height)) openings.push(o);
    }
    const p = wall({ width: w, height: h, panelWidth: between(20, 60), panelHeight: between(20, 100), joint, gap: some([0, 0.5, 1]), edge: some([0, 0.5]), across: some(["left", "center", "right", "even"]), up: some(["bottom", "center", "top", "even"]), around: some(["notch", "joints"]), openings });
    const pic = layoutPanels(p, "architectural");
    const wide = 0.07 * IN; // the most a joint grows for equal panels
    // No panel is larger than allowed or outside the wall, and its list entry says its true size.
    for (const q of pic.panels) {
      expect(q.width).toBeLessThan(p.panelWidth + 1e-6);
      expect(q.height).toBeLessThan(p.panelHeight + 1e-6);
      const t = pic.types.find((x) => x.mark === q.mark)!;
      const xs = q.outer.map((v) => v.x);
      const ys = q.outer.map((v) => v.y);
      expect(Math.abs(Math.max(...xs) - Math.min(...xs) - t.width)).toBeLessThan(0.05);
      expect(Math.abs(Math.max(...ys) - Math.min(...ys) - t.height)).toBeLessThan(0.05);
      expect(Math.min(...xs)).toBeGreaterThan(p.edge! - 1e-6);
      expect(Math.max(...xs)).toBeLessThan(p.width - p.edge! + 1e-6);
      if (t.cuts && q.holes.length + t.cuts.length < 2) expect(Math.abs(q.area - (q.width * q.height - t.cuts.reduce((s, c) => s + c.width * c.height, 0)))).toBeLessThan(1);
    }
    expect(pic.types.reduce((s, t) => s + t.count, 0)).toBe(pic.panels.length);
    // Every spot of the wall is panel, or within reach of a joint, an opening or an edge; never two panels.
    const strip = pic.warnings.some((x) => x.includes("left open"));
    for (let i = 0; i < 150; i++) {
      const s = { x: rnd() * p.width, y: rnd() * p.height };
      const on = (d: { x: number; y: number }) => pic.panels.filter((q) => pointInRings({ x: s.x + d.x, y: s.y + d.y }, [q.outer, ...q.holes]));
      const here = on({ x: 0, y: 0 }).length;
      expect(here).toBeLessThan(2);
      const g = p.gap!;
      const inHole = p.openings.some((o) => s.x > o.x - g && s.x < o.x + o.width + g && s.y > o.y - g && s.y < o.y + o.height + g);
      if (inHole) expect(here).toBe(0);
      const inside = s.x > p.edge! && s.x < p.width - p.edge! && s.y > p.edge! && s.y < p.height - p.edge!;
      if (!here && !inHole && inside && !strip) {
        // In a joint: a panel, an opening's gap or the edge begins within a joint's width on one of the axes.
        const reach = p.joint + wide;
        const near = [-1, 1].every((d) => {
          const q = { x: s.x + d * reach, y: s.y };
          return on({ x: d * reach, y: 0 }).length || q.x < p.edge! || q.x > p.width - p.edge! || p.openings.some((o) => q.x > o.x - g && q.x < o.x + o.width + g && q.y > o.y - g && q.y < o.y + o.height + g);
        }) || [-1, 1].every((d) => {
          const q = { x: s.x, y: s.y + d * reach };
          return on({ x: 0, y: d * reach }).length || q.y < p.edge! || q.y > p.height - p.edge! || p.openings.some((o) => q.x > o.x - g && q.x < o.x + o.width + g && q.y > o.y - g && q.y < o.y + o.height + g);
        }) || [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([a, b]) => on({ x: a * reach, y: b * reach }).length);
        expect(near).toBeTruthy();
      }
    }
    // Neighbours in a row are a joint apart.
    for (const spans of [pic.columns, pic.rows])
      spans.slice(1).forEach((b, i) => {
        expect(b[0] - spans[i][1]).toBeGreaterThan(p.joint - 1e-6);
        if (p.around === "notch") expect(b[0] - spans[i][1]).toBeLessThan(p.joint + wide);
      });
  }
});

// ------------------------------------------------------------- in the drawing

const start = () => {
  const s = new Session(newDocument());
  const run = (command: string, args: Record<string, unknown>) => {
    const r = execute(s, command, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  const texts = () => s.doc.entities.filter((e): e is TextEntity => e.kind === "text");
  const rows = () => texts().find((e) => e.table)!.table!.rows;
  return { s, run, texts, rows };
};
/** Panels cut around openings, with nothing that a kind of panel brings along. */
const CUT = { system: "plain", around: "notch", across: "left", up: "bottom", numbers: "same" };
const WALL = { ...CUT, width: "20'", height: "10'", panelWidth: "4'", panelHeight: "5'", joint: '1/2"', openings: [{ x: "6'", y: "3'", width: "5'", height: "4'", name: "W1" }] };

test("draw, change and undo: the numbers and the table follow", () => {
  const { s, run, rows, texts } = start();
  const d = run("draw.panels", { ...WALL, at: [1000, 2000], group: "p" });
  expect(rows()[0]).toEqual([expect.stringMatching(/^PANELS?$/), "QTY", "WIDTH", "HEIGHT", "SQ FT", "CUT-OUTS (W x H)"]);
  expect(rows().at(-1)![1]).toBe(String(d.count));
  // A number on every panel, and dimensions that add up to the wall.
  for (const t of d.panels) expect(texts().filter((e) => !e.table && e.groups![0] === "p" && e.text === t.number).length).toBe(t.count);
  const dims = s.doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension");
  // The ones along the top show where the window is.
  const top = dims.filter((e) => e.points[0].y === 5048 && e.points[1].y === 5048).map((e) => e.points[1].x - e.points[0].x);
  expect(top.map((v) => +(v / FT).toFixed(6))).toEqual([6, 5, 9]);
  const side = dims.filter((e) => e.points[0].x === 7096 && e.points[1].x === 7096).map((e) => e.points[1].y - e.points[0].y);
  expect(side.map((v) => +(v / FT).toFixed(6))).toEqual([3, 4, 3]);
  const level = dims.filter((e) => e.points[0].y === 2000 && e.points[1].y === 2000).map((e) => e.points[1].x - e.points[0].x);
  expect(Math.max(...level)).toBeCloseTo(6096, 6);
  expect(level.reduce((a, b) => a + b, 0)).toBeCloseTo(2 * 6096, 6);

  // The table was moved elsewhere on the sheet; it stays there.
  run("move", { ids: s.doc.entities.filter((e) => e.groups![0] === d.table).map((e) => e.id), by: [500, 700] });
  const before = s.doc.entities;
  const corner = texts().find((e) => e.table)!.position;
  const r = run("panels.edit", { id: "p", panelWidth: "5'", openings: [] });
  expect(rows().slice(1)).toEqual([["1", "3", '60"', '58 1/2"', expect.any(String)], ["2", "1", '58 1/2"', '58 1/2"', expect.any(String)], ["3", "3", '60"', '60"', expect.any(String)], ["4", "1", '58 1/2"', '60"', expect.any(String)], ["TOTAL", "8", "", "", expect.any(String)]].map((x, i) => (i === 0 || i === 1 ? [...x.slice(0, 3), '59 1/2"', x[4]] : x)));
  expect(r.tables).toBe(1);
  expect(texts().find((e) => e.table)!.position.y).toBeCloseTo(corner.y, 6);
  run("undo", {});
  expect(s.doc.entities).toEqual(before);
  run("panels.edit", { id: d.table, prefix: "A", table: false });
  expect(texts().some((e) => e.table)).toBe(false);
  expect(texts().some((e) => e.text === "A1")).toBe(true);
  run("panels.edit", { id: "p", prefix: null, table: true });
  expect(rows()[1][0]).toBe("1");
});

test("moved and turned it is drawn again where it is; scaled or changed by hand it is refused", () => {
  const { s, run } = start();
  run("draw.panels", { ...WALL, at: [0, 0], group: "p" });
  const ids = () => s.doc.entities.filter((e) => e.groups![0] === "p").map((e) => e.id);
  run("move", { ids: ids(), by: [300, 40] });
  run("rotate", { ids: ids(), about: [0, 0], deg: 30 });
  const pts = () => s.doc.entities.flatMap((e) => (e.kind === "polyline" ? e.points : []));
  const before = pts();
  run("panels.edit", { id: "p", sizes: true });
  pts().forEach((q, i) => {
    expect(q.x).toBeCloseTo(before[i].x, 5);
    expect(q.y).toBeCloseTo(before[i].y, 5);
  });
  run("scale", { ids: ids(), about: [0, 0], factor: 2 });
  expect(execute(s, "panels.edit", { id: "p", joint: 5 })).toMatchObject({ ok: false, error: { message: expect.stringContaining("by hand") } });
  run("undo", {});
  run("move", { ids: [s.doc.entities.filter((e) => e.kind === "polyline")[2].id], by: [10, 0] });
  expect(execute(s, "panels.info", { id: "p" })).toMatchObject({ ok: false });
});

test("a copy has its own table; files keep the layout", () => {
  const { s, run } = start();
  run("draw.panels", { ...WALL, at: [0, 0], group: "p", color: "#7a9a90" });
  run("copy", { ids: s.doc.entities.map((e) => e.id), by: [20000, 0] });
  const carriers = () => s.doc.entities.filter((e): e is PolylineEntity => e.kind === "polyline" && !!e.panels);
  const copy = carriers()[1].groups![0];
  run("panels.edit", { id: copy, joint: '3/4"' });
  expect(run("panels.info", { id: "p" }).layout.joint).toBeCloseTo(12.7, 9);
  expect(run("panels.info", { id: copy }).tables.length).toBe(1);
  expect(parseDocument(serializeDocument(s.doc)).doc.entities).toEqual(s.doc.entities);
  const back = new Session(importDxf(exportDxf(s.doc, s.index.ctx!)).doc);
  const c = back.doc.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panels)!;
  const r = execute(back, "panels.edit", { id: c.id, panelWidth: "3'" });
  expect(r).toMatchObject({ ok: true, data: { tables: 1 } });
});

test("a wall and windows already drawn", () => {
  const { s, run } = start();
  run("draw.rect", { from: [100, 100], to: [6196, 3148], id: "w" });
  run("draw.rect", { from: [1100, 1000], to: [2100, 2000], id: "a" });
  run("draw.rect", { from: [1150, 1050], to: [2050, 1950], id: "glass" });
  const d = run("draw.panels", { ...CUT, from: ["w", "a", "glass"], panelWidth: 1200, panelHeight: 3048, joint: 10, group: "p" });
  expect(d.panels.length).toBeGreaterThan(1);
  const i = run("panels.info", { id: "p" });
  expect(i).toMatchObject({ at: [100, 100], layout: { width: 6096, height: 3048, openings: [{ x: 1000, y: 900, width: 1000, height: 1000 }] } });
  // A wall that isn't a rectangle is taken with its outline; one that was turned is refused.
  run("draw.polygon", { points: [[0, 5000], [4000, 5000], [2000, 8000]], id: "gable" });
  run("draw.panels", { from: ["gable"], panelWidth: 1200, panelHeight: 2400, group: "q" });
  expect(run("panels.info", { id: "q" })).toMatchObject({ at: [0, 5000], layout: { width: 4000, height: 3000, outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 2000, y: 3000 }] } });
  run("draw.polygon", { points: [[10000, 0], [13000, 3000], [11000, 5000], [8000, 2000]], id: "turned" });
  expect(execute(s, "draw.panels", { from: ["turned"], panelWidth: 1200, panelHeight: 2400 })).toMatchObject({ ok: false, error: { message: expect.stringContaining("turned") } });
});

// ------------------------------------------------------------- what a shop needs

/** 10' x 8', a window of 4' x 3', as a new layout starts. */
const NEW = { width: "10'", height: "8'", panelWidth: "4'", panelHeight: "4'", openings: [{ x: "3'", y: "3'", width: "4'", height: "3'", name: "W1" }] };

test("flat sizes: every folded edge adds its depth less what the fold takes off", () => {
  const flat = (o: object) => layoutPanels({ ...wall({ width: 30, height: 60 }), ...o }, "architectural").types[0].flat.map((v) => flatText(v, "architectural"));
  expect(flat({})).toEqual(['30.000"', '60.000"']);
  // One fold: 30 + 2 x (1 - 0.08).
  expect(flat({ returns: [IN], fold: 0.08 * IN })).toEqual(['31.840"', '61.840"']);
  // Two: 30 + 2 x (1.063 + 1.063 - 2 x 0.08).
  expect(flat({ returns: [1.063 * IN, 1.063 * IN], fold: 0.08 * IN })).toEqual(['33.932"', '63.932"']);
  expect(() => readPanels({ ...wall({}), returns: [2], fold: 3 })).toThrow(/deeper/);
  expect(() => readPanels({ ...wall({}), returns: [25, 25, 25] })).toThrow(/one or two/);
});

test("weights count the folded edges, and leave out what is cut out", () => {
  // 1 m x 2 m with a hole of 0.5 x 0.5, edges adding 20 mm a side, 10 kg/m².
  const p = readPanels({ width: 1000, height: 2000, panelWidth: 1000, panelHeight: 2000, joint: 0, returns: [22], fold: 2, weight: 10, openings: [{ x: 200, y: 200, width: 500, height: 500 }] });
  // The edges in the hole stay on the panel: it is 0.46 square in the flat. Each corner loses 20 x 20 mm, 4 mm off the end
  // of the edge above or below it down to the fold (4 x 21), and 1 mm off the end of the one beside it.
  expect(layoutPanels(p, "mm").types[0].weight).toBeCloseTo((1.04 * 2.04 - 0.46 ** 2 - (4 * (20 * 20 + 4 * 21 + 20)) / 1e6) * 10, 9);
});

test("panels too large for a sheet are pointed out, by the way the finish runs", () => {
  const warned = (o: object) => layoutPanels(readPanels({ width: 3000, height: 1200, panelWidth: 3000, panelHeight: 1200, joint: 16, sheet: [4000, 1300], trim: 5, ...o }), "mm").warnings.some((w) => w.startsWith("Too large for a sheet of 1300 x 4000"));
  expect(warned({})).toBe(false);
  expect(warned({ direction: "across" })).toBe(false);
  expect(warned({ direction: "up" })).toBe(true);
  // It is the flat piece that has to fit, and the trimmed edges are lost.
  expect(warned({ returns: [50], fold: 2 })).toBe(true);
  expect(warned({ trim: 51 })).toBe(true);
});

test("every panel has a number, and the list keeps equal ones together", () => {
  const p = layoutPanels(wall({ numbers: "each", height: 193, prefix: "A" }), "architectural");
  expect(p.types.map((t) => [t.mark, t.count])).toEqual([["A1 to A4, A6 to A9", 8], ["A5, A10", 2]]);
});

test("the notes say what the sizes mean and what is still to be checked", () => {
  const p = { ...wall({}), returns: [IN], fold: 2, finish: "Jade", direction: "up" as const, weight: 7 };
  const all = panelNotes(p, "architectural").join("\n");
  for (const w of ["FINISH: JADE", "FINISHED FACE", "TEST BEND", "THE FLAT PATTERNS SHOW THE FOLDED EDGES AROUND THEM", 'JOINTS 1/2"', "ARROWS", "WITHOUT FRAMES", "ENGINEER"]) expect(all).toContain(w);
  expect(panelNotes(p, "architectural").at(-1)).toStartWith("DO NOT FABRICATE");
  expect(panelNotes({ ...p, verified: true }, "architectural").join()).not.toContain("DO NOT FABRICATE");
  expect(panelNotes(wall({}), "architectural").join()).not.toMatch(/FOLDED|ARROWS|WEIGHTS/);
});

test("a new layout starts the way shop drawings are made, and another kind of panel brings its own sizes", () => {
  const { s, run, rows, texts } = start();
  const d = run("draw.panels", { ...NEW, at: [0, 0], group: "p", name: "North elevation" });
  // Joints run along the window: only rectangles, and equal ones.
  expect(d.panels.every((t: any) => !t.cutOuts)).toBe(true);
  expect(run("panels.info", { id: "p" }).layout).toMatchObject({ system: "composite", joint: 0.625 * IN, returns: [IN], direction: "up", numbers: "each", around: "joints" });
  expect(rows()[0]).toEqual(["PANELS", "QTY", "WIDTH", "HEIGHT", "FLAT WIDTH", "FLAT HEIGHT", "LB EACH", "SQ FT"]);
  const marks = texts().filter((e) => !e.table && /^\d+$/.test(e.text) && e.groups![0] === "p").map((e) => Number(e.text));
  expect(marks.sort((a, b) => a - b)).toEqual(Array.from({ length: d.count }, (_, i) => i + 1));
  const arrows = () => s.doc.entities.filter((e) => e.kind === "line" && e.style?.endEnding === "arrow");
  expect(arrows().length).toBe(d.count);
  expect(texts().some((e) => e.text === "NORTH ELEVATION")).toBe(true);
  expect(texts().some((e) => e.text.includes("DO NOT FABRICATE") && e.style?.color === "#b00018")).toBe(true);

  // Files keep all of it, also as DXF.
  const layout = run("panels.info", { id: "p" }).layout;
  expect(parseDocument(serializeDocument(s.doc)).doc.entities).toEqual(s.doc.entities);
  const back = importDxf(exportDxf(s.doc, s.index.ctx!)).doc.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panels)!;
  expect(back.panels).toMatchObject(layout);

  run("panels.edit", { id: "p", system: "phenolic" });
  const next = run("panels.info", { id: "p" }).layout;
  expect(next).toMatchObject({ system: "phenolic", joint: 8, sheet: [1300, 4100] });
  expect(next.returns).toBeUndefined();
  expect(rows()[0]).not.toContain("FLAT WIDTH");
  expect(run("panels.edit", { id: "p", joint: 5 }).warnings.join()).toContain("grow in the heat");
  run("panels.edit", { id: "p", joint: null, direction: null, notes: false, verified: true });
  expect(run("panels.info", { id: "p" }).layout.joint).toBe(8);
  expect(arrows().length).toBe(0);
  expect(texts().some((e) => /FABRICATE|SCALE/.test(e.text))).toBe(false);
});

test("own columns start with panels cut around the openings, since their joints are already set", () => {
  const { run } = start();
  run("draw.panels", { ...NEW, at: [0, 0], group: "p", columns: ["2'", "3'"] });
  expect(run("panels.info", { id: "p" }).layout).toMatchObject({ around: "notch", across: "left", up: "even" });
});

// ------------------------------------------------------------- on the sheet

test("a new layout lands on the sheet with its table and notes, clear of the title block", () => {
  const walls: [string, string, object[]][] = [["40'", "14'", []], ["40'", "14'", NEW.openings], ["20'", "10'", []], ["80'", "24'", NEW.openings], ["12'", "30'", []]];
  for (const paperId of ["letter", "legal", "tabloid", "ansiC", "ansiD", "archB", "archC", "archD", "archE", "a4", "a3", "a2", "a1"])
    for (const portrait of [false, true])
      for (const [width, height, openings] of walls) {
        const metric = /^a\d$/.test(paperId);
        const s = new Session({ ...newDocument(), units: metric ? "mm" : "architectural", sheet: { paperId, landscape: !portrait, pagesX: 1, pagesY: 1 } });
        const r = execute(s, "draw.panels", { width, height, panelWidth: "4'", panelHeight: "8'", openings });
        if (!r.ok) throw new Error(r.error.message);
        const where = `${paperId} ${portrait} ${width}`;
        const [page] = sheetPages(s.doc);
        const k = activeScale(s.doc);
        const block = { x0: page.w - (168 + 8) * k, x1: page.w - 8 * k, y0: 8 * k, y1: 30 * k };
        for (const e of s.doc.entities) {
          const b = entityBBox(e, s.index.ctx)!;
          expect([where, b.minX > 0 && b.minY > 0 && b.maxX < page.w && b.maxY < page.h]).toEqual([where, true]);
          expect([where, b.minX < block.x1 && b.maxX > block.x0 && b.minY < block.y1 && b.maxY > block.y0]).toEqual([where, false]);
        }
        // One step takes the paper back too.
        const { sheet } = s.doc;
        execute(s, "undo", {});
        expect(s.doc.entities.length).toBe(0);
        expect(s.doc.sheet!.paperId).toBe(paperId);
        expect(sheet!.paperId === paperId || !!(r.data as any).sheet).toBe(true);
      }
});

test("the starting wall grows a letter sheet; chosen paper stays; a second layout keeps clear of the first and changes nothing", () => {
  const make = (paperId: string) => new Session({ ...newDocument(), sheet: { paperId, landscape: true, pagesX: 1, pagesY: 1 } });
  const WIDE = { width: "40'", height: "14'", panelWidth: "4'", panelHeight: "8'" };
  const a = make("letter");
  expect(execute(a, "draw.panels", WIDE)).toMatchObject({ ok: true, data: { sheet: expect.stringContaining("ARCH B") } });
  expect(activeScale(a.doc)).toBe(48);
  const d = make("archD");
  expect(execute(d, "draw.panels", { ...WIDE, group: "a" })).toMatchObject({ ok: true });
  const sheet = d.doc.sheet;
  const box = (g: string) => d.doc.entities.filter((e) => e.groups![0] === g).map((e) => entityBBox(e, d.index.ctx)!);
  const r = execute(d, "draw.panels", { ...WIDE, group: "b" });
  expect(r.ok && (r.data as any).sheet).toBeFalsy();
  expect(d.doc.sheet).toEqual(sheet);
  const over = box("a").some((m) => box("b").some((n) => m.minX < n.maxX && n.minX < m.maxX && m.minY < n.maxY && n.minY < m.maxY));
  expect(over).toBe(false);
  // Put somewhere by hand it stays there, and says when it is off the sheet.
  const e = make("letter");
  expect(execute(e, "draw.panels", { ...WIDE, at: [0, 0] })).toMatchObject({ ok: true, data: { at: [0, 0], warnings: [expect.stringContaining("off the sheet")] } });
});

test("words stand beside a line that would run through them, the nearest place first", () => {
  expect(besideLines(50, 5, 0, 100, [])).toBe(50);
  expect(besideLines(50, 5, 0, 100, [44])).toBe(50);
  expect(besideLines(50, 5, 0, 100, [50])).toBe(55);
  expect(besideLines(50, 5, 0, 100, [52])).toBe(47);
  expect(besideLines(50, 5, 0, 100, [48, 57])).toBe(43);
  // No room: it stays, and the line makes a gap.
  expect(besideLines(50, 5, 43, 57, [50])).toBe(50);
});

test("numbers stay inside their own panel and off gridlines and floors, also in low panels", () => {
  const { s, run } = start();
  // Rows of 12 inches between windows at different heights, as in a wall that a local model made.
  run("draw.panels", { width: "40'", height: "20'", panelWidth: "4'", panelHeight: "10'", textHeight: 6, sizes: true, group: "p", at: [0, 0], openings: [{ x: "8'", y: "5'", width: "4'", height: "4'" }, { x: "20'", y: "6'", width: "4'", height: "4'" }, { x: "28'", y: "4'", width: "4'", height: "4'" }], levels: [{ name: "Level 1", y: 0 }, { name: "Level 2", y: "15'" }], grids: [{ name: "A", x: "2'" }] });
  const { layout } = (execute(s, "panels.info", { id: "p" }) as any).data;
  const panels = layoutPanels(readPanels(layout), s.doc.units).panels;
  const k = s.doc.layers[0].scale;
  const texts = s.doc.entities.filter((e): e is TextEntity => e.kind === "text" && !e.table);
  const boxes = panels.map((q) => {
    const t = texts.find((e) => e.text === q.mark && e.style?.bold)!;
    const b = entityBBox(t, { layerScale: () => k } as any)!;
    const [w, h] = [q.outer.map((p) => p.x), q.outer.map((p) => p.y)];
    expect(b.minX).toBeGreaterThanOrEqual(Math.min(...w));
    expect(b.maxX).toBeLessThanOrEqual(Math.max(...w));
    // A box has room for letters like g and for accents; capitals are lower.
    const mid = (b.minY + b.maxY) / 2;
    expect(mid).toBeGreaterThan(Math.min(...h));
    expect(mid).toBeLessThan(Math.max(...h));
    // Sideways only in a panel that is higher than wide.
    if (t.rotation) expect(Math.max(...h) - Math.min(...h)).toBeGreaterThan(Math.max(...w) - Math.min(...w));
    return { b, q, t };
  });
  // Level 2 runs through the middle of the top row: every upright number there stands above it.
  const y = 15 * FT;
  const top = boxes.filter(({ q }) => q.outer.some((p) => p.y > y) && q.outer.some((p) => p.y < y) && !texts.some((t) => t.rotation && t.text === q.mark));
  expect(top.length).toBeGreaterThan(2);
  for (const { t } of top) expect(t.position.y).toBeGreaterThan(y);
});

test("a title block nobody filled in takes the title of the wall", () => {
  const { s, run } = start();
  expect(drawingTitle(s.doc)).toBe("");
  run("draw.panels", { ...WALL, name: "North wall" });
  expect(drawingTitle(s.doc)).toBe("North wall");
  run("draw.panels", { ...WALL, name: "South wall", at: [90000, 0] });
  expect(drawingTitle(s.doc)).toBe("");
  run("layout.add", { name: "Layout 1", scale: 48, center: [93000, 1000] });
  run("layout.add", { name: "Site plan", scale: 48, center: [0, 90000] });
  expect(s.doc.layouts!.map((l) => drawingTitle(s.doc, l))).toEqual(["South wall", "Site plan"]);
  run("doc.titleBlock", { title: "Shop" });
  expect(drawingTitle(s.doc, s.doc.layouts![0])).toBe("Shop");
});

/** The numbers beside their panels, each with its line: the one after the other in the drawing. */
const outsideNumbers = (s: Pick<Session, "doc">) => s.doc.entities.flatMap((e, i) => (e.kind === "polyline" && e.style?.startEnding === "dot" ? [{ line: e, text: s.doc.entities[i + 1] as TextEntity }] : []));
/** Strips of 4 and 3 inches between panels, beside a window, at the top and at the right end. */
const STRIPS = { width: "30'", height: "16'", columns: ["4'", '4"', "4'", "6'", '3"', '3"', "4'"], rows: ["4'", "5'", "6'"], panelWidth: "4'", panelHeight: "5'", sizes: true, group: "p", at: [0, 0], openings: [{ x: "14'", y: "6'", width: "5'", height: "4'", name: "W1" }], levels: [{ name: "Level 2", y: "8'2\"" }], grids: [{ name: "A", x: "4'2\"" }], marks: "ABCD" };

test("the number of a panel too thin for it stands beside the panel, with a line to a dot on it", () => {
  const { s, run } = start();
  run("draw.panels", STRIPS);
  const panels = layoutPanels(readPanels((execute(s, "panels.info", { id: "p" }) as any).data.layout), s.doc.units).panels;
  const k = s.doc.layers[0].scale;
  const ctx = { layerScale: () => k } as any;
  const outside = outsideNumbers(s);
  // Every strip, also those whose number has one digit.
  expect(outside.map((o) => o.text.text)).toEqual(panels.filter((q) => Math.min(q.width, q.height) < 5 * IN).map((q) => q.mark));
  expect(outside.length).toBeGreaterThan(8);
  const others = s.doc.entities.filter((e): e is TextEntity => e.kind === "text" && !e.table && !outside.some((o) => o.text === e)).map((e) => entityBBox(e, ctx)!);
  const meets = (a: any, b: any) => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
  outside.forEach(({ line, text }, i) => {
    expect(text.height).toBe(3);
    const own = panels.find((q) => q.mark === text.text)!;
    expect(pointInRings(line.points[0], [own.outer])).toBe(true);
    const w = entityBBox(text, ctx)!;
    // Capitals, without the room for letters like g.
    const b = { ...w, minY: text.position.y, maxY: text.position.y + 0.72 * 3 * k };
    expect(others.some((o) => meets(o, b))).toBe(false);
    expect(outside.some((o, j) => j !== i && meets(entityBBox(o.text, ctx), b))).toBe(false);
    // Clear of every joint: all of it in one panel or opening, or off the wall.
    for (const q of panels) {
      const xs = q.outer.map((v) => v.x);
      const ys = q.outer.map((v) => v.y);
      for (const x of xs) expect(x > b.minX && x < b.maxX && b.maxY > Math.min(...ys) && b.minY < Math.max(...ys) && q.outer.length === 4).toBe(false);
      for (const y of ys) expect(y > b.minY && y < b.maxY && b.maxX > Math.min(...xs) && b.minX < Math.max(...xs) && q.outer.length === 4).toBe(false);
    }
  });
});

test("a layout with numbers beside its panels can still be changed, saved and exported", () => {
  const { s, run } = start();
  run("draw.panels", STRIPS);
  const marks = outsideNumbers(s).map((o) => o.text.text);
  run("panels.edit", { id: "p", name: "North" });
  expect(outsideNumbers(s).map((o) => o.text.text)).toEqual(marks);
  expect(outsideNumbers({ doc: parseDocument(serializeDocument(s.doc)).doc }).length).toBe(marks.length);
  // Lines, dots and numbers come back from the DXF.
  const back = importDxf(exportDxf(s.doc, s.index.ctx!)).doc;
  expect(outsideNumbers({ doc: back }).map((o) => o.text.text)).toEqual(marks);
  // Wide enough again: the numbers go back inside.
  run("panels.edit", { id: "p", columns: [], rows: [] });
  expect(outsideNumbers(s).length).toBe(0);
});

test("a wall of nothing but thin strips doesn't fill up with lines", () => {
  const { s, run } = start();
  run("draw.panels", { width: "20'", height: "10'", panelWidth: '2"', panelHeight: "10'", group: "p", at: [0, 0] });
  expect(outsideNumbers(s).length).toBeLessThan(10);
  expect((execute(s, "panels.info", { id: "p" }) as any).ok).toBe(true);
});

test("a window right against a door, and a largest size no sheet gives, are pointed out", () => {
  const told = (o: Record<string, any>) => layoutPanels(wall({ system: "composite", sheet: [62, 196], around: "joints", ...o }), "architectural").warnings.join("\n");
  const door = { x: 80, y: 0, width: 36, height: 84, name: "D1" };
  const window = { y: 30, width: 40, height: 50, name: "W1" };
  const against = "D1 and W1 stand right against each other, with no panel between them";
  expect(told({ openings: [door, { ...window, x: 116 }] })).toContain(against);
  expect(told({ openings: [door, { ...window, x: 40 }] })).toContain(against);
  expect(told({ openings: [door, { ...window, x: 140 }] })).not.toContain("against each other");
  // Over the door, or next to another window, is usual.
  expect(told({ openings: [door, { ...window, x: 80, y: 84, height: 10 }, { ...window, x: 120, y: 84, height: 10, name: "W2" }] })).not.toContain("against each other");
  expect(told({ height: 240, panelHeight: 240, up: "even", across: "even", openings: [{ x: 0, y: 60, width: 200, height: 60 }] })).toContain("too large to make from a sheet of 62\" x 196\"");
  expect(told({})).not.toContain("too large");
});
