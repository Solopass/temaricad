// Draws one page of a PDF. The command line is not async, so `readPdfPage` runs this file as a program of its own:
//   bun pdfPage.ts <file> [page]
// The last line it prints is JSON: a PdfPicture or { problem }.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type PageCanvas, type PdfPicture, pageAsPicture, pdfProblem } from "../io/pdfPage";

/** A page of a PDF file as a picture. Without a page number the file must have only one. Throws with what is wrong. */
export function readPdfPage(path: string, page?: number): PdfPicture {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), path, ...(page === undefined ? [] : [String(page)])], { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", maxBuffer: 64_000_000, timeout: 120_000 });
  let out: PdfPicture | { problem: string };
  try {
    out = JSON.parse(r.stdout.trim().split("\n").pop()!);
  } catch {
    throw new Error(`"${basename(path)}" could not be drawn.`);
  }
  if ("problem" in out) throw new Error(out.problem);
  return out;
}

async function draw(path: string, page?: number): Promise<PdfPicture | { problem: string }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = await import("@napi-rs/canvas");
  const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  // pdf.js wants a / at the end, on Windows too.
  const folder = (name: string) => `${join(root, name)}/`;
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), cMapUrl: folder("cmaps"), cMapPacked: true, standardFontDataUrl: folder("standard_fonts"), wasmUrl: folder("wasm"), verbosity: 0 }).promise;
  } catch (e) {
    return { problem: pdfProblem(e) };
  }
  const n = pdf.numPages;
  if (page === undefined && n > 1) return { problem: `"${basename(path)}" has ${n} pages. Say which with page.` };
  if (page !== undefined && page > n) return { problem: `"${basename(path)}" has only ${n} page${n === 1 ? "" : "s"}.` };
  try {
    return await pageAsPicture(pdf, page ?? 1, pdfjs.OPS, (w, h) => createCanvas(w, h) as unknown as PageCanvas);
  } catch (e) {
    return { problem: (e as Error).message };
  }
}

if (import.meta.main) {
  const [path, page] = process.argv.slice(2);
  const out = JSON.stringify(await draw(path, page ? Number(page) : undefined));
  process.stdout.write(`\n${out}\n`, () => process.exit(0));
}
