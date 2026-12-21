// Dimensions from other programs keep their own numbers, sizes and arrows. The styles below are the
// ones real AutoCAD-family files use, with the text each program drew for them.
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { CadDocument, DimensionEntity } from "../src/kernel";
import { dimGeometry, dimStyleOf } from "../src/kernel/dimensions";
import { transformEntity } from "../src/kernel/edit";
import { translation } from "../src/kernel/transform";

type V = string | number;
interface Opts {
  style?: V[];
  insunits?: number;
  header?: V[];
  /** Codes on the dimension besides its points. */
  dim?: V[];
  length?: number;
  vertical?: boolean;
  picture?: V[];
  tables?: V[];
}
const build = (o: Opts) => {
  const L = o.length ?? 37;
  return [
    0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, o.insunits ?? 4, ...(o.header ?? []), 0, "ENDSEC",
    0, "SECTION", 2, "TABLES", ...(o.tables ?? []), ...(o.style ? [0, "TABLE", 2, "DIMSTYLE", 70, 1, 0, "DIMSTYLE", 105, "2A", 2, "Mine", 70, 0, ...o.style, 0, "ENDTAB"] : []), 0, "ENDSEC",
    ...(o.picture ? [0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 8, "0", 2, "*D1", 70, 1, 10, 0, 20, 0, ...o.picture, 0, "ENDBLK", 0, "ENDSEC"] : []),
    0, "SECTION", 2, "ENTITIES",
    0, "DIMENSION", 8, "0", 2, "*D1", 3, "MINE", 10, o.vertical ? -20 : 0, 20, o.vertical ? 0 : -20, 70, 0, 50, o.vertical ? 90 : 0, 13, 0, 23, 0, 14, o.vertical ? 0 : L, 24, o.vertical ? L : 0, ...(o.dim ?? []),
    0, "ENDSEC", 0, "EOF",
  ].join("\n");
};
const dimOf = (doc: CadDocument) => doc.entities.find((e): e is DimensionEntity => e.kind === "dimension")!;
const geo = (doc: CadDocument) => dimGeometry(dimOf(doc), doc.layers.find((l) => l.id === dimOf(doc).layerId)!.scale, dimStyleOf(doc), doc.units);
const load = (o: Opts) => importDxf(build(o)).doc;
const says = (o: Opts) => geo(load(o)).text!.str;
const cap = (o: Opts) => geo(load(o)).text!.height * 0.72;

describe("numbers", () => {
  test("feet and inches, whatever the file's unit says", () => {
    const arch: V[] = [40, 32, 140, 0.1875, 277, 4, 271, 5, 78, 3];
    expect(says({ style: arch, length: 37 })).toBe(`3'-1"`);
    expect(says({ style: arch, length: 192 })).toBe(`16'-0"`);
    expect(says({ style: arch, length: 6 })).toBe(`6"`);
    expect(says({ style: arch, length: 82.5 })).toBe(`6'-10 1/2"`);
    expect(says({ style: arch, length: 11.999 })).toBe(`1'-0"`);
  });
  test("zero feet and inches follow the style's choice", () => {
    const zin = (z: number, length: number) => says({ style: [277, 4, 271, 2, 78, z], length });
    expect([zin(0, 120), zin(0, 0.5), zin(1, 6), zin(1, 120), zin(2, 120), zin(3, 120)]).toEqual([`10'`, `1/2"`, `0'-6"`, `10'-0"`, `10'`, `10'-0"`]);
  });
  test("decimals: places, dropped zeros, comma, and rounding of halves", () => {
    expect(says({ style: [271, 2], length: 4.3 })).toBe("4.30");
    expect(says({ style: [271, 2, 78, 8], length: 60.5 })).toBe("60.5");
    expect(says({ style: [271, 2, 78, 8], length: 73 })).toBe("73");
    expect(says({ style: [271, 2, 78, 8, 278, 44], length: 1504.679 })).toBe("1504,68");
    expect(says({ style: [271, 3, 78, 4], length: 0.27 })).toBe(".270");
    expect(says({ style: [271, 3], length: 1.0325 })).toBe("1.033");
    expect(says({ style: [271, 0, 45, 5], length: 43 })).toBe("45");
  });
  test("fractions, engineering, factor, prefix and suffix, second unit", () => {
    expect(says({ style: [277, 5, 271, 5, 3, '"'], length: 2.5 })).toBe('2 1/2"');
    expect(says({ style: [277, 3, 271, 2, 78, 1], length: 18.5 })).toBe(`1'-6.50"`);
    expect(says({ style: [271, 0, 144, 25.4], length: 10 })).toBe("254");
    expect(says({ style: [271, 1, 3, "~<> mm\\X"], length: 10 })).toBe("~10.0 mm");
    expect(says({ style: [277, 4, 271, 2, 170, 1, 143, 0.0254, 171, 2, 4, "m"], length: 120 })).toBe("10' [3.05m]");
  });
  test("metres in a metre file, and a note around the measured value", () => {
    expect(says({ style: [271, 2], insunits: 6, length: 4.3 })).toBe("4.30");
    expect(says({ style: [271, 0], length: 10, dim: [1, "<> typ."] })).toBe("10 typ.");
  });
  test("a dimension's own changes beat its style; the header stands in for a missing style", () => {
    const own: V[] = [1001, "ACAD", 1000, "DSTYLE", 1002, "{", 1070, 271, 1070, 1, 1070, 140, 1040, 7, 1002, "}"];
    expect(says({ style: [271, 3], length: 10, dim: own })).toBe("10.0");
    expect(cap({ style: [140, 2.5], dim: own })).toBeCloseTo(7, 9);
    expect(says({ header: [9, "$DIMDEC", 70, 1], length: 10 })).toBe("10.0");
  });
  test("old files that don't record decimals: read off the drawn text", () => {
    const picture: V[] = [0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 1, "1504,68"];
    expect(says({ style: [140, 2.5], length: 1504.679, picture })).toBe("1504,68");
  });
});

describe("size and shape", () => {
  test("text height is the style's times its scale, in the file's unit", () => {
    expect(cap({ style: [40, 32, 140, 0.1875] })).toBeCloseTo(6, 9);
    expect(cap({ style: [40, 0.5, 140, 0.18], insunits: 6 })).toBeCloseTo(90, 6);
  });
  test("the drawn text wins, which also covers a scale of 0", () => {
    const picture: V[] = [0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 9, 71, 5, 1, "37"];
    const doc = load({ style: [40, 0, 140, 3, 41, 2], picture });
    expect(geo(doc).text!.height * 0.72).toBeCloseTo(9, 9);
    expect(dimOf(doc).look!.arrowSize).toBeCloseTo(6, 9);
  });
  test("arrows by block handle, by name and by tick size", () => {
    const tables: V[] = [0, "TABLE", 2, "BLOCK_RECORD", 70, 1, 0, "BLOCK_RECORD", 5, "1f", 2, "_ArchTick", 0, "ENDTAB"];
    const arrow = (style: V[], extra: Opts = {}) => dimOf(load({ style, ...extra })).look!.arrow;
    expect([arrow([342, "1F"], { tables }), arrow([5, "_OPEN30"]), arrow([5, "_DOTSMALL"]), arrow([142, 1]), arrow([])]).toEqual(["tick", "open", "dot", "tick", "filled"]);
  });
  test("text stays level or follows the line as the style says", () => {
    const angle = (tih: number) => geo(load({ style: [73, tih, 140, 1], vertical: true, length: 100 })).text!.angle;
    expect(angle(1)).toBe(0);
    expect(Math.abs(angle(0))).toBeCloseTo(Math.PI / 2, 9);
  });
  test("level text beside a vertical line clears it", () => {
    const g = geo(load({ style: [73, 1, 77, 1, 140, 3, 271, 0], vertical: true, length: 100 }));
    const w = Math.max(...[g.text!].map((t) => Math.abs(t.pos.x + 20)));
    expect(w).toBeGreaterThan(g.text!.height / 2);
  });
  test("moved text lands where it was drawn", () => {
    const doc = load({ style: [140, 2.5, 271, 0], length: 100, dim: [11, 140, 21, -30, 70, 128] });
    // The second group 70 is ignored: the first one on the record says it is an ordinary dimension.
    expect(dimOf(doc).textShift).toBeUndefined();
    const moved = importDxf(build({ style: [140, 2.5, 271, 0], length: 100, dim: [11, 140, 21, -30] }).replace("\n70\n0\n50\n0\n13", "\n70\n128\n50\n0\n13")).doc;
    expect(geo(moved).text!.pos.x).toBeCloseTo(140, 6);
    expect(geo(moved).text!.pos.y).toBeCloseTo(-30, 6);
  });
});

describe("afterwards", () => {
  const o: Opts = { style: [40, 32, 140, 0.1875, 277, 4, 271, 5, 78, 3, 5, "_ARCHTICK"], length: 37 };
  test("the look survives .tcad, our DXF and edits, and still measures live", () => {
    const doc = load(o);
    const look = dimOf(doc).look!;
    expect(dimOf(parseDocument(serializeDocument(doc)).doc).look).toEqual(look);
    const back = importDxf(exportDxf(doc, {})).doc;
    expect(dimOf(back).look).toEqual(look);
    expect(exportDxf(doc, {})).toContain(`3'-1"`);
    expect((transformEntity(dimOf(doc), translation(5, 5)) as DimensionEntity).look).toEqual(look);
    const d = dimOf(doc);
    const longer = { ...d, points: [d.points[0], { x: 49, y: 0 }] };
    expect(dimGeometry(longer, 1, dimStyleOf(doc), doc.units).text!.str).toBe(`4'-1"`);
  });
  test("a damaged look is dropped, not the dimension", () => {
    const text = serializeDocument(load(o)).replace(/"form":\s*"architectural"/, '"form": "roman"');
    expect(dimOf(parseDocument(text).doc)).not.toHaveProperty("look");
  });
  test("doc.dimStyle leaves imported dimensions alone until told otherwise", () => {
    const s = new Session(load(o));
    const run = (a: Record<string, unknown>) => {
      const r = execute(s, "doc.dimStyle", a);
      if (!r.ok) throw new Error(r.error.message);
      return r.data as Record<string, unknown>;
    };
    expect(run({ decimals: 0, unitLabel: false }).importedKeepingTheirLook).toBe(1);
    expect(geo(s.doc).text!.str).toBe(`3'-1"`);
    expect(run({ includeImported: true })).not.toHaveProperty("importedKeepingTheirLook");
    expect(geo(s.doc).text!.str).toBe("37");
    execute(s, "undo", {});
    expect(geo(s.doc).text!.str).toBe(`3'-1"`);
  });
});
