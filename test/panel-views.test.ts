// Sections through a panel wall and its fastening layout. Both tell people where to put things, so places and counts are
// checked against the layout itself.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { detailDefaults } from "../src/kernel/panelDetails";
import { fixingDefaults, fixings, RAIL_LONG } from "../src/kernel/fixings";
import { layoutPanels, newLayoutSettings, readPanels } from "../src/kernel/panels";
import type { PolylineEntity } from "../src/kernel/types";
import { girtHeights, sectionDefaults, wallSection } from "../src/kernel/wallSection";
import { viewOfPanels, viewsFor } from "../src/state/panelViews";
import { newDocument } from "../src/state/useDocumentStore";

const FT = 304.8;
const OPENINGS = [
  { name: "W1", x: 6 * FT, y: 3 * FT, width: 6 * FT, height: 6 * FT, kind: "window" },
  { name: "D1", x: 17 * FT, y: 0, width: 6 * FT, height: 9 * FT, kind: "door" },
];
const LEVELS = [{ name: "Level 1", y: 0 }, { name: "Roof deck", y: 14 * FT }];
const layout = (system: "composite" | "phenolic", more: object = {}) =>
  readPanels({ ...newLayoutSettings({ panelWidth: 4 * FT, panelHeight: 6 * FT }, "architectural", system), width: 40 * FT, height: 16 * FT, panelWidth: 4 * FT, panelHeight: 6 * FT, openings: OPENINGS, levels: LEVELS, ...more });

function open(system: "composite" | "phenolic") {
  const s = new Session({ ...newDocument(), units: "architectural" });
  const run = (name: string, args: Record<string, unknown>): any => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
    return r.data;
  };
  run("doc.sheet", { paper: "archD", landscape: true });
  run("layer.set", { layer: s.doc.activeLayerId, scale: 32 });
  run("draw.panels", { group: "p", at: [0, 0], width: "40'", height: "16'", panelWidth: "4'", panelHeight: "6'", system, openings: OPENINGS, levels: LEVELS });
  run("layer.add", { id: "d", name: "Details", scale: 1 });
  return { s, run };
}

for (const system of ["composite", "phenolic"] as const) {
  const p = layout(system);
  const s = sectionDefaults("architectural", detailDefaults(system, "architectural"));

  test(`${system}: a section shows the panels, openings and levels where the layout has them`, () => {
    const pic = layoutPanels(p, "architectural");
    const x = 8 * FT;
    const v = wallSection(p, s, x, "architectural");
    const cut = v.pieces.filter((q) => q.look === "panel").map((q) => [Math.min(...q.pts.map((a) => a.y)), Math.max(...q.pts.map((a) => a.y))]);
    const want = pic.panels.filter((q) => q.x < x && q.x + q.width > x).map((q) => [q.y, q.y + q.height]).sort((a, b) => a[0] - b[0]);
    expect(cut).toHaveLength(want.length);
    cut.forEach((c, i) => c.forEach((y, j) => expect(y).toBeCloseTo(want[i][j], 6)));
    expect(v.marks.map((m) => m.letter).sort().join("")).toContain("CDFG");
    expect(v.levels.map((l) => l.y)).toEqual([0, 14 * FT]);
    // Every chain of heights runs from the bottom to the top, without gaps.
    for (const d of v.dims) {
      expect(d[0].a.y).toBe(0);
      expect(d.at(-1)!.b.y).toBeCloseTo(16 * FT, 6);
      for (let i = 1; i < d.length; i++) expect(d[i].a.y).toBe(d[i - 1].b.y);
    }
    // Through a door there is no wall at the floor.
    const door = wallSection(p, s, 19 * FT, "architectural");
    expect(door.marks.map((m) => m.letter)).toContain("K");
    expect(door.marks.map((m) => m.letter)).not.toContain("C");
  });

  test(`${system}: every fastener is on its panel, off the openings, with something behind it`, () => {
    const f = fixings(p, fixingDefaults("architectural"), "architectural");
    expect(f.panels).toHaveLength(layoutPanels(p, "architectural").panels.length);
    expect(f.holds).toBe(f.panels.reduce((n, q) => n + q.holds.length, 0));
    for (const { panel: q, holds } of f.panels) {
      expect(holds.length).toBeGreaterThanOrEqual(4);
      for (const { at } of holds) {
        expect(at.x).toBeGreaterThanOrEqual(q.x - 1e-6);
        expect(at.x).toBeLessThanOrEqual(q.x + q.width + 1e-6);
        expect(OPENINGS.some((o) => at.x > o.x && at.x < o.x + o.width && at.y > o.y && at.y < o.y + o.height)).toBe(false);
        // Within a joint and the 1 1/2" of a rail's flange, or within a joint of a girt.
        const near = system === "phenolic" ? 45 : 20;
        expect(f.bars.some((b) => Math.min(b.a.x, b.b.x) - near <= at.x && Math.max(b.a.x, b.b.x) + near >= at.x && Math.min(b.a.y, b.b.y) - near <= at.y && Math.max(b.a.y, b.b.y) + near >= at.y)).toBe(true);
      }
      if (system === "phenolic") {
        expect(holds.filter((h) => h.fixed)).toHaveLength(1);
        const xs = [...new Set(holds.map((h) => +h.at.x.toFixed(3)))].sort((a, b) => a - b);
        for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeLessThanOrEqual(24 * 25.4 + 1e-6);
      }
    }
    if (system === "phenolic") for (const b of f.bars) expect(b.b.y - b.a.y).toBeLessThanOrEqual(RAIL_LONG + 1e-6);
  });

  test(`${system}: views follow their layout, come back from both files, and undo in one step`, () => {
    const { s: session, run } = open(system);
    // Words in the layout, the numbers in its table included.
    const words = () => session.doc.entities.filter((e) => e.kind === "text" && e.groups?.at(-1) === "p").length;
    const plain = words();
    const made = run("draw.sections", { layout: "p", group: "x", layer: "d" });
    expect(made.sections.map((c: any) => c.name)).toEqual(["1", "2", "3"]);
    run("draw.fixings", { layout: "p", group: "f", layer: "d" });
    expect(() => run("draw.sections", { layout: "p", layer: "d" })).toThrow("already");
    // Nothing in them looks like a mistake to the check.
    expect(run("check", {}).problems).toEqual([]);
    const carrier = (g: string) => session.doc.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panelView && e.groups?.at(-1) === g)!;
    // The elevation shows where the sections are.
    expect(words()).toBeGreaterThanOrEqual(plain + 3);
    run("panels.edit", { id: "p", height: "18'" });
    for (const g of ["x", "f"]) expect(carrier(g).panelView!.of.height).toBeCloseTo(18 * FT, 6);
    run("sheets.update", {});
    const sheet = carrier("x").panelView!.of.cuts![0].sheet;
    expect(sheet).toBeTruthy();
    for (const doc of [parseDocument(serializeDocument(session.doc)).doc, importDxf(exportDxf(session.doc, session.index.ctx!)).doc]) {
      const found = doc.entities.filter((e) => e.kind === "polyline" && e.panelView).map((e) => viewOfPanels(doc, e));
      expect(found).toHaveLength(2);
      expect(found.every((v) => v && v !== "changed")).toBe(true);
    }
    // Changed by hand: left alone.
    const id = session.doc.entities.find((e) => e.kind === "polyline" && !e.panelView && e.groups?.at(-1) === "f")!.id;
    run("move", { ids: [id], by: [50, 0] });
    expect(viewsFor(session.doc, "p").map((v) => v.set.kind)).toEqual(["sections"]);
    // Without cuts there are no sections.
    const before = session.doc;
    run("panels.edit", { id: "p", cuts: null });
    expect(session.doc.entities.some((e) => e.groups?.at(-1) === "x")).toBe(false);
    run("undo", {});
    expect(session.doc.entities).toEqual(before.entities);
  });
}

test("girts stand at the joints and no further apart than asked", () => {
  const g = girtHeights([[0, 990], [1000, 3000]], 0, 3000, 600);
  expect(g).toContain(995);
  for (let i = 1; i < g.length; i++) expect(g[i] - g[i - 1]).toBeLessThanOrEqual(600 + 1e-6);
});

test("composite panels that meet boards stop a joint short, and get their own detail", () => {
  const { run } = open("composite");
  run("panels.edit", { id: "p", corners: { right: { kind: "meets" } } });
  const { panels } = run("panels.info", { id: "p" });
  expect(panels.length).toBeGreaterThan(0);
  const p = layout("composite", { corners: { right: { kind: "meets" } } });
  expect(Math.max(...layoutPanels(p, "architectural").columns.map((c) => c[1]))).toBeCloseTo(40 * FT - p.joint, 6);
  const r = run("draw.details", { layout: "p", layer: "d" });
  expect(r.details.map((d: any) => d.letter)).toContain("M");
});

test("wrong places for a section are refused in words", () => {
  const { run } = open("composite");
  expect(() => run("draw.sections", { layout: "p", layer: "d", cuts: [{ x: "50'" }] })).toThrow("beyond the end");
  expect(() => run("draw.sections", { layout: "p", layer: "d", cuts: [{ name: "A", x: "2'" }, { name: "A", x: "3'" }] })).toThrow("twice");
});
