// Saving the drawing onto a copy of the PDF behind it.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zlibSync } from "fflate";
import { run as cli } from "../src/cli/run";
import { PdfFile } from "../src/io/pdfRead";
import { balance, openPage } from "../src/io/pdfStamp";
import { pdfBytes } from "../src/io/pdfWriter";
import { readUnderlay } from "../src/kernel/underlay";

const dir = mkdtempSync(join(tmpdir(), "tcad-onto-"));
afterAll(() => rmSync(dir, { recursive: true }));

const packed = (s: string) => String.fromCharCode(...zlibSync(pdfBytes(s)));
const stream = (body: string, dict = "") => `<<${dict}/Length ${body.length}>>stream\n${body}\nendstream`;
interface Made {
  body?: string;
  page?: string;
  trailer?: string;
  /** Objects 1 to 3 in an object stream, and an index that is a stream with PNG rows, as newer programs write. */
  modern?: boolean;
}
/** A page of 400 x 300 points with a square from 100,100 to 200,150. */
function pdf(name: string, { body = "100 100 100 50 re S", page = "", trailer = "", modern = false }: Made = {}): string {
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 400 300]/Resources<</Font<</F 5 0 R>>>>>>`, `<</Type/Page/Parent 2 0 R${page}/Contents 4 0 R>>`, modern ? stream(packed(body), "/Filter/FlateDecode") : stream(body), "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.7\n";
  const at: number[] = [];
  const put = (num: number, o: string) => {
    at[num] = out.length;
    out += `${num} 0 obj\n${o}\nendobj\n`;
  };
  if (modern) {
    let p = 0;
    const heads = [0, 1, 2].map((i) => `${i + 1} ${[p, (p += objects[i].length + 1)][0]}`).join(" ");
    put(4, objects[3]);
    put(5, objects[4]);
    put(6, stream(packed(`${heads} ${objects.slice(0, 3).join(" ")}`), `/Type/ObjStm/N 3/First ${heads.length + 1}/Filter/FlateDecode`));
    const xref = out.length;
    const rows = [[0, 0, 0], [2, 6, 0], [2, 6, 1], [2, 6, 2], [1, at[4], 0], [1, at[5], 0], [1, at[6], 0], [1, xref, 0]].map(([k, a, b]) => [k, a >> 8, a & 255, b]);
    // Each row as what it adds to the one above it.
    const raw = rows.map((r, i) => String.fromCharCode(2, ...r.map((v, c) => (v - (rows[i - 1]?.[c] ?? 0)) & 255))).join("");
    out += `7 0 obj\n${stream(packed(raw), `/Type/XRef/Size 8/Root 1 0 R/W[1 2 1]/Filter/FlateDecode/DecodeParms<</Predictor 12/Columns 4>>${trailer}`)}\nendobj\nstartxref\n${xref}\n%%EOF`;
  } else {
    objects.forEach((o, i) => put(i + 1, o));
    const xref = out.length;
    out += `xref\n0 6\n0000000000 65535 f \n${at.slice(1).map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Root 1 0 R/Size 6${trailer}>>\nstartxref\n${xref}\n%%EOF`;
  }
  const file = join(dir, name);
  writeFileSync(file, out, "latin1");
  return file;
}
const tcad = (...args: string[]) => {
  const r = cli(args);
  return { code: r.code, ...JSON.parse(r.stdout) };
};
/** A drawing over that PDF at 1:10 with a circle around the square's lower left corner. */
function drawing(file: string, name = "d.tcad") {
  const d = join(dir, name);
  rmSync(d, { force: true });
  tcad("new", d, "--units", "mm");
  const u = tcad("underlay.set", d, "--image", file, "--printed", "10", "--at", "0,0");
  expect(u.ok).toBe(true);
  const point = 254 / 72;
  tcad("draw.circle", d, "--center", JSON.stringify([100 * point, u.data.height - 200 * point]), "--r", String(10 * point));
  return d;
}
/** What pdf.js finds on the first page: the box of each path on the page, in whole points. */
async function boxes(file: string): Promise<number[][]> {
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise;
  const page = await doc.getPage(1);
  const { fnArray, argsArray } = await page.getOperatorList();
  let m = [1, 0, 0, 1, 0, 0];
  const saved: number[][] = [];
  const by = (t: ArrayLike<number>) => void (m = [t[0] * m[0] + t[1] * m[2], t[0] * m[1] + t[1] * m[3], t[2] * m[0] + t[3] * m[2], t[2] * m[1] + t[3] * m[3], t[4] * m[0] + t[5] * m[2] + m[4], t[4] * m[1] + t[5] * m[3] + m[5]]);
  const out: number[][] = [];
  fnArray.forEach((fn, i) => {
    const a = argsArray[i];
    if (fn === OPS.save) saved.push(m);
    else if (fn === OPS.restore) m = saved.pop() ?? m;
    else if (fn === OPS.transform) by(a);
    else if (fn === OPS.paintFormXObjectBegin) {
      saved.push(m);
      if (a[0]) by(a[0]);
    } else if (fn === OPS.paintFormXObjectEnd) m = saved.pop()!;
    else if (fn === OPS.constructPath && a[2]) {
      const [x0, y0, x1, y1] = a[2] as number[];
      const p = [[x0, y0], [x1, y1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
      out.push([Math.min(p[0][0], p[1][0]), Math.min(p[0][1], p[1][1]), Math.max(p[0][0], p[1][0]), Math.max(p[0][1], p[1][1])].map(Math.round));
    }
  });
  await doc.loadingTask.destroy();
  return out;
}
const SQUARE = [100, 100, 200, 150];
const CIRCLE = [90, 90, 110, 110];

for (const modern of [false, true])
  test(`the drawing lands on its place, and the rest of the file stays (${modern ? "object streams" : "plain"})`, async () => {
    const file = pdf(`${modern}.pdf`, { modern, trailer: "/ID[<01><02>]" });
    const before = readFileSync(file);
    const out = join(dir, "copy.pdf");
    const r = tcad("underlay.export", drawing(file), "--out", out);
    expect(r.data).toMatchObject({ page: 1, drawn: 1, outside: 0, file: out });
    expect(await boxes(out)).toEqual([SQUARE, CIRCLE]);
    const made = readFileSync(out);
    expect(made.subarray(0, before.length).equals(before)).toBe(true);
    expect(readFileSync(file).equals(before)).toBe(true);
    const now = new PdfFile(made);
    expect(now.packed).toBe(modern);
    expect((now.trailer.get("/ID") as string[])[0]).toBe("<01>");
    // A second time on top of the first: both drawings are there, under names of their own.
    const twice = join(dir, "twice.pdf");
    expect(tcad("underlay.export", drawing(out), "--out", twice).ok).toBe(true);
    expect(await boxes(twice)).toEqual([SQUARE, CIRCLE, CIRCLE]);
  });

test("pages that are turned, cropped, or in large units", async () => {
  for (const page of ["/Rotate 90", "/Rotate 180", "/Rotate -90", "/CropBox[20 30 380 290]", "/UserUnit 2"]) {
    const file = pdf("turned.pdf", { page });
    const d = join(dir, "turned.tcad");
    rmSync(d, { force: true });
    tcad("new", d, "--units", "mm");
    tcad("underlay.set", d, "--image", file, "--printed", "10");
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise;
    const view = (await doc.getPage(1)).getViewport({ scale: 1 });
    const [x, y] = view.convertToViewportPoint(100, 100);
    const top = tcad("underlay.info", d).data.box.maxY;
    const k = 254 / 72;
    tcad("draw.circle", d, "--center", JSON.stringify([x * k, top - y * k]), "--r", String(10 * k * (page.includes("Unit") ? 2 : 1)));
    const out = join(dir, "turned-copy.pdf");
    expect(tcad("underlay.export", d, "--out", out).ok).toBe(true);
    expect([page, await boxes(out)]).toEqual([page, [SQUARE, CIRCLE]]);
  }
});

test("a page that leaves its own settings behind doesn't move the drawing", async () => {
  const text = (s: string) => balance(pdfBytes(s));
  expect(text("q (Q \\) Q) Tj <</A[(Q)]>> BI /W 1 ID \x01Q EI\x02 EI Q")).toEqual({ open: 0, extra: [] });
  expect(text("q q Q % Q\n q")).toEqual({ open: 2, extra: [] });
  expect(text("Q q Q Q")).toEqual({ open: 0, extra: [0, 6] });
  for (const body of ["100 100 100 50 re S 3 0 0 3 7 7 cm", "q 100 100 100 50 re S q 2 0 0 2 0 0 cm", "2 0 0 2 0 0 cm Q 50 50 50 25 re S"]) {
    const out = join(dir, "state.pdf");
    expect(tcad("underlay.export", drawing(pdf("state-in.pdf", { body })), "--out", out).ok).toBe(true);
    expect([body, await boxes(out)]).toEqual([body, [SQUARE, CIRCLE]]);
  }
});

test("a PDF that was moved, changed, or is another one", () => {
  mkdirSync(join(dir, "sub"));
  const file = pdf("job.pdf");
  const d = drawing(file, "sub/job.tcad");
  // Beside the drawing is fine, too.
  renameSync(file, join(dir, "sub", "job.pdf"));
  expect(tcad("underlay.export", d).data.drawn).toBe(1);
  renameSync(join(dir, "sub", "job.pdf"), join(dir, "elsewhere.pdf"));
  expect(tcad("underlay.export", d)).toMatchObject({ code: 2, error: { message: expect.stringContaining('"job.pdf", is not where it was') } });
  expect(tcad("underlay.export", d, "--pdf", join(dir, "elsewhere.pdf")).ok).toBe(true);
  const changed = pdf("job.pdf", { body: "0 0 10 10 re f" });
  expect(tcad("underlay.export", d).error.message).toContain("not the same file");
  expect(tcad("underlay.export", d, "--changed").ok).toBe(true);
  const other = pdf("other.pdf", { page: "/MediaBox[0 0 500 300]" });
  expect(tcad("underlay.export", d, "--pdf", other, "--changed").error.message).toContain("another size");
  expect(existsSync(changed)).toBe(true);
});

test("the original is never written over", () => {
  const file = pdf("keep.pdf");
  const before = readFileSync(file);
  const d = drawing(file);
  expect(tcad("underlay.export", d, "--out", file)).toMatchObject({ ok: false, error: { message: expect.stringContaining("original PDF") } });
  expect(readFileSync(file).equals(before)).toBe(true);
  const copy = join(dir, "keep copy.pdf");
  expect(tcad("underlay.export", d, "--out", copy).ok).toBe(true);
  // An earlier copy may be replaced.
  expect(tcad("underlay.export", d, "--out", copy).ok).toBe(true);
});

test("what can't be done is said in words", () => {
  const d = join(dir, "none.tcad");
  tcad("new", d);
  expect(tcad("underlay.export", d).error.message).toContain("no PDF behind");
  const file = pdf("locked.pdf");
  const locked = pdf("locked2.pdf", { trailer: "/Encrypt 9 0 R" });
  const over = drawing(file, "locked.tcad");
  expect(tcad("underlay.export", over, "--pdf", locked, "--changed").error.message).toContain("protected");
  const broken = join(dir, "broken.pdf");
  writeFileSync(broken, readFileSync(file, "latin1").replace(/startxref\n\d+/, "startxref\n12"), "latin1");
  expect(tcad("underlay.export", over, "--pdf", broken, "--changed").error.message).toContain("damaged");
  tcad("delete", over, "--ids", tcad("list", over).data.entities[0].id);
  expect(tcad("underlay.export", over).error.message).toContain("nothing visible");
  tcad("draw.line", over, "--from", "-900,-900", "--to", "-800,-900");
  expect(tcad("underlay.export", over).error.message).toContain("Nothing you drew lies on the page");
  const signed = new PdfFile(readFileSync(file));
  expect(signed.pages()).toHaveLength(1);
  expect(openPage(readFileSync(file), 1).signed).toBe(false);
});

test("older drawings, which don't remember the file, and damaged ones", () => {
  const file = pdf("old.pdf");
  const d = drawing(file, "old.tcad");
  const saved = JSON.parse(readFileSync(d, "utf8"));
  const holder = saved.document ?? saved.doc ?? saved;
  expect(holder.underlay.pdf).toMatchObject({ name: "old.pdf", path: file, page: 1 });
  expect(readUnderlay({ ...holder.underlay, pdf: { name: 5 } })!.pdf).toBeUndefined();
  delete holder.underlay.pdf;
  writeFileSync(d, JSON.stringify(saved));
  expect(tcad("underlay.export", d).error.message).toContain("Give pdf");
  expect(tcad("underlay.export", d, "--pdf", file, "--page", "1").data.drawn).toBe(1);
});
