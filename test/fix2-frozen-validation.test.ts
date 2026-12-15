import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";

function fresh() {
  const s = new Session(newDocument());
  s.doc.units = "mm";
  return s;
}
const code = (e: ReturnType<typeof execute>) => (e.ok ? "ok" : e.error.code);
const line = (s: Session, id: string, extra: Record<string, unknown> = {}) => execute(s, "draw.line", { from: [0, 0], to: [10, 0], id, ...extra });

function frozenSetup() {
  const s = fresh();
  expect(line(s, "L1").ok).toBe(true);
  execute(s, "layer.add", { id: "other", name: "Other" });
  execute(s, "layer.set", { layer: "layer-1", frozen: true });
  return s;
}

describe("frozen layers", () => {
  test("draw, draw.add, draw.dim, symbol.place refuse a frozen layer", () => {
    const s = frozenSetup();
    expect(code(line(s, "L2", { layer: "layer-1" }))).toBe("locked");
    expect(code(execute(s, "draw.add", { entity: { kind: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, layerId: "layer-1" } }))).toBe("locked");
    expect(code(execute(s, "draw.dim", { type: "horizontal", from: [0, 0], to: [10, 0], layer: "layer-1" }))).toBe("locked");
    expect(code(execute(s, "symbol.place", { symbol: "door", at: [0, 0], layer: "layer-1" }))).toBe("locked");
  });
  test("move, lock and to-layer refuse entities on a frozen layer", () => {
    const s = frozenSetup();
    expect(code(execute(s, "move", { ids: "L1", by: [1, 1] }))).toBe("locked");
    expect(code(execute(s, "lock", { ids: "L1" }))).toBe("locked");
    expect(code(execute(s, "to-layer", { ids: "L1", layer: "other" }))).toBe("locked");
  });
  test("to-layer refuses a frozen target layer", () => {
    const s = fresh();
    line(s, "L1");
    execute(s, "layer.add", { id: "fz", name: "Fz", frozen: true });
    expect(code(execute(s, "to-layer", { ids: "L1", layer: "fz" }))).toBe("locked");
  });
});

describe("input validation", () => {
  test("scale rejects Infinity", () => {
    const s = fresh();
    line(s, "L1");
    expect(code(execute(s, "scale", { ids: "L1", about: [0, 0], factor: Infinity }))).toBe("bad_args");
    expect(code(execute(s, "layer.add", { scale: Infinity }))).toBe("bad_args");
    expect(code(execute(s, "layer.set", { layer: "layer-1", scale: Infinity }))).toBe("bad_args");
    expect(code(execute(s, "symbol.place", { symbol: "door", at: [0, 0], scale: Infinity }))).toBe("bad_args");
    expect(code(execute(s, "symbol.place", { symbol: "door", at: [0, 0], rotationDeg: NaN }))).toBe("bad_args");
  });
  test("negative cornerRadius and join tolerance", () => {
    const s = fresh();
    expect(code(execute(s, "draw.rect", { from: [0, 0], to: [10, 10], cornerRadius: -1 }))).toBe("bad_args");
    line(s, "L1");
    line(s, "L2");
    expect(code(execute(s, "join", { ids: ["L1", "L2"], tolerance: -1 }))).toBe("bad_args");
  });
  test("empty ids and names", () => {
    const s = fresh();
    expect(code(line(s, ""))).toBe("bad_args");
    expect(code(execute(s, "draw.dim", { type: "horizontal", from: [0, 0], to: [10, 0], id: "" }))).toBe("bad_args");
    expect(code(execute(s, "layer.add", { id: "" }))).toBe("bad_args");
    expect(code(execute(s, "layer.add", { name: "" }))).toBe("bad_args");
    expect(code(execute(s, "layer.set", { layer: "layer-1", name: "" }))).toBe("bad_args");
  });
  test("layer.set and style property types", () => {
    const s = fresh();
    line(s, "L1");
    for (const bad of [{ name: 5 }, { visible: "no" }, { locked: 1 }, { frozen: "x" }, { color: 3 }, { dash: false }]) {
      expect(code(execute(s, "layer.set", { layer: "layer-1", ...bad }))).toBe("bad_args");
    }
    expect(code(execute(s, "style", { ids: "L1", penWeight: -1 }))).toBe("bad_args");
    expect(code(execute(s, "style", { ids: "L1", penWeight: Infinity }))).toBe("bad_args");
    expect(code(execute(s, "style", { ids: "L1", dash: 5 }))).toBe("bad_args");
    expect(code(execute(s, "style", { ids: "L1", color: {} }))).toBe("bad_args");
    expect(code(execute(s, "style", { ids: "L1", fill: 1 }))).toBe("bad_args");
    expect(code(execute(s, "style", { ids: "L1", penWeight: 2, color: "red" }))).toBe("ok");
  });
  test("list bbox and limit", () => {
    const s = fresh();
    line(s, "L1");
    expect(code(execute(s, "list", { bbox: [0, 0, Infinity, 5] }))).toBe("bad_args");
    expect(code(execute(s, "list", { bbox: [0, 0, NaN, 5] }))).toBe("bad_args");
    expect(code(execute(s, "list", { limit: 0 }))).toBe("bad_args");
    expect(code(execute(s, "list", { limit: 1.5 }))).toBe("bad_args");
    expect(code(execute(s, "list", { limit: 1 }))).toBe("ok");
  });
  test("import.dxf validates units", () => {
    const s = fresh();
    expect(code(execute(s, "import.dxf", { text: "0\nEOF\n", units: "parsecs" }))).toBe("bad_args");
  });
});
