// Second-pass audit: inward ellipse offset, collapsed-arc offsets, angle chamfer with d1 = 0,
// MTEXT \X and escaped \U+, DXF merge symbol names and symbol-edit guard.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Entity, LineEntity, PolylineEntity } from "../src/kernel/types";
import { chamfer, offsetEntity } from "../src/kernel/booleanOps";
import { importDxf } from "../src/io/dxfCodec";
import { mergeDxfPatch } from "../src/state/dxfMerge";
import { Session } from "../src/api/session";
import { execute } from "../src/api/commands";
import { enterSymbolEdit, editingSymbol } from "../src/state/symbolEdit";
import { makeSymbol } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { importDxfIntoDrawing } from "../src/state/fileCommands";
import { dismissNotice, subscribeNotices, type Notice } from "../src/state/notices";

let n = 0;
const nid = () => `n${n++}`;
const L1 = "layer-1";
const S = () => useDocumentStore.getState();

describe("offsetEntity ellipse", () => {
  const ell = { id: "e", layerId: L1, kind: "ellipse", center: { x: 0, y: 0 }, rx: 10, ry: 4, rotation: 0 } as Entity;
  test("inward past the smaller semi-axis gives nothing", () => {
    expect(offsetEntity(ell, 4, { x: 0, y: 0 }, nid)).toBeNull();
    expect(offsetEntity(ell, 6, { x: 1, y: 0 }, nid)).toBeNull();
  });
  test("inward by less, and outward by more, still work", () => {
    expect(offsetEntity(ell, 2, { x: 0, y: 0 }, nid)).not.toBeNull();
    expect(offsetEntity(ell, 6, { x: 0, y: 50 }, nid)).not.toBeNull();
  });
});

describe("offsetPath with a collapsed arc", () => {
  test("the segment before a dropped arc stays on its own offset line", () => {
    const e = { id: "p", layerId: L1, kind: "polyline", points: [{ x: 13.3, y: 8.9 }, { x: 13.1, y: 17.7 }, { x: 16, y: 13.4 }, { x: 10.2, y: 10.2 }], bulges: [0, 0.28, 0], closed: false } as PolylineEntity;
    const r = offsetEntity(e, 2.5, { x: 5.27, y: 7.72 }, nid)!;
    const p = r.add[0] as PolylineEntity;
    // The first original segment runs (13.3, 8.9) -> (13.1, 17.7); its offset copy must stay parallel to it, 2.5 away.
    const [a, b] = p.points;
    const u = { x: -0.2, y: 8.8 };
    const len = Math.hypot(u.x, u.y);
    const crossAB = (b.x - a.x) * u.y - (b.y - a.y) * u.x;
    expect(Math.abs(crossAB) / len).toBeLessThan(1e-6);
    const off = Math.abs((a.x - 13.3) * u.y - (a.y - 8.9) * u.x) / len;
    expect(off).toBeCloseTo(2.5, 6);
  });
});

describe("chamfer by angle with d1 = 0", () => {
  test("makes a sharp corner, same as d1 = d2 = 0", () => {
    const l1: LineEntity = { id: "a", layerId: L1, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
    const l2: LineEntity = { id: "b", layerId: L1, kind: "line", a: { x: 12, y: 2 }, b: { x: 12, y: 10 } };
    const byAngle = chamfer(l1, { x: 5, y: 0 }, l2, { x: 12, y: 5 }, { d1: 0, angle: Math.PI / 4 }, "both", nid);
    const byDist = chamfer(l1, { x: 5, y: 0 }, l2, { x: 12, y: 5 }, { d1: 0, d2: 0 }, "both", nid);
    expect(byAngle).not.toBeNull();
    const ends = (r: typeof byAngle) => r!.replace.map((x) => [(x as LineEntity).a, (x as LineEntity).b]);
    expect(ends(byAngle)).toEqual(ends(byDist));
    expect(byAngle!.add).toHaveLength(0);
  });
});

describe("MTEXT codes", () => {
  const raw = (...v: (string | number)[]) => v.map(String).join("\n");
  const mtext = (s: string) =>
    importDxf(raw(0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 2.5, 1, s, 0, "ENDSEC", 0, "EOF")).doc.entities.find((e) => e.kind === "text") as { text: string } | undefined;
  test("\\X starts a new line instead of a literal X", () => {
    expect(mtext("12.5\\Xtyp")!.text).toBe("12.5\ntyp");
  });
  test("an escaped backslash before U+ stays literal", () => {
    expect(mtext("a\\\\U+00B0b")!.text).toBe("a\\U+00B0b");
  });
  test("\\U+ and %% codes still decode", () => {
    expect(mtext("45\\U+00B0 %%p1 %%c8 %%d 100%%%")!.text).toBe("45° ±1 ⌀8 ° 100%");
  });
});

describe("mergeDxfPatch symbol names", () => {
  test("imported blocks never reuse a drawing's symbol name", () => {
    const doc = newDocument();
    doc.symbols = [{ id: "s1", name: "Door", origin: { x: 0, y: 0 }, entities: [] } as never, { id: "s2", name: "door (2)", origin: { x: 0, y: 0 }, entities: [] } as never];
    const imported = newDocument();
    imported.symbols = [
      { id: "i1", name: "DOOR", origin: { x: 0, y: 0 }, entities: [] } as never,
      { id: "i2", name: "Window", origin: { x: 0, y: 0 }, entities: [] } as never,
    ];
    const m = mergeDxfPatch(doc, imported, "x");
    const names = m.patch.ops.flatMap((o) => (o.op === "symbolDef" && o.after ? [o.after.name] : []));
    // "Window" is a built-in symbol name, so it is taken too.
    expect(names).toEqual(["DOOR (3)", "Window (2)"]);
  });
});

describe("DXF merge during an in-place symbol edit", () => {
  const SAMPLE = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "5", "21", "5", "0", "ENDSEC", "0", "EOF"].join("\n");
  beforeEach(() => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "a", layerId: L1, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } }, index: 0 }] });
    S().setSelection(["a"]);
    makeSymbol("Thing");
    S().setSelection([S().doc.entities.find((e) => e.kind === "symbol")!.id]);
    expect(enterSymbolEdit()).toBe(true);
  });
  test("import.dxf merge is refused and changes nothing", () => {
    const s = new Session(S().doc);
    const before = JSON.stringify(s.doc);
    const r = execute(s, "import.dxf", { text: SAMPLE, merge: true });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(s.doc)).toBe(before);
    expect(s.doc.symbols[0].entities).toHaveLength(1);
  });
  test("File > Import DXF into Drawing refuses before asking for a file", async () => {
    let seen: Notice | null = null;
    const off = subscribeNotices((x) => (seen = x));
    const before = S().doc;
    await importDxfIntoDrawing();
    off();
    dismissNotice();
    expect((seen as Notice | null)?.kind).toBe("error");
    expect((seen as Notice | null)?.message).toContain("symbol edit");
    expect(S().doc).toBe(before);
    expect(editingSymbol(S().doc)).not.toBeNull();
  });
});
