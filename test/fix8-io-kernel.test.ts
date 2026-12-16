// Seven I/O, kernel and bridge fixes: transforms of wall assemblies and room-tag seeds,
// .tcad validation, DXF line framing.
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { tagsArg } from "../src/api/commands/tags";
import { translateEntity, transformEntity, mirrorAcross, rotateAbout, scaleAbout } from "../src/kernel/edit";
import { splinePrim } from "../src/kernel/prims";
import type { Entity, TextEntity, WallEntity } from "../src/kernel/types";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";

const layered = (): WallEntity => ({
  id: "w",
  layerId: "layer-1",
  kind: "wall",
  a: { x: 0, y: 0 },
  b: { x: 1000, y: 0 },
  thickness: 300,
  justify: "center",
  assembly: { name: "x", layers: [{ name: "brick", thickness: 100 }, { name: "air", thickness: 50 }, { name: "block", thickness: 150 }] },
});

describe("assembly and room seed under transforms", () => {
  test("mirror reverses layers, scale scales them, and they keep summing to the thickness", () => {
    const m = transformEntity(layered(), mirrorAcross({ x: 0, y: 0 }, 0)) as WallEntity;
    expect(m.assembly!.layers.map((l) => l.name)).toEqual(["block", "air", "brick"]);
    const k = transformEntity(layered(), scaleAbout({ x: 0, y: 0 }, 2)) as WallEntity;
    expect(k.assembly!.layers.map((l) => l.thickness)).toEqual([200, 100, 300]);
    expect(k.assembly!.layers.reduce((s, l) => s + l.thickness, 0)).toBeCloseTo(k.thickness);
  });
  test("plain walls and plain text gain no keys", () => {
    const { assembly: _a, ...plain } = layered();
    const w = transformEntity(plain as Entity, rotateAbout({ x: 0, y: 0 }, 1)) as unknown as Record<string, unknown>;
    expect("assembly" in w).toBe(false);
    const t: TextEntity = { id: "t", layerId: "layer-1", kind: "text", position: { x: 1, y: 1 }, text: "a", height: 10, rotation: 0, align: "left" };
    expect("room" in translateEntity(t, { x: 1, y: 1 })).toBe(false);
    expect("room" in transformEntity(t, rotateAbout({ x: 0, y: 0 }, 1))).toBe(false);
  });
});

function room() {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  const w = (id: string, from: number[], to: number[]) => execute(s, "draw.wall", { id, from, to, thickness: 100, justify: "center" });
  w("w1", [0, 0], [4000, 0]);
  w("w2", [4000, 0], [4000, 3000]);
  w("w3", [4000, 3000], [0, 3000]);
  w("w4", [0, 3000], [0, 0]);
  execute(s, "room.tag", { id: "r", name: "LIVING", at: [2000, 1500] });
  return s;
}
const AREA = 3900 * 2900;
const tags = (s: Session) => s.doc.entities.filter((e) => e.kind === "text" && e.room) as (TextEntity & { room: NonNullable<TextEntity["room"]> })[];

describe("room tag seed", () => {
  test("copy carries the seed with the tag; area is recomputed there (not inside the walls)", () => {
    const s = room();
    execute(s, "copy", { ids: ["r"], by: [10000, 0] });
    const [orig, copy] = tags(s);
    expect(orig.room.seed).toEqual({ x: 2000, y: 1500 });
    expect(copy.room.seed).toEqual({ x: 12000, y: 1500 });
    expect(copy.room.area).toBeUndefined();
  });
  test("rotating or mirroring about the seed itself does not double-shift it", () => {
    const s = room();
    execute(s, "rotate", { ids: ["r"], about: [2000, 1500], deg: 90 });
    expect(tags(s)[0].room.seed.x).toBeCloseTo(2000);
    expect(tags(s)[0].room.seed.y).toBeCloseTo(1500);
    expect(tags(s)[0].room.area).toBeCloseTo(AREA, 0);
    execute(s, "mirror", { ids: ["r"], from: [2000, 0], to: [2000, 5] });
    expect(tags(s)[0].room.seed.x).toBeCloseTo(2000);
    expect(tags(s)[0].room.area).toBeCloseTo(AREA, 0);
  });
  test("rotating the whole room with its tag keeps the area; scaling a tag about the seed keeps the seed", () => {
    const s = room();
    execute(s, "scale", { ids: ["r"], about: [2000, 1500], factor: 2 });
    expect(tags(s)[0].room.seed).toEqual({ x: 2000, y: 1500 });
    expect(tags(s)[0].room.area).toBeCloseTo(AREA, 0);
    execute(s, "rotate", { ids: ["w1", "w2", "w3", "w4", "r"], about: [0, 0], deg: 90 });
    expect(tags(s)[0].room.seed.x).toBeCloseTo(-1500);
    expect(tags(s)[0].room.seed.y).toBeCloseTo(2000);
    expect(tags(s)[0].room.area).toBeCloseTo(AREA, 0);
  });
  test("a grip-style edit (position only, no transform) still carries the seed", () => {
    const s = room();
    execute(s, "move", { ids: ["r"], by: [100, 0] });
    expect(tags(s)[0].room.seed.x).toBeCloseTo(2100);
  });
});

const wrap = (document: unknown) => JSON.stringify({ format: "tcad", app: "t", savedAt: "", document });
const doc = (extra: Record<string, unknown>) => ({ version: 1, units: "mm", standard: "ANSI", layers: [{ id: "layer-1", name: "L", visible: true, locked: false, scale: 1 }], activeLayerId: "layer-1", entities: [], symbols: [], ...extra });
const base = { id: "e", layerId: "layer-1" };

describe(".tcad validation", () => {
  const load = (extra: Record<string, unknown>) => {
    const base0 = parseDocument(serializeDocument(newDocument())).doc;
    return parseDocument(wrap({ ...doc({ version: base0.version }), ...extra }));
  };
  test("negative corner radius rejects the rect", () => {
    const r = load({ entities: [{ ...base, kind: "rect", center: { x: 0, y: 0 }, width: 10, height: 10, rotation: 0, cornerRadius: -2 }] });
    expect(r.doc.entities.length).toBe(0);
  });
  test("bad spline degree is dropped and closed must be a boolean", () => {
    const sp = { ...base, kind: "spline", mode: "bspline", points: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }, { x: 15, y: 5 }] };
    const r = load({ entities: [{ ...sp, id: "a", degree: "x" }, { ...sp, id: "b", degree: 2.5 }, { ...sp, id: "c", degree: 0 }, { ...sp, id: "d", closed: "yes" }, { ...sp, id: "e" }] });
    expect(r.doc.entities.map((e) => e.id)).toEqual(["a", "b", "c", "e"]);
    for (const e of r.doc.entities) {
      expect("degree" in e).toBe(false);
      const p = splinePrim(e as never);
      expect(p).not.toBeNull();
      expect(JSON.stringify(p).includes("null")).toBe(false);
    }
  });
  test("duplicate symbol ids and malformed openings", () => {
    const sym = (id: string, opening?: unknown) => ({ id, name: id, origin: { x: 0, y: 0 }, entities: [], ...(opening !== undefined ? { opening } : {}) });
    const r = load({ symbols: [sym("s1", { width: 900 }), sym("s1"), sym("s2", "bad"), sym("s3", { width: -1 }), sym("s4", null)] });
    expect(r.doc.symbols.map((s) => s.id)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(r.doc.symbols[0].opening).toEqual({ width: 900 });
    for (const s of r.doc.symbols.slice(1)) expect("opening" in s).toBe(false);
    expect(r.warnings.some((w) => /repeated id/.test(w))).toBe(true);
  });
});

describe("DXF line framing", () => {
  test("tagsArg rejects line breaks", () => {
    expect(() => tagsArg(["a\nb"])).toThrow();
    expect(() => tagsArg("a\rb")).toThrow();
    expect(tagsArg([" ok "])).toEqual(["ok"]);
  });
  test("tags and colours with newlines never break the group pairing, and tags round-trip", () => {
    const d = newDocument();
    d.layers[0] = { ...d.layers[0], color: "#12\n3456" };
    d.entities.push({ id: "l", layerId: d.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, tags: ["a\nb", "c\\d"], style: { color: "#ab\r\ncdef" } });
    const text = exportDxf(d, {});
    const lines = text.split(/\r?\n/);
    // Every group code line is an integer and the pairing ends with EOF.
    for (let i = 0; i < lines.length - 1; i += 2) expect(lines[i].trim()).toMatch(/^-?\d+$/);
    expect(lines.filter((x) => x !== "").slice(-2).join("|")).toBe("0|EOF");
    const back = importDxf(text);
    expect(back.doc.entities.find((e) => e.kind === "line")!.tags).toEqual(["a\nb", "c\\d"]);
  });
});
