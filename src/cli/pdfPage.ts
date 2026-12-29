// Draws one page of a PDF. The command line is not async, so `readPdfPage` runs this file as a program of its own:
//   bun pdfPage.ts <file> [page] [sheet]
// The last line it prints is JSON: a PdfPicture, with "sheet" a PdfSheet, or { problem }.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type PageCanvas, type PdfPicture, pageAsPicture, pdfProblem, scalesOn } from "../io/pdfPage";
import { EVERY_LINE, readSheet } from "../io/pdfSheet";
import type { SheetPage } from "../kernel/sheetPage";

export interface PdfSheet {
  sheet: SheetPage;
  /** The scales written on the page, model mm per paper mm. */
  scales: number[];
}

/** A page of a PDF file as a picture. Without a page number the file must have only one. Throws with what is wrong. */
export const readPdfPage = (path: string, page?: number): PdfPicture => runFor<PdfPicture>(path, page);
/** The same page as shapes and texts. */
export const readPdfSheet = (path: string, page?: number, every = false): PdfSheet => runFor<PdfSheet>(path, page, every ? "every" : "sheet");

function runFor<T extends object>(path: string, page?: number, as?: "sheet" | "every"): T {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), path, page === undefined ? "" : String(page), ...(as ? [as] : [])], { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", maxBuffer: 256_000_000, timeout: 120_000 });
  let out: T | { problem: string };
  try {
    out = JSON.parse(r.stdout.trim().split("\n").pop()!);
  } catch {
    throw new Error(`"${basename(path)}" could not be drawn.`);
  }
  if ("problem" in out) throw new Error(out.problem);
  return out;
}

/** Where pdf.js finds its own fonts and tables. */
export function pdfFolders() {
  const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  // pdf.js wants a / at the end, on Windows too.
  const folder = (name: string) => `${join(root, name)}/`;
  return { cMapUrl: folder("cmaps"), cMapPacked: true, standardFontDataUrl: folder("standard_fonts"), wasmUrl: folder("wasm") };
}

async function draw(path: string, page?: number, as?: string): Promise<PdfPicture | PdfSheet | { problem: string }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = await import("@napi-rs/canvas");
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), ...pdfFolders(), verbosity: 0 }).promise;
  } catch (e) {
    return { problem: pdfProblem(e) };
  }
  const n = pdf.numPages;
  if (page === undefined && n > 1) return { problem: `"${basename(path)}" has ${n} pages. Say which with page.` };
  if (page !== undefined && page > n) return { problem: `"${basename(path)}" has only ${n} page${n === 1 ? "" : "s"}.` };
  try {
    if (as) return { sheet: await readSheet(pdf, page ?? 1, pdfjs.OPS, as === "every" ? EVERY_LINE : undefined), scales: await scalesOn(await pdf.getPage(page ?? 1)) };
    return await pageAsPicture(pdf, page ?? 1, pdfjs.OPS, (w, h) => createCanvas(w, h) as unknown as PageCanvas);
  } catch (e) {
    return { problem: (e as Error).message };
  }
}

if (import.meta.main) {
  const [path, page, as] = process.argv.slice(2);
  const out = JSON.stringify(await draw(path, page ? Number(page) : undefined, as));
  process.stdout.write(`\n${out}\n`, () => process.exit(0));
}
