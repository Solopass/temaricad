// Second-pass audit regressions: in-place symbol editing, layer deletion, dimension associativity,
// joining curved loops, built-in symbol ids on paste, and DXF round-trip hardening.
import { beforeEach, describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument as apiDoc } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { BUILTIN_SYMBOLS } from "../src/kernel/builtinSymbols";
import { rotation, translation } from "../src/kernel/transform";
import { transformEntity } from "../src/kernel/edit";
import type { CadDocument, DimensionEntity, Entity, SymbolDef, WallEntity } from "../src/kernel/types";
import { copyEntities } from "../src/state/arrange";
import { copySelection, pasteSelection } from "../src/state/clipboard";
import { withDependents } from "../src/state/dependents";
import { addLayer, deleteLayer, moveSelectionToLayer } from "../src/state/layers";
import { joinChains } from "../src/state/modify";
import { symbolEditOp, editingSymbol } from "../src/state/symbolEditOps";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { makeSymbol } from "../src/state/symbols";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const S = () => useDocumentStore.getState();
const L1 = "layer-1";
const line = (id: string, x1: number, y1: number, x2: number, y2: number, layerId = L1): Entity => ({ id, layerId, kind: "line", a: { x: x1, y: y1 }, b: { x: x2, y: y2 } });
const add = (e: Entity) => S().commit({ label: "add", ops: [{ op: "add", entity: e, index: S().doc.entities.length }] });

beforeEach(() => {
  const d = newDocument();
  d.units = "mm";
  S().load(d);
});

/** A symbol of one line, its instance selected and open for in-place editing. */
function editSymbol() {
  add(line("a", 0, 0, 10, 0));
  S().setSelection(["a"]);
  makeSymbol("Thing");
  const inst = S().doc.entities.find((e) => e.kind === "symbol")!;
  S().setSelection([inst.id]);
  expect(enterSymbolEdit()).toBe(true);
  return { inst, def: S().doc.symbols[0] };
}

describe("in-place symbol edit", () => {
  test("deleting the layer being edited keeps the shared definition", () => {
    const { def } = editSymbol();
    addLayer();
    expect(deleteLayer(L1)).toBe(true);
    const doc = S().doc;
    expect(editingSymbol(doc)).toBeNull();
    expect(doc.entities.some((e) => e.bufferOf)).toBe(false);
    expect(doc.symbols.find((s) => s.id === def.id)!.entities.length).toBe(def.entities.length);
    expect(def.entities.length).toBeGreaterThan(0);
  });

  test("deleting a layer that holds only the edit buffers does not empty the definition", () => {
    const { inst, def } = editSymbol();
    const spare = addLayer();
    moveSelectionToLayer(spare); // the buffers are what is selected while editing
    expect(S().doc.entities.filter((e) => e.bufferOf).every((e) => e.layerId === spare)).toBe(true);
    expect(deleteLayer(spare)).toBe(true);
    const doc = S().doc;
    expect(doc.entities.some((e) => e.id === inst.id)).toBe(true);
    expect(doc.entities.some((e) => e.bufferOf)).toBe(false);
    expect(doc.symbols.find((s) => s.id === def.id)!.entities.length).toBe(def.entities.length);
  });

  test("the splice index comes from the document the op is applied to", () => {
    const { def } = editSymbol();
    const before = S().doc;
    // An earlier symbolDef op in the same patch put another definition ahead of this one.
    const other: SymbolDef = { id: "other", name: "Other", origin: { x: 0, y: 0 }, entities: [] };
    const bufs = before.entities.filter((e) => e.bufferOf);
    const moved = bufs.map((b) => (b.kind === "line" ? { ...b, b: { x: b.b.x + 5, y: b.b.y } } : b));
    const after: CadDocument = { ...before, symbols: [other, ...before.symbols], entities: before.entities.map((e) => moved.find((m) => m.id === e.id) ?? e) };
    const op = symbolEditOp(before, after, "Move");
    expect(op).not.toBeNull();
    expect(op!.op === "symbolDef" && op!.index).toBe(1);
    expect(op!.op === "symbolDef" && op!.before!.id).toBe(def.id);
  });

  test("a symbol added during the edit cannot contain the symbol being edited", () => {
    const { def } = editSymbol();
    const here = { x: 0, y: 0 };
    const wrapper: SymbolDef = { id: "wrap", name: "Wrap", origin: here, entities: [{ id: "w1", layerId: L1, kind: "symbol", symbolId: def.id, position: here, rotation: 0, scaleX: 1, scaleY: 1 }] };
    S().commit({ label: "defs", ops: [{ op: "symbolDef", before: null, after: wrapper, index: S().doc.symbols.length }] });
    const inst = (id: string, symbolId: string): Entity => ({ id, layerId: L1, kind: "symbol", symbolId, position: { x: 50, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 });
    add(inst("self", def.id));
    add(inst("via", "wrap"));
    add(line("plain", 0, 5, 3, 5));
    const get = (id: string) => S().doc.entities.find((e) => e.id === id)!;
    expect(get("self").bufferOf).toBeUndefined();
    expect(get("via").bufferOf).toBeUndefined();
    expect(get("plain").bufferOf).toBe(def.id);
    // The definition itself stayed free of itself.
    expect(JSON.stringify(S().doc.symbols.find((s) => s.id === def.id)!.entities)).not.toContain(`"symbolId":"${def.id}"`);
  });
});

describe("layer deletion", () => {
  test("a locked layer or locked object blocks it, in the UI and the API", () => {
    addLayer();
    const second = S().doc.layers[1].id;
    add(line("x", 0, 0, 5, 0));
    S().commit({ label: "lock", ops: [{ op: "layer", before: S().doc.layers[0], after: { ...S().doc.layers[0], locked: true }, index: 0 }] });
    expect(deleteLayer(L1)).toBe(false);
    expect(S().doc.layers.some((l) => l.id === L1)).toBe(true);
    S().commit({ label: "unlock", ops: [{ op: "layer", before: S().doc.layers[0], after: { ...S().doc.layers[0], locked: false }, index: 0 }] });
    const x = S().doc.entities.find((e) => e.id === "x")!;
    S().commit({ label: "lock obj", ops: [{ op: "replace", before: x, after: { ...x, locked: true } as Entity }] });
    expect(deleteLayer(L1)).toBe(false);
    expect(S().doc.entities.some((e) => e.id === "x")).toBe(true);

    const s = new Session(apiDoc());
    execute(s, "layer.add", { name: "Two" });
    execute(s, "draw.line", { from: [0, 0], to: [5, 0] });
    const first = s.doc.layers[0].id;
    execute(s, "layer.set", { layer: first, locked: true });
    expect(execute(s, "layer.delete", { layer: first })).toMatchObject({ ok: false, error: { code: "locked" } });
    expect(second).toBeTruthy();
  });

  test("deleting a layer drops its per-viewport overrides in the same undo step; purge does too", () => {
    addLayer();
    const [first, second] = S().doc.layers.map((l) => l.id);
    const layouts = [{ id: "lo", name: "L", viewports: [{ id: "vp", x: 0, y: 0, w: 10, h: 10, cx: 0, cy: 0, scale: 1, layerOverrides: { [first]: { frozen: true as const }, [second]: { frozen: true as const } } }] }];
    S().commit({ label: "layouts", ops: [{ op: "docProps", before: { layouts: undefined }, after: { layouts } }] });
    expect(deleteLayer(first)).toBe(true);
    expect(S().doc.layouts![0].viewports[0].layerOverrides).toEqual({ [second]: { frozen: true } });
    S().undo();
    expect(S().doc.layers.some((l) => l.id === first)).toBe(true);
    expect(Object.keys(S().doc.layouts![0].viewports[0].layerOverrides!)).toHaveLength(2);

    const s = new Session(apiDoc());
    execute(s, "layer.add", { name: "Spare" });
    const spare = s.doc.layers.find((l) => l.name === "Spare")!.id;
    s.commit({ label: "layouts", ops: [{ op: "docProps", before: { layouts: undefined }, after: { layouts: [{ id: "lo", name: "L", viewports: [{ id: "vp", x: 0, y: 0, w: 10, h: 10, cx: 0, cy: 0, scale: 1, layerOverrides: { [spare]: { frozen: true } } }] }] } }] });
    execute(s, "layer.active", { layer: s.doc.layers[0].id });
    expect(execute(s, "purge", { symbols: false })).toMatchObject({ ok: true });
    expect(s.doc.layers.some((l) => l.id === spare)).toBe(false);
    expect(s.doc.layouts![0].viewports[0].layerOverrides).toBeUndefined();
  });
});

describe("dimension associativity", () => {
  test("equal-valued but distinct transforms still count as one transform", () => {
    const l1 = line("l1", 0, 0, 100, 0);
    const l2 = line("l2", 0, 50, 100, 50);
    const dim: DimensionEntity = {
      id: "d",
      layerId: L1,
      kind: "dimension",
      dimType: "aligned",
      points: [{ x: 100, y: 0 }, { x: 100, y: 50 }],
      refs: [{ entityId: "l1", handle: "b" }, { entityId: "l2", handle: "b" }],
      linePoint: { x: 130, y: 25 },
      textShift: { x: 10, y: 0 },
    };
    const doc: CadDocument = { ...newDocument(), entities: [l1, l2, dim] };
    const move = (e: Entity) => {
      const T = rotation(Math.PI / 2); // a new object per entity, like alignSelection and stretchPatch make
      return { op: "replace" as const, before: e, after: transformEntity(e, T), transform: T };
    };
    const full = withDependents(doc, { label: "rotate", ops: [move(l1), move(l2)] });
    const d = full.ops.find((o) => o.op === "replace" && o.after.id === "d") as { after: DimensionEntity };
    // The text offset rotates with the geometry: (10, 0) -> (0, 10).
    expect(d.after.textShift!.x).toBeCloseTo(0, 6);
    expect(d.after.textShift!.y).toBeCloseTo(10, 6);
    expect(d.after.linePoint.x).toBeCloseTo(-25, 6);
    expect(d.after.linePoint.y).toBeCloseTo(130, 6);
    expect(translation(1, 1)).not.toBe(translation(1, 1));
  });
});

describe("joinChains", () => {
  test("two semicircles meeting end to end close into a 2-vertex curved polyline", () => {
    const semi = (id: string, a: [number, number], b: [number, number]): Entity => ({ id, layerId: L1, kind: "polyline", points: [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }], closed: false, bulges: [1] });
    const r = joinChains([semi("s1", [0, 0], [10, 0]), semi("s2", [10, 0], [0, 0])])!;
    expect(r.add).toHaveLength(1);
    const p = r.add[0] as Extract<Entity, { kind: "polyline" }>;
    expect(p.closed).toBe(true);
    expect(p.points).toHaveLength(2);
    expect(p.bulges).toEqual([1, 1]);
  });
  test("two straight segments out and back still do not close", () => {
    const seg = (id: string, a: [number, number], b: [number, number]) => line(id, a[0], a[1], b[0], b[1]);
    const r = joinChains([seg("a", [0, 0], [10, 0]), seg("b", [10, 0], [0, 0])])!;
    expect((r.add[0] as Extract<Entity, { kind: "polyline" }>).closed).not.toBe(true);
  });
});

describe("paste", () => {
  test("a modified symbol that reuses a built-in id gets a fresh id", () => {
    const builtin = BUILTIN_SYMBOLS[0];
    expect(S().doc.symbols.some((s) => s.id === builtin.id)).toBe(false);
    const modified: SymbolDef = { ...builtin, entities: [{ id: "m1", layerId: "", kind: "line", a: { x: 0, y: 0 }, b: { x: 99, y: 1 } }] };
    S().commit({ label: "defs", ops: [{ op: "symbolDef", before: null, after: modified, index: 0 }] });
    add({ id: "inst", layerId: L1, kind: "symbol", symbolId: builtin.id, position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 });
    S().setSelection(["inst"]);
    copySelection();
    // A drawing that does not have it (the built-in is not in its symbol list either).
    const fresh = newDocument();
    fresh.units = "mm";
    S().load(fresh);
    expect(pasteSelection()).toBe(true);
    const pasted = S().doc.entities.find((e) => e.kind === "symbol")! as Extract<Entity, { kind: "symbol" }>;
    expect(pasted.symbolId).not.toBe(builtin.id);
    const def = S().doc.symbols.find((s) => s.id === pasted.symbolId)!;
    expect(JSON.stringify(def.entities)).toContain("99");
    expect(S().doc.symbols.some((s) => s.id === builtin.id && JSON.stringify(s.entities).includes("99"))).toBe(false);
  });
});

describe("dimension refs on copy (checked, no fix needed)", () => {
  const dim = (refs: DimensionEntity["refs"]): DimensionEntity => ({ id: "d", layerId: L1, kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], refs, linePoint: { x: 5, y: 5 } });
  test("refs follow copied entities and are dropped for ones not copied", () => {
    let n = 0;
    const idFn = () => `c${n++}`;
    const both = copyEntities([line("l", 0, 0, 10, 0), dim([{ entityId: "l", handle: "a" }, { entityId: "gone", handle: "b" }])], translation(5, 5), idFn);
    expect((both[1] as DimensionEntity).refs).toEqual([{ entityId: both[0].id, handle: "a" }, null]);
    const alone = copyEntities([dim([{ entityId: "l", handle: "a" }, null])], translation(5, 5));
    expect((alone[0] as DimensionEntity).refs).toEqual([null, null]);
  });
});

// ---------------------------------------------------------------- DXF

const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
const file = (blocks: (string | number)[] | null, entities: (string | number)[]) => [section("HEADER", 9, "$INSUNITS", 70, 4), blocks ? section("BLOCKS", ...blocks) : "", section("ENTITIES", ...entities), raw(0, "EOF")].filter(Boolean).join("\n");
const xdata = (...tags: string[]) => [1001, "TEMARICAD", ...tags.flatMap((t) => [1000, t])];

describe("DXF import hardening", () => {
  test("block names are case-insensitive and tags inside blocks survive", () => {
    const r = importDxf(
      file([0, "BLOCK", 8, "0", 2, "Door", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 5, 21, 0, ...xdata("tags=a,b"), 0, "ENDBLK"], [0, "INSERT", 8, "0", 2, "DOOR", 10, 0, 20, 0, 0, "INSERT", 8, "0", 2, "door", 10, 9, 20, 0]),
      { units: "mm" },
    );
    expect(r.warnings.join(" ")).not.toContain("missing");
    expect(r.doc.entities.filter((e) => e.kind === "symbol")).toHaveLength(2);
    expect(r.doc.symbols).toHaveLength(1);
    expect(r.doc.symbols[0].name).toBe("Door");
    expect(r.doc.symbols[0].entities[0].tags).toEqual(["a", "b"]);
  });

  test("a POLYLINE or INSERT missing its SEQEND does not steal later records", () => {
    const r = importDxf(
      file(null, [0, "POLYLINE", 8, "0", 66, 1, 0, "VERTEX", 8, "0", 10, 0, 20, 0, 0, "VERTEX", 8, "0", 10, 5, 20, 0, 0, "VERTEX", 8, "0", 10, 5, 20, 5, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 1, 0, "VERTEX", 8, "0", 10, 99, 20, 99]),
      { units: "mm" },
    );
    const poly = r.doc.entities.find((e) => e.kind === "polyline") as Extract<Entity, { kind: "polyline" }>;
    expect(poly.points).toHaveLength(3);
    expect(r.doc.entities.some((e) => e.kind === "line")).toBe(true);
    const ins = importDxf(
      file([0, "BLOCK", 8, "0", 2, "B", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0, 0, "ENDBLK"], [0, "INSERT", 8, "0", 2, "B", 66, 1, 10, 0, 20, 0, 0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 2, 1, "keep", 0, "ATTRIB", 8, "0", 10, 0, 20, 0, 40, 2, 1, "stray"]),
      { units: "mm" },
    );
    expect(ins.doc.entities.filter((e) => e.kind === "text").map((e) => (e as Extract<Entity, { kind: "text" }>).text)).toEqual(["keep"]);
  });

  test("an ATTRIB carrying a room marker does not leak a skip count into later records", () => {
    const room = JSON.stringify({ nm: "A", sd: [1, 1], sa: 1, tx: "A" });
    const r = importDxf(
      file(
        [0, "BLOCK", 8, "0", 2, "B", 70, 0, 10, 0, 20, 0, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0, 0, "ENDBLK"],
        [0, "INSERT", 8, "0", 2, "B", 66, 1, 10, 0, 20, 0, 0, "ATTRIB", 8, "0", 10, 0, 20, 0, 40, 2, 1, "A", ...xdata("role=room", "n=3", `room=${room}`), 0, "SEQEND", 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 1, 21, 1, 0, "LINE", 8, "0", 10, 0, 20, 0, 11, 2, 21, 2],
      ),
      { units: "mm" },
    );
    expect(r.doc.entities.filter((e) => e.kind === "line")).toHaveLength(2);
  });

  test("MLEADER with text height group 140 = 0 gets a positive height", () => {
    const r = importDxf(file(null, [0, "MLEADER", 8, "0", 304, "LEADER_LINE{", 10, 0, 20, 0, 10, 10, 20, 10, 305, "}", 304, "Hello", 12, 0, 22, 0, 140, 0]), { units: "mm" });
    const t = r.doc.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.height).toBeGreaterThan(0);
  });

  test("HATCH: unknown pattern falls back to ansi31, flag 70 = 1 is solid", () => {
    const hatch = (name: string, solid: number) => [0, "HATCH", 8, "0", 2, name, 70, solid, 91, 1, 92, 3, 72, 0, 73, 1, 93, 3, 10, 0, 20, 0, 10, 10, 20, 0, 10, 10, 20, 10, 97, 0, 75, 0, 76, 1, 98, 1, 10, 0, 20, 0];
    const fill = (name: string, solid: number) => importDxf(file(null, hatch(name, solid)), { units: "mm" }).doc.entities[0].style?.fill;
    expect(fill("AR-B816C", 0)).toBe("ansi31");
    expect(fill("ANSI31", 0)).toBe("ansi31");
    expect(fill("CROSSHATCH", 0)).toBe("crosshatch");
    expect(fill("USER_DEFINED", 1)).toBe("solid");
    expect(fill("SOLID", 0)).toBe("solid");
  });
});

describe("DXF wall round trip", () => {
  const wallDoc = (extra: Partial<WallEntity> = {}) => {
    const d = newDocument();
    d.units = "mm";
    const custom: SymbolDef = { id: "my-door", name: "My Door", origin: { x: 0, y: 0 }, entities: [{ id: "c1", layerId: d.layers[0].id, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 5 } }] };
    d.symbols = [custom];
    d.entities = [
      {
        id: "w",
        layerId: d.layers[0].id,
        kind: "wall",
        a: { x: 0, y: 0 },
        b: { x: 4000, y: 0 },
        thickness: 200,
        justify: "center",
        openings: [
          { id: "o1", at: 1000, width: 900, symbolId: "my-door" },
          { id: "o2", at: 3000, width: 900, symbolId: "builtin:door-single" },
        ],
        ...extra,
      } as WallEntity,
    ];
    return d;
  };
  const walls = (r: ReturnType<typeof importDxf>) => r.doc.entities.filter((e): e is WallEntity => e.kind === "wall");

  test("custom opening symbols survive with their block definition", () => {
    const back = importDxf(exportDxf(wallDoc(), {}));
    const w = walls(back)[0];
    const custom = w.openings!.find((o) => o.at === 1000)!;
    expect(custom.symbolId).toBeTruthy();
    expect(back.doc.symbols.some((s) => s.id === custom.symbolId && s.name.toUpperCase().replace(" ", "_") === "MY_DOOR")).toBe(true);
    expect(w.openings!.find((o) => o.at === 3000)!.symbolId).toBe("builtin:door-single");
  });

  test("a malformed st in the wall= XDATA is sanitized", () => {
    const dxf = exportDxf(wallDoc({ style: { penWeight: 0.5, color: "#ff0000" } }), {});
    const bad = (st: unknown) => {
      const ls = dxf.split("\r\n");
      const out: string[] = [];
      let payload = "";
      for (let i = 0; i < ls.length; i += 2) {
        if (ls[i] === "1000" && ls[i + 1].startsWith("wall=")) payload += ls[i + 1].slice(5);
        else out.push(ls[i], ls[i + 1]);
      }
      const j = JSON.parse(payload);
      j.st = st;
      const at = out.findIndex((x, i) => i % 2 === 0 && x === "1000" && out[i + 1] === "role=wall");
      out.splice(at + 4, 0, "1000", `wall=${JSON.stringify(j)}`);
      return out.join("\r\n");
    };
    const style = (st: unknown) => walls(importDxf(bad(st)))[0]?.style;
    expect(style("junk")).toBeUndefined();
    expect(style([1, 2])).toBeUndefined();
    expect(style({ penWeight: -1, fillScale: 0, color: 5, dash: {}, fill: "nope", startEnding: "bogus", endEnding: "dot" })).toEqual({ endEnding: "dot" });
    expect(style({ penWeight: 0.5, color: "#ff0000", fill: "ansi31" })).toEqual({ penWeight: 0.5, color: "#ff0000", fill: "ansi31" });
    expect(walls(importDxf(bad("junk")))).toHaveLength(1);
  });

  test("assembly layer thicknesses are written and read in the file's units", () => {
    const d = wallDoc({ assembly: { name: "A", layers: [{ name: "x", thickness: 100 }, { name: "y", thickness: 100 }] } });
    // Written: in an inch drawing the marker's wall thickness and its layers use the same unit.
    d.units = "inches";
    const dxf = exportDxf(d, {});
    const ls = dxf.split("\r\n");
    let payload = "";
    for (let i = 0; i < ls.length; i += 2) if (ls[i] === "1000" && ls[i + 1].startsWith("wall=")) payload += ls[i + 1].slice(5);
    const j = JSON.parse(payload) as { t: number; as: { layers: { thickness: number }[] } };
    expect(j.t).toBeCloseTo(200 / 25.4, 6);
    expect(j.as.layers.reduce((s, l) => s + l.thickness, 0)).toBeCloseTo(j.t, 6);
    // Read: the same numbers in a file that says inches come back in mm.
    const w = walls(importDxf(dxf))[0];
    expect(w.thickness).toBeCloseTo(200, 6);
    expect(w.assembly!.layers.reduce((s, l) => s + l.thickness, 0)).toBeCloseTo(w.thickness, 6);
    const asMm = walls(importDxf(exportDxf(wallDoc({ assembly: { name: "A", layers: [{ name: "x", thickness: 100 }, { name: "y", thickness: 100 }] } }), {}).replace("$INSUNITS\r\n70\r\n4", "$INSUNITS\r\n70\r\n1")))[0];
    expect(asMm.thickness).toBeCloseTo(200 * 25.4, 6);
    expect(asMm.assembly!.layers.map((l) => l.thickness)).toEqual([100 * 25.4, 100 * 25.4]);
  });
});
