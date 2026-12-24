// Cutting files: a shop cuts from these without looking at the drawing, so sizes, layers and sides are checked in the
// files themselves.
import { expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { cutPart, cuttingFiles } from "../src/io/cutFiles";
import { pairs } from "../src/io/dxfCodec";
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
