// Union, Subtract and Intersect keep round things round: true arcs in the drawing, a CIRCLE in the DXF.
import { expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { transformEntity, mirrorAcross } from "../src/kernel/edit";
import { bulgeArc, primsOf } from "../src/kernel/prims";
import { entityAreaAndPerimeter } from "../src/kernel/regionOps";
import { circleOf } from "../src/kernel/roundBack";
import type { Entity, PolylineEntity } from "../src/kernel/types";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";

const rect = (id: string, x: number, y: number, w: number, h: number, cornerRadius = 0): Entity => ({ id, layerId: "layer-1", kind: "rect", center: { x: x + w / 2, y: y + h / 2 }, width: w, height: h, rotation: 0, cornerRadius });
const circle = (id: string, x: number, y: number, r: number): Entity => ({ id, layerId: "layer-1", kind: "circle", center: { x, y }, r });

function bool(op: string, ...shapes: Entity[]) {
  const s = new Session({ ...newDocument(), units: "mm", entities: shapes });
  const r = execute(s, "boolean", { op, ids: shapes.map((e) => e.id) });
  if (!r.ok) throw new Error(r.error.message);
  return { s, out: s.doc.entities as PolylineEntity[] };
}
const area = (e: Entity) => entityAreaAndPerimeter(e)!.area;

test("a circle cut out of a plate stays a circle", () => {
  const { s, out } = bool("subtract", rect("p", 0, 0, 300, 200), circle("a", 100, 100, 40), circle("b", 200, 100, 3));
  expect(out).toHaveLength(1);
  const e = out[0];
  expect(e.points).toHaveLength(4);
  expect(e.bulges).toBeUndefined();
  const rounds = e.holes!.map((h, i) => circleOf(h, e.holeBulges![i])!).sort((a, b) => b.r - a.r);
  expect(rounds[0].r).toBeCloseTo(40, 9);
  expect(rounds[0].c.x).toBeCloseTo(100, 9);
  expect(rounds[1].r).toBeCloseTo(3, 9);
  expect(Math.abs(area(e) - (60000 - Math.PI * 1609))).toBeLessThan(15);

  const dxf = exportDxf(s.doc, s.index.ctx ?? {});
  expect(dxf.match(/\nCIRCLE\r?\n/g)).toHaveLength(2);
  const back = importDxf(dxf).doc.entities as PolylineEntity[];
  expect(back).toHaveLength(1);
  expect(back[0].holes).toHaveLength(2);
  expect(circleOf(back[0].holes![0], back[0].holeBulges![0])).not.toBeNull();
  // Saved and opened again it is the same.
  expect((parseDocument(serializeDocument(s.doc)).doc.entities[0] as PolylineEntity).holeBulges).toEqual(e.holeBulges);
});

test("a notch, a slot and rounded corners come out as exact arcs", () => {
  const notch = bool("subtract", rect("p", 0, 0, 100, 50), circle("c", 50, 0, 20)).out[0];
  const arcs = primsOf(notch).filter((p) => p.t === "arc");
  expect(arcs).toHaveLength(1);
  expect(notch.points).toHaveLength(6);
  expect(arcs[0].t === "arc" && arcs[0].r).toBeCloseTo(20, 9);
  // The corners stand where the circle meets the edge, not where a short line did.
  for (const x of [30, 70]) expect(notch.points.some((p) => Math.hypot(p.x - x, p.y) < 1e-9)).toBe(true);

  const off = bool("subtract", rect("p", 0, 0, 100, 50), circle("c", 50, 7, 20)).out[0];
  const half = Math.sqrt(400 - 49);
  for (const x of [50 - half, 50 + half]) expect(off.points.some((p) => Math.hypot(p.x - x, p.y) < 1e-9)).toBe(true);

  const slot = bool("union", rect("r", 0, -10, 80, 20), circle("l", 0, 0, 10), circle("k", 80, 0, 10)).out[0];
  expect(Math.abs(entityAreaAndPerimeter(slot)!.area - (1600 + Math.PI * 100))).toBeLessThan(3); // measured on short lines
  expect(primsOf(slot).filter((p) => p.t === "arc").every((p) => p.t === "arc" && Math.abs(p.r - 10) < 1e-6)).toBe(true);

  const plate = bool("subtract", rect("p", 0, 0, 100, 60, 12), rect("q", 30, 20, 40, 20, 5)).out[0];
  expect(plate.points).toHaveLength(8);
  expect(plate.holes![0]).toHaveLength(8);
});

test("two circles meet in exact points, and a lens has two arcs", () => {
  const lens = bool("intersect", circle("a", 0, 0, 50), circle("b", 60, 0, 50)).out[0];
  expect(lens.points.length).toBeGreaterThanOrEqual(3);
  expect(lens.points.some((p) => Math.hypot(p.x - 30, p.y - 40) < 1e-9)).toBe(true);
  expect(lens.points.some((p) => Math.hypot(p.x - 30, p.y + 40) < 1e-9)).toBe(true);
  for (const p of primsOf(lens)) expect(p.t === "arc" && Math.abs(p.r - 50)).toBeLessThan(1e-6);
});

test("cutting again keeps the first holes round, and mirroring does too", () => {
  const s = new Session({ ...newDocument(), units: "mm", entities: [rect("p", 0, 0, 300, 200), circle("a", 100, 100, 40), circle("b", 100, 145, 20)] });
  const one = execute(s, "boolean", { op: "subtract", ids: ["p", "a"] }) as any;
  execute(s, "boolean", { op: "subtract", ids: [one.data.created[0], "b"] });
  const e = s.doc.entities[0] as PolylineEntity;
  expect(e.holes).toHaveLength(1);
  const radii = e.holes![0].map((p, i, h) => bulgeArc(p, h[(i + 1) % h.length], e.holeBulges![0][i]).r);
  for (const r of radii) expect(Math.min(Math.abs(r - 40), Math.abs(r - 20))).toBeLessThan(1e-6);
  const m = transformEntity(e, mirrorAcross({ x: 0, y: 0 }, Math.PI / 2));
  expect(area(m)).toBeCloseTo(area(e), 6);
});

test("polygons keep their straight sides", () => {
  const hex: Entity = { id: "h", layerId: "layer-1", kind: "polygon", points: [0, 1, 2, 3, 4, 5].map((i) => ({ x: 50 + 20 * Math.cos((i * Math.PI) / 3), y: 50 + 20 * Math.sin((i * Math.PI) / 3) })) };
  const e = bool("subtract", rect("p", 0, 0, 100, 100), hex).out[0];
  expect(e.holes![0]).toHaveLength(6);
  expect(e.holeBulges).toBeUndefined();
});
