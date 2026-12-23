// A drawing opened from another program's DXF: exporting puts the changes into that file and leaves the rest alone.
import { describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { translateEntity } from "../src/kernel/edit";
import type { CadDocument, Entity, TextEntity } from "../src/kernel/types";

const rec = (...v: (string | number)[]) => v.join("\r\n");
const line = (h: string, x: number, layer = "A-WALL") => rec(0, "LINE", 5, h, 330, "1F", 100, "AcDbEntity", 8, layer, 100, "AcDbLine", 10, x, 20, 0, 30, 0, 11, x, 21, 100, 31, 0);
const ENTITIES = [
  line("A1", 0),
  // Something we can't read, and words with a font and a stacked fraction.
  rec(0, "IMAGE", 5, "A2", 330, "1F", 100, "AcDbEntity", 8, "A-WALL", 100, "AcDbRasterImage", 10, 5, 20, 5),
  rec(0, "MTEXT", 5, "A3", 330, "1F", 100, "AcDbEntity", 8, "NOTES", 100, "AcDbMText", 10, 10, 20, 50, 30, 0, 40, 2.5, 41, 0, 71, 1, 72, 5, 1, "{\\fRomanS|b0;PANEL \\S1/2;}", 7, "NOTES", 73, 1, 44, 1, 101, "Embedded Object", 70, 1, 10, 1, 20, 0, 30, 0, 11, 10, 21, 50, 31, 0, 40, 0),
  rec(0, "INSERT", 5, "A4", 330, "1F", 100, "AcDbEntity", 8, "A-WALL", 66, 1, 100, "AcDbBlockReference", 2, "TAG", 10, 30, 20, 30, 30, 0),
  rec(0, "ATTRIB", 5, "A5", 330, "A4", 100, "AcDbEntity", 8, "NOTES", 100, "AcDbText", 10, 31, 20, 31, 30, 0, 40, 2, 1, "D1", 7, "NOTES", 100, "AcDbAttribute", 2, "NO", 70, 0),
  rec(0, "SEQEND", 5, "A6", 330, "A4", 100, "AcDbEntity", 8, "A-WALL"),
  rec(0, "MULTILEADER", 5, "A7", 330, "1F", 100, "AcDbEntity", 8, "NOTES", 100, "AcDbMLeader", 270, 2, 300, "CONTEXT_DATA{", 40, 1, 10, 60, 20, 60, 30, 0, 41, 2.5, 140, 3, 145, 1, 290, 1, 304, "SEALANT", 11, 0, 21, 0, 31, 1, 340, "12", 12, 60, 22, 61, 32, 0, 13, 1, 23, 0, 33, 0, 42, 0, 43, 0, 171, 1, 90, -1073741824, 296, 0, 110, 60, 120, 60, 130, 0, 302, "LEADER{", 290, 1, 291, 1, 10, 55, 20, 60, 30, 0, 11, 1, 21, 0, 31, 0, 90, 0, 40, 4, 304, "LEADER_LINE{", 10, 40, 20, 40, 30, 0, 91, 0, 305, "}", 271, 0, 303, "}", 301, "}", 170, 1, 91, -1056964608, 171, -1, 172, 2),
];
const table = (name: string, h: string, ...rows: string[]) => rec(0, "TABLE", 2, name, 5, h, 330, 0, 100, "AcDbSymbolTable", 70, rows.length, ...rows, 0, "ENDTAB");
const row = (type: string, h: string, owner: string, ...v: (string | number)[]) => rec(0, type, type === "DIMSTYLE" ? 105 : 5, h, 330, owner, 100, "AcDbSymbolTableRecord", ...v);
const block = (name: string, h: string, owner: string, body = "") => [rec(0, "BLOCK", 5, `${h}1`, 330, owner, 100, "AcDbEntity", 8, 0, 100, "AcDbBlockBegin", 2, name, 70, 0, 10, 0, 20, 0, 30, 0, 3, name, 1, ""), body, rec(0, "ENDBLK", 5, `${h}2`, 330, owner, 100, "AcDbEntity", 8, 0, 100, "AcDbBlockEnd")].filter(Boolean).join("\r\n");
const FILE = `${[
  rec(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 9, "$INSUNITS", 70, 4, 9, "$LTSCALE", 40, 2, 9, "$HANDSEED", 5, "FFF", 0, "ENDSEC"),
  rec(0, "SECTION", 2, "TABLES"),
  table("LTYPE", "5", row("LTYPE", "14", "5", 100, "AcDbLinetypeTableRecord", 2, "Continuous", 70, 0, 3, "", 72, 65, 73, 0, 40, 0)),
  table("LAYER", "2", row("LAYER", "10", "2", 2, "0", 70, 0, 62, 7, 6, "Continuous"), row("LAYER", "30", "2", 2, "A-WALL", 70, 0, 62, 3, 6, "Continuous"), row("LAYER", "31", "2", 2, "NOTES", 70, 0, 62, 1, 6, "Continuous")),
  table("STYLE", "3", row("STYLE", "11", "3", 2, "Standard", 70, 0, 40, 0, 3, "txt"), row("STYLE", "12", "3", 2, "NOTES", 70, 0, 40, 0, 3, "romans.shx")),
  table("APPID", "9", row("APPID", "13", "9", 2, "ACAD", 70, 0)),
  table("DIMSTYLE", "A", row("DIMSTYLE", "27", "A", 2, "Standard", 70, 0)),
  table("BLOCK_RECORD", "1", row("BLOCK_RECORD", "1F", "1", 2, "*Model_Space"), row("BLOCK_RECORD", "20", "1", 2, "*Paper_Space"), row("BLOCK_RECORD", "21", "1", 2, "TAG")),
  rec(0, "ENDSEC"),
  rec(0, "SECTION", 2, "BLOCKS"),
  block("*Model_Space", "B", "1F"),
  block("*Paper_Space", "C", "20"),
  block("TAG", "D", "21", rec(0, "CIRCLE", 5, "D3", 330, "21", 100, "AcDbEntity", 8, "NOTES", 100, "AcDbCircle", 10, 0, 20, 0, 30, 0, 40, 5)),
  rec(0, "ENDSEC"),
  rec(0, "SECTION", 2, "ENTITIES"),
  ...ENTITIES,
  rec(0, "ENDSEC"),
  rec(0, "SECTION", 2, "OBJECTS", 0, "DICTIONARY", 5, "E0", 330, 0, 100, "AcDbDictionary", 281, 1, 3, "ACAD_GROUP", 350, "E1", 0, "DICTIONARY", 5, "E1", 330, "E0", 100, "AcDbDictionary", 281, 1, 0, "ENDSEC"),
  rec(0, "EOF"),
].join("\r\n")}\r\n`;

const open = () => parseDocument(serializeDocument(importDxf(FILE, { keep: true }).doc)).doc;
const out = (doc: CadDocument) => exportDxf(doc, {}).replace(/^ +/gm, "").split("\r\n").join("\n");
const norm = (s: string) => s.replace(/\r\n/g, "\n");
const change = (doc: CadDocument, id: string, f: (e: Entity) => Entity): CadDocument => ({ ...doc, entities: doc.entities.map((e) => (e.id === id ? f(e) : e)) });
const text = (doc: CadDocument, words: string) => doc.entities.find((e): e is TextEntity => e.kind === "text" && e.text.includes(words))!;
const has = (dxf: string, i: number) => dxf.includes(norm(ENTITIES[i]));
const again = (doc: CadDocument) => importDxf(exportDxf(doc, {})).doc;

describe("exporting a drawing that came from another program's DXF", () => {
  test("unchanged, it is the same file", () => {
    expect(exportDxf(open(), {})).toBe(FILE);
  });
  test("a moved line changes only its own record", () => {
    const doc = open();
    const l = doc.entities.find((e) => e.kind === "line")!;
    const dxf = out(change(doc, l.id, (e) => translateEntity(e, { x: 7, y: 3 })));
    for (const i of [1, 2, 3, 4, 5, 6]) expect(has(dxf, i)).toBe(true);
    expect(dxf).toContain("5\nA1\n330\n1F\n100\nAcDbEntity\n8\nA-WALL\n100\nAcDbLine\n10\n7.0\n20\n3.0\n30\n0\n11\n7.0\n21\n103.0");
  });
  test("reworded text keeps its font", () => {
    const doc = open();
    const t = text(doc, "PANEL");
    const next = change(doc, t.id, (e) => ({ ...e, text: "BRACKET\n90°" }) as Entity);
    const dxf = out(next);
    expect(dxf).toContain("{\\fRomanS|b0;BRACKET\\P90\\U+00B0}");
    expect(dxf).toContain("7\nNOTES");
    expect(text(again(next), "BRACKET").text).toBe("BRACKET\n90°");
  });
  test("an edited attribute stays an attribute, a deleted one is hidden", () => {
    const doc = open();
    const t = text(doc, "D1");
    expect(out(change(doc, t.id, (e) => ({ ...e, text: "D2" }) as Entity))).toContain("AcDbText\n10\n31\n20\n31\n30\n0\n40\n2\n1\nD2");
    const gone = { ...doc, entities: doc.entities.filter((e) => e.id !== t.id) };
    expect(out(gone)).toContain("2\nNO\n70\n1");
    expect(text(again(gone), "D1")).toBeUndefined();
  });
  test("a callout with its leader comes in, and its words can change", () => {
    const doc = open();
    const t = text(doc, "SEALANT");
    const arrow = doc.entities.find((e) => e.kind === "polyline" && e.style?.startEnding === "arrow");
    expect(arrow).toMatchObject({ points: [{ x: 40, y: 40 }, { x: 55, y: 60 }, { x: 59, y: 60 }], style: { endingSize: 3 } });
    expect(out(change(doc, t.id, (e) => ({ ...e, text: "NEW SEALANT" }) as Entity))).toContain("304\nNEW SEALANT\n");
  });
  test("deleted objects go, new ones are added with their own layer, line type and dimension", () => {
    const doc = open();
    const l = doc.entities.find((e) => e.kind === "line")!;
    const next: CadDocument = {
      ...doc,
      layers: [...doc.layers, { id: "new", name: "MINE", visible: true, locked: false, scale: 1, color: "#123456" }],
      entities: [
        ...doc.entities.filter((e) => e !== l),
        { id: "n1", kind: "circle", center: { x: 1, y: 2 }, r: 3, layerId: "new", style: { dash: "dashed" }, groups: ["g"] },
        { id: "n2", kind: "dimension", dimType: "horizontal", points: [{ x: 0, y: 0 }, { x: 50, y: 0 }], refs: [null, null], linePoint: { x: 0, y: 20 }, layerId: "new", groups: ["g"] },
      ],
    };
    const dxf = out(next);
    expect(has(dxf, 0)).toBe(false);
    expect(has(dxf, 1)).toBe(true);
    // The file's dashes are drawn at twice their size.
    expect(dxf).toContain("6\nDASHED\n48\n0.5");
    const back = again(next);
    expect(back.entities.length).toBe(next.entities.length);
    expect(back.layers.find((x) => x.name === "MINE")?.color).toBe("#123456");
    expect(back.entities.filter((e) => e.groups?.length)).toHaveLength(2);
    // Every handle is used once.
    const handles = [...dxf.matchAll(/\n0\n[A-Z_]+\n(?:5|105)\n([0-9A-F]+)\n/g)].map((m) => m[1]);
    expect(new Set(handles).size).toBe(handles.length);
  });
  test("a layer's colour and name change in place", () => {
    const doc = open();
    const dxf = out({ ...doc, layers: doc.layers.map((l) => (l.name === "A-WALL" ? { ...l, name: "WALLS", color: "#ff0000" } : l)) });
    expect(dxf).toContain("2\nWALLS\n70\n0\n62\n1\n");
    expect(dxf).not.toContain("A-WALL");
  });
  test("a shape in a block shows its layer's colour", () => {
    expect(open().symbols[0].entities[0].style?.color).toBe("#ff0000");
  });
  test("the second object in a 2018 text doesn't turn it", () => {
    expect(text(open(), "PANEL").rotation).toBe(0);
  });
  test("our own exports are not kept", () => {
    const { dxfSource: _, ...doc } = open();
    expect(importDxf(exportDxf(doc as CadDocument, {}), { keep: true }).doc.dxfSource).toBeUndefined();
  });
});

describe("the page of a drawing that came from a DXF", () => {
  const page = (paperId: string, landscape = true, pagesX = 1, pagesY = 1) => ({ paperId, landscape, pagesX, pagesY });
  test("is one the drawing fits on", () => {
    expect(importDxf(FILE).doc.sheet).toEqual(page("a4"));
    expect(importDxf(FILE.replace(line("A1", 0), line("A1", 500))).doc.sheet).toEqual(page("a2"));
    expect(importDxf(FILE.replace(line("A1", 0), line("A1", 3000))).doc.sheet).toEqual(page("a0", true, 3, 1));
    // Away from the origin no page reaches it, so it gets one of the right size.
    expect(importDxf(FILE.replace(line("A1", 0), line("A1", -500))).doc.sheet).toEqual(page("a2"));
  });
  test("goes out when it was changed, also in a file without tabs, and only then", () => {
    const doc = open();
    const next = { ...doc, sheet: page("archD", false, 2) };
    const dxf = exportDxf(next, {});
    expect(importDxf(dxf, { keep: true }).doc.sheet).toEqual(next.sheet);
    for (let i = 0; i < ENTITIES.length; i++) expect(has(out(next), i)).toBe(true);
    expect(exportDxf({ ...next, sheet: doc.sheet }, {})).toBe(FILE);
  });
});
