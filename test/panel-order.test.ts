// Gridlines and floors on panel layouts, the sheets to order, and the list for Excel.
import { expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { exportDxf, importDxf } from "../src/io/dxfCodec";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { writeXlsx } from "../src/io/xlsx";
import { panelWorkbook, whereabouts } from "../src/kernel/panelList";
import { CUTTER, sheetOrder } from "../src/kernel/panelOrder";
import { type PanelLayout, edgeExtra, layoutPanels, panelNotes, readPanels } from "../src/kernel/panels";
import { entityBBox } from "../src/kernel/prims";
import type { CadDocument, Entity, PolylineEntity, TextEntity } from "../src/kernel/types";
import { newDocument } from "../src/state/useDocumentStore";

const IN = 25.4;
const FT = 304.8;
const open = () => {
  const s = new Session(newDocument());
  const run = (command: string, args: object = {}) => {
    const r = execute(s, command, args as Record<string, unknown>);
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };
  return { s, run };
};
const wall = (o: object): PanelLayout => readPanels({ width: 6000, height: 2400, panelWidth: 1200, panelHeight: 2400, joint: 0, system: "composite", sheet: [1500, 5000], trim: 0, ...o });
const order = (o: object) => {
  const p = wall(o);
  return sheetOrder(p, layoutPanels(p, "mm"))!;
};

test("sheets by hand: two tall panels on a sheet, one when they are longer than half", () => {
  // 1200 wide leaves 300 beside it; 2 x 2400 + the cutter fits in 5000.
  expect(order({}).sheets.map((s) => s.length)).toEqual([2, 2, 1]);
  expect(order({ height: 2600, panelHeight: 2600 }).sheets).toHaveLength(5);
  // The finish decides how a piece lies: 2400 across doesn't fit 1500.
  expect(order({ direction: "across" })).toMatchObject({ sheets: [], tooLarge: ["1", "1", "1", "1", "1"] });
  const none = wall({ sheet: undefined });
  expect(sheetOrder(none, layoutPanels(none, "mm"))).toBeNull();
  // Used: 5 panels of 1.2 x 2.4 m from 3 sheets of 1.5 x 5 m.
  expect(order({}).used).toBeCloseTo((5 * 1.2 * 2.4) / (3 * 1.5 * 5), 9);
});

test("every panel is on one sheet, inside it, clear of the others by the cutter, with its finish along the sheet", () => {
  let seed = 7;
  const r = (a: number, b: number) => a + (b - a) * (((seed = (seed * 16807) % 2147483647) - 1) / 2147483646);
  for (let n = 0; n < 60; n++) {
    const p = readPanels({
      width: r(3000, 20000), height: r(2000, 9000), panelWidth: r(500, 1500), panelHeight: r(500, 3500), joint: 16, system: "composite", returns: [25], fold: 2, numbers: "each", across: "even", up: "even",
      sheet: [1575, 4978], trim: 6, ...(n % 3 ? { direction: n % 3 === 1 ? "up" : "across" } : {}), openings: n % 2 ? [{ x: 700, y: 500, width: 900, height: 800 }] : [], around: n % 4 === 1 ? "joints" : "notch",
    });
    const pic = layoutPanels(p, "mm");
    const o = sheetOrder(p, pic)!;
    const placed = o.sheets.flat();
    expect([...placed.map((q) => q.mark), ...o.tooLarge].sort()).toEqual(pic.panels.map((q) => q.mark).sort());
    const e = 2 * edgeExtra(p);
    for (const q of placed) {
      const of = pic.panels.find((x) => x.mark === q.mark)!;
      const upright = Math.abs(q.width - of.width - e) < 1e-6 && Math.abs(q.length - of.height - e) < 1e-6;
      const turned = Math.abs(q.width - of.height - e) < 1e-6 && Math.abs(q.length - of.width - e) < 1e-6;
      expect(p.direction === "up" ? upright : p.direction === "across" ? turned : upright || turned).toBe(true);
    }
    for (const s of o.sheets) {
      expect(s.length).toBeGreaterThan(0);
      s.forEach((a, i) => {
        expect(a.across >= 0 && a.along >= 0 && a.across + a.width <= 1575 - 12 + 1e-6 && a.along + a.length <= 4978 - 12 + 1e-6).toBe(true);
        for (const b of s.slice(i + 1)) expect(a.across + a.width + CUTTER <= b.across + 1e-6 || b.across + b.width + CUTTER <= a.across + 1e-6 || a.along + a.length + CUTTER <= b.along + 1e-6 || b.along + b.length + CUTTER <= a.along + 1e-6).toBe(true);
      });
    }
    // Never fewer than the area needs.
    expect(o.sheets.length).toBeGreaterThanOrEqual(Math.ceil(placed.reduce((s, q) => s + q.width * q.length, 0) / (1563 * 4966) - 1e-9));
  }
});

test("gridlines and floors are read in order and checked", () => {
  const p = wall({ grids: [{ name: "B", x: 5000 }, { name: "A", x: -300 }], levels: [{ name: "Level 2", y: 2000 }, { name: "Level 1", y: 0 }], elevation: 30000 });
  expect(p.grids).toEqual([{ name: "A", x: -300 }, { name: "B", x: 5000 }]);
  expect(p.levels!.map((l) => l.name)).toEqual(["Level 1", "Level 2"]);
  expect(() => wall({ grids: [{ name: "1", x: 0 }, { name: "1", x: 900 }] })).toThrow(/1 twice/);
  expect(() => wall({ grids: [{ name: "1", x: 0 }, { name: "2", x: 0.1 }] })).toThrow(/same place/);
  expect(() => wall({ grids: [{ name: "1", x: 99999 }] })).toThrow(/too far from the wall/);
  expect(() => wall({ grids: [{ name: "", x: 1 }] })).toThrow(/name/);
  expect(() => wall({ levels: [{ name: "L1", x: 1 }] })).toThrow(/\{name, y\}/);
  expect(wall({ grids: [] }).grids).toBeUndefined();
  const at = (x: number, y: number) => whereabouts(p, { x, y, width: 0, height: 0 });
  expect(at(100, 100)).toEqual({ grid: "A to B", level: "Level 1" });
  expect(at(5500, 2100)).toEqual({ grid: "right of B", level: "Level 2" });
  expect(whereabouts({ ...p, grids: [{ name: "1", x: 900 }] }, { x: 0, y: -50, width: 10, height: 10 })).toEqual({ grid: "left of 1", level: "below Level 1" });
});

test("drawn: circles, floors with their heights, and dimensions between the gridlines; nothing on top of words", () => {
  const { s, run } = open();
  const r = run("draw.panels", { group: "p", width: "40'", height: "28'", panelWidth: "4'", panelHeight: "7'", openings: [{ x: "5'", y: "3'", width: "6'", height: "5'", name: "W1" }], grids: [{ name: "1", x: "2'" }, { name: "2", x: "14'" }, { name: "3", x: "38'" }], levels: [{ name: "Level 1", y: 0 }, { name: "Level 2", y: "14'" }], elevation: "100'" });
  expect(r.order.sheets).toBeGreaterThan(5);
  const mine = s.doc.entities.filter((e) => e.groups?.at(-1) === "p");
  const say = (t: string) => mine.find((e): e is TextEntity => e.kind === "text" && e.text === t);
  expect(say("LEVEL 2   EL. 114'-0\"")).toBeTruthy();
  expect(mine.filter((e) => e.kind === "circle")).toHaveLength(3);
  const [ox] = r.at;
  const lengths = mine.flatMap((e) => (e.kind === "dimension" && Math.abs(e.points[0].y - e.points[1].y) < 1e-6 && e.linePoint.y > r.at[1] + 28 * FT + 15 * 48 ? [[(e.points[0].x - ox) / FT, (e.points[1].x - ox) / FT].map((v) => +v.toFixed(6))] : []));
  expect(lengths).toEqual([[0, 2], [2, 14], [14, 38], [38, 40]]);
  // Lines leave the numbers free.
  const words = mine.filter((e): e is TextEntity => e.kind === "text" && /^\d+$|^W1$/.test(e.text)).map((e) => entityBBox(e as Entity, s.index.ctx)!);
  for (const e of mine) {
    if (e.kind !== "line" || e.style?.dash !== "center") continue;
    const [x0, x1, y0, y1] = [Math.min(e.a.x, e.b.x), Math.max(e.a.x, e.b.x), Math.min(e.a.y, e.b.y), Math.max(e.a.y, e.b.y)];
    for (const w of words) expect(x0 < w.maxX && x1 > w.minX && y0 < w.maxY && y1 > w.minY).toBe(false);
  }
  expect(run("check").problems.filter((q: any) => ["far-away", "text-overlap", "duplicate"].includes(q.type))).toEqual([]);
  // Changed, taken off, saved and through DXF.
  const spec = (doc: CadDocument) => doc.entities.find((e): e is PolylineEntity => e.kind === "polyline" && !!e.panels)!.panels!;
  expect(spec((parseDocument(serializeDocument(s.doc)) as { doc: CadDocument }).doc).grids).toEqual(spec(s.doc).grids);
  expect(spec(importDxf(exportDxf(s.doc, s.index.ctx!)).doc).levels).toEqual(spec(s.doc).levels);
  run("panels.edit", { id: "p", grids: null, levels: null });
  expect(s.doc.entities.some((e) => e.groups?.at(-1) === "p" && e.kind === "circle")).toBe(false);
});

test("the notes say how many sheets, and ask for spares", () => {
  const p = wall({ numbers: "each" });
  expect(panelNotes(p, "mm", layoutPanels(p, "mm")).join("\n")).toContain("ORDER 3 SHEETS OF 1500 MM x 5000 MM, 64% USED, PLUS SPARES.");
  const big = wall({ numbers: "each", height: 5200, panelHeight: 5200 });
  expect(panelNotes(big, "mm", layoutPanels(big, "mm")).join("\n")).not.toContain("ORDER ");
});

test("the workbook has a row for every panel, true numbers, and sums that Excel works out again", () => {
  const p = readPanels({ width: 20 * FT, height: 8 * FT, panelWidth: 4 * FT, panelHeight: 8 * FT, joint: 0.625 * IN, system: "composite", returns: [IN], fold: 0.08 * IN, weight: 7.57, sheet: [62 * IN, 196 * IN], numbers: "each", openings: [{ x: 60 * IN, y: 24 * IN, width: 48 * IN, height: 48 * IN }], grids: [{ name: "1", x: 0 }, { name: "2", x: 20 * FT }], levels: [{ name: "Level 1", y: 0 }], finish: "M1 <Jade> & more" });
  const pic = layoutPanels(p, "architectural");
  const book = panelWorkbook(p, pic, "architectural");
  expect(book.map((b) => b.name)).toEqual(["Panels", "Sheets to order", "Cutting list"]);
  const [head, first] = book[0].rows;
  const at = (n: string) => first[head.indexOf(n)];
  expect(at("Width (in)")).toBe(48);
  expect(at("Flat width (in)")).toBeCloseTo(49.84, 4);
  expect(at("Gridlines")).toBe("1 to 2");
  expect(book[0].rows).toHaveLength(pic.panels.length + 2);
  expect(book[2].rows).toHaveLength(pic.panels.length + 1);
  const files = unzipSync(writeXlsx(book));
  const xml = strFromU8(files["xl/worksheets/sheet1.xml"]);
  expect(xml).toContain("<f>SUM(");
  expect(xml).toContain("M1 &lt;Jade&gt; &amp; more");
  expect(Object.keys(files)).toContain("xl/worksheets/sheet3.xml");
  // Names Excel wouldn't take, and words that look like sums, stay words.
  const odd = unzipSync(writeXlsx([{ name: "a/b:c", rows: [["=1+1"]] }, { name: "A b c", rows: [["\u0001x"]] }]));
  expect(strFromU8(odd["xl/workbook.xml"])).toMatch(/name="a b c".*name="A b c 2"/);
  expect(strFromU8(odd["xl/worksheets/sheet1.xml"])).not.toContain("<f>");
  expect(strFromU8(odd["xl/worksheets/sheet2.xml"])).not.toContain("\u0001");
});

test("panels.export gives the file", () => {
  const { run } = open();
  run("draw.panels", { group: "p", width: 5000, height: 2400, panelWidth: 1200, panelHeight: 2400 });
  const r = run("panels.export", { id: "p" });
  expect(r).toMatchObject({ format: "xlsx", sheets: ["Panels", "Sheets to order", "Cutting list"] });
  expect(atob(r.base64).slice(0, 2)).toBe("PK");
});
