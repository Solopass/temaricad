// The foundation below a floor plan (kernel/foundation), draw.foundation and the agent's draw_foundation.
import { beforeEach, describe, expect, test } from "bun:test";
import { runAgentTool } from "../src/agent/tools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { foundationPlan, grownRings } from "../src/kernel/foundation";
import { ringArea } from "../src/kernel/regionOps";
import type { CadDocument, DimensionEntity, TextEntity } from "../src/kernel/types";
import { foundationsOf, readFoundation } from "../src/state/foundations";
import { viewTitles } from "../src/state/viewMarks";
import { newDocument as openDoc, useDocumentStore } from "../src/state/useDocumentStore";

const ring = (...p: [number, number][]) => p.map(([x, y]) => ({ x, y }));
const ell = ring([0, 0], [12000, 0], [12000, 5000], [7000, 5000], [7000, 9000], [0, 9000]);
const spec = { outers: [ell], porches: [], stem: 200, past: 150, pier: 300, pad: 500, joint: 3600 };
const area = (rings: { x: number; y: number }[][]) => rings.reduce((s, r) => s + Math.abs(ringArea(r)), 0) / 1e6;

describe("the foundation below an outline", () => {
  test("grows and shrinks around every corner, whichever way the outline runs", () => {
    for (const r of [ell, [...ell].reverse()]) {
      expect(area(grownRings([r], 150))).toBeCloseTo(88 + 42 * 0.15 + 4 * 0.15 ** 2, 3);
      expect(area(grownRings([r], -200))).toBeCloseTo(88 - 42 * 0.2 + 4 * 0.2 ** 2, 3);
      expect(grownRings([r], -200)[0]).toHaveLength(6);
    }
  });

  test("a joint starts at the inside corner, and no piece is too large or too long", () => {
    const p = foundationPlan(spec);
    const corner = { x: 6800, y: 4800 };
    expect(p.joints.some(([a, b]) => Math.abs(a.x - corner.x) < 1 && Math.abs(b.x - corner.x) < 1)).toBe(true);
    expect(p.joints.some(([a, b]) => Math.abs(a.y - corner.y) < 1 && Math.abs(b.y - corner.y) < 1)).toBe(true);
    for (const r of p.panels) {
      const [w, h] = [r.maxX - r.minX, r.maxY - r.minY];
      expect(Math.max(w, h)).toBeLessThanOrEqual(3600);
      expect(Math.max(w, h) / Math.min(w, h)).toBeLessThan(1.75);
    }
    // The pieces cover the slab, and no joint leaves it.
    expect(p.panels.reduce((s, r) => s + ((r.maxX - r.minX) * (r.maxY - r.minY)) / 1e6, 0)).toBeCloseTo(area(p.inside), 2);
    for (const j of p.joints) for (const q of j) expect(q.x < 6801 || q.y < 4801).toBe(true);
  });

  test("a small room needs no joints, and a porch slab ends at the house", () => {
    const p = foundationPlan({ ...spec, outers: [ring([0, 0], [3000, 0], [3000, 3000], [0, 3000])], porches: [{ rect: { minX: 500, minY: -1500, maxX: 2500, maxY: 100 }, name: "PORCH", posts: [{ x: 570, y: -1430 }] }] });
    expect(p.joints).toEqual([]);
    expect(area(p.slabs[0].rings)).toBeCloseTo(3, 3);
    expect(p.piers).toHaveLength(1);
  });
});

type Any = Record<string, any>;
const blank = (units = "mm") => new Session({ ...newDocument(), units } as CadDocument);
const house = (units = "architectural") => {
  const s = blank(units);
  const run = (name: string, args: Any = {}): Any => {
    const r = execute(s, name, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as Any;
  };
  const c = [[0, 0], [12192, 0], [12192, 8534.4], [0, 8534.4]];
  c.forEach((p, i) => run("draw.wall", { id: `w${i}`, from: p, to: c[(i + 1) % 4], thickness: 165.1, justify: "left" }));
  return { s, run };
};
const porch = { extras: [{ from: [5000, -1800], to: [7400, 0], name: "Porch" }] };
const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension").map((d) => Math.round(Math.max(Math.abs(d.points[0].x - d.points[1].x), Math.abs(d.points[0].y - d.points[1].y))));
const texts = (doc: CadDocument) => doc.entities.filter((e): e is TextEntity => e.kind === "text").map((t) => t.text.replace(/\n/g, " "));

describe("draw.foundation", () => {
  test("draws walls, footings, porch, piers, sizes, notes and a title beside the plan", () => {
    const { s, run } = house();
    run("draw.roof", porch);
    const r = run("draw.foundation");
    expect(r).toMatchObject({ name: "foundation plan", piers: 2, porches: 1, footing: "3'-0\"" });
    expect(viewTitles(s.doc).map((t) => t.name)).toEqual(["FOUNDATION PLAN"]);
    const all = texts(s.doc);
    for (const w of ['CONCRETE FOOTING 20" WIDE x 8", 2 #4 BARS', 'CONCRETE WALL, 8"', 'PORCH SLAB, 4"', "FOUNDATION NOTES"]) expect(all).toContain(w);
    expect(all.some((t) => t.includes("2 PLACES"))).toBe(true);
    expect(new Set(dims(s.doc))).toEqual(new Set([12192, 5000, 2400, 4792, 1800, 8534]));
    expect(run("check").problems).toEqual([]);
    // Right of everything that was there.
    expect(r.bbox.minX).toBeGreaterThan(12192);
  });

  test("works without a roof, and says that porches are missing", () => {
    const { run } = house("mm");
    const r = run("draw.foundation", { notes: false, titles: false, footing: 1200 });
    expect(r.piers).toBe(0);
    expect(r.number).toBeUndefined();
    expect(r.notes.join(" ")).toContain("Without a roof plan no porches are known");
    expect(r.notes.join(" ")).not.toContain("assumed");
  });

  test("check tells when a porch or a wall has changed; again it draws in its place and keeps the depth", () => {
    const { s, run } = house();
    run("draw.roof", porch);
    const first = run("draw.foundation", { footing: '48"' });
    const before = foundationsOf(s.doc)[0];
    run("draw.roof", { extras: [] });
    expect(run("check").problems.map((p: Any) => p.type)).toEqual(["foundation"]);
    const again = run("draw.foundation");
    expect(again).toMatchObject({ replaced: true, piers: 0, footing: "4'-0\"", group: first.group });
    const now = foundationsOf(s.doc);
    expect(now).toHaveLength(1);
    expect(now[0].by).toEqual(before.by);
    expect(now[0].recipe.title).toBe(before.recipe.title);
    expect(viewTitles(s.doc)).toHaveLength(1);
    expect(run("check").problems).toEqual([]);
    run("undo");
    expect(foundationsOf(s.doc)[0].members).toHaveLength(before.members.length);
  });

  test("takes the depth of the footings from the sections of the house", () => {
    const { run } = house();
    run("draw.roof");
    run("draw.section", { footing: '42"' });
    expect(run("draw.foundation").footing).toBe("3'-6\"");
  });

  test("stays a foundation plan when it is moved, saved, and read back from a DXF", () => {
    const { s, run } = house();
    run("draw.roof", porch);
    const { group } = run("draw.foundation");
    run("move", { ids: s.doc.entities.filter((e) => e.groups?.at(-1) === group).map((e) => e.id), by: [1000, 500] });
    const { by } = foundationsOf(s.doc)[0];
    const back = (parseDocument(serializeDocument(s.doc)) as Any).doc as CadDocument;
    expect(foundationsOf(back)[0].recipe).toEqual(foundationsOf(s.doc)[0].recipe);
    const dxf = foundationsOf(importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc)[0];
    expect(dxf.recipe.made).toBe(foundationsOf(s.doc)[0].recipe.made);
    run("draw.foundation");
    expect(foundationsOf(s.doc)[0].by.x).toBeCloseTo(by.x, 3);
  });

  test("says why it can't", () => {
    const s = blank();
    expect(execute(s, "draw.foundation", {})).toMatchObject({ ok: false, error: { code: "no_result" } });
    const { s: h } = house();
    expect(execute(h, "draw.foundation", { footing: 10 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(h, "draw.foundation", { roof: "gone" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    const c = [[0, 0], [5000, 1000], [4000, 6000], [-1000, 5000]];
    const t = blank();
    c.forEach((p, i) => execute(t, "draw.wall", { from: p, to: c[(i + 1) % 4], thickness: 200 }));
    expect(execute(t, "draw.foundation", {})).toMatchObject({ ok: false, error: { code: "no_result", message: expect.stringContaining("slanted") } });
  });

  test("a damaged recipe is dropped", () => {
    const good = { ground: 200, footing: 900, notes: true, origin: { x: 0, y: 0 }, foot: { x: 0, y: -900 }, shapes: 9, made: "a", roof: "" };
    expect(readFoundation(good)).toEqual(good);
    for (const bad of [null, {}, { ...good, footing: "x" }, { ...good, origin: null }, { ...good, notes: 1 }]) expect(readFoundation(bad)).toBeNull();
  });
});

test("a view that is drawn again and reaches further down takes its title along", () => {
  const { s, run } = house();
  run("draw.roof");
  for (const name of ["draw.elevations", "draw.section", "draw.wallSection"]) run(name);
  const places = () => new Map(viewTitles(s.doc).map((t) => [t.name, t.at.y]));
  const before = places();
  run("draw.section", { footing: '60"' });
  run("draw.wallSection", { footing: '60"' });
  run("draw.elevations", { ground: '20"' });
  const after = places();
  expect(after.get("BUILDING SECTION")! - before.get("BUILDING SECTION")!).toBeCloseTo(-24 * 25.4, 0);
  expect(after.get("WALL SECTION")! - before.get("WALL SECTION")!).toBeCloseTo(-24 * 25.4, 0);
  expect(after.get("SLAB EDGE")).toBeCloseTo(before.get("SLAB EDGE")!, 0);
  // The words of the levels reached further down than the ground before.
  expect(after.get("SOUTH ELEVATION")! - before.get("SOUTH ELEVATION")!).toBeLessThan(-100);
  expect(run("check").problems.filter((p: Any) => p.type === "text-overlap")).toEqual([]);
});

describe("the agent", () => {
  const S = () => useDocumentStore.getState();
  const host = { unattended: true, confirm: async () => true, zoomFit() {} } as any;
  beforeEach(() => S().load(openDoc()));
  test("draws it in one step", async () => {
    await runAgentTool("new_drawing", { type: "building", units: "mm" }, host);
    await runAgentTool("add_rooms", { rooms: [{ name: "Cabin", x: 0, y: 0, width: 6000, height: 4000 }], thickness: 115 }, host);
    const r = (await runAgentTool("draw_foundation", { footing: 1000 }, host)) as Any;
    expect(JSON.stringify(r)).toContain("foundation plan");
    expect(JSON.stringify(r)).not.toContain("draw.");
    expect(foundationsOf(S().doc)[0].recipe.footing).toBe(1000);
  });
});
