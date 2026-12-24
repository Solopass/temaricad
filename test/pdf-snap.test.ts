// Snapping to the lines of a PDF page behind the drawing.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run as cli } from "../src/cli/run";
import { linesOf } from "../src/io/pdfLines";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { EntityIndex } from "../src/kernel/spatialIndex";
import { type SnapKind, snap } from "../src/kernel/snapEngine";
import type { Underlay } from "../src/kernel/underlay";
import { type PageLine, linesNear, packLines, readPacked, unpackLines } from "../src/kernel/underlayLines";
import type { Entity } from "../src/kernel/types";
import { newDocument } from "../src/state/useDocumentStore";

const dir = mkdtempSync(join(tmpdir(), "tcad-snap-"));
afterAll(() => rmSync(dir, { recursive: true }));

const seg = (a: number[], b: number[]): PageLine => ({ pts: [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }] });
/** One mm per pixel, 1000 high, lower left at 0,0: model y is 1000 - pixel y. */
const under = (lines: PageLine[], more: Partial<Underlay> = {}): Underlay => ({ at: { x: 0, y: 0 }, size: 1, w: 1000, h: 1000, fade: 0, lines: packLines(lines), ...more });
const aim = (u: Underlay, x: number, y: number, kinds: SnapKind[] = ["endpoint", "midpoint", "center", "intersection"], own: Entity[] = [], tolerance = 10) =>
  snap({ x, y }, new EntityIndex(own), { modifiers: Object.fromEntries(kinds.map((k) => [k, true])), tolerance }, { under: linesNear(u) });

test("lines are packed and come back, and damaged ones do no harm", () => {
  const lines: PageLine[] = [seg([0.5, 1], [5999.25, 3]), { pts: [{ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 }] }, { ...seg([7, 7], [8, 8]), soft: true }];
  const packed = packLines(lines)!;
  expect(unpackLines(packed)).toEqual(lines);
  expect(packLines([])).toBeUndefined();
  expect(readPacked({ count: 1e12, data: packed.data })).toBeUndefined();
  expect(readPacked({ count: 4, data: "<script>" })).toBeUndefined();
  expect(unpackLines({ count: 12, data: "AAAA" })).toEqual([]);
  expect(unpackLines({ count: 3, data: packed.data }).length).toBeLessThan(lines.length);
});

test("ends, middles, crossings and centres are found; the drawing itself wins", () => {
  const u = under([seg([100, 100], [300, 100]), seg([200, 50], [200, 400]), { pts: [{ x: 700, y: 600 }, { x: 600, y: 500 }, { x: 500, y: 600 }] }]);
  expect(aim(u, 104, 903)).toMatchObject({ point: { x: 100, y: 900 }, kind: "endpoint", entityIds: [] });
  expect(aim(u, 204, 903)).toMatchObject({ point: { x: 200, y: 900 }, kind: "intersection" });
  const c = aim(u, 603, 402);
  expect(c.kind).toBe("center");
  expect(c.point.x).toBeCloseTo(600, 6);
  expect(c.point.y).toBeCloseTo(400, 6);
  expect(aim(u, 150, 904, ["nearest"])).toMatchObject({ point: { x: 150, y: 900 }, kind: "nearest" });
  expect(aim(u, 450, 900).kind).toBe("none");
  const own = { id: "l", kind: "line", layerId: "0", a: { x: 109, y: 900 }, b: { x: 109, y: 600 } } as unknown as Entity;
  expect(aim(u, 103, 900, ["endpoint"], [own])).toMatchObject({ point: { x: 109, y: 900 }, entityIds: ["l"] });
  for (const off of [{ hidden: true }, { noSnap: true }] as const) expect(linesNear({ ...u, ...off })).toBeUndefined();
  // Saved with the drawing.
  const doc = { ...newDocument(), underlay: { ...u, noSnap: true as const }, underlayImage: "data:image/png;base64,AAAA" };
  expect(parseDocument(serializeDocument(doc)).doc.underlay).toEqual(doc.underlay);
});

test("a page's paths: moved, clipped, hidden, curved, in short pieces", () => {
  const OPS = Object.fromEntries(["save", "restore", "transform", "constructPath", "stroke", "endPath", "clip", "beginMarkedContentProps", "endMarkedContent", "paintFormXObjectBegin", "paintFormXObjectEnd"].map((n, i) => [n, i + 1]));
  const read = (...steps: [string, unknown[]][]) => linesOf({ fnArray: steps.map(([n]) => OPS[n]), argsArray: steps.map(([, a]) => a) }, OPS, [1, 0, 0, -1, 0, 1000], 1000, 1000, (g) => g !== "off");
  const path = (...d: number[]): [string, unknown[]] => ["constructPath", [OPS.stroke, [d], [0, 0, 1, 1]]];
  const line = path(0, 10, 10, 1, 60, 10);
  expect(read(line, line)).toEqual([seg([10, 990], [60, 990])]);
  expect(read(["save", []], ["transform", [2, 0, 0, 2, 100, 0]], line, ["restore", []], line)).toEqual([seg([120, 980], [220, 980]), seg([10, 990], [60, 990])]);
  expect(read(["paintFormXObjectBegin", [[1, 0, 0, 1, 5, 0], [0, 0, 30, 100]]], line, ["paintFormXObjectEnd", []])).toEqual([seg([15, 990], [35, 990])]);
  expect(read(["clip", []], ["constructPath", [OPS.endPath, [[0, 0, 0, 1, 40, 40]], [0, 0, 40, 40]]], line)).toEqual([seg([10, 990], [40, 990])]);
  expect(read(["beginMarkedContentProps", ["OC", "off"]], line, ["endMarkedContent", []])).toEqual([]);
  const k = 55.2285;
  const [arc] = read(path(0, 300, 200, 2, 300, 200 + k, 200 + k, 300, 200, 300));
  expect(arc.pts.length).toBe(3);
  const circle = Array.from({ length: 49 }, (_, i) => [i ? 1 : 0, 500 + 80 * Math.cos((i * Math.PI) / 24), 500 + 80 * Math.sin((i * Math.PI) / 24)]).flat();
  const round = read(path(...circle));
  expect(round.map((l) => l.pts.length)).toEqual([3, 3]);
  expect(aim(under(round), 502, 501).point.x).toBeCloseTo(500, 1);
  expect(read(path(0, 0, 0, 1, 50, 0, 1, 50, 50, 1, 0, 50, 4)).length).toBe(4);
});

test("a plan printed to PDF and laid behind a new drawing is traced to its real sizes", () => {
  const f = (n: string) => join(dir, n);
  const ok = (...args: string[]) => {
    const r = cli(args);
    if (r.code) throw new Error(r.stdout);
    return JSON.parse(r.stdout);
  };
  ok("new", f("a.tcad"));
  ok("draw.line", f("a.tcad"), "--from", "1000mm,1000mm", "--to", "7000mm,1000mm");
  ok("draw.line", f("a.tcad"), "--from", "7000mm,1000mm", "--to", "7000mm,4500mm");
  ok("draw.circle", f("a.tcad"), "--center", "3000mm,3000mm", "--r", "600mm");
  ok("export.pdf", f("a.tcad"), "--scale", "48", "--out", f("a.pdf"));
  ok("new", f("b.tcad"));
  expect(ok("underlay.set", f("b.tcad"), "--image", f("a.pdf"), "--printed", "48").data.snaps).toBe(true);
  const { doc } = parseDocument(readFileSync(f("b.tcad"), "utf8"));
  const all = unpackLines(doc.underlay!.lines!).map((l) => l.pts);
  const u = doc.underlay!;
  const model = (p: { x: number; y: number }) => ({ x: u.at.x + p.x * u.size, y: u.at.y + (u.h - p.y) * u.size });
  const long = all.map(([a, b]) => [model(a), model(b)]).filter(([a, b]) => Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - 6000) < 5 && Math.abs(a.y - b.y) < 1)[0];
  const [left, right] = long[0].x < long[1].x ? long : [long[1], long[0]];
  const hit = (dx: number, dy: number) => aim(u, right.x + dx, right.y + dy, undefined, [], 60);
  const corner = hit(20, 15);
  const start = aim(u, left.x - 20, left.y + 12, undefined, [], 60);
  const top = hit(12, 3500 - 14);
  const centre = aim(u, left.x + 2000 + 15, left.y + 2000 - 15, undefined, [], 60);
  expect(corner.point.x - start.point.x).toBeCloseTo(6000, 0);
  expect(top.point.y - corner.point.y).toBeCloseTo(3500, 0);
  expect(centre.kind).toBe("center");
  expect(Math.hypot(centre.point.x - start.point.x - 2000, centre.point.y - start.point.y - 2000)).toBeLessThan(1);
});
