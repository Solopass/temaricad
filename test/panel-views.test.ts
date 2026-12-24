// Sections through a panel wall and its fastening layout. Both tell people where to put things, so places and counts are
// checked against the layout itself.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { detailDefaults } from "../src/kernel/panelDetails";
import { fixingDefaults, fixingNotes, fixings, RAIL_LONG } from "../src/kernel/fixings";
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

/** What is wrong with a fastening layout, in words. */
function faults(p: ReturnType<typeof layout>, units: "architectural" | "mm" = "architectural"): string[] {
  const f = fixings(p, fixingDefaults(units), units);
  const out: string[] = [];
  const boards = p.system === "phenolic";
  for (const { panel, holds } of f.panels)
    for (const { at, beyond } of holds) {
      // Rails: their middle or the shared joint beside the rivet, at that height. Girts: at the edge or its joint, along that edge.
      const held = f.bars.some((b) => {
        const [x0, x1, y0, y1] = [Math.min(b.a.x, b.b.x), Math.max(b.a.x, b.b.x), Math.min(b.a.y, b.b.y), Math.max(b.a.y, b.b.y)];
        return boards ? Math.abs(x0 - at.x) <= 38.2 + p.joint && y0 <= at.y && y1 >= at.y : x0 - 20 <= at.x && x1 + 20 >= at.x && y0 - 20 <= at.y && y1 + 20 >= at.y;
      });
      if (!held) out.push(`${panel.mark} has nothing behind (${at.x.toFixed()}, ${at.y.toFixed()})`);
      if (beyond && !panel.wrap?.[beyond]) out.push(`${panel.mark} isn't folded`);
    }
  for (const b of f.bars) {
    const mid = { x: (b.a.x + b.b.x) / 2, y: (b.a.y + b.b.y) / 2 };
    if (p.openings.some((o) => (boards ? mid.x > o.x - 5 && mid.x < o.x + o.width + 5 : mid.x > o.x + 1 && mid.x < o.x + o.width - 1) && b.a.y < o.y + o.height - 1 && b.b.y > o.y + 1)) out.push(`a bar crosses an opening at (${mid.x.toFixed()}, ${mid.y.toFixed()})`);
    if (!boards && b.a.y < 1 && b.b.y < 1 && p.openings.some((o) => o.y <= 1 && mid.x > o.x && mid.x < o.x + o.width)) out.push("a girt crosses a door at the floor");
    // Every rail holds something.
    if (boards && !f.panels.some((q) => q.holds.some((h) => Math.abs(h.at.x - b.a.x) <= 38.2 + p.joint && h.at.y >= b.a.y && h.at.y <= b.b.y))) out.push(`nothing on the rail at ${b.a.x.toFixed()}`);
  }
  return out;
}

test("boards narrowed by a door have rails of their own, and no support crosses the doorway", () => {
  for (const system of ["composite", "phenolic"] as const) expect(faults(layout(system, { height: 14 * FT, openings: [{ name: "D1", x: 30 * FT, y: 0, width: 3 * FT, height: 7 * FT, kind: "door" }] }))).toEqual([]);
});

test("whatever the wall, every fastener has a support behind it", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let made = 0;
  for (let i = 0; i < 300; i++) {
    const system = i % 2 ? "phenolic" : "composite";
    const openings: typeof OPENINGS = [];
    for (let x = 2 + rnd(8); x < 34; x += 5 + rnd(12)) {
      const door = rnd(3) === 0;
      openings.push({ name: `O${x}`, x: x * FT + rnd(12) * 25.4, y: door ? 0 : (1 + rnd(6)) * FT, width: (2 + rnd(3)) * FT, height: (3 + rnd(5)) * FT, kind: door ? "door" : "window" });
    }
    const corners = system === "composite" ? { left: { kind: "wraps", size: 152.4 }, right: { kind: "covered", size: 152.4 } } : undefined;
    let p: ReturnType<typeof layout>;
    try {
      p = layout(system, { openings, panelWidth: (2 + rnd(4)) * FT, panelHeight: (3 + rnd(6)) * FT, around: rnd(2) ? "notch" : "joints", ...(corners ? { corners } : {}) });
      layoutPanels(p, "architectural");
    } catch {
      continue;
    }
    made++;
    expect(faults(p)).toEqual([]);
    expect(faults(p, "mm")).toEqual([]);
  }
  expect(made).toBeGreaterThan(150);
});

test("rivets in millimeters: no step is longer than asked, and the sums end", () => {
  for (let height = 1000; height < 3000; height += 7) {
    const p = layout("phenolic", { openings: [], levels: [], height, panelHeight: height });
    for (const { xs, ys } of fixings(p, fixingDefaults("mm"), "mm").panels) for (const v of [xs, ys]) for (let i = 1; i < v.length; i++) expect(v[i] - v[i - 1]).toBeLessThanOrEqual(600 + 1e-6);
  }
});

test("a panel folded around a corner has clips on its far edge, drawn open beside the wall", () => {
  const p = layout("composite", { openings: [], corners: { left: { kind: "wraps", size: 152.4 }, right: { kind: "covered", size: 152.4 } } });
  const f = fixings(p, fixingDefaults("architectural"), "architectural");
  const [end, next] = [f.panels[0], f.panels[1]];
  expect(end.holds.filter((h) => h.beyond === "left").length).toBe(end.holds.filter((h) => h.up && !h.beyond).length);
  expect(end.holds.length).toBe(next.holds.length);
  // At the covered end the girts reach the corner.
  expect(Math.max(...f.bars.map((b) => b.b.x))).toBeCloseTo(40 * FT, 6);
  expect(fixingNotes(p, fixingDefaults("architectural"), f, "architectural").join()).toContain("OPEN MARKS: ");
  expect(fixingNotes(p, fixingDefaults("mm"), f, "mm").join()).toContain("CLIPS OF 100 MM");
});

test("views that grow move clear of their neighbours, and marks name their sheet at once", () => {
  const { s, run } = open("composite");
  run("draw.sections", { layout: "p", group: "x", layer: "d" });
  run("draw.fixings", { layout: "p", group: "f", layer: "d" });
  run("draw.details", { layout: "p", group: "g", layer: "d" });
  const carrier = (g: string) => s.doc.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!(e.panelView || e.panelDetails) && e.groups?.at(-1) === g)!;
  const { cuts } = carrier("x").panelView!.of;
  expect(cuts!.every((c) => c.sheet)).toBe(true);
  // Numbered as they stand, from left to right.
  expect(cuts!.map((c) => c.x)).toEqual(cuts!.map((c) => c.x).sort((a, b) => a - b));
  const box = (g: string) => {
    const { points } = carrier(g);
    return { x0: points[0].x, x1: points[1].x, y0: points[0].y, y1: points[2].y };
  };
  const clear = () => {
    const all = ["x", "f", "g"].map(box);
    return all.every((a, i) => all.every((b, j) => i === j || a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0));
  };
  expect(clear()).toBe(true);
  run("panels.edit", { id: "p", width: "60'", height: "24'", cuts: [{ name: "1", x: "8'" }, { name: "2", x: "19'-6\"" }, { name: "3", x: "35'" }, { name: "4", x: "50'" }, { name: "5", x: "55'" }] });
  expect(clear()).toBe(true);
  // Every window is still on its own set.
  for (const g of ["x", "f", "g"]) {
    const b = box(g);
    expect(s.doc.layouts!.some((l) => l.viewports.some((v) => Math.abs(v.cx - (b.x0 + b.x1) / 2) < 1e-6 && Math.abs(v.cy - (b.y0 + b.y1) / 2) < 1e-6))).toBe(true);
  }
});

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
  expect(() => run("draw.sections", { layout: "p", layer: "d", cuts: [{ x: "50'" }] })).toThrow("is not on the wall");
  expect(() => run("draw.sections", { layout: "p", layer: "d", cuts: [{ name: "A", x: "2'" }, { name: "A", x: "4'" }] })).toThrow("twice");
});

test("agent fixings name clips or rivets, and name-only edits return current settings", async () => {
  const { runAgentTool } = await import("../src/agent/tools");
  const { useDocumentStore } = await import("../src/state/useDocumentStore");
  const host = { confirm: async () => true, zoomFit: () => {} };

  for (const [system, word] of [["composite", "clips"], ["phenolic", "rivets"]] as const) {
    useDocumentStore.getState().load(newDocument());
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      (await runAgentTool(name, args, host)) as Record<string, unknown>;

    await call("draw_panels", {
      name: "north",
      width: 6000,
      height: 3000,
      panelWidth: 1200,
      panelHeight: 1500,
      system,
      openings: [{ x: 1200, y: 900, width: 1200, height: 1200, name: "W1", kind: "window" }],
    });

    const drawn = await call("draw_panel_fixings", { panels: "north", name: "fix" });
    expect(drawn.fasteners).toBeUndefined();
    expect(typeof drawn[word]).toBe("number");
    expect((drawn[word] as number)).toBeGreaterThan(0);
    expect(drawn.lengthUnit).toBe("mm");
    const drawnPanels = drawn.panels as Record<string, unknown>[];
    expect(drawnPanels.length).toBeGreaterThan(0);
    expect(drawnPanels[0].fasteners).toBeUndefined();
    expect(typeof drawnPanels[0][word]).toBe("number");

    const infoFix = await call("edit_panel_fixings", { name: "fix" });
    expect(infoFix.fasteners).toBeUndefined();
    expect(infoFix[word]).toBe(drawn[word]);
    expect(typeof infoFix.spacing).toBe("number");
    expect(infoFix.lengthUnit).toBe("mm");

    const editedFix = await call("edit_panel_fixings", { name: "fix", spacing: 450 });
    expect(editedFix.fasteners).toBeUndefined();
    expect(typeof editedFix[word]).toBe("number");
    expect(editedFix.lengthUnit).toBe("mm");
    expect((editedFix.panels as Record<string, unknown>[])[0].fasteners).toBeUndefined();

    await call("draw_panel_sections", { panels: "north", name: "sec" });
    const infoSec = await call("edit_panel_sections", { name: "sec" });
    expect(infoSec.name).toBe("sec");
    expect(typeof infoSec.scale).toBe("number");
    expect(typeof infoSec.spacing).toBe("number");
    expect(Array.isArray(infoSec.sections)).toBe(true);
  }
});

test("sections.edit and fixings.edit with only id return current settings without changing undo", () => {
  for (const [system, kind] of [["composite", "clips"], ["phenolic", "rivets"]] as const) {
    const { s, run } = open(system);
    run("draw.sections", { layout: "p", group: "x", layer: "d" });
    run("draw.fixings", { layout: "p", group: "f", layer: "d" });
    const depth = s.state.undoStack.length;

    const sec = run("sections.edit", { id: "x" });
    expect(sec.group).toBe("x");
    expect(typeof sec.scale).toBe("number");
    expect(typeof sec.spacing).toBe("number");
    expect(Array.isArray(sec.sections)).toBe(true);

    const fix = run("fixings.edit", { id: "f" });
    expect(fix.group).toBe("f");
    expect(fix.kind).toBe(kind);
    expect(typeof fix.fasteners).toBe("number");
    expect(typeof fix.spacing).toBe("number");
    expect(s.state.undoStack).toHaveLength(depth);
  }
});
