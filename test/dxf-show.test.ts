// What another program's DXF holds besides plain shapes: sheet contents, tables, blank patches, its drawing order.
import { describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { layoutDisplayList } from "../src/io/layoutPlot";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { buildDisplayList } from "../src/io/plot";
import { translateEntity } from "../src/kernel/edit";
import type { CadDocument, Entity, TextEntity } from "../src/kernel/types";
import { layerDeleteOps } from "../src/state/layerDelete";
import { mergeDxfPatch } from "../src/state/dxfMerge";
import { replaceText } from "../src/state/findText";
import { layoutPaper, onSheet } from "../src/state/sheetModel";
import { layoutTitle } from "../src/state/titleBlock";

type V = string | number;
const rec = (...v: V[]) => v.join("\r\n");
const ent = (type: string, h: string, owner: string, layer: string, ...v: V[]) => rec(0, type, 5, h, 330, owner, 100, "AcDbEntity", ...(owner === "20" ? [67, 1] : []), 8, layer, ...v);
const line = (h: string, owner: string, layer: string, x: number, y: number, x2: number, y2: number, ...look: V[]) => ent("LINE", h, owner, layer, ...look, 100, "AcDbLine", 10, x, 20, y, 30, 0, 11, x2, 21, y2, 31, 0);
const table = (name: string, h: string, ...rows: string[]) => rec(0, "TABLE", 2, name, 5, h, 330, 0, 100, "AcDbSymbolTable", 70, rows.length, ...rows, 0, "ENDTAB");
const row = (type: string, h: string, owner: string, ...v: V[]) => rec(0, type, 5, h, 330, owner, 100, "AcDbSymbolTableRecord", ...v);
const block = (name: string, h: string, owner: string, ...body: string[]) => [rec(0, "BLOCK", 5, `${h}1`, 330, owner, 100, "AcDbEntity", 8, 0, 100, "AcDbBlockBegin", 2, name, 70, 0, 10, 0, 20, 0, 30, 0, 3, name, 1, ""), ...body, rec(0, "ENDBLK", 5, `${h}2`, 330, owner, 100, "AcDbEntity", 8, 0, 100, "AcDbBlockEnd")].join("\r\n");
const viewport = (h: string, id: number, x: number, y: number, w: number, hh: number, viewH: number) => ent("VIEWPORT", h, "20", "0", 100, "AcDbViewport", 10, x, 20, y, 30, 0, 40, w, 41, hh, 68, id, 69, id, 12, 1000, 22, 500, 45, viewH);

// The model is in millimetres and the sheet in inches: a Letter page on its side, printed from inside quarter-inch margins.
const FILE = `${[
  rec(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 9, "$INSUNITS", 70, 4, 9, "$HANDSEED", 5, "FFF", 0, "ENDSEC"),
  rec(0, "SECTION", 2, "TABLES"),
  table("LTYPE", "5", row("LTYPE", "14", "5", 2, "Continuous", 70, 0, 3, "", 72, 65, 73, 0, 40, 0)),
  table("LAYER", "2", row("LAYER", "10", "2", 2, "0", 70, 0, 62, 7, 6, "Continuous"), row("LAYER", "30", "2", 2, "TITLE", 70, 0, 62, 5, 6, "Continuous"), row("LAYER", "31", "2", 2, "HIDDEN", 70, 0, 62, -1, 6, "Continuous")),
  table("STYLE", "3", row("STYLE", "11", "3", 2, "Standard", 70, 0, 40, 0, 3, "txt")),
  table("APPID", "9", row("APPID", "13", "9", 2, "ACAD", 70, 0)),
  table("DIMSTYLE", "A", rec(0, "DIMSTYLE", 105, "27", 330, "A", 100, "AcDbSymbolTableRecord", 2, "Standard", 70, 0)),
  table("BLOCK_RECORD", "1", row("BLOCK_RECORD", "1F", "1", 2, "*Model_Space"), row("BLOCK_RECORD", "20", "1", 2, "*Paper_Space"), row("BLOCK_RECORD", "21", "1", 2, "FRAME"), row("BLOCK_RECORD", "22", "1", 2, "*T1")),
  rec(0, "ENDSEC"),
  rec(0, "SECTION", 2, "BLOCKS"),
  block("*Model_Space", "B", "1F"),
  block("*Paper_Space", "C", "20"),
  block(
    "FRAME",
    "D",
    "21",
    line("D3", "21", "0", 0, 0, 10, 0),
    line("D4", "21", "TITLE", 0, 1, 10, 1),
    line("D5", "21", "HIDDEN", 0, 2, 10, 2),
    line("D6", "21", "0", 0, 3, 10, 3, 62, 1),
    ent("ATTDEF", "D7", "21", "TITLE", 100, "AcDbText", 10, 8, 20, 0.5, 30, 0, 40, 0.2, 1, "ACME", 100, "AcDbAttributeDefinition", 3, "", 2, "FIRM", 70, 2),
    ent("ATTDEF", "D8", "21", "TITLE", 100, "AcDbText", 10, 8, 20, 1.5, 30, 0, 40, 0.2, 1, "asks", 100, "AcDbAttributeDefinition", 3, "", 2, "NO", 70, 0),
  ),
  block("*T1", "F", "22", line("F3", "22", "0", 0, 0, 80, 0), ent("MTEXT", "F4", "22", "0", 100, "AcDbMText", 10, 5, 20, -5, 30, 0, 40, 5, 41, 0, 71, 1, 72, 5, 1, "DOOR")),
  rec(0, "ENDSEC"),
  rec(0, "SECTION", 2, "ENTITIES"),
  line("A1", "1F", "0", 0, 0, 100, 100),
  ent("ACAD_TABLE", "A2", "1F", "0", 100, "AcDbBlockReference", 2, "*T1", 10, 200, 20, 300, 30, 0, 100, "AcDbTable", 342, "0", 343, "22", 11, 0, 21, 1, 31, 0, 90, 22, 91, 1, 92, 1, 141, 10, 142, 80, 171, 1, 1, "DOOR"),
  // 100 x 50 mm from (0, 0), as two corners in pixels.
  ent("WIPEOUT", "A3", "1F", "0", 100, "AcDbWipeout", 90, 0, 10, 0, 20, 0, 30, 0, 11, 100, 21, 0, 31, 0, 12, 0, 22, 100, 32, 0, 13, 1, 23, 1, 340, "0", 70, 7, 280, 1, 281, 50, 282, 50, 283, 0, 360, "0", 71, 1, 91, 2, 14, -0.5, 24, 0, 14, 0.5, 24, 0.5),
  line("A4", "1F", "0", 0, 50, 100, 60),
  viewport("C3", 1, 5, 4, 12, 9, 9),
  viewport("C4", 2, 5.25, 4, 8, 6, 1524),
  ent("INSERT", "C5", "20", "TITLE", 100, "AcDbBlockReference", 2, "FRAME", 10, 0.25, 20, 0.25, 30, 0),
  ent("TEXT", "C6", "20", "TITLE", 100, "AcDbText", 10, 1, 20, 7, 30, 0, 40, 0.18, 1, "SHEET A1", 100, "AcDbText"),
  rec(0, "ENDSEC"),
  rec(
    ...[0, "SECTION", 2, "OBJECTS", 0, "DICTIONARY", 5, "E0", 330, 0, 100, "AcDbDictionary", 281, 1],
    ...[0, "LAYOUT", 5, "E2", 330, "E0", 100, "AcDbPlotSettings", 1, "", 40, 6.35, 41, 6.35, 42, 6.35, 43, 6.35, 44, 215.9, 45, 279.4, 46, 0, 47, 0, 142, 1, 143, 1, 72, 0, 73, 1, 100, "AcDbLayout", 1, "Cover", 70, 1, 71, 1, 330, "20"],
    // The first line is drawn last.
    ...[0, "SORTENTSTABLE", 5, "E3", 330, "E0", 100, "AcDbSortentsTable", 330, "1F", 331, "A1", 5, "A4", 331, "A4", 5, "A1"],
    ...[0, "ENDSEC"],
  ),
  rec(0, "EOF"),
].join("\r\n")}\r\n`;

const open = () => parseDocument(serializeDocument(importDxf(FILE, { keep: true }).doc)).doc;
const shape = (e: Entity) => JSON.parse(JSON.stringify(e, (k, v) => (k === "id" || k === "symbolId" ? undefined : typeof v === "number" ? Math.round(v * 1e4) / 1e4 + 0 : v)));
const strokes = (list: ReturnType<typeof buildDisplayList>) => list.marks.flatMap((m) => (m.t === "stroke" ? [m] : []));

describe("a sheet from another program", () => {
  test("its own contents are on it, in millimetres from the paper's corner", () => {
    const r = importDxf(FILE);
    expect(r.warnings).toEqual([]);
    const sheet = r.doc.layouts![0];
    expect(sheet.name).toBe("Cover");
    const paper = layoutPaper(r.doc, sheet);
    expect([paper.w, paper.h]).toEqual([279.4, 215.9]);
    // Paper space starts inside the margins, a quarter of an inch in.
    const [v] = sheet.viewports;
    expect([v.x, v.y, v.w, v.h].map((n) => Math.round(n * 100) / 100)).toEqual([(5.25 - 4) * 25.4 + 6.35, (4 - 3) * 25.4 + 6.35, 203.2, 152.4].map((n) => Math.round(n * 100) / 100));
    expect(v.scale).toBeCloseTo(10, 6);
    const [frame, words] = sheet.entities!;
    expect(frame).toMatchObject({ kind: "symbol" });
    if (frame.kind === "symbol") {
      expect(frame.position.x).toBeCloseTo(12.7, 6);
      expect(frame.scaleX).toBeCloseTo(25.4, 6);
    }
    expect(words).toMatchObject({ kind: "text", text: "SHEET A1" });
    if (words.kind === "text") expect(words.height).toBeCloseTo((0.18 * 25.4) / 0.72, 6);
    expect(r.doc.entities.some((e) => e.kind === "text")).toBe(false);
  });
  test("it plots, without a title block of ours", () => {
    const doc = open();
    const [sheet] = doc.layouts!;
    expect(layoutTitle(doc, sheet)).toBeUndefined();
    const list = layoutDisplayList(doc, { symbols: new Map(doc.symbols.map((s) => [s.id, s])) }, sheet);
    const words = list.marks.flatMap((m) => (m.t === "text" ? [m.str] : []));
    expect(words).toContain("SHEET A1");
    expect(words).toContain("ACME"); // the same wherever the block goes
    expect(words).not.toContain("asks");
  });
  test("a block's lines have their own colours, and hide with their own layers", () => {
    const doc = open();
    const frame = { ...doc.layouts![0].entities![0], layerId: doc.layers.find((l) => l.name === "TITLE")!.id };
    const seen = (d: CadDocument) => strokes(buildDisplayList({ ...d, entities: [frame] }, { symbols: new Map(d.symbols.map((s) => [s.id, s])) }, 0.1)).map((m) => m.color);
    expect(seen(doc)).toEqual(["#0000ff", "#0000ff", "#ff0000"]);
    const all = { ...doc, layers: doc.layers.map((l) => ({ ...l, visible: true })) };
    expect(seen(all)).toEqual(["#0000ff", "#0000ff", "#ff0000", "#ff0000"]);
  });
  test("a layer used on it stays, and an import into another drawing leaves it out", () => {
    const doc = open();
    expect(layerDeleteOps(doc, doc.layers.find((l) => l.name === "TITLE")!.id)).toHaveProperty("error");
    const merged = mergeDxfPatch(importDxf('0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nEOF\n').doc, importDxf(FILE).doc, "");
    expect(JSON.stringify(merged)).not.toContain("ACME");
  });
});

describe("tables, blank patches and drawing order", () => {
  test("a table shows as the program that made it drew it", () => {
    const doc = open();
    const t = doc.entities.find((e) => e.kind === "symbol")!;
    if (t.kind !== "symbol") throw new Error();
    expect(t.position).toEqual({ x: 200, y: 300 });
    expect(t.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(doc.symbols.find((s) => s.id === t.symbolId)).toMatchObject({ name: "Table 1", entities: [{ kind: "line" }, { kind: "text", text: "DOOR" }] });
  });
  test("a wipeout covers what is under it", () => {
    const doc = open();
    const cover = doc.entities.find((e) => e.kind === "polygon")!;
    expect(shape(cover)).toMatchObject({ mask: {}, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }].map((p) => expect.objectContaining({ x: p.x })) });
    const marks = buildDisplayList({ ...doc, entities: [cover] }, { symbols: new Map() }, 0.1).marks;
    expect(marks).toMatchObject([{ t: "fill", color: "#ffffff" }]);
  });
  test("things are in the file's drawing order", () => {
    const ys = open().entities.flatMap((e) => (e.kind === "line" ? [e.a.y] : []));
    expect(ys).toEqual([50, 0]);
  });
});

describe("exporting it", () => {
  test("unchanged, it is the same file", () => {
    expect(exportDxf(open(), {})).toBe(FILE);
  });
  test("moved, only the places change", () => {
    const doc = open();
    const moved = { ...doc, entities: doc.entities.map((e) => translateEntity(e, { x: 5, y: 7 })), layouts: doc.layouts!.map((l) => ({ ...l, viewports: l.viewports.map((v) => ({ ...v, x: v.x + 25.4 })) })) };
    const dxf = exportDxf(moved, {});
    const [was, now] = [FILE, dxf].map((t) => t.split("\r\n").map((v) => v.trim()));
    expect(now.length).toBe(was.length);
    expect(now.join(" ")).toContain("331 A1 5 A4 331 A4 5 A1");
    const back = importDxf(dxf).doc;
    expect(back.entities.map(shape)).toEqual(moved.entities.map(shape));
    expect(back.layouts![0].viewports[0].x).toBeCloseTo(moved.layouts[0].viewports[0].x, 6);
    expect(back.layouts![0].entities!.map(shape)).toEqual(doc.layouts![0].entities!.map(shape));
  });
  test("put in another order, the file's own order gives way", () => {
    const doc = open();
    const back = importDxf(exportDxf({ ...doc, entities: [...doc.entities].reverse() }, {})).doc;
    expect(back.entities.map(shape)).toEqual([...doc.entities].reverse().map(shape));
  });
  test("written from scratch, the sheet, the table and the patch come back", () => {
    const { dxfSource: _source, ...doc } = open();
    const back = importDxf(exportDxf(doc, {})).doc;
    expect(back.entities.map(shape)).toEqual(doc.entities.map(shape));
    const [a, b] = [doc.layouts![0], back.layouts![0]];
    expect(b.entities!.map(shape)).toEqual(a.entities!.map(shape));
    expect(layoutPaper(back, b)).toEqual(layoutPaper(doc, a));
    expect(shape(b.viewports[0] as unknown as Entity)).toEqual(shape(a.viewports[0] as unknown as Entity));
  });
  test("a hatch stays without an outline", () => {
    const hatch = rec(0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES", 0, "HATCH", 8, "0", 2, "SOLID", 70, 1, 91, 1, 92, 3, 72, 0, 73, 1, 93, 3, 10, 0, 20, 0, 10, 9, 20, 0, 10, 9, 20, 9, 97, 0, 0, "ENDSEC", 0, "EOF");
    const doc = importDxf(hatch).doc;
    expect(doc.entities).toMatchObject([{ kind: "polygon", style: { fill: "solid", noOutline: true } }]);
    const dxf = exportDxf(doc, {});
    expect(dxf).not.toContain("LWPOLYLINE");
    expect(importDxf(dxf).doc.entities.map(shape)).toEqual(doc.entities.map(shape));
    expect(buildDisplayList(doc, { symbols: new Map() }, 0.1).marks.map((m) => m.t)).toEqual(["fill"]);
  });
});

describe("words on another program's sheet", () => {
  const change = (doc: CadDocument, f: (e: Entity) => Entity[]): CadDocument => ({ ...doc, layouts: doc.layouts!.map((l) => ({ ...l, entities: l.entities!.flatMap(f) })) });
  const isTitle = (e: Entity) => e.kind === "text" && e.text === "SHEET A1";
  const texts = (doc: CadDocument) => onSheet(doc.layouts![0]).flatMap((e) => (e.kind === "text" ? [e.text] : []));
  const lines = (s: string) => s.replace(/^ +/gm, "").split(/\r?\n/);
  /** How many lines the two files don't share. */
  const apart = (a: string, b: string) => {
    const left = new Map<string, number>();
    for (const x of lines(a)) left.set(x, (left.get(x) ?? 0) + 1);
    let n = 0;
    for (const x of lines(b)) if (left.get(x)) left.set(x, left.get(x)! - 1);
      else n++;
    return n;
  };

  test("untouched, the file is the same", () => expect(exportDxf(open(), {})).toBe(FILE));

  test("new words change one line of the file", () => {
    const dxf = exportDxf(change(open(), (e) => [isTitle(e) ? ({ ...e, text: "SHEET B2" } as Entity) : e]), {});
    expect(dxf).toContain("SHEET B2");
    expect(dxf).not.toContain("SHEET A1");
    expect(apart(FILE, dxf)).toBeLessThanOrEqual(2);
    expect(texts(importDxf(dxf).doc)).toContain("SHEET B2");
  });

  test("moved words come back where they were put", () => {
    const doc = change(open(), (e) => [isTitle(e) ? translateEntity(e, { x: 25.4, y: -50.8 }) : e]);
    const want = doc.layouts![0].entities!.find(isTitle)!;
    const back = importDxf(exportDxf(doc, {})).doc.layouts![0].entities!.find(isTitle)!;
    if (want.kind !== "text" || back.kind !== "text") throw new Error("no text");
    expect(back.position.x).toBeCloseTo(want.position.x, 4);
    expect(back.position.y).toBeCloseTo(want.position.y, 4);
    expect(back.height).toBeCloseTo(want.height, 4);
  });

  test("deleted words are gone, and the rest stays", () => {
    const dxf = exportDxf(change(open(), (e) => (isTitle(e) ? [] : [e])), {});
    expect(dxf).not.toContain("SHEET A1");
    expect(onSheet(importDxf(dxf).doc.layouts![0]).length).toBe(onSheet(open().layouts![0]).length - 1);
  });

  test("a note typed on the sheet comes back as a note, in the same place and as wide", () => {
    const doc = open();
    const note: TextEntity = { id: "n1", layerId: doc.layers[0].id, kind: "text", position: { x: 30, y: 60 }, text: "1. ALL PANELS ARE TO BE MEASURED ON SITE\n2. SEAL ALL JOINTS", height: 2.5, rotation: 0, align: "left", wrap: 40, hang: true };
    const again = importDxf(exportDxf({ ...doc, layouts: doc.layouts!.map((l) => ({ ...l, notes: [note] })) }, {})).doc;
    const [back] = again.layouts![0].notes!;
    expect({ text: back.text, hang: back.hang, align: back.align }).toEqual({ text: note.text, hang: true, align: "left" });
    for (const [a, b] of [[back.position.x, 30], [back.position.y, 60], [back.height, 2.5], [back.wrap!, 40]]) expect(a).toBeCloseTo(b, 3);
    expect(again.layouts![0].entities!.length).toBe(doc.layouts![0].entities!.length);
  });

  test("words with a place in the file survive saving, and can be found and replaced", () => {
    const doc = open();
    const r = replaceText(doc, "sheet a1", "Cover", {}, () => "x");
    expect(r.count).toBe(1);
    const patched = r.patch.ops.reduce<CadDocument>((d, o) => (o.op === "docProps" ? { ...d, ...o.after } : d), doc);
    expect(texts(importDxf(exportDxf(parseDocument(serializeDocument(patched)).doc, {})).doc)).toContain("Cover");
  });
});
