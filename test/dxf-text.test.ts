// DXF text: paragraph width, underline codes, letter stretch, and characters outside ASCII.
import { pdfText } from "./pdf";
import { describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { Session, newDocument } from "../src/api/session";
import { decodeDxf, exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import type { CadDocument, TextEntity } from "../src/kernel";
import { textCorners } from "../src/kernel/prims";
import { shownText, textWidth, wrapText } from "../src/kernel/textMetrics";

type V = string | number;
const dxf = (entities: V[], tables: V[] = []) =>
  [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", ...(tables.length ? [0, "SECTION", 2, "TABLES", ...tables, 0, "ENDSEC"] : []), 0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF"].join("\n");
const texts = (doc: CadDocument) => doc.entities.filter((e): e is TextEntity => e.kind === "text");
const first = (entities: V[], tables?: V[]) => texts(importDxf(dxf(entities, tables)).doc)[0];
const mtext = (str: string, width: number, extra: V[] = []): V[] => [0, "MTEXT", 8, "0", 10, 0, 20, 0, 40, 7.2, 41, width, 71, 1, ...extra, 1, str];
const text = (str: string, extra: V[] = []): V[] => [0, "TEXT", 8, "0", 10, 0, 20, 0, 40, 7.2, 1, str, ...extra];
const withText = (t: Partial<TextEntity>): CadDocument => {
  const doc = newDocument();
  doc.units = "mm";
  return { ...doc, entities: [{ id: "t", layerId: doc.layers[0].id, kind: "text", position: { x: 0, y: 0 }, text: "x", height: 3, rotation: 0, align: "left", ...t }] };
};

describe("wrapping", () => {
  test("a paragraph wraps at its width and keeps every word", () => {
    const note = "BRACED WALL PANEL MIN 3/8 OSB PANEL WITH NAILING PER CODE";
    const e = first(mtext(note, 120));
    expect(e.text).toBe(note); // the words stay whole
    const lines = shownText(e).split("\n");
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join(" ")).toBe(note);
    for (const l of lines) expect(textWidth(l, 10)).toBeLessThanOrEqual(120.1);
  });
  test("no width, or a wide enough one, leaves the line alone", () => {
    expect(first(mtext("ONE TWO THREE", 0)).text).toBe("ONE TWO THREE");
    expect(first(mtext("ONE TWO THREE", 500)).text).toBe("ONE TWO THREE");
  });
  test("a word wider than the paragraph stays whole, and blank lines stay", () => {
    expect(wrapText("AB SUPERCALIFRAGILISTIC CD", 10, 40)).toEqual(["AB", "SUPERCALIFRAGILISTIC", "CD"]);
    expect(wrapText("A\n\nB", 10, 40)).toEqual(["A", "", "B"]);
    const s = "EXACT FIT";
    expect(wrapText(s, 10, textWidth(s, 10))).toEqual([s]);
  });
  test("a bottom-attached note grows upwards when it wraps", () => {
    const e = first(mtext("ONE TWO THREE FOUR FIVE SIX", 60).map((v, i, a) => (a[i - 1] === 71 ? 7 : v)));
    const n = shownText(e).split("\n").length;
    expect(n).toBeGreaterThan(1);
    expect(e.position.y).toBeCloseTo((n - 1) * 13.5, 6);
  });
});

describe("percent codes", () => {
  test("underline, overline and strikethrough codes are dropped", () => {
    expect(first(text("%%uKITCHEN%%U")).text).toBe("KITCHEN");
    expect(first(text("%%oA%%o %%kB%%k")).text).toBe("A B");
    expect(first(mtext("%%uHALL", 0)).text).toBe("HALL");
  });
  test("the other codes still read, numbered characters too", () => {
    expect(first(text("45%%d %%p2 %%c5 10%%% %%065")).text).toBe("45° ±2 ⌀5 10% A");
  });
  test("percent signs a person typed survive a round trip", () => {
    for (const s of ["100%%used", "50%%100", "5%"]) expect(texts(importDxf(exportDxf(withText({ text: s }), {})).doc)[0].text).toBe(s);
  });
});

describe("stretched text", () => {
  const style: V[] = [0, "TABLE", 2, "STYLE", 70, 1, 0, "STYLE", 2, "Narrow", 70, 0, 40, 0, 41, 0.7, 0, "ENDTAB"];
  test("TEXT keeps its own factor; MTEXT takes its style's, or a leading \\W", () => {
    expect(first(text("A", [41, 1.5])).widthFactor).toBe(1.5);
    expect(first(text("A", [41, 1]))).not.toHaveProperty("widthFactor");
    expect(first(mtext("A", 0, [7, "NARROW"]), style).widthFactor).toBe(0.7);
    expect(first(mtext("{\\fArial|b0;\\W0.5;A}", 0, [7, "Narrow"]), style).widthFactor).toBe(0.5);
  });
  test("narrow text fits more words on a line", () => {
    const n = (extra: V[]) => shownText(first(mtext("ONE TWO THREE FOUR FIVE SIX", 80, extra), style)).split("\n").length;
    expect(n([7, "Narrow"])).toBeLessThan(n([]));
  });
  test("the box, DXF, .tcad, SVG and PDF all use it", () => {
    const doc = withText({ text: "WIDE", widthFactor: 2 });
    const e = texts(doc)[0];
    const c = textCorners(e);
    expect(c[1].x - c[0].x).toBeCloseTo(2 * textWidth("WIDE", 3), 9);
    expect(texts(importDxf(exportDxf(doc, {})).doc)[0].widthFactor).toBe(2);
    expect(texts(parseDocument(serializeDocument(doc)).doc)[0].widthFactor).toBe(2);
    const bad = serializeDocument(doc).replace(/"widthFactor":\s*2/, '"widthFactor": -1');
    expect(texts(parseDocument(bad).doc)[0]).not.toHaveProperty("widthFactor");
    const s = new Session(doc);
    const data = (name: string) => {
      const r = execute(s, name, {});
      if (!r.ok) throw new Error(r.error.message);
      return r.data as { content?: string; svg?: string; base64?: string };
    };
    expect(JSON.stringify(data("export.svg"))).toContain("scale(2 1)");
    const pdf = pdfText(atob(data("export.pdf").base64!));
    const tm = /Tf ([\d.]+) 0 0 ([\d.]+) [\d.]+ [\d.]+ Tm 0 0 Td \(WIDE\)/.exec(pdf);
    expect([tm?.[1], tm?.[2]].map(Number)).toEqual([2, 1]);
  });
});

describe("characters outside ASCII", () => {
  test("the file is plain ASCII with a code page, and reads back the same", () => {
    const s = "28.4 m² Café Ø ⌀ 😀";
    const out = exportDxf(withText({ text: s, tags: ["entrée", "a\\U+0041"] }), {});
    expect(/^[\x00-\x7e]*$/.test(out)).toBe(true);
    expect(out).toContain("28.4 m\\U+00B2 Caf\\U+00E9");
    expect(out).toContain("$DWGCODEPAGE");
    const back = texts(importDxf(decodeDxf(new TextEncoder().encode(out))).doc)[0];
    expect(back.text).toBe(s);
    expect(back.tags).toEqual(["entrée", "a\\U+0041"]);
  });
  test("long accented names stay under the 255-character limit and come back whole", () => {
    const doc = withText({});
    const name = "é\\".repeat(150);
    doc.layers = [{ ...doc.layers[0], name }];
    const out = exportDxf(doc, {});
    const lines = out.split("\r\n");
    for (let i = 0; i + 1 < lines.length; i += 2) if (lines[i] === "1000") expect(lines[i + 1].length).toBeLessThanOrEqual(255);
    expect(importDxf(out).doc.layers.some((l) => l.name === name)).toBe(true);
  });
  test("files we wrote as UTF-8 before still open", () => {
    const old = dxf([...text("28 m²"), 1001, "TEMARICAD", 1000, "tags=entrée"]);
    const back = texts(importDxf(decodeDxf(new TextEncoder().encode(old))).doc)[0];
    expect([back.text, back.tags]).toEqual(["28 m²", ["entrée"]]);
  });
});
