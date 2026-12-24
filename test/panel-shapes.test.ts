// Walls that aren't rectangles, soffits and walls that lean. Panels get slanted edges there, and people cut and drill
// from these sizes, so they are checked by hand for known walls and point by point for many random ones.
import { expect, test } from "bun:test";
import { unzipSync } from "fflate";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { cutPart, cuttingFiles } from "../src/io/cutFiles";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { SKIN, flatPattern } from "../src/kernel/flatPattern";
import { clipRows, drillRows, fixingDefaults, fixingNotes, fixings } from "../src/kernel/fixings";
import { detailDefaults } from "../src/kernel/panelDetails";
import { panelWorkbook, whereabouts } from "../src/kernel/panelList";
import { sheetOrder } from "../src/kernel/panelOrder";
import { depthIn, inset, outlineOfTop, readOutline, topOf } from "../src/kernel/panelShape";
import { type PanelLayout, layoutPanels, newLayoutSettings, panelNotes, panelRows, readPanels, shapeText } from "../src/kernel/panels";
import type { CadDocument, PolylineEntity } from "../src/kernel/types";
import type { Vec2 } from "../src/kernel/vec";
import { sectionDefaults, wallSection } from "../src/kernel/wallSection";
import { panelsOf } from "../src/state/panels";
import { newDocument } from "../src/state/useDocumentStore";

const mm = (o: object): PanelLayout => readPanels({ panelWidth: 1000, panelHeight: 1000, joint: 10, ...o });
const at = (r: Vec2[]) => r.map((q) => [+q.x.toFixed(6), +q.y.toFixed(6)]);
const GABLE = [[0, 0], [4000, 0], [4000, 2000], [2000, 3000], [0, 2000]];
function open(units: "mm" | "architectural" = "mm") {
  const s = new Session({ ...newDocument(), units });
  const run = (name: string, args: Record<string, unknown>): any => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
    return r.data;
  };
  return { s, run };
}

test("a sloping top cuts the panels under it: exact corners, sides and areas", () => {
  // The top rises 1000 over 2000. One row, two panels of 995 with a joint of 10.
  const p = mm({ outline: [[0, 0], [2000, 0], [2000, 2000], [0, 1000]], panelWidth: 995, panelHeight: 3000 });
  expect([p.width, p.height]).toEqual([2000, 2000]);
  const { panels } = layoutPanels(p, "mm");
  expect(panels.map((q) => at(q.outer))).toEqual([[[0, 0], [995, 0], [995, 1497.5], [0, 1000]], [[1005, 0], [2000, 0], [2000, 2000], [1005, 1502.5]]]);
  expect(panels[0].area).toBeCloseTo((995 * (1000 + 1497.5)) / 2, 6);
  expect(panels.map((q) => shapeText(q, "mm"))).toEqual(["top slopes: left side 1000, right side 1497.5", "top slopes: left side 1502.5, right side 2000"]);
  expect(panelRows(layoutPanels(p, "mm"), "mm", p)[1]).toContain("TOP SLOPES: LEFT SIDE 1000, RIGHT SIDE 1497.5");
});

test("shapes in words: a peak, a level part, and no words for the rest", () => {
  const words = (outline: number[][]) => shapeText(layoutPanels(mm({ outline, panelWidth: 5000, panelHeight: 5000 }), "mm").panels[0], "mm");
  expect(words(GABLE)).toBe("peak 2000 from left, left side 2000, right side 2000");
  expect(words([[0, 0], [900, 0], [900, 500], [400, 800], [0, 800]])).toBe("top level from the left for 400, then slopes: left side 800, right side 500");
  expect(words([[0, 0], [900, 0], [400, 800], [0, 800]])).toBe("top level from the left for 400, then slopes: left side 800, right side 0");
  expect(words([[0, 300], [900, 0], [900, 800], [0, 800]])).toBe("bottom slopes: left side 500, right side 800");
  expect(words([[0, 0], [900, 0], [900, 500], [400, 500], [400, 800], [0, 800]])).toBe("see flat pattern");
});

test("a stepped top: joints run on from the step, so every panel stays a rectangle", () => {
  const p = mm({ outline: [[0, 0], [5000, 0], [5000, 1500], [3000, 1500], [3000, 2600], [0, 2600]], around: "joints", across: "even", up: "even" });
  const { panels, warnings } = layoutPanels(p, "mm");
  expect(panels.every((q) => q.outer.length === 4 && !q.shaped)).toBe(true);
  expect(panels.some((q) => Math.abs(q.x + q.width - 3000) < 1e-6)).toBe(true);
  expect(panels.some((q) => Math.abs(q.y + q.height - 1500) < 1e-6)).toBe(true);
  expect(warnings.join()).not.toContain("narrow");
});

test("small points under a slope become part of the panel beside them", () => {
  const start = newLayoutSettings({ panelWidth: 1500, panelHeight: 2400 }, "mm");
  const p = readPanels({ ...start, outline: [[0, 0], [12000, 0], [12000, 4300], [6000, 6700], [0, 4300]], panelWidth: 1500, panelHeight: 2200 });
  const { panels, warnings } = layoutPanels(p, "mm");
  expect(panels.every((q) => Math.min(q.width, q.height) > 101)).toBe(true);
  expect(warnings.join()).toContain("take in a point");
  // Panels of a size that was asked for stay as they are, and the points are pointed out.
  expect(layoutPanels(readPanels({ ...p, up: "bottom", panelHeight: 1445 }), "mm").warnings.join()).toMatch(/sharper than 30 degrees/);
});

test("bad outlines are refused in words", () => {
  const bad = (outline: unknown, more = {}) => () => mm({ outline, ...more });
  expect(bad([[0, 0], [1000, 1000], [1000, 0], [0, 1000]])).toThrow(/crosses/);
  expect(bad([[0, 0], [1000, 0], [2000, 0]])).toThrow(/three corners/);
  expect(bad([[100, 0], [1000, 0], [500, 900]])).toThrow(/must be 0/);
  expect(bad(GABLE, { openings: [{ x: 100, y: 1900, width: 500, height: 600, name: "W1" }] })).toThrow("W1 sticks out");
  expect(bad(GABLE, { edge: 1400 })).toThrow(/edge/);
  expect(bad([[0, 0], [1000, 0], [500, 900]], { corners: { left: { kind: "inside" } } })).toThrow(/runs to a point/);
  // Backwards and with points on straight edges is fine; a rectangle is one again.
  expect(mm({ outline: [...GABLE].reverse() }).outline).toEqual(GABLE.map(([x, y]) => ({ x, y })));
  expect(mm({ outline: [[0, 0], [500, 0], [1000, 0], [1000, 800], [0, 800]] })).toMatchObject({ width: 1000, height: 800 });
  expect(mm({ outline: [[0, 0], [500, 0], [1000, 0], [1000, 800], [0, 800]] }).outline).toBeUndefined();
  expect(topOf(outlineOfTop([{ x: 0, y: 5 }, { x: 9, y: 7 }]))).toEqual([{ x: 0, y: 5 }, { x: 9, y: 7 }]);
  expect(topOf(readOutline([{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 4, y: 6 }]).outline!)).toEqual([{ x: 0, y: 0 }, { x: 4, y: 6 }, { x: 8, y: 0 }]);
});

test("a panel can go around a corner only where the wall is square to it", () => {
  const start = { ...newLayoutSettings({}, "mm"), panelWidth: 1500, panelHeight: 1000 };
  const corners = { right: { kind: "wraps", size: 150 } };
  expect(() => layoutPanels(readPanels({ ...start, outline: GABLE, corners, up: "bottom", panelHeight: 1500 }), "mm")).toThrow(/slopes at the right corner/);
  const p = readPanels({ ...start, outline: [[0, 0], [4000, 0], [4000, 2000], [2500, 2000], [0, 1000]], corners });
  expect(layoutPanels(p, "mm").panels.some((q) => q.wrap?.right === 150)).toBe(true);
});

/** Repeatable. */
const random = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const holds = (r: Vec2[], p: Vec2) => r.reduce((odd, a, i) => { const b = r[(i + 1) % r.length]; return a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) ? !odd : odd; }, false);
function wallOf(rnd: () => number): PanelLayout | null {
  const xs = [0, ...Array.from({ length: Math.floor(rnd() * 4) }, () => Math.round(500 + rnd() * 7000)).sort((a, b) => a - b), 8000];
  const top: Vec2[] = xs.flatMap((x) => (rnd() < 0.3 && x > 0 && x < 8000 ? [{ x, y: Math.round(1500 + rnd() * 3500) }, { x, y: Math.round(1500 + rnd() * 3500) }] : [{ x, y: Math.round(1500 + rnd() * 3500) }]));
  const openings = rnd() < 0.6 ? [{ x: Math.round(300 + rnd() * 5000), y: Math.round(rnd() * 600), width: Math.round(400 + rnd() * 1500), height: Math.round(400 + rnd() * 500) }] : [];
  const system = rnd() < 0.5 ? "composite" : "phenolic";
  try {
    return readPanels({ ...newLayoutSettings({}, "mm", system), outline: outlineOfTop(top), openings, panelWidth: 700 + rnd() * 800, panelHeight: 700 + rnd() * 1500, ...(rnd() < 0.5 ? { around: "notch" } : {}), ...(rnd() < 0.3 ? { edge: 12 } : {}), ...(rnd() < 0.3 ? { up: "bottom" } : {}), ...(rnd() < 0.3 ? { face: "soffit" } : {}) });
  } catch (e) {
    if (/crosses|too wide|corners/.test((e as Error).message)) return null;
    throw e;
  }
}

test("random walls: every place has the panel, joint or opening it should have, and no two panels", () => {
  const rnd = random(7);
  let shaped = 0;
  for (let n = 0; n < 150; n++) {
    const p = wallOf(rnd);
    if (!p) continue;
    const pic = layoutPanels(p, "mm");
    const wall = p.outline ? inset(p.outline, p.edge ?? 0) : null;
    const gap = p.gap ?? p.joint;
    for (const q of pic.panels) {
      shaped += q.shaped ? 1 : 0;
      const own = [q.outer, ...q.holes].reduce((s, r) => s + r.reduce((t, a, i) => t + a.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * a.y, 0) / 2, 0);
      expect(Math.abs(own - q.area)).toBeLessThan(0.01);
      // The room for its number is inside it.
      const l = q.label;
      for (const c of [{ x: l.x0, y: l.y0 }, { x: l.x1, y: l.y0 }, { x: l.x1, y: l.y1 }, { x: l.x0, y: l.y1 }]) expect(depthIn([q.outer, ...q.holes], { x: c.x + Math.sign((l.x0 + l.x1) / 2 - c.x) * 0.01, y: c.y + Math.sign((l.y0 + l.y1) / 2 - c.y) * 0.01 })).toBeGreaterThan(-0.01);
    }
    for (let i = 0; i < 300; i++) {
      const v = { x: rnd() * p.width, y: rnd() * p.height };
      const hits = pic.panels.filter((q) => holds(q.outer, v) && !q.holes.some((h) => holds(h, v))).length;
      expect(hits).toBeLessThan(2);
      if (hits) {
        if (wall) expect(holds(wall, v)).toBe(true);
        expect(p.openings.some((o) => v.x > o.x - gap && v.x < o.x + o.width + gap && v.y > o.y - gap && v.y < o.y + o.height + gap)).toBe(false);
      } else if (wall && depthIn([wall], v) > 0.01 && !p.openings.some((o) => v.x > o.x - gap - 0.01 && v.x < o.x + o.width + gap + 0.01 && v.y > o.y - gap - 0.01 && v.y < o.y + o.height + gap + 0.01)) {
        // On the wall without a panel: only in a joint, or in a strip that a warning names.
        const between = (s: [number, number][], c: number) => s.slice(1).some((t, j) => c >= s[j][1] - 0.01 && c <= t[0] + 0.01) || c < s[0][0] + 0.01 || c > s.at(-1)![1] - 0.01;
        expect(between(pic.columns, v.x) || between(pic.rows, v.y)).toBe(true);
      }
    }
  }
  expect(shaped).toBeGreaterThan(300);
});

// ------------------------------------------------------------- flat patterns

test("folded edges beside a slant: full depth, clear of each other once folded, and the flat size holds them", () => {
  const rnd = random(11);
  let odd = 0;
  for (let n = 0; n < 120; n++) {
    const p = wallOf(rnd);
    if (!p?.returns) continue;
    for (const q of layoutPanels(p, "mm").panels.filter((v) => v.shaped)) {
      const f = flatPattern(p, q);
      if (f.clash) continue;
      const D = p.fold!;
      const deep = p.returns![0] - D;
      // Every edge of the face has its folded edge outside it, square to it.
      const face = q.outer.map((v) => ({ x: p.face ? q.width - (v.x - q.x) : v.x - q.x, y: v.y - q.y }));
      if (p.face) face.reverse();
      const flaps = face.map((a, i) => {
        const b = face[(i + 1) % face.length];
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        const [u, m] = [{ x: (b.x - a.x) / l, y: (b.y - a.y) / l }, { x: (b.y - a.y) / l, y: (a.x - b.x) / l }];
        const on = f.outer.map((v) => ({ s: (v.x - a.x) * u.x + (v.y - a.y) * u.y, d: (v.x - a.x) * m.x + (v.y - a.y) * m.y })).filter((v) => Math.abs(v.d - deep) < 1e-6 && v.s > -1e-6 && v.s < l + 1e-6).map((v) => v.s);
        expect(on.length).toBeGreaterThanOrEqual(2);
        return { a, u, m, from: Math.min(...on), to: Math.max(...on) };
      });
      // Folded back it is a strip as thick as the sheet inside its edge. At a corner that points out, two strips don't overlap.
      f.odd.forEach((c) => {
        if (c.angle > 180) return;
        odd++;
        const j = face.findIndex((v) => Math.hypot(v.x - c.at.x, v.y - c.at.y) < 1e-6);
        const [e, g] = [flaps[(j + face.length - 1) % face.length], flaps[j]];
        const end = (k: typeof e, s: number, w: number) => ({ x: k.a.x + k.u.x * s - k.m.x * w, y: k.a.y + k.u.y * s - k.m.y * w });
        for (const w of [0, SKIN]) {
          const v = end(e, e.to, w);
          const [s, depth] = [(v.x - g.a.x) * g.u.x + (v.y - g.a.y) * g.u.y, -((v.x - g.a.x) * g.m.x + (v.y - g.a.y) * g.m.y)];
          expect(depth > SKIN - 1e-6 || s < g.from + 1e-6).toBe(true);
        }
      });
      expect(layoutPanels(p, "mm").types.some((t) => Math.abs(t.flat[0] - (f.box.x1 - f.box.x0)) < 1e-6)).toBe(true);
    }
  }
  expect(odd).toBeGreaterThan(100);
});

test("a soffit is drawn as a reflected plan, so its flat patterns and cutting files are turned over", () => {
  const o = { width: 1000, height: 600, panelWidth: 1000, panelHeight: 600, joint: 0, returns: [22], fold: 2, openings: [{ x: 100, y: 200, width: 150, height: 100, name: "L1" }] };
  const [wall, soffit] = [readPanels(o), readPanels({ ...o, face: "soffit" })];
  const left = (p: PanelLayout) => { const f = flatPattern(p, layoutPanels(p, "mm").panels[0]); return Math.min(...f.holes[0].map((v) => v.x)); };
  // Folded edges reach 20 into the opening.
  expect(left(wall)).toBeCloseTo(120, 6);
  expect(left(soffit)).toBeCloseTo(1000 - 250 + 20, 6);
  const part = (p: PanelLayout) => cutPart(p, layoutPanels(p, "mm").panels[0], { unit: "mm" });
  // From the back the two change places again.
  expect(Math.min(...part(soffit).cut[1].map((v) => v.x))).toBeCloseTo(140, 6);
  expect(Math.min(...part(wall).cut[1].map((v) => v.x))).toBeCloseTo(790, 6);
  expect(panelNotes(soffit, "mm").join()).toContain("REFLECTED PLAN");
  // Nothing stands on the floor there: an opening at the edge isn't a door.
  expect(readPanels({ ...o, face: "soffit", openings: [{ x: 0, y: 0, width: 50, height: 50 }] }).openings[0].kind).toBe("window");
  // The files of slanted panels are complete too.
  const p = mm({ ...newLayoutSettings({}, "mm"), outline: GABLE });
  const pic = layoutPanels(p, "mm");
  const set = cuttingFiles(p, pic, "mm");
  expect(set.left).toEqual([]);
  expect(Object.keys(unzipSync(set.zip)).filter((n) => n.endsWith(".dxf")).length).toBe(pic.panels.length);
  for (const f of set.files) { const t = pic.panels.find((q) => q.mark === f.panel)!; expect(f.width).toBeGreaterThan(t.width + (t.outer.length > 3 ? 30 : 15)); }
});

test("a new soffit has a joint at its edges; sheets, list and floors know about slopes", () => {
  expect(newLayoutSettings({ face: "soffit" }, "mm").edge).toBe(16);
  expect(newLayoutSettings({}, "mm").edge).toBeUndefined();
  const p = readPanels({ ...newLayoutSettings({}, "mm"), outline: GABLE, panelWidth: 1200, panelHeight: 1500, tilt: 60, levels: [{ name: "Level 2", y: 1000 }] });
  const pic = layoutPanels(p, "mm");
  expect(sheetOrder(p, pic)!.sheets.flat().length).toBe(pic.panels.length);
  expect(panelWorkbook(p, pic, "mm")[0].rows[0]).toContain("Shape");
  // Leaning by 60 degrees, a floor at 1000 meets the face at 2000.
  expect(whereabouts(p, { x: 0, width: 100, y: 1880, height: 100 }).level).toBe("below Level 2");
  expect(whereabouts(p, { x: 0, width: 100, y: 1980, height: 100 }).level).toBe("Level 2");
  expect(panelNotes(p, "mm").join()).toContain("LEANS OUTWARDS BY 60 DEGREES");
});

// ------------------------------------------------------------- what holds them, and sections

test("random walls: every clip has a girt behind it, every rivet a rail, and all keep to the panel", () => {
  const rnd = random(23);
  for (let n = 0; n < 60; n++) {
    const p = wallOf(rnd);
    if (!p?.outline) continue;
    const s = fixingDefaults("mm", p);
    const f = fixings(p, s, "mm");
    const bars = f.bars.map((b) => { const l = Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y); return { ...b, l, u: { x: (b.b.x - b.a.x) / l, y: (b.b.y - b.a.y) / l } }; });
    const behind = (v: Vec2, reach: number) => bars.some((b) => { const t = (v.x - b.a.x) * b.u.x + (v.y - b.a.y) * b.u.y; return t > -reach && t < b.l + reach && Math.abs((v.x - b.a.x) * b.u.y - (v.y - b.a.y) * b.u.x) < reach; });
    for (const b of bars) for (const t of [0.02, 0.5, 0.98]) expect(depthIn([p.outline], { x: b.a.x + b.u.x * b.l * t, y: b.a.y + b.u.y * b.l * t })).toBeGreaterThan(-1.01);
    for (const { panel, holds: list, xs, each } of f.panels) {
      if (p.system === "phenolic") {
        for (const h of list) {
          expect(behind(h.at, 38 + p.joint + 2)).toBe(true);
          if (panel.shaped) expect(depthIn([panel.outer, ...panel.holes], h.at)).toBeGreaterThan(Math.min(38, panel.width / 2, panel.height / 2) - 1e-3);
        }
        if (list.length) expect(list.filter((h) => h.fixed).length).toBe(1);
        for (const v of [xs, ...(each ?? [])]) if (!panel.cuts || !panel.cuts.length) for (let i = 1; i < v.length; i++) expect(v[i] - v[i - 1]).toBeLessThanOrEqual(s.spacing + 1e-6);
      } else for (const h of list.filter((v) => v.dir)) expect(behind(h.at, (p.edge ?? 0) + 1)).toBe(true);
    }
    expect(drillRows(f, "mm").length).toBeGreaterThan(1);
  }
});

test("overhead the fasteners stand closer, as Fundermax has it for boards of 10 mm", () => {
  expect(fixingDefaults("mm", { face: "soffit", system: "phenolic" }).spacing).toBe(450);
  expect(fixingDefaults("architectural", { face: "soffit", system: "phenolic" }).spacing).toBeLessThanOrEqual(450);
  expect(fixingDefaults("mm", { system: "phenolic" }).spacing).toBe(600);
  const p = readPanels({ ...newLayoutSettings({ face: "soffit" }, "mm", "phenolic"), face: "soffit", width: 5000, height: 2000, panelWidth: 1200, panelHeight: 1000 });
  const f = fixings(p, fixingDefaults("mm", p), "mm");
  expect(fixingNotes(p, fixingDefaults("mm", p), f, "mm").join()).toContain("LOWER RIGHT CORNER WHEN YOU LOOK AT ITS FINISHED FACE");
});

test("a section ends where the wall does at that place, with girts where the fastening layout has them", () => {
  const p = readPanels({ ...newLayoutSettings({}, "mm"), outline: [[0, 0], [8000, 0], [8000, 3000], [4000, 5000], [0, 3000]], panelWidth: 1500, panelHeight: 2400, levels: [{ name: "Level 1", y: 0 }, { name: "Attic", y: 4000 }] });
  const s = sectionDefaults("mm", detailDefaults("composite", "mm"));
  const v = wallSection(p, s, 1000, "mm");
  expect(v.dims.at(-1)!.at(-1)!.b.y).toBeCloseTo(3500, 3);
  expect(v.levels.map((l) => l.name)).toEqual(["Level 1"]);
  const girts = v.pieces.filter((q) => q.look === "metal" && q.pts.length === 9).map((q) => q.pts[0].y).filter((y) => y > 50 && y < 3450);
  const rows = fixings(p, fixingDefaults("mm"), "mm").bars.filter((b) => !b.edge && b.a.x < 1000 && b.b.x > 1000).map((b) => b.a.y).filter((y) => y > 50 && y < 3450).sort((a, b) => a - b);
  expect(girts.length).toBe(rows.length);
  girts.sort((a, b) => a - b).forEach((y, i) => expect(y).toBeCloseTo(rows[i], 6));
  expect(() => wallSection(mm({ system: "phenolic", outline: [[0, 500], [1000, 0], [1000, 2000], [0, 2000]] }), s, 300, "mm")).toThrow(/bottom of the wall/);
});

// ------------------------------------------------------------- in the drawing

test("drawn, saved, turned and changed again; and through a DXF", () => {
  const { s, run } = open();
  const d = run("draw.panels", { group: "p", at: [0, 0], outline: GABLE, panelWidth: 1200, panelHeight: 1500, tilt: 5, name: "Gable" });
  expect(d.panels.some((q: any) => q.shape?.startsWith("top"))).toBe(true);
  const carrier = (doc: CadDocument) => doc.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panels)!;
  expect(at(carrier(s.doc).points)).toEqual(GABLE);
  for (const { doc } of [parseDocument(serializeDocument(s.doc)), importDxf(exportDxf(s.doc, s.index.ctx!))]) {
    const v = panelsOf(doc, carrier(doc));
    expect(v && v !== "changed" && v.layout.outline).toEqual(GABLE.map(([x, y]) => ({ x, y })));
    expect(v && v !== "changed" && v.layout.tilt).toBe(5);
  }
  run("rotate", { ids: s.doc.entities.filter((e) => e.groups?.includes("p")).map((e) => e.id), about: [0, 0], deg: 90 });
  expect(panelsOf(s.doc, carrier(s.doc))).not.toBe("changed");
  run("panels.edit", { id: "p", outline: [[0, 0], [3000, 0], [3000, 1000], [0, 2500]] });
  expect(at(carrier(s.doc).points)).toEqual([[0, 0], [0, 3000], [-1000, 3000], [-2500, 0]]);
  expect(() => run("panels.edit", { id: "p", width: 5000 })).toThrow(/outline/);
  run("panels.edit", { id: "p", outline: null });
  expect(carrier(s.doc).panels).toMatchObject({ width: 3000, height: 2500 });
  expect(carrier(s.doc).panels!.outline).toBeUndefined();
});

test("flat patterns and the fastening layout follow a gable; a soffit says that it has no sections", () => {
  const { s, run } = open("architectural");
  run("draw.panels", { group: "p", outline: [[0, 0], ["20'", 0], ["20'", "10'"], ["10'", "14'"], [0, "10'"]], panelWidth: "4'", panelHeight: "8'" });
  run("draw.flats", { layout: "p", group: "f" });
  run("draw.fixings", { layout: "p", group: "x" });
  run("draw.sections", { layout: "p", group: "s", cuts: [{ x: "3'" }] });
  run("draw.details", { layout: "p", group: "d" });
  const words = (g: string) => s.doc.entities.flatMap((e) => (e.kind === "text" && e.groups?.at(-1) === g ? [e.text] : [])).join("\n");
  expect(words("f")).toContain("CORNER OF 68.2 DEGREES");
  run("panels.edit", { id: "p", outline: [[0, 0], ["20'", 0], ["20'", "14'"], [0, "10'"]] });
  expect(words("f")).toContain("CORNER OF 78.7 DEGREES");
  expect(() => run("panels.edit", { id: "p", face: "soffit" })).toThrow(/Wall sections/);
  run("draw.panels", { group: "u", face: "soffit", width: "20'", height: "6'", panelWidth: "4'", panelHeight: "6'", elevation: "10'" });
  expect(words("u")).toContain("UNDERSIDE OF THE SOFFIT: EL. 10'-0\"");
  for (const c of ["draw.sections", "draw.details"]) expect(() => run(c, { layout: "u" })).toThrow(/not for soffits/);
  run("draw.fixings", { layout: "u" });
  run("draw.flats", { layout: "u", group: "uf" });
  expect(words("uf")).toContain("TURNED OVER");
});

test("equal panels share a row of the fastening tables, also at 47 1/4\" (1200.15 mm)", () => {
  for (const [system, rows] of [["composite", clipRows], ["phenolic", drillRows]] as const)
    for (const [w, h, pw, ph] of [[20, 6, 4, 6], [24, 6, 4, 3], [30, 8, 5, 4]]) {
      const ft = 304.8;
      const p = readPanels({ ...newLayoutSettings({ face: "soffit" }, "architectural", system), face: "soffit", width: w * ft, height: h * ft, panelWidth: pw * ft, panelHeight: ph * ft });
      const list = rows(fixings(p, fixingDefaults("architectural", p), "architectural"), "architectural").slice(1);
      const same = list.map((r) => (system === "composite" ? r.slice(1, 3) : r.slice(1)).join("|"));
      expect(new Set(same).size).toBe(same.length);
    }
});

test("a soffit is called a soffit in the fastening notes and by the cutting files", () => {
  const { s, run } = open();
  run("draw.panels", { group: "u", face: "soffit", width: 6000, height: 2000, panelWidth: 1200, panelHeight: 1000 });
  run("draw.fixings", { layout: "u", group: "x" });
  const words = s.doc.entities.flatMap((e) => (e.kind === "text" && e.groups?.includes("x") ? [e.text] : [])).join(" ");
  expect(words).toContain("SCREW INTO A SUPPORT");
  expect(words).not.toMatch(/GIRT|WALL/);
  expect(run("panels.cut", { id: "u" }).warnings.join()).toContain("The soffit is not marked as measured");
});
