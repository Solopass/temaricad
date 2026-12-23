// Fonts of texts from another program: which font it is, how it is drawn, and getting it back out.
import { describe, expect, test } from "bun:test";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { plotPdf } from "../src/io/pdfPlotter";
import { PAPER_SIZES, buildDisplayList } from "../src/io/plot";
import { exportSvg } from "../src/io/svgExporter";
import { cssFont, faceOf, familyLook, fileLook, fontFile } from "../src/kernel/fonts";
import { textWidth } from "../src/kernel/textMetrics";
import type { CadDocument, TextEntity } from "../src/kernel/types";

const style = (name: string, file: string, ...more: (string | number)[]) => ["0", "STYLE", "2", name, "70", 0, "40", 0, "3", file, ...more];
const mtext = (raw: string, name = "Standard") => ["0", "MTEXT", "8", "0", "10", 0, "20", 0, "40", 5, "41", 0, "71", 1, "1", raw, "7", name];
const text = (words: string, name: string) => ["0", "TEXT", "8", "0", "10", 0, "20", 0, "40", 5, "1", words, "7", name];
const file = (...ents: (string | number)[][]) =>
  [
    ...["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", 4, "0", "ENDSEC", "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "STYLE"],
    ...style("Standard", "txt"),
    ...style("TITLES", "timesbd.ttf", 1001, "ACAD", 1000, "Times New Roman", 1071, 0x2000000 + 18),
    ...style("CODE", "cour.ttf"),
    ...style("ROMAN", "romant.shx"),
    ...style("PLAIN", "arial.ttf", 1001, "ACAD", 1000, "Arial", 1071, 34),
    ...["0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES"],
    ...ents.flat(),
    ...["0", "ENDSEC", "0", "EOF"],
  ].join("\n");
const texts = (doc: CadDocument) => doc.entities as TextEntity[];
const looks = (...ents: (string | number)[][]) => texts(importDxf(file(...ents)).doc).map((t) => t.style);

describe("which font it is", () => {
  test("from the text style", () => {
    expect(looks(text("a", "TITLES"), text("b", "CODE"), text("c", "ROMAN"), text("d", "PLAIN"), text("e", "Standard"))).toEqual([{ bold: true, font: "Times New Roman" }, { font: "Courier New" }, { font: "Times New Roman" }, undefined, undefined]);
  });
  test("from the codes ahead of a paragraph, unless they are only for its first words", () => {
    expect(looks(mtext("{\\fGeorgia|b1|i1|c0|p18;ALL OF\\PIT}"), mtext("\\A1;\\fArial|b0|i0;plain", "TITLES"), mtext("{\\fGeorgia|b1|i0;TITLE} and the rest"), mtext("\\Fromans.shx;strokes", "TITLES"))).toEqual([
      { bold: true, italic: true, font: "Georgia" },
      undefined,
      undefined,
      undefined,
    ]);
  });
  test("from the name of its file", () => {
    expect(["ARIALN.TTF", "arialbi.ttf", "timesi.ttf", "OpenSans-SemiboldItalic.ttf", "C:\\fonts\\calibriz.ttf", "simplex.shx", "txt", ""].map(fileLook)).toEqual([
      { font: "Arial Narrow" },
      { bold: true, italic: true },
      { italic: true, font: "Times New Roman" },
      { bold: true, italic: true, font: "Open Sans" },
      { bold: true, italic: true, font: "Calibri" },
      {},
      {},
      {},
    ]);
    for (const look of [familyLook("Calibri", true, true), familyLook("Swiss Thing", true, false), familyLook("", false, true)]) expect(fileLook(fontFile(look))).toEqual(look);
  });
});

describe("drawing it", () => {
  const doc = importDxf(file(text("WAM", "TITLES"), text("WAM", "CODE"))).doc;
  const list = buildDisplayList(doc, { symbols: new Map() }, 0.1);
  test("its capitals are as tall as Helvetica's", () => {
    expect(cssFont({ font: "Times New Roman", bold: true }, 10)).toMatch(/^bold 10\.8\d*px "Times New Roman", /);
    expect(cssFont(undefined, 10)).toMatch(/^10px "Helvetica Neue"/);
  });
  test("a name from a file can't be anything but a name", () => {
    expect(faceOf('x"; } <b>&url(').family).toStartWith('"x  burl", ');
  });
  test("widths are the font's own", () => {
    expect(textWidth("iii", 10, { font: "Courier New" })).toBeCloseTo(textWidth("WWW", 10, { font: "Courier New" }), 9);
    expect(textWidth("Width", 10, { font: "Arial Narrow" })).toBeCloseTo(0.82 * textWidth("Width", 10), 9);
  });
  test("a PDF has the nearest standard font, and an SVG its name", () => {
    const { pdf } = plotPdf(list, { paper: PAPER_SIZES[0], landscape: true, scale: 1 });
    for (const base of ["/Helvetica ", "/Times-Bold ", "/Courier "]) expect(pdf).toContain(`/BaseFont ${base}`);
    const svg = exportSvg(list, { scale: 1 });
    expect(svg).toContain(`font-family="'Times New Roman', `);
    expect(svg).toContain(`font-family="'Courier New', `);
  });
});

test("our own DXF keeps the font", () => {
  const ents = [text("a", "TITLES"), text("b", "CODE"), mtext("{\\fSwiss Thing|b0|i1;x\\Py}"), text("d", "PLAIN")];
  const doc = importDxf(file(...ents)).doc;
  const out = exportDxf(doc, {});
  expect(texts(importDxf(out).doc).map((t) => t.style)).toEqual(texts(doc).map((t) => t.style));
  expect(out.match(/AcDbTextStyleTableRecord/g)).toHaveLength(5);
});

test("a colour code without its end doesn't take the words after it", () => {
  const doc = importDxf(file(mtext("one {\\C1two} \\H0.7x;three \\C3;four \\A1;five"))).doc;
  expect(texts(doc)[0].text).toBe("one two three four five");
});

test("a leader's arrow is as slim as in the program that made it, also in our own DXF", () => {
  const leader = ["0", "LEADER", "8", "0", "3", "Standard", "71", 1, "72", 0, "76", 2, "10", 0, "20", 0, "10", 60, "20", 0];
  const doc = importDxf(file(leader)).doc;
  const width = (d: CadDocument) => {
    const [arrow] = buildDisplayList(d, { symbols: new Map() }, 0.1).marks.flatMap((m) => (m.t === "fill" ? [m.rings[0]] : []));
    const [xs, ys] = [arrow.map((p) => p.x), arrow.map((p) => p.y)];
    return (Math.max(...ys) - Math.min(...ys)) / (Math.max(...xs) - Math.min(...xs));
  };
  expect(width(doc)).toBeCloseTo(1 / 3, 6);
  expect(width(importDxf(exportDxf(doc, {})).doc)).toBeCloseTo(1 / 3, 6);
});
