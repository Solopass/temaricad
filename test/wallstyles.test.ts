// Wall assembly styles.
import { describe, expect, test } from "bun:test";
import { Session, newDocument } from "../src/api/session";
import { execute } from "../src/api/commands";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { exportDxf } from "../src/io/dxfCodec";
import { buildDisplayList } from "../src/io/plot";
import { toPrims } from "../src/kernel/prims";
import { layerFractions, wallLayerFills } from "../src/kernel/wallSolver";
import { outlineOf } from "../src/kernel/hatch";
import type { WallEntity } from "../src/kernel/types";

function wallDoc() {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units: "mm" });
  execute(s, "draw.wall", { id: "w", from: [0, 0], to: [3000, 0], thickness: 100, justify: "center" });
  return s;
}
const wall = (s: Session) => s.doc.entities.find((e) => e.id === "w") as WallEntity;
const segs = (s: Session) => toPrims(wall(s), s.index.ctx).filter((p) => p.t === "seg");

describe("wall styles", () => {
  test("wall.styles lists presets", () => {
    const s = wallDoc();
    const r = execute(s, "wall.styles") as unknown as { data: { styles: { id: string; thickness: number }[] } };
    expect(r.data.styles.map((x) => x.id)).toContain("double-cavity");
  });

  test("wall.style sets thickness and draws a line between layers", () => {
    const s = wallDoc();
    const plain = segs(s).length;
    expect(execute(s, "wall.style", { ids: ["w"], style: "double-cavity" }).ok).toBe(true);
    expect(wall(s).thickness).toBe(425);
    expect(wall(s).assembly!.layers.length).toBe(5);
    // 4 interior boundaries add 4 long lines.
    expect(segs(s).length).toBe(plain + 4);
    expect(layerFractions(wall(s)).length).toBe(6);
  });

  test("layer fills are produced for filled layers, and undo removes the style", () => {
    const s = wallDoc();
    execute(s, "wall.style", { ids: ["w"], style: "brick-cavity" });
    const fills = wallLayerFills(wall(s), outlineOf(wall(s), s.index.ctx));
    expect(fills.length).toBe(3);
    expect(execute(s, "undo").ok).toBe(true);
    expect(wall(s).assembly).toBeUndefined();
    expect(wall(s).thickness).toBe(100);
  });

  test("custom layers and clear", () => {
    const s = wallDoc();
    expect(execute(s, "wall.style", { ids: ["w"], layers: [{ name: "A", thickness: 50, fill: "brick" }, { name: "B", thickness: 50 }] }).ok).toBe(true);
    expect(wall(s).thickness).toBe(100);
    expect(execute(s, "wall.style", { ids: ["w"], layers: [{ name: "A", thickness: 50, fill: "nope" }] }).ok).toBe(false);
    expect(execute(s, "wall.style", { ids: ["w"], clear: true }).ok).toBe(true);
    expect(wall(s).assembly).toBeUndefined();
    expect(execute(s, "wall.style", { ids: ["w"], style: "nonsense" }).ok).toBe(false);
  });

  test("round trips through .tcad; a damaged assembly is dropped", () => {
    const s = wallDoc();
    execute(s, "wall.style", { ids: ["w"], style: "insulated" });
    const back = parseDocument(serializeDocument(s.doc)).doc.entities.find((e) => e.id === "w") as WallEntity;
    expect(back.assembly!.layers.map((l) => l.name)).toEqual(["Siding", "Sheathing", "Insulation", "Drywall"]);
    const raw = JSON.parse(serializeDocument(s.doc));
    raw.document.entities[0].assembly = { layers: [{ name: "x", thickness: -1 }] };
    const bad = parseDocument(JSON.stringify(raw)).doc.entities[0] as WallEntity;
    expect(bad.assembly).toBeUndefined();
  });

  test("DXF export carries the layer boundary lines and hatches", () => {
    const s = wallDoc();
    const base = exportDxf(s.doc, s.index.ctx!);
    execute(s, "wall.style", { ids: ["w"], style: "double-cavity" });
    const dxf = exportDxf(s.doc, s.index.ctx!);
    const count = (t: string, k: string) => t.split("\n").filter((l) => l.trim() === k).length;
    expect(count(dxf, "LINE")).toBe(count(base, "LINE") + 4);
    expect(count(dxf, "HATCH")).toBeGreaterThan(count(base, "HATCH"));
  });

  test("plot output includes layer fills", () => {
    const s = wallDoc();
    const before = buildDisplayList(s.doc, s.index.ctx!, 0.5);
    execute(s, "wall.style", { ids: ["w"], style: "double-cavity" });
    const after = buildDisplayList(s.doc, s.index.ctx!, 0.5);
    expect(after.marks.length).toBeGreaterThan(before.marks.length);
  });
});
