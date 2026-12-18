// Regressions for the eleventh audit pass: zero-length grip drags, polyline extend end choice and
// duplicate vertices, tag sanitizing, PDF/SVG number formatting, DXF HATCH/XLINE/DIMENSION/wall
// import edge cases, boolean tags/groups, symbolRef case, offset/audit/purge during in-place edit,
// copy schema, `tcad new --args`, Match Properties from locked sources, arrange.symbol guard.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { getCommand } from "../src/api/registry";
import { run } from "../src/cli/run";
import { moveHandle } from "../src/kernel/handles";
import { extendTo } from "../src/kernel/booleanOps";
import type { Entity, PolylineEntity, SymbolDef, WallEntity } from "../src/kernel/types";
import { entityOk } from "../src/io/nativeJson";
import { n as pdfNum } from "../src/io/pdfWriter";
import { exportSvg } from "../src/io/svgExporter";
import { importDxf } from "../src/io/dxfCodec";
import { booleanSelection } from "../src/state/arrange";
import { newDocument as newStoreDoc, useDocumentStore } from "../src/state/useDocumentStore";
import { useToolStore } from "../src/state/useToolStore";
import { useDialogStore } from "../src/state/dialogs";
import { runCommand } from "../src/input/runCommand";
import { methodDef } from "../src/tools/defs";
import { DrawTool, type PointerInfo, type ToolContext } from "../src/tools/runtime";

const S = () => useDocumentStore.getState();
const line = (id: string, ax: number, ay: number, bx: number, by: number, layerId = "layer-1", extra: Partial<Entity> = {}): Entity =>
  ({ id, layerId, kind: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, ...extra }) as Entity;
const poly = (id: string, pts: number[][], extra: Partial<PolylineEntity> = {}): PolylineEntity =>
  ({ id, layerId: "layer-1", kind: "polyline", points: pts.map(([x, y]) => ({ x, y })), closed: false, ...extra }) as PolylineEntity;
const raw = (...v: (string | number)[]) => v.map(String).join("\n");
const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");

describe("grip drags never collapse a line, double line or wall", () => {
  const wall = { id: "w", layerId: "l", kind: "wall", a: { x: 0, y: 0 }, b: { x: 1000, y: 0 }, thickness: 100, justify: "center", openings: [{ id: "o", at: 500, width: 300 }] } as WallEntity;
  const dl = { id: "d", layerId: "l", kind: "doubleLine", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, width: 2, justify: "center" } as unknown as Entity;
  const ln = line("l1", 0, 0, 10, 0);

  test("dragging an end onto the other end leaves the entity unchanged", () => {
    for (const e of [ln, dl, wall]) {
      const { a, b } = e as unknown as { a: { x: number; y: number }; b: { x: number; y: number } };
      expect(moveHandle(e, "a", { x: b.x, y: b.y + 1e-7 })).toBe(e);
      expect(moveHandle(e, "b", a)).toBe(e);
    }
  });

  test("ordinary end drags and mid drags still work", () => {
    expect((moveHandle(ln, "a", { x: 5, y: 5 }) as typeof ln & { a: unknown }).a).toEqual({ x: 5, y: 5 });
    const moved = moveHandle(wall, "mid", { x: 500, y: 100 }) as WallEntity;
    expect(moved.a).toEqual({ x: 0, y: 100 });
    expect(moved.openings?.length).toBe(1);
    const shorter = moveHandle(wall, "b", { x: 800, y: 0 }) as WallEntity;
    expect(shorter.b).toEqual({ x: 800, y: 0 });
    expect(shorter.openings?.length).toBe(1);
  });
});

describe("extendTo on polylines", () => {
  const wallAt = (id: string, x: number) => line(id, x, -50, x, 50);

  test("extends the end geometrically nearer the pick, not the one by segment count", () => {
    // One long segment then three short ones: the pick at x=60 is in segment 0 but nearer the end.
    const p = poly("p", [[0, 0], [100, 0], [101, 0], [102, 0], [103, 0]]);
    const r = extendTo(p, { x: 60, y: 0 }, [wallAt("L", -50), wallAt("R", 150)]);
    const pts = (r!.replace[0] as PolylineEntity).points;
    expect(pts[0]).toEqual({ x: 0, y: 0 });
    expect(pts[pts.length - 1].x).toBeCloseTo(150, 9);
  });

  test("trailing duplicate vertices fold into the extended end", () => {
    const p = poly("p", [[0, 0], [10, 0], [20, 0], [20, 0]], { bulges: [0, 0, 0, 0] });
    const e = extendTo(p, { x: 18, y: 0 }, [wallAt("R", 50)])!.replace[0] as PolylineEntity;
    expect(e.points.map((q) => q.x)).toEqual([0, 10, 50]);
    expect(e.bulges?.length).toBe(3);
  });

  test("leading duplicate vertices fold into the extended start", () => {
    const p = poly("p", [[0, 0], [0, 0], [10, 0], [20, 0]]);
    const e = extendTo(p, { x: 2, y: 0 }, [wallAt("L", -30)])!.replace[0] as PolylineEntity;
    expect(e.points.map((q) => q.x)).toEqual([-30, 10, 20]);
  });

  test("lines and 2-point polylines behave as before; closed ones are refused", () => {
    expect((extendTo(line("l", 0, 0, 10, 0), { x: 9, y: 0 }, [wallAt("R", 50)])!.replace[0] as { b: { x: number } }).b.x).toBeCloseTo(50, 9);
    const two = extendTo(poly("p", [[0, 0], [10, 0]]), { x: 1, y: 0 }, [wallAt("L", -5)])!.replace[0] as PolylineEntity;
    expect(two.points.map((q) => q.x)).toEqual([-5, 10]);
    expect(extendTo(poly("c", [[0, 0], [10, 0], [10, 10]], { closed: true }), { x: 1, y: 0 }, [wallAt("L", -5)])).toBeNull();
  });
});

describe("tag sanitizing in .tcad files", () => {
  test("tags with commas or line breaks are dropped", () => {
    const e = line("t", 0, 0, 1, 0, "l", { tags: ["ok", "a,b", "c\nd", " e\r", " keep "] } as Partial<Entity>);
    expect(entityOk(e)).toBe(true);
    expect(e.tags).toEqual(["ok", "keep"]);
    const bad = line("t2", 0, 0, 1, 0, "l", { tags: ["x,y"] } as Partial<Entity>);
    expect(entityOk(bad)).toBe(true);
    expect("tags" in bad).toBe(false);
  });
});

describe("PDF and SVG numbers", () => {
  test("PDF numbers never use exponent form and normalize -0", () => {
    expect(pdfNum(1e19)).toBe("10000000000000000000");
    expect(pdfNum(1.5)).toBe("1.5");
    expect(pdfNum(100)).toBe("100");
    expect(pdfNum(-0.0001)).toBe("0");
    expect(pdfNum(1e-7)).toBe("0");
    expect(pdfNum(-2.25)).toBe("-2.25");
    expect(() => pdfNum(1e21)).toThrow();
    expect(() => pdfNum(NaN)).toThrow();
  });

  test("SVG skips degenerate marks and writes no NaN or exponents", () => {
    const st = { scale: 1, monochrome: false, penByColor: false } as Parameters<typeof exportSvg>[1];
    const svg = exportSvg(
      {
        bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
        marks: [
          { t: "stroke", pts: [{ x: 1, y: 1 }], closed: false, pen: 0.25, color: "#000000" },
          { t: "fill", rings: [], color: "#000000" },
          { t: "stroke", pts: [{ x: 0, y: 0 }, { x: NaN, y: 1e-7 }], closed: false, pen: 0.25, color: "#000000" },
        ],
      },
      st,
    );
    expect((svg.match(/<path /g) ?? []).length).toBe(1);
    expect(svg).not.toMatch(/NaN|Infinity|e[+-]\d/);
  });
});

describe("DXF import edge cases", () => {
  const dxf = (entities: (string | number)[], blocks: (string | number)[] = []) =>
    [section("HEADER", 9, "$INSUNITS", 70, 4), ...(blocks.length ? [section("BLOCKS", ...blocks)] : []), section("ENTITIES", ...entities), raw(0, "EOF")].join("\n");

  test("an edge-path HATCH loop without an edge count does not eat the next loop", () => {
    const sq = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const edges = sq.flatMap(([x, y], i) => {
      const [nx, ny] = sq[(i + 1) % sq.length];
      return [72, 1, 10, x, 20, y, 11, nx, 21, ny];
    });
    // Loop 1 is malformed (no 93); loop 2's flags (17) would be read as an edge count.
    const hatch = [0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 2, 92, 1, 92, 17, 93, 4, ...edges, 97, 0, 75, 0, 76, 1, 98, 0];
    const r = importDxf(dxf(hatch));
    expect(r.doc.entities.length).toBe(1);
    const p = r.doc.entities[0] as PolylineEntity;
    expect(p.holes ?? []).toEqual([]);
    expect(p.points.length).toBeGreaterThanOrEqual(4);
  });

  test("an XLINE or RAY with no direction counts as skipped", () => {
    const r = importDxf(dxf([0, "XLINE", 8, "0", 10, 0, 20, 0, 11, 0, 21, 0, 0, "RAY", 8, "0", 10, 0, 20, 0, 11, 1, 21, 0]));
    expect(r.counts.XLINE).toBeUndefined();
    expect(r.counts.RAY).toBe(1);
  });

  test("a DIMENSION whose anonymous block is empty counts as skipped", () => {
    const r = importDxf(dxf([0, "DIMENSION", 8, "0", 2, "*D1", 70, 6, 10, 0, 20, 0], [0, "BLOCK", 8, "0", 2, "*D1", 70, 1, 10, 0, 20, 0, 0, "ENDBLK"]));
    expect(r.doc.entities.filter((e) => e.kind !== "symbol").length).toBe(0);
    expect(r.counts.DIMENSION).toBeUndefined();
  });

  test("a wall opening with an unknown built-in id loses the symbol, a real one keeps it", () => {
    const marker = (s: string) => {
      const w = JSON.stringify({ a: [0, 0], b: [4000, 0], t: 200, j: "center", o: [{ at: 1000, w: 900, s }] });
      return importDxf(dxf([0, "POINT", 8, "0", 10, 0, 20, 0, 1001, "TEMARICAD", 1000, "role=wall", 1000, "n=0", 1000, `wall=${w}`]), { units: "mm" });
    };
    const wallOf = (r: ReturnType<typeof importDxf>) => r.doc.entities.find((e): e is WallEntity => e.kind === "wall")!;
    expect(wallOf(marker("builtin:nope")).openings![0].symbolId).toBeUndefined();
    expect(wallOf(marker("builtin:door-single")).openings![0].symbolId).toBe("builtin:door-single");
  });
});

describe("boolean keeps tags and groups", () => {
  const sq = (id: string, x: number, extra: Partial<Entity>) => ({ id, layerId: "layer-1", kind: "rect", center: { x, y: 0 }, width: 10, height: 10, rotation: 0, cornerRadius: 0, ...extra }) as Entity;

  test("the boolean command", () => {
    const doc = newDocument();
    doc.entities.push(sq("a", 0, { tags: ["x"], groups: ["g1"] } as Partial<Entity>), sq("b", 5, { tags: ["y", "x"] } as Partial<Entity>));
    const s = new Session(doc);
    const r = execute(s, "boolean", { op: "union", ids: ["a", "b"] });
    expect(r.ok).toBe(true);
    const out = s.doc.entities.filter((e) => e.kind === "polyline");
    expect(out.length).toBe(1);
    expect(out[0].tags).toEqual(["x", "y"]);
    expect(out[0].groups).toEqual(["g1"]);
  });

  test("booleanSelection in the app", () => {
    S().load(newStoreDoc());
    S().commit({ label: "add", ops: [sq("a", 0, { tags: ["x"], groups: ["g1"] } as Partial<Entity>), sq("b", 5, { tags: ["y"] } as Partial<Entity>)].map((entity, index) => ({ op: "add" as const, entity, index })) });
    S().setSelection(["a", "b"]);
    expect(booleanSelection("union")).toBe(true);
    const out = S().doc.entities.filter((e) => e.kind === "polyline");
    expect(out.length).toBe(1);
    expect(out[0].tags).toEqual(["x", "y"]);
    expect(out[0].groups).toEqual(["g1"]);
  });
});

describe("API fixes", () => {
  test("symbol.place finds a symbol by name regardless of case", () => {
    const s = new Session(newDocument());
    const def: SymbolDef = { id: "s1", name: "Chair", origin: { x: 0, y: 0 }, entities: [line("c", 0, 0, 1, 0)] };
    s.doc.symbols.push(def);
    const r = execute(s, "symbol.place", { symbol: "chair", at: [0, 0] });
    expect(r.ok).toBe(true);
    expect(s.doc.entities.some((e) => e.kind === "symbol" && e.symbolId === "s1")).toBe(true);
    expect(execute(s, "symbol.place", { symbol: "door (SINGLE swing)", at: [0, 0] }).ok).toBe(true);
    expect(s.doc.entities.some((e) => e.kind === "symbol" && e.symbolId === "builtin:door-single")).toBe(true);
  });

  const editing = () => {
    const doc = newDocument();
    const L = doc.layers[0].id;
    doc.symbols.push({ id: "d", name: "D", origin: { x: 0, y: 0 }, entities: [line("c", 0, 0, 10, 0, L)] });
    doc.entities.push({ id: "i", layerId: L, kind: "symbol", symbolId: "d", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    doc.entities.push(line("buf", 0, 0, 0, 0, L, { bufferOf: "d", bufferInst: "i" } as Partial<Entity>));
    return new Session(doc);
  };

  test("offset refuses the symbol instance being edited in place", () => {
    const s = editing();
    const r = execute(s, "offset", { id: "i", distance: 5, side: [0, 10] });
    expect(r.ok).toBe(false);
    expect((r as { error: { code: string } }).error.code).toBe("locked");
  });

  test("audit ignores in-place edit buffers", () => {
    const s = editing();
    const r = execute(s, "audit", {});
    expect(r.ok).toBe(true);
    const data = (r as { data: { zeroLengthLines: string[]; ok: boolean; unusedSymbols: string[] } }).data;
    expect(data.zeroLengthLines).toEqual([]);
    expect(data.unusedSymbols).toEqual([]);
    expect(data).toMatchObject({ ok: true });
  });

  test("copy's schema caps count at 1000", () => {
    const schema = getCommand("copy")!.args as { properties: { count: { maximum?: number } } };
    expect(schema.properties.count.maximum).toBe(1000);
  });
});

describe("tcad new", () => {
  const dir = mkdtempSync(join(tmpdir(), "tcad-11th-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("rejects --args", () => {
    const r = run(["new", join(dir, "a.tcad"), "--args", "{}"]);
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stdout).error.code).toBe("bad_args");
  });
});

describe("Match Properties from a locked source", () => {
  const at = (x: number, y: number): PointerInfo => ({ p: { x, y }, raw: { x, y }, screen: { x: x * 10, y: -y * 10 }, shift: false, alt: false, ctrl: false });
  const ctx = (): ToolContext => ({
    doc: () => S().doc,
    index: () => S().index,
    commit: (p) => S().commit(p),
    selection: () => S().selection,
    setSelection: (x) => S().setSelection(x),
    settings: () => useToolStore.getState().settings,
    tolerance: () => 0.5,
    newId: () => `n${Math.random().toString(36).slice(2)}`,
  });
  const click = (t: DrawTool, x: number, y: number) => {
    t.down(at(x, y));
    t.up(at(x, y));
  };

  beforeEach(() => {
    S().load(newStoreDoc());
    S().commit({ label: "layer", ops: [{ op: "layer", before: null, after: { id: "LK", name: "LK", visible: true, locked: true, scale: 1 }, index: S().doc.layers.length }] });
    const style = { penWeight: 0.7, color: "#ff0000" };
    S().commit({ label: "add", ops: [line("src", 0, 0, 10, 0, "LK", { style } as Partial<Entity>), line("tgt", 0, 20, 10, 20), line("lockedTgt", 0, 40, 10, 40, "LK")].map((entity, index) => ({ op: "add" as const, entity, index })) });
  });

  test("pick method: a source on a locked layer styles an editable target without moving it", () => {
    const t = new DrawTool(methodDef("match", "pick"), ctx());
    click(t, 5, 0);
    click(t, 5, 20);
    click(t, 5, 40); // a target on the locked layer is not picked
    t.key("Enter");
    const tgt = S().doc.entities.find((e) => e.id === "tgt")!;
    expect(tgt.style?.color).toBe("#ff0000");
    expect(tgt.layerId).toBe("layer-1");
    expect(S().doc.entities.find((e) => e.id === "lockedTgt")!.style).toBeUndefined();
  });

  test("selection method: a locked source applies to the selection", () => {
    S().setSelection(["tgt"]);
    const t = new DrawTool(methodDef("match", "selection"), ctx());
    click(t, 5, 0);
    const tgt = S().doc.entities.find((e) => e.id === "tgt")!;
    expect(tgt.style?.color).toBe("#ff0000");
    expect(tgt.layerId).toBe("layer-1");
  });
});

describe("arrange.symbol shortcut", () => {
  test("does not ask for a name when only locked objects are selected", () => {
    S().load(newStoreDoc());
    S().commit({ label: "add", ops: [{ op: "add", entity: line("lk", 0, 0, 10, 0, "layer-1", { locked: true } as Partial<Entity>), index: 0 }] });
    S().setSelection(["lk"]);
    useDialogStore.setState({ queue: [] });
    const host = { zoomBy() {}, zoomFit() {}, fitSheet() {}, cancelTool() {} };
    expect(runCommand("arrange.symbol", host)).toBe(true);
    expect(useDialogStore.getState().queue.length).toBe(0);
  });
});
