// Pictures in a DXF, which only names their files: where they go, what stands in for a missing one, and getting them back out.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzlibSync, zlibSync } from "fflate";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { run as cli } from "../src/cli/run";
import { exportDxf as writeDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { pdfImage } from "../src/io/pdfImage";
import { missingPictures, picturePlaces } from "../src/io/pictureFiles";
import { plotPdf } from "../src/io/pdfPlotter";
import { PAPER_SIZES, buildDisplayList } from "../src/io/plot";
import { exportSvg } from "../src/io/svgExporter";
import { rotateAbout, transformEntity, translateEntity } from "../src/kernel/edit";
import { type PictureEntity, pictureRings } from "../src/kernel/picture";
import type { CadDocument, Entity } from "../src/kernel/types";
import { mergeDxfPatch } from "../src/state/dxfMerge";
import { findPictures } from "../src/state/pictureLoad";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

type V = string | number;
const rec = (...v: V[]) => v.join("\r\n");
const ent = (type: string, h: string, ...v: V[]) => rec(0, type, 5, h, 330, "1F", 100, "AcDbEntity", 8, "0", ...v);
const table = (name: string, h: string, ...rows: string[]) => rec(0, "TABLE", 2, name, 5, h, 330, 0, 100, "AcDbSymbolTable", 70, rows.length, ...rows, 0, "ENDTAB");
const row = (type: string, h: string, owner: string, ...v: V[]) => rec(0, type, 5, h, 330, owner, 100, "AcDbSymbolTableRecord", ...v);
/** 400 x 200 pixels, half a millimetre each, unless told otherwise. */
const image = (h: string, def: string, x: number, y: number, flags: number, ...more: V[]) =>
  ent("IMAGE", h, 100, "AcDbRasterImage", 90, 0, 10, x, 20, y, 30, 0, 11, 0.5, 21, 0, 31, 0, 12, 0, 22, 0.5, 32, 0, 13, 400, 23, 200, 340, def, 70, flags, ...more);
const exportDxf = (doc: CadDocument) => writeDxf(doc, {});
const LOGO = "..\\art\\logo.png";
const FILE = `${[
  rec(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 9, "$INSUNITS", 70, 4, 9, "$HANDSEED", 5, "FFF", 0, "ENDSEC"),
  rec(0, "SECTION", 2, "TABLES"),
  table("LTYPE", "5", row("LTYPE", "14", "5", 2, "Continuous", 70, 0, 3, "", 72, 65, 73, 0, 40, 0)),
  table("LAYER", "2", row("LAYER", "10", "2", 2, "0", 70, 0, 62, 7, 6, "Continuous")),
  table("STYLE", "3", row("STYLE", "11", "3", 2, "Standard", 70, 0, 40, 0, 3, "txt")),
  table("APPID", "9", row("APPID", "13", "9", 2, "ACAD", 70, 0)),
  table("DIMSTYLE", "A", rec(0, "DIMSTYLE", 105, "27", 330, "A", 100, "AcDbSymbolTableRecord", 2, "Standard", 70, 0)),
  table("BLOCK_RECORD", "1", row("BLOCK_RECORD", "1F", "1", 2, "*Model_Space")),
  rec(0, "ENDSEC"),
  rec(0, "SECTION", 2, "BLOCKS"),
  rec(0, "BLOCK", 5, "B1", 330, "1F", 100, "AcDbEntity", 8, 0, 100, "AcDbBlockBegin", 2, "*Model_Space", 70, 0, 10, 0, 20, 0, 30, 0, 3, "*Model_Space", 1, "", 0, "ENDBLK", 5, "B2", 330, "1F", 100, "AcDbEntity", 8, 0, 100, "AcDbBlockEnd"),
  rec(0, "ENDSEC"),
  rec(0, "SECTION", 2, "ENTITIES"),
  image("A1", "D1", 0, 0, 3, 280, 0, 281, 50, 282, 50, 283, 0),
  // The right half, faded; clip corners are pixels from the upper left.
  image("A2", "D1", 300, 0, 7, 280, 1, 281, 50, 282, 50, 283, 40, 71, 1, 91, 2, 14, 199.5, 24, -0.5, 14, 399.5, 24, 199.5),
  image("A3", "D2", 600, 0, 3, 280, 0),
  image("A4", "D2", 900, 0, 2, 280, 0),
  ent("OLE2FRAME", "A5", 100, "AcDbOle2Frame", 70, 2, 10, 0, 20, 500, 30, 0, 11, 80, 21, 460, 31, 0),
  rec(0, "ENDSEC"),
  rec(
    ...[0, "SECTION", 2, "OBJECTS", 0, "DICTIONARY", 5, "E0", 330, 0, 100, "AcDbDictionary", 281, 1, 3, "ACAD_IMAGE_DICT", 350, "E1"],
    ...[0, "DICTIONARY", 5, "E1", 330, "E0", 100, "AcDbDictionary", 281, 1, 3, "logo", 350, "D1", 3, "map", 350, "D2"],
    ...[0, "IMAGEDEF", 5, "D1", 330, "E1", 100, "AcDbRasterImageDef", 90, 0, 1, LOGO, 10, 400, 20, 200, 11, 1, 21, 1, 280, 1, 281, 0],
    ...[0, "IMAGEDEF", 5, "D2", 330, "E1", 100, "AcDbRasterImageDef", 90, 0, 1, "map.jpg", 10, 400, 20, 200, 11, 1, 21, 1, 280, 1, 281, 0],
    ...[0, "ENDSEC", 0, "EOF"],
  ),
].join("\r\n")}\r\n`;

/** 4 x 2 pixels. */
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAADklEQVR4nGP4z4BAKBwAb6oH+ca1bVwAAAAASUVORK5CYII=";
const kept = () => importDxf(FILE, { keep: true }).doc;
const found = (doc: CadDocument): CadDocument => ({ ...doc, pictures: { [LOGO]: PNG } });
const pictures = (doc: CadDocument) => doc.entities as PictureEntity[];
const marks = (doc: CadDocument, ...at: number[]) => buildDisplayList({ ...doc, entities: at.map((i) => doc.entities[i]) }, { symbols: new Map() }, 0.1).marks;
const plain = (p: { x: number; y: number }[]) => p.map(({ x, y }) => [Math.round(x * 1e3) / 1e3 + 0, Math.round(y * 1e3) / 1e3 + 0]);

describe("reading", () => {
  test("each picture is where the drawing has it, with its part and its fade", () => {
    const r = importDxf(FILE);
    expect(r.warnings).toEqual([]);
    const [whole, half, , off, ole] = pictures(r.doc);
    expect(whole.picture).toEqual({ file: LOGO, w: 400, h: 200 });
    expect(plain(whole.points)).toEqual([[0, 0], [200, 0], [200, 100], [0, 100]]);
    expect(half.picture.fade).toBeCloseTo(0.4, 9);
    const xs = pictureRings(half)[0].map((p) => p.x);
    expect([Math.min(...xs), Math.max(...xs)].map((x) => Math.round(x * 1e3) / 1e3)).toEqual([400, 500]);
    expect(off.picture.off).toBe(true);
    expect(ole).toMatchObject({ picture: { note: "Embedded object" }, locked: true });
    expect(missingPictures(r.doc)).toEqual([LOGO, "map.jpg"]);
  });
  test("saving keeps the pictures and drops a damaged one", () => {
    const doc = found(kept());
    const back = parseDocument(serializeDocument({ ...doc, pictures: { ...doc.pictures, bad: "data:text/html,x" } })).doc;
    expect(back.pictures).toEqual({ [LOGO]: PNG });
    expect(pictures(back).map((e) => e.picture)).toEqual(pictures(doc).map((e) => e.picture));
  });
  test("it is looked for where the drawing says and next to it, and never on another computer", () => {
    expect(picturePlaces(LOGO, "C:\\jobs\\a.dxf")).toEqual(["C:\\jobs\\..\\art\\logo.png", "C:\\jobs\\logo.png"]);
    expect(picturePlaces("D:\\x\\logo.png", "C:\\jobs\\a.dxf")).toEqual(["D:\\x\\logo.png", "C:\\jobs\\logo.png"]);
    for (const far of ["\\\\server\\share\\logo.png", "//server/share/logo.png", "https://server/logo.png", "file://server/logo.png"]) expect(picturePlaces(far, "C:\\jobs\\a.dxf")).toEqual(["C:\\jobs\\logo.png"]);
  });
});

describe("showing", () => {
  test("a picture that was found is drawn, cut and faded", () => {
    const doc = found(kept());
    expect(marks(doc, 0)[0]).toMatchObject({ t: "image", href: PNG, opacity: 1 });
    const [cut] = marks(doc, 1);
    expect(cut).toMatchObject({ t: "image", opacity: 0.6 });
    const svg = exportSvg(buildDisplayList({ ...doc, entities: [doc.entities[1]] }, { symbols: new Map() }, 0.1), { scale: 1 });
    expect(svg).toContain(PNG);
    expect(svg).toContain("<clipPath");
    const { pdf } = plotPdf(buildDisplayList(doc, { symbols: new Map() }, 0.1), { paper: PAPER_SIZES[0], landscape: true, fit: true, scale: 1 });
    expect(pdf.match(/\/Subtype \/Image/g)).toHaveLength(1); // one file, placed twice
    expect(pdf).toContain("/ca 0.6");
  });
  test("one that is missing shows as a box that names it, and one that is off doesn't show", () => {
    const doc = found(kept());
    const box = marks(doc, 2);
    expect(box.some((m) => m.t === "image")).toBe(false);
    expect(box.flatMap((m) => (m.t === "text" ? [m.str] : []))).toEqual(["Missing picture: map.jpg"]);
    expect(marks(doc, 3).filter((m) => m.t === "text" || m.t === "image")).toEqual([]);
    expect(marks(doc, 4).flatMap((m) => (m.t === "text" ? [m.str] : []))).toEqual(["Embedded object"]);
  });
});

describe("writing", () => {
  const again = (doc: CadDocument) => pictures(importDxf(exportDxf(doc)).doc);
  const same = (a: PictureEntity[], b: PictureEntity[]) => {
    expect(a.map((e) => plain(e.points))).toEqual(b.map((e) => plain(e.points)));
    expect(a.map((e) => ({ ...e.picture, clip: e.picture.clip && plain(e.picture.clip) }))).toEqual(b.map((e) => ({ ...e.picture, clip: e.picture.clip && plain(e.picture.clip) })));
  };
  test("an unchanged file comes out as it went in, whether or not its pictures were found", () => {
    expect(exportDxf(kept())).toBe(FILE);
    expect(exportDxf(found(kept()))).toBe(FILE);
  });
  test("a moved or turned picture changes only that picture", () => {
    const doc = kept();
    const entities = doc.entities.map((e, i): Entity => (i === 0 ? translateEntity(e, { x: 7, y: 9 }) : i === 1 ? transformEntity(e, rotateAbout({ x: 0, y: 0 }, Math.PI / 6)) : e));
    const out = exportDxf({ ...doc, entities });
    same(pictures(importDxf(out).doc), entities as PictureEntity[]);
    expect(out.match(/ 0\r\nIMAGEDEF\r/g)).toHaveLength(2);
    const rest = (s: string) => s.slice(s.indexOf("OLE2FRAME")).replace(/^ +/gm, "");
    expect(rest(out)).toBe(rest(FILE));
  });
  test("a copy in a kept file uses the file's own picture", () => {
    const doc = kept();
    const copy = { ...translateEntity(doc.entities[0], { x: 0, y: 200 }), id: "copy" } as Entity;
    const out = exportDxf({ ...doc, entities: [...doc.entities, copy] });
    expect(out.match(/ 0\r\nIMAGEDEF\r/g)).toHaveLength(2);
    expect(pictures(importDxf(out).doc)).toHaveLength(6);
  });
  test("a file of our own has them too", () => {
    const { dxfSource: _, ...doc } = kept();
    same(again(doc as CadDocument), pictures(doc as CadDocument));
  });
});

describe("finding them", () => {
  test("an import takes the pictures it is given and says which are missing", () => {
    const s = new Session(newDocument());
    const r = execute(s, "import.dxf", { text: FILE, pictures: { "logo.png": PNG } });
    expect(r).toMatchObject({ ok: true, data: { missingPictures: ["map.jpg"] } });
    expect(s.doc.pictures).toEqual({ [LOGO]: PNG });
    expect(execute(s, "import.dxf", { text: FILE, pictures: { "logo.png": "nope" } })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });
  test("a merged drawing brings its pictures", () => {
    const { patch } = mergeDxfPatch(newDocument(), found(importDxf(FILE).doc), "DXF");
    expect(patch.ops).toContainEqual(expect.objectContaining({ op: "docProps", after: { pictures: { [LOGO]: PNG } } }));
  });
  test("picked files go where the drawing wants their name, as one undo step", async () => {
    const readers = globalThis.FileReader;
    // Bun has no FileReader.
    globalThis.FileReader = class {
      result = "";
      onload?: () => void;
      readAsDataURL() {
        this.result = PNG;
        queueMicrotask(() => this.onload?.());
      }
    } as never;
    try {
      useDocumentStore.getState().load(kept());
      await findPictures(async () => [new File(["x"], "LOGO.PNG"), new File(["x"], "other.png")]);
      const s = useDocumentStore.getState();
      expect(s.doc.pictures).toEqual({ [LOGO]: PNG });
      s.undo();
      expect(useDocumentStore.getState().doc.pictures).toBeUndefined();
    } finally {
      globalThis.FileReader = readers;
      useDocumentStore.getState().load(newDocument());
    }
  });

  let dir = "";
  beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), "tcad-pic-"))));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("on the command line a picture may be a file", () => {
    writeFileSync(join(dir, "a.tcad"), serializeDocument(newDocument()));
    writeFileSync(join(dir, "logo.png"), Buffer.from(PNG.split(",")[1], "base64"));
    const r = cli(["import.dxf", join(dir, "a.tcad"), "--args", JSON.stringify({ text: FILE, pictures: { "logo.png": join(dir, "logo.png") } })]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("map.jpg");
  });
});

describe("PNG and JPEG files in a PDF", () => {
  const chunk = (name: string, data: number[] | Uint8Array) => [0, 0, data.length >> 8, data.length & 255, ...[...name].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  const png = (w: number, h: number, depth: number, type: number, rows: number[], more: number[] = [], interlaced = 0) =>
    `data:image/png;base64,${btoa(String.fromCharCode(0x89, 80, 78, 71, 13, 10, 26, 10, ...chunk("IHDR", [0, 0, 0, w, 0, 0, 0, h, depth, type, 0, 0, interlaced]), ...more, ...chunk("IDAT", zlibSync(new Uint8Array(rows))), ...chunk("IEND", [])))}`;
  const pixels = (url: string) => {
    const r = pdfImage(url)!;
    return { colors: [...unzlibSync(r.data)], ...(r.mask ? { alpha: [...unzlibSync(r.mask.data)] } : {}) };
  };
  test("line filters are undone", () => {
    // Up, then left, then Paeth, on grey pixels.
    expect(pixels(png(2, 3, 8, 0, [0, 10, 20, 2, 1, 1, 4, 5, 6])).colors).toEqual([10, 20, 11, 21, 16, 27]);
    expect(pixels(png(3, 1, 8, 0, [1, 10, 1, 1])).colors).toEqual([10, 11, 12]);
  });
  test("few colours, deep colours and see-through parts", () => {
    expect(pixels(png(4, 1, 1, 0, [0, 0b10100000])).colors).toEqual([255, 0, 255, 0]);
    expect(pixels(png(2, 1, 4, 3, [0, 0x10], [...chunk("PLTE", [1, 2, 3, 4, 5, 6]), ...chunk("tRNS", [0])]))).toEqual({ colors: [4, 5, 6, 1, 2, 3], alpha: [255, 0] });
    expect(pixels(png(1, 1, 16, 2, [0, 1, 99, 2, 99, 3, 99])).colors).toEqual([1, 2, 3]);
    expect(pixels(png(1, 1, 8, 6, [0, 9, 8, 7, 128]))).toEqual({ colors: [9, 8, 7], alpha: [128] });
  });
  test("an interlaced one", () => {
    // 2 x 2: the first pass has one pixel, the sixth one, the seventh a row.
    expect(pixels(png(2, 2, 8, 0, [0, 1, 0, 2, 0, 3, 4], [], 1)).colors).toEqual([1, 2, 3, 4]);
  });
  test("one that was cut short is white where it stops, and a damaged one is left out", () => {
    expect(pixels(png(2, 2, 8, 0, [0, 1, 2])).colors).toEqual([1, 2, 255, 255]);
    expect(pdfImage("data:image/png;base64,iVBORw0KGgo=")).toBeNull();
    expect(pdfImage("data:image/jpeg;base64,/9j/")).toBeNull();
  });
});
