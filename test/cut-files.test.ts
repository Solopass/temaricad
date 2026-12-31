// Cutting files: a shop cuts from these without looking at the drawing, so sizes, layers and sides are checked in the
// files themselves.
import { expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { entityBBox } from "../src/kernel/prims";
import { addPatch } from "../src/state/ops";
import { cutPart, cuttingFiles } from "../src/io/cutFiles";
import { pairs } from "../src/io/dxfCodec";
import { fixings } from "../src/kernel/fixings";
import { flatPattern } from "../src/kernel/flatPattern";
import { layoutPanels, readPanels } from "../src/kernel/panels";
import { newDocument } from "../src/state/useDocumentStore";

const folded = (o: object = {}) => readPanels({ width: 1000, height: 2000, panelWidth: 1000, panelHeight: 2000, joint: 0, returns: [22], fold: 2, ...o });
const make = (p: ReturnType<typeof folded>, o = {}, units: "mm" | "architectural" = "mm") => {
  const set = cuttingFiles(p, layoutPanels(p, units), units, o);
  const zip = unzipSync(set.zip);
  return { ...set, names: Object.keys(zip), text: (n: string) => strFromU8(zip[n]) };
};
/** The shapes of a file by layer, with their points. */
function shapes(dxf: string) {
  const all: { type: string; layer: string; closed: boolean; pts: { x: number; y: number; bulge?: number }[]; r?: number }[] = [];
  let on = false;
  for (const [c, v] of pairs(dxf).map((q) => (Array.isArray(q) ? q : Object.values(q)) as [number, string])) {
    if (c === 2 && v === "ENTITIES") on = true;
    if (c === 0 && v === "ENDSEC") on = false;
    if (!on) continue;
    if (c === 0) all.push({ type: v, layer: "", closed: false, pts: [] });
    const e = all.at(-1);
    if (!e) continue;
    if (c === 8) e.layer = v;
    if (c === 70) e.closed = v.trim() === "1";
    if (c === 10 || c === 11) e.pts.push({ x: +v, y: 0 });
    if (c === 20 || c === 21) e.pts.at(-1)!.y = +v;
    if (c === 42) e.pts.at(-1)!.bulge = +v;
    if (c === 40) e.r = +v;
  }
  return all;
}
const area = (r: { x: number; y: number }[]) => r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length].y - r[(i + 1) % r.length].x * p.y, 0) / 2;

test("a folded panel with a window: closed cuts, grooves, slits and holes on their own layers, from the back", () => {
  const p = folded({ openings: [{ x: 200, y: 500, width: 400, height: 600 }] });
  const r = make(p);
  expect(r.names).toEqual(["1_back.dxf", "Cutting list.xlsx", "READ ME FIRST.txt"]);
  const dxf = r.text("1_back.dxf");
  expect(dxf).toContain("$INSUNITS\r\n70\r\n4\r\n");
  const all = shapes(dxf);
  const on = (l: string) => all.filter((e) => e.layer === l);
  expect(new Set(all.map((e) => e.layer))).toEqual(new Set(["CUT", "SLIT", "VGROOVE", "DRILL"]));
  expect(all.some((e) => /TEXT|DIMENSION|INSERT|HATCH/.test(e.type))).toBe(false);
  expect(on("CUT").every((e) => e.type === "LWPOLYLINE" && e.closed)).toBe(true);
  expect([on("CUT").length, on("SLIT").length, on("VGROOVE").length, on("DRILL").length]).toEqual([2, 4, 8, 4]);
  const [window, outside] = on("CUT");
  // 1000 x 2000 with 20 more on every side, from 0,0.
  expect([Math.min(...outside.pts.map((q) => q.x)), Math.max(...outside.pts.map((q) => q.x)), Math.min(...outside.pts.map((q) => q.y)), Math.max(...outside.pts.map((q) => q.y))]).toEqual([0, 1040, 0, 2040]);
  // The window is 200 from the left of the face, so 400 from its right: seen from the back that is on the left.
  expect(Math.min(...window.pts.map((q) => q.x))).toBeCloseTo(400 + 20 + 20, 6);
  const f = flatPattern(p, layoutPanels(p, "mm").panels[0]);
  expect(Math.abs(area(outside.pts)) - Math.abs(area(window.pts))).toBeCloseTo(f.area, 3);
  expect(on("DRILL").every((e) => e.r === 3)).toBe(true);
  const read = r.text("READ ME FIRST.txt");
  for (const words of ["DO NOT CUT YET", "BACK of the panel", "already mirrored", "millimeter", "VGROOVE"]) expect(read).toContain(words);
  expect(make({ ...p, verified: true }).text("READ ME FIRST.txt")).not.toContain("DO NOT CUT YET");
  const face = shapes(make(p, { side: "face" }).text("1_face.dxf")).filter((e) => e.layer === "CUT")[0];
  expect(Math.min(...face.pts.map((q) => q.x))).toBeCloseTo(200 + 20 + 20, 6);
});

test("inches: the same panel, 25.4 times smaller, and the file says so", () => {
  const dxf = make(folded(), {}, "architectural").text("1_back.dxf");
  expect(dxf).toContain("$INSUNITS\r\n70\r\n1\r\n");
  expect(Math.max(...shapes(dxf).flatMap((e) => e.pts.map((q) => q.x)))).toBeCloseTo(1040 / 25.4, 5);
});

test("a flat panel cut around a window has round inside corners", () => {
  const p = readPanels({ width: 1000, height: 2000, panelWidth: 1000, panelHeight: 2000, joint: 0, gap: 0, around: "notch", openings: [{ x: 600, y: 0, width: 400, height: 500 }] });
  const pic = layoutPanels(p, "mm");
  const part = cutPart(p, pic.panels[0], { unit: "mm", side: "face" });
  const arcs = part.cut[0].filter((v) => v.bulge);
  // A quarter of a circle that turns clockwise, 5 mm from the corner at 600, 500.
  expect(arcs).toHaveLength(1);
  expect(arcs[0].bulge).toBeCloseTo(-Math.tan(Math.PI / 8), 9);
  const i = part.cut[0].indexOf(arcs[0]);
  const ends = [arcs[0], part.cut[0][(i + 1) % part.cut[0].length]].map((v) => Math.hypot(v.x - 600, v.y - 500));
  for (const d of ends) expect(d).toBeCloseTo(5, 9);
  expect(part.grooves).toHaveLength(0);
  expect(make(p).names[0]).toBe("1_face.dxf");
  // Turned over, the arc still bites the same way.
  const back = cutPart(p, pic.panels[0], { unit: "mm", side: "back" }).cut[0];
  expect(back.find((v) => v.bulge)!.bulge).toBeCloseTo(-Math.tan(Math.PI / 8), 9);
  expect(area(back)).toBeCloseTo(area(part.cut[0]), 6);
});

test("one file for every number; panels that share one are counted", () => {
  const wall = { width: 4000, height: 2000, prefix: "A/" };
  const each = make(folded({ ...wall, numbers: "each" }));
  expect(each.files.map((f) => f.name)).toEqual(["A-1_back.dxf", "A-2_back.dxf", "A-3_back.dxf", "A-4_back.dxf"]);
  const same = make(folded({ ...wall, numbers: "same" }));
  expect(same.files.map((f) => [f.panel, f.count])).toEqual([["A/1", 4]]);
});

test("panels whose folded edges run into each other get no file, and it is said", () => {
  const s = new Session(newDocument());
  const run = (name: string, args: Record<string, unknown>) => execute(s, name, args) as { ok: boolean; data?: Record<string, unknown>; error?: { message: string } };
  expect(run("draw.panels", { group: "p", width: 2000, height: 2000, panelWidth: 1000, panelHeight: 2000, joint: 0, around: "notch", across: "left", up: "bottom", openings: [{ x: 300, y: 500, width: 30, height: 600 }] }).ok).toBe(true);
  const r = run("panels.cut", { id: "p", units: "mm" });
  expect(r.ok).toBe(true);
  expect((r.data!.files as unknown[]).length).toBe(1);
  expect(String((r.data!.warnings as string[])[0])).toStartWith("Left out");
  expect(r.data!.base64).toBeString();
  expect(run("panels.cut", { id: "p", hole: 0 }).ok).toBe(false);
});

const board = (o: object = {}) => readPanels({ width: 1000, height: 3000, panelWidth: 1000, panelHeight: 3000, joint: 0, system: "phenolic", ...o });

test("a board gets the rivet holes of the fastening layout: one fixed, the others wider", () => {
  const p = board({ height: 2000, panelHeight: 2000 });
  const r = make(p, { fixing: { spacing: 600 } });
  const on = (l: string) => shapes(r.text("1_face.dxf")).filter((e) => e.layer === l);
  // 38 from the edges, no more than 600 apart: 3 lines across, 5 up.
  const [fixed, slide] = [on("RIVET_FIXED"), on("RIVET_SLIDE")];
  expect([fixed.length, slide.length, r.rivets]).toEqual([1, 14, 15]);
  expect([fixed[0].r, slide[0].r]).toEqual([3, 4]);
  expect(slide.some((e) => e.pts[0].x === 38 && e.pts[0].y === 38)).toBe(true);
  expect(slide.some((e) => e.pts[0].x === 962 && e.pts[0].y === 1962)).toBe(true);
  expect(r.text("READ ME FIRST.txt")).toContain("Do not drill until the project engineer has approved it");
  // Longer than 9 feet.
  expect(shapes(make(board(), { fixing: { spacing: 600 } }).text("1_face.dxf")).find((e) => e.layer === "RIVET_SLIDE")!.r).toBe(4.75);
  const inch = shapes(make(p, { fixing: { spacing: 600 } }, "architectural").text("1_face.dxf"));
  expect(["RIVET_FIXED", "RIVET_SLIDE"].map((l) => inch.find((e) => e.layer === l)!.r)).toEqual([0.125, 0.15625]);
});

test("without a fastening layout the instructions say that the holes are missing", () => {
  for (const [fixing, why] of [[null, "has no fastening layout"], ["changed", "changed by hand"]]) {
    const r = make(board(), { fixing });
    expect(r.rivets).toBe(0);
    expect(r.text("READ ME FIRST.txt")).toContain("NO RIVET HOLES");
    expect(r.text("READ ME FIRST.txt")).toContain(why!);
  }
  expect(make(folded(), { fixing: { spacing: 600 } }).text("READ ME FIRST.txt")).toContain("Holes for clips, corner angles and other fasteners are not in the files");
});

test("holes keep clear of the cuts, on walls and on soffits, from either side", () => {
  const inRing = (r: { x: number; y: number }[], q: { x: number; y: number }) => r.reduce((on, a, i) => { const b = r[(i + 1) % r.length]; return a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x ? !on : on; }, false);
  const far = (r: { x: number; y: number }[], q: { x: number; y: number }) => Math.min(...r.map((a, i) => { const b = r[(i + 1) % r.length]; const [x, y] = [b.x - a.x, b.y - a.y]; const t = Math.max(0, Math.min(1, ((q.x - a.x) * x + (q.y - a.y) * y) / (x * x + y * y))); return Math.hypot(a.x + t * x - q.x, a.y + t * y - q.y); }));
  for (const face of ["wall", "soffit"])
    for (const side of ["face", "back"])
      for (const shape of [{ around: "notch" }, { around: "joints" }, { around: "notch", outline: [[0, 0], [5000, 0], [5000, 2000], [0, 4000]].map(([x, y]) => ({ x, y })) }]) {
        const p = board({ width: 5000, height: 4000, panelWidth: 1500, panelHeight: 1300, joint: 8, edge: 8, face, numbers: "each", openings: [{ x: 700, y: 900, width: 900, height: 1100 }], ...shape });
        const r = make(p, { side, fixing: { spacing: 450 } });
        let holes = 0;
        for (const f of r.files) {
          const all = shapes(r.text(f.name));
          const cuts = all.filter((e) => e.layer === "CUT").map((e) => e.pts);
          for (const h of all.filter((e) => e.type === "CIRCLE")) {
            holes++;
            const [q] = h.pts;
            expect(cuts.reduce((on, c) => (inRing(c, q) ? !on : on), false)).toBe(true);
            // The middle of the narrowest strips is all there is; everywhere else 38 mm.
            if (Math.min(f.width, f.height) > 100) expect(Math.min(...cuts.map((c) => far(c, q)))).toBeGreaterThan(30);
          }
        }
        expect(holes).toBe(fixings(p, { spacing: 450 }, "mm").holds);
      }
});

test("panels that share a number have the same holes", () => {
  const p = board({ width: 9000, height: 6000, panelWidth: 1500, panelHeight: 1300, joint: 8, around: "joints", numbers: "same", openings: [{ x: 700, y: 900, width: 900, height: 1100 }, { x: 4000, y: 0, width: 1000, height: 2200 }] });
  const seen = new Map<string, string>();
  for (const { panel, holds } of fixings(p, { spacing: 450 }, "mm").panels) {
    const now = holds.map((h) => `${(h.at.x - panel.x).toFixed(1)},${(h.at.y - panel.y).toFixed(1)},${!!h.fixed}`).join(" ");
    expect(seen.get(panel.mark) ?? now).toBe(now);
    seen.set(panel.mark, now);
  }
  expect(seen.size).toBeGreaterThan(2);
});

test("panels.cut finds the fastening layout of the drawing by itself", () => {
  const s = new Session(newDocument());
  const run = (name: string, args: Record<string, unknown>) => execute(s, name, args) as { ok: boolean; data?: Record<string, unknown> };
  run("draw.panels", { group: "p", width: 3000, height: 2000, panelWidth: 1000, panelHeight: 2000, system: "phenolic" });
  const without = run("panels.cut", { id: "p" }).data!;
  expect(without.layers).toEqual(["CUT"]);
  expect(without.rivetHoles).toBeUndefined();
  expect(String((without.warnings as string[])[0])).toContain("NO RIVET HOLES");
  expect(run("draw.fixings", { layout: "p", spacing: 500 }).ok).toBe(true);
  const r = run("panels.cut", { id: "p" }).data!;
  expect(r.rivetHoles).toBeGreaterThan(10);
  expect((r.warnings as string[]).join()).not.toContain("NO RIVET HOLES");
  // Changed by hand: nothing is guessed.
  const [shape] = s.doc.entities.filter((e) => e.kind === "polyline" && e.panelView);
  expect(run("move", { ids: [s.doc.entities.filter((e) => e.groups?.at(-1) === shape.groups!.at(-1) && e !== shape && e.kind === "polyline")[0].id], by: [50, 0] }).ok).toBe(true);
  expect(String((run("panels.cut", { id: "p" }).data!.warnings as string[])[0])).toContain("changed by hand");
});

test("folded panels emit CLIP_HOLE circles in folded flanges when clipHole and fixing are provided", () => {
  const p = folded();
  const r = make(p, { fixing: { spacing: 600 }, clipHole: 5 });
  const clipShapes = shapes(r.text("1_back.dxf")).filter((e) => e.layer === "CLIP_HOLE");
  expect(r.clips).toBeGreaterThan(0);
  expect(clipShapes.length).toBe(r.clips!);
  expect(clipShapes.every((e) => e.r === 2.5)).toBe(true);
  expect(r.layers).toContain("CLIP_HOLE");
  expect(r.text("READ ME FIRST.txt")).toContain("clip holes");
});

test("copiedHoles are included on layout cutting file drill layers", () => {
  const p = folded();
  const copiedHoles = new Map([[0, [{ at: { x: 200, y: 300 }, fixed: true as const, r: 4 }, { at: { x: 800, y: 300 }, r: 5 }]]]);
  const r = make(p, { copiedHoles });
  const all = shapes(r.text("1_back.dxf"));
  expect(all.filter((e) => e.layer === "RIVET_FIXED")).toHaveLength(1);
  expect(all.filter((e) => e.layer === "RIVET_SLIDE")).toHaveLength(1);
  expect(r.rivets).toBe(2);
});

test("equal panels under one number: copied holes only go in when all of them have the same", () => {
  const p = readPanels({ width: 2000, height: 1000, panelWidth: 1000, panelHeight: 1000, joint: 0, returns: [22], fold: 2, numbers: "same" });
  const pic = layoutPanels(p, "mm");
  expect(pic.panels.map((q) => q.mark)).toEqual(["1", "1"]);
  const hole = (i: number, x: number) => ({ at: { x: pic.panels[i].x + x, y: 100 }, r: 4 });
  // Drilled alike: one file with the holes of one panel, not of both.
  const alike = make(p, { copiedHoles: new Map([[0, [hole(0, 200)]], [1, [hole(1, 200)]]]) });
  expect(alike.unlike).toEqual([]);
  expect(shapes(alike.text("1_back.dxf")).filter((e) => e.layer === "RIVET_SLIDE")).toHaveLength(1);
  for (const differ of [new Map([[0, [hole(0, 200)]], [1, [hole(1, 300)]]]), new Map([[0, [hole(0, 200)]]])]) {
    const r = make(p, { copiedHoles: differ });
    expect(r.unlike).toEqual(["1"]);
    expect(r.files).toEqual([]);
  }
});

test("panels.cut takes the holes that were copied onto a layout's panels, as the menu does", () => {
  const s = new Session();
  const run = (name: string, args: Record<string, unknown>) => execute(s, name, args);
  expect(run("draw.panels", { group: "p", width: 1000, height: 2000, panelWidth: 1000, panelHeight: 2000, joint: 0, returns: [22], fold: 2 }).ok).toBe(true);
  const carrier = s.doc.entities.find((e) => e.kind === "polyline" && e.panels)!;
  const at = entityBBox(carrier, s.index.ctx ?? {})!;
  s.commit(addPatch(s.doc, "hole", [{ id: "h1", kind: "circle", layerId: carrier.layerId, center: { x: at.minX + 200, y: at.minY + 300 }, r: 4, tags: ["panel hole"] }]));
  const r = run("panels.cut", { id: "p" });
  expect(r.ok).toBe(true);
  expect((r as { data: Record<string, unknown> }).data.rivetHoles).toBe(1);
});
