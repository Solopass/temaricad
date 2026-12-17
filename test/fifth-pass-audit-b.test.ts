// Fifth-pass audit (second list): nested fill colours in plots, Modify tool context, scaled arc explode,
// live batch commit detection, blank sheet numbers, no-op layout/symbol-edit undo, DXF wall-opening text
// scale and spline hatch fit points.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Session, newDocument as newSessionDoc, buildIndex } from "../src/api/session";
import { execute } from "../src/api/commands";
import { runLive } from "../src/cli/run";
import { buildDisplayList } from "../src/io/plot";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { methodDef, type BuildCtx } from "../src/tools/defs";
import { explodeChild } from "../src/state/symbols";
import { enterSymbolEdit } from "../src/state/symbolEdit";
import { addLayout, updateLayout } from "../src/state/layouts";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";
import type { CadDocument, Entity } from "../src/kernel/types";

const S = () => useDocumentStore.getState();

describe("1. plotted fills inside a coloured nested symbol", () => {
  test("take the nested instance's colour", () => {
    const doc = newSessionDoc();
    const L = doc.layers[0].id;
    const sq = { id: "sq", layerId: L, kind: "polygon", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], style: { fill: "solid" } } as Entity;
    doc.symbols.push(
      { id: "inner", name: "Inner", origin: { x: 0, y: 0 }, entities: [sq] },
      { id: "outer", name: "Outer", origin: { x: 0, y: 0 }, entities: [{ id: "ci", layerId: L, kind: "symbol", symbolId: "inner", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1, style: { color: "#ff0000" } } as Entity] },
    );
    doc.entities.push({ id: "o", layerId: L, kind: "symbol", symbolId: "outer", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity);
    const marks = buildDisplayList(doc, buildIndex(doc).ctx ?? {}, 1).marks.filter((m) => m.t === "fill");
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) expect(m.color).toBe("#ff0000");
  });
});

describe("2. Modify reads the tool context, not the global store", () => {
  const L = "L0";
  const doc: CadDocument = { ...newSessionDoc(), layers: [{ id: L, name: "0", visible: true, locked: false, scale: 1 }, { id: "B", name: "B", visible: true, locked: false, scale: 1 }] } as CadDocument;
  doc.entities = [
    { id: "a", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } as Entity,
    { id: "b", layerId: "B", kind: "line", a: { x: 0, y: 5 }, b: { x: 10, y: 5 } } as Entity,
  ];
  const ctx = (hidden: boolean) =>
    ({ doc: () => doc, index: () => buildIndex(doc), selection: () => new Set(["a", "b"]), layerHidden: (id: string) => hidden && id === "B", pickIds: [], newId: () => "n" }) as unknown as BuildCtx;
  test("move uses ctx.selection and skips viewport-hidden layers", () => {
    useDocumentStore.getState().load(newDocument()); // the global store has nothing selected
    const p = methodDef("modify", "move").edit!([{ x: 0, y: 0 }, { x: 1, y: 0 }], ctx(true))!;
    const ids = p.ops.flatMap((o) => (o.op === "replace" ? [o.after.id] : []));
    expect(ids).toEqual(["a"]);
    const p2 = methodDef("modify", "move").edit!([{ x: 0, y: 0 }, { x: 1, y: 0 }], ctx(false))!;
    expect(p2.ops.filter((o) => o.op === "replace")).toHaveLength(2);
  });
  test("copy inserts after the context drawing's entities", () => {
    useDocumentStore.getState().load(newDocument());
    const p = methodDef("modify", "copy").edit!([{ x: 0, y: 0 }, { x: 1, y: 0 }], ctx(false))!;
    const adds = p.ops.filter((o) => o.op === "add") as { index: number }[];
    expect(adds.length).toBe(2);
    expect(Math.min(...adds.map((a) => a.index))).toBe(doc.entities.length);
  });
});

describe("3. a big rotated, non-uniformly scaled arc explodes to an exact ellipse", () => {
  test("stays an ellipse", () => {
    for (const [sx, sy, deg] of [[1e4, 3e4, 22], [1e4, 3e4, 43], [1e4, 1e5, 8]]) {
      const r = (deg * Math.PI) / 180;
      const T = { a: sx * Math.cos(r), b: sx * Math.sin(r), c: -sy * Math.sin(r), d: sy * Math.cos(r), e: 0, f: 0 };
      const arc = { id: "x", layerId: "L", kind: "arc", center: { x: 3, y: 4 }, r: 2, start: 0.2, end: 2.1 } as Entity;
      const doc = newSessionDoc();
      const out = explodeChild(arc, T, sx, sy, deg, () => "n", "L", 0, { doc });
      expect(out).toHaveLength(1);
      expect(out[0].kind).toBe(sx === sy ? "arc" : "ellipse"); // never a flattened polyline
    }
  });
});

describe("4. live batch with only non-entity changes before a PNG failure", () => {
  test("still reports the batch as committed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tcad-livebatch-"));
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json({
          ok: true,
          command: "batch",
          data: {
            results: [
              { ok: true, command: "layer.add", data: { id: "B" }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 3 } },
              { ok: true, command: "export.svg", data: { format: "svg", content: "<not an svg" }, changed: { added: 0, removed: 0, replaced: 0 }, warnings: [], doc: { revision: 3 } },
            ],
          },
          changed: { added: 0, removed: 0, replaced: 0 },
          warnings: [],
          doc: { revision: 3 },
        }),
    });
    try {
      const bridge = join(dir, "b.json");
      writeFileSync(bridge, JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: "t", pid: process.pid }));
      const stdin = () => [JSON.stringify({ command: "layer.add", args: { name: "B" } }), JSON.stringify({ command: "export.png", args: { width: 64 } })].join("\n");
      const env = JSON.parse((await runLive(["batch", "--live", "--bridge", bridge], { stdin })).stdout);
      expect(env.ok).toBe(false);
      expect(env.error.details.committed).toBe(true);
      expect(env.error.message).toContain("already applied in the live app");
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("5. doc.titleBlock with a blank sheet number", () => {
  test("normalises to 1 and adds no undo step when nothing changes", () => {
    const s = new Session(newSessionDoc());
    const r = execute(s, "doc.titleBlock", { sheetNo: "" });
    expect(r.ok && (r.data as { titleBlock: { sheetNo: string } }).titleBlock.sheetNo).toBe("1");
    expect(s.state.undoStack).toHaveLength(0);
  });
});

describe("6. updateLayout with an unchanged layout", () => {
  test("adds no undo step and leaves the drawing clean", () => {
    S().load(newDocument());
    const lay = addLayout();
    const depth = S().undoStack.length;
    const version = S().version;
    updateLayout(structuredClone(S().doc.layouts!.find((l) => l.id === lay.id)!));
    expect(S().undoStack.length).toBe(depth);
    expect(S().version).toBe(version);
  });
});

describe("8. editing a symbol that explodes to nothing", () => {
  test("adds no undo step and keeps the selection", () => {
    const d = newDocument();
    const L = d.layers[0].id;
    d.symbols.push({ id: "empty", name: "Empty", origin: { x: 0, y: 0 }, entities: [{ id: "ghost", layerId: L, kind: "symbol", symbolId: "missing", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 } as Entity] });
    // Non-uniform scale: nested instances expand into their (missing) children instead of staying references.
    d.entities.push({ id: "i", layerId: L, kind: "symbol", symbolId: "empty", position: { x: 0, y: 0 }, rotation: 0, scaleX: 1, scaleY: 2 } as Entity);
    S().load(d);
    S().setSelection(["i"]);
    expect(enterSymbolEdit()).toBe(false);
    expect(S().undoStack).toHaveLength(0);
    expect([...S().selection]).toEqual(["i"]);
  });
});

describe("7. DXF import", () => {
  test("text in a custom wall-opening block takes the wall layer's scale without a textScale tag", () => {
    const doc = newSessionDoc();
    const L = doc.layers[0].id;
    const scale = doc.layers[0].scale ?? 1;
    expect(scale).not.toBe(1);
    doc.symbols.push({ id: "door", name: "MyDoor", origin: { x: 0, y: 0 }, entities: [{ id: "t", layerId: L, kind: "text", position: { x: 0, y: 0 }, text: "D1", height: 2.5, rotation: 0, align: "left" } as Entity, { id: "l", layerId: L, kind: "line", a: { x: 0, y: 0 }, b: { x: 900, y: 0 } } as Entity] });
    doc.entities.push({ id: "w", layerId: L, kind: "wall", a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, thickness: 100, justify: "center", openings: [{ id: "o", at: 2000, width: 900, symbolId: "door" }] } as Entity);
    const dxf = exportDxf(doc, buildIndex(doc).ctx ?? {}).replace(/\r?\n\s*1000\r?\ntextScale=[^\r\n]*/g, "");
    expect(dxf).not.toContain("textScale=");
    const back = importDxf(dxf, { units: "mm" }).doc;
    const sym = back.symbols.find((s) => s.name.toUpperCase() === "MYDOOR")!;
    expect(sym).toBeDefined();
    const t = sym.entities.find((e) => e.kind === "text") as Extract<Entity, { kind: "text" }>;
    expect(t.height).toBeCloseTo(2.5, 6);
  });

  test("a spline hatch edge given only by fit points keeps its curve", () => {
    const raw = (...v: (string | number)[]) => v.map(String).join("\n");
    const section = (name: string, ...body: (string | number)[]) => raw(0, "SECTION", 2, name, ...body, 0, "ENDSEC");
    const dxf = [
      section("HEADER", 9, "$INSUNITS", 70, 4),
      section(
        "ENTITIES",
        0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, 92, 1, 93, 2,
        72, 4, 94, 3, 73, 0, 74, 0, 95, 0, 96, 0, 97, 3, 11, 0, 21, 0, 11, 5, 21, 5, 11, 10, 21, 0,
        72, 1, 10, 10, 20, 0, 11, 0, 21, 0,
        97, 0, 75, 0, 76, 1, 98, 0,
      ),
      raw(0, "EOF"),
    ].join("\n");
    const e = importDxf(dxf).doc.entities[0] as Extract<Entity, { kind: "polygon" }>;
    expect(e).toBeDefined();
    expect(Math.max(...e.points.map((p) => p.y))).toBeGreaterThan(4);
  });
});
