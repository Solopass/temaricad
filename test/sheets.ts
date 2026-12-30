// Invented panel sheets as real PDFs, drawn the way drawing programs do it, and a way to open PDFs without a window.
import { createCanvas } from "@napi-rs/canvas";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { type PageCanvas, pageAsPicture, pageAsPixels, pdfProblem, scalesOn } from "../src/io/pdfPage";
import { readSheet } from "../src/io/pdfSheet";
import type { OpenPdf } from "../src/state/pdfFile";

const fonts = `${join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts")}/`;

/** What the app window does with a worker. */
export async function openPdfHere(data: Uint8Array): Promise<OpenPdf> {
  const task = pdfjs.getDocument({ data, standardFontDataUrl: fonts, verbosity: 0 });
  const pdf = await task.promise.catch((e) => { throw new Error(pdfProblem(e)); });
  // Other test files leave a window behind that draws no frames; pdf.js would wait for one.
  const frames = () => {
    const left = (globalThis as unknown as { window?: Record<string, unknown> }).window;
    if (left && !left.requestAnimationFrame) left.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
  };
  return {
    pages: pdf.numPages,
    pixels: (n, k) => {
      frames();
      return pageAsPixels(pdf, n, k, (w, h) => createCanvas(w, h) as unknown as PageCanvas);
    },
    read: (n) => {
      frames();
      return pageAsPicture(pdf, n, pdfjs.OPS, (w, h) => createCanvas(w, h) as unknown as PageCanvas);
    },
    sheet: async (n, most) => ({ sheet: await readSheet(pdf, n, pdfjs.OPS, most), scales: await scalesOn(await pdf.getPage(n)) }),
    close: () => void task.destroy(),
  };
}

type P = [number, number];
/** One page of 24" x 18". Places and sizes are inches of the building, from 2" right and up of the page's corner. */
export class Sheet {
  ops: string[] = [];
  readonly w = 1728;
  readonly h = 1296;
  /** `scale`: building per paper. `ends`: what ends a dimension line. */
  constructor(readonly scale = 48, readonly ends: "arrows" | "slashes" = "arrows") {}
  private n = (v: number) => +v.toFixed(3);
  private at = ([x, y]: P): P => [this.n(144 + (x * 72) / this.scale), this.n(144 + (y * 72) / this.scale)];
  private path = (pts: P[]) => pts.map((p, i) => `${this.at(p).join(" ")} ${i ? "l" : "m"}`).join(" ");
  poly(pts: P[], paint = "s") { this.ops.push(`0 G 0.5 w ${this.path(pts)} ${paint}`); return this; }
  line(a: P, b: P, w = 0.5) { this.ops.push(`0 G ${w} w ${this.path([a, b])} S`); return this; }
  rect(x: number, y: number, w: number, h: number) { return this.poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]); }
  /** Filled, `rgb` from 0 to 1, with a black outline unless `bare`. */
  fill(pts: P[], rgb: string, bare = false) { this.ops.push(`${rgb} rg ${this.path(pts)} h f`); return bare ? this : this.poly(pts); }
  board(x: number, y: number, w: number, h: number, rgb: string, bare = false) { return this.fill([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], rgb, bare); }
  /** A picture of a few pixels, its rows from the top, each pixel as "rrggbb". */
  picture(x: number, y: number, w: number, h: number, rows: string[][]) {
    const [[a, b], k] = [this.at([x, y]), 72 / this.scale];
    this.ops.push(`q ${this.n(w * k)} 0 0 ${this.n(h * k)} ${a} ${b} cm BI /W ${rows[0].length} /H ${rows.length} /CS /RGB /BPC 8 /F /AHx ID ${rows.flat().join("")}> EI Q`);
    return this;
  }
  /** `r` in points of paper. */
  dot(p: P, r = 1.2, rgb = "0 0 0", open = false) {
    const [x, y] = this.at(p);
    const k = r * 0.5523;
    const n = this.n;
    this.ops.push(`${rgb} rg ${rgb} RG 0.3 w ${n(x + r)} ${y} m ${n(x + r)} ${n(y + k)} ${n(x + k)} ${n(y + r)} ${x} ${n(y + r)} c ${n(x - k)} ${n(y + r)} ${n(x - r)} ${n(y + k)} ${n(x - r)} ${y} c ${n(x - r)} ${n(y - k)} ${n(x - k)} ${n(y - r)} ${x} ${n(y - r)} c ${n(x + k)} ${n(y - r)} ${n(x + r)} ${n(y - k)} ${n(x + r)} ${y} c ${open ? "s" : "f"}`);
    return this;
  }
  /** Its middle at `p`, letters `h` points high. Courier, so that the width is known. */
  text(p: P, text: string, h = 7, up = false) {
    const [x, y] = this.at(p);
    const [half, low] = [text.length * 0.3 * h, 0.3 * h];
    const m = up ? `0 1 -1 0 ${this.n(x + low)} ${this.n(y - half)}` : `1 0 0 1 ${this.n(x - half)} ${this.n(y - low)}`;
    this.ops.push(`BT 0 g /F ${h} Tf ${m} Tm (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`);
    return this;
  }
  /** A dimension from a to b along x, or along y with `up`, its line at `at`. */
  dim(a: number, b: number, at: number, text: string, up = false) {
    const p = (s: number, t: number): P => (up ? [t, s] : [s, t]);
    const u = this.scale / 72;
    const wide = text.length * 0.6 * 6 * u;
    const mid = (a + b) / 2;
    for (const e of [a, b]) this.line(p(e, at - 8 * u), p(e, at + 4 * u), 0.2);
    this.line(p(a, at), p(b, at), 0.2);
    for (const [e, s] of [[a, 1], [b, -1]]) {
      if (this.ends === "slashes") this.line(p(e - 2.5 * u, at - 2.5 * u), p(e + 2.5 * u, at + 2.5 * u), 1);
      else this.ops.push(`0 g ${this.path([p(e, at), p(e + s * 5 * u, at + 1 * u), p(e + s * 5 * u, at - 1 * u)])} f`);
    }
    // Beside the line, or behind its end when it doesn't fit.
    this.text(p(wide < b - a ? mid : b + wide / 2 + 3 * u, up ? at - 5 * u : at + 5 * u), text, 6, up);
    return this;
  }
  /** A dimension that runs along a slope, from `a` to `b`, its line `off` to the left of that way. */
  slopeDim(a: P, b: P, off: number, text: string) {
    const u = this.scale / 72;
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let [c, s] = [(b[0] - a[0]) / long, (b[1] - a[1]) / long];
    const p = (along: number, out: number): P => [a[0] + c * along - s * out, a[1] + s * along + c * out];
    for (const e of [0, long]) this.line(p(e, off - 8 * u), p(e, off + 4 * u), 0.2);
    this.line(p(0, off), p(long, off), 0.2);
    for (const [e, way] of [[0, 1], [long, -1]]) this.ops.push(`0 g ${this.path([p(e, off), p(e + way * 5 * u, off + u), p(e + way * 5 * u, off - u)])} f`);
    const [x, y] = this.at(p(long / 2, off + 5 * u));
    // Words are never upside down.
    if (c < -0.01) [c, s] = [-c, -s];
    const [half, low] = [text.length * 0.3 * 6, 0.3 * 6];
    this.ops.push(`BT 0 g /F 6 Tf ${[c, s, -s, c, x - c * half + s * low, y - s * half - c * low].map((v) => this.n(v)).join(" ")} Tm (${text}) Tj ET`);
    return this;
  }
}

/** Several pages as one PDF. A string is a page's own content. */
export function pdfOf(...pages: (Sheet | string)[]): Uint8Array {
  const objects: string[] = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}]>>`, "<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>"];
  for (const p of pages) {
    const body = typeof p === "string" ? p : p.ops.join("\n");
    const gray = `/XObject<</Im 1000 0 R>>`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 1728 1296]/Resources<</Font<</F 3 0 R>>${typeof p === "string" ? gray : ""}>>/Contents ${objects.length + 2} 0 R>>`, `<</Length ${body.length}>>stream\n${body}\nendstream`);
  }
  const image = objects.length + 1;
  objects.push(`<</Type/XObject/Subtype/Image/Width 2/Height 2/ColorSpace/DeviceGray/BitsPerComponent 8/Length 4>>stream\nabcd\nendstream`);
  let out = "%PDF-1.7\n";
  const at = objects.map((o, i) => {
    const here = out.length;
    out += `${i + 1} 0 obj\n${o.replace("1000 0 R", `${image} 0 R`)}\nendobj\n`;
    return here;
  });
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Root 1 0 R/Size ${objects.length + 1}>>\nstartxref\n${out.length}\n%%EOF`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0) & 255);
}
