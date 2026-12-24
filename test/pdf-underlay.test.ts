// A page of a PDF behind the drawing: its true size, the scale written on it, and the command line.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import { run as cli } from "../src/cli/run";
import { readPdfPage } from "../src/cli/pdfPage";
import { pagePixels, pdfProblem, scalesIn } from "../src/io/pdfPage";
import { parseDocument, serializeDocument } from "../src/io/nativeJson";
import { newDocument } from "../src/state/useDocumentStore";

const dir = mkdtempSync(join(tmpdir(), "tcad-pdf-"));
afterAll(() => rmSync(dir, { recursive: true }));

/** A PDF whose pages each show one line of text and a black square of 72 points in the lower left corner. */
function pdf(name: string, pages: { text: string; w?: number; h?: number; extra?: string }[]): string {
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}]>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  for (const [i, p] of pages.entries()) {
    const body = `0 0 72 72 re f BT /F 12 Tf 100 300 Td (${p.text}) Tj ET`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${p.w ?? 612} ${p.h ?? 792}]${p.extra ?? ""}/Contents ${5 + i * 2} 0 R/Resources<</Font<</F 3 0 R>>>>>>`, `<</Length ${body.length}>>stream\n${body}\nendstream`);
  }
  let out = "%PDF-1.7\n";
  const at = objects.map((o, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Root 1 0 R/Size ${objects.length + 1}>>\nstartxref\n${xref}\n%%EOF`;
  const file = join(dir, name);
  writeFileSync(file, out, "latin1");
  return file;
}
const set = (...args: string[]) => {
  const file = join(dir, `${Math.random()}.tcad`);
  cli(["new", file]);
  const r = cli(["underlay.set", file, ...args]);
  return { code: r.code, ...JSON.parse(r.stdout) };
};

test("the scales written on a page", () => {
  expect(scalesIn(`FLOOR PLAN\nSCALE: 1/4" = 1'-0"`)).toEqual([48]);
  expect(scalesIn("1/8” = 1’–0”")).toEqual([96]);
  expect(scalesIn(`1 1/2" = 1'-0" and 1-1/2"=1'-0" and 3" = 1'`)).toEqual([4, 8]);
  expect(scalesIn(`SITE PLAN 1" = 20'`)).toEqual([240]);
  expect(scalesIn("Scale\n1:100")).toEqual([100]);
  expect(scalesIn(`RAMP 1:12, 5'-6" wide, 1/4" PER FOOT`)).toEqual([]);
  expect(scalesIn("DO NOT SCALE. 1:12 MAX SLOPE")).toEqual([]);
});

test("a page keeps its true size at any number of pixels", () => {
  for (const [w, h] of [[612, 792], [2592, 1728], [841.89, 595.28], [14400, 300]]) {
    const p = pagePixels(w, h);
    expect(Math.max(p.w, p.h)).toBeLessThanOrEqual(6000);
    expect(p.w * p.paper - (w * 25.4) / 72).toBeGreaterThan(-1e-3);
    expect(p.w * p.paper - (w * 25.4) / 72).toBeLessThan(p.paper);
  }
});

test("a PDF comes in at the scale written on it, or the one given", () => {
  const plan = pdf("plan.pdf", [{ text: `SCALE: 1/4" = 1'-0"` }]);
  const a = set("--image", plan);
  // 8.5 x 11 in of paper, 48 times as large.
  expect(a.data).toMatchObject({ width: 10363.2, height: 13411.2, printed: 48, pixels: [2550, 3300] });
  expect(set("--image", plan, "--printed", "96").data).toMatchObject({ width: 20726.4, printed: 96 });
  expect(set("--image", plan, "--width", "1000mm").data.width).toBeCloseTo(1000, 3);
});

test("pages: which one, turned ones, and none there", () => {
  const two = pdf("two.pdf", [{ text: "COVER" }, { text: "Scale 1:50", w: 842, h: 595, extra: "/Rotate 90" }]);
  expect(set("--image", two)).toMatchObject({ code: 2, error: { message: expect.stringContaining("has 2 pages") } });
  expect(set("--image", two, "--page", "3").error.message).toContain("only 2 pages");
  const b = set("--image", two, "--page", "2").data;
  expect(b.printed).toBe(50);
  expect(b.height).toBeGreaterThan(b.width);
  expect(readPdfPage(two, 1)).toMatchObject({ w: 2550, h: 3300, scales: [] });
});

test("damaged files and wrong arguments are refused with a reason", () => {
  const bad = join(dir, "bad.pdf");
  writeFileSync(bad, "%PDF-1.7 and then nothing");
  expect(set("--image", bad).error.message).toContain("could not be read");
  // Only a damaged file is called damaged.
  expect(pdfProblem(new Error("Invalid factory url"))).toBe("That PDF could not be opened: Invalid factory url");
  const s = new Session(newDocument());
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAADklEQVR4nGP4z8AARwwAIeYD/Y1eJu8AAAAASUVORK5CYII=";
  expect(execute(s, "underlay.set", { image: PNG, printed: 48 })).toMatchObject({ ok: false });
  expect(execute(s, "underlay.set", { image: PNG, page: 2 })).toMatchObject({ ok: false });
  expect(execute(s, "underlay.set", { image: PNG, paper: 2, printed: 10, at: [0, 0] })).toMatchObject({ ok: true, data: { width: 80 } });
  // Another page keeps the scale, and the drawing remembers that it is a page.
  expect(execute(s, "underlay.set", { image: PNG, paper: 4 })).toMatchObject({ ok: true, data: { width: 160, printed: 10 } });
  expect(parseDocument(serializeDocument(s.doc)).doc.underlay).toEqual(s.doc.underlay);
});
