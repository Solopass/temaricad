// Agent gaps: tags, group/ungroup, symbol.explode, spline, guide, viewports.
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";

const fresh = () => {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  return s;
};
const ok = (r: ReturnType<typeof execute>) => {
  expect(r.ok).toBe(true);
  return (r as { data: Record<string, any> }).data;
};
const code = (r: ReturnType<typeof execute>) => (r.ok ? "ok" : r.error.code);

describe("tags", () => {
  test("draw tags, tag.add/remove/list and list filter", () => {
    const s = fresh();
    ok(execute(s, "draw.line", { id: "a", from: [0, 0], to: [10, 0], tags: ["exterior-wall", " wall "] }));
    ok(execute(s, "draw.line", { id: "b", from: [0, 5], to: [10, 5] }));
    ok(execute(s, "tag.add", { ids: ["a", "b"], tags: ["bedroom"] }));
    expect(ok(execute(s, "list", { tag: "bedroom" })).total).toBe(2);
    expect(ok(execute(s, "list", { tag: ["bedroom", "exterior-wall"] })).entities.map((e: any) => e.id)).toEqual(["a"]);
    expect(ok(execute(s, "tag.list")).tags).toEqual([
      { tag: "bedroom", count: 2 },
      { tag: "exterior-wall", count: 1 },
      { tag: "wall", count: 1 },
    ]);
    ok(execute(s, "tag.remove", { ids: "a", tags: ["bedroom"] }));
    expect(ok(execute(s, "list", { tag: "bedroom" })).entities.map((e: any) => e.id)).toEqual(["b"]);
    ok(execute(s, "tag.remove", { ids: "a" }));
    expect((ok(execute(s, "get", { id: "a" })).entity as any).tags).toBeUndefined();
    execute(s, "undo");
    expect((ok(execute(s, "get", { id: "a" })).entity as any).tags).toEqual(["exterior-wall", "wall"]);
  });
  test("rejects bad tags and locked entities", () => {
    const s = fresh();
    ok(execute(s, "draw.line", { id: "a", from: [0, 0], to: [10, 0] }));
    expect(code(execute(s, "tag.add", { ids: "a", tags: ["x,y"] }))).toBe("bad_args");
    expect(code(execute(s, "tag.add", { ids: "a", tags: [""] }))).toBe("bad_args");
    ok(execute(s, "lock", { ids: "a" }));
    expect(code(execute(s, "tag.add", { ids: "a", tags: ["x"] }))).toBe("locked");
  });
  test("tags persist in .tcad and through DXF", () => {
    const s = fresh();
    ok(execute(s, "draw.line", { id: "a", from: [0, 0], to: [10, 0], tags: ["t1", "t2"] }));
    ok(execute(s, "draw.circle", { id: "c", center: [50, 50], r: 5, tags: ["round"] }));
    ok(execute(s, "draw.polyline", { id: "p", points: [[0, 0], [5, 0], [5, 5]], closed: true, tags: ["room"] }));
    const native = parseDocument(serializeDocument(s.doc)).doc;
    expect(native.entities.find((e) => e.id === "a")?.tags).toEqual(["t1", "t2"]);
    const back = importDxf(exportDxf(s.doc, s.index.ctx ?? {}), { units: "mm" }).doc;
    const tagsOf = (kind: string) => back.entities.find((e) => e.kind === kind)?.tags;
    expect(tagsOf("line")).toEqual(["t1", "t2"]);
    expect(tagsOf("circle")).toEqual(["round"]);
    expect(tagsOf("polyline")).toEqual(["room"]);
  });
});

describe("group / ungroup", () => {
  test("group wraps, nests, and ungroup peels the outer", () => {
    const s = fresh();
    for (const id of ["a", "b", "c"]) ok(execute(s, "draw.line", { id, from: [0, 0], to: [1, 1] }));
    const g1 = ok(execute(s, "group", { ids: ["a", "b"] })).group;
    const g2 = ok(execute(s, "group", { ids: ["a", "b", "c"] })).group;
    expect(ok(execute(s, "list", { group: g1 })).total).toBe(2);
    expect(ok(execute(s, "list", { group: g2 })).total).toBe(3);
    ok(execute(s, "ungroup", { ids: "c" }));
    expect(ok(execute(s, "list", { group: g2 })).total).toBe(0);
    expect(ok(execute(s, "list", { group: g1 })).total).toBe(2);
    expect(code(execute(s, "ungroup", { ids: "c" }))).toBe("no_result");
    expect(code(execute(s, "group", { ids: ["a"] }))).toBe("bad_args");
  });
});

describe("symbol.explode", () => {
  test("replaces an instance with its contents, keeping tags", () => {
    const s = fresh();
    ok(execute(s, "draw.line", { id: "l1", from: [0, 0], to: [100, 0] }));
    ok(execute(s, "draw.line", { id: "l2", from: [0, 0], to: [0, 100] }));
    const made = ok(execute(s, "symbol.make", { ids: ["l1", "l2"], name: "corner" }));
    const inst = made.created[0];
    ok(execute(s, "tag.add", { ids: inst, tags: ["fixture"] }));
    const r = ok(execute(s, "symbol.explode", { ids: inst }));
    expect(r.created.length).toBe(2);
    expect(s.doc.entities.some((e) => e.kind === "symbol")).toBe(false);
    expect(ok(execute(s, "list", { tag: "fixture" })).total).toBe(2);
    execute(s, "undo");
    expect(s.doc.entities.some((e) => e.kind === "symbol")).toBe(true);
    expect(code(execute(s, "symbol.explode", { ids: "nope" }))).toBe("not_found");
  });
  test("refuses non-symbols", () => {
    const s = fresh();
    ok(execute(s, "draw.line", { id: "a", from: [0, 0], to: [1, 1] }));
    expect(code(execute(s, "symbol.explode", { ids: "a" }))).toBe("bad_args");
  });
});

describe("draw.spline / draw.guide", () => {
  test("spline modes and validation", () => {
    const s = fresh();
    ok(execute(s, "draw.spline", { id: "s1", points: [[0, 0], [10, 10], [20, 0]] }));
    const e = ok(execute(s, "get", { id: "s1" })).entity;
    expect(e.kind).toBe("spline");
    expect(e.mode).toBe("interpolated");
    ok(execute(s, "draw.spline", { id: "s2", points: [[0, 0], [10, 10], [20, 0], [30, 10]], mode: "bspline", degree: 2 }));
    expect(code(execute(s, "draw.spline", { points: [[0, 0]] }))).toBe("bad_args");
    expect(code(execute(s, "draw.spline", { points: [[0, 0], [1, 1]], closed: true }))).toBe("bad_args");
    expect(code(execute(s, "draw.spline", { points: [[0, 0], [1, 1]], mode: "x" }))).toBe("bad_args");
  });
  test("guide by angle, target, horizontal/vertical", () => {
    const s = fresh();
    ok(execute(s, "draw.guide", { id: "g1", point: [10, 10], angle: 90 }));
    const g = ok(execute(s, "get", { id: "g1" })).entity;
    expect(g.dir.x).toBeCloseTo(0);
    expect(g.dir.y).toBeCloseTo(1);
    ok(execute(s, "draw.guide", { id: "g2", point: [0, 0], to: [10, 10] }));
    expect(ok(execute(s, "get", { id: "g2" })).entity.dir.x).toBeCloseTo(Math.SQRT1_2);
    ok(execute(s, "draw.guide", { id: "g3", point: [0, 0], horizontal: true }));
    expect(code(execute(s, "draw.guide", { point: [0, 0] }))).toBe("bad_args");
    expect(code(execute(s, "draw.guide", { point: [0, 0], angle: 0, vertical: true }))).toBe("bad_args");
    expect(code(execute(s, "draw.guide", { point: [0, 0], to: [0, 0] }))).toBe("bad_args");
  });
});

describe("viewport.*", () => {
  test("add, list, set, lock, delete", () => {
    const s = fresh();
    const l = ok(execute(s, "layout.add", { name: "A" }));
    const vp = ok(execute(s, "viewport.add", { layout: "A", x: 10, y: 10, w: 100, h: 80, center: [500, 500], scale: 50 })).viewport;
    expect(ok(execute(s, "viewport.list", { layout: l.layout })).viewports.length).toBe(2);
    const set = ok(execute(s, "viewport.set", { layout: "A", viewport: vp.id, scale: 100, locked: true })).viewport;
    expect(set.scale).toBe(100);
    expect(set.locked).toBe(true);
    expect(code(execute(s, "viewport.set", { layout: "A", viewport: vp.id, w: 50 }))).toBe("locked");
    expect(code(execute(s, "viewport.delete", { layout: "A", viewport: vp.id }))).toBe("locked");
    ok(execute(s, "viewport.set", { layout: "A", viewport: vp.id, locked: false, w: 50 }));
    ok(execute(s, "viewport.delete", { layout: "A", viewport: vp.id }));
    expect(ok(execute(s, "viewport.list", { layout: "A" })).viewports.length).toBe(1);
    execute(s, "undo");
    expect(ok(execute(s, "viewport.list", { layout: "A" })).viewports.length).toBe(2);
    expect(code(execute(s, "viewport.list", { layout: "zzz" }))).toBe("not_found");
    expect(code(execute(s, "viewport.add", { layout: "A", x: 0, y: 0, w: -1, h: 5, center: [0, 0], scale: 1 }))).toBe("bad_args");
  });
});
