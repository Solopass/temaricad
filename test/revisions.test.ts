// Revision clouds and triangles: they go with the list in the title block, and only the newest revision keeps its clouds.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session, newDocument } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { cloudAlong } from "../src/kernel/revisionCloud";
import { entityBBox } from "../src/kernel/prims";
import type { Entity } from "../src/kernel/types";
import { marksOf } from "../src/state/revisionMarks";
import { layoutTitle, titleBlockLocal } from "../src/state/titleBlock";

function start() {
  const s = new Session(newDocument());
  const run = (c: string, a: object = {}) => {
    const r = execute(s, c, a as Record<string, unknown>);
    if (!r.ok) throw new Error(`${c}: ${r.error?.message}`);
    return r.data as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return { s, run };
}
/** Two sheets at different scales, each showing its own square. */
function set() {
  const t = start();
  t.run("doc.sheet", { paper: "archD", landscape: true });
  t.run("doc.titleBlock", { form: "strip", title: "Job", sheetNo: "A-1", revisions: [{ no: "0", date: "2026-01-01", text: "Issued" }] });
  t.run("draw.rect", { from: [0, 0], to: [10000, 5000], id: "wall" });
  t.run("draw.rect", { from: [100000, 0], to: [100100, 100], id: "detail" });
  t.run("layout.add", { name: "Wall", show: ["wall"], scale: 48 });
  t.run("layout.add", { name: "Detail", show: ["detail"], scale: 1 });
  return t;
}
const layerOf = (s: Session, e: Entity) => s.doc.layers.find((l) => l.id === e.layerId)!;
const words = (s: Session, i: number) => layoutTitle(s.doc, s.doc.layouts![i])!.texts.map((t) => t.str);
const side = (e: Entity) => (e.kind === "polygon" ? Math.hypot(e.points[1].x - e.points[0].x, e.points[1].y - e.points[0].y) : 0);

test("arcs are equal and bulge outwards, whichever way the outline was drawn", () => {
  const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  for (const ring of [square, [...square].reverse()]) {
    const c = cloudAlong(ring, 10)!;
    expect(c.points).toHaveLength(40);
    const b = entityBBox({ id: "c", layerId: "l", kind: "polyline", ...c })!;
    expect([b.minX, b.minY, b.maxX, b.maxY].map((v) => Math.round(v * 10) / 10)).toEqual([-2.5, -2.5, 102.5, 102.5]);
  }
  expect(cloudAlong([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }], 10)).toBeNull();
});

test("a mark is sized for the sheet that shows it, on its own layer, in one undo step", () => {
  const { s, run } = set();
  run("revisions.add", { text: "Wall longer" });
  const depth = s.state.undoStack.length;
  expect(run("draw.revision", { around: ["wall"] })).toMatchObject({ no: "1", sheets: ["A-1"] });
  expect(s.state.undoStack).toHaveLength(depth + 1);
  expect(run("draw.revision", { around: ["detail"] })).toMatchObject({ sheets: ["A-2"] });
  const [wall, detail] = marksOf(s.doc);
  expect(side(wall.members[1])).toBeCloseTo(480);
  expect(side(detail.members[1])).toBeCloseTo(10);
  // Both numbers are as large as their triangles ask, though they share a layer.
  const height = (m: typeof wall) => { const t = m.members[2]; return t.kind === "text" ? t.height * layerOf(s, t).scale : 0; };
  expect(height(wall) / height(detail)).toBeCloseTo(48);
  expect(layerOf(s, wall.cloud!).name).toBe("Revisions");
  expect(s.doc.layers.find((l) => l.id === s.doc.activeLayerId)!.name).toBe("Layer 1");
  s.undo();
  s.undo();
  expect(marksOf(s.doc)).toEqual([]);
});

test("the next revision puts the clouds away and leaves the triangles; they can be shown again", () => {
  const { s, run } = set();
  run("revisions.add", { text: "First" });
  run("draw.revision", { around: ["wall"] });
  const size = () => { const t = marksOf(s.doc)[0].members[2]; return t.kind === "text" ? t.height * layerOf(s, t).scale : 0; };
  const before = size();
  run("revisions.add", { text: "Second" });
  const [cloud, triangle, no] = marksOf(s.doc)[0].members;
  expect([cloud, triangle, no].map((e) => layerOf(s, e).visible)).toEqual([false, true, true]);
  expect(run("revisions.edit", { no: "1", show: "none" })).toMatchObject({ show: "none", marks: 1 });
  expect(run("revisions.edit", { no: "1", show: "cloud" })).toMatchObject({ show: "cloud" });
  expect(size()).toBeCloseTo(before);
  // A list typed by hand has the same effect at the first cloud of the new revision.
  run("draw.revision", { around: ["detail"] });
  expect(run("revisions.list").revisions.map((r: { show?: string }) => r.show)).toEqual([undefined, "triangle", "cloud"]);
});

test("a sheet lists the revisions that changed it, and those of the whole set", () => {
  const { s, run } = set();
  run("revisions.add", { text: "Wall longer" });
  run("draw.revision", { around: ["wall"] });
  run("revisions.add", { text: "Detail changed" });
  run("draw.revision", { around: ["detail"] });
  expect(words(s, 0)).toEqual(expect.arrayContaining(["Issued", "Wall longer"]));
  expect(words(s, 0)).not.toContain("Detail changed");
  expect(words(s, 1)).toEqual(expect.arrayContaining(["Issued", "Detail changed"]));
  expect(words(s, 1)).not.toContain("Wall longer");
  // The small block says the newest one of its sheet.
  run("doc.titleBlock", { form: "corner" });
  expect(words(s, 0)).toContain("REV 1");
  expect(words(s, 1)).toContain("REV 2");
  expect(titleBlockLocal(newDocument()).texts.some((t) => t.str.startsWith("REV"))).toBe(false);
});

test("a new number goes to the marks too, and removing a revision takes them away", () => {
  const { s, run } = set();
  run("revisions.add", { text: "Wall longer", no: "A" });
  run("draw.revision", { around: ["wall"] });
  run("revisions.edit", { no: "A", to: "ADD-12" });
  const mark = marksOf(s.doc)[0];
  expect(mark.no).toBe("ADD-12");
  expect(mark.members[2]).toMatchObject({ text: "ADD-12" });
  expect(() => run("revisions.edit", { no: "ADD-12", to: "0" })).toThrow("already");
  expect(run("revisions.remove", { no: "ADD-12" })).toEqual({ removed: "ADD-12", marks: 1 });
  expect(run("revisions.list").revisions).toHaveLength(1);
  expect(marksOf(s.doc)).toEqual([]);
});

test("numbers count on, and letters that look like others are left out", () => {
  const { run } = start();
  const next = (no: string) => {
    run("doc.titleBlock", { revisions: [{ no, date: "", text: "x" }] });
    return run("revisions.add", { text: "y" }).no;
  };
  expect(["9", "R09", "A", "H", "Y"].map(next)).toEqual(["10", "R10", "B", "J", "AA"]);
});

test("the triangle keeps clear of words", () => {
  const { s, run } = start();
  run("revisions.add", { text: "x" });
  run("draw.rect", { from: [2000, 2000], to: [4000, 4000], id: "r" });
  const place = () => { const b = entityBBox(marksOf(s.doc).at(-1)!.members[1])!; return { x: (b.minX + b.maxX) / 2, y: b.minY }; };
  run("draw.revision", { around: ["r"] });
  const first = place();
  s.undo();
  run("draw.text", { text: "NOTE", at: first });
  run("draw.revision", { around: ["r"] });
  expect(Math.hypot(place().x - first.x, place().y - first.y)).toBeGreaterThan(400);
});

test("a cloud never bounds a room, and check knows marks without a line in the list", () => {
  const { s, run } = start();
  run("draw.rect", { from: [0, 0], to: [5000, 4000] });
  run("revisions.add", { text: "x" });
  run("room.tag", { at: [2500, 2000], name: "ROOM" });
  const area = () => s.doc.entities.flatMap((e) => (e.kind === "text" && e.room ? [e.room.area] : []))[0];
  const before = area();
  run("draw.revision", { box: [[1500, 1000], [3500, 3000]] });
  expect(area()).toBe(before);
  const kinds = () => run("check").problems.map((p: { type: string }) => p.type);
  expect(kinds()).not.toContain("revision");
  run("doc.titleBlock", { revisions: [] });
  expect(kinds()).toContain("revision");
});

test("marks survive a save and a DXF", () => {
  const { s, run } = set();
  run("revisions.add", { text: "Wall longer" });
  run("draw.revision", { around: ["wall"] });
  run("revisions.add", { text: "Detail" });
  const same = (d: Session["doc"]) => marksOf(d).map((m) => [m.no, !!m.cloud, m.members.map((e) => d.layers.find((l) => l.id === e.layerId)!.visible)]);
  expect(same(parseDocument(serializeDocument(s.doc)).doc)).toEqual(same(s.doc));
  const back = importDxf(exportDxf(s.doc, s.index.ctx ?? {})).doc;
  expect(same(back)).toEqual(same(s.doc));
  expect(marksOf(back)[0].cloud!.bulges!.every((b) => Math.abs(b - 0.5) < 1e-6)).toBe(true);
});

test("what can't be marked says why", () => {
  const { run } = start();
  expect(() => run("draw.revision", { box: [[0, 0], [100, 100]] })).toThrow("revisions.add");
  run("revisions.add", { text: "x" });
  expect(() => run("draw.revision", {})).toThrow("Give one");
  expect(() => run("draw.revision", { box: [[0, 0], [100, 0]] })).toThrow("no inside");
  expect(() => run("draw.revision", { around: ["nothing"] })).toThrow("nothing");
  expect(() => run("draw.revision", { at: [0, 0], no: "7" })).toThrow("7");
  run("draw.revision", { at: [0, 0] });
  run("layer.set", { layer: "Revisions", locked: true });
  expect(() => run("draw.revision", { at: [0, 0] })).toThrow("locked");
});

test("revisions.edit with only no returns the current row without changing undo", () => {
  const { s, run } = set();
  run("revisions.add", { text: "Wall moved", no: "A" });
  run("draw.revision", { around: ["wall"] });
  const depth = s.state.undoStack.length;
  const info = run("revisions.edit", { no: "A" });
  expect(info).toMatchObject({ no: "A", text: "Wall moved", show: "cloud", marks: 1 });
  expect(s.state.undoStack).toHaveLength(depth);
});
