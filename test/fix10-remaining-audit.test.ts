import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { storeSession } from "../src/state/storeSession";
import { importDxf } from "../src/io/dxfCodec";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

describe("API copy / array limits", () => {
  const setup = (n: number) => {
    const s = storeSession;
    useDocumentStore.getState().load(newDocument());
    for (let i = 0; i < n; i++) execute(s, "draw.line", { id: `l${i}`, from: [0, 0], to: [10, 0] });
    return s;
  };
  test("copy, array.linear and array.polar refuse count * selection above MAX_ARRAY", () => {
    const s = setup(11);
    const ids = Array.from({ length: 11 }, (_, i) => `l${i}`);
    expect(execute(s, "copy", { ids, by: [1, 1], count: 1000 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "array.linear", { ids, by: [1, 1], count: 1000 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(execute(s, "array.polar", { ids, center: [0, 0], count: 1000 })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(useDocumentStore.getState().doc.entities).toHaveLength(11);
    expect(execute(s, "copy", { ids, by: [1, 1], count: 2 })).toMatchObject({ ok: true });
  });
});

describe("writeDrawing guard", () => {
  test("load() bumps loadSeq; edits do not", () => {
    const st = useDocumentStore.getState();
    const a = st.loadSeq;
    st.load(newDocument());
    const b = useDocumentStore.getState().loadSeq;
    expect(b).toBe(a + 1);
    useDocumentStore.getState().setUnits(useDocumentStore.getState().doc.units === "mm" ? "cm" : "mm");
    expect(useDocumentStore.getState().loadSeq).toBe(b);
  });
});

describe("DXF wallSkip scoping", () => {
  test("a wall record inside an anonymous DIMENSION block does not swallow later top-level entities", () => {
    const w = JSON.stringify({ a: [0, 0], b: [1000, 0], t: 200, j: "center", o: [] });
    const r = (...p: (string | number)[]) => p.map(String).join("\n");
    const dxf = [
      r(0, "SECTION", 2, "BLOCKS"),
      r(0, "BLOCK", 2, "*D1", 8, "0", 10, 0, 20, 0),
      r(0, "POINT", 8, "0", 10, 0, 20, 0, 1001, "TEMARICAD", 1000, "role=wall", 1000, "n=5", 1000, `wall=${w}`),
      r(0, "ENDBLK"),
      r(0, "ENDSEC"),
      r(0, "SECTION", 2, "ENTITIES"),
      r(0, "DIMENSION", 8, "0", 2, "*D1", 70, 0),
      r(0, "LINE", 8, "0", 10, 0, 20, 0, 11, 5, 21, 5),
      r(0, "ENDSEC"),
      r(0, "EOF"),
    ].join("\n") + "\n";
    const out = importDxf(dxf, { units: "mm" });
    expect(out.doc.entities.some((e) => e.kind === "line")).toBe(true);
  });
});
