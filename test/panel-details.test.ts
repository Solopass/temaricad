// Close-up sections of how wall panels attach. The drawing is made from sizes, so what must hold for any sizes is
// checked over many of them: parts don't run into each other, words don't cover words, every arrow lands on the picture.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { DETAIL_KINDS, type PanelDetails, detailDefaults, detailNotes, detailPlanes, drawDetail, readDetails } from "../src/kernel/panelDetails";
import { entityBBox } from "../src/kernel/prims";
import { detailsOf } from "../src/state/panelDetails";
import type { BBox, CadDocument, DimensionEntity, Entity, PolylineEntity, TextEntity } from "../src/kernel/types";
import { layoutTitle } from "../src/state/titleBlock";
import { newDocument } from "../src/state/useDocumentStore";

const IN = 25.4;
const VARIANTS: [string, PanelDetails["system"], object][] = [
  ["composite", "composite", {}],
  ["composite sealed, two folds, no insulation, wood", "composite", { fill: "sealant", returns: [25.4, 12.7], insulation: 0, framing: "wood" }],
  ["composite, thick insulation, narrow joint", "composite", { insulation: 101.6, joint: 9.5 }],
  ["composite, deep folds, wide joint", "composite", { returns: [50], joint: 25, sheathing: 12 }],
  ["phenolic", "phenolic", {}],
  ["phenolic, no insulation, wood", "phenolic", { insulation: 0, framing: "wood" }],
  ["phenolic, thick insulation, deep air space", "phenolic", { insulation: 150, cavity: 50, panel: 13 }],
];
const open = () => {
  const s = new Session(newDocument());
  const run = (command: string, args: object = {}) => {
    const r = execute(s, command, args as Record<string, unknown>);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  return { s, run };
};
const WALL = { group: "p", width: "20'", height: "14'", panelWidth: "4'", panelHeight: "7'", joint: '5/8"', openings: [{ x: "5'", y: "3'", width: "6'", height: "5'" }] };
const setOf = (doc: CadDocument, g: string) => doc.entities.filter((e) => e.groups?.at(-1) === g);
const frame = (doc: CadDocument, g: string) => setOf(doc, g).find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panelDetails)!;
const texts = (doc: CadDocument, g: string) => setOf(doc, g).filter((e): e is TextEntity => e.kind === "text");
const over = (a: BBox, b: BBox, by = 0) => a.minX < b.maxX - by && b.minX < a.maxX - by && a.minY < b.maxY - by && b.minY < a.maxY - by;

test("the layers stand where their thicknesses put them", () => {
  const c = detailPlanes(readDetails({}, detailDefaults("composite", "architectural")));
  expect(c.wall - c.front).toBeCloseTo(2 * IN, 9);
  expect(c.frame - c.wall).toBeCloseTo(0.625 * IN, 9);
  expect(c.back).toBeCloseTo(IN, 9);
  const p = detailPlanes(readDetails({ cavity: 30, insulation: 80, panel: 8 }, detailDefaults("phenolic", "mm")));
  expect([p.front, p.wall, p.frame]).toEqual([38, 118, 134]);
});

test("what can't be built is refused, in words", () => {
  const read = (o: object, system: PanelDetails["system"] = "composite") => () => readDetails(o, detailDefaults(system, "mm"));
  expect(read({ joint: 2 })).toThrow(/"joint" must be from 5 to 50/);
  expect(read({ cavity: 10 }, "phenolic")).toThrow(/"cavity" must be from 20/);
  expect(read({ returns: [] })).toThrow(/folded edges/);
  expect(read({ returns: [25, 5] })).toThrow(/second fold/);
  expect(read({ details: [] })).toThrow(/"details" must be a list/);
  expect(read({ details: ["roof"] })).toThrow(/joint-across/);
  expect(read({ system: "brick" })).toThrow(/composite or phenolic/);
  expect(read({ color: "red" })).toThrow(/#rrggbb/);
  expect(read({ columns: 1.5 })).toThrow(/whole number/);
  // In the usual order, each once.
  expect(read({ details: ["sill", "base", "sill"] })().details).toEqual(["base", "sill"]);
  expect(read({ returns: [25] }, "phenolic")().returns).toEqual([]);
});

for (const [name, system, change] of VARIANTS)
  test(`${name}: panels meet with the joint between them, arrows land on the picture, words are free`, () => {
    const p = readDetails(change, detailDefaults(system, "architectural"));
    // The change to boards is drawn with the composite panels.
    expect(p.details.length).toBe(DETAIL_KINDS.length - (system === "phenolic" ? 1 : 0));
    for (const kind of p.details) {
      const d = drawDetail(p, kind, "architectural");
      expect(d.pieces.every((q) => q.pts.every((v) => Number.isFinite(v.x) && Number.isFinite(v.y)))).toBe(true);
      const says = d.notes.map((n) => JSON.stringify(n)).join(" ");
      expect(says).toContain(system === "composite" ? "COMPOSITE PANEL" : "PHENOLIC BOARD");
      for (const n of d.notes) {
        const { x, y } = n.tip;
        expect([kind, n.text, x >= d.box.x0 - 1 && x <= d.box.x1 + 1 && y >= d.box.y0 - 1 && y <= d.box.y1 + 1]).toEqual([kind, n.text, true]);
      }
      // Whatever carries load is for the engineer; the maker's and other trades' work is not.
      for (const n of d.notes) {
        const load = /SCREW|CLIP|GIRT|RAIL|BRACKET|RIVET|FRAMING|BLOCKING|CLEAT/.test(n.text) && !/MEMBRANE|OPEN JOINT/.test(n.text);
        expect([n.text, !!n.engineer]).toEqual([n.text, load]);
      }
    }
    for (const kind of ["joint-across", "joint-up"] as const) {
      const d = drawDetail(p, kind, "architectural");
      const along = kind === "joint-up" ? "x" : "y";
      const spans = d.pieces.filter((q) => q.look === "panel").map((q) => q.pts.map((v) => v[along])).map((v) => [Math.min(...v), Math.max(...v)]).sort((a, b) => a[0] - b[0]);
      const [one, two] = [spans[0], spans.at(-1)!];
      expect(two[0] - one[1]).toBeCloseTo(p.joint, 6);
    }
    const { s, run } = open();
    run("draw.details", { ...change, system, group: "d", at: [0, 0] });
    const boxes = texts(s.doc, "d").map((e) => ({ e, box: entityBBox({ ...e, callout: undefined } as Entity, s.index.ctx)! }));
    const outer = entityBBox(frame(s.doc, "d"), s.index.ctx)!;
    boxes.forEach(({ e, box }, i) => {
      expect([e.text, box.minX >= outer.minX && box.maxX <= outer.maxX && box.minY >= outer.minY && box.maxY <= outer.maxY]).toEqual([e.text, true]);
      for (const o of boxes.slice(i + 1)) expect([e.text, o.e.text, over(box, o.box, 1)]).toEqual([e.text, o.e.text, false]);
    });
    expect(run("check").problems.filter((q: any) => q.type === "duplicate" || q.type === "text-overlap" || q.type === "hidden")).toEqual([]);
  });

test("a rail's bracket is screwed into a stud, not beside it", () => {
  for (const framing of ["steel", "wood"] as const)
    for (const kind of ["joint-up", "jamb"] as const) {
      const p = readDetails({ framing }, detailDefaults("phenolic", "mm"));
      const { frame } = detailPlanes(p);
      const { pieces } = drawDetail(p, kind, "mm");
      const range = (q: (typeof pieces)[number]) => [Math.min(...q.pts.map((v) => v.x)), Math.max(...q.pts.map((v) => v.x))];
      const stud = pieces.find((q) => q.look === (framing === "wood" ? "wood" : "metal") && Math.min(...q.pts.map((v) => v.y)) >= frame - 1e-6)!;
      const screw = pieces.filter((q) => q.look === "fastener" && Math.max(...q.pts.map((v) => v.y)) > frame);
      expect(screw.length).toBeGreaterThan(0);
      for (const q of screw) {
        // At least 8 mm from the edge of the stud.
        expect(range(q)[0]).toBeGreaterThan(range(stud)[0] + 8);
        expect(range(q)[1]).toBeLessThan(range(stud)[1] - 8);
      }
    }
});

test("the notes say who decides, and stars stand on what the engineer decides", () => {
  for (const system of ["composite", "phenolic"] as const) {
    const n = detailNotes(detailDefaults(system, "mm"));
    expect(n.some((t) => t.startsWith("* THE PROJECT ENGINEER DECIDES"))).toBe(true);
    expect(n.at(-1)).toMatch(/^NOT FOR CONSTRUCTION UNTIL/);
  }
  const { s, run } = open();
  run("draw.details", { group: "d" });
  const blue = texts(s.doc, "d").filter((e) => e.style?.color === "#0a4fb0" && e.callout);
  expect(blue.length).toBeGreaterThan(10);
  expect(texts(s.doc, "d").filter((e) => e.callout).every((e) => e.text.trimEnd().endsWith("*") === (e.style?.color === "#0a4fb0"))).toBe(true);
});

test("sizes on the picture are the real ones, though it is drawn enlarged", () => {
  const { s, run } = open();
  run("draw.details", { group: "d", joint: '3/4"', insulation: '3"', details: ["joint-across", "joint-up"], scale: 2 });
  const dims = setOf(s.doc, "d").filter((e): e is DimensionEntity => e.kind === "dimension");
  expect(dims.map((d) => d.textOverride).sort()).toEqual(['1"', '3"', '3/4"']);
  const k = s.doc.layers[0].scale;
  for (const d of dims) {
    const real = { '1"': 1, '3"': 3, '3/4"': 0.75 }[d.textOverride!]! * IN;
    expect(Math.hypot(d.points[1].x - d.points[0].x, d.points[1].y - d.points[0].y)).toBeCloseTo((real / 2) * k, 6);
  }
  expect(texts(s.doc, "d").some((e) => e.text === `SCALE: 6" = 1'-0"`)).toBe(true);
});

test("details of a layout take what it has, letter it, and follow it", () => {
  const { s, run } = open();
  run("draw.panels", { ...WALL, name: "North", color: "#a9bcb4" });
  const r = run("draw.details", { layout: "p", group: "d" });
  expect(r.details.map((d: any) => d.letter).join("")).toBe("ABCDEFGH");
  expect(r.sheet).toContain("sheet of its own");
  expect(frame(s.doc, "d").panelDetails).toMatchObject({ system: "composite", joint: 15.875, returns: [25.4], name: "North", color: "#a9bcb4", layout: "p" });
  const letters = () => texts(s.doc, "p").map((e) => e.text).filter((t) => /^[A-H]$/.test(t)).sort().join("");
  expect(letters()).toBe("ABCDEFGH");
  expect(texts(s.doc, "p").some((e) => /SEE THE PANEL DETAILS/.test(e.text))).toBe(true);
  // One set for a layout.
  expect(() => run("draw.details", { layout: "p" })).toThrow(/has details already/);
  const before = s.doc;
  run("panels.edit", { id: "p", joint: '1/2"' });
  expect(frame(s.doc, "d").panelDetails!.joint).toBeCloseTo(12.7, 9);
  expect(texts(s.doc, "d").some((e) => e.text.includes('1/2" JOINT'))).toBe(true);
  // Another kind of panel is another kind of detail, in the same step.
  run("panels.edit", { id: "p", system: "phenolic" });
  expect(run("details.info", { id: "d" }).settings).toMatchObject({ system: "phenolic", panel: 10, joint: 8, returns: [], insulation: 2 * IN });
  s.undo();
  s.undo();
  expect(s.doc.entities).toEqual(before.entities);
  expect(s.doc.layouts).toEqual(before.layouts);
  // What the layout decides is not changed here.
  expect(() => run("details.edit", { id: "d", joint: 10 })).toThrow(/panels\.edit/);
  expect(run("details.edit", { id: "d", insulation: '3"' }).details.length).toBe(8);
  // Without the layout they stand by themselves.
  run("delete", { ids: setOf(s.doc, "p").map((e) => e.id) });
  run("details.edit", { id: "d", joint: 10 });
  expect(frame(s.doc, "d").panelDetails!.joint).toBe(10);
});

test("only what the wall has: no window, one row, a door", () => {
  const kinds = (o: object) => {
    const { run } = open();
    run("draw.panels", { ...WALL, ...o });
    return run("draw.details", { layout: "p" }).details.map((d: any) => d.kind);
  };
  expect(kinds({ openings: [] })).toEqual(["joint-across", "joint-up", "base", "top", "corner"]);
  expect(kinds({ openings: [], height: "7'" })).toEqual(["joint-up", "base", "top", "corner"]);
  expect(kinds({ openings: [{ x: "5'", y: 0, width: "4'", height: "7'" }] })).not.toContain("sill");
  const { run } = open();
  run("draw.panels", { ...WALL, system: "plain" });
  expect(() => run("draw.details", { layout: "p" })).toThrow(/composite and phenolic/);
});

test("alone in a new drawing they land on the sheet; beside other things on a sheet that shows all of them", () => {
  const { s, run } = open();
  const r = run("draw.details", { group: "d" });
  expect(r.sheet).toBeTruthy();
  const inside = (doc: CadDocument, g: string) => {
    const box = entityBBox(frame(doc, g), s.index.ctx)!;
    const l = doc.layouts!.at(-1)!;
    const vp = l.viewports[0];
    // The window lies on the paper, above the title block, and shows the whole set.
    expect(vp.x).toBeGreaterThanOrEqual(0);
    expect(vp.x + vp.w).toBeLessThanOrEqual(l.paper!.w);
    expect(vp.y).toBeGreaterThanOrEqual(30);
    expect(vp.y + vp.h).toBeLessThanOrEqual(l.paper!.h);
    expect(vp.cx - (vp.w / 2) * vp.scale).toBeLessThanOrEqual(box.minX);
    expect(vp.cx + (vp.w / 2) * vp.scale).toBeGreaterThanOrEqual(box.maxX);
    expect(vp.cy - (vp.h / 2) * vp.scale).toBeLessThanOrEqual(box.minY);
    expect(vp.cy + (vp.h / 2) * vp.scale).toBeGreaterThanOrEqual(box.maxY);
    return l;
  };
  const b = open();
  b.run("draw.panels", WALL);
  b.run("draw.details", { layout: "p", group: "d" });
  const l = inside(b.s.doc, "d");
  expect(l.name).toBe("Panel Details");
  expect(layoutTitle(b.s.doc, l)!.texts.some((t) => t.str === "As noted")).toBe(true);
  // The sheet follows when the set gets larger or smaller.
  b.run("details.edit", { id: "d", details: ["base", "top"], columns: 1 });
  inside(b.s.doc, "d");
  b.run("panels.edit", { id: "p", joint: '1"' });
  inside(b.s.doc, "d");
  const d = entityBBox(frame(b.s.doc, "d"), b.s.index.ctx)!;
  for (const e of setOf(b.s.doc, "p")) expect(over(entityBBox(e, b.s.index.ctx)!, d)).toBe(false);
});

test("moved and turned they can still be changed; changed by hand they are left alone", () => {
  const { s, run } = open();
  run("draw.details", { group: "d", at: [0, 0], details: ["base"] });
  const ids = () => setOf(s.doc, "d").map((e) => e.id);
  run("move", { ids: ids(), by: [1000, 500] });
  run("rotate", { ids: ids(), deg: 30, about: [0, 0] });
  const first = frame(s.doc, "d").points[0];
  run("details.edit", { id: "d", sheathing: '1/2"' });
  expect(frame(s.doc, "d").points[1].y).toBeGreaterThan(frame(s.doc, "d").points[0].y);
  expect(Math.hypot(first.x, first.y)).toBeGreaterThan(100);
  const part = setOf(s.doc, "d").find((e) => e.kind === "polyline" && !e.panelDetails)!;
  run("move", { ids: [part.id], by: [50, 0] });
  expect(() => run("details.edit", { id: "d", sheathing: 16 })).toThrow(/by hand/);
});

test("saved, opened and through DXF the settings stay", () => {
  const { s, run } = open();
  run("draw.panels", WALL);
  run("draw.details", { layout: "p", group: "d" });
  const spec = frame(s.doc, "d").panelDetails!;
  const back = (parseDocument(serializeDocument(s.doc)) as { doc: CadDocument }).doc;
  expect(frame(back, "d").panelDetails).toEqual(spec);
  const dxf = importDxf(exportDxf(s.doc, s.index.ctx!)).doc;
  const kept = dxf.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panelDetails)!;
  expect(kept.panelDetails).toMatchObject({ system: "composite", details: spec.details, joint: spec.joint });
  expect(detailsOf(dxf, kept)).toMatchObject({ spec: { system: "composite" } });
  // A broken recipe leaves plain shapes.
  const raw = JSON.parse(serializeDocument(s.doc));
  raw.document.entities.find((e: any) => e.panelDetails).panelDetails.joint = "wide";
  const plain = (parseDocument(JSON.stringify(raw)) as { doc: CadDocument }).doc;
  expect(plain.entities.length).toBe(s.doc.entities.length);
  expect(plain.entities.some((e) => e.kind === "polyline" && e.panelDetails)).toBe(false);
});
