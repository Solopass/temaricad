// Regressions for the Pass-4 audit: arc start/end grips can't collapse an arc into a full circle,
// 2-line angular DIMENSIONs use the standard 10/20 (second line end) and 16/26 (arc point) codes,
// a patch that defines and places a symbol nesting the edited one stays out of its edit buffer,
// and explodeSelection is refused during an in-place symbol edit.
import { beforeEach, describe, expect, test } from "bun:test";
import type { ArcEntity, DimensionEntity, Entity } from "../src/kernel/types";
import { moveHandle } from "../src/kernel/handles";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { newDocument } from "../src/api/session";
import { enterSymbolEdit, editingSymbol } from "../src/state/symbolEdit";
import { nestsSymbol } from "../src/state/symbolEditOps";
import { explodeSelection, makeSymbol } from "../src/state/symbols";
import { dismissNotice, subscribeNotices, type Notice } from "../src/state/notices";
import { useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const L1 = "layer-1";

describe("arc start/end grips", () => {
  const arc: ArcEntity = { id: "a", layerId: L1, kind: "arc", center: { x: 0, y: 0 }, r: 10, start: 0, end: Math.PI / 2 };
  test("dropping the start grip on the end grip leaves the arc alone", () => {
    expect(moveHandle(arc, "start", { x: 0, y: 10 })).toBe(arc);
  });
  test("dropping the end grip on the start grip leaves the arc alone", () => {
    expect(moveHandle(arc, "end", { x: 10, y: 0 })).toBe(arc);
    expect(moveHandle(arc, "end", { x: 10, y: -1e-9 })).toBe(arc);
  });
  test("ordinary drags still move the angle", () => {
    const m = moveHandle(arc, "start", { x: -10, y: 0 }) as ArcEntity;
    expect(m.start).toBeCloseTo(Math.PI, 12);
    expect(m.end).toBe(arc.end);
    const n = moveHandle(arc, "end", { x: 0, y: -10 }) as ArcEntity;
    expect(n.end).toBeCloseTo((3 * Math.PI) / 2, 12);
  });
  test("a grip on the centre is still ignored", () => {
    expect(moveHandle(arc, "start", { x: 0, y: 0 })).toBe(arc);
  });
});

describe("DXF 2-line angular dimension group codes", () => {
  const raw = (...v: (string | number)[]) => v.map(String).join("\n");
  const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
  const file = (entities: (string | number)[]) => [section("HEADER", 9, "$INSUNITS", 70, 4), section("ENTITIES", ...entities), raw(0, "EOF")].join("\n");

  /** Group pairs of the first DIMENSION entity in a DXF string. */
  function dimGroups(dxf: string): Map<number, string[]> {
    const lines = dxf.split(/\r?\n/);
    const out = new Map<number, string[]>();
    let inDim = false;
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = +lines[i].trim();
      const val = lines[i + 1].trim();
      if (code === 0) {
        if (inDim) break;
        inDim = val === "DIMENSION";
        continue;
      }
      if (inDim) out.set(code, [...(out.get(code) ?? []), val]);
    }
    return out;
  }

  test("export writes p4 in 10/20 and the arc point in 16/26", () => {
    const doc = newDocument();
    doc.units = "mm";
    const dim: DimensionEntity = {
      id: "d",
      layerId: L1,
      kind: "dimension",
      dimType: "angular",
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }],
      refs: [null, null, null, null],
      linePoint: { x: 40, y: 40 },
    };
    doc.entities.push(dim);
    const g = dimGroups(exportDxf(doc, {}));
    expect(g.get(70)?.[0]).toBe("2");
    expect(g.get(100)).toContain("AcDb2LineAngularDimension");
    expect(+g.get(10)![0]).toBeCloseTo(0, 9);
    expect(+g.get(20)![0]).toBeCloseTo(100, 9);
    expect(+g.get(13)![0]).toBeCloseTo(0, 9);
    expect(+g.get(14)![0]).toBeCloseTo(100, 9);
    expect(+g.get(15)![0]).toBeCloseTo(0, 9);
    expect(+g.get(16)![0]).toBeCloseTo(40, 9);
    expect(+g.get(26)![0]).toBeCloseTo(40, 9);
  });

  test("import of a standard AcDb2LineAngularDimension reads 10 as p4 and 16 as the arc point", () => {
    const r = importDxf(file([0, "DIMENSION", 8, "0", 70, 2, 100, "AcDb2LineAngularDimension", 10, 0, 20, 100, 13, 0, 23, 0, 14, 100, 24, 0, 15, 0, 25, 0, 16, 40, 26, 40]));
    const d = r.doc.entities[0] as DimensionEntity;
    expect(d.kind).toBe("dimension");
    expect(d.dimType).toBe("angular");
    expect(d.points).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }]);
    expect(d.linePoint).toEqual({ x: 40, y: 40 });
  });

  test("the 3-point angular form is unchanged", () => {
    const r = importDxf(file([0, "DIMENSION", 8, "0", 70, 5, 10, 5, 20, 5, 13, 10, 23, 0, 14, 0, 24, 10, 15, 0, 25, 0]));
    const d = r.doc.entities[0] as DimensionEntity;
    expect(d.points).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 10 }]);
    expect(d.linePoint).toEqual({ x: 5, y: 5 });
  });
});

describe("in-place symbol edit", () => {
  let instA = "";
  let instA2 = "";
  beforeEach(() => {
    const d = newDocument();
    d.units = "mm";
    S().load(d);
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: "l", layerId: L1, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as Entity, index: 0 }] });
    S().setSelection(["l"]);
    const defA = makeSymbol("A")!;
    instA = S().doc.entities.find((e) => e.kind === "symbol")!.id;
    instA2 = "a2";
    S().commit({ label: "add", ops: [{ op: "add", entity: { id: instA2, layerId: L1, kind: "symbol", symbolId: defA, position: { x: 50, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity, index: S().doc.entities.length }] });
    S().setSelection([instA]);
    expect(enterSymbolEdit()).toBe(true);
  });

  test("Make Symbol of a model-space A instance keeps the new B instance out of A's buffer", () => {
    const defA = editingSymbol(S().doc)!.defId;
    S().setSelection([instA2]);
    const defB = makeSymbol("B");
    expect(defB).not.toBeNull();
    const b = S().doc.entities.find((e) => e.kind === "symbol" && e.symbolId === defB)!;
    expect(b.bufferOf).toBeUndefined();
    // B holds A; A must not hold B, or A -> B -> A is a cycle.
    expect(nestsSymbol(S().doc, defB!, defA)).toBe(true);
    expect(nestsSymbol(S().doc, defA, defB!)).toBe(false);
  });

  test("explodeSelection is refused with a notice and changes nothing", () => {
    S().setSelection([instA2]);
    let seen: Notice | null = null;
    const off = subscribeNotices((x) => (seen = x));
    const before = S().doc;
    explodeSelection();
    off();
    dismissNotice();
    expect((seen as Notice | null)?.kind).toBe("error");
    expect((seen as Notice | null)?.message).toContain("in-place symbol edit");
    expect(S().doc).toBe(before);
  });
});
