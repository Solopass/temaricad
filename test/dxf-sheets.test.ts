// Paper-space sheets in DXF: LAYOUTs with their VIEWPORTs and title block go out, and come back the same.
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/registry";
import "../src/api/commands";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import type { CadDocument, Layout } from "../src/kernel/types";
import { newDocument } from "../src/state/useDocumentStore";
import { titleBlockLocal } from "../src/state/titleBlock";

const layouts: Layout[] = [
  {
    id: "a",
    name: "Plan",
    viewports: [
      { id: "v1", x: 10, y: 36, w: 300, h: 240, cx: 5000, cy: 3000, scale: 50, locked: true },
      { id: "v2", x: 330, y: 200, w: 80, h: 55, cx: 1000, cy: 800, scale: 20 },
    ],
  },
  { id: "b", name: "Détail: 1/5", viewports: [{ id: "v3", x: 20, y: 40, w: 200, h: 150, cx: -400, cy: 250.5, scale: 5 }] },
  { id: "c", name: "Empty", viewports: [] },
];

function drawing(units: "mm" | "architectural" = "mm", over: Partial<CadDocument> = {}): CadDocument {
  const s = new Session(newDocument());
  execute(s, "doc.set", { units });
  execute(s, "layer.add", { name: "Walls" });
  execute(s, "layer.add", { name: "Notes" });
  execute(s, "draw.line", { from: [0, 0], to: [10000, 6000] });
  return { ...s.doc, sheet: { paperId: "a3", landscape: true, pagesX: 1, pagesY: 1 }, titleBlock: { title: "Casa Öst", drawnBy: "Dana", date: "2026-12-21", scale: "", sheetNo: "4" }, layouts, ...over };
}
const write = (doc: CadDocument) => exportDxf(doc, {}, { titleBlock: (l) => titleBlockLocal(doc, l) });
/** Records of a file as [type, codes]. */
const recordsOf = (dxf: string) => {
  const lines = dxf.split("\r\n");
  const out: { type: string; codes: [number, string][] }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (lines[i] === "0") out.push({ type: lines[i + 1], codes: [] });
    else out[out.length - 1]?.codes.push([Number(lines[i]), lines[i + 1]]);
  }
  return out;
};

describe("sheets in DXF export", () => {
  for (const units of ["mm", "architectural"] as const) {
    test(`come back with the same names, windows and scale (${units})`, () => {
      const r = importDxf(write(drawing(units)));
      expect(r.warnings).toEqual([]);
      expect(r.doc.layouts!.map((l) => l.name)).toEqual(["Plan", "Détail: 1/5", "Empty"]);
      layouts.forEach((l, i) => {
        const back = r.doc.layouts![i].viewports;
        expect(back.length).toBe(l.viewports.length);
        l.viewports.forEach((v, j) => {
          for (const key of ["x", "y", "w", "h", "cx", "cy", "scale"] as const) expect(back[j][key]).toBeCloseTo(v[key], 4);
          expect(!!back[j].locked).toBe(!!v.locked);
        });
      });
      expect(r.doc.sheet).toEqual({ paperId: "a3", landscape: true, pagesX: 1, pagesY: 1 });
      expect(r.doc.titleBlock?.title).toBe("Casa Öst");
      expect(r.doc.entities.length).toBe(1); // the title block stays off the model
    });
  }

  test("a layer hidden or recoloured in one window stays so", () => {
    const doc = drawing();
    const id = (name: string) => doc.layers.find((l) => l.name === name)!.id;
    doc.layouts = [{ ...layouts[0], viewports: [{ ...layouts[0].viewports[1], layerOverrides: { [id("Walls")]: { frozen: true }, [id("Notes")]: { color: "#12ab34" } } }] }];
    const back = importDxf(write(doc)).doc;
    const backId = (name: string) => back.layers.find((l) => l.name === name)!.id;
    expect(back.layouts![0].viewports[0].layerOverrides).toEqual({ [backId("Walls")]: { frozen: true }, [backId("Notes")]: { color: "#12ab34" } });
  });

  test("exporting an imported file again adds nothing", () => {
    const once = importDxf(write(drawing())).doc;
    const twice = importDxf(write(once)).doc;
    expect(twice.layouts).toEqual(once.layouts);
    expect(twice.layers.map((l) => l.name)).toEqual(once.layers.map((l) => l.name));
    expect(once.layers.some((l) => /defpoints/i.test(l.name))).toBe(false);
  });

  test("names that clash or are reserved are changed in the file only", () => {
    const names = ["Model", "plan", "Plan", "A*B"];
    const doc = drawing("mm", { layouts: names.map((name, i) => ({ id: String(i), name, viewports: [] })) });
    const dxf = write(doc);
    const tabs = recordsOf(dxf).filter((r) => r.type === "LAYOUT").map((r) => r.codes.slice(r.codes.findIndex(([c, v]) => c === 100 && v === "AcDbLayout")).find(([c]) => c === 1)![1]);
    expect(new Set(tabs.map((t) => t.toUpperCase())).size).toBe(5);
    expect(tabs.join("")).not.toContain("*");
    expect(importDxf(dxf).doc.layouts!.map((l) => l.name)).toEqual(names);
  });

  test("the title block is drawn in the corner of every sheet", () => {
    const texts = recordsOf(write(drawing())).filter((r) => r.type === "TEXT").map((r) => r.codes.find(([c]) => c === 1)![1]);
    expect(texts.filter((t) => t === "Casa \\U+00D6st").length).toBe(3);
    expect(texts).toContain("1:50");
  });

  test("a drawing without sheets gains none", () => {
    const back = importDxf(write(drawing("mm", { layouts: undefined }))).doc;
    expect(back.layouts).toBeUndefined();
    expect(back.sheet).toEqual({ paperId: "a3", landscape: true, pagesX: 1, pagesY: 1 }); // its page is not lost with them
  });

  test("every handle is used once, and every owner exists", () => {
    const recs = recordsOf(write(drawing()));
    const handles = recs.filter((r) => r.type !== "SECTION").flatMap((r) => r.codes.filter(([c]) => c === (r.type === "DIMSTYLE" ? 105 : 5)).map(([, v]) => v));
    const own = new Set(handles);
    expect(own.size).toBe(handles.length);
    for (const r of recs) for (const [c, v] of r.codes) if ([330, 331, 340, 350, 390].includes(c) && v !== "0") expect(own.has(v)).toBe(true);
  });
});

describe("sheets in another program's DXF", () => {
  test("tabs that were not open are read from their own blocks, in tab order", () => {
    const vp = (x: number) => [0, "VIEWPORT", 67, 1, 8, "0", 10, x, 20, 100, 40, 100, 41, 50, 69, 2, 12, 0, 22, 0, 45, 500];
    const tab = (name: string, order: number, block: string) => [0, "LAYOUT", 5, `F${order}`, 330, "D", 100, "AcDbPlotSettings", 1, "setup", 44, 210, 45, 297, 73, 1, 100, "AcDbLayout", 1, name, 71, order, 330, block];
    const dxf = [
      0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC",
      0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "BLOCK_RECORD", 0, "BLOCK_RECORD", 5, "A1", 2, "*Paper_Space", 0, "BLOCK_RECORD", 5, "A2", 2, "*Paper_Space0", 0, "BLOCK_RECORD", 5, "A3", 2, "*Paper_Space1", 0, "ENDTAB", 0, "ENDSEC",
      0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "*Paper_Space0", ...vp(200), 0, "ENDBLK", 0, "BLOCK", 2, "*Paper_Space1", 0, "ENDBLK", 0, "ENDSEC",
      0, "SECTION", 2, "ENTITIES", ...vp(100), 0, "ENDSEC",
      0, "SECTION", 2, "OBJECTS", ...tab("Open", 2, "A1"), ...tab("First", 1, "A2"), ...tab("Unused", 3, "A3"), 0, "ENDSEC", 0, "EOF",
    ].join("\n");
    const doc = importDxf(dxf).doc;
    expect(doc.layouts!.map((l) => [l.name, l.viewports.map((v) => v.x)])).toEqual([["First", [150]], ["Open", [50]]]);
    expect(doc.layouts![0].viewports[0].scale).toBe(10);
    expect(doc.sheet).toMatchObject({ paperId: "a4", landscape: true });
  });
});

describe("the page in DXF export", () => {
  test("a drawing without sheets keeps its page and the layer that sizes it", () => {
    const d = drawing("mm", { layouts: undefined });
    const doc: CadDocument = { ...d, sheet: { paperId: "ansiD", landscape: false, pagesX: 2, pagesY: 1 }, layers: [...d.layers, { ...d.layers[0], id: "n", name: "Größen", scale: 7 }], activeLayerId: "n" };
    const back = importDxf(write(doc)).doc;
    expect(back.sheet).toEqual(doc.sheet);
    expect(back.layers.find((l) => l.id === back.activeLayerId)?.name).toBe("Größen");
  });
});
