// The drawing's own dimension settings: every way in (tcad, agent), and everything that draws or saves them.
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAD_HANDLERS } from "../src/agent/cadTools";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { run } from "../src/cli/run";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { CadDocument, UnitSystem } from "../src/kernel";
import { STANDARDS, dimGeometry, dimStyleOf } from "../src/kernel/dimensions";
import { formatLength } from "../src/kernel/units";
import { useDocumentStore } from "../src/state/useDocumentStore";

const metric = (units: UnitSystem = "mm"): CadDocument => {
  const doc = newDocument();
  return { ...doc, units, layers: [{ ...doc.layers[0], scale: 50 }] };
};
const ok = (r: ReturnType<typeof execute>) => {
  if (!r.ok) throw new Error(r.error.message);
  return r.data as Record<string, unknown>;
};
const withDim = (units?: UnitSystem) => {
  const s = new Session(metric(units));
  ok(execute(s, "draw.dim", { type: "horizontal", from: [0, 0], to: [8000, 0], at: [4000, -900] }));
  return s;
};
const svg = (s: Session) => JSON.stringify(ok(execute(s, "export.svg", {})));

describe("formatting", () => {
  test("the unit label can go, on every decimal unit; feet and inches keep their marks", () => {
    const f = (mm: number, u: UnitSystem, o = {}) => formatLength(mm, u, { label: false, ...o });
    expect(f(8000, "mm", { precision: 0 })).toBe("8000");
    expect(f(8000, "m")).toBe("8.0000");
    expect(f(25.4, "inches")).toBe("1.0000");
    expect(f(304.8, "feet", { precision: 1 })).toBe("1.0");
    expect(f(304.8, "architectural")).toBe(`1'-0"`);
    expect(formatLength(8000, "mm")).toBe("8000.00 mm");
  });
  test("a drawing without settings uses its standard untouched", () => {
    expect(dimStyleOf({ standard: "ISO" })).toBe(STANDARDS.ISO);
  });
});

describe("doc.dimStyle", () => {
  test("changes the picture and the plot, in one undo step", () => {
    const s = withDim();
    expect(svg(s)).toContain("8000.00 mm");
    expect(ok(execute(s, "doc.dimStyle", { decimals: 0, unitLabel: false, textHeight: 5 }))).toMatchObject({ example: "2438", textHeight: 5 });
    expect(svg(s)).toContain(">8000<");
    ok(execute(s, "undo", {}));
    expect(s.doc.dimStyle).toBeUndefined();
    expect(svg(s)).toContain("8000.00 mm");
    ok(execute(s, "redo", {}));
    expect(svg(s)).toContain(">8000<");
  });
  test("null clears one setting, reset clears all, and no change is no undo step", () => {
    const s = withDim();
    ok(execute(s, "doc.dimStyle", { decimals: 0, arrow: "tick" }));
    ok(execute(s, "doc.dimStyle", { arrow: null }));
    expect(s.doc.dimStyle).toEqual({ decimals: 0 });
    const doc = s.doc;
    ok(execute(s, "doc.dimStyle", { decimals: 0 }));
    ok(execute(s, "doc.dimStyle", {}));
    expect(s.doc).toBe(doc);
    ok(execute(s, "doc.dimStyle", { reset: true, unitLabel: false }));
    expect(s.doc.dimStyle).toEqual({ unitLabel: false });
    ok(execute(s, "doc.dimStyle", { reset: true }));
    expect(s.doc.dimStyle).toBeUndefined();
  });
  test("bad values are refused", () => {
    const s = withDim();
    for (const a of [{ decimals: 9 }, { fraction: 3 }, { textHeight: 0 }, { arrowSize: 101 }, { arrow: "star" }]) expect(execute(s, "doc.dimStyle", a).ok).toBe(false);
    expect(s.doc.dimStyle).toBeUndefined();
  });
  test("the hit-test shape follows the text size", () => {
    const s = withDim();
    const height = () => {
      const b = ok(execute(s, "bbox", {})).bbox as { min: number[] | { y: number }; max: number[] | { y: number } };
      return JSON.stringify(b);
    };
    const before = height();
    ok(execute(s, "doc.dimStyle", { textHeight: 30 }));
    expect(height()).not.toBe(before);
  });
  test("works from the command line, undo between runs included", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dim-"));
    try {
      const f = join(dir, "a.tcad");
      const cli = async (...argv: string[]) => JSON.parse(((await run(argv)) as { stdout: string }).stdout);
      await cli("new", f, "--units", "mm");
      expect((await cli("doc.dimStyle", f, "--decimals", "0", "--unitLabel", "false")).data.example).toBe("2438");
      expect((await cli("doc.dimStyle", f, "--decimals", "null")).data.dimStyle).toEqual({ unitLabel: false });
      await cli("undo", f);
      await cli("undo", f);
      expect((await cli("doc.dimStyle", f)).data.dimStyle).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("saving", () => {
  test(".tcad keeps good settings and drops damaged ones", () => {
    const s = withDim();
    ok(execute(s, "doc.dimStyle", { decimals: 0, arrow: "dot" }));
    const text = serializeDocument(s.doc);
    expect(parseDocument(text).doc.dimStyle).toEqual({ decimals: 0, arrow: "dot" });
    expect(parseDocument(text.replace(/"decimals":\s*0/, '"decimals": "x"')).doc.dimStyle).toEqual({ arrow: "dot" });
    expect(parseDocument(serializeDocument(metric())).doc).not.toHaveProperty("dimStyle");
  });
  test("DXF carries the settings and the standard, and draws the dimension with them", () => {
    const s = withDim();
    ok(execute(s, "doc.set", { standard: "ISO" }));
    ok(execute(s, "doc.dimStyle", { decimals: 0, unitLabel: false }));
    const out = exportDxf(s.doc, s.index.ctx ?? {});
    expect(out).toContain("\r\n8000\r\n");
    const back = importDxf(out).doc;
    expect([back.standard, back.dimStyle]).toEqual(["ISO", { decimals: 0, unitLabel: false }]);
    const d = back.entities.find((e) => e.kind === "dimension")!;
    expect(d.kind === "dimension" && dimGeometry(d, 50, dimStyleOf(back), back.units).text?.str).toBe("8000");
    expect(importDxf(exportDxf(metric(), {})).doc).not.toHaveProperty("dimStyle");
  });
});

describe("agent set_document", () => {
  beforeEach(() => useDocumentStore.getState().load(metric()));
  const host = {} as Parameters<(typeof CAD_HANDLERS)[string]>[1];
  test("sets dimensions together with units in one step", () => {
    const r = CAD_HANDLERS.set_document({ units: "cm", dimensions: { decimals: 1, unitLabel: false } }, host);
    expect(r).toMatchObject({ units: "cm", dimensions: { decimals: 1, unitLabel: false } });
    useDocumentStore.getState().undo();
    expect([useDocumentStore.getState().doc.units, useDocumentStore.getState().doc.dimStyle]).toEqual(["mm", undefined]);
  });
  test("explains a bad value", () => {
    expect(() => CAD_HANDLERS.set_document({ dimensions: { decimals: -1 } }, host)).toThrow(/0 to 8/);
    expect(() => CAD_HANDLERS.set_document({ dimensions: { places: 1 } }, host)).toThrow(/places/);
  });
});
