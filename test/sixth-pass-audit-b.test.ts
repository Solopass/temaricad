// Regressions for the sixth-pass audit (headless): 360.00° wrap in formatAngle, unknown fill names
// in .tcad / DXF, edited built-in wall-opening symbols in DXF, purge --zeroLength and the symbol
// edit buffer, and no-op undo steps in rotate/scale, wall style and dimension text.
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import type { CadDocument, DimensionEntity, Entity, SymbolDef } from "../src/kernel/types";
import { formatAngle } from "../src/kernel/units";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { entityOk } from "../src/io/nativeJson";
import { rotateSelection, scaleSelection } from "../src/state/arrange";
import { editDimensionText } from "../src/state/dimEdit";
import { setHost } from "../src/api/host";
import { newDocument as newStoreDoc, useDocumentStore } from "../src/state/useDocumentStore";
import { setWallStyle } from "../src/state/wallEdit";

const S = () => useDocumentStore.getState();
const line = (id: string, extra: object = {}) => ({ id, layerId: "L", kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ...extra }) as unknown as Entity;

function storeDoc(...ents: Entity[]): CadDocument {
  const d = newStoreDoc();
  d.units = "mm";
  for (const e of ents) d.entities.push({ ...e, layerId: d.layers[0].id } as Entity);
  S().load(d);
  return S().doc;
}

describe("1. formatAngle wraps a value that rounds up to 360", () => {
  test("just under a full turn shows 0.00°", () => {
    expect(formatAngle(2 * Math.PI - 1e-7, 2)).toBe("0.00°");
    expect(formatAngle(-1e-7, 2)).toBe("0.00°");
    expect(formatAngle(Math.PI / 2, 2)).toBe("90.00°");
    expect(formatAngle(2 * Math.PI - 1e-7, 0)).toBe("0°");
  });
});

describe("2. style.fill must be a known pattern", () => {
  test(".tcad validation drops an unknown fill and keeps a known one", () => {
    const bad = line("a", { style: { fill: "nonsense", color: "#ff0000" } }) as Entity & { style: Record<string, unknown> };
    expect(entityOk(bad)).toBe(true);
    expect(bad.style.fill).toBeUndefined();
    expect(bad.style.color).toBe("#ff0000");
    const good = line("b", { style: { fill: "ansi31" } }) as Entity & { style: Record<string, unknown> };
    entityOk(good);
    expect(good.style.fill).toBe("ansi31");
  });

  test("DXF import ignores an unknown fill= tag and export writes no hatch for one", () => {
    const d = newDocument();
    const L = d.layers[0].id;
    d.entities.push({ id: "p", layerId: L, kind: "circle", center: { x: 0, y: 0 }, r: 10, style: { fill: "nonsense" } } as unknown as Entity);
    const dxf = exportDxf(d, {});
    expect(dxf).not.toContain("\nHATCH\n");
    // A hand-written tag must not come back as a fill either.
    const tagged = dxf.replace("fill=nonsense", "fill=bogus");
    const back = importDxf(tagged).doc.entities;
    for (const e of back) expect(e.style?.fill).toBeUndefined();
  });
});

describe("3. edited built-in wall-opening symbols survive a DXF round trip", () => {
  const door = BUILTIN_SYMBOLS.find((b) => b.id === "builtin:door-single")!;
  function wallDoc(symbols: SymbolDef[]) {
    const d = newDocument();
    d.units = "mm";
    d.symbols.push(...symbols);
    d.entities.push({ id: "w", layerId: d.layers[0].id, kind: "wall", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 200, justify: "center", openings: [{ id: "o", at: 2000, width: 900, symbolId: door.id }] } as Entity);
    return d;
  }
  const openingSym = (d: CadDocument) => (d.entities.find((e) => e.kind === "wall") as Extract<Entity, { kind: "wall" }>).openings![0].symbolId;

  test("an unedited built-in keeps its builtin: id", () => {
    expect(openingSym(importDxf(exportDxf(wallDoc([]), {})).doc)).toBe(door.id);
    // An untouched copy in the drawing counts as unedited too.
    expect(openingSym(importDxf(exportDxf(wallDoc([structuredClone(door)]), {})).doc)).toBe(door.id);
  });

  test("an edited copy is written as its block, so the geometry comes back", () => {
    const edited: SymbolDef = { ...structuredClone(door), entities: [...structuredClone(door.entities), { id: "extra", layerId: "", kind: "line", a: { x: 0, y: 0 }, b: { x: 123, y: 456 } } as unknown as Entity] };
    const back = importDxf(exportDxf(wallDoc([edited]), {})).doc;
    const id = openingSym(back);
    expect(id).toBeDefined();
    expect(id).not.toBe(door.id);
    const sym = back.symbols.find((s) => s.id === id)!;
    expect(sym.entities.length).toBe(edited.entities.length);
  });
});

describe("4. purge --zeroLength leaves the symbol edit buffer alone", () => {
  test("a zero-length buffer line is not removed", () => {
    const s = new Session(newDocument());
    const L = s.doc.layers[0].id;
    const z = { layerId: L, kind: "line", a: { x: 1, y: 1 }, b: { x: 1, y: 1 } };
    s.commit({ label: "add", ops: [
      { op: "add", entity: { id: "buf", ...z, bufferOf: "sym" } as Entity, index: 0 },
      { op: "add", entity: { id: "plain", ...z } as Entity, index: 1 },
    ] });
    const r = execute(s, "purge", { zeroLength: true, symbols: false, layers: false }) as { ok: true; data: { removedEntities: string[] } };
    expect(r.ok).toBe(true);
    expect(r.data.removedEntities).toEqual(["plain"]);
    expect(s.doc.entities.some((e) => e.id === "buf")).toBe(true);
  });
});

describe("5. no-op UI edits add no undo step", () => {
  test("rotate by 0/360 and scale by 1 do nothing", () => {
    storeDoc(line("a"));
    S().setSelection(["a"]);
    const n = S().undoStack.length;
    rotateSelection(0, { x: 0, y: 0 });
    rotateSelection(360, { x: 0, y: 0 });
    rotateSelection(Number.NaN, { x: 0, y: 0 });
    scaleSelection(1, { x: 0, y: 0 });
    scaleSelection(0, { x: 0, y: 0 });
    scaleSelection(-2, { x: 0, y: 0 });
    expect(S().undoStack.length).toBe(n);
    rotateSelection(90, { x: 0, y: 0 });
    expect(S().undoStack.length).toBe(n + 1);
  });

  test("setting a wall's current style again does nothing", () => {
    storeDoc({ id: "w", layerId: "", kind: "wall", a: { x: 0, y: 0 }, b: { x: 3000, y: 0 }, thickness: 200, justify: "center" } as Entity);
    S().setSelection(["w"]);
    const n = S().undoStack.length;
    setWallStyle(null);
    expect(S().undoStack.length).toBe(n);
  });

  test("dimension text: same text is a no-op and clearing drops the override", async () => {
    const dim = { id: "d", layerId: "", kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], refs: [null, null], linePoint: { x: 50, y: 10 }, textOverride: "X" } as unknown as DimensionEntity;
    storeDoc(dim);
    S().setSelection(["d"]);
    const answers: (string | null)[] = ["X", ""];
    const restore = setHost({ prompt: async () => answers.shift() ?? null } as never);
    const n = S().undoStack.length;
    await editDimensionText();
    expect(S().undoStack.length).toBe(n);
    await editDimensionText();
    expect(S().undoStack.length).toBe(n + 1);
    const after = S().doc.entities.find((e) => e.id === "d") as DimensionEntity;
    expect("textOverride" in after).toBe(false);
    restore();
  });
});
