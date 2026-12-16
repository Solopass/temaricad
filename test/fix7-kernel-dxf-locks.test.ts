// Regressions: tags kept through path/boolean edits, multi-piece walls, broadphase on tiny shapes,
// hardened DXF import, and lock/frozen enforcement in the UI state commands.
import { beforeEach, describe, expect, test } from "bun:test";
import { importDxf } from "../src/io/dxfCodec";
import { chamfer, extendTo, fillet, offsetEntity, splitAt, trimAt } from "../src/kernel/booleanOps";
import { booleanPolygons, entityAreaAndPerimeter, entityToRings, ringArea, splitAllSegments } from "../src/kernel/regionOps";
import type { CadDocument, DimensionEntity, Entity, Layer, SymbolDef } from "../src/kernel/types";
import { describeSelection } from "../src/state/inspect";
import { editDimensionText, flipSelectedDimensions } from "../src/state/dimEdit";
import { groupSelection, lockSelection, unlockSelection, ungroupSelection } from "../src/state/groups";
import { explodeSelection } from "../src/state/symbols";
import { flipDoorSwings, setWallStyle } from "../src/state/wallEdit";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import { setHost } from "../src/api/host";

const S = () => useDocumentStore.getState();
const LAYER = "layer-1";
let n = 0;
const nid = () => `t${n++}`;
const TAGS = ["a", "b"];

const line = (id: string, ax: number, ay: number, bx: number, by: number, extra: object = {}): Entity =>
  ({ id, layerId: LAYER, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, tags: TAGS, ...extra }) as Entity;

describe("tags survive path and boolean edits", () => {
  const tagged = (r: { replace: Entity[]; add: Entity[] } | null) => {
    expect(r).not.toBeNull();
    const all = [...r!.replace, ...r!.add];
    expect(all.length).toBeGreaterThan(0);
    for (const e of all) expect(e.tags).toEqual(TAGS);
  };
  test("trim, split, extend, fillet, chamfer", () => {
    const t = line("t", 0, 0, 100, 0);
    const cut = line("c", 50, -10, 50, 10);
    tagged(trimAt(t, { x: 80, y: 0 }, [cut], nid));
    tagged(splitAt(t, { x: 30, y: 0 }, nid));
    tagged(extendTo(line("e", 0, 0, 40, 0), { x: 40, y: 0 }, [line("b", 100, -50, 100, 50)]));
    tagged(fillet(line("f1", 0, 0, 100, 0), { x: 80, y: 0 }, line("f2", 0, -100, 0, 100), { x: 0, y: 80 }, 10, "both", nid));
    tagged(chamfer(line("g1", 0, 0, 100, 0), { x: 80, y: 0 }, line("g2", 0, -100, 0, 100), { x: 0, y: 80 }, { d1: 10, d2: 10 }, "both", nid));
  });
  test("offset of polygon, ellipse and spline; untagged stays clean", () => {
    const poly: Entity = { id: "p", layerId: LAYER, kind: "polygon", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], tags: TAGS } as Entity;
    tagged(offsetEntity(poly, 5, { x: 200, y: 50 }, nid));
    const ell: Entity = { id: "el", layerId: LAYER, kind: "ellipse", center: { x: 0, y: 0 }, rx: 50, ry: 30, rotation: 0, tags: TAGS } as Entity;
    tagged(offsetEntity(ell, 5, { x: 200, y: 0 }, nid));
    const spl: Entity = { id: "sp", layerId: LAYER, kind: "spline", points: [{ x: 0, y: 0 }, { x: 50, y: 40 }, { x: 100, y: 0 }], mode: "interpolated", closed: false, tags: TAGS } as Entity;
    tagged(offsetEntity(spl, 5, { x: 50, y: 100 }, nid));
    const plain = { ...spl, tags: undefined } as Entity;
    delete (plain as { tags?: unknown }).tags;
    const r = offsetEntity(plain, 5, { x: 50, y: 100 }, nid)!;
    expect("tags" in r.add[0]).toBe(false);
    const r2 = trimAt(line("u", 0, 0, 100, 0, { tags: undefined }), { x: 80, y: 0 }, [line("c", 50, -10, 50, 10)], nid)!;
    for (const e of [...r2.replace, ...r2.add]) expect("tags" in e).toBe(false);
  });
});

describe("walls with openings", () => {
  const wall: Entity = { id: "w", layerId: LAYER, kind: "wall", a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, thickness: 100, justify: "center", openings: [{ id: "o", at: 500, width: 100 }] } as Entity;
  const ctx = () => {
    const doc = newDocument();
    doc.units = "mm";
    useDocumentStore.getState().load(doc);
    useDocumentStore.getState().commit({ label: "w", ops: [{ op: "add", entity: wall, index: 0 }] });
    return useDocumentStore.getState().index.ctx;
  };
  test("area and perimeter cover both solid pieces", () => {
    const c = ctx();
    const solved = useDocumentStore.getState().doc.entities[0];
    expect(entityToRings(solved, c)!.length).toBe(2);
    const m = entityAreaAndPerimeter(solved, c)!;
    expect(m.area).toBeCloseTo(2 * 450 * 100, 3);
    expect(m.perimeter).toBeCloseTo(2 * (2 * 450 + 2 * 100), 3);
  });
  test("booleanPolygons keeps both pieces", () => {
    const c = ctx();
    const rings = entityToRings(useDocumentStore.getState().doc.entities[0], c)!;
    const out = booleanPolygons(rings, [[{ x: -1000, y: -1000 }, { x: -900, y: -1000 }, { x: -900, y: -900 }, { x: -1000, y: -900 }]], "union");
    const total = out.filter((r) => ringArea(r) > 0).reduce((s, r) => s + ringArea(r), 0);
    expect(total).toBeGreaterThan(2 * 450 * 100 + 100 * 100 - 1);
  });
});

describe("broadphase on tiny shapes", () => {
  test("crossings are found when the grid cell would be smaller than the snap distance", () => {
    const size = 9e-5;
    const segs: [{ x: number; y: number }, { x: number; y: number }][] = [
      [{ x: 0, y: size / 2 }, { x: size, y: size / 2 }],
      [{ x: size / 3, y: 0 }, { x: size / 3, y: size }],
    ];
    // Many sub-snap slivers pull the average segment length (and so the cell) far below the snap distance.
    for (let i = 0; i < 100; i++) segs.push([{ x: 0, y: 0 }, { x: 1e-7, y: 0 }]);
    // The slivers are dropped; each long segment is cut in two at the crossing.
    expect(splitAllSegments(segs).length).toBe(4);
  });
});

describe("importDxf hardening", () => {
  const dxf = (blocks: string[], ents: string[]) =>
    ["0", "SECTION", "2", "BLOCKS", ...blocks, "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", ...ents, "0", "ENDSEC", "0", "EOF"].join("\n");
  const block = (name: string, recs: string[]) => ["0", "BLOCK", "8", "0", "2", name, "10", "0", "20", "0", ...recs, "0", "ENDBLK"];
  const dim = (name: string) => ["0", "DIMENSION", "8", "0", "2", name, "70", "0"];
  const ln = ["0", "LINE", "8", "0", "10", "0", "20", "0", "11", "5", "21", "5"];
  const insert = (name: string) => ["0", "INSERT", "8", "0", "2", name, "10", "0", "20", "0"];
  const wallMarker = (skip: number) => {
    const w = JSON.stringify({ a: [0, 0], b: [100, 0], t: 10, j: "center", o: [] });
    return ["0", "POINT", "8", "0", "10", "0", "20", "0", "1001", "TEMARICAD", "1000", "role=wall", "1000", `n=${skip}`, "1000", `wall=${w}`];
  };

  test("a DIMENSION block that draws itself does not overflow the stack", () => {
    const r = importDxf(dxf(block("*D1", [...ln, ...dim("*D1")]), dim("*D1")), { units: "mm" });
    expect(r.doc.entities.filter((e) => e.kind === "line").length).toBe(1);
  });
  test("mutually recursive DIMENSION blocks terminate", () => {
    const r = importDxf(dxf([...block("*D1", [...ln, ...dim("*D2")]), ...block("*D2", [...dim("*D1")])], dim("*D1")), { units: "mm" });
    expect(r.doc.entities.length).toBe(1);
  });
  test("an unfinished wall marker does not swallow later blocks", () => {
    const r = importDxf(dxf([...block("B", [...ln, ...ln])], [...insert("B"), ...wallMarker(5)]), { units: "mm" });
    expect(r.doc.symbols?.[0]?.entities.length).toBe(2);
  });
  test("a wall marker at the end of one block does not eat the next block", () => {
    const r = importDxf(dxf([...block("A", [...wallMarker(5)]), ...block("B", [...ln, ...ln])], [...insert("A"), ...insert("B")]), { units: "mm" });
    const b = (r.doc.symbols as SymbolDef[]).find((s) => s.name === "B")!;
    expect(b.entities.length).toBe(2);
  });
  test("CIRCLE and ARC with r <= 0 are skipped", () => {
    const r = importDxf(
      dxf([], ["0", "CIRCLE", "8", "0", "10", "0", "20", "0", "40", "0", "0", "CIRCLE", "8", "0", "10", "0", "20", "0", "40", "-3", "0", "ARC", "8", "0", "10", "0", "20", "0", "40", "0", "50", "0", "51", "90", "0", "CIRCLE", "8", "0", "10", "0", "20", "0", "40", "2"]),
      { units: "mm" },
    );
    expect(r.doc.entities.map((e) => e.kind)).toEqual(["circle"]);
  });
  test("LWPOLYLINE with a non-numeric coordinate is skipped, a bad bulge becomes 0", () => {
    const bad = ["0", "LWPOLYLINE", "8", "0", "70", "0", "10", "0", "20", "0", "10", "abc", "20", "5"];
    const okBulge = ["0", "LWPOLYLINE", "8", "0", "70", "0", "10", "0", "20", "0", "42", "x", "10", "5", "20", "5"];
    const r = importDxf(dxf([], [...bad, ...okBulge]), { units: "mm" });
    expect(r.doc.entities.length).toBe(1);
    const p = r.doc.entities[0] as Extract<Entity, { kind: "polyline" }>;
    expect(p.points.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))).toBe(true);
    expect((p.bulges ?? []).every(Number.isFinite)).toBe(true);
  });
});

describe("UI state commands respect locks", () => {
  const add = (...es: Entity[]) => S().commit({ label: "add", ops: es.map((entity, i) => ({ op: "add" as const, entity, index: S().doc.entities.length + i })) });
  const setLayer = (id: string, changes: Partial<Layer>) => {
    const doc = S().doc;
    const i = doc.layers.findIndex((l) => l.id === id);
    S().commit({ label: "layer", ops: [{ op: "layer", before: doc.layers[i], after: { ...doc.layers[i], ...changes }, index: i }] });
  };
  const get = (id: string) => S().doc.entities.find((e) => e.id === id);
  const snapshot = () => JSON.stringify(S().doc.entities);
  const wallE = (id: string, extra: object = {}): Entity =>
    ({ id, layerId: LAYER, kind: "wall", a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, thickness: 100, justify: "center", openings: [{ id: `${id}o`, at: 500, width: 100 }], ...extra }) as Entity;
  const dimE = (id: string, extra: object = {}): Entity =>
    ({ id, layerId: LAYER, kind: "dimension", dimType: "aligned", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], refs: [null, null], linePoint: { x: 50, y: 20 }, ...extra }) as Entity;

  beforeEach(() => {
    const doc: CadDocument = newDocument();
    doc.units = "mm";
    doc.layers[0].scale = 1;
    S().load(doc);
  });

  test("walls: flipDoorSwings and setWallStyle skip locked entities and locked layers", () => {
    add(wallE("w1", { locked: true }), wallE("w2"));
    S().setSelection(["w1", "w2"]);
    flipDoorSwings();
    expect((get("w1") as { openings: { swingFlip?: boolean }[] }).openings[0].swingFlip).toBeUndefined();
    expect((get("w2") as { openings: { swingFlip?: boolean }[] }).openings[0].swingFlip).toBe(true);
    setWallStyle("brick");
    setWallStyle(null);
    setLayer(LAYER, { locked: true });
    const before = snapshot();
    S().setSelection(["w2"]);
    flipDoorSwings();
    setWallStyle(null);
    expect(snapshot()).toBe(before);
  });

  test("dimensions: flip and edit text skip locked ones; deleted-while-prompting is safe", async () => {
    add(dimE("d1", { locked: true }), dimE("d2"));
    S().setSelection(["d1", "d2"]);
    flipSelectedDimensions();
    expect((get("d1") as DimensionEntity).linePoint).toEqual({ x: 50, y: 20 });
    expect((get("d2") as DimensionEntity).linePoint.y).not.toBe(20);

    let answer: string | null = "X";
    setHost({ prompt: async () => { S().commit({ label: "del", ops: [{ op: "remove", entity: get("d2")!, index: S().doc.entities.findIndex((e) => e.id === "d2") }] }); return answer; } } as never);
    await editDimensionText(get("d2") as DimensionEntity);
    expect(get("d2")).toBeUndefined();
    answer = "Y";
    const locked = get("d1") as DimensionEntity;
    await editDimensionText(locked);
    expect((get("d1") as DimensionEntity).textOverride).toBeUndefined();
  });

  test("groups: group/ungroup/lock honour locks; unlock still frees entity locks", () => {
    add(line("l1", 0, 0, 10, 0, { locked: true, tags: undefined }), line("l2", 0, 5, 10, 5, { tags: undefined }), line("l3", 0, 9, 10, 9, { tags: undefined }));
    S().setSelection(["l1", "l2"]);
    groupSelection();
    expect(get("l1")!.groups).toBeUndefined();
    expect(get("l2")!.groups).toBeUndefined(); // only one editable member: no group
    S().setSelection(["l2", "l3"]);
    groupSelection();
    expect(get("l2")!.groups?.length).toBe(1);
    setLayer(LAYER, { locked: true });
    const before = snapshot();
    S().setSelection(["l2", "l3"]);
    ungroupSelection();
    lockSelection();
    unlockSelection();
    expect(snapshot()).toBe(before);
    setLayer(LAYER, { locked: false });
    unlockSelection();
    expect(get("l1")!.locked).toBeUndefined();
  });

  test("ungroup leaves a group that has a locked member", () => {
    add(line("a", 0, 0, 1, 0, { groups: ["g"], tags: undefined }), line("b", 0, 1, 1, 1, { groups: ["g"], locked: true, tags: undefined }));
    S().setSelection(["a"]);
    ungroupSelection();
    expect(get("a")!.groups).toEqual(["g"]);
  });

  test("explode skips locked instances and carries tags and groups", () => {
    const def: SymbolDef = { id: "s1", name: "S", origin: { x: 0, y: 0 }, entities: [{ id: "c", layerId: LAYER, kind: "line", a: { x: 0, y: 0 }, b: { x: 5, y: 0 } } as Entity] };
    S().commit({ label: "sym", ops: [{ op: "symbolDef", before: null, after: def, index: 0 }] });
    const inst = (id: string, extra: object = {}): Entity => ({ id, layerId: LAYER, kind: "symbol", symbolId: "s1", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, ...extra }) as Entity;
    add(inst("i1", { locked: true }), inst("i2", { tags: ["door"], groups: ["g9"] }));
    S().setSelection(["i1", "i2"]);
    explodeSelection();
    expect(get("i1")).toBeDefined();
    expect(get("i2")).toBeUndefined();
    const out = S().doc.entities.find((e) => e.kind === "line")!;
    expect(out.tags).toEqual(["door"]);
    expect(out.groups).toEqual(["g9"]);
  });

  test("describeSelection ignores locked entities", () => {
    add(line("l1", 0, 0, 10, 0, { locked: true, tags: undefined }));
    S().setSelection(["l1"]);
    expect(describeSelection()).toBeNull();
  });

  test("describeSelection commits nothing for an entity deleted while the dialog was open", () => {
    add(line("l1", 0, 0, 10, 0, { tags: undefined }));
    S().setSelection(["l1"]);
    const spec = describeSelection()!;
    S().commit({ label: "del", ops: [{ op: "remove", entity: get("l1")!, index: 0 }] });
    spec.apply({ x1: 1, y1: 1, x2: 11, y2: 1 });
    expect(S().doc.entities.length).toBe(0);
  });
});
