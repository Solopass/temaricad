import { describe, expect, test } from "bun:test";
import "../src/api/commands";
import { execute } from "../src/api/registry";
import { Session } from "../src/api/session";
import type { Entity } from "../src/kernel/types";
import { Sheet, openPdfHere, pdfOf } from "./sheets";

/** A sheet at 1/4" = 1'-0": a wall with a written size, a box, a round column and a note upright. */
function invented() {
  const s = new Sheet(48);
  s.rect(0, 0, 240, 96).line([0, 120], [120, 120]).dim(0, 240, -24, `20'-0"`).dim(0, 120, 132, `10'-0"`).dim(0, 96, -24, `8'-0"`, true);
  s.dot([300, 48], 18, "0 0 0", true).text([60, 48], "LOBBY", 9, true);
  return s;
}

async function read(data: Uint8Array) {
  const pdf = await openPdfHere(data);
  const got = await pdf.sheet(1);
  pdf.close();
  return got;
}
const of = <K extends Entity["kind"]>(es: Entity[], kind: K) => es.filter((e): e is Extract<Entity, { kind: K }> => e.kind === kind);

describe("pdf.import", () => {
  test("true size, shapes, text, layers, replace and undo", async () => {
    const { sheet, scales } = await read(pdfOf(invented()));
    const s = new Session();
    const r = execute(s, "pdf.import", { sheet, scales });
    if (!r.ok) throw new Error(r.error.message);
    const d = r.data as { scale: number; layers: { name: string }[] };
    expect(d.scale).toBeCloseTo(48, 1);
    const all = s.doc.entities;
    const wall = of(all, "rect").find((e) => Math.abs(e.width - 240 * 25.4) < 3)!;
    expect(wall.height).toBeCloseTo(96 * 25.4, -1);
    const [circle] = of(all, "circle");
    expect(circle.r).toBeCloseTo(18 * (25.4 / 72) * 48, 0);
    const note = of(all, "text").find((t) => t.text === "LOBBY")!;
    expect(note.rotation).toBeCloseTo(Math.PI / 2, 3);
    expect(note.height).toBeCloseTo(9 * (25.4 / 72), 2);
    expect(d.layers.map((l) => l.name)).toContain("Dimensions");
    expect(d.layers.map((l) => l.name)).toContain("Text");
    const count = all.length;
    expect(execute(s, "pdf.import", { sheet, scales }).ok).toBe(false);
    expect(execute(s, "pdf.import", { sheet, scales, replace: true }).ok).toBe(true);
    expect(s.doc.entities.length).toBe(count);
    s.undo();
    s.undo();
    expect(s.doc.entities.length).toBe(0);
  });

  test("only some layers", async () => {
    const { sheet, scales } = await read(pdfOf(invented()));
    const s = new Session();
    expect(execute(s, "pdf.import", { sheet, scales, only: ["Text"] }).ok).toBe(true);
    expect(s.doc.entities.every((e) => e.kind === "text")).toBe(true);
    expect(execute(s, "pdf.import", { sheet, scales, only: ["Nope"] }).ok).toBe(false);
  });

  test("curves of one circle become an arc", async () => {
    // A quarter circle, 144 points wide.
    const { sheet } = await read(pdfOf("0 G 1 w 500 300 m 500 379.5 435.5 444 356 444 c S"));
    const s = new Session();
    expect(execute(s, "pdf.import", { sheet, printed: 1 }).ok).toBe(true);
    const [arc] = of(s.doc.entities, "arc");
    expect(arc.r).toBeCloseTo(144 * (25.4 / 72), 0);
    expect(((arc.end - arc.start + 2 * Math.PI) % (2 * Math.PI))).toBeCloseTo(Math.PI / 2, 2);
  });

  test("asks for a scale it can't tell, and says that a scan is a picture", async () => {
    const bare = await read(pdfOf(new Sheet().rect(0, 0, 100, 50)));
    const s = new Session();
    const r = execute(s, "pdf.import", { sheet: bare.sheet, scales: [] });
    expect(!r.ok && r.error.message).toMatch(/scale/);
    const scan = await read(pdfOf("q 1728 0 0 1296 0 0 cm /Im Do Q"));
    const q = execute(s, "pdf.import", { sheet: scan.sheet, printed: 48 });
    expect(!q.ok && q.error.message).toMatch(/scan/);
    expect(s.doc.entities.length).toBe(0);
  });

  test("keeps the PDF's own layers", async () => {
    // The same page with one line and one word in a layer named A-WALL.
    const body = "/OC /L1 BDC 0 G 1 w 100 100 m 400 100 l S BT /F 10 Tf 1 0 0 1 100 120 Tm (WALL) Tj ET EMC 0 G 100 200 m 400 200 l S";
    const objects = [
      "<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[5 0 R]/D<</Order[5 0 R]>>>>>>",
      "<</Type/Pages/Count 1/Kids[3 0 R]>>",
      "<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 400]/Resources<</Font<</F 4 0 R>>/Properties<</L1 5 0 R>>>>/Contents 6 0 R>>",
      "<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>",
      "<</Type/OCG/Name(A-WALL)>>",
      `<</Length ${body.length}>>stream\n${body}\nendstream`,
    ];
    let out = "%PDF-1.7\n";
    const at = objects.map((o, i) => {
      const here = out.length;
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
      return here;
    });
    out += `xref\n0 7\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Root 1 0 R/Size 7>>\nstartxref\n${out.length}\n%%EOF`;
    const { sheet } = await read(Uint8Array.from(out, (c) => c.charCodeAt(0)));
    const s = new Session();
    expect(execute(s, "pdf.import", { sheet, printed: 48 }).ok).toBe(true);
    const layer = s.doc.layers.find((l) => l.name === "A-WALL")!;
    const on = s.doc.entities.filter((e) => e.layerId === layer.id).map((e) => e.kind).sort();
    expect(on).toEqual(["line", "text"]);
    expect(s.doc.entities.length).toBe(3);
  });
});
