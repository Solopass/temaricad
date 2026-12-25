// Callouts and dimensions that hold on to a 3D view.
import { expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { calloutPath } from "../src/kernel/callout";
import { dimGeometry, dimStyleOf } from "../src/kernel/dimensions";
import { pointInRings } from "../src/kernel/regionOps";
import type { DimensionEntity, Entity, TextEntity } from "../src/kernel/types";
import { dist } from "../src/kernel/vec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { buildDisplayList } from "../src/io/plot";
import { exportDxf } from "../src/io/dxfCodec";
import { copyEntities } from "../src/state/arrange";
import { addPatch } from "../src/state/ops";
import { newDocument } from "../src/state/useDocumentStore";

const start = () => {
  const s = new Session({ ...newDocument(), units: "architectural" });
  const run = (command: string, args: Record<string, unknown>) => {
    const r = execute(s, command, args);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  run("layer.set", { layer: "Layer 1", scale: 12 });
  return { s, run };
};
const wall = () => {
  const t = start();
  t.run("draw.wall3d", { at: [0, 0], from: "aluminum-composite", group: "w", notes: true });
  return t;
};
const callouts = (s: Session) => s.doc.entities.filter((e): e is TextEntity => e.kind === "text" && !!e.callout);
const dims = (s: Session) => s.doc.entities.filter((e): e is DimensionEntity => e.kind === "dimension");
const callout = (s: Session, part: string) => callouts(s).find((e) => e.callout!.on?.part === part)!;
const dim = (s: Session, part: string) => dims(s).find((e) => e.solid?.from === part)!;
/** The part that shows at a point: the last filled area drawn there. */
const showsAt = (s: Session, p: { x: number; y: number }) => s.doc.entities.filter((e) => e.kind === "polyline" && e.closed && e.style?.fill && pointInRings(p, [e.points, ...(e.holes ?? [])])).at(-1)?.tags?.[0];
const label = (s: Session, e: DimensionEntity) => dimGeometry(e, 12, dimStyleOf(s.doc), s.doc.units).text!.str;

test("a wall drawn with notes has a callout for each layer and real sizes for the thick ones, in one step", () => {
  const { s, run } = wall();
  expect(callouts(s).map((e) => e.text).sort()).toEqual(['5/8" SHEATHING', '6" INSULATION', '6" METAL STUDS @ 16" O.C.', '6" Z-GIRTS @ 24" O.C.', "AIR BARRIER", "PANELS"]);
  for (const e of callouts(s)) expect(showsAt(s, e.callout!.points[0])).toBe(e.callout!.on!.part);
  expect(dims(s).map((e) => [e.solid!.from!, label(s, e)])).toEqual([["panels", '2 1/4"'], ["insulation", '6"'], ["metal studs", '6"']]);
  // The words stay clear of each other.
  const boxes = callouts(s).map((e) => s.index.spatial && e.position);
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) if (Math.abs(a.x - b.x) < 1) expect(Math.abs(a.y - b.y)).toBeGreaterThan(36);
  run("undo", {});
  expect(s.doc.entities).toEqual([]);
});

test("changing a layer takes words, arrows and sizes along; undo puts them back", () => {
  const { s, run } = wall();
  const old = dim(s, "metal studs");
  const before = [callout(s, "metal studs"), dim(s, "insulation"), old];
  run("wall3d.edit", { id: "w", change: [{ layer: "insulation", thickness: '4"', note: "{thickness} ROCKWOOL\nINSULATION" }] });
  expect(callout(s, "insulation").text).toBe('4" ROCKWOOL\nINSULATION');
  expect(label(s, dim(s, "insulation"))).toBe('4"');
  expect(label(s, dim(s, "metal studs"))).toBe('6"');
  expect(dist(dim(s, "metal studs").slant![0], old.slant![0])).toBeGreaterThan(5);
  for (const e of callouts(s)) expect(showsAt(s, e.callout!.points[0])).toBe(e.callout!.on!.part);
  run("undo", {});
  for (const e of before) expect(s.doc.entities.find((x) => x.id === e.id)).toEqual(e);
});

test("a renamed layer keeps its notes, words someone typed stay, and only missing notes are added", () => {
  const { s, run } = wall();
  const typed = callout(s, "panels");
  s.commit({ label: "Edit Text", ops: [{ op: "replace", before: typed, after: { ...typed, text: "ACM M1" } }] });
  run("wall3d.edit", { id: "w", change: [{ layer: "panels", name: "acm", thickness: '3"' }, { layer: "insulation", name: "rockwool" }] });
  expect(callout(s, "acm")).toMatchObject({ id: typed.id, text: "ACM M1" });
  expect(callout(s, "rockwool").text).toBe('6" ROCKWOOL');
  expect(label(s, dim(s, "acm"))).toBe('3"');
  expect(run("wall3d.notes", { id: "w" })).toMatchObject({ callouts: 0, dimensions: 0 });
  run("delete", { ids: [callout(s, "acm").id] });
  expect(run("wall3d.notes", { id: "w" })).toMatchObject({ callouts: 1, dimensions: 0 });
});

test("notes move with the view; a moved callout keeps pointing; a dragged arrow changes what it holds on to", () => {
  const { s, run } = wall();
  const [text, size] = [callout(s, "insulation"), dim(s, "insulation")];
  const shapes = s.doc.entities.filter((e) => e.groups?.includes("w")).map((e) => e.id);
  run("move", { ids: shapes, by: [100, 50] });
  expect(callout(s, "insulation").position.x).toBeCloseTo(text.position.x + 100, 6);
  expect(callout(s, "insulation").callout!.points[0].y).toBeCloseTo(text.callout!.points[0].y + 50, 6);
  expect(dim(s, "insulation").slant![1].x).toBeCloseTo(size.slant![1].x + 100, 6);

  const tip = callout(s, "insulation").callout!.points[0];
  run("move", { ids: [text.id], by: [0, 200] });
  expect(callout(s, "insulation").position.y).toBeCloseTo(text.position.y + 250, 6);
  expect(dist(callout(s, "insulation").callout!.points[0], tip)).toBeLessThan(1e-6);

  const drag = (to: { x: number; y: number }) => {
    const e = s.doc.entities.find((x) => x.id === text.id) as TextEntity;
    s.commit({ label: "Reshape", ops: [{ op: "replace", before: e, after: { ...e, callout: { ...e.callout!, points: [to] } }, grip: { handle: "tip", to } }] });
    return s.doc.entities.find((x) => x.id === text.id) as TextEntity;
  };
  expect(drag(callout(s, "panels").callout!.points[0]).callout!.on!.part).toBe("panels");
  expect(drag({ x: -5000, y: 0 }).callout).toEqual({ points: [{ x: -5000, y: 0 }] });
});

test("a dimension that is dragged stays where it was put when the wall changes", () => {
  const { s, run } = wall();
  const e = dim(s, "insulation");
  run("move", { ids: [e.id], by: [80, -30] });
  const moved = dim(s, "insulation");
  expect(moved.solid!.off).toBeGreaterThan(e.solid!.off + 40);
  run("wall3d.edit", { id: "w", width: '50"' });
  expect(dim(s, "insulation").solid!.off).toBeCloseTo(moved.solid!.off, 3);
});

test("copies follow their own view; notes of a deleted view become ordinary ones", () => {
  const { s, run } = wall();
  const copies = copyEntities(s.doc.entities as Entity[], { a: 1, b: 0, c: 0, d: 1, e: 5000, f: 0 });
  s.commit(addPatch(s.doc, "Copy", copies));
  const other = copies[0].groups![0];
  run("wall3d.edit", { id: other, change: [{ layer: "insulation", thickness: '4"' }] });
  expect(dims(s).filter((e) => e.solid!.from === "insulation").map((e) => label(s, e))).toEqual(['6"', '4"']);
  run("delete", { ids: s.doc.entities.filter((e) => e.groups?.includes("w")).map((e) => e.id) });
  const loose = callouts(s).filter((e) => !e.callout!.on);
  expect(loose.length).toBe(6);
  expect(dims(s).filter((e) => !e.solid && e.slant).map((e) => label(s, e))).toContain('6"');
});

test("draw.callout and draw.dim3d work on any named piece, and say what went wrong", () => {
  const { s, run } = start();
  run("draw.solids", { at: [0, 0], group: "g", solids: [{ kind: "box", name: "top", x: 0, y: 0, z: 700, w: 1200, d: 600, h: 30 }, { kind: "box", name: "leg", x: 0, y: 0, z: 0, w: 60, d: 60, h: 700 }, { kind: "box", name: "hidden", x: 100, y: 100, z: 705, w: 10, d: 10, h: 10 }] });
  expect(run("draw.callout", { text: "OAK\\nTOP", view: "g", part: "top" }).pointsAt).toBe("top");
  expect(callout(s, "top").text).toBe("OAK\nTOP");
  const free = run("draw.callout", { text: "here", tip: [-500, 0], at: [-900, 100] });
  expect(s.doc.entities.find((e) => e.id === free.id)).toMatchObject({ align: "right", callout: { points: [{ x: -500, y: 0 }] } });
  expect(run("draw.dim3d", { view: "g", measure: "width" }).size).toBeCloseTo(1200, 6);
  expect(run("draw.dim3d", { view: "g", measure: "height", part: "leg", to: "top" }).size).toBeCloseTo(730, 6);
  expect(execute(s, "draw.callout", { text: "x", view: "g", part: "hidden" })).toMatchObject({ ok: false, error: { code: "no_result" } });
  expect(execute(s, "draw.callout", { text: "x", view: "g", part: "lid" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("top, leg, hidden") } });
  expect(execute(s, "draw.dim3d", { view: "g", measure: "height", side: "top" })).toMatchObject({ ok: false });
});

test("the line of a callout ends beside its words and is drawn, saved and exported with them", () => {
  const { s, run } = start();
  run("draw.callout", { id: "c", text: "ONE\\nLONGER", tip: [0, 0], at: [300, 100], arrowSize: 2 });
  const e = s.doc.entities[0] as TextEntity;
  const path = calloutPath(e, 12);
  expect(path[0]).toEqual({ x: 0, y: 0 });
  expect(path.at(-1)!.x).toBeLessThan(300);
  expect(path.at(-1)!.y).toBeGreaterThan(100);
  // On the right the line meets the last row.
  expect(calloutPath({ ...e, callout: { points: [{ x: 900, y: 0 }] } }, 12).at(-1)!.y).toBeLessThan(80);
  const marks = buildDisplayList(s.doc, s.index.ctx!, 0.1).marks;
  expect(marks.filter((m) => m.t === "stroke").length).toBe(2);
  const arrow = marks.find((m) => m.t === "fill") as { rings: { x: number; y: number }[][] };
  expect(Math.max(...arrow.rings[0].map((p) => Math.hypot(p.x, p.y)))).toBeLessThan(26);
  expect(parseDocument(serializeDocument(s.doc)).doc.entities).toEqual(s.doc.entities);
  expect(exportDxf(s.doc, s.index.ctx!)).toContain("LONGER");
  const broken = JSON.parse(serializeDocument(s.doc));
  broken.document.entities[0].callout.points = "x";
  const back = parseDocument(JSON.stringify(broken)).doc.entities[0] as TextEntity;
  expect(back.callout).toBeUndefined();
  expect(back.text).toBe("ONE\nLONGER");
});
