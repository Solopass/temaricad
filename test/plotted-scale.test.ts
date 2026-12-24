// The scale in the title block is the one the drawing is plotted at, not the one it was drawn for.
import { beforeEach, describe, expect, test } from "bun:test";
import { execute } from "../src/api/commands";
import { PAPER_SIZES } from "../src/io/plot";
import { previewPdf } from "../src/state/fileCommands";
import { withScaleLines } from "../src/state/scaleLines";
import { storeSession } from "../src/state/storeSession";
import { plottedScale } from "../src/state/titleBlock";
import { newDocument, useDocumentStore } from "../src/state/useDocumentStore";

const doc = () => useDocumentStore.getState().doc;
const run = (name: string, args: Record<string, unknown> = {}) => {
  const r = execute(storeSession, name, args);
  if (!r.ok) throw new Error(r.error.message);
  return r.data as any;
};
const pdf = (args: Record<string, unknown> = {}) => atob(run("export.pdf", { compress: false, ...args }).base64);
const svg = (args: Record<string, unknown> = {}) => run("export.svg", { titleBlock: true, ...args }).content as string;
const QUARTER = `1/4" = 1'-0"`;

beforeEach(() => {
  useDocumentStore.getState().load(newDocument()); // active layer at 1:48
  run("draw.line", { from: [0, 0], to: [5000, 3000] });
});

describe("plotted scale", () => {
  test("a PDF fitted to the sheet does not claim the drawing's scale", () => {
    expect(pdf()).toContain("(Not to scale)");
    expect(pdf()).not.toContain(QUARTER);
    expect(pdf({ scale: 48 })).toContain(QUARTER);
  });

  test("a PDF at another scale says that one", () => {
    expect(pdf({ scale: 96 })).toContain(`1/8" = 1'-0"`);
    expect(pdf({ scale: 50 })).toContain("(1:50)");
  });

  test("SVG, and so PNG, does the same", () => {
    expect(svg()).toContain(">Not to scale<");
    expect(svg({ scale: 50 })).toContain(">1:50<");
    expect(svg({ scale: 48 })).toContain("1/4&quot; = 1'-0&quot;");
  });

  test("the app's Plot window does the same", () => {
    const paper = PAPER_SIZES.find((p) => p.id === "letter")!;
    const plot = (o: { fit?: boolean; scale: number }) => previewPdf({ paper, landscape: true, ...o }, null).pdf;
    expect(plot({ fit: true, scale: 48 })).toContain("(Not to scale)");
    expect(plot({ scale: 96 })).toContain(`1/8" = 1'-0"`);
    expect(plot({ scale: 48 })).toContain(QUARTER);
  });

  test("a typed scale holds only at the drawing's scale; other words always stay", () => {
    for (const typed of [QUARTER, "1:48", "1 : 48", "1/4 in = 1 ft", "1/48", "1 to 48", "Full size"]) {
      run("doc.titleBlock", { scale: typed });
      expect(plottedScale(doc())).toBe(typed);
      expect(plottedScale(doc(), { scale: 48 })).toBe(typed);
      expect(plottedScale(doc(), { scale: 23.4, fit: true })).toBe("Not to scale");
      expect(plottedScale(doc(), { scale: 50 })).toBe("1:50");
    }
    for (const typed of ["As noted", "NTS", "See sheet 3"]) {
      run("doc.titleBlock", { scale: typed });
      expect(plottedScale(doc(), { scale: 23.4, fit: true })).toBe(typed);
    }
  });

  test("a fit that lands on a real scale names it", () => {
    expect(plottedScale(doc(), { scale: 48, fit: true })).toBe(QUARTER);
    expect(plottedScale(doc(), { scale: 96.00001, fit: true })).toBe(`1/8" = 1'-0"`);
    expect(plottedScale(doc(), { scale: 47.5, fit: true })).toBe("Not to scale");
  });
});

describe("the scale line under a drawing", () => {
  const WALL = { group: "p", width: "20'", height: "10'", panelWidth: "4'", panelHeight: "5'", name: "South" };
  const lines = (text: string) => [...text.matchAll(/(?:NOT TO SCALE|SCALE: [^)<\n]*)/g)].map((m) => m[0].replace(/&quot;/g, '"').trim());

  test("follows the plot, as the title block does", () => {
    useDocumentStore.getState().load(newDocument());
    run("doc.sheet", { paper: "archD", landscape: true });
    run("draw.panels", WALL);
    const kept = doc().entities;
    expect(lines(pdf({ scale: 48 }))).toEqual([`SCALE: ${QUARTER}`]);
    expect(lines(pdf({ scale: 96 }))).toEqual([`SCALE: 1/8" = 1'-0"`]);
    expect(lines(pdf({ paper: "letter" }))).toEqual(["NOT TO SCALE"]);
    expect(lines(svg({ scale: 50 }))).toEqual(["SCALE: 1:50"]);
    const paper = PAPER_SIZES.find((p) => p.id === "letter")!;
    expect(lines(previewPdf({ paper, landscape: true, fit: true, scale: 48 }, null).pdf)).toEqual(["NOT TO SCALE"]);
    run("layout.add", { name: "Half", scale: 96 });
    expect(lines(svg({ layout: "Half" }))).toEqual([`SCALE: 1/8" = 1'-0"`]);
    expect(doc().entities).toBe(kept);
  });

  test("enlarged details keep their proportion to it", () => {
    useDocumentStore.getState().load(newDocument());
    run("doc.sheet", { paper: "archE", landscape: true });
    run("draw.panels", WALL);
    run("draw.details", { layout: "p", scale: 4 });
    const said = (at: { scale: number; fit?: boolean }) => new Set(withScaleLines(doc(), at).entities.flatMap((e) => (e.kind === "text" ? lines(e.text) : [])));
    expect(said({ scale: 48 })).toEqual(new Set([`SCALE: ${QUARTER}`, `SCALE: 3" = 1'-0"`]));
    expect(said({ scale: 96 })).toEqual(new Set([`SCALE: 1/8" = 1'-0"`, `SCALE: 1 1/2" = 1'-0"`]));
    expect(said({ scale: 37, fit: true })).toEqual(new Set(["NOT TO SCALE"]));
  });

  test("typed lines count when they name the drawing's scale; slopes and other scales stay", () => {
    for (const text of [QUARTER, `Scale: ${QUARTER}`, "SCALE 1:48", "1:48", "ROOF 1:12", `SCALE: 3" = 1'-0"`, `SCALE: 1 1/2" = 1'-0"`]) run("draw.text", { at: [0, 0], text });
    const said = (at: { scale: number; fit?: boolean }) => withScaleLines(doc(), at).entities.flatMap((e) => (e.kind === "text" ? [e.text] : []));
    const rest = ["1:48", "ROOF 1:12", `SCALE: 3" = 1'-0"`, `SCALE: 1 1/2" = 1'-0"`];
    expect(said({ scale: 96 })).toEqual([`1/8" = 1'-0"`, `Scale: 1/8" = 1'-0"`, `SCALE 1/8" = 1'-0"`, ...rest]);
    expect(said({ scale: 37, fit: true })).toEqual(["NOT TO SCALE", "NOT TO SCALE", "NOT TO SCALE", ...rest]);
    expect(withScaleLines(doc(), { scale: 48 })).toBe(doc());
  });
});
